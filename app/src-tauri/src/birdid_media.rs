//! Media helpers for the BirdID panel:
//! - saving clipboard RGBA images to `<app_cache_dir>/birdid-paste/<ts>.png`
//! - launching the OS screenshot capture (`screencapture -i -x` on macOS,
//!   `explorer.exe ms-screenclip:` on Windows, then waiting for the clipboard)
//! - cleaning up temporary paste/screenshot files safely (only within `birdid-paste/`).

use std::fs;
use std::io::BufWriter;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

const PASTE_SUBDIR: &str = "birdid-paste";
static TMP_SEQ: AtomicU64 = AtomicU64::new(0);

/// Returns `<cache_root>/birdid-paste`.
pub fn paste_dir(cache_root: &Path) -> PathBuf {
    cache_root.join(PASTE_SUBDIR)
}

/// Removes all files inside `dir` (called on app startup). Errors are ignored.
pub fn clear_paste_dir(dir: &Path) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_file() {
            let _ = fs::remove_file(path);
        }
    }
}

/// Deletes `file` only if it resides directly inside `dir`.
pub fn remove_paste_file(dir: &Path, file: &Path) {
    if file.parent() == Some(dir) && file.is_file() {
        let _ = fs::remove_file(file);
    }
}

fn unique_stamp() -> String {
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    format!("{ts}-{seq}")
}

/// Encodes `rgba` pixels (`width * height * 4` bytes) as a PNG inside `dir` and returns its path.
pub fn save_rgba_as_png(dir: &Path, width: u32, height: u32, rgba: &[u8]) -> Result<PathBuf, String> {
    if width == 0 || height == 0 {
        return Err("Clipboard image is empty".into());
    }
    let expected = (width as usize)
        .checked_mul(height as usize)
        .and_then(|n| n.checked_mul(4))
        .ok_or_else(|| "Clipboard image dimensions overflow".to_string())?;
    if rgba.len() != expected {
        return Err(format!(
            "Unexpected clipboard RGBA size: got {}, expected {expected}",
            rgba.len()
        ));
    }
    fs::create_dir_all(dir).map_err(|e| format!("Failed to create paste cache dir: {e}"))?;
    let target = dir.join(format!("{}.png", unique_stamp()));
    let file = fs::File::create(&target).map_err(|e| format!("Failed to create PNG file: {e}"))?;
    let writer = BufWriter::new(file);
    let mut encoder = png::Encoder::new(writer, width, height);
    encoder.set_color(png::ColorType::Rgba);
    encoder.set_depth(png::BitDepth::Eight);
    let mut png_writer = encoder
        .write_header()
        .map_err(|e| format!("Failed to write PNG header: {e}"))?;
    png_writer
        .write_image_data(rgba)
        .map_err(|e| format!("Failed to write PNG image data: {e}"))?;
    Ok(target)
}

const MAX_DROPPED_BYTES: usize = 128 * 1024 * 1024;

/// Saves a dropped image/RAW file's raw bytes into `dir` with its sanitized extension.
pub fn save_dropped_bytes(dir: &Path, file_name: &str, bytes: &[u8]) -> Result<PathBuf, String> {
    if bytes.is_empty() {
        return Err("Dropped file is empty".into());
    }
    if bytes.len() > MAX_DROPPED_BYTES {
        return Err("Dropped file exceeds 128 MB limit".into());
    }
    let ext = Path::new(file_name)
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.chars().filter(|c| c.is_ascii_alphanumeric()).take(8).collect::<String>())
        .filter(|e| !e.is_empty())
        .unwrap_or_else(|| "jpg".into())
        .to_ascii_lowercase();
    fs::create_dir_all(dir).map_err(|e| format!("Failed to create paste cache dir: {e}"))?;
    let target = dir.join(format!("drop-{}.{}", unique_stamp(), ext));
    fs::write(&target, bytes).map_err(|e| format!("Failed to write dropped file: {e}"))?;
    Ok(target)
}

/// What one look at the clipboard found while waiting for a Windows snip.
#[cfg(any(target_os = "windows", test))]
pub enum SnipPoll {
    /// Nothing new yet.
    Waiting,
    /// The user went back to the app without taking a snip.
    Cancelled,
    /// The snip, saved as a file.
    Ready(PathBuf),
}

/// Polls until a snip arrives, the user gives up, or `timeout` passes. Windows' snipping
/// overlay reports nothing back, so the clipboard is the only sign that it finished.
#[cfg(any(target_os = "windows", test))]
pub fn wait_for_snip(
    mut poll: impl FnMut() -> Result<SnipPoll, String>,
    interval: std::time::Duration,
    timeout: std::time::Duration,
) -> Result<Option<PathBuf>, String> {
    let start = std::time::Instant::now();
    loop {
        match poll()? {
            SnipPoll::Ready(path) => return Ok(Some(path)),
            SnipPoll::Cancelled => return Ok(None),
            SnipPoll::Waiting if start.elapsed() >= timeout => return Ok(None),
            SnipPoll::Waiting => std::thread::sleep(interval),
        }
    }
}

