#[cfg(feature = "culling")]
mod aesthetics;
#[cfg(feature = "culling")]
mod animation;
#[cfg(feature = "culling")]
mod aesthetics_run;
#[cfg(feature = "culling")]
mod apple_photos;
mod batch_rename;
#[cfg(feature = "culling")]
mod birdid_media;
mod camera_device;
#[cfg(target_os = "macos")]
mod camera_mac;
#[cfg(target_os = "windows")]
mod camera_win;
mod brand;
mod capture;
mod card_erase;
#[cfg(feature = "culling")]
mod culling;
mod cull_folder;
#[cfg(feature = "culling")]
mod custom_rarity;
mod diskcache;
mod drives;
mod editors;
mod exiftool;
mod fileops;
mod filter_index;
mod focus;
mod focus_draw;
#[cfg(feature = "culling")]
mod folder_drop;
mod folders;
mod geo;
mod import_ledger;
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
#[cfg(feature = "culling")]
mod atlas;
#[cfg(feature = "culling")]
mod library;
#[cfg(feature = "culling")]
mod bird_crop;
#[cfg(feature = "culling")]
mod species_ref;
#[cfg(feature = "culling")]
mod sqlite_snapshot;
#[cfg(feature = "culling")]
mod sound;
mod staging;
#[cfg(test)]
mod testutil;
#[cfg(feature = "culling")]
mod superpicky;
#[cfg(feature = "culling")]
mod pano;
#[cfg(feature = "culling")]
mod superpicky_engine;
#[cfg(feature = "culling")]
mod run_mark;
#[cfg(feature = "culling")]
mod engine_worker;
#[cfg(feature = "culling")]
mod lightroom;
#[cfg(feature = "culling")]
mod superpicky_run;
#[cfg(feature = "culling")]
mod superpicky_writeback;
mod thumbs;
mod uncached;
mod update_check;
mod video;
mod watch;
mod review;
mod review_finish;
mod second_screen;
mod window_state;
#[cfg(target_os = "macos")]
mod video_mac;
mod video_ffmpeg;

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::sync::atomic::{AtomicBool, Ordering};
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
    /// 打开的是一批待复核的照片 / Set when this is a batch to review.
    #[serde(skip_serializing_if = "Option::is_none")]
    review: Option<ReviewView>,
    /// 打开的是一种鸟的照片 / Set when these are the photos of one species.
    #[cfg(feature = "culling")]
    #[serde(skip_serializing_if = "Option::is_none")]
    species: Option<library::commands::SpeciesView>,
}

#[derive(Serialize)]
struct ReviewView {
    id: i64,
    dirs: Vec<String>,
    /// 与 `entries` 对应 / One per entry.
    seen: Vec<bool>,
}

/// Lists a folder and returns immediately; thumbnails come later via `thumb://`.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
async fn open_folder(
    path: String,
    recursive: bool,
    show_hidden: bool,
    show_exports: bool,
    disk_cache: bool,
    app: AppHandle,
    thumbs: State<'_, Arc<Thumbs>>,
    store: State<'_, Arc<marks::Store>>,
    watch: State<'_, Arc<watch::FolderWatch>>,
    turns: State<'_, launch_open::OpenTurns>,
) -> Result<Opened, String> {
    let t = Instant::now();
    let turn = turns.start();
    let root = PathBuf::from(&path);
    let kind = folders::standard_kind(&root);
    let watched = root.clone();
    let listing = tauri::async_runtime::spawn_blocking(move || scanner::list(&root, recursive, show_hidden, show_exports))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| format!("{path}: {e}"))?;
    turns.check(turn)?;
    let stamps = listing.entries.iter().map(|e| (e.size, e.mtime)).collect();
    let generation = thumbs.set_folder(listing.paths.clone(), stamps, disk_cache);
    store.set_folder(generation, listing.paths, listing.xmp);
    let (watch, baseline) = (Arc::clone(&watch), watch::baseline(&listing.entries));
    // Not awaited: setting up must not delay the first thumbnails.
    tauri::async_runtime::spawn_blocking(move || {
        watch.start(generation, watched, recursive, show_hidden, show_exports, baseline, move |change| {
            let _ = app.emit_to("main", "folder-changed", change);
        });
    });
    Ok(Opened {
        generation,
        root: path,
        kind,
        entries: listing.entries,
        list_ms: t.elapsed().as_secs_f64() * 1000.0,
        review: None,
        #[cfg(feature = "culling")]
        species: None,
    })
}

/// 双击的照片先单独打开、立刻显示；文件夹随后由 `open_folder` 列出，监控也由它启动。
/// 错误码见 [`scanner::list_one`]。
///
/// Opens one double-clicked photo by itself so it shows at once; `open_folder` lists (and
/// starts watching) its folder afterwards. Error codes: see [`scanner::list_one`].
#[tauri::command]
async fn open_photo(
    path: String,
    disk_cache: bool,
    thumbs: State<'_, Arc<Thumbs>>,
    store: State<'_, Arc<marks::Store>>,
    watch: State<'_, Arc<watch::FolderWatch>>,
    turns: State<'_, launch_open::OpenTurns>,
) -> Result<Opened, String> {
    let t = Instant::now();
    let turn = turns.start();
    let file = PathBuf::from(path);
    let root = file.parent().unwrap_or(&file).to_path_buf();
    let listing = tauri::async_runtime::spawn_blocking(move || scanner::list_one(&file))
        .await
        .map_err(|e| e.to_string())??;
    turns.check(turn)?;
    let stamps = listing.entries.iter().map(|e| (e.size, e.mtime)).collect();
    let generation = thumbs.set_folder(listing.paths.clone(), stamps, disk_cache);
    store.set_folder(generation, listing.paths, listing.xmp);
    watch.stop(generation);
    Ok(Opened {
        generation,
        kind: folders::standard_kind(&root),
        root: root.to_string_lossy().into_owned(),
        entries: listing.entries,
        list_ms: t.elapsed().as_secs_f64() * 1000.0,
        review: None,
        #[cfg(feature = "culling")]
        species: None,
    })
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
    turns: State<'_, launch_open::OpenTurns>,
) -> Result<OpenedCollection, String> {
    let t = Instant::now();
    let turn = turns.start();
    let (listing, missing) = tauri::async_runtime::spawn_blocking(move || scanner::list_paths(&paths))
        .await
        .map_err(|e| e.to_string())?;
    turns.check(turn)?;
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
            review: None,
            #[cfg(feature = "culling")]
            species: None,
        },
        missing,
    })
}

