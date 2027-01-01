//! Windows direct camera device access via WPD (`PortableDeviceApi`).
//!
//! Supports MTP/PTP cameras and action cams (GoPro, DJI Osmo Pocket, etc.)
//! that do not expose a drive letter on Windows.
//!
//! Architecture:
//! - COM is initialized per call with `COINIT_MULTITHREADED` via an RAII guard
//!   (respecting threads already initialized in STA via `RPC_E_CHANGED_MODE`).
//! - Mounted mass-storage volumes with drive letters are skipped using
//!   `wpd_util::is_mass_storage_pnp_id` so cards are not listed twice.
//! - Scanned file catalogs are cached per `wpd://<pnp_id>` so `ingest_start`
//!   reuses the catalog without re-enumerating over USB.
//! - File transfers stream directly via `IPortableDeviceResources::GetStream`
//!   in chunks, checking `cancel` between reads.

use std::collections::HashMap;
use std::fs::File;
use std::io::{self, Write};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};

use windows::Win32::Devices::PortableDevices::{
    IEnumPortableDeviceObjectIDs, IPortableDevice, IPortableDeviceContent,
    IPortableDeviceKeyCollection, IPortableDeviceManager, IPortableDeviceProperties,
    IPortableDeviceValues, PortableDeviceFTM, PortableDeviceKeyCollection, PortableDeviceManager,
    PortableDeviceValues, WPD_CLIENT_DESIRED_ACCESS, WPD_CLIENT_MAJOR_VERSION,
    WPD_CLIENT_MINOR_VERSION, WPD_CLIENT_NAME, WPD_CLIENT_REVISION, WPD_CONTENT_TYPE_FOLDER,
    WPD_CONTENT_TYPE_FUNCTIONAL_OBJECT, WPD_DEVICE_OBJECT_ID, WPD_OBJECT_CONTENT_TYPE,
    WPD_OBJECT_DATE_CREATED, WPD_OBJECT_DATE_MODIFIED, WPD_OBJECT_NAME,
    WPD_OBJECT_ORIGINAL_FILE_NAME, WPD_OBJECT_SIZE, WPD_RESOURCE_DEFAULT,
};
use windows::Win32::Foundation::{GENERIC_READ, PROPERTYKEY, RPC_E_CHANGED_MODE, S_FALSE, S_OK};
use windows::Win32::System::Com::StructuredStorage::PropVariantClear;
use windows::Win32::System::Com::{
    CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx, CoTaskMemFree,
    CoUninitialize, IStream, STGM_READ,
};
use windows::Win32::System::Variant::{VT_DATE, VT_LPWSTR};
use windows::core::{HSTRING, PCWSTR, PWSTR};

use crate::camera_device::wpd_util::{
    is_mass_storage_pnp_id, join_rel_dir, ole_date_to_unix_secs, parse_wpd_datetime_secs,
};
use crate::camera_device::{CameraDeviceInfo, DeviceFile, WPD_PREFIX};

const MAX_WALK_DEPTH: usize = 8;
const ENUM_BATCH_SIZE: usize = 64;
const MIN_STREAM_BUF: usize = 64 << 10; // 64 KiB
const MAX_STREAM_BUF: usize = 2 << 20; // 2 MiB

/// Cached file catalogs keyed by `wpd://<pnp_id>`.
fn catalog_cache() -> &'static Mutex<HashMap<String, Vec<DeviceFile>>> {
    static CACHE: OnceLock<Mutex<HashMap<String, Vec<DeviceFile>>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

/// RAII COM initializer for worker threads.
struct ComGuard {
    should_uninit: bool,
}

impl ComGuard {
    fn init() -> io::Result<Self> {
        let hr = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
        if hr == S_OK || hr == S_FALSE {
            Ok(Self {
                should_uninit: true,
            })
        } else if hr == RPC_E_CHANGED_MODE {
            // Thread already initialized in STA; COM is usable, do not uninit.
            Ok(Self {
                should_uninit: false,
            })
        } else {
            Err(io::Error::other(format!("CoInitializeEx failed: {hr:?}")))
        }
    }
}

impl Drop for ComGuard {
    fn drop(&mut self) {
        if self.should_uninit {
            unsafe { CoUninitialize() };
        }
    }
}

/// Converts a COM-allocated `PWSTR` to `String` and frees it via `CoTaskMemFree`.
unsafe fn take_pwstr(ptr: PWSTR) -> String {
    if ptr.is_null() {
        return String::new();
    }
    let s = unsafe { ptr.to_string().unwrap_or_default() };
    unsafe { CoTaskMemFree(Some(ptr.0 as *const core::ffi::c_void)) };
    s
}

