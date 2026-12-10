//! Tauri commands for the bird statistics page. All blocking catalog work runs
//! on `spawn_blocking`, so the UI thread never waits on the catalog mutex.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use rusqlite::Connection;
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};

use super::catalog::Catalog;
use super::confirm::{self, NewSpecies, PhotoBrief, RejectedSpecies, SpeciesDecision};
use super::geo::{Geo, Located};
use super::query::{self, LifeEntry, Overview, RegionStat, SpeciesCount, SpeciesDetail, YearStats};
use super::records::{self, RecordAction, SpeciesRecord};
use super::refdata::{self, SpeciesInfo};
use super::scan::{self, ScanProgress, ScanReport};
use super::thumbs::BirdThumbs;

const PROGRESS_INTERVAL: Duration = Duration::from_millis(100);
const SEARCH_LIMIT: usize = 30;

pub struct Engine {
    pub catalog: Arc<Catalog>,
    pub geo: Arc<Geo>,
    pub thumbs: Arc<BirdThumbs>,
}

/// `Err` when the catalog could not be opened: every command then reports it
/// instead of the app failing to start.
pub struct StatsState {
    pub engine: Result<Arc<Engine>, String>,
    pub scanning: AtomicBool,
    pub cancel: Arc<AtomicBool>,
}

impl StatsState {
    /// Opens `birdstats.sqlite` and the thumbnail cache under `data_dir`;
    /// `ref_path` is the bundled species reference (missing → empty names).
    pub fn open(data_dir: &Path, ref_path: &Path) -> StatsState {
        let engine = Catalog::open(&data_dir.join("birdstats.sqlite"), ref_path)
            .map(|cat| {
                let cat = Arc::new(cat);
                let geo = {
                    let conn = cat.conn.lock().unwrap_or_else(|e| e.into_inner());
                    Geo::load(&conn, "ref").unwrap_or_else(|e| {
                        eprintln!("stats: boundary data unavailable: {e}");
                        Geo::empty()
                    })
                };
                let thumbs = BirdThumbs::new(data_dir.join("birdthumbs"), Arc::clone(&cat));
                Arc::new(Engine { catalog: cat, geo: Arc::new(geo), thumbs })
            })
            .map_err(|e| {
                eprintln!("stats: catalog unavailable: {e}");
                "catalog_unavailable".to_string()
            });
        StatsState { engine, scanning: AtomicBool::new(false), cancel: Arc::new(AtomicBool::new(false)) }
    }

    fn engine(&self) -> Result<Arc<Engine>, String> {
        self.engine.clone()
    }
}

async fn blocking<T: Send + 'static>(
    state: &StatsState,
    f: impl FnOnce(&Engine) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let engine = state.engine()?;
    tauri::async_runtime::spawn_blocking(move || f(&engine)).await.map_err(|e| e.to_string())?
}

/// Resolves the `birdthumb` protocol request; 503 while the catalog is unavailable.
pub fn serve_thumb(
    app: &AppHandle,
    request: tauri::http::Request<Vec<u8>>,
    responder: tauri::UriSchemeResponder,
) {
    match app.try_state::<StatsState>().and_then(|s| s.engine.as_ref().ok().cloned()) {
        Some(engine) => engine.thumbs.handle(request, responder),
        None => responder.respond(
            tauri::http::Response::builder().status(503).body(Vec::new()).expect("static response"),
        ),
    }
}

// ---- roots ----

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RootInfo {
    pub path: String,
    pub last_scan_at: Option<String>,
    pub online: bool,
}

/// A root must be an existing directory; returned canonicalized.
pub fn validate_root(path: &str) -> Result<PathBuf, String> {
    let canon = std::fs::canonicalize(path).map_err(|e| format!("{path}: {e}"))?;
    if !canon.is_dir() {
        return Err(format!("{}: not a folder", canon.display()));
    }
    Ok(canon)
}