/// Changes whenever anything is put on the clipboard. Comparing it tells a new snip from an
/// image that was already there, without clearing what the user had copied.
#[cfg(target_os = "windows")]
pub fn clipboard_sequence() -> u32 {
    #[link(name = "user32")]
    unsafe extern "system" {
        fn GetClipboardSequenceNumber() -> u32;
    }
    // SAFETY: takes no arguments and only reads a counter.
    unsafe { GetClipboardSequenceNumber() }
}

/// Captures a screenshot via the OS tool:
/// - macOS: `screencapture -i -x <dir>/<ts>.png` (returns `Ok(None)` if user cancels).
/// - Windows: launches `explorer.exe ms-screenclip:` and returns `Ok(None)` immediately;
///   the caller then waits for the snip with [`wait_for_snip`].
/// - Other platforms: returns `Err`.
pub fn capture_screenshot(dir: &Path) -> Result<Option<PathBuf>, String> {
    #[cfg(target_os = "macos")]
    {
        fs::create_dir_all(dir).map_err(|e| format!("Failed to create paste cache dir: {e}"))?;
        let target = dir.join(format!("shot-{}.png", unique_stamp()));
        let status = std::process::Command::new("screencapture")
            .arg("-i")
            .arg("-x")
            .arg(&target)
            .status()
            .map_err(|e| format!("Failed to launch screencapture: {e}"))?;
        if !status.success() {
            let _ = fs::remove_file(&target);
            return Ok(None);
        }
        if target.is_file() && fs::metadata(&target).map(|m| m.len() > 0).unwrap_or(false) {
            Ok(Some(target))
        } else {
            let _ = fs::remove_file(&target);
            Ok(None)
        }
    }
    #[cfg(target_os = "windows")]
    {
        let _ = dir;
        std::process::Command::new("explorer.exe")
            .arg("ms-screenclip:")
            .spawn()
            .map_err(|e| format!("Failed to open Windows Snipping Tool: {e}"))?;
        Ok(None)
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = dir;
        Err("Screenshot is not supported on this platform".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wait_for_snip_returns_the_snip_or_stops() {
        use std::time::Duration;
        let ms = Duration::from_millis;
        let mut looks = 0;
        let got = wait_for_snip(
            || {
                looks += 1;
                Ok(if looks < 3 { SnipPoll::Waiting } else { SnipPoll::Ready("a.png".into()) })
            },
            ms(1),
            ms(5000),
        );
        assert_eq!(got.unwrap(), Some(PathBuf::from("a.png")));
        assert_eq!(wait_for_snip(|| Ok(SnipPoll::Cancelled), ms(1), ms(5000)).unwrap(), None);
        assert_eq!(wait_for_snip(|| Ok(SnipPoll::Waiting), ms(1), ms(5)).unwrap(), None);
        assert!(wait_for_snip(|| Err("disk full".into()), ms(1), ms(5000)).is_err());
    }

    fn tmp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("bv-birdid-media-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn saves_valid_png_and_cleans_up_only_inside_dir() {
        let dir = tmp("png");
        let outside = std::env::temp_dir().join(format!("bv-outside-{}.txt", std::process::id()));
        fs::write(&outside, b"keep").unwrap();

        let rgba = [255u8, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255];
        let saved = save_rgba_as_png(&dir, 2, 2, &rgba).unwrap();
        assert!(saved.is_file());
        let bytes = fs::read(&saved).unwrap();
        assert_eq!(&bytes[..8], b"\x89PNG\r\n\x1a\n");

        remove_paste_file(&dir, &outside);
        assert!(outside.is_file());

        remove_paste_file(&dir, &saved);
        assert!(!saved.exists());

        let _ = fs::remove_file(&outside);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn rejects_invalid_rgba_dimensions() {
        let dir = tmp("invalid");
        assert!(save_rgba_as_png(&dir, 0, 2, &[]).is_err());
        assert!(save_rgba_as_png(&dir, 2, 2, &[0u8; 4]).is_err());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn rapid_saves_produce_distinct_filenames_without_collision() {
        let dir = tmp("unique-seq");
        let p1 = save_dropped_bytes(&dir, "a.jpg", b"first-payload").unwrap();
        let p2 = save_dropped_bytes(&dir, "a.jpg", b"second-payload").unwrap();
        assert_ne!(p1, p2, "same-millisecond saves must use distinct sequence numbers");
        assert_eq!(fs::read(&p1).unwrap(), b"first-payload");
        assert_eq!(fs::read(&p2).unwrap(), b"second-payload");
        let _ = fs::remove_dir_all(&dir);
    }
}