/// No-op on Windows: WPD enumerates on demand via `IPortableDeviceManager`.
pub fn init() {}

/// Lists connected non-mass-storage WPD (MTP/PTP) camera devices.
pub fn list_devices() -> Vec<CameraDeviceInfo> {
    let Ok(_com) = ComGuard::init() else {
        return Vec::new();
    };
    let manager: IPortableDeviceManager = match unsafe {
        CoCreateInstance(&PortableDeviceManager, None, CLSCTX_INPROC_SERVER)
    } {
        Ok(m) => m,
        Err(_) => return Vec::new(),
    };

    let mut count = 0u32;
    if unsafe { manager.GetDevices(std::ptr::null_mut(), &mut count) }.is_err() || count == 0 {
        return Vec::new();
    }

    let mut raw_ids = vec![PWSTR::null(); count as usize];
    if unsafe { manager.GetDevices(raw_ids.as_mut_ptr(), &mut count) }.is_err() {
        return Vec::new();
    }
    raw_ids.truncate(count as usize);

    let mut out = Vec::new();
    for ptr in raw_ids {
        let pnp_id = unsafe { take_pwstr(ptr) };
        if pnp_id.is_empty() || is_mass_storage_pnp_id(&pnp_id) {
            continue;
        }
        let name = friendly_name(&manager, &pnp_id).unwrap_or_else(|| "USB Camera".to_string());
        out.push(CameraDeviceInfo {
            id: format!("{WPD_PREFIX}{pnp_id}"),
            name,
            transport: "USB".to_string(),
        });
    }
    out
}

fn friendly_name(manager: &IPortableDeviceManager, pnp_id: &str) -> Option<String> {
    let id_w = HSTRING::from(pnp_id);
    let mut len = 0u32;
    unsafe { manager.GetDeviceFriendlyName(&id_w, PWSTR::null(), &mut len) }.ok()?;
    if len == 0 {
        return None;
    }
    let mut buf = vec![0u16; len as usize];
    unsafe { manager.GetDeviceFriendlyName(&id_w, PWSTR(buf.as_mut_ptr()), &mut len) }.ok()?;
    let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
    let name = String::from_utf16_lossy(&buf[..end]).trim().to_string();
    (!name.is_empty()).then_some(name)
}

fn open_device(pnp_id: &str) -> io::Result<IPortableDevice> {
    let client_info: IPortableDeviceValues = unsafe {
        CoCreateInstance(&PortableDeviceValues, None, CLSCTX_INPROC_SERVER)
            .map_err(|e| io::Error::other(format!("create client info: {e}")))?
    };
    unsafe {
        let _ = client_info.SetStringValue(&WPD_CLIENT_NAME, &HSTRING::from(crate::brand::NAME));
        let _ = client_info.SetUnsignedIntegerValue(&WPD_CLIENT_MAJOR_VERSION, 1);
        let _ = client_info.SetUnsignedIntegerValue(&WPD_CLIENT_MINOR_VERSION, 0);
        let _ = client_info.SetUnsignedIntegerValue(&WPD_CLIENT_REVISION, 0);
        let _ = client_info.SetUnsignedIntegerValue(&WPD_CLIENT_DESIRED_ACCESS, GENERIC_READ.0);
    }

    let device: IPortableDevice = unsafe {
        CoCreateInstance(&PortableDeviceFTM, None, CLSCTX_INPROC_SERVER)
            .map_err(|e| io::Error::other(format!("create PortableDeviceFTM: {e}")))?
    };
    let id_w = HSTRING::from(pnp_id);
    unsafe { device.Open(&id_w, &client_info) }
        .map_err(|e| io::Error::other(format!("open WPD device failed: {e}")))?;
    Ok(device)
}

fn build_scan_keys() -> io::Result<IPortableDeviceKeyCollection> {
    let keys: IPortableDeviceKeyCollection = unsafe {
        CoCreateInstance(&PortableDeviceKeyCollection, None, CLSCTX_INPROC_SERVER)
            .map_err(|e| io::Error::other(format!("create key collection: {e}")))?
    };
    for key in [
        &WPD_OBJECT_CONTENT_TYPE,
        &WPD_OBJECT_NAME,
        &WPD_OBJECT_ORIGINAL_FILE_NAME,
        &WPD_OBJECT_SIZE,
        &WPD_OBJECT_DATE_CREATED,
        &WPD_OBJECT_DATE_MODIFIED,
    ] {
        unsafe { keys.Add(key) }
            .map_err(|e| io::Error::other(format!("add property key: {e}")))?;
    }
    Ok(keys)
}

