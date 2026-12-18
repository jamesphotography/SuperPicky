//! Video frames for the grid: a poster (1 s in) and a 12-frame skim strip.
//! macOS decodes with AVFoundation first; anything it cannot open goes to
//! ffmpeg (if installed). Video files are only read.

use std::path::Path;
#[cfg(test)]
use std::path::PathBuf;

pub const STRIP_FRAMES: usize = 12;
pub const STRIP_EDGE: u32 = 320;
const QUALITY: i32 = 80;
/// Longest believable video; anything else is treated as 1 s.
const MAX_DURATION: f64 = 24.0 * 3600.0;

/// A decoded frame, packed RGB8.
pub struct Frame {
    pub w: u32,
    pub h: u32,
    pub rgb: Vec<u8>,
}

fn sane(duration_s: f64) -> f64 {
    if duration_s.is_finite() && duration_s > 0.0 && duration_s <= MAX_DURATION { duration_s } else { 1.0 }
}

/// 1 s in, or the middle of a shorter video.
pub fn poster_time(duration_s: f64) -> f64 {
    (sane(duration_s) / 2.0).min(1.0)
}

/// The middles of 12 equal slices.
pub fn strip_times(duration_s: f64) -> Vec<f64> {
    let d = sane(duration_s);
    (0..STRIP_FRAMES).map(|i| d * (i as f64 + 0.5) / STRIP_FRAMES as f64).collect()
}

pub fn encode_jpeg(f: &Frame) -> Option<Vec<u8>> {
    if f.w == 0 || f.h == 0 || f.rgb.len() != f.w as usize * f.h as usize * 3 {
        return None;
    }
    let img = turbojpeg::Image {
        pixels: f.rgb.as_slice(),
        width: f.w as usize,
        pitch: f.w as usize * 3,
        height: f.h as usize,
        format: turbojpeg::PixelFormat::RGB,
    };
    turbojpeg::compress(img, QUALITY, turbojpeg::Subsamp::Sub2x2).ok().map(|b| b.to_vec())
}

/// Nearest-neighbour scale of `f` into a `w`×`h` tile at column `x0` of `dst` (row stride `dst_w`).
fn blit_scaled(f: &Frame, dst: &mut [u8], dst_w: usize, x0: usize, w: usize, h: usize) {
    for y in 0..h {
        let sy = (y * f.h as usize / h).min(f.h as usize - 1);
        for x in 0..w {
            let sx = (x * f.w as usize / w).min(f.w as usize - 1);
            let s = (sy * f.w as usize + sx) * 3;
            let d = (y * dst_w + x0 + x) * 3;
            dst[d..d + 3].copy_from_slice(&f.rgb[s..s + 3]);
        }
    }
}

/// 12 frames side by side, each in a tile whose long edge is `edge` (aspect of the first frame).
pub fn compose_strip(frames: &[Frame], edge: u32) -> Option<Vec<u8>> {
    let first = frames.first()?;
    if frames.len() != STRIP_FRAMES
        || edge == 0
        || frames.iter().any(|f| f.w == 0 || f.h == 0 || f.rgb.len() != f.w as usize * f.h as usize * 3)
    {
        return None;
    }
    let (tw, th) = if first.w >= first.h {
        (edge as usize, ((edge as u64 * first.h as u64 / first.w as u64).max(1)) as usize)
    } else {
        (((edge as u64 * first.w as u64 / first.h as u64).max(1)) as usize, edge as usize)
    };
    let w = tw * STRIP_FRAMES;
    let mut rgb = vec![0u8; w * th * 3];
    for (i, f) in frames.iter().enumerate() {
        blit_scaled(f, &mut rgb, w, i * tw, tw, th);
    }
    encode_jpeg(&Frame { w: w as u32, h: th as u32, rgb })
}

fn grab(path: &Path, times: &dyn Fn(f64) -> Vec<f64>, edge: u32) -> Option<Vec<Frame>> {
    #[cfg(target_os = "macos")]
    if let Some(frames) =
        crate::video_mac::duration(path).and_then(|d| crate::video_mac::grab(path, &times(d), edge))
    {
        return Some(frames);
    }
    let d = crate::video_ffmpeg::duration(path).unwrap_or(1.0);
    crate::video_ffmpeg::grab(path, &times(d), edge)
}