/// Roots whose `last_scan_at` should be set: those that were online, and only
/// when the scan ran to completion (a cancelled or truncated scan proves nothing).
pub fn roots_to_stamp(roots: &[PathBuf], report: &ScanReport, incomplete: bool) -> Vec<PathBuf> {
    if incomplete {
        return Vec::new();
    }
    roots
        .iter()
        .filter(|r| !report.offline_roots.iter().any(|o| o.as_str() == r.to_string_lossy()))
        .cloned()
        .collect()
}

fn stored_roots(cat: &Catalog) -> Result<Vec<(String, Option<String>)>, String> {
    let conn = cat.conn.lock().unwrap_or_else(|e| e.into_inner());
    let mut stmt = conn.prepare("SELECT path, last_scan_at FROM root ORDER BY id").map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?)))
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    Ok(rows)
}

/// Country / state of a map point, English names; all `None` when unknown.
#[derive(Serialize, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PointPlace {
    pub country_code: Option<String>,
    pub country: Option<String>,
    pub state: Option<String>,
}

fn place_from_located(conn: &Connection, loc: &Located) -> PointPlace {
    let name = |code: &Option<String>| code.as_deref().and_then(|c| refdata::region_name(conn, c)).map(|(en, _)| en);
    PointPlace { country_code: loc.country.clone(), country: name(&loc.country), state: name(&loc.region) }
}

fn point_place(geo: &Geo, conn: &Connection, lat: f64, lon: f64) -> PointPlace {
    place_from_located(conn, &geo.locate(lat, lon))
}

/// Offline reverse geocode for the place editor; empty result when the
/// statistics catalog is unavailable.
#[tauri::command]
pub async fn locate_point(lat: f64, lon: f64, state: State<'_, StatsState>) -> Result<PointPlace, String> {
    if state.engine.is_err() {
        return Ok(PointPlace::default());
    }
    blocking(&state, move |e| {
        let conn = e.catalog.conn.lock().unwrap_or_else(|x| x.into_inner());
        Ok(point_place(&e.geo, &conn, lat, lon))
    })
    .await
}

#[tauri::command]
pub async fn stats_roots(state: State<'_, StatsState>) -> Result<Vec<RootInfo>, String> {
    blocking(&state, |e| {
        e.thumbs.warm_once();
        Ok(stored_roots(&e.catalog)?
            .into_iter()
            .map(|(path, last_scan_at)| {
                let online = Path::new(&path).is_dir();
                RootInfo { path, last_scan_at, online }
            })
            .collect())
    })
    .await
}

