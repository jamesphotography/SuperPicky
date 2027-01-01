//! Cross-platform abstraction for direct-connected camera/action-cam devices
//! (MTP/PTP devices such as GoPro, DJI Osmo Pocket, etc. that do not mount as
//! filesystem volumes on macOS or lack drive letters on Windows).
//!
//! Platform backends:
//! - macOS: `camera_mac` (`ImageCaptureCore.framework`, `ic://` prefix)
//! - Windows: `camera_win` (WPD `PortableDeviceApi`, `wpd://` prefix)

use std::io;
use std::path::Path;
use std::sync::atomic::AtomicBool;

#[cfg(target_os = "macos")]
use crate::camera_mac as imp;
#[cfg(target_os = "windows")]
use crate::camera_win as imp;

/// Virtual source prefix for macOS ImageCaptureCore devices.
pub const IC_PREFIX: &str = "ic://";
/// Virtual source prefix for Windows Portable Devices (WPD / MTP / PTP).
#[allow(dead_code)]
pub const WPD_PREFIX: &str = "wpd://";

/// Returns true if `source` identifies a direct-connected camera device rather
/// than a local filesystem path.
pub fn is_device_source(source: &str) -> bool {
    source.starts_with(IC_PREFIX) || source.starts_with(WPD_PREFIX)
}

#[derive(Clone, Debug)]
pub struct CameraDeviceInfo {
    /// Virtual source identifier, e.g. `ic://<uuid>` or `wpd://<pnp_id>`.
    pub id: String,
    /// Human-readable device name, e.g. `"HERO13 Black"` or `"Osmo Pocket 4"`.
    pub name: String,
    /// Transport label for UI badge, e.g. `"USB"`.
    pub transport: String,
}

#[derive(Clone, Debug)]
pub struct DeviceFile {
    /// Virtual source identifier (`ic://<uuid>` or `wpd://<pnp_id>`).
    pub device_id: String,
    /// Opaque per-session handle identifying the file on the device.
    pub file_id: String,
    /// Relative folder path inside the device (forward slashes), e.g. `"DCIM/100GOPRO"`.
    pub rel_dir: String,
    /// Base file name, e.g. `"GX010001.MP4"`.
    pub file_name: String,
    /// File size in bytes.
    pub size: u64,
    /// File modification time in milliseconds since UNIX epoch (fallback: creation time).
    pub mtime_ms: u64,
    /// Capture/creation time in seconds since UNIX epoch (for date-folder layout).
    pub creation_secs: i64,
}

/// Starts background device discovery so USB cameras are already known before
/// the user opens the ingest dialog. Safe to call multiple times.
pub fn init() {
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    imp::init();
}

/// Lists currently connected non-mass-storage camera devices (MTP/PTP).
pub fn list_devices() -> Vec<CameraDeviceInfo> {
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    {
        imp::list_devices()
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        Vec::new()
    }
}

/// Opens a session (if not already open) and returns all media files on the device.
/// When `force_refresh` is false and the session catalog is already loaded, reuses
/// the cached catalog so `ingest_start` does not re-enumerate over USB.
pub fn scan_device(device_id: &str, force_refresh: bool) -> Result<Vec<DeviceFile>, String> {
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    {
        imp::scan_device(device_id, force_refresh)
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = (device_id, force_refresh);
        Err("direct camera devices are not supported on this platform yet".to_string())
    }
}

/// Streams a remote file in chunks to `on_chunk`.
/// Returns `io::ErrorKind::Unsupported` if the device firmware does not support
/// partial reads, allowing the caller to fall back to `download_file_to`.
pub fn read_file_stream(
    device_id: &str,
    file_id: &str,
    expected_size: u64,
    cancel: &AtomicBool,
    on_chunk: &mut dyn FnMut(&[u8]) -> io::Result<()>,
) -> io::Result<()> {
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    {
        imp::read_file_stream(device_id, file_id, expected_size, cancel, on_chunk)
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = (device_id, file_id, expected_size, cancel, on_chunk);
        Err(io::Error::new(
            io::ErrorKind::Unsupported,
            "direct camera devices are not supported on this platform yet",
        ))
    }
}

