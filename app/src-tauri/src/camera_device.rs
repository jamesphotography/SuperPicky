//! Cross-platform abstraction for direct-connected camera/action-cam devices
//! (MTP/PTP devices such as GoPro, DJI Osmo Pocket, etc. that do not mount as
//! filesystem volumes on macOS or lack drive letters on Windows).
//!
//! Platform backends:
//! - macOS: `camera_mac` (`ImageCaptureCore.framework`)
//! - Windows (planned layer 2): WPD (`PortableDeviceApi`)

use std::io;
use std::path::Path;
use std::sync::atomic::AtomicBool;

#[cfg(target_os = "macos")]
use crate::camera_mac as imp;

/// Virtual source prefix for macOS ImageCaptureCore devices.
pub const IC_PREFIX: &str = "ic://";

/// Returns true if `source` identifies a direct-connected camera device rather
/// than a local filesystem path.
pub fn is_device_source(source: &str) -> bool {
    source.starts_with(IC_PREFIX)
}

#[derive(Clone, Debug)]
pub struct CameraDeviceInfo {
    /// Virtual source identifier, e.g. `ic://<uuid>`.
    pub id: String,
    /// Human-readable device name, e.g. `"HERO13 Black"` or `"Osmo Pocket 4"`.
    pub name: String,
    /// Transport label for UI badge, e.g. `"USB"`.
    pub transport: String,
}

#[derive(Clone, Debug)]
pub struct DeviceFile {
    /// Virtual source identifier (`ic://<uuid>`).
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
    #[cfg(target_os = "macos")]
    imp::init();
}

/// Lists currently connected non-mass-storage camera devices (MTP/PTP).
pub fn list_devices() -> Vec<CameraDeviceInfo> {
    #[cfg(target_os = "macos")]
    {
        imp::list_devices()
    }
    #[cfg(not(target_os = "macos"))]
    {
        Vec::new()
    }
}

/// Opens a session (if not already open) and returns all media files on the device.
/// When `force_refresh` is false and the session catalog is already loaded, reuses
/// the cached catalog so `ingest_start` does not re-enumerate over USB.
pub fn scan_device(device_id: &str, force_refresh: bool) -> Result<Vec<DeviceFile>, String> {
    #[cfg(target_os = "macos")]
    {
        imp::scan_device(device_id, force_refresh)
    }
    #[cfg(not(target_os = "macos"))]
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
    #[cfg(target_os = "macos")]
    {
        imp::read_file_stream(device_id, file_id, expected_size, cancel, on_chunk)
    }
    #[cfg(not(target_os = "macos"))]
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
    #[cfg(target_os = "macos")]
    {
        imp::download_file_to(device_id, file_id, dest_dir, save_as_name, cancel)
    }
    #[cfg(not(target_os = "macos"))]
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
    #[cfg(target_os = "macos")]
    {
        imp::close_session(device_id)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = device_id;
        Ok(())
    }
}

/// Closes all open camera sessions (e.g. when the ingest dialog closes) so
/// other apps like FCPX or Photos are not blocked from accessing the camera.
pub fn close_all_sessions() {
    #[cfg(target_os = "macos")]
    imp::close_all_sessions();
}