fn read_string_prop(vals: &IPortableDeviceValues, key: *const PROPERTYKEY) -> Option<String> {
    let pw = unsafe { vals.GetStringValue(key) }.ok()?;
    let s = unsafe { take_pwstr(pw) };
    (!s.is_empty()).then_some(s)
}

fn read_date_prop_secs(vals: &IPortableDeviceValues, key: *const PROPERTYKEY) -> Option<i64> {
    if let Some(s) = read_string_prop(vals, key)
        && let Some(secs) = parse_wpd_datetime_secs(&s)
    {
        return Some(secs);
    }
    let mut pv = unsafe { vals.GetValue(key) }.ok()?;
    let out = unsafe {
        let inner = &pv.Anonymous.Anonymous;
        if inner.vt == VT_DATE {
            ole_date_to_unix_secs(inner.Anonymous.date)
        } else if inner.vt == VT_LPWSTR && !inner.Anonymous.pwszVal.is_null() {
            let s = inner.Anonymous.pwszVal.to_string().unwrap_or_default();
            parse_wpd_datetime_secs(&s)
        } else {
            None
        }
    };
    let _ = unsafe { PropVariantClear(&mut pv) };
    out
}

fn enum_children(content: &IPortableDeviceContent, parent_id: PCWSTR) -> Vec<String> {
    let Ok(enumerator): Result<IEnumPortableDeviceObjectIDs, _> =
        (unsafe { content.EnumObjects(0, parent_id, None) })
    else {
        return Vec::new();
    };
    let mut ids = Vec::new();
    let mut batch = [PWSTR::null(); ENUM_BATCH_SIZE];
    loop {
        let mut fetched = 0u32;
        let hr = unsafe { enumerator.Next(&mut batch, &mut fetched) };
        if fetched == 0 {
            break;
        }
        for slot in batch.iter_mut().take(fetched as usize) {
            let id = unsafe { take_pwstr(*slot) };
            *slot = PWSTR::null();
            if !id.is_empty() {
                ids.push(id);
            }
        }
        if hr != S_OK {
            break;
        }
    }
    ids
}

#[allow(clippy::too_many_arguments)]
fn walk_object(
    device_id: &str,
    content: &IPortableDeviceContent,
    props: &IPortableDeviceProperties,
    keys: &IPortableDeviceKeyCollection,
    parent_id: PCWSTR,
    rel_dir: &str,
    depth: usize,
    out: &mut Vec<DeviceFile>,
) {
    if depth > MAX_WALK_DEPTH {
        return;
    }
    for obj_id in enum_children(content, parent_id) {
        let obj_w = HSTRING::from(&obj_id);
        let Ok(vals) = (unsafe { props.GetValues(&obj_w, keys) }) else {
            continue;
        };
        let content_type = unsafe { vals.GetGuidValue(&WPD_OBJECT_CONTENT_TYPE) }.ok();
        let orig_name = read_string_prop(&vals, &WPD_OBJECT_ORIGINAL_FILE_NAME);
        let disp_name = read_string_prop(&vals, &WPD_OBJECT_NAME);
        let name = orig_name.or(disp_name).unwrap_or_default();

        if content_type == Some(WPD_CONTENT_TYPE_FUNCTIONAL_OBJECT) {
            // Top-level storage (e.g. "SD Card" / "Internal Storage"): descend
            // without adding the storage label to `rel_dir` so paths start at DCIM/.
            walk_object(
                device_id,
                content,
                props,
                keys,
                PCWSTR(obj_w.as_ptr()),
                rel_dir,
                depth + 1,
                out,
            );
            continue;
        }

        if content_type == Some(WPD_CONTENT_TYPE_FOLDER) {
            if name.starts_with('.') {
                continue;
            }
            let next_dir = join_rel_dir(rel_dir, &name);
            walk_object(
                device_id,
                content,
                props,
                keys,
                PCWSTR(obj_w.as_ptr()),
                &next_dir,
                depth + 1,
                out,
            );
            continue;
        }

        if name.is_empty() || name.starts_with('.') {
            continue;
        }
        let size = unsafe { vals.GetUnsignedLargeIntegerValue(&WPD_OBJECT_SIZE) }.unwrap_or(0);
        let created = read_date_prop_secs(&vals, &WPD_OBJECT_DATE_CREATED);
        let modified = read_date_prop_secs(&vals, &WPD_OBJECT_DATE_MODIFIED);
        let creation_secs = created.or(modified).unwrap_or(0);
        let mtime_secs = modified.or(created).unwrap_or(creation_secs);
        let mtime_ms = (mtime_secs.max(0) as u64).saturating_mul(1000);

        out.push(DeviceFile {
            device_id: device_id.to_string(),
            file_id: obj_id,
            rel_dir: rel_dir.to_string(),
            file_name: name,
            size,
            mtime_ms,
            creation_secs,
        });
    }
}

