//! Tauri commands and managed state for Bird Portfolio & Atlas.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};

use crate::engine_worker::EngineWorker;
use crate::geo::Geo;
use crate::import_ledger::Ledger;
use crate::run_mark::RunMarks;
use crate::species_ref::{self, RegionInfo, SpeciesInfo};
use crate::superpicky_run::{SuperPickyConfig, resolve_config};

use super::archive::{
    self, ArtworkFilter, ArtworkItem, ArtworkMetaUpdate, CommitItem, CommitResult, PortfolioFacets, ReassignResult,
};
use super::culled::CulledShots;
use super::db::{AtlasConfig, AtlasDb, load_config, save_config, save_settings};
use super::fonts;
use super::ingest::{self, InboxSummary, IngestProgress, Prepared};
use super::opening::{self, Opening};
use super::recap::{self, Recap};
use super::record_batch::{self, BatchProgress, BatchRecordItem, BatchRecordResult, RecordBatch, RecordPlan};
use super::record_import::{self, AddFieldRecordRequest, AddFieldRecordResult, SpeciesArchiveDetail};
use super::region_map::{self, MapRegionPolygon, RegionMapStats};
use super::region_needs::{self, RegionNeedsSnapshot};
use super::share;
use super::thumbs::AtlasThumbs;
use super::tree::{self, FamilyNode, GenusNode, TreeOverview, TreeScope};

pub struct AtlasEngine {
    pub db: Arc<AtlasDb>,
    pub geo: Arc<Geo>,
    pub thumbs: Arc<AtlasThumbs>,
}

pub struct AtlasState {
    /// 每次取消加一 / Bumped by each cancel.
    prepare_runs: RunMarks,
    record_runs: RunMarks,
    pub engine: Result<Arc<AtlasEngine>, String>,
}

impl AtlasState {
    pub fn open(data_dir: &Path, ref_path: &Path, geo: Arc<Geo>) -> AtlasState {
        let engine = AtlasDb::open(data_dir, ref_path)
            .map(|db| {
                let db = Arc::new(db);
                let thumbs = AtlasThumbs::new(data_dir.join("atlas_thumbs"), Arc::clone(&db));
                Arc::new(AtlasEngine { db, geo, thumbs })
            })
            .map_err(|e| {
                eprintln!("atlas: database unavailable: {e}");
                "atlas_unavailable".to_string()
            });
        AtlasState { engine, prepare_runs: RunMarks::default(), record_runs: RunMarks::default() }
    }

    fn engine(&self) -> Result<Arc<AtlasEngine>, String> {
        self.engine.clone()
    }
}

async fn blocking<T: Send + 'static>(
    state: &AtlasState,
    f: impl FnOnce(&AtlasEngine) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let engine = state.engine()?;
    tauri::async_runtime::spawn_blocking(move || f(&engine)).await.map_err(|e| e.to_string())?
}

