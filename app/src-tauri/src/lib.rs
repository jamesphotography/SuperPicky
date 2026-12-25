mod aesthetics;
mod aesthetics_run;
mod apple_photos;
mod batch_rename;
mod birdid_media;
mod camera_device;
#[cfg(target_os = "macos")]
mod camera_mac;
#[cfg(target_os = "windows")]
mod camera_win;
mod capture;
mod diskcache;
mod drives;
mod editors;
mod exiftool;
mod fileops;
mod filter_index;
mod focus;
mod folder_drop;
mod folders;
mod ingest;
mod ingest_meta;
mod ingest_thumbs;
mod launch_open;
mod marks;
mod meta_editor;
mod previews;
mod quick_export;
mod replace;
mod scanner;
mod sound;
mod staging;
mod stats;
mod superpicky;
mod pano;
mod superpicky_engine;
mod engine_worker;
mod lightroom;
mod superpicky_run;
mod superpicky_writeback;
mod thumbs;
mod uncached;
mod update_check;
mod video;
mod watch;
mod second_screen;
mod window_state;
#[cfg(target_os = "macos")]
mod video_mac;
mod video_ffmpeg;

use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::menu::{MenuBuilder, MenuItem, MenuItemBuilder, PredefinedMenuItem, Submenu, SubmenuBuilder};
use tauri::{AppHandle, Emitter, Manager, State, Wry};

use previews::Previews;
use thumbs::{Stats, Thumbs};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Opened {
    generation: u64,
    root: String,
    /// Set when the folder is one of the user's standard folders.
    kind: Option<folders::Kind>,
    entries: Vec<scanner::Entry>,
    list_ms: f64,
}

/// Lists a folder and returns immediately; thumbnails come later via `thumb://`.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
async fn open_folder(
    path: String,
    recursive: bool,
    show_hidden: bool,
    disk_cache: bool,
    app: AppHandle,
    thumbs: State<'_, Arc<Thumbs>>,
    store: State<'_, Arc<marks::Store>>,
    watch: State<'_, Arc<watch::FolderWatch>>,
) -> Result<Opened, String> {
    let t = Instant::now();
    let root = PathBuf::from(&path);
    let kind = folders::standard_kind(&root);
    let watched = root.clone();
    let listing = tauri::async_runtime::spawn_blocking(move || scanner::list(&root, recursive, show_hidden))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| format!("{path}: {e}"))?;
    let stamps = listing.entries.iter().map(|e| (e.size, e.mtime)).collect();
    let generation = thumbs.set_folder(listing.paths.clone(), stamps, disk_cache);
    store.set_folder(generation, listing.paths, listing.xmp);
    let (watch, baseline) = (Arc::clone(&watch), watch::baseline(&listing.entries));
    // Not awaited: setting up must not delay the first thumbnails.
    tauri::async_runtime::spawn_blocking(move || {
        watch.start(generation, watched, recursive, show_hidden, baseline, move |change| {
            let _ = app.emit_to("main", "folder-changed", change);
        });
    });
    Ok(Opened { generation, root: path, kind, entries: listing.entries, list_ms: t.elapsed().as_secs_f64() * 1000.0 })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct OpenedCollection {
    opened: Opened,
    missing: usize,
}

#[tauri::command]
async fn open_collection(
    id: String,
    paths: Vec<String>,
    disk_cache: bool,
    thumbs: State<'_, Arc<Thumbs>>,
    store: State<'_, Arc<marks::Store>>,
    watch: State<'_, Arc<watch::FolderWatch>>,
) -> Result<OpenedCollection, String> {
    let t = Instant::now();
    let (listing, missing) = tauri::async_runtime::spawn_blocking(move || scanner::list_paths(&paths))
        .await
        .map_err(|e| e.to_string())?;
    let stamps = listing.entries.iter().map(|e| (e.size, e.mtime)).collect();
    let generation = thumbs.set_folder(listing.paths.clone(), stamps, disk_cache);
    store.set_folder(generation, listing.paths, listing.xmp);
    watch.stop(generation);
    Ok(OpenedCollection {
        opened: Opened {
            generation,
            root: format!("collection://{id}"),
            kind: None,
            entries: listing.entries,
            list_ms: t.elapsed().as_secs_f64() * 1000.0,
        },
        missing,
    })
}

/// Ratings, flags and labels from each entry's XMP (sidecar or embedded).
#[tauri::command]
async fn load_marks(generation: u64, store: State<'_, Arc<marks::Store>>) -> Result<Vec<Option<marks::Mark>>, String> {
    let store = Arc::clone(&store);
    tauri::async_runtime::spawn_blocking(move || store.load(generation).ok_or_else(|| "folder changed".to_string()))
        .await
        .map_err(|e| e.to_string())?
}

/// Call once the folder's marks have loaded: drops thumbnails and previews of entries
/// whose XMP rotates them (made before the rotation was known); returns those indices.
#[tauri::command]
fn refresh_oriented(generation: u64, thumbs: State<'_, Arc<Thumbs>>, previews: State<'_, Arc<Previews>>) -> Vec<u32> {
    let idxs = thumbs.refresh_oriented(generation);
    for &i in &idxs {
        previews.invalidate(generation, i);
    }
    idxs
}

/// Writes one entry's marks to its XMP. Called on every change.
#[tauri::command]
async fn save_mark(generation: u64, index: u32, mark: marks::Mark, store: State<'_, Arc<marks::Store>>) -> Result<(), String> {
    let store = Arc::clone(&store);
    tauri::async_runtime::spawn_blocking(move || store.save(generation, index as usize, &mark))
        .await
        .map_err(|e| e.to_string())?
}

/// Re-reads XMP for entries whose sidecar (or standalone JPEG) changed on disk.
#[tauri::command]
async fn marks_refresh_changed(
    generation: u64,
    store: State<'_, Arc<marks::Store>>,
) -> Result<Vec<(u32, marks::Mark)>, String> {
    let store = Arc::clone(&store);
    tauri::async_runtime::spawn_blocking(move || store.refresh_changed(generation))
        .await
        .map_err(|e| e.to_string())
}

/// The grid reports which item indices are mounted (including overscan).
#[tauri::command]
fn set_visible(
    generation: u64,
    first: u32,
    last: u32,
    vis_first: Option<u32>,
    vis_last: Option<u32>,
    thumbs: State<'_, Arc<Thumbs>>,
) {
    thumbs.set_wanted_with_viewport(
        generation,
        first,
        last,
        vis_first.unwrap_or(first),
        vis_last.unwrap_or(last),
    );
}

/// The loupe reports the entry it shows plus the neighbours it prefetches.
#[tauri::command]
fn set_preview_wanted(generation: u64, indices: Vec<u32>, previews: State<'_, Arc<Previews>>) {
    previews.set_wanted(generation, indices);
}

#[tauri::command]
async fn folder_roots(show_hidden: bool) -> Result<Vec<folders::FolderNode>, String> {
    // Network volumes can be slow to stat: keep it off the main thread.
    tauri::async_runtime::spawn_blocking(move || folders::roots(show_hidden)).await.map_err(|e| e.to_string())
}

/// Which of `paths` are folders right now (recent list: unplugged drives).
#[tauri::command]
async fn existing_dirs(paths: Vec<String>) -> Result<Vec<bool>, String> {
    // Network volumes can be slow to stat: keep it off the main thread.
    tauri::async_runtime::spawn_blocking(move || paths.iter().take(64).map(|p| std::path::Path::new(p).is_dir()).collect())
        .await
        .map_err(|e| e.to_string())
}

/// Which of the external editors in `paths` are still installed.
#[tauri::command]
async fn existing_apps(paths: Vec<String>) -> Result<Vec<bool>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        paths.iter().map(|p| editors::is_installed(std::path::Path::new(p))).collect()
    })
    .await
    .map_err(|e| e.to_string())
}

/// Measures the solid-state drives among the tree's roots (in the background).
#[tauri::command]
fn drives_startup(roots: Vec<drives::DriveRoot>, drives: State<'_, Arc<drives::Drives>>) {
    drives.startup(roots);
}

/// The user is browsing `hint` on drive `root`: it is awake, measure it soon.
#[tauri::command]
fn drive_touch(root: String, kind: folders::Kind, hint: String, drives: State<'_, Arc<drives::Drives>>) {
    drives.touch(root, kind, hint);
}

/// Counts one folder's images (a folder opened on a slow drive, listed light).
#[tauri::command]
async fn count_folder(path: String, show_hidden: bool) -> Result<folders::FolderNode, String> {
    tauri::async_runtime::spawn_blocking(move || folders::count(std::path::Path::new(&path), show_hidden))
        .await
        .map_err(|e| e.to_string())
}