pub fn scan_device(device_id: &str, force_refresh: bool) -> Result<Vec<DeviceFile>, String> {
    if !force_refresh
        && let Some(cached) = catalog_cache().lock().unwrap().get(device_id).cloned()
    {
        return Ok(cached);
    }

    let pnp_id = device_id
        .strip_prefix(WPD_PREFIX)
        .ok_or_else(|| format!("invalid WPD device id: {device_id}"))?;

    let _com = ComGuard::init().map_err(|e| e.to_string())?;
    let device = open_device(pnp_id).map_err(|e| e.to_string())?;
    let content = unsafe { device.Content() }.map_err(|e| format!("WPD Content: {e}"))?;
    let props = unsafe { content.Properties() }.map_err(|e| format!("WPD Properties: {e}"))?;
    let keys = build_scan_keys().map_err(|e| e.to_string())?;

    let mut files = Vec::new();
    walk_object(
        device_id,
        &content,
        &props,
        &keys,
        WPD_DEVICE_OBJECT_ID,
        "",
        0,
        &mut files,
    );
    let _ = unsafe { device.Close() };

    catalog_cache()
        .lock()
        .unwrap()
        .insert(device_id.to_string(), files.clone());
    Ok(files)
}

pub fn read_file_stream(
    device_id: &str,
    file_id: &str,
    expected_size: u64,
    cancel: &AtomicBool,
    on_chunk: &mut dyn FnMut(&[u8]) -> io::Result<()>,
) -> io::Result<()> {
    let pnp_id = device_id
        .strip_prefix(WPD_PREFIX)
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "invalid WPD device id"))?;

    let _com = ComGuard::init()?;
    let device = open_device(pnp_id)?;
    let res = (|| -> io::Result<()> {
        let content =
            unsafe { device.Content() }.map_err(|e| io::Error::other(format!("WPD Content: {e}")))?;
        let resources = unsafe { content.Transfer() }
            .map_err(|e| io::Error::other(format!("WPD Transfer: {e}")))?;

        let obj_w = HSTRING::from(file_id);
        let mut optimal_buf = 0u32;
        let mut stream: Option<IStream> = None;
        unsafe {
            resources.GetStream(
                &obj_w,
                &WPD_RESOURCE_DEFAULT,
                STGM_READ.0,
                &mut optimal_buf,
                &mut stream,
            )
        }
        .map_err(|e| io::Error::other(format!("WPD GetStream: {e}")))?;

        let stream = stream
            .ok_or_else(|| io::Error::other("WPD GetStream returned null IStream"))?;
        let buf_len = (optimal_buf as usize).clamp(MIN_STREAM_BUF, MAX_STREAM_BUF);
        let mut buf = vec![0u8; buf_len];
        let mut total = 0u64;

        loop {
            if cancel.load(Ordering::Relaxed) {
                return Err(io::Error::new(io::ErrorKind::Interrupted, "cancelled"));
            }
            let mut read = 0u32;
            let hr = unsafe {
                stream.Read(
                    buf.as_mut_ptr() as *mut core::ffi::c_void,
                    buf.len() as u32,
                    Some(&mut read),
                )
            };
            if hr.is_err() {
                return Err(io::Error::other(format!("WPD IStream::Read failed: {hr:?}")));
            }
            if read == 0 {
                break;
            }
            on_chunk(&buf[..read as usize])?;
            total = total.saturating_add(read as u64);
        }

        if expected_size > 0 && total < expected_size {
            return Err(io::Error::new(
                io::ErrorKind::UnexpectedEof,
                format!("WPD short read: expected {expected_size} bytes, got {total}"),
            ));
        }
        Ok(())
    })();

    let _ = unsafe { device.Close() };
    res
}

pub fn download_file_to(
    device_id: &str,
    file_id: &str,
    dest_dir: &Path,
    save_as_name: &str,
    cancel: &AtomicBool,
) -> io::Result<()> {
    let dst = dest_dir.join(save_as_name);
    let mut file = File::create(&dst)?;
    let res = read_file_stream(device_id, file_id, 0, cancel, &mut |chunk| {
        file.write_all(chunk)
    });
    if res.is_err() {
        let _ = std::fs::remove_file(&dst);
    } else {
        file.flush()?;
    }
    res
}

pub fn close_session(device_id: &str) -> Result<(), String> {
    catalog_cache().lock().unwrap().remove(device_id);
    Ok(())
}

pub fn close_all_sessions() {
    catalog_cache().lock().unwrap().clear();
}
