//! 选鸟部分在外壳里的接线：命令、菜单项、启动和退出步骤。看图版不编译这个文件。
//! The culling part's wiring into the app: commands, menu entries, start-up and exit steps.
//! The viewer edition is built without this file.

use std::sync::Mutex;
use std::sync::atomic::AtomicU64;

use super::*;
use crate::marks::Store;

/// 选鸟部分的菜单项，前端按 id 处理 / Culling menu entries, handled by the front end by id.
pub(crate) const MENU_ACTIONS: [&str; 9] = ["apple-photos", "bird-crop", "open-workbench", "open-stats", "open-best", "birdid", "species-lookup", "animation", "pano-stitch"];

pub(crate) struct CullingMenu {
    pub(crate) bird_crop_item: MenuItem<Wry>,
    pub(crate) tools_submenu: Submenu<Wry>,
    open_workbench_item: MenuItem<Wry>,
    open_stats_item: MenuItem<Wry>,
    open_best_item: MenuItem<Wry>,
    birdid_item: MenuItem<Wry>,
    species_lookup_item: MenuItem<Wry>,
    animation_item: MenuItem<Wry>,
    pano_stitch_item: MenuItem<Wry>,
    /// Whether `pano_stitch_item` is in the Tools menu (hidden until enabled in Labs).
    pano_visible: Mutex<bool>,
}

impl CullingMenu {
    /// 建「工具」菜单和「视图」里的按鸟裁剪；`check_updates` 只在 Windows 放进「工具」。
    /// Builds the Tools menu and the View menu's bird crop; Tools holds `check_updates` on Windows only.
    pub(crate) fn build(app: &tauri::App, check_updates_item: &MenuItem<Wry>) -> tauri::Result<CullingMenu> {
        #[cfg(target_os = "macos")]
        let _ = check_updates_item;
        let bird_crop_item = MenuItemBuilder::with_id("bird-crop", "Crop Grid to Birds (Z)").enabled(false).build(app)?;
        let open_workbench_item = MenuItemBuilder::with_id("open-workbench", "Smart Culling Workbench").build(app)?;
        let open_stats_item = MenuItemBuilder::with_id("open-stats", "Bird Statistics").build(app)?;
        let open_best_item = MenuItemBuilder::with_id("open-best", "Best Photos by Species").build(app)?;
        let birdid_item = MenuItemBuilder::with_id("birdid", "Identify Bird…")
            .accelerator("CmdOrCtrl+Shift+I")
            .enabled(false)
            .build(app)?;
        let species_lookup_item = MenuItemBuilder::with_id("species-lookup", "Bird Name Lookup…")
            .accelerator("CmdOrCtrl+Shift+F")
            .enabled(false)
            .build(app)?;
        let animation_item = MenuItemBuilder::with_id("animation", "Export Animation…")
            .accelerator("CmdOrCtrl+Shift+G")
            .enabled(false)
            .build(app)?;
        let pano_stitch_item = MenuItemBuilder::with_id("pano-stitch", "Panorama Stitch…")
            .accelerator("CmdOrCtrl+Shift+P")
            .build(app)?;
        #[allow(unused_mut)]
        let mut tools_builder = SubmenuBuilder::new(app, "Tools")
            .item(&open_workbench_item)
            .item(&open_stats_item)
            .item(&open_best_item)
            .separator()
            .item(&birdid_item)
            .item(&species_lookup_item)
            .item(&animation_item);
        #[cfg(not(target_os = "macos"))]
        {
            tools_builder = tools_builder.separator().item(check_updates_item);
        }
        let tools_submenu = tools_builder.build()?;
        Ok(CullingMenu {
            bird_crop_item,
            tools_submenu,
            open_workbench_item,
            open_stats_item,
            open_best_item,
            birdid_item,
            species_lookup_item,
            animation_item,
            pano_stitch_item,
            pano_visible: Mutex::new(false),
        })
    }

