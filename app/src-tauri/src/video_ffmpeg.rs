//! Video frames through the user's ffmpeg / ffprobe, when installed.

use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use crate::video::Frame;

const TIMEOUT: Duration = Duration::from_secs(20);
const MAX_OUTPUT: u64 = 32 << 20;

/// `name` in Homebrew's folders or on PATH.
pub fn find_tool(name: &str) -> Option<PathBuf> {
    let mut dirs: Vec<PathBuf> = vec!["/opt/homebrew/bin".into(), "/usr/local/bin".into()];
    if let Some(p) = std::env::var_os("PATH") {
        dirs.extend(std::env::split_paths(&p));
    }
    let exe = if cfg!(windows) { format!("{name}.exe") } else { name.to_owned() };
    dirs.into_iter().map(|d| d.join(&exe)).find(|p| p.is_file())
}

/// Runs `cmd`, returning stdout if it exits successfully within `timeout`
/// and writes at most `MAX_OUTPUT` bytes.
fn run(mut cmd: Command, timeout: Duration) -> Option<Vec<u8>> {
    let mut child = cmd.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn().ok()?;
    let mut out = child.stdout.take()?;
    let reader = std::thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = (&mut out).take(MAX_OUTPUT + 1).read_to_end(&mut buf);
        buf
    });
    let start = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(s)) => break Some(s),
            Ok(None) if start.elapsed() < timeout => std::thread::sleep(Duration::from_millis(10)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                break None;
            }
        }
    };
    let buf = reader.join().ok()?;
    (status?.success() && buf.len() as u64 <= MAX_OUTPUT).then_some(buf)
}

/// Seconds, from ffprobe.
pub fn duration(path: &Path) -> Option<f64> {
    let mut cmd = Command::new(find_tool("ffprobe")?);
    cmd.args(["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0"]).arg(path);
    let out = run(cmd, TIMEOUT)?;
    let d: f64 = String::from_utf8(out).ok()?.trim().parse().ok()?;
    (d.is_finite() && d > 0.0).then_some(d)
}

/// One frame per time, long edge at most `edge` (never upscaled), rotation applied.
pub fn grab(path: &Path, times: &[f64], edge: u32) -> Option<Vec<Frame>> {
    grab_with(path, times, edge, TIMEOUT)
}

pub(crate) fn grab_with(path: &Path, times: &[f64], edge: u32, timeout: Duration) -> Option<Vec<Frame>> {
    let ffmpeg = find_tool("ffmpeg")?;
    let scale = format!(
        "scale=w='min({edge},iw)':h='min({edge},ih)':force_original_aspect_ratio=decrease:force_divisible_by=2"
    );
    times
        .iter()
        .map(|t| {
            let mut cmd = Command::new(&ffmpeg);
            cmd.args(["-v", "error", "-nostdin", "-ss", &format!("{:.3}", t.max(0.0)), "-i"])
                .arg(path)
                .args(["-frames:v", "1", "-vf", &scale, "-f", "image2pipe", "-c:v", "mjpeg", "-q:v", "3", "-"]);
            let jpeg = run(cmd, timeout)?;
            let img = turbojpeg::decompress(&jpeg, turbojpeg::PixelFormat::RGB).ok()?;
            Some(Frame { w: img.width as u32, h: img.height as u32, rgb: img.pixels })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::stats::testutil::TempDir;

    #[test]
    fn ffmpeg_grabs_frames() {
        let d = TempDir::new("ffmpeg-grab");
        let Some(mp4) = crate::video::tests::test_video(d.path(), "t.mp4", &[]) else { return };
        let dur = duration(&mp4).expect("duration");
        assert!((dur - 3.0).abs() < 0.2, "{dur}");
        let frames = grab(&mp4, &[0.5, 2.5], 160).expect("frames");
        assert_eq!(frames.len(), 2);
        assert_eq!((frames[0].w, frames[0].h), (160, 120));
        assert_eq!(frames[0].rgb.len(), 160 * 120 * 3);
    }

    #[test]
    fn ffmpeg_timeout_returns_none() {
        let d = TempDir::new("ffmpeg-timeout");
        let Some(mp4) = crate::video::tests::test_video(d.path(), "t.mp4", &[]) else { return };
        assert!(grab_with(&mp4, &[0.5], 160, std::time::Duration::from_nanos(1)).is_none());
    }

    #[test]
    fn garbage_is_none() {
        let d = TempDir::new("ffmpeg-garbage");
        let bad = d.path().join("bad.mts");
        std::fs::write(&bad, b"not a video").unwrap();
        assert!(grab(&bad, &[0.5], 160).is_none());
        assert!(duration(&bad).is_none());
    }
}