/// Downloads a remote file directly into `dest_dir` with filename `save_as_name`.
/// Used as a fallback when a device firmware does not support chunked reads.
pub fn download_file_to(
    device_id: &str,
    file_id: &str,
    dest_dir: &Path,
    save_as_name: &str,
    cancel: &AtomicBool,
) -> io::Result<()> {
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    {
        imp::download_file_to(device_id, file_id, dest_dir, save_as_name, cancel)
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = (device_id, file_id, dest_dir, save_as_name, cancel);
        Err(io::Error::new(
            io::ErrorKind::Unsupported,
            "direct camera devices are not supported on this platform yet",
        ))
    }
}

/// Closes the active session for `device_id` (and ejects if supported).
pub fn close_session(device_id: &str) -> Result<(), String> {
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    {
        imp::close_session(device_id)
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = device_id;
        Ok(())
    }
}

/// Closes all open camera sessions (e.g. when the ingest dialog closes) so
/// other apps like FCPX or Photos are not blocked from accessing the camera.
pub fn close_all_sessions() {
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    imp::close_all_sessions();
}

/// Cross-platform pure helpers used by `camera_win` (kept platform-independent
/// so every parsing & filtering edge case is unit-tested on macOS too).
#[allow(dead_code)]
pub mod wpd_util {
    /// Returns true if a Windows WPD PnP device ID represents a normal mounted
    /// mass-storage volume (which already has a drive letter and is handled by
    /// `ingest::detect_cards`), rather than an MTP/PTP camera.
    pub fn is_mass_storage_pnp_id(pnp_id: &str) -> bool {
        let low = pnp_id.to_ascii_lowercase();
        // 带文件系统的卷都挂在 wpdbusenum 总线下（旧系统叫 wpdbusenumroot），MTP/PTP 相机不在
        // Volumes with a file system sit on the wpdbusenum bus (wpdbusenumroot on older Windows);
        // MTP/PTP cameras do not
        low.contains("wpdbusenum")
            || low.contains("storage#volume")
            || low.contains("usbstor#")
            || low.contains("sdbus#")
    }

    /// Converts an OLE Automation `VT_DATE` (days since 1899-12-30 00:00:00)
    /// into UNIX epoch seconds.
    pub fn ole_date_to_unix_secs(ole_days: f64) -> Option<i64> {
        if !ole_days.is_finite() || ole_days < 25_569.0 {
            return None;
        }
        // 1970-01-01 is day 25569.0 in OLE Automation date.
        let secs = ((ole_days - 25_569.0) * 86_400.0).round() as i64;
        (secs > 0).then_some(secs)
    }

    /// Parses common WPD / MTP date strings into UNIX epoch seconds (UTC-like):
    /// - `"2026/12/13:14:25:30.000"` (WPD string format)
    /// - `"20261213T142530"` (MTP/PTP DateTime)
    /// - `"2026-12-13T14:25:30"` / `"2026:12:13 14:25:30"`
    pub fn parse_wpd_datetime_secs(raw: &str) -> Option<i64> {
        let digits: Vec<u8> = raw
            .bytes()
            .filter(|b| b.is_ascii_digit())
            .take(14)
            .collect();
        if digits.len() < 8 {
            return None;
        }
        let num = |a: usize, b: usize| -> Option<i32> {
            std::str::from_utf8(&digits[a..b]).ok()?.parse().ok()
        };
        let year = num(0, 4)?;
        let month = num(4, 6)?;
        let day = num(6, 8)?;
        let (hour, min, sec) = if digits.len() >= 14 {
            (num(8, 10)?, num(10, 12)?, num(12, 14)?)
        } else {
            (0, 0, 0)
        };
        if !(1970..=2200).contains(&year)
            || !(1..=12).contains(&month)
            || !(1..=31).contains(&day)
            || !(0..=23).contains(&hour)
            || !(0..=59).contains(&min)
            || !(0..=60).contains(&sec)
        {
            return None;
        }
        let days = days_from_civil(year, month as u32, day as u32);
        Some(days * 86_400 + (hour as i64) * 3600 + (min as i64) * 60 + (sec as i64))
    }