    pub(crate) fn set_labels(&self, labels: &MenuLabels) {
        let pairs = [
            (&labels.bird_crop, &self.bird_crop_item),
            (&labels.open_workbench, &self.open_workbench_item),
            (&labels.open_stats, &self.open_stats_item),
            (&labels.open_best, &self.open_best_item),
            (&labels.birdid, &self.birdid_item),
            (&labels.species_lookup, &self.species_lookup_item),
            (&labels.animation, &self.animation_item),
            (&labels.pano_stitch, &self.pano_stitch_item),
        ];
        for (label, item) in pairs {
            if let Some(label) = label {
                let _ = item.set_text(label);
            }
        }
        if let Some(label) = &labels.tools {
            let _ = self.tools_submenu.set_text(label);
        }
    }
}

/// 退出应用时要停掉的后台任务 / Background work to stop when the app exits.
pub(crate) struct ExitHandles {
    runner: Arc<superpicky_run::SuperPickyRunner>,
    worker: Arc<engine_worker::EngineWorker>,
    aesthetics: Arc<aesthetics_run::AestheticsRunner>,
    pano: Arc<pano::runner::PanoRunner>,
}

impl ExitHandles {
    pub(crate) fn stop_all(&self) {
        self.runner.cancel_on_exit();
        self.worker.shutdown_on_exit();
        self.aesthetics.cancel_on_exit();
        self.pano.cancel_on_exit();
    }
}

/// Opens macOS System Settings -> Privacy & Security -> Automation.
#[tauri::command]
pub(crate) fn apple_photos_open_automation_settings() -> Result<(), String> {
    apple_photos::open_automation_settings()
}

/// Cancels an in-flight Apple Photos import (gives `osascript` a 5s grace period).
#[tauri::command]
pub(crate) fn apple_photos_cancel(state: State<'_, Arc<apple_photos::ApplePhotosState>>) {
    state.cancel();
}

