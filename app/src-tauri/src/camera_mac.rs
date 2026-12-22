//! macOS direct camera device access via `ImageCaptureCore.framework`
//! (supports GoPro, DJI Osmo Pocket, iPhone, PTP/MTP cameras that do not mount
//! under `/Volumes`).
//!
//! Architecture:
//! - A single dedicated OS thread (`camera-ic-loop`) owns the `ICDeviceBrowser`,
//!   all `ICCameraDevice` / `ICCameraFile` instances, and pumps `NSRunLoop`.
//! - No Objective-C objects ever cross threads; Rust callers communicate with
//!   the loop thread via `mpsc` channels.
//! - Async transfers (`requestReadDataAtOffset:length:completion:` and
//!   `requestDownloadWithOptions:completion:`) are dispatched on the loop thread
//!   and deliver results via GCD completion blocks directly to the caller's
//!   one-shot channel, so the RunLoop never blocks during USB I/O.

use std::collections::HashMap;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use block2::RcBlock;
use objc2::rc::Retained;
use objc2::runtime::{AnyObject, ProtocolObject};
use objc2::{define_class, msg_send, AnyThread, DefinedClass, Message};
use objc2_foundation::{
    NSArray, NSData, NSDate, NSDefaultRunLoopMode, NSDictionary, NSError, NSNumber, NSObject,
    NSObjectProtocol, NSRunLoop, NSString, NSURL,
};
use objc2_image_capture_core::{
    ICCameraDevice, ICCameraDeviceDelegate, ICCameraFile, ICCameraItem, ICDevice, ICDeviceBrowser,
    ICDeviceBrowserDelegate, ICDeviceDelegate, ICDeviceLocationTypeMask, ICDeviceTypeMask,
    ICDownloadOption, ICDownloadsDirectoryURL, ICOverwrite, ICSaveAsFilename,
    ICTransportTypeExFAT, ICTransportTypeMassStorage,
};

use crate::camera_device::{CameraDeviceInfo, DeviceFile, IC_PREFIX};

/// Chunk size for `requestReadDataAtOffset:length:completion:`.
const READ_CHUNK_BYTES: u64 = 2 << 20; // 2 MiB
/// Timeout for opening a session and receiving the full content catalog.
const CATALOG_TIMEOUT: Duration = Duration::from_secs(20);
/// Timeout per 2 MiB read chunk before declaring the USB transfer stalled.
const CHUNK_TIMEOUT: Duration = Duration::from_secs(30);
/// Timeout for a full-file fallback download.
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(600);
/// Max parent-folder hops when constructing relative paths (untrusted device guard).
const MAX_FOLDER_DEPTH: usize = 16;

// ---------------------------------------------------------------------------
// Command / handle channel to the dedicated ImageCaptureCore RunLoop thread
// ---------------------------------------------------------------------------

enum Cmd {
    ListDevices(mpsc::SyncSender<Vec<CameraDeviceInfo>>),
    ScanDevice {
        device_id: String,
        force_refresh: bool,
        reply: mpsc::SyncSender<Result<Vec<DeviceFile>, String>>,
    },
    StartReadChunk {
        device_id: String,
        file_id: String,
        offset: u64,
        length: u64,
        reply: mpsc::SyncSender<Result<Vec<u8>, String>>,
    },
    StartDownload {
        device_id: String,
        file_id: String,
        dest_dir: PathBuf,
        save_as_name: String,
        reply: mpsc::SyncSender<Result<String, String>>,
    },
    CancelDownload {
        device_id: String,
    },
    CloseSession {
        device_id: String,
        reply: mpsc::SyncSender<Result<(), String>>,
    },
    CloseAllSessions,
}

static MANAGER: OnceLock<mpsc::Sender<Cmd>> = OnceLock::new();

fn sender() -> &'static mpsc::Sender<Cmd> {
    MANAGER.get_or_init(|| {
        let (tx, rx) = mpsc::channel::<Cmd>();
        let (ready_tx, ready_rx) = mpsc::sync_channel::<()>(1);
        std::thread::Builder::new()
            .name("camera-ic-loop".to_string())
            .spawn(move || run_loop_thread(rx, ready_tx))
            .expect("spawn camera-ic-loop thread");
        let _ = ready_rx.recv_timeout(Duration::from_secs(3));
        tx
    })
}

pub fn init() {
    let _ = sender();
}

