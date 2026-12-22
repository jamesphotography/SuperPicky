//! Video frames through the user's ffmpeg / ffprobe, when installed.

use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use crate::video::Frame;

const TIMEOUT: Duration = Duration::from_secs(20);
const MAX_OUTPUT: u64 = 32 << 20;

/// Homebrew's folders, then the absolute entries of `path_var` (a relative
/// entry such as `.` would run whatever `ffmpeg` sits in the working folder).
fn tool_dirs(path_var: Option<std::ffi::OsString>) -> Vec<PathBuf> {
    #[cfg(unix)]
    let mut dirs: Vec<PathBuf> = vec!["/opt/homebrew/bin".into(), "/usr/local/bin".into()];
    #[cfg(not(unix))]
    let mut dirs: Vec<PathBuf> = Vec::new();
    if let Some(p) = path_var {
        dirs.extend(std::env::split_paths(&p).filter(|d| d.is_absolute()));
    }
    dirs
}

/// `name` in Homebrew's folders or on PATH.
pub fn find_tool(name: &str) -> Option<PathBuf> {
    let dirs = tool_dirs(std::env::var_os("PATH"));
    let exe = if cfg!(windows) { format!("{name}.exe") } else { name.to_owned() };
    dirs.into_iter().map(|d| d.join(&exe)).find(|p| p.is_file())
}

/// Runs `cmd`, returning stdout if it exits successfully within `timeout`
/// and writes at most `MAX_OUTPUT` bytes.
fn run(mut cmd: Command, timeout: Duration) -> Option<Vec<u8>> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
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

/// The only demuxer ffmpeg may use for this file: chosen by extension, never by
/// content, so a playlist or concat script renamed to `.mts` is not followed.
pub fn demuxer(path: &Path) -> Option<&'static str> {
    if !path.is_absolute() {
        return None;
    }
    match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
        "mts" | "m2ts" => Some("mpegts"),
        "mov" | "mp4" | "m4v" | "insv" => Some("mov"),
        _ => None,
    }
}

/// ffprobe arguments for `path`'s duration; `None` for files ffmpeg must not open.
pub(crate) fn probe_args(path: &Path) -> Option<Vec<String>> {
    let fmt = demuxer(path)?;
    let mut a: Vec<String> = ["-v", "error", "-protocol_whitelist", "file", "-f", fmt].map(String::from).into();
    a.extend(["-show_entries", "format=duration", "-of", "csv=p=0", "-i"].map(String::from));
    a.push(path.to_string_lossy().into_owned());
    Some(a)
}

/// ffmpeg arguments for one frame at `t` seconds, long edge at most `edge`, as JPEG on stdout.
pub(crate) fn frame_args(path: &Path, t: f64, edge: u32) -> Option<Vec<String>> {
    let fmt = demuxer(path)?;
    let scale = format!(
        "scale=w='min({edge},iw)':h='min({edge},ih)':force_original_aspect_ratio=decrease:force_divisible_by=2"
    );
    let mut a: Vec<String> = ["-v", "error", "-nostdin", "-protocol_whitelist", "file", "-f", fmt, "-noaccurate_seek", "-ss"].map(String::from).into();
    a.push(format!("{:.3}", t.max(0.0)));
    a.push("-i".into());
    a.push(path.to_string_lossy().into_owned());
    a.extend(["-frames:v", "1", "-vf", &scale, "-f", "image2pipe", "-c:v", "mjpeg", "-q:v", "3", "-"].map(String::from));
    Some(a)
}