/// URI protocol handler for `birdthumb://`.
pub fn serve_thumb(
    app: &AppHandle,
    request: tauri::http::Request<Vec<u8>>,
    responder: tauri::UriSchemeResponder,
) {
    match app.try_state::<AtlasState>().and_then(|s| s.engine.as_ref().ok().cloned()) {
        Some(engine) => engine.thumbs.handle(request, responder),
        None => responder.respond(
            tauri::http::Response::builder().status(503).body(Vec::new()).expect("static response"),
        ),
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MetaEntry {
    pub key: String,
    pub value: String,
}

#[tauri::command]
pub async fn atlas_get_config(state: State<'_, AtlasState>) -> Result<AtlasConfig, String> {
    blocking(&state, |e| Ok(load_config(&e.db.lock()))).await
}

#[tauri::command]
pub async fn atlas_set_config(config: AtlasConfig, state: State<'_, AtlasState>) -> Result<AtlasConfig, String> {
    blocking(&state, move |e| save_settings(&e.db, config)).await
}

#[tauri::command]
pub async fn atlas_scan_inbox(state: State<'_, AtlasState>) -> Result<InboxSummary, String> {
    blocking(&state, |e| Ok(ingest::scan_inbox_summary(&e.db))).await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn atlas_prepare_files(
    paths: Vec<String>,
    run_ai: bool,
    sp_config: Option<SuperPickyConfig>,
    recent_folders: Vec<String>,
    app: AppHandle,
    state: State<'_, AtlasState>,
    worker: State<'_, Arc<EngineWorker>>,
    ledger: State<'_, Arc<Ledger>>,
) -> Result<Prepared, String> {
    let engine = state.engine()?;
    // 新的一轮开始，上一轮就作废 / A new run voids the one before it.
    let mark = state.prepare_runs.replace();
    let worker = Arc::clone(&worker);
    let resolved_cfg = resolve_config(sp_config);
    let path_bufs: Vec<PathBuf> = paths.into_iter().map(PathBuf::from).collect();
    let ledger = Arc::clone(&ledger);
    tauri::async_runtime::spawn_blocking(move || {
        let mut near = ledger.known_folders();
        near.extend(recent_folders.into_iter().map(PathBuf::from));
        // 成片常放在原片文件夹里的 Export / Finished photos often sit in an Export folder by the originals.
        near.extend(path_bufs.iter().filter_map(|p| Some(p.parent()?.to_path_buf())).collect::<HashSet<_>>());
        let mut culled = CulledShots::new(near);
        Ok(ingest::prepare_files(
            &engine.db,
            &engine.geo,
            &path_bufs,
            run_ai,
            Some(&resolved_cfg),
            Some(&worker),
            Some(&mut culled),
            |p: IngestProgress| {
                let live = !mark.cancelled();
                if live {
                    let _ = app.emit("atlas-ingest-progress", p);
                }
                live
            },
        ))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 停止正在进行的分析；当前这张做完即退出。
/// Stops the analysis in progress, after the photo it is on.
#[tauri::command]
pub async fn atlas_cancel_prepare(state: State<'_, AtlasState>) -> Result<(), String> {
    state.prepare_runs.cancel();
    Ok(())
}

#[tauri::command]
pub async fn atlas_ignore_inbox_file(source_path: String, state: State<'_, AtlasState>) -> Result<(), String> {
    blocking(&state, move |e| ingest::ignore_inbox_file(&e.db, &source_path)).await
}

#[tauri::command]
pub async fn atlas_commit_ingest(items: Vec<CommitItem>, state: State<'_, AtlasState>) -> Result<CommitResult, String> {
    blocking(&state, move |e| archive::commit_ingest(&e.db, items)).await
}

#[tauri::command]
pub async fn atlas_list_artworks(filter: ArtworkFilter, state: State<'_, AtlasState>) -> Result<Vec<ArtworkItem>, String> {
    blocking(&state, move |e| archive::list_artworks(&e.db, &filter)).await
}

#[tauri::command]
pub async fn atlas_portfolio_facets(state: State<'_, AtlasState>) -> Result<PortfolioFacets, String> {
    blocking(&state, |e| archive::portfolio_facets(&e.db)).await
}

#[tauri::command]
pub async fn atlas_update_artwork(update: ArtworkMetaUpdate, state: State<'_, AtlasState>) -> Result<ArtworkItem, String> {
    blocking(&state, move |e| archive::update_artwork_meta(&e.db, update)).await
}

#[tauri::command]
pub async fn atlas_reassign_species(
    artwork_id: i64,
    new_class_id: i64,
    state: State<'_, AtlasState>,
) -> Result<ReassignResult, String> {
    blocking(&state, move |e| archive::reassign_artwork_species(&e.db, artwork_id, new_class_id)).await
}

#[tauri::command]
pub async fn atlas_set_species_cover(
    class_id: i64,
    artwork_id: i64,
    state: State<'_, AtlasState>,
) -> Result<(), String> {
    blocking(&state, move |e| archive::set_species_cover(&e.db, class_id, artwork_id)).await
}

#[tauri::command]
pub async fn atlas_delete_artwork(
    artwork_id: i64,
    trash_file: bool,
    state: State<'_, AtlasState>,
) -> Result<(), String> {
    blocking(&state, move |e| archive::delete_artwork(&e.db, artwork_id, trash_file)).await
}

#[tauri::command]
pub async fn atlas_add_field_record(
    request: AddFieldRecordRequest,
    state: State<'_, AtlasState>,
) -> Result<AddFieldRecordResult, String> {
    blocking(&state, move |e| record_import::add_field_record(&e.db, &e.geo, request)).await
}

/// 列出可以批量收录的照片；取消时返回 null。给了 `folder` 就看整个文件夹，否则看 `paths`。
/// Lists photos for a batch of records, null once cancelled: of `folder` if given, else of `paths`.
#[tauri::command]
pub async fn atlas_plan_records(
    folder: Option<String>,
    paths: Vec<String>,
    state: State<'_, AtlasState>,
) -> Result<Option<RecordPlan>, String> {
    let mark = state.record_runs.replace();
    blocking(&state, move |e| {
        let source = match folder {
            Some(f) => record_batch::Source::Folder(f.into()),
            None => record_batch::Source::Photos(paths.into_iter().map(PathBuf::from).collect()),
        };
        record_batch::plan_records(&e.db, &e.geo, source, &|| !mark.cancelled())
    })
    .await
}

#[tauri::command]
pub async fn atlas_commit_records(
    items: Vec<BatchRecordItem>,
    app: AppHandle,
    state: State<'_, AtlasState>,
) -> Result<BatchRecordResult, String> {
    let mark = state.record_runs.replace();
    blocking(&state, move |e| {
        Ok(record_batch::commit_records(&e.db, &e.geo, items, &|p: BatchProgress| {
            let _ = app.emit("atlas-record-progress", p);
            !mark.cancelled()
        }))
    })
    .await
}

/// 停止列清单或收录；已收录的保留 / Stops listing or recording; what is recorded stays.
#[tauri::command]
pub async fn atlas_cancel_records(state: State<'_, AtlasState>) -> Result<(), String> {
    state.record_runs.cancel();
    Ok(())
}

/// `since`：上次播放开场的时间 / When the opening was last shown.
#[tauri::command]
pub async fn atlas_opening(
    since: Option<String>,
    year: Option<String>,
    state: State<'_, AtlasState>,
) -> Result<Opening, String> {
    blocking(&state, move |e| opening::opening(&e.db, since.as_deref(), year.as_deref())).await
}

#[tauri::command]
pub async fn atlas_demo_species(class_ids: Vec<i64>, state: State<'_, AtlasState>) -> Result<Vec<SpeciesInfo>, String> {
    blocking(&state, move |e| Ok(opening::demo_species(&e.db, &class_ids))).await
}

/// 保存界面生成的文件：内容是原始字节，路径以 base64url 放在 `x-path` 头里。
/// Saves a file the front end made: raw bytes, with the path as base64url in `x-path`.
async fn save_upload(
    request: tauri::ipc::Request<'_>,
    save: fn(&str, &[u8]) -> Result<String, String>,
) -> Result<String, String> {
    let path = request
        .headers()
        .get("x-path")
        .and_then(|v| v.to_str().ok())
        .and_then(super::thumbs::decode_path)
        .ok_or("bad_request")?;
    let tauri::ipc::InvokeBody::Raw(data) = request.body() else { return Err("bad_request".into()) };
    let data = data.clone();
    tauri::async_runtime::spawn_blocking(move || save(&path, &data)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn atlas_save_video(request: tauri::ipc::Request<'_>) -> Result<String, String> {
    save_upload(request, opening::save_video).await
}

#[tauri::command]
pub async fn atlas_save_image(request: tauri::ipc::Request<'_>) -> Result<String, String> {
    save_upload(request, share::save_image).await
}

/// 把分享卡放进剪贴板，内容是 JPEG 的原始字节 / Puts a share card on the clipboard; the body is the raw JPEG.
#[tauri::command]
pub async fn atlas_copy_image(app: AppHandle, request: tauri::ipc::Request<'_>) -> Result<(), String> {
    use tauri_plugin_clipboard_manager::ClipboardExt;
    let tauri::ipc::InvokeBody::Raw(jpeg) = request.body() else { return Err("bad_request".into()) };
    let jpeg = jpeg.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let (rgba, w, h) = share::decode_image(&jpeg)?;
        app.clipboard().write_image(&tauri::image::Image::new_owned(rgba, w, h)).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 电脑里装的字体 / The fonts installed on this computer.
#[tauri::command]
pub async fn atlas_card_fonts() -> Result<Vec<fonts::FontFamily>, String> {
    tauri::async_runtime::spawn_blocking(fonts::families).await.map_err(|e| e.to_string())
}

/// 一款字体的文件内容，网页控件自己用不了用户装的字体。
/// The file of one font, because the WebView cannot use installed fonts by itself.
#[tauri::command]
pub async fn atlas_card_font(family: String, bold: bool) -> Result<tauri::ipc::Response, String> {
    let data = tauri::async_runtime::spawn_blocking(move || fonts::font_file(&family, bold))
        .await
        .map_err(|e| e.to_string())??;
    Ok(tauri::ipc::Response::new(data))
}

#[tauri::command]
pub async fn atlas_share_author(state: State<'_, AtlasState>) -> Result<Option<String>, String> {
    blocking(&state, |e| Ok(share::share_author(&e.db))).await
}

#[tauri::command]
pub async fn atlas_set_share_author(author: Option<String>, state: State<'_, AtlasState>) -> Result<(), String> {
    blocking(&state, move |e| share::set_share_author(&e.db, author.as_deref())).await
}

#[tauri::command]
pub async fn atlas_opening_photo(state: State<'_, AtlasState>) -> Result<Option<i64>, String> {
    blocking(&state, |e| Ok(opening::opening_photo(&e.db))).await
}

#[tauri::command]
pub async fn atlas_set_opening_photo(artwork_id: Option<i64>, state: State<'_, AtlasState>) -> Result<(), String> {
    blocking(&state, move |e| opening::set_opening_photo(&e.db, artwork_id)).await
}

#[tauri::command]
pub async fn atlas_record_batches(state: State<'_, AtlasState>) -> Result<Vec<RecordBatch>, String> {
    blocking(&state, |e| record_batch::list_batches(&e.db)).await
}

#[tauri::command]
pub async fn atlas_undo_record_batch(batch_id: String, state: State<'_, AtlasState>) -> Result<usize, String> {
    blocking(&state, move |e| record_batch::undo_batch(&e.db, &batch_id)).await
}

#[tauri::command]
pub async fn atlas_delete_field_record(record_id: i64, state: State<'_, AtlasState>) -> Result<(), String> {
    blocking(&state, move |e| record_import::delete_field_record(&e.db, record_id)).await
}

#[tauri::command]
pub async fn atlas_species_detail(class_id: i64, state: State<'_, AtlasState>) -> Result<SpeciesArchiveDetail, String> {
    blocking(&state, move |e| record_import::species_detail(&e.db, class_id)).await
}

#[tauri::command]
pub async fn atlas_tree_overview(
    scope: TreeScope,
    region_code: Option<String>,
    state: State<'_, AtlasState>,
) -> Result<TreeOverview, String> {
    blocking(&state, move |e| tree::tree_overview(&e.db, scope, region_code.as_deref())).await
}

#[tauri::command]
pub async fn atlas_tree_families(
    order_sci: Option<String>,
    scope: TreeScope,
    region_code: Option<String>,
    state: State<'_, AtlasState>,
) -> Result<Vec<FamilyNode>, String> {
    blocking(&state, move |e| tree::tree_families(&e.db, order_sci.as_deref(), scope, region_code.as_deref())).await
}

#[tauri::command]
pub async fn atlas_tree_family_species(
    family_sci: String,
    scope: TreeScope,
    region_code: Option<String>,
    state: State<'_, AtlasState>,
) -> Result<Vec<GenusNode>, String> {
    blocking(&state, move |e| tree::tree_family_species(&e.db, &family_sci, scope, region_code.as_deref())).await
}

#[tauri::command]
pub async fn atlas_region_map_geometry(
    level: i64,
    parent: Option<String>,
    state: State<'_, AtlasState>,
) -> Result<Vec<MapRegionPolygon>, String> {
    blocking(&state, move |e| region_map::load_map_geometry(&e.db, level, parent.as_deref())).await
}

#[tauri::command]
pub async fn atlas_region_map_stats(year: Option<String>, state: State<'_, AtlasState>) -> Result<RegionMapStats, String> {
    blocking(&state, move |e| region_map::compute_map_stats(&e.db, year.as_deref())).await
}

/// `year`：不传是最近有成片的一年，`"all"` 是全部 / Absent means the latest year with artworks; `"all"` is everything.
#[tauri::command]
pub async fn atlas_recap(year: Option<String>, state: State<'_, AtlasState>) -> Result<Recap, String> {
    blocking(&state, move |e| recap::recap(&e.db, year.as_deref())).await
}

#[tauri::command]
pub async fn atlas_region_list(state: State<'_, AtlasState>) -> Result<Vec<RegionInfo>, String> {
    blocking(&state, |e| Ok(species_ref::list_regions(&e.db.lock()))).await
}

#[tauri::command]
pub async fn atlas_region_needs(
    region_code: String,
    year: Option<String>,
    state: State<'_, AtlasState>,
) -> Result<RegionNeedsSnapshot, String> {
    blocking(&state, move |e| {
        let snap = region_needs::compute_region_needs(&e.db, &region_code, year.as_deref())?;
        // Remember last selected region for convenience.
        let conn = e.db.lock();
        let mut cfg = load_config(&conn);
        if cfg.last_region.as_deref() != Some(region_code.as_str()) {
            cfg.last_region = Some(region_code);
            let _ = save_config(&conn, &cfg);
        }
        Ok(snap)
    })
    .await
}

#[tauri::command]
pub async fn atlas_search_species(
    query: String,
    first: Option<Vec<i64>>,
    state: State<'_, AtlasState>,
) -> Result<Vec<SpeciesInfo>, String> {
    blocking(&state, move |e| {
        Ok(species_ref::search(&e.db.lock(), &query, 30, &first.unwrap_or_default()))
    })
    .await
}

/// 这次选片拍到的一种鸟 / One species photographed in this cull.
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SessionSpecies {
    pub species: SpeciesInfo,
    pub photos: usize,
    /// 选片记录里的写法 / As written in the cull records.
    pub names: Vec<String>,
}

/// 这次选片拍到的鸟种，张数多的在前；鸟名库里查不到的不列，因为选中的名字会写进照片。
/// The species of this cull, most photographed first. Names the reference does not know are
/// left out, as the chosen name gets written to the photos.
#[tauri::command]
pub async fn superpicky_session_species(
    root: String,
    rels: Vec<String>,
    state: State<'_, AtlasState>,
) -> Result<Vec<SessionSpecies>, String> {
    blocking(&state, move |e| {
        let counted = crate::superpicky::species_counts(Path::new(&root), &rels);
        Ok(resolve_session_species(&e.db.lock(), counted))
    })
    .await
}

fn resolve_session_species(conn: &rusqlite::Connection, counted: Vec<crate::superpicky::SpeciesCount>) -> Vec<SessionSpecies> {
    let mut out: Vec<SessionSpecies> = Vec::new();
    for c in counted {
        let found = [&c.en, &c.cn].into_iter().find_map(|n| species_ref::class_id_for_name(conn, n));
        let Some(species) = found.and_then(|id| species_ref::species(conn, id)) else { continue };
        let names = [c.cn, c.en].into_iter().filter(|n| !n.is_empty());
        match out.iter_mut().find(|s| s.species.class_id == species.class_id) {
            Some(s) => {
                s.photos += c.photos;
                s.names.extend(names);
            }
            None => out.push(SessionSpecies { species, photos: c.photos, names: names.collect() }),
        }
    }
    out.sort_by(|a, b| b.photos.cmp(&a.photos).then(a.species.class_id.cmp(&b.species.class_id)));
    out
}

#[tauri::command]
pub async fn atlas_match_species_name(name: String, state: State<'_, AtlasState>) -> Result<Option<SpeciesInfo>, String> {
    blocking(&state, move |e| {
        let conn = e.db.lock();
        Ok(species_ref::class_id_for_name(&conn, &name).and_then(|cid| species_ref::species(&conn, cid)))
    })
    .await
}

#[tauri::command]
pub async fn atlas_ref_meta(state: State<'_, AtlasState>) -> Result<Vec<MetaEntry>, String> {
    blocking(&state, |e| {
        Ok(species_ref::ref_meta(&e.db.lock())
            .into_iter()
            .map(|(key, value)| MetaEntry { key, value })
            .collect())
    })
    .await
}

#[tauri::command]
pub async fn atlas_clear_thumb_cache(state: State<'_, AtlasState>) -> Result<u64, String> {
    blocking(&state, |e| e.thumbs.clear_cache()).await
}