pub fn list_devices() -> Vec<CameraDeviceInfo> {
    let (tx, rx) = mpsc::sync_channel(1);
    if sender().send(Cmd::ListDevices(tx)).is_err() {
        return Vec::new();
    }
    rx.recv_timeout(Duration::from_secs(3)).unwrap_or_default()
}

pub fn scan_device(device_id: &str, force_refresh: bool) -> Result<Vec<DeviceFile>, String> {
    let (tx, rx) = mpsc::sync_channel(1);
    sender()
        .send(Cmd::ScanDevice {
            device_id: device_id.to_string(),
            force_refresh,
            reply: tx,
        })
        .map_err(|_| "camera service unavailable".to_string())?;
    rx.recv_timeout(CATALOG_TIMEOUT + Duration::from_secs(2))
        .unwrap_or_else(|_| Err("timed out waiting for camera device".to_string()))
}

pub fn read_file_stream(
    device_id: &str,
    file_id: &str,
    expected_size: u64,
    cancel: &AtomicBool,
    on_chunk: &mut dyn FnMut(&[u8]) -> io::Result<()>,
) -> io::Result<()> {
    let mut offset = 0u64;
    while offset < expected_size {
        if cancel.load(Ordering::Relaxed) {
            return Err(io::Error::new(io::ErrorKind::Interrupted, "cancelled"));
        }
        let want = (expected_size - offset).min(READ_CHUNK_BYTES);
        let (tx, rx) = mpsc::sync_channel(1);
        sender()
            .send(Cmd::StartReadChunk {
                device_id: device_id.to_string(),
                file_id: file_id.to_string(),
                offset,
                length: want,
                reply: tx,
            })
            .map_err(|_| io::Error::other("camera service unavailable"))?;

        let deadline = Instant::now() + CHUNK_TIMEOUT;
        let data = loop {
            if cancel.load(Ordering::Relaxed) {
                return Err(io::Error::new(io::ErrorKind::Interrupted, "cancelled"));
            }
            match rx.recv_timeout(Duration::from_millis(200)) {
                Ok(Ok(bytes)) => break bytes,
                Ok(Err(msg)) => {
                    // If the very first chunk fails, signal Unsupported so ingest.rs
                    // can seamlessly fall back to `requestDownloadWithOptions`.
                    if offset == 0 {
                        return Err(io::Error::new(io::ErrorKind::Unsupported, msg));
                    }
                    return Err(io::Error::other(msg));
                }
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    if Instant::now() >= deadline {
                        if offset == 0 {
                            return Err(io::Error::new(
                                io::ErrorKind::Unsupported,
                                "chunk read timed out at offset 0",
                            ));
                        }
                        return Err(io::Error::new(
                            io::ErrorKind::TimedOut,
                            "camera USB read timed out",
                        ));
                    }
                }
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    return Err(io::Error::other("camera read channel disconnected"));
                }
            }
        };

        if data.is_empty() {
            if offset == 0 {
                return Err(io::Error::new(
                    io::ErrorKind::Unsupported,
                    "camera returned empty chunk at offset 0",
                ));
            }
            return Err(io::Error::new(
                io::ErrorKind::UnexpectedEof,
                format!("unexpected EOF from camera at {offset}/{expected_size}"),
            ));
        }

        on_chunk(&data)?;
        offset = offset.saturating_add(data.len() as u64);
    }
    Ok(())
}

pub fn download_file_to(
    device_id: &str,
    file_id: &str,
    dest_dir: &Path,
    save_as_name: &str,
    cancel: &AtomicBool,
) -> io::Result<()> {
    let (tx, rx) = mpsc::sync_channel(1);
    sender()
        .send(Cmd::StartDownload {
            device_id: device_id.to_string(),
            file_id: file_id.to_string(),
            dest_dir: dest_dir.to_path_buf(),
            save_as_name: save_as_name.to_string(),
            reply: tx,
        })
        .map_err(|_| io::Error::other("camera service unavailable"))?;

    let deadline = Instant::now() + DOWNLOAD_TIMEOUT;
    loop {
        if cancel.load(Ordering::Relaxed) {
            let _ = sender().send(Cmd::CancelDownload {
                device_id: device_id.to_string(),
            });
            return Err(io::Error::new(io::ErrorKind::Interrupted, "cancelled"));
        }
        match rx.recv_timeout(Duration::from_millis(200)) {
            Ok(Ok(_saved_name)) => return Ok(()),
            Ok(Err(msg)) => return Err(io::Error::other(msg)),
            Err(mpsc::RecvTimeoutError::Timeout) => {
                if Instant::now() >= deadline {
                    let _ = sender().send(Cmd::CancelDownload {
                        device_id: device_id.to_string(),
                    });
                    return Err(io::Error::new(
                        io::ErrorKind::TimedOut,
                        "camera download timed out",
                    ));
                }
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                return Err(io::Error::other("camera download channel disconnected"));
            }
        }
    }
}

