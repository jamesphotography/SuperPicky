//! 鸟片总库给界面用的命令 / The library's commands for the front end.

use std::path::PathBuf;
use std::sync::Arc;

use tauri::{AppHandle, Emitter, Manager, State};

use super::keeper::Keeper;
use super::{BestPhotos, FolderInfo, Library, Query, ScanResult, SpeciesSummary};
use crate::run_mark::RunMarks;

pub struct LibraryState {
    pub keeper: Arc<Keeper>,
    scans: RunMarks,
}

impl LibraryState {
    /// 打不开时用内存里的：选片照常，只是总库不保留。
    /// Falls back to one in memory: culling goes on, only the library is not kept.
    pub fn open(app: &AppHandle, data_dir: &std::path::Path, ref_path: &std::path::Path) -> LibraryState {
        let library = Library::open(&data_dir.join("birdlibrary.sqlite"), ref_path)
            .or_else(|e| {
                eprintln!("bird library not kept: {e}");
                Library::open(std::path::Path::new(":memory:"), ref_path)
            })
            .expect("in-memory bird library");
        let handle = app.clone();
        let keeper = Keeper::start(Arc::new(library), move || {
            let _ = handle.emit("bird-library-changed", ());
        });
        // 软件没开着时也可能选过片或重置过 / Folders may have changed while the app was closed.
        keeper.touch(app.state::<Arc<crate::import_ledger::Ledger>>().known_folders());
        match keeper.library.folders() {
            Ok(folders) => keeper.touch(folders.into_iter().map(|f| PathBuf::from(f.path))),
            Err(e) => eprintln!("bird library: {e}"),
        }
        LibraryState { keeper: Arc::new(keeper), scans: RunMarks::default() }
    }
}

async fn blocking<T: Send + 'static>(
    state: &LibraryState,
    f: impl FnOnce(&Library) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let library = Arc::clone(&state.keeper.library);
    tauri::async_runtime::spawn_blocking(move || f(&library)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn bird_library_folders(state: State<'_, LibraryState>) -> Result<Vec<FolderInfo>, String> {
    blocking(&state, Library::folders).await
}

#[tauri::command]
pub async fn bird_library_species(state: State<'_, LibraryState>) -> Result<Vec<SpeciesSummary>, String> {
    blocking(&state, Library::species).await
}

#[tauri::command]
pub async fn bird_library_best(
    key: String,
    query: Query,
    state: State<'_, LibraryState>,
    geo: State<'_, Arc<crate::geo::GeoState>>,
) -> Result<BestPhotos, String> {
    let geo = Arc::clone(&geo);
    blocking(&state, move |l| {
        let geo = geo.geo();
        // 同一处拍的很多张只查一次 / Photos from one spot are looked up once.
        let seen = std::cell::RefCell::new(std::collections::HashMap::new());
        l.best(&key, &query, &|lat, lon| {
            let spot = ((lat * 100.0).round() as i64, (lon * 100.0).round() as i64);
            seen.borrow_mut()
                .entry(spot)
                .or_insert_with(|| {
                    let at = geo.locate(lat, lon);
                    at.region.or(at.country)
                })
                .clone()
        })
    })
    .await
}

/// 定一张为这种鸟的最佳；`path` 为空则取消 / Sets the user's best photo of a species, or clears it.
#[tauri::command]
pub async fn bird_library_choose(key: String, path: Option<PathBuf>, state: State<'_, LibraryState>) -> Result<(), String> {
    blocking(&state, move |l| l.choose(&key, path.as_deref())).await
}

/// 把 `root` 之下以前选过的文件夹收进来，进度发 `bird-library-scan`。
/// Takes in the folders culled earlier below `root`; progress goes out as `bird-library-scan`.
#[tauri::command]
pub async fn bird_library_scan(root: String, app: AppHandle, state: State<'_, LibraryState>) -> Result<ScanResult, String> {
    let mark = state.scans.replace();
    blocking(&state, move |l| {
        Ok(l.scan(std::path::Path::new(&root), |p| {
            if p.total > 0 {
                let _ = app.emit("bird-library-scan", p);
            }
            !mark.cancelled()
        }))
    })
    .await
}

#[tauri::command]
pub fn bird_library_scan_cancel(state: State<'_, LibraryState>) {
    state.scans.cancel();
}