/// 以一个列表打开一批待复核的照片，跨日期文件夹；条目的 `rel` 是完整路径，和收藏夹一样。
/// 不监控这些文件夹的变化。
///
/// Opens a batch to review as one listing across its day folders; every `rel` is a full path, as in
/// a collection. The folders are not watched for changes.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
async fn review_open(
    id: i64,
    show_hidden: bool,
    show_exports: bool,
    disk_cache: bool,
    ledger: State<'_, Arc<import_ledger::Ledger>>,
    thumbs: State<'_, Arc<Thumbs>>,
    store: State<'_, Arc<marks::Store>>,
    watch: State<'_, Arc<watch::FolderWatch>>,
    turns: State<'_, launch_open::OpenTurns>,
) -> Result<Opened, String> {
    let t = Instant::now();
    let turn = turns.start();
    let ledger = Arc::clone(&ledger);
    let (batch, dirs) = tauri::async_runtime::spawn_blocking(move || {
        let review = ledger.reviews().into_iter().find(|r| r.id == id).ok_or("reviewGone")?;
        let batch = review::list_batch(&ledger, &review.dirs, show_hidden, show_exports).map_err(|e| e.to_string())?;
        Ok::<_, String>((batch, review.dirs))
    })
    .await
    .map_err(|e| e.to_string())??;
    turns.check(turn)?;
    let listing = batch.listing;
    let stamps = listing.entries.iter().map(|e| (e.size, e.mtime)).collect();
    let generation = thumbs.set_folder(listing.paths.clone(), stamps, disk_cache);
    store.set_folder(generation, listing.paths, listing.xmp);
    watch.stop(generation);
    Ok(Opened {
        generation,
        root: format!("batch://{id}"),
        kind: None,
        entries: listing.entries,
        list_ms: t.elapsed().as_secs_f64() * 1000.0,
        review: Some(ReviewView {
            id,
            dirs: dirs.iter().map(|d| d.to_string_lossy().into_owned()).collect(),
            seen: batch.seen,
        }),
        #[cfg(feature = "culling")]
        species: None,
    })
}

/// 待复核的批次和进度 / The batches waiting for review, with their progress.
#[tauri::command]
async fn review_batches(
    show_hidden: bool,
    show_exports: bool,
    ledger: State<'_, Arc<import_ledger::Ledger>>,
) -> Result<Vec<review::BatchInfo>, String> {
    let ledger = Arc::clone(&ledger);
    tauri::async_runtime::spawn_blocking(move || {
        ledger.reviews().iter().map(|r| review::batch_info(&ledger, r, show_hidden, show_exports)).collect()
    })
    .await
    .map_err(|e| e.to_string())
}

/// 这些照片看过了 / These photos were seen.
#[tauri::command]
async fn review_seen(paths: Vec<String>, ledger: State<'_, Arc<import_ledger::Ledger>>) -> Result<(), String> {
    let ledger = Arc::clone(&ledger);
    tauri::async_runtime::spawn_blocking(move || {
        ledger.see(&paths.into_iter().map(PathBuf::from).collect::<Vec<_>>());
    })
    .await
    .map_err(|e| e.to_string())
}

/// 刚选过片的文件夹加入「待复核」；返回没加的（里面还有别的选过片的文件夹）。
/// Puts folders just culled on the review list; returns those left out, which hold other culled folders.
#[cfg(feature = "culling")]
#[tauri::command]
async fn review_add_culled(
    app: AppHandle,
    dirs: Vec<PathBuf>,
    ledger: State<'_, Arc<import_ledger::Ledger>>,
) -> Result<Vec<PathBuf>, String> {
    let ledger = Arc::clone(&ledger);
    let left_out = tauri::async_runtime::spawn_blocking(move || ledger.add_culled(&dirs)).await.map_err(|e| e.to_string())?;
    let _ = app.emit("review-changed", ());
    Ok(left_out)
}

/// 从「待复核」移除一批，照片不动 / Takes a batch off the review list; its photos stay.
#[tauri::command]
fn review_remove(id: i64, ledger: State<'_, Arc<import_ledger::Ledger>>) {
    ledger.close_review(id);
}

fn review_folders(ledger: &import_ledger::Ledger, id: i64) -> Result<Vec<PathBuf>, String> {
    Ok(ledger.reviews().into_iter().find(|r| r.id == id).ok_or("reviewGone")?.dirs)
}