pub fn close_session(device_id: &str) -> Result<(), String> {
    let (tx, rx) = mpsc::sync_channel(1);
    sender()
        .send(Cmd::CloseSession {
            device_id: device_id.to_string(),
            reply: tx,
        })
        .map_err(|_| "camera service unavailable".to_string())?;
    rx.recv_timeout(Duration::from_secs(5))
        .unwrap_or(Ok(()))
}

pub fn close_all_sessions() {
    let _ = sender().send(Cmd::CloseAllSessions);
}

// ---------------------------------------------------------------------------
// Loop-thread-only state and Objective-C delegate
// ---------------------------------------------------------------------------

struct PendingScan {
    reply: mpsc::SyncSender<Result<Vec<DeviceFile>, String>>,
    deadline: Instant,
}

struct DeviceSlot {
    id: String,
    name: String,
    transport: String,
    device: Retained<ICCameraDevice>,
    session_open: bool,
    opening: bool,
    catalog_ready: bool,
    files: Vec<DeviceFile>,
    file_handles: HashMap<String, Retained<ICCameraFile>>,
    pending_scans: Vec<PendingScan>,
}

struct LoopState {
    devices: HashMap<String, DeviceSlot>,
}

impl LoopState {
    fn new() -> Self {
        Self {
            devices: HashMap::new(),
        }
    }

    fn find_id_by_device(&self, dev: &ICDevice) -> Option<String> {
        let ptr = dev as *const ICDevice as usize;
        self.devices
            .iter()
            .find(|(_, slot)| {
                let slot_dev: &ICDevice = &slot.device;
                (slot_dev as *const ICDevice as usize) == ptr
            })
            .map(|(k, _)| k.clone())
    }
}

struct DelegateIvars {
    state: Mutex<LoopState>,
}