#[tauri::command]
pub async fn stats_add_root(path: String, state: State<'_, StatsState>) -> Result<(), String> {
    blocking(&state, move |e| {
        let canon = validate_root(&path)?;
        let conn = e.catalog.conn.lock().unwrap_or_else(|e| e.into_inner());
        conn.execute(
            "INSERT OR IGNORE INTO root(path, added_at) VALUES (?1, strftime('%Y-%m-%dT%H:%M:%SZ','now'))",
            [canon.to_string_lossy().as_ref()],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn stats_remove_root(path: String, state: State<'_, StatsState>) -> Result<(), String> {
    blocking(&state, move |e| {
        let conn = e.catalog.conn.lock().unwrap_or_else(|e| e.into_inner());
        conn.execute("DELETE FROM root WHERE path = ?1", [&path]).map_err(|e| e.to_string())?;
        Ok(())
    })
    .await
}

// ---- scan ----

struct ScanGuard<'a>(&'a AtomicBool);
impl Drop for ScanGuard<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

#[tauri::command]
pub async fn stats_scan(app: AppHandle, state: State<'_, StatsState>) -> Result<ScanReport, String> {
    let engine = state.engine()?;
    if state.scanning.swap(true, Ordering::SeqCst) {
        return Err("busy".into());
    }
    let _guard = ScanGuard(&state.scanning);
    state.cancel.store(false, Ordering::SeqCst);
    let cancel = Arc::clone(&state.cancel);
    tauri::async_runtime::spawn_blocking(move || {
        let roots: Vec<PathBuf> = stored_roots(&engine.catalog)?.into_iter().map(|(p, _)| PathBuf::from(p)).collect();
        let mut last = Instant::now() - PROGRESS_INTERVAL;
        let mut last_phase = "";
        let mut on_progress = |p: ScanProgress| {
            if p.phase != last_phase || last.elapsed() >= PROGRESS_INTERVAL {
                last_phase = p.phase;
                last = Instant::now();
                let _ = app.emit("stats-scan-progress", p);
            }
        };
        let report = scan::scan(&engine.catalog, &engine.geo, &roots, &cancel, &mut on_progress);
        let stamp = roots_to_stamp(&roots, &report, cancel.load(Ordering::SeqCst) || report.truncated);
        let conn = engine.catalog.conn.lock().unwrap_or_else(|e| e.into_inner());
        for r in stamp {
            let _ = conn.execute(
                "UPDATE root SET last_scan_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE path = ?1",
                [r.to_string_lossy().as_ref()],
            );
        }
        Ok(report)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn stats_scan_status(state: State<'_, StatsState>) -> bool {
    state.scanning.load(Ordering::SeqCst)
}

#[tauri::command]
pub fn stats_scan_cancel(state: State<'_, StatsState>) {
    state.cancel.store(true, Ordering::SeqCst);
}

// ---- queries ----

#[tauri::command]
pub async fn stats_overview(today_year: i32, state: State<'_, StatsState>) -> Result<Overview, String> {
    blocking(&state, move |e| Ok(query::overview(&e.catalog, today_year))).await
}

#[tauri::command]
pub async fn stats_life_list(state: State<'_, StatsState>) -> Result<Vec<LifeEntry>, String> {
    blocking(&state, |e| Ok(query::life_list(&e.catalog))).await
}

#[tauri::command]
pub async fn stats_years(state: State<'_, StatsState>) -> Result<Vec<i32>, String> {
    blocking(&state, |e| Ok(query::years(&e.catalog))).await
}

#[tauri::command]
pub async fn stats_year(year: i32, state: State<'_, StatsState>) -> Result<YearStats, String> {
    blocking(&state, move |e| Ok(query::year_stats(&e.catalog, year))).await
}

#[tauri::command]
pub async fn stats_regions(parent: Option<String>, state: State<'_, StatsState>) -> Result<Vec<RegionStat>, String> {
    blocking(&state, move |e| Ok(query::regions(&e.catalog, parent.as_deref()))).await
}

#[tauri::command]
pub async fn stats_region_species(
    code: Option<String>,
    parent: Option<String>,
    state: State<'_, StatsState>,
) -> Result<Vec<SpeciesCount>, String> {
    blocking(&state, move |e| Ok(query::region_species(&e.catalog, code.as_deref(), parent.as_deref()))).await
}

#[tauri::command]
pub async fn stats_species(class_id: i64, state: State<'_, StatsState>) -> Result<Option<SpeciesDetail>, String> {
    blocking(&state, move |e| Ok(query::species_detail(&e.catalog, class_id))).await
}

#[tauri::command]
pub async fn stats_species_records(class_id: i64, state: State<'_, StatsState>) -> Result<Vec<SpeciesRecord>, String> {
    blocking(&state, move |e| Ok(records::species_records(&e.catalog, class_id))).await
}

#[tauri::command]
pub async fn stats_record_photos(
    class_id: i64,
    day: String,
    place: String,
    state: State<'_, StatsState>,
) -> Result<Vec<PhotoBrief>, String> {
    blocking(&state, move |e| Ok(records::record_photos(&e.catalog, class_id, &day, &place))).await
}

#[tauri::command]
pub async fn stats_override_record(
    class_id: i64,
    day: String,
    place: String,
    action: RecordAction,
    state: State<'_, StatsState>,
) -> Result<usize, String> {
    blocking(&state, move |e| {
        records::override_record(&e.catalog, class_id, &day, &place, &action).map_err(|e| e.code())
    })
    .await
}

// ---- species decisions ----

#[tauri::command]
pub async fn stats_new_species(state: State<'_, StatsState>) -> Result<Vec<NewSpecies>, String> {
    blocking(&state, |e| Ok(confirm::new_species(&e.catalog))).await
}

#[tauri::command]
pub async fn stats_new_species_photos(sp_key: String, state: State<'_, StatsState>) -> Result<Vec<PhotoBrief>, String> {
    blocking(&state, move |e| Ok(confirm::new_species_photos(&e.catalog, &sp_key))).await
}

#[tauri::command]
pub async fn stats_decide_species(
    sp_key: String,
    decision: SpeciesDecision,
    state: State<'_, StatsState>,
) -> Result<usize, String> {
    blocking(&state, move |e| confirm::decide_species(&e.catalog, &sp_key, &decision).map_err(|e| e.code())).await
}

#[tauri::command]
pub async fn stats_unreject(sp_key: String, state: State<'_, StatsState>) -> Result<(), String> {
    blocking(&state, move |e| confirm::unreject(&e.catalog, &sp_key).map_err(|e| e.code())).await
}

#[tauri::command]
pub async fn stats_undo_species(class_id: i64, state: State<'_, StatsState>) -> Result<usize, String> {
    blocking(&state, move |e| confirm::undo_species(&e.catalog, class_id).map_err(|e| e.code())).await
}

#[tauri::command]
pub async fn stats_rejected_species(state: State<'_, StatsState>) -> Result<Vec<RejectedSpecies>, String> {
    blocking(&state, |e| Ok(confirm::rejected_species(&e.catalog))).await
}

#[tauri::command]
pub async fn stats_unidentified_count(state: State<'_, StatsState>) -> Result<usize, String> {
    blocking(&state, |e| Ok(confirm::unidentified_count(&e.catalog))).await
}

// ---- reference data ----

#[tauri::command]
pub async fn stats_species_info(class_ids: Vec<i64>, state: State<'_, StatsState>) -> Result<Vec<SpeciesInfo>, String> {
    blocking(&state, move |e| {
        let conn = e.catalog.conn.lock().unwrap_or_else(|e| e.into_inner());
        Ok(class_ids.into_iter().filter_map(|id| refdata::species(&conn, id)).collect())
    })
    .await
}

#[tauri::command]
pub async fn stats_search_species(q: String, state: State<'_, StatsState>) -> Result<Vec<SpeciesInfo>, String> {
    blocking(&state, move |e| {
        let conn = e.catalog.conn.lock().unwrap_or_else(|e| e.into_inner());
        Ok(refdata::search(&conn, &q, SEARCH_LIMIT))
    })
    .await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RegionName {
    pub code: String,
    pub name_en: String,
    pub name_zh: String,
}

#[tauri::command]
pub async fn stats_region_names(codes: Vec<String>, state: State<'_, StatsState>) -> Result<Vec<RegionName>, String> {
    blocking(&state, move |e| {
        let conn = e.catalog.conn.lock().unwrap_or_else(|e| e.into_inner());
        Ok(codes
            .into_iter()
            .map(|code| match refdata::region_name(&conn, &code) {
                Some((name_en, name_zh)) => RegionName { code, name_en, name_zh },
                None => RegionName { name_en: code.clone(), name_zh: code.clone(), code },
            })
            .collect())
    })
    .await
}

// ---- thumbnails ----

/// An empty list means nothing is wanted.
#[tauri::command]
pub fn stats_thumbs_wanted(photo_ids: Vec<i64>, state: State<'_, StatsState>) -> Result<(), String> {
    state.engine()?.thumbs.set_wanted(photo_ids);
    Ok(())
}

#[tauri::command]
pub async fn stats_clear_thumb_cache(state: State<'_, StatsState>) -> Result<u64, String> {
    blocking(&state, |e| e.thumbs.clear_cache().map_err(|e| e.to_string())).await
}

#[derive(Serialize)]
pub struct MetaEntry {
    pub key: String,
    pub value: String,
}

/// Attribution and licence lines of the bundled reference data (`ref.meta`).
#[tauri::command]
pub async fn stats_ref_meta(state: State<'_, StatsState>) -> Result<Vec<MetaEntry>, String> {
    blocking(&state, |e| {
        let conn = e.catalog.conn.lock().unwrap_or_else(|e| e.into_inner());
        let mut st = conn.prepare("SELECT key, value FROM ref.meta ORDER BY key").map_err(|e| e.to_string())?;
        let rows = st
            .query_map([], |r| Ok(MetaEntry { key: r.get(0)?, value: r.get::<_, Option<String>>(1)?.unwrap_or_default() }))
            .map_err(|e| e.to_string())?;
        Ok(rows.flatten().collect())
    })
    .await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PhotoLocation {
    pub folder: String,
    pub file_name: String,
}

#[tauri::command]
pub async fn stats_photo_location(
    photo_id: i64,
    state: State<'_, StatsState>,
) -> Result<Option<PhotoLocation>, String> {
    blocking(&state, move |e| {
        Ok(e.thumbs.resolve_path(photo_id).and_then(|p| {
            Some(PhotoLocation {
                folder: p.parent()?.to_string_lossy().into_owned(),
                file_name: p.file_name()?.to_string_lossy().into_owned(),
            })
        }))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn confirm_error_codes_are_stable() {
        use super::confirm::ConfirmError;
        assert_eq!(ConfirmError::Unmatched(3).code(), "unmatched:3");
        assert_eq!(ConfirmError::UnknownSpecies(9).code(), "unknown_species:9");
        assert_eq!(ConfirmError::BadKey("x".into()).code(), "bad_key");
    }

    #[test]
    fn validate_root_accepts_dirs_only() {
        let dir = std::env::temp_dir().join(format!("bv-stats-root-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("a.txt");
        std::fs::write(&file, b"x").unwrap();
        assert_eq!(validate_root(dir.to_str().unwrap()).unwrap(), std::fs::canonicalize(&dir).unwrap());
        assert!(validate_root(file.to_str().unwrap()).is_err());
        assert!(validate_root(dir.join("missing").to_str().unwrap()).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn stamps_online_roots_of_a_completed_scan_only() {
        let roots = vec![PathBuf::from("/a"), PathBuf::from("/b")];
        let report = ScanReport { offline_roots: vec!["/b".into()], ..Default::default() };
        assert_eq!(roots_to_stamp(&roots, &report, false), vec![PathBuf::from("/a")]);
        assert!(roots_to_stamp(&roots, &report, true).is_empty());
        // truncated scans are passed as incomplete by stats_scan
        let truncated = ScanReport { truncated: true, ..Default::default() };
        assert!(roots_to_stamp(&roots, &report, truncated.truncated).is_empty());
    }

    #[test]
    fn locate_point_fixture() {
        let conn = refdata::test_conn();
        let geo = Geo::load(&conn, "ref").unwrap();
        assert_eq!(point_place(&geo, &conn, f64::NAN, 0.0), PointPlace::default());
        let loc = Located { country: Some("AU".into()), region: Some("AU-NSW".into()) };
        let p = place_from_located(&conn, &loc);
        assert_eq!(p.country_code.as_deref(), Some("AU"));
        assert_eq!(p.country.as_deref(), Some("Australia"));
        assert_eq!(p.state.as_deref(), Some("New South Wales"));
    }
}