/// 完成复核前：哪些照片可以清理 / Before finishing a review: which photos may be cleaned up.
#[tauri::command]
async fn review_finish_check(
    id: i64,
    show_hidden: bool,
    show_exports: bool,
    ledger: State<'_, Arc<import_ledger::Ledger>>,
) -> Result<review_finish::FinishCheck, String> {
    let ledger = Arc::clone(&ledger);
    tauri::async_runtime::spawn_blocking(move || {
        review_finish::check(&ledger, &review_folders(&ledger, id)?, show_hidden, show_exports).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 把用户同意清理的照片移入废纸篓 / Moves the photos the user agreed to into the trash.
#[tauri::command]
async fn review_finish(
    id: i64,
    show_hidden: bool,
    show_exports: bool,
    rejected: Vec<String>,
    no_bird: Vec<String>,
    ledger: State<'_, Arc<import_ledger::Ledger>>,
    app: AppHandle,
) -> Result<review_finish::FinishReport, String> {
    let ledger = Arc::clone(&ledger);
    tauri::async_runtime::spawn_blocking(move || {
        let chosen = review_finish::Chosen { rejected, no_bird };
        review_finish::finish(&ledger, &review_folders(&ledger, id)?, show_hidden, show_exports, &chosen, |bundles| {
            fileops::trash_bundles(bundles, &mut emit_file_op_progress(app))
        })
        .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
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
        assert_eq!(std::path::PathBuf::from(got), home.join("Pictures").join(super::brand::PICTURES_DIR));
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
    fn ampersands_survive_in_menu_labels() {
        assert_eq!(super::menu_text("Guide & Shortcuts"), "Guide && Shortcuts");
        assert_eq!(super::menu_text("指南"), "指南");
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

/// Folder or photos another program or the system asked to open before the front end was
/// ready; marks the front end ready, so later requests arrive as `open-folder-request` and
/// `open-files-added` events. The front end must listen to both before calling this.
#[tauri::command]
fn launch_request(state: tauri::State<'_, Arc<launch_open::LaunchState>>) -> Option<launch_open::OpenRequest> {
    let req = state.take_for_startup();
    log_open("start-up", &req);
    req
}

/// `BV_BENCH=1` 时把收到的打开请求写到终端 / With `BV_BENCH=1`, prints open requests to the terminal.
fn log_open(when: &str, request: &impl std::fmt::Debug) {
    if bench_mode() {
        eprintln!("[bv] open request ({when}): {request:?}");
    }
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

/// Records a request: sent to the front end now if it is ready (and the window brought
/// forward), otherwise kept until the front end asks at start-up.
fn handle_open_request(app: &tauri::AppHandle, launch: &launch_open::LaunchState, req: launch_open::OpenRequest) {
    use launch_open::{EVENT, FILES_ADDED_EVENT, Outgoing};
    use tauri::Emitter;
    let Some(out) = launch.offer(req, Instant::now()) else { return };
    log_open("running", &out);
    focus_main_window(app);
    let (event, sent) = match out {
        Outgoing::Open(req) => (EVENT, app.emit(EVENT, req)),
        Outgoing::Added(added) => (FILES_ADDED_EVENT, app.emit(FILES_ADDED_EVENT, added)),
    };
    if let Err(e) = sent {
        eprintln!("{event}: {e}");
    }
}

/// With `BV_BENCH=1`, prints a benchmark line from the front end to the terminal, with the
/// time since the program started.
#[tauri::command]
fn report(line: String) {
    if bench_mode() {
        eprintln!("[bv] {line} [{} ms since start]", STARTED.elapsed().as_millis());
    }
}

/// When the program started (set first thing in [`run`]).
static STARTED: std::sync::LazyLock<Instant> = std::sync::LazyLock::new(Instant::now);

fn bench_mode() -> bool {
    std::env::var_os("BV_BENCH").is_some_and(|v| v == "1")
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

/// `<home>/Pictures/<brand::PICTURES_DIR>`. Windows has no `HOME`: reading only that made the staging
/// folder relative to wherever the app was started.
fn default_staging_in(home: Option<std::ffi::OsString>) -> String {
    let home = home.map(PathBuf::from).unwrap_or_else(|| PathBuf::from("."));
    home.join("Pictures").join(brand::PICTURES_DIR).to_string_lossy().into_owned()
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
async fn check_for_updates(with_package: bool, app: AppHandle) -> update_check::UpdateCheckResult {
    let version = app.package_info().version.to_string();
    let current_version = version.clone();
    tauri::async_runtime::spawn_blocking(move || update_check::check_site_version(&version, with_package))
    .await
    .unwrap_or_else(|e| update_check::UpdateCheckResult {
        current_version,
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
        let version = app.package_info().version.to_string();
        let out = update_check::download_package(&pkg, &version, &state_clone.cancel, |prog| {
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

struct MenuState {
    file_submenu: Submenu<Wry>,
    open_item: MenuItem<Wry>,
    ingest_item: MenuItem<Wry>,
    quick_export_item: MenuItem<Wry>,
    #[cfg(feature = "culling")]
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
    burst_stack_item: MenuItem<Wry>,
    #[cfg(feature = "culling")]
    culling: culling::CullingMenu,
    window_submenu: Submenu<Wry>,
    minimize_item: PredefinedMenuItem<Wry>,
    maximize_item: PredefinedMenuItem<Wry>,
    close_window_item: PredefinedMenuItem<Wry>,
    help_submenu: Submenu<Wry>,
    help_guide_item: MenuItem<Wry>,
    #[cfg(feature = "culling")]
    help_onboarding_item: MenuItem<Wry>,
    #[cfg(feature = "culling")]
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
    #[cfg(feature = "culling")]
    apple_photos: Option<String>,
    batch_rename: String,
    edit_metadata: String,
    metadata_filter: String,
    #[cfg(feature = "culling")]
    #[serde(default)]
    birdid: Option<String>,
    #[cfg(feature = "culling")]
    #[serde(default)]
    species_lookup: Option<String>,
    #[cfg(feature = "culling")]
    #[serde(default)]
    animation: Option<String>,
    #[cfg(feature = "culling")]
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
    #[cfg(feature = "culling")]
    #[serde(default)]
    bird_crop: Option<String>,
    #[serde(default)]
    burst_stack: Option<String>,
    #[cfg(feature = "culling")]
    #[serde(default)]
    tools: Option<String>,
    #[cfg(feature = "culling")]
    #[serde(default)]
    open_workbench: Option<String>,
    #[cfg(feature = "culling")]
    #[serde(default)]
    open_stats: Option<String>,
    #[cfg(feature = "culling")]
    #[serde(default)]
    open_best: Option<String>,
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
    #[cfg(feature = "culling")]
    help_onboarding: Option<String>,
    #[serde(default)]
    #[cfg(feature = "culling")]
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
    /// Cards read by the last finished import: the only ones that may be emptied.
    imported: Mutex<HashMap<String, ImportedCard>>,
}

#[derive(Clone)]
struct ImportedCard {
    snapshot: card_erase::Snapshot,
    /// Where the photos went.
    dests: Vec<PathBuf>,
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

/// View items that need photos on screen; `bird_crop` also needs a culled folder.
#[tauri::command]
fn set_view_menu_enabled(photos: bool, bird_crop: bool, menu: State<'_, MenuState>) {
    let _ = menu.slideshow_item.set_enabled(photos);
    let _ = menu.second_screen_item.set_enabled(photos);
    let _ = menu.burst_stack_item.set_enabled(photos);
    #[cfg(feature = "culling")]
    let _ = menu.culling.bird_crop_item.set_enabled(bird_crop);
    #[cfg(not(feature = "culling"))]
    let _ = bird_crop;
}

/// 选鸟部分自己的菜单项 / Menu entries that belong to the culling part.
fn is_culling_action(id: &str) -> bool {
    #[cfg(feature = "culling")]
    return culling::MENU_ACTIONS.contains(&id);
    #[cfg(not(feature = "culling"))]
    {
        let _ = id;
        false
    }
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

/// 菜单把单个 `&` 当成快捷字母的标记而不显示，要写成两个。
/// Menus take a single `&` as a mnemonic mark and drop it, so it is doubled.
fn menu_text(label: &str) -> String {
    label.replace('&', "&&")
}

#[tauri::command]
fn set_menu_labels(labels: MenuLabels, menu: State<'_, MenuState>) {
    let _ = menu.file_submenu.set_text(&labels.file);
    let _ = menu.open_item.set_text(&labels.open_folder);
    let _ = menu.ingest_item.set_text(&labels.ingest);
    let _ = menu.quick_export_item.set_text(&labels.quick_export);
    #[cfg(feature = "culling")]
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
    if let Some(label) = &labels.burst_stack {
        let _ = menu.burst_stack_item.set_text(label);
    }


    #[cfg(feature = "culling")]
    menu.culling.set_labels(&labels);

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
        let _ = menu.help_guide_item.set_text(menu_text(label));
    }
    #[cfg(feature = "culling")]
    if let Some(label) = &labels.help_onboarding {
        let _ = menu.help_onboarding_item.set_text(label);
    }
    #[cfg(feature = "culling")]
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
async fn folder_trash(path: String, ledger: State<'_, Arc<import_ledger::Ledger>>) -> Result<(), String> {
    let ledger = Arc::clone(&ledger);
    tauri::async_runtime::spawn_blocking(move || {
        let folder = std::path::Path::new(&path);
        let files = fileops::files_below(folder);
        fileops::trash_folder(folder)?;
        ledger.discard(&files);
        Ok(())
    })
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
async fn folder_delete_permanently(path: String, ledger: State<'_, Arc<import_ledger::Ledger>>) -> Result<(), String> {
    let ledger = Arc::clone(&ledger);
    tauri::async_runtime::spawn_blocking(move || {
        let folder = std::path::Path::new(&path);
        let files = fileops::files_below(folder);
        fileops::delete_folder_permanently(folder).map_err(|e| e.to_string())?;
        ledger.discard(&files);
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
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
    ledger: State<'_, Arc<import_ledger::Ledger>>,
) -> Result<fileops::RemoveVerifiedResult, String> {
    let ledger = Arc::clone(&ledger);
    tauri::async_runtime::spawn_blocking(move || {
        let folder = std::path::Path::new(&src);
        let files = fileops::files_below(folder);
        let res = fileops::remove_verified_sources(folder, &verified, permanent).map_err(|e| e.to_string())?;
        // 与 `folder_trash` 一致：移走的原件记入导入台账 / Like `folder_trash`, tell the import ledger.
        let gone: Vec<_> = files.into_iter().filter(|p| !p.exists()).collect();
        ledger.discard(&gone);
        Ok(res)
    })
    .await
    .map_err(|e| e.to_string())?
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
    app: AppHandle,
) -> Result<fileops::OpReport, String> {
    let thumbs = Arc::clone(&thumbs);
    tauri::async_runtime::spawn_blocking(move || {
        let bundles = resolve_bundles(&thumbs, generation, &items)?;
        Ok(fileops::move_bundles(&bundles, std::path::Path::new(&dest), policy, &mut emit_file_op_progress(app)))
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
    app: AppHandle,
) -> Result<fileops::OpReport, String> {
    let thumbs = Arc::clone(&thumbs);
    tauri::async_runtime::spawn_blocking(move || {
        let bundles = resolve_bundles(&thumbs, generation, &items)?;
        Ok(fileops::copy_bundles(&bundles, std::path::Path::new(&dest), policy, &mut emit_file_op_progress(app)))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(serde::Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct FileOpProgress {
    done: usize,
    total: usize,
    current_file: String,
}

/// Tells the front end which photo is being deleted, moved or copied, at most ten times a second.
fn emit_file_op_progress(app: AppHandle) -> impl FnMut(usize, usize, &str) {
    let mut last: Option<Instant> = None;
    move |done, total, name| {
        if last.is_some_and(|t| t.elapsed() < Duration::from_millis(100)) {
            return;
        }
        last = Some(Instant::now());
        let _ = app.emit("file-op-progress", FileOpProgress { done, total, current_file: name.to_string() });
    }
}

#[tauri::command]
async fn photos_trash(
    generation: u64,
    items: Vec<(u32, Vec<String>)>,
    thumbs: State<'_, Arc<Thumbs>>,
    ledger: State<'_, Arc<import_ledger::Ledger>>,
    app: AppHandle,
) -> Result<fileops::TrashReport, String> {
    let thumbs = Arc::clone(&thumbs);
    let ledger = Arc::clone(&ledger);
    tauri::async_runtime::spawn_blocking(move || {
        let bundles = resolve_bundles(&thumbs, generation, &items)?;
        let report = fileops::trash_bundles(&bundles, &mut emit_file_op_progress(app));
        let files: Vec<PathBuf> = bundles.iter().flat_map(fileops::Bundle::all_paths).collect();
        ledger.discard_gone(&files);
        Ok(report)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn paths_delete_permanently(
    paths: Vec<String>,
    ledger: State<'_, Arc<import_ledger::Ledger>>,
    app: AppHandle,
) -> Result<fileops::OpReport, String> {
    let ledger = Arc::clone(&ledger);
    tauri::async_runtime::spawn_blocking(move || {
        let ps: Vec<PathBuf> = paths.into_iter().map(PathBuf::from).collect();
        let report = fileops::delete_paths_permanently(&ps, &mut emit_file_op_progress(app));
        ledger.discard_gone(&ps);
        report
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
    // 用户打开了「待复核」/ The user turned the review list on.
    list_for_review: bool,
    state: State<'_, Arc<IngestState>>,
    ledger: State<'_, Arc<import_ledger::Ledger>>,
    app: AppHandle,
) -> Result<ingest::IngestReport, String> {
    let ledger = Arc::clone(&ledger);
    if state.busy.swap(true, Ordering::AcqRel) {
        return Err("busy".to_string());
    }
    state.cancel.store(false, Ordering::Relaxed);
    let state = Arc::clone(&state);

    tauri::async_runtime::spawn_blocking(move || {
        let _guard = IngestGuard(Arc::clone(&state));
        state.imported.lock().unwrap().clear();
        let dests: Vec<PathBuf> = std::iter::once(&options.dest_root).chain(&options.backup_root).cloned().collect();
        // Before the scan, so that a photo added meanwhile counts as a change. The layout comes
        // first: a hard drive is not worth walking.
        let imported: HashMap<String, ImportedCard> = sources
            .iter()
            .filter(|s| !camera_device::is_device_source(s))
            .filter_map(|s| {
                let root = std::path::Path::new(s);
                card_erase::check_layout(root).ok()?;
                let snapshot = card_erase::snapshot(root).ok()?;
                Some((s.clone(), ImportedCard { snapshot, dests: dests.clone() }))
            })
            .collect();
        let srcs: Vec<PathBuf> = sources.into_iter().map(PathBuf::from).collect();
        let scan = ingest::scan_sources_result(&srcs, Some(&options.dest_root), options.date_layout, false)?;
        let plan = ingest::plan_ingest(&scan, &options, Some(&ledger));
        if !options.check_only {
            ingest::check_space(&plan, &options)?;
        }

        let mut last_emit = Instant::now() - Duration::from_secs(1);
        let mut last_phase = String::new();
        let report = ingest::run_ingest(&plan, &options, Some(&ledger), &state.cancel, &mut |prog| {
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
        // 「不建子目录」时目标就是整个图库，不能都算待复核。
        // Without day folders the destination may be the whole library: not something to review.
        let days: Vec<PathBuf> =
            report.photo_dirs.iter().map(PathBuf::from).filter(|d| *d != options.dest_root).collect();
        if list_for_review && !days.is_empty() {
            ledger.add_to_review(&days);
            let _ = app.emit("review-changed", ());
        }
        if !report.cancelled {
            *state.imported.lock().unwrap() = imported;
        }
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

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct EraseCard {
    path: String,
    name: String,
    total_bytes: u64,
    files: usize,
    bytes: u64,
}

/// The cards behind `paths`, each checked: one of the mounted `cards`, read by the last import and
/// unchanged since. One refusal refuses them all.
fn erasable_cards(
    cards: &[ingest::CardInfo],
    state: &IngestState,
    paths: &[String],
) -> Result<Vec<(EraseCard, ImportedCard)>, String> {
    paths
        .iter()
        .map(|p| {
            let card = cards.iter().find(|c| c.path == *p).ok_or("notCard")?;
            let imported = state.imported.lock().unwrap().get(p).cloned();
            let Some(imported) = imported else {
                // Says which other folders are on it, if that is why it was not recorded.
                card_erase::check_layout(std::path::Path::new(p))?;
                return Err("changed".to_string());
            };
            card_erase::check(std::path::Path::new(p), &imported.snapshot, &imported.dests)?;
            let info = EraseCard {
                path: p.clone(),
                name: card.name.clone(),
                total_bytes: card.total_bytes,
                files: imported.snapshot.files,
                bytes: imported.snapshot.bytes,
            };
            Ok((info, imported))
        })
        .collect()
}

/// 清空前的检查：返回每张卡的名称、容量和文件数，给确认框显示。
/// Checks before emptying; the names and numbers go into the confirmation.
#[tauri::command]
async fn ingest_erase_check(paths: Vec<String>, state: State<'_, Arc<IngestState>>) -> Result<Vec<EraseCard>, String> {
    let state = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || {
        Ok(erasable_cards(&ingest::detect_cards(), &state, &paths)?.into_iter().map(|(c, _)| c).collect())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 清空存储卡，不可恢复；界面必须先让用户确认。
/// Empties the cards for good. The UI must have asked the user first.
#[tauri::command]
async fn ingest_erase(
    paths: Vec<String>,
    state: State<'_, Arc<IngestState>>,
    ingest_thumbs: State<'_, Arc<ingest_thumbs::IngestThumbs>>,
) -> Result<card_erase::EraseReport, String> {
    if state.busy.swap(true, Ordering::AcqRel) {
        return Err("busy".to_string());
    }
    let state = Arc::clone(&state);
    ingest_thumbs.clear();
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = IngestGuard(Arc::clone(&state));
        let cards = erasable_cards(&ingest::detect_cards(), &state, &paths)?;
        let mut total = card_erase::EraseReport::default();
        for (card, imported) in cards {
            state.imported.lock().unwrap().remove(&card.path);
            match card_erase::erase(std::path::Path::new(&card.path), &imported.snapshot, &imported.dests) {
                Ok(r) => {
                    total.deleted += r.deleted;
                    total.failed.extend(r.failed);
                }
                // An earlier card is already empty: report this one instead of losing that.
                Err(e) => total.failed.push((card.name, e)),
            }
        }
        Ok(total)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn ingest_close_sessions(ingest_thumbs: State<'_, Arc<ingest_thumbs::IngestThumbs>>) {
    camera_device::close_all_sessions();
    ingest_thumbs.clear();
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    std::sync::LazyLock::force(&STARTED);
    let marks_store = Arc::new(marks::Store::default());
    let thumbs = Thumbs::new(Arc::clone(&marks_store));
    thumbs.start_workers();
    let for_protocol = Arc::clone(&thumbs);
    let previews = Previews::new(Arc::clone(&thumbs));
    let previews_protocol = Arc::clone(&previews);
    let thumbs_for_drives = Arc::clone(&thumbs);
    let thumbs_exit = Arc::clone(&thumbs);
    let focus_store = Arc::new(focus::FocusStore::new());
    let focus_exit = Arc::clone(&focus_store);
    let ingest_thumbs = ingest_thumbs::IngestThumbs::new();
    let ingest_thumbs_protocol = Arc::clone(&ingest_thumbs);
    let cwd = std::env::current_dir().unwrap_or_else(|_| std::path::PathBuf::from("/"));
    let launch = Arc::new(launch_open::LaunchState::from_args(std::env::args_os(), &cwd));
    let launch_instance = Arc::clone(&launch);
    #[cfg(target_os = "macos")]
    let launch_events = Arc::clone(&launch);

    let builder = tauri::Builder::default()
        // Must be the first plugin: a second launch (e.g. SuperPicky opening a folder while
        // Birdsville is running) hands its arguments to this instance and exits.
        .plugin(tauri_plugin_single_instance::init(move |app, args, cwd| {
            let paths = launch_open::paths_from_args(args.into_iter().map(std::ffi::OsString::from));
            match launch_open::requests_from_paths(&paths, std::path::Path::new(&cwd)) {
                Some(req) => handle_open_request(app, &launch_instance, req),
                None => focus_main_window(app),
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .manage(thumbs)
        .manage(ingest_thumbs)
        .manage(previews)
        .manage(marks_store)
        .manage(launch_open::OpenTurns::default())
        .manage(Arc::new(SendState::default()))
        .manage(Arc::new(IngestState::default()))
        .manage(Arc::new(FolderMoveState::default()))
        .manage(Arc::new(update_check::UpdateDownloadState::default()))
        .manage(focus_store)
        .manage(Arc::new(watch::FolderWatch::default()))
        .manage(launch);
    #[cfg(feature = "culling")]
    let (builder, culling_exit) = culling::install(builder);

    builder
        .setup(move |app| {
            use tauri::Manager;
            let cache_root = app.path().app_cache_dir().unwrap_or_else(|_| std::env::temp_dir().join(brand::TEMP_PREFIX));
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
            let data_dir = app.path().app_data_dir().unwrap_or_else(|_| std::env::temp_dir().join(brand::TEMP_PREFIX));
            let ledger = import_ledger::Ledger::open(&data_dir.join("workflow.sqlite"))
                .or_else(|e| {
                    eprintln!("import ledger not kept: {e}");
                    import_ledger::Ledger::open(std::path::Path::new(":memory:"))
                })
                .expect("in-memory import ledger");
            app.manage(Arc::new(ledger));
            app.manage(drives::Drives::new(app.handle().clone(), thumbs_for_drives));
            camera_device::init();
            #[cfg(all(target_os = "windows", feature = "culling"))]
            if let Some(win) = app.get_webview_window("main") {
                folder_drop::attach(&win);
            }
            let ref_path = app
                .path()
                .resolve(brand::GEO_DATA, tauri::path::BaseDirectory::Resource)
                .unwrap_or_default();
            let geo = Arc::new(geo::GeoState::open(&ref_path));
            #[cfg(feature = "culling")]
            culling::setup(app, &cache_root, &ref_path, &geo);
            app.manage(geo);

            let open_item = MenuItemBuilder::with_id("open-folder", "Open Folder…")
                .accelerator("CmdOrCtrl+O")
                .build(app)?;
            let ingest_item = MenuItemBuilder::with_id("ingest", "Import from Card…")
                .build(app)?;
            let quick_export_item = MenuItemBuilder::with_id("quick-export", "Quick Export…")
                .accelerator("CmdOrCtrl+Shift+E")
                .build(app)?;
            #[cfg(all(feature = "culling", target_os = "macos"))]
            let apple_photos_item = Some(
                MenuItemBuilder::with_id("apple-photos", "Import to Apple Photos…")
                    .build(app)?,
            );
            #[cfg(all(feature = "culling", not(target_os = "macos")))]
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
            #[cfg(feature = "culling")]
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
            let slideshow_item = MenuItemBuilder::with_id("slideshow", "Slideshow").enabled(false).build(app)?;
            let second_screen_item = MenuItemBuilder::with_id("second-screen", "Show on Other Display (D)").enabled(false).build(app)?;
            let burst_stack_item = MenuItemBuilder::with_id("burst-stack", "Burst Stacking").enabled(false).build(app)?;
            #[cfg(feature = "culling")]
            let culling_menu = culling::CullingMenu::build(app, &check_updates_item)?;

            let view_builder = SubmenuBuilder::new(app, "View")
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
                .separator();
            #[cfg(feature = "culling")]
            let view_builder = view_builder.item(&culling_menu.bird_crop_item);
            let view_menu = view_builder.item(&burst_stack_item).build()?;

            let minimize_item = PredefinedMenuItem::minimize(app, None)?;
            let maximize_item = PredefinedMenuItem::maximize(app, None)?;
            let close_window_item = PredefinedMenuItem::close_window(app, None)?;
            let window_menu = SubmenuBuilder::new(app, "Window")
                .item(&minimize_item)
                .item(&maximize_item)
                .separator()
                .item(&close_window_item)
                .build()?;

            let about_item = MenuItemBuilder::with_id("about-app", format!("About {}", brand::NAME)).build(app)?;

            let help_guide_item = MenuItemBuilder::with_id("help-guide", menu_text("Guide & Shortcuts"))
                .accelerator("CmdOrCtrl+/")
                .build(app)?;
            #[cfg(feature = "culling")]
            let help_onboarding_item =
                MenuItemBuilder::with_id("help-onboarding", "Welcome Guide…").build(app)?;
            #[cfg(feature = "culling")]
            let help_website_item =
                MenuItemBuilder::with_id("help-website", "Visit Website…").build(app)?;
            #[allow(unused_mut)]
            let mut help_builder = SubmenuBuilder::new(app, "Help").item(&help_guide_item);
            // 看图版没有新手引导和官网 / The viewer has no welcome guide and no website.
            #[cfg(feature = "culling")]
            {
                help_builder = help_builder
                    .item(&help_onboarding_item)
                    .separator()
                    .item(&help_website_item);
            }
            #[cfg(not(target_os = "macos"))]
            {
                // 选鸟版的「检查更新」在「工具」菜单里 / SuperPicky has this entry in its Tools menu.
                #[cfg(not(feature = "culling"))]
                {
                    help_builder = help_builder.separator().item(&check_updates_item);
                }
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
                let app_menu = SubmenuBuilder::new(app, brand::NAME)
                    .item(&about_item);
                let app_menu = app_menu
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

            let menu_builder = menu_builder.item(&file_menu).item(&edit_menu).item(&photo_menu).item(&view_menu);
            #[cfg(feature = "culling")]
            let menu_builder = menu_builder.item(&culling_menu.tools_submenu);
            let menu = menu_builder
                .item(&window_menu)
                .item(&help_menu)
                .build()?;
            app.set_menu(menu)?;
            app.manage(MenuState {
                file_submenu: file_menu,
                open_item,
                ingest_item,
                quick_export_item,
                #[cfg(feature = "culling")]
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
                burst_stack_item,
                #[cfg(feature = "culling")]
                culling: culling_menu,
                window_submenu: window_menu,
                minimize_item,
                maximize_item,
                close_window_item,
                help_submenu: help_menu,
                help_guide_item,
                #[cfg(feature = "culling")]
                help_onboarding_item,
                #[cfg(feature = "culling")]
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
                        | "burst-stack"
                        | "move-photos"
                        | "copy-photos"
                        | "trash-photos"
                        | "help-guide"
                        | "help-onboarding"
                        | "help-website"
                        | "about-app"
                ) || is_culling_action(id)
                {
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
        .register_asynchronous_uri_scheme_protocol("ingestthumb", move |_ctx, request, responder| {
            ingest_thumbs_protocol.handle(request, responder);
        })
        .invoke_handler(tauri::generate_handler![
            open_photo,
            open_folder,
            second_screen::set_second_screen,
            open_collection,
            review_open,
            review_batches,
            review_seen,
            review_remove,
            #[cfg(feature = "culling")]
            review_add_culled,
            review_finish_check,
            review_finish,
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
            marks::set_label_language,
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
            #[cfg(feature = "culling")]
            culling::load_superpicky,
            #[cfg(feature = "culling")]
            library::commands::bird_library_folders,
            #[cfg(feature = "culling")]
            library::commands::bird_library_species,
            #[cfg(feature = "culling")]
            library::commands::bird_library_best,
            #[cfg(feature = "culling")]
            library::commands::species_open,
            #[cfg(feature = "culling")]
            library::commands::bird_library_choose,
            #[cfg(feature = "culling")]
            library::commands::bird_library_scan,
            #[cfg(feature = "culling")]
            library::commands::bird_library_scan_cancel,
            #[cfg(feature = "culling")]
            culling::relocate_moved,
            #[cfg(feature = "culling")]
            culling::bird_box,
            #[cfg(feature = "culling")]
            custom_rarity::custom_rarity_lookup,
            #[cfg(feature = "culling")]
            custom_rarity::custom_rarity_count,
            #[cfg(feature = "culling")]
            custom_rarity::custom_rarity_import,
            #[cfg(feature = "culling")]
            culling::load_aesthetics,
            #[cfg(feature = "culling")]
            culling::aesthetics_folder_status,
            set_file_menu_enabled,
            #[cfg(feature = "culling")]
            culling::set_birdid_menu_enabled,
            #[cfg(feature = "culling")]
            culling::set_species_lookup_menu_enabled,
            #[cfg(feature = "culling")]
            culling::set_animation_menu_enabled,
            #[cfg(feature = "culling")]
            culling::set_stats_menu_enabled,
            set_menu_labels,
            #[cfg(feature = "culling")]
            culling::set_pano_menu_visible,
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
            ingest_erase_check,
            ingest_erase,
            ingest_close_sessions,
            #[cfg(feature = "culling")]
            culling::superpicky_probe,
            #[cfg(feature = "culling")]
            culling::superpicky_has_checkpoint,
            #[cfg(feature = "culling")]
            culling::superpicky_folder_status,
            #[cfg(feature = "culling")]
            culling::superpicky_reset,
            #[cfg(feature = "culling")]
            culling::superpicky_analyze_video,
            #[cfg(feature = "culling")]
            culling::superpicky_export,
            #[cfg(feature = "culling")]
            culling::superpicky_warmup,
            #[cfg(feature = "culling")]
            lightroom::lightroom_set_language,
            #[cfg(feature = "culling")]
            lightroom::lightroom_plugin_status,
            #[cfg(feature = "culling")]
            lightroom::lightroom_install_plugin,
            #[cfg(feature = "culling")]
            culling::superpicky_worker_status,
            #[cfg(feature = "culling")]
            culling::superpicky_start,
            #[cfg(feature = "culling")]
            culling::superpicky_cancel,
            #[cfg(feature = "culling")]
            culling::superpicky_plan,
            #[cfg(feature = "culling")]
            culling::superpicky_identify,
            #[cfg(feature = "culling")]
            animation::animation_analyze,
            #[cfg(feature = "culling")]
            animation::animation_render,
            #[cfg(feature = "culling")]
            animation::animation_cancel,
            #[cfg(feature = "culling")]
            culling::birdid_paste_image,
            #[cfg(feature = "culling")]
            culling::birdid_screenshot,
            #[cfg(feature = "culling")]
            culling::birdid_cleanup_paste,
            #[cfg(feature = "culling")]
            culling::birdid_save_dropped_file,
            #[cfg(feature = "culling")]
            culling::dropped_folders,
            #[cfg(feature = "culling")]
            culling::birdid_preview_token,
            #[cfg(feature = "culling")]
            culling::superpicky_species_search,
            #[cfg(feature = "culling")]
            culling::superpicky_species_info,
            #[cfg(feature = "culling")]
            culling::apple_photos_import,
            #[cfg(feature = "culling")]
            culling::apple_photos_retry_metadata,
            #[cfg(feature = "culling")]
            culling::apple_photos_cancel,
            #[cfg(feature = "culling")]
            culling::apple_photos_open_automation_settings,
            #[cfg(feature = "culling")]
            culling::superpicky_config_get,
            #[cfg(feature = "culling")]
            culling::superpicky_config_set,
            #[cfg(feature = "culling")]
            culling::superpicky_config_restore,
            #[cfg(feature = "culling")]
            culling::superpicky_regions,
            #[cfg(feature = "culling")]
            culling::superpicky_doctor,
            #[cfg(feature = "culling")]
            culling::superpicky_previous_log,
            #[cfg(feature = "culling")]
            culling::superpicky_telemetry,
            #[cfg(feature = "culling")]
            culling::play_completion_sound,
            #[cfg(feature = "culling")]
            culling::completion_sound_stop,
            #[cfg(feature = "culling")]
            culling::completion_sound_info,
            #[cfg(feature = "culling")]
            culling::completion_sound_choose,
            #[cfg(feature = "culling")]
            culling::completion_sound_reset,
            #[cfg(feature = "culling")]
            culling::superpicky_set_rating,
            #[cfg(feature = "culling")]
            culling::superpicky_set_species,
            #[cfg(feature = "culling")]
            culling::superpicky_mark_no_bird,
            #[cfg(feature = "culling")]
            culling::superpicky_merge_species,
            #[cfg(feature = "culling")]
            culling::superpicky_merge_species_plan,
            #[cfg(feature = "culling")]
            culling::superpicky_reidentify,
            #[cfg(feature = "culling")]
            culling::superpicky_forget_missing,
            #[cfg(feature = "culling")]
            culling::superpicky_writeback_forget,
            #[cfg(feature = "culling")]
            culling::aesthetics_probe,
            #[cfg(feature = "culling")]
            culling::pano_probe,
            #[cfg(feature = "culling")]
            culling::pano_default_options,
            #[cfg(feature = "culling")]
            culling::pano_run,
            #[cfg(feature = "culling")]
            culling::pano_cancel,
            #[cfg(feature = "culling")]
            culling::aesthetics_start,
            #[cfg(feature = "culling")]
            culling::aesthetics_cancel,
            #[cfg(feature = "culling")]
            culling::aesthetics_unload_model,
            geo::locate_point,
            #[cfg(feature = "culling")]
            atlas::commands::atlas_get_config,
            #[cfg(feature = "culling")]
            atlas::commands::atlas_set_config,
            #[cfg(feature = "culling")]
            atlas::commands::atlas_scan_inbox,
            #[cfg(feature = "culling")]
            atlas::commands::atlas_prepare_files,
            #[cfg(feature = "culling")]
            atlas::commands::atlas_cancel_prepare,
            #[cfg(feature = "culling")]
            atlas::commands::atlas_ignore_inbox_file,
            #[cfg(feature = "culling")]
            atlas::commands::atlas_commit_ingest,
            #[cfg(feature = "culling")]
            atlas::commands::atlas_list_artworks,
            #[cfg(feature = "culling")]
            atlas::commands::atlas_portfolio_facets,
            #[cfg(feature = "culling")]
            atlas::commands::atlas_update_artwork,
            #[cfg(feature = "culling")]
            atlas::commands::atlas_reassign_species,
            #[cfg(feature = "culling")]
            atlas::commands::atlas_set_species_cover,
            #[cfg(feature = "culling")]
            atlas::commands::atlas_delete_artwork,
            #[cfg(feature = "culling")]
            atlas::commands::atlas_add_field_record,
            #[cfg(feature = "culling")]
            atlas::commands::atlas_plan_records,
            #[cfg(feature = "culling")]
            atlas::commands::atlas_commit_records,
            #[cfg(feature = "culling")]
            atlas::commands::atlas_cancel_records,
            #[cfg(feature = "culling")]
            atlas::commands::atlas_opening,
            #[cfg(feature = "culling")]
            atlas::commands::atlas_demo_species,
            #[cfg(feature = "culling")]
            atlas::commands::atlas_save_video,
            #[cfg(feature = "culling")]
            atlas::commands::atlas_save_image,
            #[cfg(feature = "culling")]
            atlas::commands::atlas_copy_image,
            #[cfg(feature = "culling")]
            atlas::commands::atlas_share_author,
            #[cfg(feature = "culling")]
            atlas::commands::atlas_card_fonts,
            #[cfg(feature = "culling")]
            atlas::commands::atlas_card_font,
            #[cfg(feature = "culling")]
            atlas::commands::atlas_set_share_author,
            #[cfg(feature = "culling")]
            atlas::commands::atlas_opening_photo,
            #[cfg(feature = "culling")]
            atlas::commands::atlas_set_opening_photo,
            #[cfg(feature = "culling")]
            atlas::commands::atlas_record_batches,
            #[cfg(feature = "culling")]
            atlas::commands::atlas_undo_record_batch,
            #[cfg(feature = "culling")]
            atlas::commands::atlas_delete_field_record,
            #[cfg(feature = "culling")]
            atlas::commands::atlas_species_detail,
            #[cfg(feature = "culling")]
            atlas::commands::atlas_tree_overview,
            #[cfg(feature = "culling")]
            atlas::commands::atlas_tree_families,
            #[cfg(feature = "culling")]
            atlas::commands::atlas_tree_family_species,
            #[cfg(feature = "culling")]
            atlas::commands::atlas_region_list,
            #[cfg(feature = "culling")]
            atlas::commands::atlas_region_map_geometry,
            #[cfg(feature = "culling")]
            atlas::commands::atlas_region_map_stats,
            #[cfg(feature = "culling")]
            atlas::commands::atlas_recap,
            #[cfg(feature = "culling")]
            atlas::commands::atlas_region_needs,
            #[cfg(feature = "culling")]
            atlas::commands::atlas_search_species,
            #[cfg(feature = "culling")]
            atlas::commands::superpicky_session_species,
            #[cfg(feature = "culling")]
            atlas::commands::atlas_match_species_name,
            #[cfg(feature = "culling")]
            atlas::commands::atlas_ref_meta,
            #[cfg(feature = "culling")]
            atlas::commands::atlas_clear_thumb_cache,
            meta_editor::meta_read_batch,
            meta_editor::meta_apply_xmp,
            exiftool::exiftool_probe,
            exiftool::exiftool_inspect,
            batch_rename::rename_read_tokens,
            batch_rename::rename_apply,
            batch_rename::rename_undo,
            quick_export::quick_export_start,
            #[cfg(feature = "culling")]
            quick_export::quick_export_bird_crops,
            quick_export::quick_export_cancel,
            quick_export::list_system_fonts,
            filter_index::folder_filter_index,
            filter_index::folder_fill_focus_distances
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(move |_app, event| {
            // macOS: a double-clicked photo, `open -a`, or a drop on the Dock icon.
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Opened { urls } = &event
                && let Some(req) =
                    launch_open::requests_from_paths(&launch_open::paths_from_urls(urls), std::path::Path::new("/"))
            {
                handle_open_request(_app, &launch_events, req);
            }
            if matches!(event, tauri::RunEvent::Exit) {
                window_state::on_exit(_app);
                thumbs_exit.flush_disk();
                #[cfg(feature = "culling")]
                culling_exit.stop_all();
                // afplay is a process of its own and would play on. / afplay 是独立进程，不停会继续播。
                #[cfg(feature = "culling")]
                sound::stop();
                focus_exit.shutdown_on_exit();
            }
        });
}

#[cfg(test)]
mod erase_tests {
    use super::*;

    /// 默认用临时文件夹；`BV_TEST_CARD=/Volumes/X` 时改用那个卷，并把它清空（只用磁盘映像）。
    /// A temp folder, or with `BV_TEST_CARD` that volume, which is EMPTIED: use a disk image.
    #[test]
    fn only_a_mounted_card_that_was_imported_can_be_emptied() {
        let volume = std::env::var("BV_TEST_CARD").ok();
        let root = volume.as_ref().map_or_else(
            || std::env::temp_dir().join(format!("bv-erase-cmd-{}", std::process::id())),
            PathBuf::from,
        );
        std::fs::create_dir_all(root.join("DCIM/100TEST")).unwrap();
        std::fs::write(root.join("DCIM/100TEST/A.NEF"), b"raw").unwrap();
        let path = root.to_string_lossy().into_owned();
        let mounted = [ingest::CardInfo {
            name: "CARD".into(),
            path: path.clone(),
            total_bytes: 1,
            free_bytes: 0,
            markers: vec!["DCIM".into()],
        }];
        let state = IngestState::default();
        let paths = [path.clone()];
        let refused = |cards: &[ingest::CardInfo]| erasable_cards(cards, &state, &paths).err();

        assert_eq!(refused(&[]).as_deref(), Some("notCard"), "not mounted");
        assert_eq!(refused(&mounted).as_deref(), Some("changed"), "never imported");
        let card = ImportedCard {
            snapshot: card_erase::snapshot(&root).unwrap(),
            dests: vec![PathBuf::from(env!("CARGO_MANIFEST_DIR"))],
        };
        state.imported.lock().unwrap().insert(path, card);
        std::fs::write(root.join("DCIM/NEW.NEF"), b"new").unwrap();
        assert_eq!(refused(&mounted).as_deref(), Some("changed"), "a photo was added");
        std::fs::remove_file(root.join("DCIM/NEW.NEF")).unwrap();

        let (info, card) = erasable_cards(&mounted, &state, &paths).unwrap().remove(0);
        let r = card_erase::erase(&root, &card.snapshot, &card.dests).unwrap();
        assert_eq!((r.deleted, r.failed.len()), (info.files, 0), "{:?}", r.failed);
        assert_eq!(card_erase::snapshot(&root).unwrap().files, 0);
        assert!(!ingest::is_camera_card(&root).is_empty(), "can still be ejected");
        if volume.is_none() {
            std::fs::remove_dir_all(&root).unwrap();
        }
    }
}