define_class!(
    #[unsafe(super(NSObject))]
    #[ivars = DelegateIvars]
    struct BvCameraDelegate;

    unsafe impl NSObjectProtocol for BvCameraDelegate {}

    unsafe impl ICDeviceBrowserDelegate for BvCameraDelegate {
        #[unsafe(method(deviceBrowser:didAddDevice:moreComing:))]
        fn browser_did_add_device(
            &self,
            _browser: &ICDeviceBrowser,
            device: &ICDevice,
            _more_coming: bool,
        ) {
            unsafe {
                let debug = std::env::var_os("BV_CAMERA_DEBUG").is_some();
                if debug {
                    eprintln!(
                        "[camera_mac] didAddDevice: name={:?} type={:?} transport={:?}",
                        device.name().map(|s| s.to_string()),
                        device.r#type(),
                        device.transportType().map(|s| s.to_string()),
                    );
                }
                let Ok(cam) = device.retain().downcast::<ICCameraDevice>() else {
                    if debug {
                        eprintln!("[camera_mac]   -> not ICCameraDevice, skipped");
                    }
                    return;
                };
                if is_mass_storage_camera(&cam) {
                    if debug {
                        eprintln!(
                            "[camera_mac]   -> mass storage (mountPoint={:?}), skipped",
                            cam.mountPoint().map(|s| s.to_string())
                        );
                    }
                    return;
                }
                let id = device_id_for(&cam);
                let name = cam
                    .name()
                    .map(|s| s.to_string())
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| "Camera".to_string());
                let transport = transport_label(&cam);

                // Attach self as delegate for session/catalog callbacks before locking.
                let proto: &ProtocolObject<dyn ICDeviceDelegate> =
                    ProtocolObject::from_ref(self);
                cam.setDelegate(Some(proto));

                let mut st = self.ivars().state.lock().unwrap_or_else(|e| e.into_inner());
                st.devices.entry(id.clone()).or_insert_with(|| DeviceSlot {
                    id,
                    name,
                    transport,
                    device: cam,
                    session_open: false,
                    opening: false,
                    catalog_ready: false,
                    files: Vec::new(),
                    file_handles: HashMap::new(),
                    pending_scans: Vec::new(),
                });
            }
        }

        #[unsafe(method(deviceBrowser:didRemoveDevice:moreGoing:))]
        fn browser_did_remove_device(
            &self,
            _browser: &ICDeviceBrowser,
            device: &ICDevice,
            _more_going: bool,
        ) {
            let mut st = self.ivars().state.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(id) = st.find_id_by_device(device)
                && let Some(mut slot) = st.devices.remove(&id)
            {
                for p in slot.pending_scans.drain(..) {
                    let _ = p.reply.send(Err("camera disconnected".to_string()));
                }
            }
        }

        #[unsafe(method(deviceBrowser:deviceDidChangeName:))]
        fn browser_device_did_change_name(&self, _browser: &ICDeviceBrowser, device: &ICDevice) {
            let new_name = unsafe { device.name() }.map(|s| s.to_string());
            let mut st = self.ivars().state.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(id) = st.find_id_by_device(device)
                && let Some(slot) = st.devices.get_mut(&id)
                && let Some(s) = new_name
                && !s.is_empty()
            {
                slot.name = s;
            }
        }
    }

    unsafe impl ICDeviceDelegate for BvCameraDelegate {
        #[unsafe(method(didRemoveDevice:))]
        fn device_did_remove(&self, device: &ICDevice) {
            let mut st = self.ivars().state.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(id) = st.find_id_by_device(device)
                && let Some(mut slot) = st.devices.remove(&id)
            {
                for p in slot.pending_scans.drain(..) {
                    let _ = p.reply.send(Err("camera disconnected".to_string()));
                }
            }
        }

        #[unsafe(method(device:didOpenSessionWithError:))]
        fn device_did_open_session(&self, device: &ICDevice, error: Option<&NSError>) {
            let mut st = self.ivars().state.lock().unwrap_or_else(|e| e.into_inner());
            let Some(id) = st.find_id_by_device(device) else {
                return;
            };
            let Some(slot) = st.devices.get_mut(&id) else {
                return;
            };
            slot.opening = false;
            if let Some(err) = error {
                slot.session_open = false;
                let msg = format_ic_error(err);
                for p in slot.pending_scans.drain(..) {
                    let _ = p.reply.send(Err(msg.clone()));
                }
            } else {
                slot.session_open = true;
                // Some devices are already 100% enumerated when the session opens.
                let pct = unsafe { slot.device.contentCatalogPercentCompleted() };
                if pct >= 100 {
                    slot.catalog_ready = true;
                    rebuild_catalog(slot);
                    let files = slot.files.clone();
                    for p in slot.pending_scans.drain(..) {
                        let _ = p.reply.send(Ok(files.clone()));
                    }
                }
            }
        }

        #[unsafe(method(device:didCloseSessionWithError:))]
        fn device_did_close_session(&self, device: &ICDevice, _error: Option<&NSError>) {
            let mut st = self.ivars().state.lock().unwrap_or_else(|e| e.into_inner());
            let Some(id) = st.find_id_by_device(device) else {
                return;
            };
            if let Some(slot) = st.devices.get_mut(&id) {
                slot.session_open = false;
                slot.opening = false;
                slot.catalog_ready = false;
                slot.files.clear();
                slot.file_handles.clear();
                for p in slot.pending_scans.drain(..) {
                    let _ = p.reply.send(Err("camera session closed".to_string()));
                }
            }
        }

        #[unsafe(method(device:didEncounterError:))]
        fn device_did_encounter_error(&self, device: &ICDevice, error: Option<&NSError>) {
            let Some(err) = error else { return };
            let mut st = self.ivars().state.lock().unwrap_or_else(|e| e.into_inner());
            let Some(id) = st.find_id_by_device(device) else {
                return;
            };
            if let Some(slot) = st.devices.get_mut(&id)
                && !slot.pending_scans.is_empty()
                && !slot.catalog_ready
            {
                let msg = format_ic_error(err);
                for p in slot.pending_scans.drain(..) {
                    let _ = p.reply.send(Err(msg.clone()));
                }
            }
        }
    }

    unsafe impl ICCameraDeviceDelegate for BvCameraDelegate {
        #[unsafe(method(deviceDidBecomeReadyWithCompleteContentCatalog:))]
        fn camera_did_become_ready(&self, device: &ICCameraDevice) {
            let mut st = self.ivars().state.lock().unwrap_or_else(|e| e.into_inner());
            let base: &ICDevice = device;
            let Some(id) = st.find_id_by_device(base) else {
                return;
            };
            let Some(slot) = st.devices.get_mut(&id) else {
                return;
            };
            slot.session_open = true;
            slot.opening = false;
            slot.catalog_ready = true;
            rebuild_catalog(slot);
            let files = slot.files.clone();
            for p in slot.pending_scans.drain(..) {
                let _ = p.reply.send(Ok(files.clone()));
            }
        }

        #[unsafe(method(cameraDevice:didAddItems:))]
        fn camera_did_add_items(&self, _camera: &ICCameraDevice, _items: &NSArray<ICCameraItem>) {}

        #[unsafe(method(cameraDevice:didRemoveItems:))]
        fn camera_did_remove_items(&self, _camera: &ICCameraDevice, _items: &NSArray<ICCameraItem>) {}

        #[unsafe(method(cameraDevice:didReceiveThumbnail:forItem:error:))]
        fn camera_did_receive_thumb(
            &self,
            _camera: &ICCameraDevice,
            _thumbnail: *mut objc2_core_graphics::CGImage,
            _item: &ICCameraItem,
            _error: Option<&NSError>,
        ) {}

        #[unsafe(method(cameraDevice:didReceiveMetadata:forItem:error:))]
        fn camera_did_receive_meta(
            &self,
            _camera: &ICCameraDevice,
            _metadata: Option<&NSDictionary>,
            _item: &ICCameraItem,
            _error: Option<&NSError>,
        ) {}

        #[unsafe(method(cameraDevice:didRenameItems:))]
        fn camera_did_rename_items(&self, _camera: &ICCameraDevice, _items: &NSArray<ICCameraItem>) {}

        #[unsafe(method(cameraDeviceDidChangeCapability:))]
        fn camera_did_change_cap(&self, _camera: &ICCameraDevice) {}

        #[unsafe(method(cameraDevice:didReceivePTPEvent:))]
        fn camera_did_receive_ptp(&self, _camera: &ICCameraDevice, _event_data: &NSData) {}

        #[unsafe(method(cameraDeviceDidRemoveAccessRestriction:))]
        fn camera_did_remove_restriction(&self, _device: &ICDevice) {}

        #[unsafe(method(cameraDeviceDidEnableAccessRestriction:))]
        fn camera_did_enable_restriction(&self, _device: &ICDevice) {}

        // Avoid USB thumbnail/metadata storms while enumerating large cards.
        #[unsafe(method(cameraDevice:shouldGetThumbnailOfItem:))]
        fn camera_should_get_thumb(&self, _camera: &ICCameraDevice, _item: &ICCameraItem) -> bool {
            false
        }

        #[unsafe(method(cameraDevice:shouldGetMetadataOfItem:))]
        fn camera_should_get_meta(&self, _camera: &ICCameraDevice, _item: &ICCameraItem) -> bool {
            false
        }
    }
);