/// The grid poster: one frame 1 s in, long edge at most `thumbs::LONG_EDGE`.
pub fn poster(path: &Path) -> Option<Vec<u8>> {
    let frames = grab(path, &|d| vec![poster_time(d)], crate::thumbs::LONG_EDGE)?;
    encode_jpeg(frames.first()?)
}

/// The skim strip: 12 frames across the video, side by side.
pub fn strip(path: &Path) -> Option<Vec<u8>> {
    let frames = grab(path, &strip_times, STRIP_EDGE)?;
    compose_strip(&frames, STRIP_EDGE)
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::stats::testutil::TempDir;

    /// A 3 s 320×240 H.264 test video made by ffmpeg in `dir`; None without ffmpeg.
    pub(crate) fn test_video(dir: &Path, name: &str, extra: &[&str]) -> Option<PathBuf> {
        let ffmpeg = crate::video_ffmpeg::find_tool("ffmpeg")?;
        let out = dir.join(name);
        // Defaults first so `extra` can override them.
        let mut args = vec!["-v", "error", "-f", "lavfi", "-i", "testsrc=duration=3:size=320x240:rate=10", "-pix_fmt", "yuv420p"];
        args.extend_from_slice(extra);
        args.push("-y");
        let ok = std::process::Command::new(ffmpeg).args(&args).arg(&out).status().ok()?.success();
        ok.then_some(out)
    }

    /// `BV_VIDEO=/abs/clip.MOV cargo test -p birdsville --lib bench_real_video -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn bench_real_video() {
        let Some(p) = std::env::var_os("BV_VIDEO").map(PathBuf::from) else { return };
        let t = std::time::Instant::now();
        let poster = poster(&p).expect("poster");
        let tp = t.elapsed();
        let t = std::time::Instant::now();
        let strip = strip(&p).expect("strip");
        eprintln!("poster {} KB in {tp:?}; strip {} KB in {:?}", poster.len() / 1024, strip.len() / 1024, t.elapsed());
    }

    #[test]
    fn times_for_tiny_and_bad_durations() {
        assert_eq!(poster_time(5.0), 1.0);
        assert_eq!(poster_time(0.5), 0.25);
        for d in [f64::NAN, -1.0, 1e9, f64::INFINITY, 0.0] {
            let t = poster_time(d);
            assert!((0.0..=1.0).contains(&t), "{d} → {t}");
        }
        let s = strip_times(12.0);
        assert_eq!(s.len(), STRIP_FRAMES);
        assert_eq!(s[0], 0.5);
        assert_eq!(s[11], 11.5);
        assert!(strip_times(0.05).iter().all(|&t| (0.0..0.05).contains(&t)));
        assert!(strip_times(f64::NAN).iter().all(|&t| (0.0..1.0).contains(&t)));
    }

    #[test]
    fn compose_strip_layout() {
        let frames: Vec<Frame> = (0..12).map(|i| Frame { w: 40, h: 30, rgb: vec![i as u8 * 20; 40 * 30 * 3] }).collect();
        let jpeg = compose_strip(&frames, 32).expect("strip");
        let hdr = turbojpeg::read_header(&jpeg).unwrap();
        assert_eq!((hdr.width, hdr.height), (384, 24));
    }

    #[test]
    fn encode_rejects_bad_frames() {
        assert!(encode_jpeg(&Frame { w: 4, h: 4, rgb: vec![0; 10] }).is_none());
        assert!(encode_jpeg(&Frame { w: 0, h: 4, rgb: vec![] }).is_none());
        assert!(encode_jpeg(&Frame { w: 2, h: 2, rgb: vec![9; 12] }).is_some());
    }

    #[test]
    fn poster_and_strip_from_test_video() {
        let d = TempDir::new("video-poster");
        let Some(mp4) = test_video(d.path(), "t.mp4", &[]) else { return };
        let p = poster(&mp4).expect("poster");
        let hdr = turbojpeg::read_header(&p).unwrap();
        assert_eq!(hdr.width.max(hdr.height), 320); // never upscaled past the source
        let s = strip(&mp4).expect("strip");
        let hdr = turbojpeg::read_header(&s).unwrap();
        assert_eq!(hdr.width, 12 * 320);
    }
}