    /// Howard Hinnant's civil-to-days algorithm (days since 1970-01-01).
    fn days_from_civil(year: i32, month: u32, day: u32) -> i64 {
        let y = (year as i64) - i64::from(month <= 2);
        let era = if y >= 0 { y } else { y - 399 } / 400;
        let yoe = (y - era * 400) as u64;
        let m = month as u64;
        let d = day as u64;
        let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
        let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
        era * 146_097 + (doe as i64) - 719_468
    }

    /// Joins a parent relative directory and child folder name with forward slashes.
    pub fn join_rel_dir(parent: &str, child: &str) -> String {
        let clean = child.trim().trim_matches(|c| c == '/' || c == '\\');
        if clean.is_empty() {
            return parent.to_string();
        }
        if parent.is_empty() {
            clean.to_string()
        } else {
            format!("{parent}/{clean}")
        }
    }
}

#[cfg(test)]
mod tests {
    use super::wpd_util::*;
    use super::*;

    #[test]
    fn recognizes_both_ic_and_wpd_sources() {
        assert!(is_device_source("ic://abc"));
        assert!(is_device_source("wpd://\\\\?\\usb#vid_2672"));
        assert!(!is_device_source("/Volumes/EOS_DIGITAL"));
        assert!(!is_device_source("E:\\DCIM"));
    }

    #[test]
    fn filters_mass_storage_pnp_ids_but_keeps_mtp_cameras() {
        assert!(is_mass_storage_pnp_id(
            r"\\?\wpdbusenumroot#umb#2&37c186b&0&storage#volume#_??_usbstor#disk"
        ));
        assert!(is_mass_storage_pnp_id(r"\\?\usbstor#disk&ven_sandisk"));
        // Windows 10/11 上读卡器里的卡：只有卷的 GUID，没有 usbstor 字样（#218）
        // A card in a reader on Windows 10/11: just the volume's GUID, no "usbstor" (#218)
        assert!(is_mass_storage_pnp_id(
            r"\\?\swd#wpdbusenum#{0c5e8e3a-1f2b-11ee-9c55-806e6f6e6963}#0000000000100000#{6ac27878-a6fa-4155-ba85-f98f491d4f33}"
        ));
        assert!(!is_mass_storage_pnp_id(
            r"\\?\usb#vid_2672&pid_0059&mi_00#7&1a2b3c4d&0&0000#{6ac27878-a6fa-4155-ba85-f98f491d4f33}"
        ));
    }

    #[test]
    fn parses_wpd_and_ole_dates() {
        // 2026-12-13 14:25:30 UTC
        let expected = parse_wpd_datetime_secs("2026-12-13T14:25:30").unwrap();
        assert_eq!(
            parse_wpd_datetime_secs("2026/12/13:14:25:30.000"),
            Some(expected)
        );
        assert_eq!(parse_wpd_datetime_secs("20261213T142530"), Some(expected));
        assert_eq!(parse_wpd_datetime_secs("garbage"), None);

        // 1970-01-02 00:00:00 -> OLE 25570.0 -> 86400s
        assert_eq!(ole_date_to_unix_secs(25_570.0), Some(86_400));
        assert_eq!(ole_date_to_unix_secs(0.0), None);
    }

    #[test]
    fn joins_relative_dirs_cleanly() {
        assert_eq!(join_rel_dir("", "DCIM"), "DCIM");
        assert_eq!(join_rel_dir("DCIM", "100GOPRO"), "DCIM/100GOPRO");
        assert_eq!(join_rel_dir("DCIM", "/100GOPRO\\"), "DCIM/100GOPRO");
    }
}