impl BvCameraDelegate {
    fn new() -> Retained<Self> {
        let this = Self::alloc().set_ivars(DelegateIvars {
            state: Mutex::new(LoopState::new()),
        });
        unsafe { msg_send![super(this), init] }
    }
}

fn run_loop_thread(rx: mpsc::Receiver<Cmd>, ready_tx: mpsc::SyncSender<()>) {
    objc2::rc::autoreleasepool(|_| unsafe {
        let delegate = BvCameraDelegate::new();
        let browser = ICDeviceBrowser::new();
        let proto: &ProtocolObject<dyn ICDeviceBrowserDelegate> =
            ProtocolObject::from_ref(&*delegate);
        browser.setDelegate(Some(proto));
        let mask = ICDeviceTypeMask(ICDeviceTypeMask::Camera.0 | ICDeviceLocationTypeMask::Local.0);
        browser.setBrowsedDeviceTypeMask(mask);
        browser.start();
        if std::env::var_os("BV_CAMERA_DEBUG").is_some() {
            eprintln!(
                "[camera_mac] browser started: isBrowsing={} devices={:?}",
                browser.isBrowsing(),
                browser.devices().map(|d| d.count()),
            );
        }

        let _ = ready_tx.send(());

        let run_loop = NSRunLoop::currentRunLoop();
        loop {
            objc2::rc::autoreleasepool(|_| {
                // Drain all pending Rust commands.
                while let Ok(cmd) = rx.try_recv() {
                    handle_cmd(&delegate, cmd);
                }

                // Expire any timed-out catalog scans.
                expire_pending_scans(&delegate);

                // Pump RunLoop for up to 40 ms so ImageCaptureCore XPC callbacks run.
                let until = NSDate::dateWithTimeIntervalSinceNow(0.04);
                // 没有事件源时 runMode 立刻返回 false，不睡一下就会空转占满一个 CPU 核。
                // With no input source runMode returns false at once; without a sleep
                // this loop would spin and keep a whole CPU core busy.
                if !run_loop.runMode_beforeDate(NSDefaultRunLoopMode, &until) {
                    std::thread::sleep(Duration::from_millis(40));
                }
            });
        }
    });
}

