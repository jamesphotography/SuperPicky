//! Video frames through AVFoundation (hardware decoding; applies the track's rotation).

use std::path::Path;

use objc2_av_foundation::{AVAssetImageGenerator, AVURLAsset};
use objc2_core_foundation::CGSize;
use objc2_core_graphics::{CGDataProvider, CGImage};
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
                    copy_rgb8(&cg)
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

/// Copies an 8-bit RGB(A/X) CGImage into packed RGB, honouring row stride,
/// alpha position and byte order. Other layouts → None.
fn copy_rgb8(cg: &CGImage) -> Option<Frame> {
    let (w, h) = (CGImage::width(Some(cg)), CGImage::height(Some(cg)));
    let (bpc, bpp, bpr) = (
        CGImage::bits_per_component(Some(cg)),
        CGImage::bits_per_pixel(Some(cg)),
        CGImage::bytes_per_row(Some(cg)),
    );
    if bpc != 8 || w == 0 || h == 0 || w > MAX_SIDE || h > MAX_SIDE {
        return None;
    }
    let info = CGImage::bitmap_info(Some(cg)).0;
    let alpha = info & 0x1F;
    let little = match info & 0x7000 {
        0 | 0x4000 => false, // default / 32Big
        0x2000 => true,      // 32Little
        _ => return None,
    };
    let (stride, [r, g, b]) = match (bpp, alpha) {
        (24, 0) => (3, [0, 1, 2]),
        (32, 2 | 4 | 6) => (4, if little { [2, 1, 0] } else { [1, 2, 3] }), // alpha first
        (32, 1 | 3 | 5) => (4, if little { [3, 2, 1] } else { [0, 1, 2] }), // alpha last
        _ => return None,
    };
    let provider = CGImage::data_provider(Some(cg))?;
    let data = CGDataProvider::data(Some(&provider))?;
    let len = data.length().max(0) as usize;
    if bpr < w * stride || len < bpr * (h - 1) + w * stride {
        return None;
    }
    // SAFETY: byte_ptr points at `len` readable bytes owned by `data`, alive here.
    let bytes = unsafe { std::slice::from_raw_parts(data.byte_ptr(), len) };
    let mut rgb = Vec::with_capacity(w * h * 3);
    for y in 0..h {
        for px in bytes[y * bpr..y * bpr + w * stride].chunks_exact(stride) {
            rgb.extend_from_slice(&[px[r], px[g], px[b]]);
        }
    }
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
    fn unreadable_is_none() {
        let d = TempDir::new("avf-bad");
        let bad = d.path().join("bad.mov");
        std::fs::write(&bad, b"definitely not a movie").unwrap();
        assert!(grab(&bad, &[0.5], 160).is_none());
    }
}