/// Seconds, from ffprobe.
pub fn duration(path: &Path) -> Option<f64> {
    let mut cmd = Command::new(find_tool("ffprobe")?);
    cmd.args(probe_args(path)?);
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
    times
        .iter()
        .map(|&t| {
            let mut cmd = Command::new(&ffmpeg);
            cmd.args(frame_args(path, t, edge)?);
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
    fn limited_range_source_grabs() {
        let d = TempDir::new("ffmpeg-ts");
        let Some(ts) = crate::video::tests::test_video(d.path(), "t.mts", &["-f", "mpegts"]) else { return };
        assert_eq!(grab(&ts, &[0.5], 160).map(|f| f.len()), Some(1));
    }

    #[test]
    fn one_frame_video_grabs_at_every_strip_time() {
        let d = TempDir::new("ffmpeg-1frame");
        let ffmpeg = match find_tool("ffmpeg") { Some(f) => f, None => return };
        let mp4 = d.path().join("one.mp4");
        let ok = Command::new(ffmpeg)
            .args(["-v", "error", "-f", "lavfi", "-i", "testsrc=duration=0.1:size=320x240:rate=10", "-pix_fmt", "yuv420p", "-y"])
            .arg(&mp4)
            .status()
            .unwrap()
            .success();
        assert!(ok);
        let times = crate::video::strip_times(0.1);
        let frames = grab(&mp4, &times, 160).expect("frames past the only frame");
        assert_eq!(frames.len(), 12);
    }

    #[test]
    fn relative_path_entries_are_not_searched() {
        let abs = if cfg!(windows) { PathBuf::from(r"C:\Windows\System32") } else { PathBuf::from("/usr/bin") };
        let joined = std::env::join_paths([Path::new("."), Path::new("bin"), abs.as_path()]).unwrap();
        let dirs = tool_dirs(Some(joined));
        assert!(dirs.iter().all(|d| d.is_absolute()), "{dirs:?}");
        assert!(dirs.contains(&abs));
    }

    #[test]
    fn ffmpeg_timeout_returns_none() {
        let d = TempDir::new("ffmpeg-timeout");
        let Some(mp4) = crate::video::tests::test_video(d.path(), "t.mp4", &[]) else { return };
        assert!(grab_with(&mp4, &[0.5], 160, std::time::Duration::from_nanos(1)).is_none());
    }

    #[test]
    fn playlist_disguised_as_video_is_not_followed() {
        let d = TempDir::new("ffmpeg-hls");
        let Some(seg) = crate::video::tests::test_video(d.path(), "real.ts", &[]) else { return };
        // A concat script naming another local file: content auto-detection follows it.
        let fake = d.path().join("fake.mts");
        let name = seg.file_name().unwrap().to_string_lossy().into_owned();
        std::fs::write(&fake, format!("ffconcat version 1.0\nfile {name}\n")).unwrap();
        assert!(grab(&fake, &[0.5], 160).is_none());
        assert!(duration(&fake).is_none());
    }

    #[test]
    fn commands_pin_demuxer_and_protocol() {
        let clip = if cfg!(windows) { r"C:\V\clip.MTS" } else { "/V/clip.MTS" };
        let nef = if cfg!(windows) { r"C:\V\x.nev" } else { "/V/x.nev" };
        let p = Path::new(clip);
        let a = frame_args(p, 1.0, 800).unwrap();
        let i = a.iter().position(|x| x == "-i").unwrap();
        let before = &a[..i];
        assert!(before.windows(2).any(|w| w[0] == "-f" && w[1] == "mpegts"), "{a:?}");
        assert!(before.windows(2).any(|w| w[0] == "-protocol_whitelist" && w[1] == "file"), "{a:?}");
        assert_eq!(a[i + 1], clip);
        let pa = probe_args(p).unwrap();
        assert!(pa.windows(2).any(|w| w[0] == "-f" && w[1] == "mpegts"), "{pa:?}");
        assert!(pa.windows(2).any(|w| w[0] == "-protocol_whitelist" && w[1] == "file"), "{pa:?}");
        assert!(frame_args(Path::new(nef), 1.0, 800).is_none());
        assert!(probe_args(Path::new("x.mp4")).is_none());
    }

    #[test]
    fn demuxer_by_extension() {
        let p = |name: &str| {
            if cfg!(windows) {
                PathBuf::from(format!(r"C:\a\{name}"))
            } else {
                PathBuf::from(format!("/a/{name}"))
            }
        };
        assert_eq!(demuxer(&p("b.MTS")), Some("mpegts"));
        assert_eq!(demuxer(&p("b.insv")), Some("mov"));
        assert_eq!(demuxer(&p("b.mp4")), Some("mov"));
        assert_eq!(demuxer(&p("b.nev")), None);
        assert_eq!(demuxer(Path::new("relative.mp4")), None);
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