fn expire_pending_scans(delegate: &BvCameraDelegate) {
    let now = Instant::now();
    let mut st = delegate
        .ivars()
        .state
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    for slot in st.devices.values_mut() {
        if slot.pending_scans.is_empty() {
            continue;
        }
        let mut keep = Vec::new();
        for p in slot.pending_scans.drain(..) {
            if now >= p.deadline {
                let _ = p.reply.send(Err(
                    "timed out waiting for camera catalog (check if camera is unlocked/awake)"
                        .to_string(),
                ));
            } else {
                keep.push(p);
            }
        }
        slot.pending_scans = keep;
    }
}

fn handle_cmd(delegate: &BvCameraDelegate, cmd: Cmd) {
    match cmd {
        Cmd::ListDevices(reply) => {
            let st = delegate
                .ivars()
                .state
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            let mut out: Vec<CameraDeviceInfo> = st
                .devices
                .values()
                .map(|s| CameraDeviceInfo {
                    id: s.id.clone(),
                    name: s.name.clone(),
                    transport: s.transport.clone(),
                })
                .collect();
            drop(st);
            out.sort_by(|a, b| a.name.cmp(&b.name));
            let _ = reply.send(out);
        }
        Cmd::ScanDevice {
            device_id,
            force_refresh,
            reply,
        } => {
            let device_to_open: Option<Retained<ICCameraDevice>> = {
                let mut st = delegate
                    .ivars()
                    .state
                    .lock()
                    .unwrap_or_else(|e| e.into_inner());
                let Some(slot) = st.devices.get_mut(&device_id) else {
                    let _ = reply.send(Err("camera device is not connected".to_string()));
                    return;
                };
                if slot.session_open && slot.catalog_ready {
                    if force_refresh {
                        rebuild_catalog(slot);
                    }
                    let _ = reply.send(Ok(slot.files.clone()));
                    return;
                }
                slot.pending_scans.push(PendingScan {
                    reply,
                    deadline: Instant::now() + CATALOG_TIMEOUT,
                });
                if !slot.session_open && !slot.opening {
                    slot.opening = true;
                    Some(slot.device.clone())
                } else {
                    None
                }
            };
            if let Some(dev) = device_to_open {
                unsafe {
                    dev.requestOpenSession();
                }
            }
        }
        Cmd::StartReadChunk {
            device_id,
            file_id,
            offset,
            length,
            reply,
        } => {
            let file: Retained<ICCameraFile> = {
                let st = delegate
                    .ivars()
                    .state
                    .lock()
                    .unwrap_or_else(|e| e.into_inner());
                let Some(slot) = st.devices.get(&device_id) else {
                    let _ = reply.send(Err("camera device disconnected".to_string()));
                    return;
                };
                let Some(f) = slot.file_handles.get(&file_id) else {
                    let _ = reply.send(Err("file handle not found on camera".to_string()));
                    return;
                };
                f.clone()
            };
            let block = RcBlock::new(move |data: *mut NSData, err: *mut NSError| {
                if !err.is_null() {
                    let e = unsafe { &*err };
                    let _ = reply.send(Err(format_ic_error(e)));
                    return;
                }
                if data.is_null() {
                    let _ = reply.send(Ok(Vec::new()));
                    return;
                }
                let ns_data = unsafe { &*data };
                let bytes = ns_data.to_vec();
                let _ = reply.send(Ok(bytes));
            });
            unsafe {
                file.requestReadDataAtOffset_length_completion(
                    offset as libc::off_t,
                    length as libc::off_t,
                    &block,
                );
            }
        }
        Cmd::StartDownload {
            device_id,
            file_id,
            dest_dir,
            save_as_name,
            reply,
        } => {
            let file: Retained<ICCameraFile> = {
                let st = delegate
                    .ivars()
                    .state
                    .lock()
                    .unwrap_or_else(|e| e.into_inner());
                let Some(slot) = st.devices.get(&device_id) else {
                    let _ = reply.send(Err("camera device disconnected".to_string()));
                    return;
                };
                let Some(f) = slot.file_handles.get(&file_id) else {
                    let _ = reply.send(Err("file handle not found on camera".to_string()));
                    return;
                };
                f.clone()
            };
            let Some(dir_str) = dest_dir.to_str() else {
                let _ = reply.send(Err("invalid destination directory path".to_string()));
                return;
            };
            unsafe {
                let dir_url = NSURL::fileURLWithPath_isDirectory(&NSString::from_str(dir_str), true);
                let save_name = NSString::from_str(&save_as_name);
                let overwrite = NSNumber::new_bool(true);

                let keys: &[&ICDownloadOption] =
                    &[ICDownloadsDirectoryURL, ICSaveAsFilename, ICOverwrite];
                let dir_obj: &AnyObject = &dir_url;
                let name_obj: &AnyObject = &save_name;
                let ow_obj: &AnyObject = &overwrite;
                let vals: &[&AnyObject] = &[dir_obj, name_obj, ow_obj];
                let opts = NSDictionary::from_slices(keys, vals);

                let block = RcBlock::new(move |saved_name: *mut NSString, err: *mut NSError| {
                    if !err.is_null() {
                        let e = &*err;
                        let _ = reply.send(Err(format_ic_error(e)));
                        return;
                    }
                    let name = if saved_name.is_null() {
                        String::new()
                    } else {
                        (&*saved_name).to_string()
                    };
                    let _ = reply.send(Ok(name));
                });
                let _ = file.requestDownloadWithOptions_completion(Some(&opts), &block);
            }
        }
        Cmd::CancelDownload { device_id } => {
            let dev = {
                let st = delegate
                    .ivars()
                    .state
                    .lock()
                    .unwrap_or_else(|e| e.into_inner());
                st.devices.get(&device_id).map(|s| s.device.clone())
            };
            if let Some(d) = dev {
                unsafe {
                    d.cancelDownload();
                }
            }
        }
        Cmd::CloseSession { device_id, reply } => {
            let dev_to_close = {
                let mut st = delegate
                    .ivars()
                    .state
                    .lock()
                    .unwrap_or_else(|e| e.into_inner());
                if let Some(slot) = st.devices.get_mut(&device_id)
                    && (slot.session_open || slot.opening)
                {
                    slot.session_open = false;
                    slot.opening = false;
                    slot.catalog_ready = false;
                    slot.files.clear();
                    slot.file_handles.clear();
                    Some(slot.device.clone())
                } else {
                    None
                }
            };
            if let Some(d) = dev_to_close {
                unsafe {
                    d.requestCloseSession();
                }
            }
            let _ = reply.send(Ok(()));
        }
        Cmd::CloseAllSessions => {
            let to_close: Vec<Retained<ICCameraDevice>> = {
                let mut st = delegate
                    .ivars()
                    .state
                    .lock()
                    .unwrap_or_else(|e| e.into_inner());
                let mut list = Vec::new();
                for slot in st.devices.values_mut() {
                    if slot.session_open || slot.opening {
                        slot.session_open = false;
                        slot.opening = false;
                        slot.catalog_ready = false;
                        slot.files.clear();
                        slot.file_handles.clear();
                        list.push(slot.device.clone());
                    }
                }
                list
            };
            for d in to_close {
                unsafe {
                    d.requestCloseSession();
                }
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

unsafe fn is_mass_storage_camera(cam: &ICCameraDevice) -> bool {
    unsafe {
        if cam.mountPoint().is_some() {
            return true;
        }
        if let Some(tt) = cam.transportType() {
            let s = tt.to_string();
            if s == ICTransportTypeMassStorage.to_string() || s == ICTransportTypeExFAT.to_string()
            {
                return true;
            }
        }
        false
    }
}

unsafe fn device_id_for(cam: &ICCameraDevice) -> String {
    unsafe {
        if let Some(uuid) = cam.UUIDString() {
            let s = uuid.to_string();
            if !s.is_empty() {
                return format!("{IC_PREFIX}{s}");
            }
        }
        if let Some(pid) = cam.persistentIDString() {
            let s = pid.to_string();
            if !s.is_empty() {
                return format!("{IC_PREFIX}{s}");
            }
        }
        let loc = cam.usbLocationID();
        let vid = cam.usbVendorID();
        let pid = cam.usbProductID();
        format!("{IC_PREFIX}usb-{vid:04x}-{pid:04x}-{loc:08x}")
    }
}

unsafe fn transport_label(cam: &ICCameraDevice) -> String {
    unsafe {
        let Some(tt) = cam.transportType() else {
            return "USB".to_string();
        };
        let s = tt.to_string();
        if s.contains("USB") {
            "USB".to_string()
        } else if s.contains("TCPIP") {
            "Wi-Fi".to_string()
        } else {
            "MTP/PTP".to_string()
        }
    }
}

fn format_ic_error(err: &NSError) -> String {
    let code = err.code();
    let desc = err.localizedDescription().to_string();
    // ICReturnDeviceAlreadyOpen = -9915, ICReturnCommunicationTimedOut = -21100
    if code == -9915 {
        return format!("设备已被其他应用占用（请先关闭系统「照片」/「图像捕捉」/ FCPX）: {desc}");
    }
    if desc.is_empty() {
        format!("ImageCapture error ({code})")
    } else {
        desc
    }
}

fn nsdate_secs(date: Option<Retained<NSDate>>) -> Option<i64> {
    let d = date?;
    let secs = d.timeIntervalSince1970();
    if secs.is_finite() && secs > 0.0 {
        Some(secs as i64)
    } else {
        None
    }
}

fn nsdate_ms(date: Option<Retained<NSDate>>) -> Option<u64> {
    let d = date?;
    let secs = d.timeIntervalSince1970();
    if secs.is_finite() && secs > 0.0 {
        Some((secs * 1000.0) as u64)
    } else {
        None
    }
}

unsafe fn rel_dir_for(item: &ICCameraItem) -> String {
    unsafe {
        let mut parts: Vec<String> = Vec::new();
        let mut cur = item.parentFolder();
        for _ in 0..MAX_FOLDER_DEPTH {
            let Some(folder) = cur else { break };
            if let Some(name) = folder.name() {
                let s = name.to_string();
                if !s.is_empty() && s != "/" {
                    parts.push(s);
                }
            }
            cur = folder.parentFolder();
        }
        parts.reverse();
        parts.join("/")
    }
}

fn rebuild_catalog(slot: &mut DeviceSlot) {
    slot.files.clear();
    slot.file_handles.clear();
    unsafe {
        let Some(media) = slot.device.mediaFiles() else {
            return;
        };
        let count = media.count();
        for idx in 0..count {
            let item = media.objectAtIndex(idx);
            let Ok(file) = item.downcast::<ICCameraFile>() else {
                continue;
            };
            let name = file
                .name()
                .or_else(|| file.originalFilename())
                .map(|s| s.to_string())
                .unwrap_or_default();
            if name.is_empty() || name.starts_with('.') {
                continue;
            }
            let rel_dir = rel_dir_for(&file);
            let size = file.fileSize().max(0) as u64;
            let creation_secs = nsdate_secs(file.exifCreationDate())
                .or_else(|| nsdate_secs(file.fileCreationDate()))
                .or_else(|| nsdate_secs(file.creationDate()))
                .or_else(|| nsdate_secs(file.modificationDate()))
                .unwrap_or(0);
            let mtime_ms = nsdate_ms(file.fileModificationDate())
                .or_else(|| nsdate_ms(file.modificationDate()))
                .or_else(|| nsdate_ms(file.fileCreationDate()))
                .or_else(|| nsdate_ms(file.creationDate()))
                .unwrap_or_else(|| (creation_secs.max(0) as u64) * 1000);

            let handle = file.ptpObjectHandle();
            let file_id = format!("{handle}:{idx}");
            slot.files.push(DeviceFile {
                device_id: slot.id.clone(),
                file_id: file_id.clone(),
                rel_dir,
                file_name: name,
                size,
                mtime_ms,
                creation_secs,
            });
            slot.file_handles.insert(file_id, file);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn delegate_registers_cleanly() {
        let _d = BvCameraDelegate::new();
    }

    #[test]
    #[ignore = "live hardware probe: run with --ignored --nocapture"]
    fn probe_connected_cameras() {
        init();
        let deadline = Instant::now() + Duration::from_secs(3);
        while Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(200));
            let devs = list_devices();
            if !devs.is_empty() {
                break;
            }
        }
        let devs = list_devices();
        println!("Found {} camera device(s):", devs.len());
        for d in &devs {
            println!("  id={} name={} transport={}", d.id, d.name, d.transport);
            match scan_device(&d.id, false) {
                Ok(files) => {
                    println!("  -> {} files:", files.len());
                    for f in files.iter().take(15) {
                        println!(
                            "     {}/{} ({} bytes, mtime_ms={}, creation_secs={})",
                            f.rel_dir, f.file_name, f.size, f.mtime_ms, f.creation_secs
                        );
                    }
                    let _ = close_session(&d.id);
                }
                Err(e) => println!("  -> scan error: {e}"),
            }
        }
    }
}
