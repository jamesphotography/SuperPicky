//! Video frames through AVFoundation (hardware decoding; applies the track's rotation).

use std::path::Path;

use objc2_av_foundation::{AVAssetImageGenerator, AVURLAsset};
use std::ptr::NonNull;

use objc2_core_foundation::{CFRetained, CGPoint, CGRect, CGSize};
use objc2_core_graphics::{kCGColorSpaceSRGB, CGColorSpace, CGContext, CGImage};
use objc2_core_media::CMTime;
use objc2_foundation::{NSString, NSURL};

use crate::video::Frame;

const TIMESCALE: i32 = 600;
/// Seek tolerance either side: keyframe-near is fine and much faster.
const TOLERANCE_S: f64 = 0.5;
const MAX_SIDE: usize = 16384;

/// Seconds, as AVFoundation reads the container.
pub fn duration(path: &Path) -> Option<f64> {
    let url = file_url(path)?;
    objc2::rc::autoreleasepool(|_| {
        // SAFETY: plain message sends on a retained asset made from a valid file URL.
        #[allow(deprecated)]
        let d = unsafe { AVURLAsset::URLAssetWithURL_options(&url, None).duration().seconds() };
        (d.is_finite() && d > 0.0).then_some(d)
    })
}

/// One frame per time, long edge at most `edge` (never upscaled), track rotation applied.
/// Any frame failing → None, so the caller can fall back to ffmpeg.
pub fn grab(path: &Path, times: &[f64], edge: u32) -> Option<Vec<Frame>> {
    let url = file_url(path)?;
    objc2::rc::autoreleasepool(|_| {
        // SAFETY: plain message sends with retained receivers and arguments of the
        // declared types; the CGImages are copied out before they are released.
        unsafe {
            let asset = AVURLAsset::URLAssetWithURL_options(&url, None);
            let generator = AVAssetImageGenerator::assetImageGeneratorWithAsset(&asset);
            generator.setAppliesPreferredTrackTransform(true);
            generator.setMaximumSize(CGSize::new(edge as f64, edge as f64));
            let tol = CMTime::with_seconds(TOLERANCE_S, TIMESCALE);
            generator.setRequestedTimeToleranceBefore(tol);
            generator.setRequestedTimeToleranceAfter(tol);
            times
                .iter()
                .map(|&t| {
                    let at = CMTime::with_seconds(t.max(0.0), TIMESCALE);
                    #[allow(deprecated)]
                    let cg = generator.copyCGImageAtTime_actualTime_error(at, std::ptr::null_mut()).ok()?;
                    render_rgb8(&cg)
                })
                .collect()
        }
    })
}

fn file_url(path: &Path) -> Option<objc2::rc::Retained<NSURL>> {
    if !path.is_absolute() || !path.is_file() {
        return None;
    }
    Some(NSURL::fileURLWithPath(&NSString::from_str(path.to_str()?)))
}

unsafe extern "C-unwind" {
    // Not bound by objc2-core-graphics 0.3.
    fn CGBitmapContextCreate(
        data: *mut std::ffi::c_void,
        width: usize,
        height: usize,
        bits_per_component: usize,
        bytes_per_row: usize,
        space: Option<&CGColorSpace>,
        bitmap_info: u32,
    ) -> Option<NonNull<CGContext>>;
}

/// kCGImageAlphaNoneSkipLast, default (big-endian) byte order: R G B X in memory.
const RGBX: u32 = 5;

/// Draws `cg` (any pixel format: 8-bit, 10-bit as half-float, …) into an 8-bit
/// sRGB buffer and returns packed RGB.
fn render_rgb8(cg: &CGImage) -> Option<Frame> {
    let (w, h) = (CGImage::width(Some(cg)), CGImage::height(Some(cg)));
    if w == 0 || h == 0 || w > MAX_SIDE || h > MAX_SIDE {
        return None;
    }
    let mut rgbx = vec![0u8; w * h * 4];
    let space = CGColorSpace::with_name(Some(unsafe { kCGColorSpaceSRGB }))?;
    // SAFETY: `rgbx` holds w*h*4 bytes, matching width/height/bytes_per_row, and
    // outlives the context, which is released at the end of this block.
    unsafe {
        let ctx = CGBitmapContextCreate(rgbx.as_mut_ptr().cast(), w, h, 8, w * 4, Some(&space), RGBX)?;
        let ctx = CFRetained::from_raw(ctx);
        let rect = CGRect::new(CGPoint::new(0.0, 0.0), CGSize::new(w as f64, h as f64));
        CGContext::draw_image(Some(&ctx), rect, Some(cg));
    }
    let rgb = rgbx.as_chunks::<4>().0.iter().flat_map(|p| [p[0], p[1], p[2]]).collect();
    Some(Frame { w: w as u32, h: h as u32, rgb })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::stats::testutil::TempDir;
    use crate::video::tests::test_video;

    #[test]
    fn avfoundation_grabs_frames() {
        let d = TempDir::new("avf-grab");
        let Some(mp4) = test_video(d.path(), "t.mp4", &["-c:v", "libx264"]) else { return };
        let dur = duration(&mp4).expect("duration");
        assert!((dur - 3.0).abs() < 0.2, "{dur}");
        let frames = grab(&mp4, &[0.5, 2.5], 160).expect("frames");
        assert_eq!(frames.len(), 2);
        assert_eq!(frames[0].w.max(frames[0].h), 160);
        assert_eq!(frames[0].rgb.len(), (frames[0].w * frames[0].h * 3) as usize);
        // testsrc is colourful: not a blank frame.
        assert!(frames[0].rgb.iter().any(|&b| b > 100));
    }

    #[test]
    fn rotated_video_is_upright() {
        let d = TempDir::new("avf-rot");
        let Some(plain) = test_video(d.path(), "p.mp4", &["-c:v", "libx264"]) else { return };
        // Display-matrix rotation, as phones and gimbals write it.
        let mp4 = d.path().join("r.mp4");
        let ffmpeg = crate::video_ffmpeg::find_tool("ffmpeg").unwrap();
        let ok = std::process::Command::new(ffmpeg)
            .args(["-v", "error", "-display_rotation", "90", "-i"])
            .arg(&plain)
            .args(["-c", "copy", "-y"])
            .arg(&mp4)
            .status()
            .unwrap()
            .success();
        assert!(ok);
        let frames = grab(&mp4, &[0.5], 160).expect("frames");
        assert!(frames[0].h > frames[0].w, "{}x{}", frames[0].w, frames[0].h);
    }

    #[test]
    fn ten_bit_hevc_grabs_frames() {
        // Z9/Z8 10-bit HEVC: AVFoundation hands back 16-bit half-float pixels.
        let d = TempDir::new("avf-10bit");
        let Some(mov) = test_video(d.path(), "t.mov", &["-c:v", "libx265", "-tag:v", "hvc1", "-x265-params", "log-level=error", "-pix_fmt", "yuv420p10le"]) else { return };
        let frames = grab(&mov, &[0.5], 160).expect("frames");
        assert_eq!(frames[0].w.max(frames[0].h), 160);
        assert!(frames[0].rgb.iter().any(|&b| b > 100));
    }

    #[test]
    fn unreadable_is_none() {
        let d = TempDir::new("avf-bad");
        let bad = d.path().join("bad.mov");
        std::fs::write(&bad, b"definitely not a movie").unwrap();
        assert!(grab(&bad, &[0.5], 160).is_none());
    }
}