/// Imports selected / filtered photos into Apple Photos (`SuperPicky Imports / <album>`).
#[tauri::command]
pub(crate) async fn apple_photos_import(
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
pub(crate) async fn apple_photos_retry_metadata(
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

/// 登记选鸟部分的状态、插件和图片协议 / Registers the culling state, plug-in and image protocols.
pub(crate) fn install(builder: tauri::Builder<Wry>) -> (tauri::Builder<Wry>, ExitHandles) {
    // One slot for both culling paths: a cull (resident or one-shot) and a reset never overlap.
    let slot: Arc<superpicky_run::RunSlot> = Arc::default();
    let runner = Arc::new(superpicky_run::SuperPickyRunner::with_slot(Arc::clone(&slot)));
    let worker = Arc::new(engine_worker::EngineWorker::with_slot(slot));
    let aesthetics = Arc::new(aesthetics_run::AestheticsRunner::new());
    let pano = Arc::new(pano::runner::PanoRunner::new());
    let pano_protocol = Arc::clone(&pano);
    let builder = builder
        .plugin(tauri_plugin_clipboard_manager::init())
        .manage(Arc::clone(&pano))
        .manage(Arc::new(BirdIdState::default()))
        .manage(Arc::new(apple_photos::ApplePhotosState::default()))
        .manage(Arc::clone(&runner))
        .manage(Arc::clone(&worker))
        .manage(Arc::new(lightroom::LightroomState::default()))
        // Rating write-back to SuperPicky; a write-back still running at exit is left to
        // finish (it is short, and stopping it mid-move would split a photo from its sidecar).
        .manage(Arc::new(superpicky_writeback::WritebackState::new()))
        .manage(Arc::clone(&aesthetics))
        .register_asynchronous_uri_scheme_protocol("birdthumb", |ctx, request, responder| {
            crate::atlas::commands::serve_thumb(ctx.app_handle(), request, responder);
        })
        .register_asynchronous_uri_scheme_protocol("pano", move |_ctx, request, responder| {
            responder.respond(pano_protocol.handle(request));
        });
    (builder, ExitHandles { runner, worker, aesthetics, pano })
}

/// 启动时：开 Lightroom 插件端口、清理粘贴的临时图片、打开鸟片总库和作品图鉴。
/// At start-up: serve the Lightroom plug-in, clear pasted temporary pictures, open the bird library and the atlas.
pub(crate) fn setup(app: &tauri::App, cache_root: &std::path::Path, ref_path: &std::path::Path, geo: &geo::GeoState) {
    let worker = Arc::clone(&app.state::<Arc<engine_worker::EngineWorker>>());
    lightroom::start(Arc::clone(&app.state::<Arc<lightroom::LightroomState>>()), worker);
    birdid_media::clear_paste_dir(&birdid_media::paste_dir(cache_root));
    let data_dir = app.path().app_data_dir().unwrap_or_else(|_| std::env::temp_dir().join(brand::TEMP_PREFIX));
    app.manage(crate::library::commands::LibraryState::open(app.handle(), &data_dir, ref_path));
    app.manage(crate::atlas::commands::AtlasState::open(&data_dir, ref_path, geo.geo()));
}

#[derive(Default)]
pub(crate) struct BirdIdState {
    /// Monotonic request counter: a newer identify call supersedes an older in-flight one.
    active_seq: AtomicU64,
    /// Last temporary paste / screenshot file created in `birdid-paste/`, cleaned on next paste or close.
    last_temp: Mutex<Option<PathBuf>>,
}

/// 这张照片里鸟的框（归一化，按显示方向），看片调亮用它测光；没有鸟框时为 `null`。
/// The bird's box in one photo as shown, for the view-only lift to meter; `None` without one.
#[tauri::command]
pub(crate) async fn bird_box(
    generation: u64,
    idx: u32,
    thumbs: State<'_, Arc<Thumbs>>,
    store: State<'_, Arc<Store>>,
) -> Result<Option<[f64; 4]>, String> {
    let (thumbs, store) = (Arc::clone(&thumbs), Arc::clone(&store));
    tauri::async_runtime::spawn_blocking(move || {
        let snap = store.entries_snapshot(generation, &[idx])?;
        Ok(snap.first().and_then(|(_, path, _)| thumbs.bird_box(generation, idx, path)))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 收藏里的照片被选片搬到哪里去了，返回 (旧, 新)；见 [`crate::cull_folder::relocate`]。
/// Where culling moved photos of a collection, as (old, new).
#[tauri::command]
pub(crate) async fn relocate_moved(paths: Vec<String>) -> Result<Vec<(String, String)>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let paths: Vec<std::path::PathBuf> = paths.into_iter().map(Into::into).collect();
        let text = |p: std::path::PathBuf| p.to_string_lossy().into_owned();
        crate::cull_folder::relocate(&paths).into_iter().map(|(a, b)| (text(a), text(b))).collect()
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) async fn load_superpicky(
    generation: u64,
    root: String,
    rels: Vec<String>,
    thumbs: State<'_, Arc<Thumbs>>,
    library: State<'_, crate::library::commands::LibraryState>,
) -> Result<Option<superpicky::SuperPickyFolder>, String> {
    let thumbs = Arc::clone(&thumbs);
    let keeper = Arc::clone(&library.keeper);
    tauri::async_runtime::spawn_blocking(move || {
        let folder = superpicky::load_for_folder(std::path::Path::new(&root), &rels);
        // Known before the grid asks for the crops.
        let birds = folder.iter().flat_map(|f| &f.records).map(|r| r.as_ref().and_then(|r| r.bird.clone())).collect();
        thumbs.set_birds(generation, birds);
        // 在别处选的、或还没收进总库的，打开时补上 / Culled elsewhere or not listed yet: caught up now.
        let root = std::path::Path::new(&root);
        let dirs: std::collections::BTreeSet<PathBuf> =
            rels.iter().filter_map(|r| root.join(r).parent().map(std::path::Path::to_path_buf)).collect();
        let roots: std::collections::BTreeSet<PathBuf> =
            dirs.iter().filter_map(|d| crate::library::keeper::culled_root(d)).collect();
        keeper.touch(roots);
        folder
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) async fn load_aesthetics(root: String, rels: Vec<String>) -> Result<Option<aesthetics::AestheticsFolder>, String> {
    tauri::async_runtime::spawn_blocking(move || aesthetics::load_for_folder(std::path::Path::new(&root), &rels))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) async fn aesthetics_folder_status(dir: String) -> Result<aesthetics::FolderAestheticsStatus, String> {
    tauri::async_runtime::spawn_blocking(move || aesthetics::folder_status(std::path::Path::new(&dir)))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) fn set_birdid_menu_enabled(enabled: bool, menu: State<'_, MenuState>) {
    let _ = menu.culling.birdid_item.set_enabled(enabled);
}

#[tauri::command]
pub(crate) fn set_species_lookup_menu_enabled(enabled: bool, menu: State<'_, MenuState>) {
    let _ = menu.culling.species_lookup_item.set_enabled(enabled);
}

/// 启用或置灰「工具 → 导出动图…」/ Enables or disables Tools → Export Animation.
#[tauri::command]
pub(crate) fn set_animation_menu_enabled(enabled: bool, menu: State<'_, MenuState>) {
    let _ = menu.culling.animation_item.set_enabled(enabled);
}

#[tauri::command]
pub(crate) fn set_stats_menu_enabled(enabled: bool, menu: State<'_, MenuState>) {
    let _ = menu.culling.open_stats_item.set_enabled(enabled);
}

/// Adds or removes Tools → Panorama Stitch, right after Bird Name Lookup. Calling it again
/// with the same value does nothing.
#[tauri::command]
pub(crate) fn set_pano_menu_visible(visible: bool, menu: State<'_, MenuState>) -> Result<(), String> {
    let mut shown = menu.culling.pano_visible.lock().unwrap_or_else(|e| e.into_inner());
    if *shown == visible {
        return Ok(());
    }
    if visible {
        let items = menu.culling.tools_submenu.items().map_err(|e| e.to_string())?;
        let after = items.iter().position(|i| i.id() == menu.culling.species_lookup_item.id());
        let at = after.map_or(items.len(), |i| i + 1);
        menu.culling.tools_submenu.insert(&menu.culling.pano_stitch_item, at).map_err(|e| e.to_string())?;
    } else {
        menu.culling.tools_submenu.remove(&menu.culling.pano_stitch_item).map_err(|e| e.to_string())?;
    }
    *shown = visible;
    Ok(())
}

type JsonMap = serde_json::Map<String, serde_json::Value>;

#[tauri::command]
pub(crate) async fn superpicky_probe(
    config: Option<superpicky_run::SuperPickyConfig>,
) -> Result<superpicky_run::ProbeStatus, String> {
    let cfg = superpicky_run::resolve_config(config);
    tauri::async_runtime::spawn_blocking(move || superpicky_run::probe_status(&cfg))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) async fn superpicky_has_checkpoint(dir: String) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || {
        superpicky_run::has_resume_checkpoint(std::path::Path::new(&dir))
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) async fn superpicky_folder_status(dir: String) -> Result<superpicky_run::FolderSpStatus, String> {
    tauri::async_runtime::spawn_blocking(move || {
        superpicky_run::folder_status(std::path::Path::new(&dir))
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) async fn superpicky_reset(
    dir: String,
    clear_species_locks: Option<bool>,
    allow_deep: Option<bool>,
    config: Option<superpicky_run::SuperPickyConfig>,
    runner: State<'_, Arc<superpicky_run::SuperPickyRunner>>,
    library: State<'_, crate::library::commands::LibraryState>,
) -> Result<(), String> {
    let cfg = superpicky_run::resolve_config(config);
    let runner = Arc::clone(&runner);
    let clear_locks = clear_species_locks.unwrap_or(false);
    let keeper = Arc::clone(&library.keeper);
    tauri::async_runtime::spawn_blocking(move || {
        let done = runner.reset(&cfg, std::path::Path::new(&dir), clear_locks, allow_deep.unwrap_or(false));
        keeper.touch([PathBuf::from(dir)]);
        done
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn superpicky_analyze_video(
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
pub(crate) async fn superpicky_export(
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
pub(crate) fn superpicky_warmup(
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
pub(crate) fn superpicky_worker_status(
    worker: State<'_, Arc<engine_worker::EngineWorker>>,
) -> engine_worker::WorkerStatus {
    worker.status()
}

#[tauri::command]
pub(crate) async fn superpicky_start(
    dir: String,
    options: superpicky_run::RunOptions,
    config: Option<superpicky_run::SuperPickyConfig>,
    app: AppHandle,
    runner: State<'_, Arc<superpicky_run::SuperPickyRunner>>,
    worker: State<'_, Arc<engine_worker::EngineWorker>>,
    library: State<'_, crate::library::commands::LibraryState>,
) -> Result<superpicky_run::RunOutcome, String> {
    let cfg = superpicky_run::resolve_config(config);
    let runner = Arc::clone(&runner);
    let worker = Arc::clone(&worker);
    let keeper = Arc::clone(&library.keeper);
    tauri::async_runtime::spawn_blocking(move || {
        let path = std::path::Path::new(&dir);
        let run = || {
            if let Some(outcome) = worker.run_process(&cfg, path, &options, |ev| {
                let _ = app.emit("superpicky-progress", ev);
            })? {
                return Ok(outcome);
            }
            runner.run(&cfg, path, &options, |ev| {
                let _ = app.emit("superpicky-progress", ev);
            })
        };
        let done = run();
        // 中途停下或出错的也有结果 / A run that stopped or failed leaves results too.
        keeper.touch([path.to_path_buf()]);
        done
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The engine's pre-run summary for the culling dialog (`process DIR --plan`);
/// `None` when the engine is too old to offer it.
#[tauri::command]
pub(crate) async fn superpicky_plan(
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
pub(crate) async fn superpicky_identify(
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
        .unwrap_or_else(|_| std::env::temp_dir().join(brand::TEMP_PREFIX));
    birdid_media::paste_dir(&cache_root)
}

/// Reads an image from the OS clipboard, saves it to `<cache>/birdid-paste/<ts>.png`,
/// deletes any previous temporary paste file, and returns its path (`None` if no image).
#[tauri::command]
pub(crate) async fn birdid_paste_image(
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
pub(crate) async fn birdid_screenshot(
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
pub(crate) fn birdid_cleanup_paste(app: tauri::AppHandle, state: State<'_, Arc<BirdIdState>>) {
    let dir = birdid_paste_dir(&app);
    if let Some(old) = state.last_temp.lock().unwrap().take() {
        birdid_media::remove_paste_file(&dir, &old);
    }
}

/// Saves a dropped file (HTML5 drag-and-drop fallback when `dragDropEnabled` is false)
/// into `<cache>/birdid-paste/` and returns its path.
#[tauri::command]
pub(crate) async fn birdid_save_dropped_file(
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
pub(crate) fn dropped_folders(include_files: Option<bool>) -> Vec<String> {
    crate::folder_drop::last_dropped(include_files.unwrap_or(false))
}

/// Registers an existing image/RAW file for `preview://localhost/adhoc-<token>-<size>` display.
#[tauri::command]
pub(crate) fn birdid_preview_token(path: String, previews: State<'_, Arc<Previews>>) -> Result<u64, String> {
    let p = PathBuf::from(&path);
    if !p.is_file() {
        return Err("File not found".into());
    }
    Ok(previews.register_adhoc(p))
}

/// Searches bird species via `species search <query> --json`.
#[tauri::command]
pub(crate) async fn superpicky_species_search(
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

/// Fetches species details via `species info <key> --json`.
#[tauri::command]
pub(crate) async fn superpicky_species_info(
    key: String,
    config: Option<superpicky_run::SuperPickyConfig>,
) -> Result<superpicky_engine::SpeciesInfo, String> {
    let cfg = superpicky_run::resolve_config(config);
    tauri::async_runtime::spawn_blocking(move || superpicky_engine::species_info(&cfg, &key))
        .await
        .map_err(|e| e.to_string())?
}

/// The engine's culling settings for the settings window; `None` for an engine too old.
#[tauri::command]
pub(crate) async fn superpicky_config_get(config: Option<superpicky_run::SuperPickyConfig>) -> Result<Option<Vec<JsonMap>>, String> {
    let cfg = superpicky_run::resolve_config(config);
    tauri::async_runtime::spawn_blocking(move || superpicky_engine::config_get(&cfg))
        .await
        .map_err(|e| e.to_string())?
}

/// Writes engine settings as `[key, value]` pairs (all or none).
#[tauri::command]
pub(crate) async fn superpicky_config_set(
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
pub(crate) async fn superpicky_config_restore(config: Option<superpicky_run::SuperPickyConfig>) -> Result<JsonMap, String> {
    let cfg = superpicky_run::resolve_config(config);
    tauri::async_runtime::spawn_blocking(move || superpicky_engine::config_restore(&cfg))
        .await
        .map_err(|e| e.to_string())?
}

/// Country list (`country` empty) or one country's regions, for the Bird ID location picker.
#[tauri::command]
pub(crate) async fn superpicky_regions(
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
pub(crate) async fn superpicky_doctor(deep: bool, config: Option<superpicky_run::SuperPickyConfig>) -> Result<Option<JsonMap>, String> {
    let cfg = superpicky_run::resolve_config(config);
    tauri::async_runtime::spawn_blocking(move || superpicky_engine::doctor(&cfg, deep))
        .await
        .map_err(|e| e.to_string())?
}

/// The folder's previous processing log for the console; `None` on an older engine.
#[tauri::command]
pub(crate) async fn superpicky_previous_log(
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
pub(crate) async fn superpicky_telemetry(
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

/// Where the user's own completion sound is kept.
fn completion_sound_store(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    use tauri::Manager;
    let data = app.path().app_data_dir().map_err(|e| e.to_string())?;
    Ok(data.join("completion-sound"))
}

/// Plays the user's completion sound, or the built-in one without it (also the preview
/// button in the settings).
#[tauri::command]
pub(crate) fn play_completion_sound(app: tauri::AppHandle) -> Result<(), String> {
    use tauri::Manager;
    let wav = app
        .path()
        .resolve("resources/sounds/done.wav", tauri::path::BaseDirectory::Resource)
        .map_err(|e| e.to_string())?;
    let custom = completion_sound_store(&app).ok().and_then(|store| sound::custom_sound(&store));
    sound::play(custom.as_deref(), &wav).map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) fn completion_sound_stop() {
    sound::stop();
}

/// The file name of the user's own sound; `None` while the built-in one is in use.
#[tauri::command]
pub(crate) fn completion_sound_info(app: tauri::AppHandle) -> Result<Option<String>, String> {
    let custom = sound::custom_sound(&completion_sound_store(&app)?);
    Ok(custom.and_then(|p| p.file_name().map(|n| n.to_string_lossy().into_owned())))
}

/// Uses a copy of `path` as the completion sound; see `sound::import` for the error codes.
#[tauri::command]
pub(crate) async fn completion_sound_choose(app: tauri::AppHandle, path: String) -> Result<String, String> {
    let store = completion_sound_store(&app)?;
    sound::stop();
    tauri::async_runtime::spawn_blocking(move || sound::import(&store, std::path::Path::new(&path)).map_err(str::to_string))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) fn completion_sound_reset(app: tauri::AppHandle) -> Result<(), String> {
    sound::stop();
    sound::reset(&completion_sound_store(&app)?).map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) fn superpicky_cancel(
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
pub(crate) async fn superpicky_set_rating(
    paths: Vec<String>,
    rating: u8,
    config: Option<superpicky_run::SuperPickyConfig>,
    state: State<'_, Arc<superpicky_writeback::WritebackState>>,
    store: State<'_, Arc<marks::Store>>,
    library: State<'_, crate::library::commands::LibraryState>,
) -> Result<superpicky_writeback::WritebackOutcome, String> {
    if rating > 5 {
        return Err(format!("rating must be 0-5, got {rating}"));
    }
    let cfg = superpicky_run::resolve_config(config);
    let store = Arc::clone(&store);
    let state = Arc::clone(&state);
    let paths: Vec<std::path::PathBuf> = paths.into_iter().map(std::path::PathBuf::from).collect();
    let keeper = Arc::clone(&library.keeper);
    tauri::async_runtime::spawn_blocking(move || keeper.after(&paths, || superpicky_writeback::set_rating(&state, &cfg, &paths, rating, &store)))
        .await
        .map_err(|e| e.to_string())
}

/// Changes the species of `paths` in their SuperPicky results (bursts change as a group).
#[tauri::command]
pub(crate) async fn superpicky_set_species(
    paths: Vec<String>,
    species: superpicky_writeback::SpeciesName,
    config: Option<superpicky_run::SuperPickyConfig>,
    state: State<'_, Arc<superpicky_writeback::WritebackState>>,
    library: State<'_, crate::library::commands::LibraryState>,
) -> Result<superpicky_writeback::WritebackOutcome, String> {
    let cfg = superpicky_run::resolve_config(config);
    let state = Arc::clone(&state);
    let paths: Vec<std::path::PathBuf> = paths.into_iter().map(std::path::PathBuf::from).collect();
    let keeper = Arc::clone(&library.keeper);
    tauri::async_runtime::spawn_blocking(move || keeper.after(&paths, || superpicky_writeback::set_species(&state, &cfg, &paths, &species)))
        .await
        .map_err(|e| e.to_string())
}

/// Marks `paths` as not a bird in their SuperPicky results.
#[tauri::command]
pub(crate) async fn superpicky_mark_no_bird(
    paths: Vec<String>,
    config: Option<superpicky_run::SuperPickyConfig>,
    state: State<'_, Arc<superpicky_writeback::WritebackState>>,
    library: State<'_, crate::library::commands::LibraryState>,
) -> Result<superpicky_writeback::WritebackOutcome, String> {
    let cfg = superpicky_run::resolve_config(config);
    let state = Arc::clone(&state);
    let paths: Vec<std::path::PathBuf> = paths.into_iter().map(std::path::PathBuf::from).collect();
    let keeper = Arc::clone(&library.keeper);
    tauri::async_runtime::spawn_blocking(move || keeper.after(&paths, || superpicky_writeback::mark_no_bird(&state, &cfg, &paths)))
        .await
        .map_err(|e| e.to_string())
}

/// Retags every photo of `from` as `to` in the SuperPicky batch holding `path`.
#[tauri::command]
pub(crate) async fn superpicky_merge_species(
    path: String,
    from: superpicky_writeback::SpeciesName,
    to: superpicky_writeback::SpeciesName,
    config: Option<superpicky_run::SuperPickyConfig>,
    state: State<'_, Arc<superpicky_writeback::WritebackState>>,
    library: State<'_, crate::library::commands::LibraryState>,
) -> Result<superpicky_writeback::WritebackOutcome, String> {
    let cfg = superpicky_run::resolve_config(config);
    let state = Arc::clone(&state);
    let keeper = Arc::clone(&library.keeper);
    tauri::async_runtime::spawn_blocking(move || {
        let path = PathBuf::from(path);
        keeper.after(std::slice::from_ref(&path), || superpicky_writeback::merge_species(&state, &cfg, &path, &from, &to))
    })
    .await
    .map_err(|e| e.to_string())
}

/// 整种合并前的预览，不改任何东西 / Preview of a whole-species merge; changes nothing.
#[tauri::command]
pub(crate) async fn superpicky_merge_species_plan(
    path: String,
    from: superpicky_writeback::SpeciesName,
    to: superpicky_writeback::SpeciesName,
    config: Option<superpicky_run::SuperPickyConfig>,
    state: State<'_, Arc<superpicky_writeback::WritebackState>>,
) -> Result<superpicky_writeback::MergePlan, String> {
    let cfg = superpicky_run::resolve_config(config);
    let state = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || {
        superpicky_writeback::merge_species_plan(&state, &cfg, std::path::Path::new(&path), &from, &to)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Re-identifies `paths` with SuperPicky (read-only) and returns candidate species.
#[tauri::command]
pub(crate) async fn superpicky_reidentify(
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
pub(crate) async fn superpicky_forget_missing(
    paths: Vec<String>,
    moved_to: Option<String>,
    config: Option<superpicky_run::SuperPickyConfig>,
    state: State<'_, Arc<superpicky_writeback::WritebackState>>,
    library: State<'_, crate::library::commands::LibraryState>,
) -> Result<superpicky_writeback::WritebackOutcome, String> {
    let cfg = superpicky_run::resolve_config(config);
    let state = Arc::clone(&state);
    let mut paths: Vec<std::path::PathBuf> = paths.into_iter().map(std::path::PathBuf::from).collect();
    let keeper = Arc::clone(&library.keeper);
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(dest) = moved_to {
            paths = superpicky_writeback::moved_out_of_batch(&paths, std::path::Path::new(&dest));
        }
        keeper.after(&paths, || superpicky_writeback::forget_missing(&state, &cfg, &paths))
    })
        .await
        .map_err(|e| e.to_string())
}

/// Drops the cached SuperPicky capabilities (after the program path changes).
#[tauri::command]
pub(crate) fn superpicky_writeback_forget(state: State<'_, Arc<superpicky_writeback::WritebackState>>) {
    state.forget();
}

/// Hugin toolchain status for the panorama dialog. `user_dir` = a bin folder the user picked.
#[tauri::command]
pub(crate) async fn pano_probe(user_dir: Option<String>) -> Result<pano::toolchain::ProbeStatus, String> {
    tauri::async_runtime::spawn_blocking(move || {
        pano::toolchain::probe(user_dir.as_deref().map(std::path::Path::new))
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) fn pano_default_options(preset: pano::pipeline::Preset) -> pano::pipeline::Options {
    preset.default_options()
}

#[tauri::command]
pub(crate) async fn pano_run(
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
pub(crate) fn pano_cancel(runner: State<'_, Arc<pano::runner::PanoRunner>>) -> bool {
    runner.cancel()
}

#[tauri::command]
pub(crate) async fn aesthetics_probe(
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
pub(crate) async fn aesthetics_start(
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
pub(crate) fn aesthetics_cancel(runner: State<'_, Arc<aesthetics_run::AestheticsRunner>>) -> bool {
    runner.cancel()
}

#[tauri::command]
pub(crate) async fn aesthetics_unload_model(
    config: Option<aesthetics_run::AestheticsConfig>,
) -> Result<(), String> {
    let cfg = aesthetics_run::resolve_config(config);
    tauri::async_runtime::spawn_blocking(move || aesthetics_run::unload_configured_model(&cfg))
        .await
        .map_err(|e| e.to_string())?
}