/// `light`: slow drive, list names only (see `folders::children`).
#[tauri::command]
async fn list_folders(path: String, show_hidden: bool, light: bool) -> Result<Vec<folders::FolderNode>, String> {
    tauri::async_runtime::spawn_blocking(move || folders::children(std::path::Path::new(&path), show_hidden, light))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct FileInfo {
    path: String,
    /// Size of the primary file on disk, in bytes.
    file_size: Option<u64>,
    /// Size of the largest embedded preview (the full sensor size for most
    /// bodies), not of the RAW data.
    width: Option<u32>,
    height: Option<u32>,
    orientation: Option<u16>,
    make: Option<String>,
    model: Option<String>,
    lens: Option<String>,
    /// e.g. "1/1000"
    exposure: Option<String>,
    f_number: Option<f64>,
    focal_length: Option<f64>,
    focal_35mm: Option<u16>,
    iso: Option<u32>,
    /// Exposure compensation in EV (e.g. -0.7, +1.0).
    exposure_bias: Option<f64>,
    /// EXIF ExposureProgram code (1=M, 2=P, 3=A, 4=S, …).
    exposure_program: Option<u16>,
    /// EXIF MeteringMode code (1=Avg, 2=Center, 3=Spot, 5=Pattern, 6=Partial).
    metering_mode: Option<u16>,
    /// EXIF WhiteBalance code (0=Auto, 1=Manual).
    white_balance: Option<u16>,
    /// Whether flash fired (derived from EXIF Flash bit 0).
    flash_fired: Option<bool>,
    /// ColorSpace code (1=sRGB, 2=Adobe RGB, 65535=Uncalibrated).
    color_space: Option<u16>,
    /// "YYYY-MM-DD HH:MM:SS" (with optional ".ss" subsecond).
    taken: Option<String>,
    body_serial: Option<String>,
    gps_lat: Option<f64>,
    gps_lon: Option<f64>,
    gps_alt: Option<f64>,
}

/// Shooting data for the info panel. Reads only container headers.
#[tauri::command]
async fn file_info(generation: u64, index: u32, thumbs: State<'_, Arc<Thumbs>>) -> Result<FileInfo, String> {
    let path = thumbs.path(generation, index).ok_or("stale")?;
    let file_size = std::fs::metadata(&path).ok().map(|m| m.len());
    if scanner::is_video_path(&path) {
        return Ok(FileInfo {
            path: path.to_string_lossy().into_owned(),
            file_size,
            width: None,
            height: None,
            orientation: None,
            make: None,
            model: None,
            lens: None,
            exposure: None,
            f_number: None,
            focal_length: None,
            focal_35mm: None,
            iso: None,
            exposure_bias: None,
            exposure_program: None,
            metering_mode: None,
            white_balance: None,
            flash_fired: None,
            color_space: None,
            taken: None,
            body_serial: None,
            gps_lat: None,
            gps_lon: None,
            gps_alt: None,
        });
    }
    // A non-destructive XMP rotation overrides the camera's orientation, so the
    // loupe lays out a rotated-to-portrait photo as portrait from the start.
    let xmp_orientation = thumbs.orientation(generation, index);
    tauri::async_runtime::spawn_blocking(move || {
        let raw = bv_preview::RawFile::open(&path).map_err(|e| e.to_string())?;
        let info = raw.info();
        let adobe = info.is_adobe_rgb();
        let m = info.meta.clone();
        let largest = info.largest();
        let ratio = |r: Option<(u32, u32)>| r.map(|(n, d)| n as f64 / d as f64);
        let taken = m.taken.map(|t| {
            let base = t.replacen(':', "-", 2);
            if let Some(sub) = m.subsec_original.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                format!("{base}.{sub}")
            } else {
                base
            }
        });
        let exposure_bias = m
            .exposure_bias
            .filter(|&(_, d)| d != 0)
            .map(|(n, d)| n as f64 / d as f64)
            .filter(|v| v.is_finite());
        Ok(FileInfo {
            path: path.to_string_lossy().into_owned(),
            file_size,
            width: info.full_size.map(|s| s.0).or(largest.map(|i| i.width)),
            height: info.full_size.map(|s| s.1).or(largest.map(|i| i.height)),
            orientation: xmp_orientation.or(info.orientation),
            make: m.make,
            model: m.model,
            lens: m.lens,
            exposure: m.exposure.map(|(n, d)| format_exposure(n, d)),
            f_number: ratio(m.f_number),
            focal_length: ratio(m.focal_length),
            focal_35mm: m.focal_35mm,
            iso: m.iso,
            exposure_bias,
            exposure_program: m.exposure_program,
            metering_mode: m.metering_mode,
            white_balance: m.white_balance,
            flash_fired: m.flash.map(|f| (f & 1) != 0),
            color_space: if adobe { Some(2) } else { m.color_space },
            taken,
            body_serial: m.body_serial,
            gps_lat: m.gps_lat,
            gps_lon: m.gps_lon,
            gps_alt: m.gps_alt,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 10/10000 → "1/1000"; 13/10 → "1.3"; 30/1 → "30".
fn format_exposure(n: u32, d: u32) -> String {
    if n == 0 || d == 0 {
        return "0".into();
    }
    if n < d {
        let inv = d as f64 / n as f64;
        if inv >= 3.0 { format!("1/{}", inv.round() as u64) } else { format!("{:.1}", n as f64 / d as f64) }
    } else {
        let s = n as f64 / d as f64;
        if s.fract() == 0.0 { format!("{s}") } else { format!("{s:.1}") }
    }
}

#[cfg(test)]
mod tests {
    use super::{format_exposure, MenuLabels};

    #[test]
    fn default_staging_folder_is_under_the_home_folder() {
        let home = std::env::temp_dir();
        let got = super::default_staging_in(Some(home.clone().into_os_string()));
        assert_eq!(std::path::PathBuf::from(got), home.join("Pictures").join("SuperPicky"));
    }

    #[test]
    fn exposures() {
        assert_eq!(format_exposure(10, 10000), "1/1000");
        assert_eq!(format_exposure(1, 60), "1/60");
        assert_eq!(format_exposure(10, 3200), "1/320");
        assert_eq!(format_exposure(1, 2), "0.5");
        assert_eq!(format_exposure(30, 1), "30");
        assert_eq!(format_exposure(13, 10), "1.3");
        assert_eq!(format_exposure(0, 1), "0");
    }

    #[test]
    fn menu_labels_deserializes_from_camel_case_json() {
        let json = r#"{
            "file": "文件",
            "openFolder": "打开文件夹…",
            "ingest": "从存储卡导入…",
            "quickExport": "快速导出…",
            "batchRename": "批量重命名…",
            "editMetadata": "编辑元数据 / EXIF…",
            "metadataFilter": "元数据筛选",
            "moveTo": "目标位置",
            "copyTo": "复制到",
            "moveToTrash": "移到废纸篓",
            "edit": "编辑",
            "undo": "撤销",
            "redo": "重做",
            "cut": "剪切",
            "copy": "拷贝",
            "paste": "粘贴",
            "selectAll": "全选",
            "window": "窗口",
            "minimize": "最小化",
            "zoom": "缩放",
            "maximize": "最大化",
            "closeWindow": "关闭窗口",
            "about": "关于 Birdsville",
            "services": "服务",
            "hide": "隐藏 Birdsville",
            "hideOthers": "隐藏其他",
            "showAll": "全部显示",
            "quit": "退出 Birdsville"
        }"#;
        let labels: MenuLabels = serde_json::from_str(json).expect("valid MenuLabels JSON");
        assert_eq!(labels.quick_export, "快速导出…");
        assert_eq!(labels.close_window, "关闭窗口");
        assert_eq!(labels.quit, "退出 Birdsville");
    }
}

#[tauri::command]
fn thumb_stats(thumbs: State<'_, Arc<Thumbs>>) -> Stats {
    thumbs.stats()
}

/// Turns the grid thumbnail disk cache on or off for the open folder (drive speed known later).
#[tauri::command]
fn set_thumb_disk_cache(generation: u64, enabled: bool, thumbs: State<'_, Arc<Thumbs>>) {
    thumbs.set_disk_enabled(generation, enabled);
}

/// Bytes used by the grid thumbnail disk cache.
#[tauri::command]
async fn thumb_cache_size(thumbs: State<'_, Arc<Thumbs>>) -> Result<u64, String> {
    let thumbs = Arc::clone(&thumbs);
    tauri::async_runtime::spawn_blocking(move || thumbs.disk_bytes()).await.map_err(|e| e.to_string())
}

/// Disk-cache counts of folders in the tree, in order.
#[tauri::command]
async fn thumb_cache_folders(dirs: Vec<String>, thumbs: State<'_, Arc<Thumbs>>) -> Result<Vec<thumbs::FolderCache>, String> {
    let thumbs = Arc::clone(&thumbs);
    tauri::async_runtime::spawn_blocking(move || thumbs.folder_cache(&dirs)).await.map_err(|e| e.to_string())
}

/// EXIF capture time per item of the open folder ("YYYY:MM:DD HH:MM:SS" or null).
/// `read`: read every file now (fast drives); otherwise cached values only.
#[tauri::command]
async fn capture_times(
    generation: u64,
    read: bool,
    captures: State<'_, Arc<capture::Captures>>,
) -> Result<Vec<Option<String>>, String> {
    let captures = Arc::clone(&captures);
    tauri::async_runtime::spawn_blocking(move || captures.times(generation, read).ok_or_else(|| "folder changed".to_string()))
        .await
        .map_err(|e| e.to_string())?
}

/// Slow drives: read missing capture times into the cache while thumbnails are idle.
#[tauri::command]
fn fill_capture_times(generation: u64, captures: State<'_, Arc<capture::Captures>>) {
    captures.fill_in_background(generation);
}

/// Deletes every grid thumbnail on disk; returns the bytes freed.
#[tauri::command]
async fn clear_thumb_cache(thumbs: State<'_, Arc<Thumbs>>) -> Result<u64, String> {
    let thumbs = Arc::clone(&thumbs);
    tauri::async_runtime::spawn_blocking(move || thumbs.clear_disk().map_err(|e| e.to_string()))
        .await
        .map_err(|e| e.to_string())?
}

/// Deletes grid thumbnails not viewed for more than `days` days; returns the bytes freed.
#[tauri::command]
async fn purge_thumb_cache(days: u32, thumbs: State<'_, Arc<Thumbs>>) -> Result<u64, String> {
    let thumbs = Arc::clone(&thumbs);
    tauri::async_runtime::spawn_blocking(move || thumbs.purge_disk_older_than(days).map_err(|e| e.to_string()))
        .await
        .map_err(|e| e.to_string())?
}

#[derive(Serialize)]
struct Initial {
    path: String,
    recursive: bool,
    /// `BV_BENCH=1`: run the scroll test once the first screen is filled.
    bench: bool,
    /// `BV_LOUPE=fit|full`: start in the single-image view (for screenshots).
    loupe: Option<String>,
    /// `BV_COMPARE=1`: start in the compare view (for screenshots).
    compare: bool,
    /// `BV_PANO=1|preview`: select all photos and open the panorama dialog (for screenshots).
    pano: Option<String>,
    /// `BV_UI_SIZE=standard|large|xlarge`: interface size for this run, not saved (for screenshots).
    ui_size: Option<String>,
    /// `BV_THEME=dark|grey`: theme for this run, not saved (for screenshots).
    theme: Option<String>,
    /// `BV_PANELS=noleft|noright|none|focus`: panel layout for this run, not saved (for screenshots).
    panels: Option<String>,
}

/// Folder to open at launch, from `BV_OPEN` (+ `BV_RECURSIVE=1`), for
/// repeatable benchmarks.
#[tauri::command]
fn initial_folder() -> Option<Initial> {
    let path = std::env::var("BV_OPEN").ok().filter(|s| !s.is_empty())?;
    let recursive = std::env::var("BV_RECURSIVE").is_ok_and(|v| v == "1");
    let bench = std::env::var("BV_BENCH").is_ok_and(|v| v == "1");
    let loupe = std::env::var("BV_LOUPE").ok().filter(|v| v == "fit" || v == "full");
    let compare = std::env::var("BV_COMPARE").is_ok_and(|v| v == "1");
    let pano = std::env::var("BV_PANO").ok().filter(|v| v == "1" || v == "preview");
    let ui_size = std::env::var("BV_UI_SIZE").ok().filter(|v| matches!(v.as_str(), "standard" | "large" | "xlarge"));
    let theme = std::env::var("BV_THEME").ok().filter(|v| v == "dark" || v == "grey");
    let panels = std::env::var("BV_PANELS").ok().filter(|v| matches!(v.as_str(), "noleft" | "noright" | "none" | "focus"));
    Some(Initial { path, recursive, bench, loupe, compare, pano, ui_size, theme, panels })
}

/// Folder another program (SuperPicky) or the system asked to open before the front
/// end was ready; marks the front end ready, so later requests arrive as
/// `open-folder-request` events. The front end must listen before calling this.
#[tauri::command]
fn launch_request(state: tauri::State<'_, Arc<launch_open::LaunchState>>) -> Option<launch_open::OpenRequest> {
    state.take_for_startup()
}

/// Brings the main window forward (another launch of Birdsville, or a folder request).
fn focus_main_window(app: &tauri::AppHandle) {
    use tauri::Manager;
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
    }
}

/// Records a folder request: sent to the front end now if it is ready (and the window
/// brought forward), otherwise kept until the front end asks at start-up.
fn handle_open_request(app: &tauri::AppHandle, launch: &launch_open::LaunchState, dir: &std::path::Path) {
    use tauri::Emitter;
    if let Some(req) = launch.offer(launch_open::OpenRequest::for_dir(dir)) {
        focus_main_window(app);
        if let Err(e) = app.emit(launch_open::EVENT, req) {
            eprintln!("open-folder-request: {e}");
        }
    }
}

/// Prints a benchmark line from the front end to the terminal.
#[tauri::command]
fn report(line: String) {
    eprintln!("[bv] {line}");
}

#[derive(Default)]
struct SendState {
    busy: AtomicBool,
    cancel: AtomicBool,
}

struct BusyGuard(Arc<SendState>);
impl Drop for BusyGuard {
    fn drop(&mut self) {
        self.0.busy.store(false, Ordering::Release);
    }
}

#[derive(Serialize, Clone)]
struct SendProgress {
    done: u64,
    total: u64,
}

#[tauri::command]
fn editor_defaults() -> Vec<editors::Editor> {
    editors::defaults()
}

#[tauri::command]
fn editor_name(path: String) -> String {
    editors::display_name(std::path::Path::new(&path))
}

#[tauri::command]
fn default_staging_dir() -> String {
    default_staging_in(std::env::var_os(if cfg!(target_os = "windows") { "USERPROFILE" } else { "HOME" }))
}

/// `<home>/Pictures/SuperPicky`. Windows has no `HOME`: reading only that made the staging
/// folder relative to wherever the app was started.
fn default_staging_in(home: Option<std::ffi::OsString>) -> String {
    let home = home.map(PathBuf::from).unwrap_or_else(|| PathBuf::from("."));
    home.join("Pictures").join("SuperPicky").to_string_lossy().into_owned()
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
async fn send_to_editor(
    app_handle: AppHandle,
    generation: u64,
    indices: Vec<u32>,
    root: String,
    app: String,
    editor: String,
    staged: bool,
    workspace: String,
    label: String,
    thumbs: State<'_, Arc<Thumbs>>,
    store: State<'_, Arc<marks::Store>>,
    send: State<'_, Arc<SendState>>,
) -> Result<Option<String>, String> {
    if send.busy.compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire).is_err() {
        return Err("busy".into());
    }
    send.cancel.store(false, Ordering::Relaxed);
    let guard = BusyGuard(Arc::clone(&send));

    let mut primaries: Vec<(u32, PathBuf)> = Vec::with_capacity(indices.len());
    for idx in indices {
        if let Some(p) = thumbs.path(generation, idx) {
            primaries.push((idx, p));
        }
    }
    if primaries.is_empty() {
        return Err("no files selected".into());
    }

    let app_path = PathBuf::from(&app);
    if !staged {
        let files: Vec<PathBuf> = primaries.into_iter().map(|(_, p)| p).collect();
        tauri::async_runtime::spawn_blocking(move || editors::open_with(&app_path, &files))
            .await
            .map_err(|e| e.to_string())?
            .map_err(|e| e.to_string())?;
        drop(guard);
        return Ok(None);
    }

    let source_root = PathBuf::from(&root);
    let ws_path = PathBuf::from(&workspace);
    let store = Arc::clone(&store);
    let cancel_state = Arc::clone(&send);

    let batch = tauri::async_runtime::spawn_blocking(move || -> Result<PathBuf, String> {
        let mut to_copy: Vec<PathBuf> = Vec::with_capacity(primaries.len() * 2);
        let mut primary_rels: Vec<PathBuf> = Vec::with_capacity(primaries.len());
        for (idx, p) in &primaries {
            let rel = p
                .strip_prefix(&source_root)
                .map_err(|_| "file is outside source root".to_string())?;
            primary_rels.push(rel.to_path_buf());
            to_copy.push(p.clone());

            let known_xmp = store.xmp_path(generation, *idx as usize).filter(|x| x.is_file());
            let has_known_xmp = known_xmp.is_some();
            if let Some(xmp) = known_xmp {
                to_copy.push(xmp);
            }
            for sc in staging::sidecars_of(p) {
                let is_xmp = sc.extension().and_then(|e| e.to_str()).is_some_and(|e| e.eq_ignore_ascii_case("xmp"));
                if has_known_xmp && is_xmp {
                    continue;
                }
                to_copy.push(sc);
            }
        }

        let mut need = 0u64;
        for f in &to_copy {
            if let Ok(m) = std::fs::metadata(f) {
                need = need.saturating_add(m.len());
            }
        }
        let avail = staging::free_bytes(&ws_path).map_err(|e| e.to_string())?;
        const MARGIN: u64 = 256 << 20;
        if avail <= need.saturating_add(MARGIN) {
            return Err(format!("noSpace:{need}:{avail}"));
        }

        let mut last_emit = Instant::now() - Duration::from_secs(1);
        let batch = staging::create_batch(
            &ws_path,
            &label,
            &source_root,
            &editor,
            &to_copy,
            &cancel_state.cancel,
            &mut |done, total| {
                if done == total || last_emit.elapsed() >= Duration::from_millis(100) {
                    last_emit = Instant::now();
                    let _ = app_handle.emit("send-progress", SendProgress { done, total });
                }
            },
        )
        .map_err(|e| {
            if e.kind() == std::io::ErrorKind::Interrupted {
                "cancelled".to_string()
            } else {
                e.to_string()
            }
        })?;

        let staged_primaries: Vec<PathBuf> = primary_rels.into_iter().map(|rel| batch.join(rel)).collect();
        editors::open_with(&app_path, &staged_primaries).map_err(|e| e.to_string())?;
        Ok(batch)
    })
    .await
    .map_err(|e| e.to_string())??;

    drop(guard);
    Ok(Some(batch.to_string_lossy().into_owned()))
}

#[tauri::command]
fn send_cancel(send: State<'_, Arc<SendState>>) {
    send.cancel.store(true, Ordering::Relaxed);
}

#[tauri::command]
async fn batches_list(workspace: String) -> Result<Vec<staging::BatchInfo>, String> {
    tauri::async_runtime::spawn_blocking(move || staging::list_batches(std::path::Path::new(&workspace)))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn batch_plan(batch: String, source_root: Option<String>) -> Result<Vec<staging::WriteItem>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let b = PathBuf::from(&batch);
        let m = staging::read_manifest(&b).ok_or_else(|| "invalidBatch".to_string())?;
        let root = source_root.map(PathBuf::from).unwrap_or_else(|| m.source_root.clone());
        if !root.is_dir() {
            return Err("sourceMissing".into());
        }
        staging::plan_writeback(&b, &m, &root).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn batch_write_back(
    batch: String,
    source_root: Option<String>,
    overwrite: Vec<String>,
) -> Result<staging::WriteReport, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let b = PathBuf::from(&batch);
        let m = staging::read_manifest(&b).ok_or_else(|| "invalidBatch".to_string())?;
        let root = source_root.map(PathBuf::from).unwrap_or_else(|| m.source_root.clone());
        if !root.is_dir() {
            return Err("sourceMissing".into());
        }
        let ow: HashSet<String> = overwrite.into_iter().collect();
        staging::write_back(&b, &root, &ow).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn batch_discard(batch: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || staging::discard(std::path::Path::new(&batch)))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn reveal(path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || editors::reveal(std::path::Path::new(&path)))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn open_default(path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || editors::open_default(std::path::Path::new(&path)))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

fn percent_encode(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

#[tauri::command]
async fn check_for_updates(with_package: bool) -> update_check::UpdateCheckResult {
    tauri::async_runtime::spawn_blocking(move || {
        update_check::check_site_version(env!("CARGO_PKG_VERSION"), with_package)
    })
    .await
    .unwrap_or_else(|e| update_check::UpdateCheckResult {
        current_version: env!("CARGO_PKG_VERSION").to_string(),
        latest_version: None,
        has_update: false,
        download_url: update_check::download_page_url(),
        release_notes: None,
        update_package: None,
        error: Some(e.to_string()),
    })
}

#[tauri::command]
async fn download_update_package(
    pkg: update_check::UpdatePackageInfo,
    app: AppHandle,
    state: State<'_, Arc<update_check::UpdateDownloadState>>,
) -> Result<String, String> {
    if state
        .busy
        .swap(true, std::sync::atomic::Ordering::AcqRel)
    {
        return Err("update download already in progress".to_string());
    }
    state
        .cancel
        .store(false, std::sync::atomic::Ordering::Release);
    let state_clone = Arc::clone(&state);
    let res = tauri::async_runtime::spawn_blocking(move || {
        let out = update_check::download_package(&pkg, &state_clone.cancel, |prog| {
            let _ = app.emit("update-download-progress", prog);
        });
        state_clone
            .busy
            .store(false, std::sync::atomic::Ordering::Release);
        out
    })
    .await
    .map_err(|e| e.to_string())?;
    res.map(|p| p.to_string_lossy().into_owned())
}

#[tauri::command]
fn cancel_update_download(state: State<'_, Arc<update_check::UpdateDownloadState>>) {
    state
        .cancel
        .store(true, std::sync::atomic::Ordering::Release);
}

#[tauri::command]
async fn open_external_url(url: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || update_check::open_http_url(&url))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn open_in_maps(lat: f64, lon: f64, label: Option<String>) -> Result<(), String> {
    if !lat.is_finite() || !lon.is_finite() || lat.abs() > 90.0 || lon.abs() > 180.0 {
        return Err("invalid GPS coordinates".into());
    }
    let q = percent_encode(label.as_deref().unwrap_or("Photo"));
    tauri::async_runtime::spawn_blocking(move || -> std::io::Result<()> {
        #[cfg(target_os = "macos")]
        {
            let url = format!("maps://?ll={lat:.6},{lon:.6}&q={q}");
            std::process::Command::new("open").arg(url).spawn()?;
        }
        #[cfg(target_os = "windows")]
        {
            let url = format!("bingmaps:?collection=point.{lat:.6}_{lon:.6}_{q}");
            std::process::Command::new("explorer.exe").arg(&url).spawn()?;
        }
        #[cfg(all(unix, not(target_os = "macos")))]
        {
            let url = format!("https://www.openstreetmap.org/?mlat={lat:.6}&mlon={lon:.6}#map=15/{lat:.6}/{lon:.6}");
            std::process::Command::new("xdg-open").arg(url).spawn()?;
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())
}

#[tauri::command]
async fn focus_point(
    generation: u64,
    index: u32,
    thumbs: State<'_, Arc<Thumbs>>,
    focus: State<'_, Arc<focus::FocusStore>>,
) -> Result<Option<focus::FocusInfo>, String> {
    let Some(path) = thumbs.path(generation, index) else {
        return Ok(None);
    };
    let ori_override = thumbs.orientation(generation, index);
    let focus = Arc::clone(&focus);
    tauri::async_runtime::spawn_blocking(move || focus.detect(&path, ori_override))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn rotate_entries(
    generation: u64,
    indices: Vec<u32>,
    delta_cw: i8,
    store: State<'_, Arc<marks::Store>>,
    thumbs: State<'_, Arc<Thumbs>>,
    previews: State<'_, Arc<Previews>>,
) -> Result<Vec<(u32, u16)>, String> {
    let store = Arc::clone(&store);
    let thumbs = Arc::clone(&thumbs);
    let previews = Arc::clone(&previews);
    tauri::async_runtime::spawn_blocking(move || {
        let mut out = Vec::with_capacity(indices.len());
        for idx in indices {
            let next_ori = store.rotate(generation, idx as usize, delta_cw)?;
            thumbs.invalidate(generation, idx);
            previews.invalidate(generation, idx);
            out.push((idx, next_ori));
        }
        Ok(out)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn load_superpicky(
    generation: u64,
    root: String,
    rels: Vec<String>,
    thumbs: State<'_, Arc<Thumbs>>,
) -> Result<Option<superpicky::SuperPickyFolder>, String> {
    let thumbs = Arc::clone(&thumbs);
    tauri::async_runtime::spawn_blocking(move || {
        let folder = superpicky::load_for_folder(std::path::Path::new(&root), &rels);
        // Known before the grid asks for the crops.
        let birds = folder.iter().flat_map(|f| &f.records).map(|r| r.as_ref().and_then(|r| r.bird.clone())).collect();
        thumbs.set_birds(generation, birds);
        folder
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
async fn load_aesthetics(root: String, rels: Vec<String>) -> Result<Option<aesthetics::AestheticsFolder>, String> {
    tauri::async_runtime::spawn_blocking(move || aesthetics::load_for_folder(std::path::Path::new(&root), &rels))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn aesthetics_folder_status(dir: String) -> Result<aesthetics::FolderAestheticsStatus, String> {
    tauri::async_runtime::spawn_blocking(move || aesthetics::folder_status(std::path::Path::new(&dir)))
        .await
        .map_err(|e| e.to_string())
}

struct MenuState {
    file_submenu: Submenu<Wry>,
    open_item: MenuItem<Wry>,
    ingest_item: MenuItem<Wry>,
    quick_export_item: MenuItem<Wry>,
    apple_photos_item: Option<MenuItem<Wry>>,
    move_item: MenuItem<Wry>,
    copy_item: MenuItem<Wry>,
    trash_item: MenuItem<Wry>,
    settings_item: MenuItem<Wry>,
    check_updates_item: MenuItem<Wry>,
    edit_submenu: Submenu<Wry>,
    undo_item: PredefinedMenuItem<Wry>,
    redo_item: PredefinedMenuItem<Wry>,
    cut_item: PredefinedMenuItem<Wry>,
    copy_edit_item: PredefinedMenuItem<Wry>,
    paste_item: PredefinedMenuItem<Wry>,
    select_all_item: PredefinedMenuItem<Wry>,
    edit_meta_item: MenuItem<Wry>,
    batch_rename_item: MenuItem<Wry>,
    photo_submenu: Submenu<Wry>,
    rotate_left_item: MenuItem<Wry>,
    rotate_right_item: MenuItem<Wry>,
    mark_pick_item: MenuItem<Wry>,
    mark_reject_item: MenuItem<Wry>,
    mark_unflag_item: MenuItem<Wry>,
    toggle_quick_item: MenuItem<Wry>,
    view_submenu: Submenu<Wry>,
    view_grid_item: MenuItem<Wry>,
    view_loupe_item: MenuItem<Wry>,
    view_compare_item: MenuItem<Wry>,
    meta_filter_item: MenuItem<Wry>,
    toggle_panels_item: MenuItem<Wry>,
    toggle_focus_item: MenuItem<Wry>,
    toggle_fullscreen_item: MenuItem<Wry>,
    toggle_focus_point_item: MenuItem<Wry>,
    toggle_info_overlay_item: MenuItem<Wry>,
    toggle_clipping_item: MenuItem<Wry>,
    slideshow_item: MenuItem<Wry>,
    second_screen_item: MenuItem<Wry>,
    bird_crop_item: MenuItem<Wry>,
    burst_stack_item: MenuItem<Wry>,
    tools_submenu: Submenu<Wry>,
    open_workbench_item: MenuItem<Wry>,
    open_stats_item: MenuItem<Wry>,
    birdid_item: MenuItem<Wry>,
    species_lookup_item: MenuItem<Wry>,
    pano_stitch_item: MenuItem<Wry>,
    /// Whether `pano_stitch_item` is in the Tools menu (hidden until enabled in Labs).
    pano_visible: Mutex<bool>,
    window_submenu: Submenu<Wry>,
    minimize_item: PredefinedMenuItem<Wry>,
    maximize_item: PredefinedMenuItem<Wry>,
    close_window_item: PredefinedMenuItem<Wry>,
    help_submenu: Submenu<Wry>,
    help_guide_item: MenuItem<Wry>,
    help_onboarding_item: MenuItem<Wry>,
    help_website_item: MenuItem<Wry>,
    about_item: MenuItem<Wry>,
    services_item: Option<PredefinedMenuItem<Wry>>,
    hide_item: Option<PredefinedMenuItem<Wry>>,
    hide_others_item: Option<PredefinedMenuItem<Wry>>,
    show_all_item: Option<PredefinedMenuItem<Wry>>,
    quit_item: Option<PredefinedMenuItem<Wry>>,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct MenuLabels {
    file: String,
    open_folder: String,
    ingest: String,
    quick_export: String,
    #[serde(default)]
    apple_photos: Option<String>,
    batch_rename: String,
    edit_metadata: String,
    metadata_filter: String,
    #[serde(default)]
    birdid: Option<String>,
    #[serde(default)]
    species_lookup: Option<String>,
    #[serde(default)]
    pano_stitch: Option<String>,
    #[serde(default)]
    settings: Option<String>,
    #[serde(default)]
    check_updates: Option<String>,
    move_to: String,
    copy_to: String,
    move_to_trash: String,
    edit: String,
    undo: String,
    redo: String,
    cut: String,
    copy: String,
    paste: String,
    select_all: String,
    #[serde(default)]
    photo: Option<String>,
    #[serde(default)]
    rotate_left: Option<String>,
    #[serde(default)]
    rotate_right: Option<String>,
    #[serde(default)]
    mark_pick: Option<String>,
    #[serde(default)]
    mark_reject: Option<String>,
    #[serde(default)]
    mark_unflag: Option<String>,
    #[serde(default)]
    toggle_quick: Option<String>,
    #[serde(default)]
    view: Option<String>,
    #[serde(default)]
    view_grid: Option<String>,
    #[serde(default)]
    view_loupe: Option<String>,
    #[serde(default)]
    view_compare: Option<String>,
    #[serde(default)]
    toggle_panels: Option<String>,
    #[serde(default)]
    toggle_focus: Option<String>,
    #[serde(default)]
    toggle_fullscreen: Option<String>,
    #[serde(default)]
    toggle_focus_point: Option<String>,
    #[serde(default)]
    toggle_info_overlay: Option<String>,
    #[serde(default)]
    toggle_clipping: Option<String>,
    #[serde(default)]
    slideshow: Option<String>,
    #[serde(default)]
    second_screen: Option<String>,
    #[serde(default)]
    bird_crop: Option<String>,
    #[serde(default)]
    burst_stack: Option<String>,
    #[serde(default)]
    tools: Option<String>,
    #[serde(default)]
    open_workbench: Option<String>,
    #[serde(default)]
    open_stats: Option<String>,
    window: String,
    minimize: String,
    zoom: String,
    maximize: String,
    close_window: String,
    #[serde(default)]
    help: Option<String>,
    #[serde(default)]
    help_guide: Option<String>,
    #[serde(default)]
    help_onboarding: Option<String>,
    #[serde(default)]
    help_website: Option<String>,
    about: String,
    services: String,
    hide: String,
    hide_others: String,
    show_all: String,
    quit: String,
}

#[derive(Default)]
struct IngestState {
    busy: AtomicBool,
    cancel: AtomicBool,
}

struct IngestGuard(Arc<IngestState>);
impl Drop for IngestGuard {
    fn drop(&mut self) {
        self.0.busy.store(false, Ordering::Release);
    }
}

#[derive(Default)]
struct FolderMoveState {
    busy: AtomicBool,
    cancel: AtomicBool,
}

struct FolderMoveGuard(Arc<FolderMoveState>);
impl Drop for FolderMoveGuard {
    fn drop(&mut self) {
        self.0.busy.store(false, Ordering::Release);
    }
}

#[derive(Default)]
struct BirdIdState {
    /// Monotonic request counter: a newer identify call supersedes an older in-flight one.
    active_seq: AtomicU64,
    /// Last temporary paste / screenshot file created in `birdid-paste/`, cleaned on next paste or close.
    last_temp: Mutex<Option<PathBuf>>,
}

#[tauri::command]
fn set_file_menu_enabled(has_selection: bool, menu: State<'_, MenuState>) {
    let _ = menu.move_item.set_enabled(has_selection);
    let _ = menu.copy_item.set_enabled(has_selection);
    let _ = menu.trash_item.set_enabled(has_selection);
    let _ = menu.rotate_left_item.set_enabled(has_selection);
    let _ = menu.rotate_right_item.set_enabled(has_selection);
    let _ = menu.mark_pick_item.set_enabled(has_selection);
    let _ = menu.mark_reject_item.set_enabled(has_selection);
    let _ = menu.mark_unflag_item.set_enabled(has_selection);
    let _ = menu.toggle_quick_item.set_enabled(has_selection);
}

#[tauri::command]
fn set_birdid_menu_enabled(enabled: bool, menu: State<'_, MenuState>) {
    let _ = menu.birdid_item.set_enabled(enabled);
}

#[tauri::command]
fn set_species_lookup_menu_enabled(enabled: bool, menu: State<'_, MenuState>) {
    let _ = menu.species_lookup_item.set_enabled(enabled);
}

#[tauri::command]
fn set_stats_menu_enabled(enabled: bool, menu: State<'_, MenuState>) {
    let _ = menu.open_stats_item.set_enabled(enabled);
}

/// View items that need photos on screen; `bird_crop` also needs a culled folder.
#[tauri::command]
fn set_view_menu_enabled(photos: bool, bird_crop: bool, menu: State<'_, MenuState>) {
    let _ = menu.slideshow_item.set_enabled(photos);
    let _ = menu.second_screen_item.set_enabled(photos);
    let _ = menu.burst_stack_item.set_enabled(photos);
    let _ = menu.bird_crop_item.set_enabled(bird_crop);
}

/// Opens the third-party licence texts shipped with the app.
#[tauri::command]
async fn open_third_party_notices(app: AppHandle) -> Result<(), String> {
    let path = app.path().resource_dir().map_err(|e| e.to_string())?.join("THIRD_PARTY_NOTICES.txt");
    tauri::async_runtime::spawn_blocking(move || editors::open_default(&path))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

/// Adds or removes Tools → Panorama Stitch, right after Bird Name Lookup. Calling it again
/// with the same value does nothing.
#[tauri::command]
fn set_pano_menu_visible(visible: bool, menu: State<'_, MenuState>) -> Result<(), String> {
    let mut shown = menu.pano_visible.lock().unwrap_or_else(|e| e.into_inner());
    if *shown == visible {
        return Ok(());
    }
    if visible {
        let items = menu.tools_submenu.items().map_err(|e| e.to_string())?;
        let after = items.iter().position(|i| i.id() == menu.species_lookup_item.id());
        let at = after.map_or(items.len(), |i| i + 1);
        menu.tools_submenu.insert(&menu.pano_stitch_item, at).map_err(|e| e.to_string())?;
    } else {
        menu.tools_submenu.remove(&menu.pano_stitch_item).map_err(|e| e.to_string())?;
    }
    *shown = visible;
    Ok(())
}

#[tauri::command]
fn set_menu_labels(labels: MenuLabels, menu: State<'_, MenuState>) {
    let _ = menu.file_submenu.set_text(&labels.file);
    let _ = menu.open_item.set_text(&labels.open_folder);
    let _ = menu.ingest_item.set_text(&labels.ingest);
    let _ = menu.quick_export_item.set_text(&labels.quick_export);
    if let (Some(item), Some(label)) = (&menu.apple_photos_item, &labels.apple_photos) {
        let _ = item.set_text(label);
    }
    let _ = menu.move_item.set_text(&labels.move_to);
    let _ = menu.copy_item.set_text(&labels.copy_to);
    let _ = menu.trash_item.set_text(&labels.move_to_trash);
    if let Some(label) = &labels.settings {
        let _ = menu.settings_item.set_text(label);
    }
    if let Some(label) = &labels.check_updates {
        let _ = menu.check_updates_item.set_text(label);
    }

    let _ = menu.edit_submenu.set_text(&labels.edit);
    let _ = menu.undo_item.set_text(&labels.undo);
    let _ = menu.redo_item.set_text(&labels.redo);
    let _ = menu.cut_item.set_text(&labels.cut);
    let _ = menu.copy_edit_item.set_text(&labels.copy);
    let _ = menu.paste_item.set_text(&labels.paste);
    let _ = menu.select_all_item.set_text(&labels.select_all);
    let _ = menu.edit_meta_item.set_text(&labels.edit_metadata);
    let _ = menu.batch_rename_item.set_text(&labels.batch_rename);

    if let Some(label) = &labels.photo {
        let _ = menu.photo_submenu.set_text(label);
    }
    if let Some(label) = &labels.rotate_left {
        let _ = menu.rotate_left_item.set_text(label);
    }
    if let Some(label) = &labels.rotate_right {
        let _ = menu.rotate_right_item.set_text(label);
    }
    if let Some(label) = &labels.mark_pick {
        let _ = menu.mark_pick_item.set_text(label);
    }
    if let Some(label) = &labels.mark_reject {
        let _ = menu.mark_reject_item.set_text(label);
    }
    if let Some(label) = &labels.mark_unflag {
        let _ = menu.mark_unflag_item.set_text(label);
    }
    if let Some(label) = &labels.toggle_quick {
        let _ = menu.toggle_quick_item.set_text(label);
    }

    if let Some(label) = &labels.view {
        let _ = menu.view_submenu.set_text(label);
    }
    if let Some(label) = &labels.view_grid {
        let _ = menu.view_grid_item.set_text(label);
    }
    if let Some(label) = &labels.view_loupe {
        let _ = menu.view_loupe_item.set_text(label);
    }
    if let Some(label) = &labels.view_compare {
        let _ = menu.view_compare_item.set_text(label);
    }
    let _ = menu.meta_filter_item.set_text(&labels.metadata_filter);
    if let Some(label) = &labels.toggle_panels {
        let _ = menu.toggle_panels_item.set_text(label);
    }
    if let Some(label) = &labels.toggle_focus {
        let _ = menu.toggle_focus_item.set_text(label);
    }
    if let Some(label) = &labels.toggle_fullscreen {
        let _ = menu.toggle_fullscreen_item.set_text(label);
    }
    if let Some(label) = &labels.toggle_focus_point {
        let _ = menu.toggle_focus_point_item.set_text(label);
    }
    if let Some(label) = &labels.toggle_info_overlay {
        let _ = menu.toggle_info_overlay_item.set_text(label);
    }
    if let Some(label) = &labels.toggle_clipping {
        let _ = menu.toggle_clipping_item.set_text(label);
    }
    if let Some(label) = &labels.slideshow {
        let _ = menu.slideshow_item.set_text(label);
    }
    if let Some(label) = &labels.second_screen {
        let _ = menu.second_screen_item.set_text(label);
    }
    if let Some(label) = &labels.bird_crop {
        let _ = menu.bird_crop_item.set_text(label);
    }
    if let Some(label) = &labels.burst_stack {
        let _ = menu.burst_stack_item.set_text(label);
    }

    if let Some(label) = &labels.tools {
        let _ = menu.tools_submenu.set_text(label);
    }
    if let Some(label) = &labels.open_workbench {
        let _ = menu.open_workbench_item.set_text(label);
    }
    if let Some(label) = &labels.open_stats {
        let _ = menu.open_stats_item.set_text(label);
    }
    if let Some(label) = &labels.birdid {
        let _ = menu.birdid_item.set_text(label);
    }
    if let Some(label) = &labels.species_lookup {
        let _ = menu.species_lookup_item.set_text(label);
    }
    if let Some(label) = &labels.pano_stitch {
        let _ = menu.pano_stitch_item.set_text(label);
    }

    let _ = menu.window_submenu.set_text(&labels.window);
    let _ = menu.minimize_item.set_text(&labels.minimize);
    let _ = menu.maximize_item.set_text(if cfg!(target_os = "macos") {
        &labels.zoom
    } else {
        &labels.maximize
    });
    let _ = menu.close_window_item.set_text(&labels.close_window);

    if let Some(label) = &labels.help {
        let _ = menu.help_submenu.set_text(label);
    }
    if let Some(label) = &labels.help_guide {
        let _ = menu.help_guide_item.set_text(label);
    }
    if let Some(label) = &labels.help_onboarding {
        let _ = menu.help_onboarding_item.set_text(label);
    }
    if let Some(label) = &labels.help_website {
        let _ = menu.help_website_item.set_text(label);
    }

    let _ = menu.about_item.set_text(&labels.about);

    if let Some(item) = &menu.services_item {
        let _ = item.set_text(&labels.services);
    }
    if let Some(item) = &menu.hide_item {
        let _ = item.set_text(&labels.hide);
    }
    if let Some(item) = &menu.hide_others_item {
        let _ = item.set_text(&labels.hide_others);
    }
    if let Some(item) = &menu.show_all_item {
        let _ = item.set_text(&labels.show_all);
    }
    if let Some(item) = &menu.quit_item {
        let _ = item.set_text(&labels.quit);
    }
}

#[tauri::command]
async fn folder_create(parent: String, name: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || fileops::create_folder(std::path::Path::new(&parent), &name))
        .await
        .map_err(|e| e.to_string())?
        .map(|p| p.to_string_lossy().into_owned())
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn folder_rename(path: String, new_name: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || fileops::rename_folder(std::path::Path::new(&path), &new_name))
        .await
        .map_err(|e| e.to_string())?
        .map(|p| p.to_string_lossy().into_owned())
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn folder_trash(path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || fileops::trash_folder(std::path::Path::new(&path)))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn folder_file_count(path: String) -> Result<usize, String> {
    tauri::async_runtime::spawn_blocking(move || fileops::count_files_in_folder(std::path::Path::new(&path)))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn folder_delete_permanently(path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || fileops::delete_folder_permanently(std::path::Path::new(&path)))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn folder_affected_batches(workspace: String, path: String) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        fileops::affected_batches(std::path::Path::new(&workspace), std::path::Path::new(&path))
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
async fn folder_move_preflight(src: String, dest_parent: String) -> Result<fileops::FolderMovePreflight, String> {
    tauri::async_runtime::spawn_blocking(move || {
        fileops::preflight_folder_move(std::path::Path::new(&src), std::path::Path::new(&dest_parent))
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())
}

#[tauri::command]
async fn folder_move_same_volume(
    src: String,
    dest_parent: String,
    strategy: fileops::FolderConflictStrategy,
    file_policy: fileops::ConflictPolicy,
    state: State<'_, Arc<FolderMoveState>>,
) -> Result<fileops::FolderMoveResult, String> {
    if state.busy.swap(true, Ordering::AcqRel) {
        return Err("another folder move is already in progress".into());
    }
    let guard = FolderMoveGuard(Arc::clone(&state));
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = guard;
        fileops::move_folder_same_volume(
            std::path::Path::new(&src),
            std::path::Path::new(&dest_parent),
            strategy,
            file_policy,
        )
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())
}

#[tauri::command]
async fn folder_copy_and_verify(
    src: String,
    dest_parent: String,
    strategy: fileops::FolderConflictStrategy,
    file_policy: fileops::ConflictPolicy,
    app: AppHandle,
    state: State<'_, Arc<FolderMoveState>>,
) -> Result<fileops::FolderCopyVerifyReport, String> {
    if state.busy.swap(true, Ordering::AcqRel) {
        return Err("another folder move is already in progress".into());
    }
    state.cancel.store(false, Ordering::Release);
    let guard = FolderMoveGuard(Arc::clone(&state));
    let state_bg = Arc::clone(&state);

    tauri::async_runtime::spawn_blocking(move || {
        let _guard = guard;
        fileops::copy_and_verify_folder(
            std::path::Path::new(&src),
            std::path::Path::new(&dest_parent),
            strategy,
            file_policy,
            &state_bg.cancel,
            &mut |p| {
                let _ = app.emit("folder-move-progress", p);
            },
        )
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())
}

#[tauri::command]
fn folder_move_cancel(state: State<'_, Arc<FolderMoveState>>) {
    state.cancel.store(true, Ordering::Release);
}

#[tauri::command]
async fn folder_remove_verified_sources(
    src: String,
    verified: Vec<fileops::VerifiedEntry>,
    permanent: bool,
) -> Result<fileops::RemoveVerifiedResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        fileops::remove_verified_sources(std::path::Path::new(&src), &verified, permanent)
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())
}

fn resolve_bundles(thumbs: &Thumbs, generation: u64, items: &[(u32, Vec<String>)]) -> Result<Vec<fileops::Bundle>, String> {
    let mut out = Vec::with_capacity(items.len());
    for (idx, paired) in items {
        let p = thumbs
            .path(generation, *idx)
            .ok_or_else(|| "folder changed".to_string())?;
        out.push(fileops::collect_bundle(&p, paired));
    }
    Ok(out)
}

#[tauri::command]
async fn photos_move(
    generation: u64,
    items: Vec<(u32, Vec<String>)>,
    dest: String,
    policy: fileops::ConflictPolicy,
    thumbs: State<'_, Arc<Thumbs>>,
) -> Result<fileops::OpReport, String> {
    let thumbs = Arc::clone(&thumbs);
    tauri::async_runtime::spawn_blocking(move || {
        let bundles = resolve_bundles(&thumbs, generation, &items)?;
        Ok(fileops::move_bundles(&bundles, std::path::Path::new(&dest), policy))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn photos_copy(
    generation: u64,
    items: Vec<(u32, Vec<String>)>,
    dest: String,
    policy: fileops::ConflictPolicy,
    thumbs: State<'_, Arc<Thumbs>>,
) -> Result<fileops::OpReport, String> {
    let thumbs = Arc::clone(&thumbs);
    tauri::async_runtime::spawn_blocking(move || {
        let bundles = resolve_bundles(&thumbs, generation, &items)?;
        Ok(fileops::copy_bundles(&bundles, std::path::Path::new(&dest), policy))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn photos_trash(
    generation: u64,
    items: Vec<(u32, Vec<String>)>,
    thumbs: State<'_, Arc<Thumbs>>,
) -> Result<fileops::TrashReport, String> {
    let thumbs = Arc::clone(&thumbs);
    tauri::async_runtime::spawn_blocking(move || {
        let bundles = resolve_bundles(&thumbs, generation, &items)?;
        Ok(fileops::trash_bundles(&bundles))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn paths_delete_permanently(paths: Vec<String>) -> Result<fileops::OpReport, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let ps: Vec<PathBuf> = paths.into_iter().map(PathBuf::from).collect();
        fileops::delete_paths_permanently(&ps)
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
async fn ingest_cards() -> Result<Vec<ingest::CardInfo>, String> {
    tauri::async_runtime::spawn_blocking(ingest::detect_cards)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn ingest_scan(
    sources: Vec<String>,
    dest_root: Option<String>,
    date_layout: ingest::DateLayout,
    ingest_thumbs: State<'_, Arc<ingest_thumbs::IngestThumbs>>,
) -> Result<ingest::ScanResult, String> {
    let thumbs = Arc::clone(&ingest_thumbs);
    tauri::async_runtime::spawn_blocking(move || {
        let srcs: Vec<PathBuf> = sources.into_iter().map(PathBuf::from).collect();
        let dest = dest_root.filter(|s| !s.is_empty()).map(PathBuf::from);
        let mut res = ingest::scan_sources_result(&srcs, dest.as_deref(), date_layout, false)?;
        res.scan_id = thumbs.register_scan(&res.files);
        Ok(res)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn ingest_set_visible(
    scan_id: u64,
    first: u32,
    last: u32,
    ingest_thumbs: State<'_, Arc<ingest_thumbs::IngestThumbs>>,
) {
    ingest_thumbs.set_wanted(scan_id, first, last);
}

#[tauri::command]
async fn ingest_start(
    sources: Vec<String>,
    options: ingest::IngestOptions,
    state: State<'_, Arc<IngestState>>,
    app: AppHandle,
) -> Result<ingest::IngestReport, String> {
    if state.busy.swap(true, Ordering::AcqRel) {
        return Err("busy".to_string());
    }
    state.cancel.store(false, Ordering::Relaxed);
    let state = Arc::clone(&state);

    tauri::async_runtime::spawn_blocking(move || {
        let _guard = IngestGuard(Arc::clone(&state));
        let srcs: Vec<PathBuf> = sources.into_iter().map(PathBuf::from).collect();
        let scan = ingest::scan_sources_result(&srcs, Some(&options.dest_root), options.date_layout, false)?;
        let plan = ingest::plan_ingest(&scan, &options);
        ingest::check_space(&plan, &options)?;

        let mut last_emit = Instant::now() - Duration::from_secs(1);
        let mut last_phase = String::new();
        let report = ingest::run_ingest(&plan, &options, &state.cancel, &mut |prog| {
            let now = Instant::now();
            if prog.phase != last_phase
                || now.duration_since(last_emit) >= Duration::from_millis(100)
                || prog.files_done == prog.files_total
            {
                last_phase = prog.phase.clone();
                last_emit = now;
                let _ = app.emit("ingest-progress", &prog);
            }
        });
        Ok(report)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn ingest_cancel(state: State<'_, Arc<IngestState>>) {
    state.cancel.store(true, Ordering::Relaxed);
}

#[tauri::command]
async fn ingest_eject(path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || ingest::eject_card(std::path::Path::new(&path)))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
fn ingest_close_sessions(ingest_thumbs: State<'_, Arc<ingest_thumbs::IngestThumbs>>) {
    camera_device::close_all_sessions();
    ingest_thumbs.clear();
}

#[tauri::command]
async fn superpicky_probe(
    config: Option<superpicky_run::SuperPickyConfig>,
) -> Result<superpicky_run::ProbeStatus, String> {
    let cfg = superpicky_run::resolve_config(config);
    tauri::async_runtime::spawn_blocking(move || superpicky_run::probe_status(&cfg))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn superpicky_has_checkpoint(dir: String) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || {
        superpicky_run::has_resume_checkpoint(std::path::Path::new(&dir))
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
async fn superpicky_folder_status(dir: String) -> Result<superpicky_run::FolderSpStatus, String> {
    tauri::async_runtime::spawn_blocking(move || {
        superpicky_run::folder_status(std::path::Path::new(&dir))
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
async fn superpicky_reset(
    dir: String,
    clear_species_locks: Option<bool>,
    config: Option<superpicky_run::SuperPickyConfig>,
    runner: State<'_, Arc<superpicky_run::SuperPickyRunner>>,
) -> Result<(), String> {
    let cfg = superpicky_run::resolve_config(config);
    let runner = Arc::clone(&runner);
    let clear_locks = clear_species_locks.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || {
        runner.reset(&cfg, std::path::Path::new(&dir), clear_locks)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn superpicky_analyze_video(
    path: String,
    options: superpicky_run::VideoAnalyzeOptions,
    config: Option<superpicky_run::SuperPickyConfig>,
) -> Result<serde_json::Value, String> {
    let cfg = superpicky_run::resolve_config(config);
    tauri::async_runtime::spawn_blocking(move || {
        superpicky_run::run_video_analysis(&cfg, std::path::Path::new(&path), &options)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 导出报告或 eBird 清单（阻塞子进程放在后台线程池，不卡住界面）。
/// Export a report or eBird checklist (runs the blocking subprocess on a worker thread).
#[tauri::command]
async fn superpicky_export(
    kind: superpicky_run::ExportKind,
    dir: String,
    output: String,
    options: superpicky_run::ExportOptions,
    config: Option<superpicky_run::SuperPickyConfig>,
    runner: State<'_, Arc<superpicky_run::SuperPickyRunner>>,
) -> Result<String, String> {
    let cfg = superpicky_run::resolve_config(config);
    let runner = Arc::clone(&runner);
    tauri::async_runtime::spawn_blocking(move || {
        runner.export(
            &cfg,
            kind,
            std::path::Path::new(&dir),
            std::path::Path::new(&output),
            &options,
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn superpicky_warmup(
    targets: Option<Vec<String>>,
    config: Option<superpicky_run::SuperPickyConfig>,
    app: AppHandle,
    worker: State<'_, Arc<engine_worker::EngineWorker>>,
) {
    let cfg = superpicky_run::resolve_config(config);
    let target_list = targets.unwrap_or_else(|| vec!["cull".into()]);
    let worker = Arc::clone(&worker);
    worker.warmup(cfg, target_list, move |status| {
        let _ = app.emit("superpicky-worker-status", status);
    });
}

#[tauri::command]
fn superpicky_worker_status(
    worker: State<'_, Arc<engine_worker::EngineWorker>>,
) -> engine_worker::WorkerStatus {
    worker.status()
}

#[tauri::command]
async fn superpicky_start(
    dir: String,
    options: superpicky_run::RunOptions,
    config: Option<superpicky_run::SuperPickyConfig>,
    app: AppHandle,
    runner: State<'_, Arc<superpicky_run::SuperPickyRunner>>,
    worker: State<'_, Arc<engine_worker::EngineWorker>>,
) -> Result<superpicky_run::RunOutcome, String> {
    let cfg = superpicky_run::resolve_config(config);
    let runner = Arc::clone(&runner);
    let worker = Arc::clone(&worker);
    tauri::async_runtime::spawn_blocking(move || {
        let path = std::path::Path::new(&dir);
        if let Some(outcome) = worker.run_process(&cfg, path, &options, |ev| {
            let _ = app.emit("superpicky-progress", ev);
        })? {
            return Ok(outcome);
        }
        runner.run(&cfg, path, &options, |ev| {
            let _ = app.emit("superpicky-progress", ev);
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The engine's pre-run summary for the culling dialog (`process DIR --plan`);
/// `None` when the engine is too old to offer it.
#[tauri::command]
async fn superpicky_plan(
    dir: String,
    options: superpicky_run::RunOptions,
    config: Option<superpicky_run::SuperPickyConfig>,
) -> Result<Option<serde_json::Map<String, serde_json::Value>>, String> {
    let cfg = superpicky_run::resolve_config(config);
    tauri::async_runtime::spawn_blocking(move || superpicky_engine::plan(&cfg, std::path::Path::new(&dir), &options))
        .await
        .map_err(|e| e.to_string())?
}

/// Identifies a single photo via `identify <image> --json` without touching the photo or report.db.
/// Does not take the culling mutex; if a newer identify request arrives while this one is running,
/// returns `Ok(None)` so the superseded result is discarded.
#[tauri::command]
async fn superpicky_identify(
    image: String,
    options: superpicky_engine::IdentifyOptions,
    config: Option<superpicky_run::SuperPickyConfig>,
    state: State<'_, Arc<BirdIdState>>,
    worker: State<'_, Arc<engine_worker::EngineWorker>>,
) -> Result<Option<superpicky_engine::IdentifyResult>, String> {
    let cfg = superpicky_run::resolve_config(config);
    let seq = state.active_seq.fetch_add(1, Ordering::AcqRel) + 1;
    let state = Arc::clone(&state);
    let worker = Arc::clone(&worker);
    let res = tauri::async_runtime::spawn_blocking(move || {
        let path = std::path::Path::new(&image);
        if let Some(warm_res) = worker.identify(&cfg, path, &options)? {
            return Ok(warm_res);
        }
        superpicky_engine::identify(&cfg, path, &options)
    })
    .await
    .map_err(|e| e.to_string())?;
    if state.active_seq.load(Ordering::Acquire) != seq {
        return Ok(None);
    }
    res.map(Some)
}

fn birdid_paste_dir(app: &tauri::AppHandle) -> PathBuf {
    use tauri::Manager;
    let cache_root = app
        .path()
        .app_cache_dir()
        .unwrap_or_else(|_| std::env::temp_dir().join("superpicky"));
    birdid_media::paste_dir(&cache_root)
}

/// Reads an image from the OS clipboard, saves it to `<cache>/birdid-paste/<ts>.png`,
/// deletes any previous temporary paste file, and returns its path (`None` if no image).
#[tauri::command]
async fn birdid_paste_image(
    app: tauri::AppHandle,
    state: State<'_, Arc<BirdIdState>>,
) -> Result<Option<String>, String> {
    use tauri_plugin_clipboard_manager::ClipboardExt;
    let dir = birdid_paste_dir(&app);
    let state = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || {
        let img = match app.clipboard().read_image() {
            Ok(img) => img,
            Err(_) => return Ok(None),
        };
        let width = img.width();
        let height = img.height();
        let rgba = img.rgba().to_vec();
        let path = birdid_media::save_rgba_as_png(&dir, width, height, &rgba)?;
        let prev = state.last_temp.lock().unwrap().replace(path.clone());
        if let Some(old) = prev {
            birdid_media::remove_paste_file(&dir, &old);
        }
        Ok(Some(path.to_string_lossy().into_owned()))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Captures a screenshot via the OS tool (`screencapture -i -x` on macOS, `ms-screenclip:` on Windows).
/// On Windows the window is minimized until the snip reaches the clipboard, the user opens the
/// window again, or a minute passes.
/// On macOS, temporarily hides the calling window before launching `screencapture` and
/// unconditionally restores + focuses it via a Drop guard when capture finishes or cancels.
#[tauri::command]
async fn birdid_screenshot(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    state: State<'_, Arc<BirdIdState>>,
) -> Result<Option<String>, String> {
    let dir = birdid_paste_dir(&app);
    let state = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(target_os = "macos")]
        struct WindowRestoreGuard(tauri::WebviewWindow);
        #[cfg(target_os = "macos")]
        impl Drop for WindowRestoreGuard {
            fn drop(&mut self) {
                let _ = self.0.show();
                let _ = self.0.set_focus();
            }
        }

        #[cfg(target_os = "macos")]
        let _restore_guard = {
            let _ = window.hide();
            std::thread::sleep(std::time::Duration::from_millis(220));
            WindowRestoreGuard(window)
        };
        #[cfg(target_os = "windows")]
        let maybe_path = {
            use tauri_plugin_clipboard_manager::ClipboardExt;
            let before = birdid_media::clipboard_sequence();
            let _ = window.minimize();
            std::thread::sleep(std::time::Duration::from_millis(300));
            let shot = birdid_media::capture_screenshot(&dir).and_then(|_| {
                birdid_media::wait_for_snip(
                    || {
                        // Opening the window again without a snip means the user gave up.
                        let back = !window.is_minimized().unwrap_or(true);
                        if birdid_media::clipboard_sequence() == before {
                            return Ok(if back { birdid_media::SnipPoll::Cancelled } else { birdid_media::SnipPoll::Waiting });
                        }
                        // The image can lag behind the change; text copied meanwhile is not a snip.
                        match app.clipboard().read_image() {
                            Ok(img) => birdid_media::save_rgba_as_png(&dir, img.width(), img.height(), img.rgba())
                                .map(birdid_media::SnipPoll::Ready),
                            Err(_) if back => Ok(birdid_media::SnipPoll::Cancelled),
                            Err(_) => Ok(birdid_media::SnipPoll::Waiting),
                        }
                    },
                    std::time::Duration::from_millis(250),
                    std::time::Duration::from_secs(60),
                )
            });
            let _ = window.unminimize();
            let _ = window.set_focus();
            shot?
        };
        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        let _ = window;

        #[cfg(not(target_os = "windows"))]
        let maybe_path = birdid_media::capture_screenshot(&dir)?;
        if let Some(path) = maybe_path {
            let prev = state.last_temp.lock().unwrap().replace(path.clone());
            if let Some(old) = prev {
                birdid_media::remove_paste_file(&dir, &old);
            }
            Ok(Some(path.to_string_lossy().into_owned()))
        } else {
            Ok(None)
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Deletes the temporary paste / screenshot file created by the BirdID panel (called on close).
#[tauri::command]
fn birdid_cleanup_paste(app: tauri::AppHandle, state: State<'_, Arc<BirdIdState>>) {
    let dir = birdid_paste_dir(&app);
    if let Some(old) = state.last_temp.lock().unwrap().take() {
        birdid_media::remove_paste_file(&dir, &old);
    }
}

/// Saves a dropped file (HTML5 drag-and-drop fallback when `dragDropEnabled` is false)
/// into `<cache>/birdid-paste/` and returns its path.
#[tauri::command]
async fn birdid_save_dropped_file(
    app: tauri::AppHandle,
    name: String,
    bytes: Vec<u8>,
    state: State<'_, Arc<BirdIdState>>,
) -> Result<String, String> {
    let dir = birdid_paste_dir(&app);
    let state = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || {
        let path = birdid_media::save_dropped_bytes(&dir, &name, &bytes)?;
        let prev = state.last_temp.lock().unwrap().replace(path.clone());
        if let Some(old) = prev {
            birdid_media::remove_paste_file(&dir, &old);
        }
        Ok(path.to_string_lossy().into_owned())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Folders of the drop the page just received (macOS; Windows answers with an event,
/// see `folder_drop`). Not async: AppKit's pasteboard is read on the main thread.
#[tauri::command]
fn dropped_folders() -> Vec<String> {
    folder_drop::last_dropped()
}

/// Registers an existing image/RAW file for `preview://localhost/adhoc-<token>-<size>` display.
#[tauri::command]
fn birdid_preview_token(path: String, previews: State<'_, Arc<Previews>>) -> Result<u64, String> {
    let p = PathBuf::from(&path);
    if !p.is_file() {
        return Err("File not found".into());
    }
    Ok(previews.register_adhoc(p))
}

/// Searches bird species via `species search <query> --json`.
#[tauri::command]
async fn superpicky_species_search(
    query: String,
    limit: Option<u32>,
    config: Option<superpicky_run::SuperPickyConfig>,
) -> Result<superpicky_engine::SpeciesSearchResult, String> {
    let cfg = superpicky_run::resolve_config(config);
    tauri::async_runtime::spawn_blocking(move || {
        superpicky_engine::species_search(&cfg, &query, limit)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Opens macOS System Settings -> Privacy & Security -> Automation.
#[tauri::command]
fn apple_photos_open_automation_settings() -> Result<(), String> {
    apple_photos::open_automation_settings()
}

/// Cancels an in-flight Apple Photos import (gives `osascript` a 5s grace period).
#[tauri::command]
fn apple_photos_cancel(state: State<'_, Arc<apple_photos::ApplePhotosState>>) {
    state.cancel();
}

/// Imports selected / filtered photos into Apple Photos (`SuperPicky Imports / <album>`).
#[tauri::command]
async fn apple_photos_import(
    app: tauri::AppHandle,
    album_name: String,
    items: Vec<apple_photos::ApplePhotosCandidate>,
    skip_duplicates: bool,
    state: State<'_, Arc<apple_photos::ApplePhotosState>>,
) -> Result<apple_photos::ApplePhotosResult, String> {
    let state = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || {
        apple_photos::run_import(&state, &album_name, &items, skip_duplicates, |p| {
            let _ = app.emit("apple-photos-progress", p);
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Retries metadata writes for Photos media items that failed on first write.
#[tauri::command]
async fn apple_photos_retry_metadata(
    app: tauri::AppHandle,
    album_name: String,
    targets: Vec<apple_photos::ApplePhotosRepairTarget>,
    state: State<'_, Arc<apple_photos::ApplePhotosState>>,
) -> Result<apple_photos::ApplePhotosResult, String> {
    let state = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || {
        apple_photos::run_retry_metadata(&state, &album_name, &targets, |p| {
            let _ = app.emit("apple-photos-progress", p);
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Fetches species details via `species info <key> --json`.
#[tauri::command]
async fn superpicky_species_info(
    key: String,
    config: Option<superpicky_run::SuperPickyConfig>,
) -> Result<superpicky_engine::SpeciesInfo, String> {
    let cfg = superpicky_run::resolve_config(config);
    tauri::async_runtime::spawn_blocking(move || superpicky_engine::species_info(&cfg, &key))
        .await
        .map_err(|e| e.to_string())?
}

type JsonMap = serde_json::Map<String, serde_json::Value>;

/// The engine's culling settings for the settings window; `None` for an engine too old.
#[tauri::command]
async fn superpicky_config_get(config: Option<superpicky_run::SuperPickyConfig>) -> Result<Option<Vec<JsonMap>>, String> {
    let cfg = superpicky_run::resolve_config(config);
    tauri::async_runtime::spawn_blocking(move || superpicky_engine::config_get(&cfg))
        .await
        .map_err(|e| e.to_string())?
}

/// Writes engine settings as `[key, value]` pairs (all or none).
#[tauri::command]
async fn superpicky_config_set(
    pairs: Vec<(String, String)>,
    config: Option<superpicky_run::SuperPickyConfig>,
) -> Result<JsonMap, String> {
    let cfg = superpicky_run::resolve_config(config);
    tauri::async_runtime::spawn_blocking(move || superpicky_engine::config_set(&cfg, &pairs))
        .await
        .map_err(|e| e.to_string())?
}

/// Restores the engine's default settings (the engine backs up the old file).
#[tauri::command]
async fn superpicky_config_restore(config: Option<superpicky_run::SuperPickyConfig>) -> Result<JsonMap, String> {
    let cfg = superpicky_run::resolve_config(config);
    tauri::async_runtime::spawn_blocking(move || superpicky_engine::config_restore(&cfg))
        .await
        .map_err(|e| e.to_string())?
}

/// Country list (`country` empty) or one country's regions, for the Bird ID location picker.
#[tauri::command]
async fn superpicky_regions(
    country: Option<String>,
    system_country: Option<String>,
    config: Option<superpicky_run::SuperPickyConfig>,
) -> Result<Option<JsonMap>, String> {
    let cfg = superpicky_run::resolve_config(config);
    tauri::async_runtime::spawn_blocking(move || {
        superpicky_engine::regions(&cfg, country.as_deref(), system_country.as_deref())
    })
        .await
        .map_err(|e| e.to_string())?
}

/// The engine's health check for the About page; `deep` loads every model once.
#[tauri::command]
async fn superpicky_doctor(deep: bool, config: Option<superpicky_run::SuperPickyConfig>) -> Result<Option<JsonMap>, String> {
    let cfg = superpicky_run::resolve_config(config);
    tauri::async_runtime::spawn_blocking(move || superpicky_engine::doctor(&cfg, deep))
        .await
        .map_err(|e| e.to_string())?
}

/// The folder's previous processing log for the console; `None` on an older engine.
#[tauri::command]
async fn superpicky_previous_log(
    dir: String,
    config: Option<superpicky_run::SuperPickyConfig>,
) -> Result<Option<Vec<JsonMap>>, String> {
    let cfg = superpicky_run::resolve_config(config);
    tauri::async_runtime::spawn_blocking(move || superpicky_engine::previous_log(&cfg, std::path::Path::new(&dir)))
        .await
        .map_err(|e| e.to_string())?
}

/// Anonymous usage statistics switch and launch report. A development build never reports.
#[tauri::command]
async fn superpicky_telemetry(
    action: String,
    config: Option<superpicky_run::SuperPickyConfig>,
) -> Result<Option<bool>, String> {
    if cfg!(debug_assertions) && action == "ping" {
        return Ok(None);
    }
    let cfg = superpicky_run::resolve_config(config);
    tauri::async_runtime::spawn_blocking(move || superpicky_engine::telemetry(&cfg, &action))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
fn play_completion_sound(app: tauri::AppHandle) -> Result<(), String> {
    use tauri::Manager;
    let wav = app
        .path()
        .resolve("resources/sounds/done.wav", tauri::path::BaseDirectory::Resource)
        .map_err(|e| e.to_string())?;
    sound::play(&wav).map_err(|e| e.to_string())
}

#[tauri::command]
fn superpicky_cancel(
    runner: State<'_, Arc<superpicky_run::SuperPickyRunner>>,
    worker: State<'_, Arc<engine_worker::EngineWorker>>,
) -> bool {
    // Not short-circuited: while falling back to the one-shot engine only the runner has a job.
    let worker_hit = worker.cancel_process();
    runner.cancel() || worker_hit
}

/// Writes a rating change back into the SuperPicky results holding `paths`
/// (report.db, caption, rating folder); see `superpicky_writeback`.
#[tauri::command]
async fn superpicky_set_rating(
    paths: Vec<String>,
    rating: u8,
    config: Option<superpicky_run::SuperPickyConfig>,
    state: State<'_, Arc<superpicky_writeback::WritebackState>>,
    store: State<'_, Arc<marks::Store>>,
) -> Result<superpicky_writeback::WritebackOutcome, String> {
    if rating > 5 {
        return Err(format!("rating must be 0-5, got {rating}"));
    }
    let cfg = superpicky_run::resolve_config(config);
    let store = Arc::clone(&store);
    let state = Arc::clone(&state);
    let paths: Vec<std::path::PathBuf> = paths.into_iter().map(std::path::PathBuf::from).collect();
    tauri::async_runtime::spawn_blocking(move || superpicky_writeback::set_rating(&state, &cfg, &paths, rating, &store))
        .await
        .map_err(|e| e.to_string())
}

/// Changes the species of `paths` in their SuperPicky results (bursts change as a group).
#[tauri::command]
async fn superpicky_set_species(
    paths: Vec<String>,
    species: superpicky_writeback::SpeciesName,
    config: Option<superpicky_run::SuperPickyConfig>,
    state: State<'_, Arc<superpicky_writeback::WritebackState>>,
) -> Result<superpicky_writeback::WritebackOutcome, String> {
    let cfg = superpicky_run::resolve_config(config);
    let state = Arc::clone(&state);
    let paths: Vec<std::path::PathBuf> = paths.into_iter().map(std::path::PathBuf::from).collect();
    tauri::async_runtime::spawn_blocking(move || superpicky_writeback::set_species(&state, &cfg, &paths, &species))
        .await
        .map_err(|e| e.to_string())
}

/// Marks `paths` as not a bird in their SuperPicky results.
#[tauri::command]
async fn superpicky_mark_no_bird(
    paths: Vec<String>,
    config: Option<superpicky_run::SuperPickyConfig>,
    state: State<'_, Arc<superpicky_writeback::WritebackState>>,
) -> Result<superpicky_writeback::WritebackOutcome, String> {
    let cfg = superpicky_run::resolve_config(config);
    let state = Arc::clone(&state);
    let paths: Vec<std::path::PathBuf> = paths.into_iter().map(std::path::PathBuf::from).collect();
    tauri::async_runtime::spawn_blocking(move || superpicky_writeback::mark_no_bird(&state, &cfg, &paths))
        .await
        .map_err(|e| e.to_string())
}

/// Retags every photo of `from` as `to` in the SuperPicky batch holding `path`.
#[tauri::command]
async fn superpicky_merge_species(
    path: String,
    from: superpicky_writeback::SpeciesName,
    to: superpicky_writeback::SpeciesName,
    config: Option<superpicky_run::SuperPickyConfig>,
    state: State<'_, Arc<superpicky_writeback::WritebackState>>,
) -> Result<superpicky_writeback::WritebackOutcome, String> {
    let cfg = superpicky_run::resolve_config(config);
    let state = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || {
        superpicky_writeback::merge_species(&state, &cfg, std::path::Path::new(&path), &from, &to)
    })
    .await
    .map_err(|e| e.to_string())
}

/// Re-identifies `paths` with SuperPicky (read-only) and returns candidate species.
#[tauri::command]
async fn superpicky_reidentify(
    paths: Vec<String>,
    top: Option<u8>,
    config: Option<superpicky_run::SuperPickyConfig>,
    state: State<'_, Arc<superpicky_writeback::WritebackState>>,
) -> Result<superpicky_writeback::ReidOutcome, String> {
    let cfg = superpicky_run::resolve_config(config);
    let state = Arc::clone(&state);
    let paths: Vec<std::path::PathBuf> = paths.into_iter().map(std::path::PathBuf::from).collect();
    tauri::async_runtime::spawn_blocking(move || superpicky_writeback::reidentify(&state, &cfg, &paths, top.unwrap_or(5)))
        .await
        .map_err(|e| e.to_string())
}

/// After photos were deleted, or moved to `moved_to` outside their batch: drops their SuperPicky records (report.db), so
/// SuperPicky's reports stop counting them; see `superpicky_writeback::forget_missing`.
#[tauri::command]
async fn superpicky_forget_missing(
    paths: Vec<String>,
    moved_to: Option<String>,
    config: Option<superpicky_run::SuperPickyConfig>,
    state: State<'_, Arc<superpicky_writeback::WritebackState>>,
) -> Result<superpicky_writeback::WritebackOutcome, String> {
    let cfg = superpicky_run::resolve_config(config);
    let state = Arc::clone(&state);
    let mut paths: Vec<std::path::PathBuf> = paths.into_iter().map(std::path::PathBuf::from).collect();
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(dest) = moved_to {
            paths = superpicky_writeback::moved_out_of_batch(&paths, std::path::Path::new(&dest));
        }
        superpicky_writeback::forget_missing(&state, &cfg, &paths)
    })
        .await
        .map_err(|e| e.to_string())
}

/// Drops the cached SuperPicky capabilities (after the program path changes).
#[tauri::command]
fn superpicky_writeback_forget(state: State<'_, Arc<superpicky_writeback::WritebackState>>) {
    state.forget();
}

/// Hugin toolchain status for the panorama dialog. `user_dir` = a bin folder the user picked.
#[tauri::command]
async fn pano_probe(user_dir: Option<String>) -> Result<pano::toolchain::ProbeStatus, String> {
    tauri::async_runtime::spawn_blocking(move || {
        pano::toolchain::probe(user_dir.as_deref().map(std::path::Path::new))
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
fn pano_default_options(preset: pano::pipeline::Preset) -> pano::pipeline::Options {
    preset.default_options()
}

#[tauri::command]
async fn pano_run(
    generation: u64,
    indices: Vec<u32>,
    options: pano::pipeline::Options,
    preview: bool,
    app: AppHandle,
    thumbs: State<'_, Arc<Thumbs>>,
    runner: State<'_, Arc<pano::runner::PanoRunner>>,
) -> Result<pano::runner::RunOutcome, String> {
    let paths: Vec<std::path::PathBuf> = indices
        .iter()
        .map(|&i| thumbs.path(generation, i).ok_or_else(|| "pano.error.stale".to_string()))
        .collect::<Result<_, _>>()?;
    pano::runner::validate_selection(&paths)?;
    let frames: Vec<pano::pipeline::Frame> = paths
        .into_iter()
        .zip(indices.iter())
        .map(|(path, &i)| {
            let orientation = thumbs
                .orientation(generation, i)
                .or_else(|| bv_preview::RawFile::open(&path).ok().and_then(|r| r.info().orientation))
                .unwrap_or(1);
            pano::pipeline::Frame { path, orientation }
        })
        .collect();
    let runner = Arc::clone(&runner);
    tauri::async_runtime::spawn_blocking(move || {
        runner.run_job(|cancel| {
            let tc = pano::toolchain::locate(None).map_err(|_| "pano.error.toolchain".to_string())?;
            let mode = if preview { pano::pipeline::Mode::Preview } else { pano::pipeline::Mode::Final };
            pano::pipeline::run(&tc, &frames, &options, mode, cancel, &mut |p| {
                let _ = app.emit("pano-progress", p);
            })
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn pano_cancel(runner: State<'_, Arc<pano::runner::PanoRunner>>) -> bool {
    runner.cancel()
}

#[tauri::command]
async fn aesthetics_probe(
    dir: String,
    recursive: bool,
    config: Option<aesthetics_run::AestheticsConfig>,
) -> Result<aesthetics_run::AestheticsProbeResult, String> {
    let cfg = aesthetics_run::resolve_config(config);
    tauri::async_runtime::spawn_blocking(move || {
        aesthetics_run::probe(&cfg, std::path::Path::new(&dir), recursive)
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
async fn aesthetics_start(
    dir: String,
    options: aesthetics_run::AestheticsRunOptions,
    config: Option<aesthetics_run::AestheticsConfig>,
    app: AppHandle,
    runner: State<'_, Arc<aesthetics_run::AestheticsRunner>>,
) -> Result<aesthetics_run::AestheticsRunOutcome, String> {
    let cfg = aesthetics_run::resolve_config(config);
    let runner = Arc::clone(&runner);
    tauri::async_runtime::spawn_blocking(move || {
        runner.run(&cfg, std::path::Path::new(&dir), &options, |ev| {
            let _ = app.emit("aesthetics-progress", ev);
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn aesthetics_cancel(runner: State<'_, Arc<aesthetics_run::AestheticsRunner>>) -> bool {
    runner.cancel()
}

#[tauri::command]
async fn aesthetics_unload_model(
    config: Option<aesthetics_run::AestheticsConfig>,
) -> Result<(), String> {
    let cfg = aesthetics_run::resolve_config(config);
    tauri::async_runtime::spawn_blocking(move || aesthetics_run::unload_configured_model(&cfg))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let marks_store = Arc::new(marks::Store::default());
    let thumbs = Thumbs::new(Arc::clone(&marks_store));
    thumbs.start_workers();
    let for_protocol = Arc::clone(&thumbs);
    let previews = Previews::new(Arc::clone(&thumbs));
    let previews_protocol = Arc::clone(&previews);
    let thumbs_for_drives = Arc::clone(&thumbs);
    let thumbs_exit = Arc::clone(&thumbs);
    // One slot for both culling paths: a cull (resident or one-shot) and a reset never overlap.
    let sp_slot: Arc<superpicky_run::RunSlot> = Arc::default();
    let sp_runner = Arc::new(superpicky_run::SuperPickyRunner::with_slot(Arc::clone(&sp_slot)));
    let sp_runner_exit = Arc::clone(&sp_runner);
    let sp_worker = Arc::new(engine_worker::EngineWorker::with_slot(sp_slot));
    let sp_worker_exit = Arc::clone(&sp_worker);
    let sp_worker_lightroom = Arc::clone(&sp_worker);
    let focus_store = Arc::new(focus::FocusStore::new());
    let focus_exit = Arc::clone(&focus_store);
    let ae_runner = Arc::new(aesthetics_run::AestheticsRunner::new());
    let ae_runner_exit = Arc::clone(&ae_runner);
    let pano_runner = Arc::new(pano::runner::PanoRunner::new());
    let pano_runner_exit = Arc::clone(&pano_runner);
    let pano_protocol = Arc::clone(&pano_runner);
    let ingest_thumbs = ingest_thumbs::IngestThumbs::new();
    let ingest_thumbs_protocol = Arc::clone(&ingest_thumbs);
    let cwd = std::env::current_dir().unwrap_or_else(|_| std::path::PathBuf::from("/"));
    let launch = Arc::new(launch_open::LaunchState::from_args(std::env::args_os(), &cwd));
    let launch_instance = Arc::clone(&launch);
    #[cfg(target_os = "macos")]
    let launch_events = Arc::clone(&launch);

    tauri::Builder::default()
        // Must be the first plugin: a second launch (e.g. SuperPicky opening a folder while
        // Birdsville is running) hands its arguments to this instance and exits.
        .plugin(tauri_plugin_single_instance::init(move |app, args, cwd| {
            match launch_open::folder_from_args(args.into_iter().map(std::ffi::OsString::from), std::path::Path::new(&cwd)) {
                Some(dir) => handle_open_request(app, &launch_instance, &dir),
                None => focus_main_window(app),
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .manage(thumbs)
        .manage(ingest_thumbs)
        .manage(pano_runner)
        .manage(previews)
        .manage(marks_store)
        .manage(Arc::new(SendState::default()))
        .manage(Arc::new(IngestState::default()))
        .manage(Arc::new(FolderMoveState::default()))
        .manage(Arc::new(BirdIdState::default()))
        .manage(Arc::new(update_check::UpdateDownloadState::default()))
        .manage(Arc::new(apple_photos::ApplePhotosState::default()))
        .manage(focus_store)
        .manage(Arc::new(watch::FolderWatch::default()))
        .manage(sp_runner)
        .manage(sp_worker)
        .manage(Arc::new(lightroom::LightroomState::default()))
        // Rating write-back to SuperPicky; a write-back still running at exit is left to
        // finish (it is short, and stopping it mid-move would split a photo from its sidecar).
        .manage(Arc::new(superpicky_writeback::WritebackState::new()))
        .manage(ae_runner)
        .manage(launch)
        .setup(move |app| {
            use tauri::Manager;
            lightroom::start(Arc::clone(&app.state::<Arc<lightroom::LightroomState>>()), sp_worker_lightroom);
            let cache_root = app.path().app_cache_dir().unwrap_or_else(|_| std::env::temp_dir().join("superpicky"));
            birdid_media::clear_paste_dir(&birdid_media::paste_dir(&cache_root));
            match diskcache::DiskCache::open_standalone(cache_root.join("thumbs"), thumbs::DISK_CAP) {
                Ok(c) => thumbs_for_drives.attach_disk(c),
                Err(e) => eprintln!("thumbnail disk cache disabled: {e}"),
            }
            let captures = capture::Captures::open(&cache_root.join("capture.sqlite"), Arc::clone(&thumbs_for_drives))
                .or_else(|e| {
                    eprintln!("capture-time cache disabled: {e}");
                    capture::Captures::open(std::path::Path::new(":memory:"), Arc::clone(&thumbs_for_drives))
                })
                .expect("in-memory capture-time store");
            app.manage(captures);
            app.manage(drives::Drives::new(app.handle().clone(), thumbs_for_drives));
            camera_device::init();
            #[cfg(target_os = "windows")]
            if let Some(win) = app.get_webview_window("main") {
                folder_drop::attach(&win);
            }
            {
                use tauri::path::BaseDirectory;
                let data_dir = app.path().app_data_dir().unwrap_or_else(|_| std::env::temp_dir().join("superpicky"));
                let ref_path = app
                    .path()
                    .resolve("resources/species_ref.sqlite", BaseDirectory::Resource)
                    .unwrap_or_default();
                app.manage(stats::commands::StatsState::open(&data_dir, &ref_path));
            }

            let open_item = MenuItemBuilder::with_id("open-folder", "Open Folder…")
                .accelerator("CmdOrCtrl+O")
                .build(app)?;
            let ingest_item = MenuItemBuilder::with_id("ingest", "Import from Card…")
                .build(app)?;
            let quick_export_item = MenuItemBuilder::with_id("quick-export", "Quick Export…")
                .accelerator("CmdOrCtrl+Shift+E")
                .build(app)?;
            #[cfg(target_os = "macos")]
            let apple_photos_item = Some(
                MenuItemBuilder::with_id("apple-photos", "Import to Apple Photos…")
                    .build(app)?,
            );
            #[cfg(not(target_os = "macos"))]
            let apple_photos_item: Option<MenuItem<Wry>> = None;
            let settings_item = MenuItemBuilder::with_id("settings", "Settings…")
                .accelerator("CmdOrCtrl+,")
                .build(app)?;
            let check_updates_item = MenuItemBuilder::with_id("check-updates", "Check for Updates…")
                .build(app)?;
            let batch_rename_item = MenuItemBuilder::with_id("batch-rename", "Batch Rename…")
                .accelerator("CmdOrCtrl+Shift+R")
                .build(app)?;
            let edit_meta_item = MenuItemBuilder::with_id("edit-meta", "Edit Metadata / EXIF…")
                .accelerator("CmdOrCtrl+I")
                .build(app)?;
            let meta_filter_item = MenuItemBuilder::with_id("meta-filter", "Metadata Filter")
                .accelerator("CmdOrCtrl+F")
                .build(app)?;
            let move_item = MenuItemBuilder::with_id("move-photos", "Move to…")
                .enabled(false)
                .build(app)?;
            let copy_item = MenuItemBuilder::with_id("copy-photos", "Copy to…")
                .enabled(false)
                .build(app)?;
            let trash_item = MenuItemBuilder::with_id("trash-photos", "Move to Trash")
                .enabled(false)
                .build(app)?;

            let mut file_builder = SubmenuBuilder::new(app, "File")
                .item(&open_item)
                .item(&ingest_item)
                .separator()
                .item(&quick_export_item);
            if let Some(item) = &apple_photos_item {
                file_builder = file_builder.item(item);
            }
            file_builder = file_builder
                .separator()
                .item(&move_item)
                .item(&copy_item)
                .item(&trash_item);
            #[cfg(not(target_os = "macos"))]
            {
                file_builder = file_builder.separator().item(&settings_item);
            }
            let file_menu = file_builder.build()?;

            let undo_item = PredefinedMenuItem::undo(app, None)?;
            let redo_item = PredefinedMenuItem::redo(app, None)?;
            let cut_item = PredefinedMenuItem::cut(app, None)?;
            let copy_edit_item = PredefinedMenuItem::copy(app, None)?;
            let paste_item = PredefinedMenuItem::paste(app, None)?;
            let select_all_item = PredefinedMenuItem::select_all(app, None)?;
            let edit_menu = SubmenuBuilder::new(app, "Edit")
                .item(&undo_item)
                .item(&redo_item)
                .separator()
                .item(&cut_item)
                .item(&copy_edit_item)
                .item(&paste_item)
                .item(&select_all_item)
                .separator()
                .item(&edit_meta_item)
                .item(&batch_rename_item)
                .build()?;

            let rotate_left_item = MenuItemBuilder::with_id("rotate-left", "Rotate Left 90°")
                .accelerator("CmdOrCtrl+[")
                .enabled(false)
                .build(app)?;
            let rotate_right_item = MenuItemBuilder::with_id("rotate-right", "Rotate Right 90°")
                .accelerator("CmdOrCtrl+]")
                .enabled(false)
                .build(app)?;
            let mark_pick_item = MenuItemBuilder::with_id("mark-pick", "Flag as Pick (P)")
                .enabled(false)
                .build(app)?;
            let mark_reject_item = MenuItemBuilder::with_id("mark-reject", "Flag as Reject (X)")
                .enabled(false)
                .build(app)?;
            let mark_unflag_item = MenuItemBuilder::with_id("mark-unflag", "Clear Flag (U)")
                .enabled(false)
                .build(app)?;
            let toggle_quick_item = MenuItemBuilder::with_id("toggle-quick", "Toggle Quick Collection (B)")
                .enabled(false)
                .build(app)?;
            let photo_menu = SubmenuBuilder::new(app, "Photo")
                .item(&rotate_left_item)
                .item(&rotate_right_item)
                .separator()
                .item(&mark_pick_item)
                .item(&mark_reject_item)
                .item(&mark_unflag_item)
                .separator()
                .item(&toggle_quick_item)
                .build()?;

            let view_grid_item = MenuItemBuilder::with_id("view-grid", "Grid View (G)").build(app)?;
            let view_loupe_item = MenuItemBuilder::with_id("view-loupe", "Loupe View (E)").build(app)?;
            let view_compare_item = MenuItemBuilder::with_id("view-compare", "Compare View (C)").build(app)?;
            let toggle_panels_item = MenuItemBuilder::with_id("toggle-panels", "Toggle Side Panels (Tab)").build(app)?;
            let toggle_focus_item = MenuItemBuilder::with_id("toggle-focus", "Focus Mode (⇧Tab)").build(app)?;
            let toggle_fullscreen_item = MenuItemBuilder::with_id("toggle-fullscreen", "Fullscreen (F)").build(app)?;
            let toggle_focus_point_item = MenuItemBuilder::with_id("toggle-focus-point", "Focus Point Overlay (A)").build(app)?;
            let toggle_info_overlay_item = MenuItemBuilder::with_id("toggle-info-overlay", "Info Overlay (I)").build(app)?;
            let toggle_clipping_item = MenuItemBuilder::with_id("toggle-clipping", "Highlight/Shadow Clipping").build(app)?;
            let slideshow_item = MenuItemBuilder::with_id("slideshow", "Slideshow (S)").enabled(false).build(app)?;
            let second_screen_item = MenuItemBuilder::with_id("second-screen", "Show on Other Display (D)").enabled(false).build(app)?;
            let bird_crop_item = MenuItemBuilder::with_id("bird-crop", "Crop Grid to Birds (Z)").enabled(false).build(app)?;
            let burst_stack_item = MenuItemBuilder::with_id("burst-stack", "Burst Stacking").enabled(false).build(app)?;
            let view_menu = SubmenuBuilder::new(app, "View")
                .item(&view_grid_item)
                .item(&view_loupe_item)
                .item(&view_compare_item)
                .separator()
                .item(&meta_filter_item)
                .separator()
                .item(&toggle_panels_item)
                .item(&toggle_focus_item)
                .item(&toggle_fullscreen_item)
                .item(&slideshow_item)
                .item(&second_screen_item)
                .separator()
                .item(&toggle_focus_point_item)
                .item(&toggle_info_overlay_item)
                .item(&toggle_clipping_item)
                .separator()
                .item(&bird_crop_item)
                .item(&burst_stack_item)
                .build()?;

            let open_workbench_item = MenuItemBuilder::with_id("open-workbench", "Smart Culling Workbench").build(app)?;
            let open_stats_item = MenuItemBuilder::with_id("open-stats", "Bird Statistics").build(app)?;
            let birdid_item = MenuItemBuilder::with_id("birdid", "Identify Bird…")
                .accelerator("CmdOrCtrl+Shift+I")
                .enabled(false)
                .build(app)?;
            let species_lookup_item = MenuItemBuilder::with_id("species-lookup", "Bird Name Lookup…")
                .accelerator("CmdOrCtrl+Shift+F")
                .enabled(false)
                .build(app)?;
            let pano_stitch_item = MenuItemBuilder::with_id("pano-stitch", "Panorama Stitch…")
                .accelerator("CmdOrCtrl+Shift+P")
                .build(app)?;
            #[allow(unused_mut)]
            let mut tools_builder = SubmenuBuilder::new(app, "Tools")
                .item(&open_workbench_item)
                .item(&open_stats_item)
                .separator()
                .item(&birdid_item)
                .item(&species_lookup_item);
            #[cfg(not(target_os = "macos"))]
            {
                tools_builder = tools_builder.separator().item(&check_updates_item);
            }
            let tools_menu = tools_builder.build()?;

            let minimize_item = PredefinedMenuItem::minimize(app, None)?;
            let maximize_item = PredefinedMenuItem::maximize(app, None)?;
            let close_window_item = PredefinedMenuItem::close_window(app, None)?;
            let window_menu = SubmenuBuilder::new(app, "Window")
                .item(&minimize_item)
                .item(&maximize_item)
                .separator()
                .item(&close_window_item)
                .build()?;

            let about_item = MenuItemBuilder::with_id("about-app", "About SuperPicky").build(app)?;

            let help_guide_item = MenuItemBuilder::with_id("help-guide", "Guide & Shortcuts")
                .accelerator("CmdOrCtrl+/")
                .build(app)?;
            let help_onboarding_item =
                MenuItemBuilder::with_id("help-onboarding", "Welcome Guide…").build(app)?;
            let help_website_item =
                MenuItemBuilder::with_id("help-website", "Visit Website…").build(app)?;
            #[allow(unused_mut)]
            let mut help_builder = SubmenuBuilder::new(app, "Help")
                .item(&help_guide_item)
                .item(&help_onboarding_item)
                .separator()
                .item(&help_website_item);
            #[cfg(not(target_os = "macos"))]
            {
                help_builder = help_builder.separator().item(&about_item);
            }
            let help_menu = help_builder.build()?;

            #[allow(unused_mut)]
            let mut menu_builder = MenuBuilder::new(app);
            #[cfg(target_os = "macos")]
            let (services_item, hide_item, hide_others_item, show_all_item, quit_item) = {
                let services_item = PredefinedMenuItem::services(app, None)?;
                let hide_item = PredefinedMenuItem::hide(app, None)?;
                let hide_others_item = PredefinedMenuItem::hide_others(app, None)?;
                let show_all_item = PredefinedMenuItem::show_all(app, None)?;
                let quit_item = PredefinedMenuItem::quit(app, None)?;
                let app_menu = SubmenuBuilder::new(app, "SuperPicky")
                    .item(&about_item)
                    .item(&check_updates_item)
                    .separator()
                    .item(&settings_item)
                    .separator()
                    .item(&services_item)
                    .separator()
                    .item(&hide_item)
                    .item(&hide_others_item)
                    .item(&show_all_item)
                    .separator()
                    .item(&quit_item)
                    .build()?;
                menu_builder = menu_builder.item(&app_menu);
                (
                    Some(services_item),
                    Some(hide_item),
                    Some(hide_others_item),
                    Some(show_all_item),
                    Some(quit_item),
                )
            };
            #[cfg(not(target_os = "macos"))]
            let (services_item, hide_item, hide_others_item, show_all_item, quit_item) =
                (None, None, None, None, None);

            let menu = menu_builder
                .item(&file_menu)
                .item(&edit_menu)
                .item(&photo_menu)
                .item(&view_menu)
                .item(&tools_menu)
                .item(&window_menu)
                .item(&help_menu)
                .build()?;
            app.set_menu(menu)?;
            app.manage(MenuState {
                file_submenu: file_menu,
                open_item,
                ingest_item,
                quick_export_item,
                apple_photos_item,
                move_item,
                copy_item,
                trash_item,
                settings_item,
                check_updates_item,
                edit_submenu: edit_menu,
                undo_item,
                redo_item,
                cut_item,
                copy_edit_item,
                paste_item,
                select_all_item,
                edit_meta_item,
                batch_rename_item,
                photo_submenu: photo_menu,
                rotate_left_item,
                rotate_right_item,
                mark_pick_item,
                mark_reject_item,
                mark_unflag_item,
                toggle_quick_item,
                view_submenu: view_menu,
                view_grid_item,
                view_loupe_item,
                view_compare_item,
                meta_filter_item,
                toggle_panels_item,
                toggle_focus_item,
                toggle_fullscreen_item,
                toggle_focus_point_item,
                toggle_info_overlay_item,
                toggle_clipping_item,
                slideshow_item,
                second_screen_item,
                bird_crop_item,
                burst_stack_item,
                tools_submenu: tools_menu,
                open_workbench_item,
                open_stats_item,
                birdid_item,
                species_lookup_item,
                pano_stitch_item,
                pano_visible: Mutex::new(false),
                window_submenu: window_menu,
                minimize_item,
                maximize_item,
                close_window_item,
                help_submenu: help_menu,
                help_guide_item,
                help_onboarding_item,
                help_website_item,
                about_item,
                services_item,
                hide_item,
                hide_others_item,
                show_all_item,
                quit_item,
            });
            app.on_menu_event(|handle, ev| {
                let id = ev.id().as_ref();
                if matches!(
                    id,
                    "open-folder"
                        | "ingest"
                        | "quick-export"
                        | "apple-photos"
                        | "settings"
                        | "check-updates"
                        | "batch-rename"
                        | "edit-meta"
                        | "meta-filter"
                        | "rotate-left"
                        | "rotate-right"
                        | "mark-pick"
                        | "mark-reject"
                        | "mark-unflag"
                        | "toggle-quick"
                        | "view-grid"
                        | "view-loupe"
                        | "view-compare"
                        | "toggle-panels"
                        | "toggle-focus"
                        | "toggle-fullscreen"
                        | "toggle-focus-point"
                        | "toggle-info-overlay"
                        | "toggle-clipping"
                        | "slideshow"
                        | "second-screen"
                        | "bird-crop"
                        | "burst-stack"
                        | "open-workbench"
                        | "open-stats"
                        | "birdid"
                        | "species-lookup"
                        | "pano-stitch"
                        | "move-photos"
                        | "copy-photos"
                        | "trash-photos"
                        | "help-guide"
                        | "help-onboarding"
                        | "help-website"
                        | "about-app"
                ) {
                    let _ = handle.emit("menu-action", id);
                }
            });
            // The window is created hidden (tauri.conf.json); this places and shows it. After the
            // menu: on Windows the menu bar takes its height from the window's content.
            window_state::restore(app.handle());
            Ok(())
        })
        .on_window_event(|window, event| {
            window_state::on_window_event(window, event);
            second_screen::on_window_event(window, event);
        })
        .register_asynchronous_uri_scheme_protocol("thumb", move |_ctx, request, responder| {
            for_protocol.handle(request, responder);
        })
        .register_asynchronous_uri_scheme_protocol("preview", move |_ctx, request, responder| {
            previews_protocol.handle(request, responder);
        })
        .register_asynchronous_uri_scheme_protocol("birdthumb", |ctx, request, responder| {
            stats::commands::serve_thumb(ctx.app_handle(), request, responder);
        })
        .register_asynchronous_uri_scheme_protocol("pano", move |_ctx, request, responder| {
            responder.respond(pano_protocol.handle(request));
        })
        .register_asynchronous_uri_scheme_protocol("ingestthumb", move |_ctx, request, responder| {
            ingest_thumbs_protocol.handle(request, responder);
        })
        .invoke_handler(tauri::generate_handler![
            open_folder,
            second_screen::set_second_screen,
            open_collection,
            set_visible,
            thumb_stats,
            set_thumb_disk_cache,
            refresh_oriented,
            thumb_cache_folders,
            capture_times,
            fill_capture_times,
            thumb_cache_size,
            clear_thumb_cache,
            purge_thumb_cache,
            initial_folder,
            launch_request,
            report,
            folder_roots,
            list_folders,
            file_info,
            load_marks,
            save_mark,
            marks_refresh_changed,
            set_preview_wanted,
            existing_dirs,
            existing_apps,
            drives_startup,
            drive_touch,
            count_folder,
            editor_defaults,
            editor_name,
            default_staging_dir,
            send_to_editor,
            send_cancel,
            batches_list,
            batch_plan,
            batch_write_back,
            batch_discard,
            reveal,
            open_default,
            open_in_maps,
            check_for_updates,
            download_update_package,
            cancel_update_download,
            open_external_url,
            focus_point,
            rotate_entries,
            load_superpicky,
            load_aesthetics,
            aesthetics_folder_status,
            set_file_menu_enabled,
            set_birdid_menu_enabled,
            set_species_lookup_menu_enabled,
            set_stats_menu_enabled,
            set_menu_labels,
            set_pano_menu_visible,
            set_view_menu_enabled,
            open_third_party_notices,
            folder_create,
            folder_rename,
            folder_trash,
            folder_file_count,
            folder_delete_permanently,
            folder_affected_batches,
            folder_move_preflight,
            folder_move_same_volume,
            folder_copy_and_verify,
            folder_move_cancel,
            folder_remove_verified_sources,
            photos_move,
            photos_copy,
            photos_trash,
            paths_delete_permanently,
            ingest_cards,
            ingest_scan,
            ingest_set_visible,
            ingest_start,
            ingest_cancel,
            ingest_eject,
            ingest_close_sessions,
            superpicky_probe,
            superpicky_has_checkpoint,
            superpicky_folder_status,
            superpicky_reset,
            superpicky_analyze_video,
            superpicky_export,
            superpicky_warmup,
            lightroom::lightroom_set_language,
            lightroom::lightroom_plugin_status,
            lightroom::lightroom_install_plugin,
            superpicky_worker_status,
            superpicky_start,
            superpicky_cancel,
            superpicky_plan,
            superpicky_identify,
            birdid_paste_image,
            birdid_screenshot,
            birdid_cleanup_paste,
            birdid_save_dropped_file,
            dropped_folders,
            birdid_preview_token,
            superpicky_species_search,
            superpicky_species_info,
            apple_photos_import,
            apple_photos_retry_metadata,
            apple_photos_cancel,
            apple_photos_open_automation_settings,
            superpicky_config_get,
            superpicky_config_set,
            superpicky_config_restore,
            superpicky_regions,
            superpicky_doctor,
            superpicky_previous_log,
            superpicky_telemetry,
            play_completion_sound,
            superpicky_set_rating,
            superpicky_set_species,
            superpicky_mark_no_bird,
            superpicky_merge_species,
            superpicky_reidentify,
            superpicky_forget_missing,
            superpicky_writeback_forget,
            aesthetics_probe,
            pano_probe,
            pano_default_options,
            pano_run,
            pano_cancel,
            aesthetics_start,
            aesthetics_cancel,
            aesthetics_unload_model,
            stats::commands::locate_point,
            stats::commands::stats_roots,
            stats::commands::stats_add_root,
            stats::commands::stats_remove_root,
            stats::commands::stats_scan,
            stats::commands::stats_scan_cancel,
            stats::commands::stats_scan_status,
            stats::commands::stats_overview,
            stats::commands::stats_life_list,
            stats::commands::stats_years,
            stats::commands::stats_year,
            stats::commands::stats_regions,
            stats::commands::stats_region_species,
            stats::commands::stats_species,
            stats::commands::stats_species_records,
            stats::commands::stats_record_photos,
            stats::commands::stats_override_record,
            stats::commands::stats_new_species,
            stats::commands::stats_new_species_photos,
            stats::commands::stats_decide_species,
            stats::commands::stats_unreject,
            stats::commands::stats_undo_species,
            stats::commands::stats_rejected_species,
            stats::commands::stats_unidentified_count,
            stats::commands::stats_species_info,
            stats::commands::stats_search_species,
            stats::commands::stats_region_names,
            stats::commands::stats_thumbs_wanted,
            stats::commands::stats_clear_thumb_cache,
            stats::commands::stats_ref_meta,
            stats::commands::stats_photo_location,
            meta_editor::meta_read_batch,
            meta_editor::meta_apply_xmp,
            exiftool::exiftool_probe,
            exiftool::exiftool_inspect,
            batch_rename::rename_read_tokens,
            batch_rename::rename_apply,
            batch_rename::rename_undo,
            quick_export::quick_export_start,
            quick_export::quick_export_bird_crops,
            quick_export::quick_export_cancel,
            quick_export::list_system_fonts,
            filter_index::folder_filter_index,
            filter_index::folder_fill_focus_distances
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(move |_app, event| {
            // macOS: `open -a Birdsville DIR` or a folder dropped on the Dock icon.
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Opened { urls } = &event
                && let Some(dir) = urls.iter().find_map(launch_open::folder_from_url)
            {
                handle_open_request(_app, &launch_events, &dir);
            }
            if matches!(event, tauri::RunEvent::Exit) {
                window_state::on_exit(_app);
                thumbs_exit.flush_disk();
                sp_runner_exit.cancel_on_exit();
                sp_worker_exit.shutdown_on_exit();
                focus_exit.shutdown_on_exit();
                ae_runner_exit.cancel_on_exit();
                pano_runner_exit.cancel_on_exit();
            }
        });
}
