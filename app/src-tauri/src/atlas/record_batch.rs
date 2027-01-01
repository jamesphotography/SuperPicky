//! 把选片结果批量收录到生命之树（记录版）：先列清单给用户核对，再逐张收录，可以整批撤销。
//! 原片和 `report.db` 只读。
//!
//! Records the birds of past culls in the Tree of Life (record-only): a list to check first, then
//! one record per photo, and the whole batch can be undone. Originals and `report.db` are only read.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};

use crate::geo::Geo;
use crate::scanner;
use crate::species_ref::{SpeciesInfo, class_id_for_name, species};
use crate::superpicky::{self, SuperPickyRecord};

use super::db::{AtlasDb, normalize_exif_datetime};
use super::record_import::{AddFieldRecordRequest, add_record, delete_field_record};

/// 批量收录的记录在 `field_record.source` 里的写法 / `field_record.source` of batch records.
pub const SOURCE: &str = "culling_batch";
/// 低于它的识别结果先让用户核对，与核对窗的 80% 一致 / Below this a species is for the user to check.
const SURE: f64 = 80.0;
/// 年 / 月 / 日 / 星级 / 鸟种 / 连拍，再留几层 / Year, month, day, stars, species, burst, and some to spare.
const MAX_DEPTH: usize = 10;

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct RecordCandidate {
    pub photo_path: String,
    pub file_name: String,
    pub species: SpeciesInfo,
    /// 0–1；人工确认过的是 1 / 0–1; 1 when set by hand.
    pub confidence: Option<f64>,
    pub rating: i32,
    pub shot_at: Option<String>,
    pub country: Option<String>,
    pub region: Option<String>,
    pub is_flying: bool,
    /// 这次选片里这种鸟有几张 / Photos of this species in the same cull.
    pub photos: usize,
    pub already_recorded: bool,
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct RecordPlan {
    /// 读到了几个选片文件夹 / Culled folders read.
    pub folders: usize,
    pub items: Vec<RecordCandidate>,
    /// 已经点亮的鸟种 / Species lit already.
    pub lit_class_ids: Vec<i64>,
    /// 有鸟但没有列出的照片：没有鸟种，或鸟名查不到；直接选中的照片还包括没有选片记录的。
    /// Photos left out for want of a known species and, for chosen photos, of a culling record.
    pub skipped_photos: usize,
    pub unknown_names: Vec<String>,
    /// 读不出来的选片记录 / Culling records that could not be read.
    pub unreadable: Vec<String>,
}

/// 从哪里收：整个文件夹（每次选片每种鸟挑最好的一张），或用户选中的照片（全部列出）。
/// What to record from: a folder, taking the best photo per species and cull, or chosen photos, all of them.
pub enum Source {
    Folder(PathBuf),
    Photos(Vec<PathBuf>),
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct BatchRecordItem {
    pub photo_path: String,
    pub class_id: i64,
    pub country: Option<String>,
    pub region: Option<String>,
    #[serde(default)]
    pub is_flying: bool,
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct BatchRecordResult {
    pub batch_id: String,
    pub recorded: usize,
    pub already_existed: usize,
    pub new_species: usize,
    pub cancelled: bool,
    pub errors: Vec<String>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct BatchProgress {
    pub done: usize,
    pub total: usize,
}

/// 可以收录的原片：成品图（TIFF、PNG）不是选过的那张。
/// Photos that can be recorded; a finished TIFF or PNG is not the photo that was culled.
fn is_photo(path: &Path) -> bool {
    let ext = path.extension().map(|e| e.to_string_lossy().to_ascii_lowercase()).unwrap_or_default();
    scanner::is_image_ext(&ext) && !scanner::is_finished_path(path)
}

/// 收录时 RAW 优先于同名 JPEG / A RAW goes before the JPEG of the same name.
fn is_jpeg(path: &Path) -> bool {
    path.extension().is_some_and(|e| e.eq_ignore_ascii_case("jpg") || e.eq_ignore_ascii_case("jpeg"))
}

fn photos_under(root: &Path, live: &dyn Fn() -> bool) -> Option<Vec<PathBuf>> {
    let walk = walkdir::WalkDir::new(root)
        .max_depth(MAX_DEPTH)
        .sort_by_file_name()
        .into_iter()
        .filter_entry(|e| e.depth() == 0 || !e.file_name().to_string_lossy().starts_with('.'));
    let mut out = Vec::new();
    for entry in walk {
        if !live() {
            return None;
        }
        // 没有权限的子文件夹跳过，其余照常 / A subfolder that cannot be opened is skipped.
        let Ok(entry) = entry else { continue };
        if entry.file_type().is_file() && is_photo(entry.path()) {
            out.push(entry.into_path());
        }
    }
    Some(out)
}

struct Found {
    path: PathBuf,
    record: SuperPickyRecord,
    class_id: i64,
}

impl Found {
    fn sure(&self) -> bool {
        self.record.species_locked || self.record.species_conf.is_none_or(|c| c >= SURE)
    }

    /// 挑最好的一张：先要识别有把握，再比星级、综合分、锐度。
    /// The best photo: a sure identification first, then stars, overall score and sharpness.
    fn better_than(&self, other: &Found) -> bool {
        let num = |v: Option<f64>| v.unwrap_or(f64::NEG_INFINITY);
        let key = |f: &Found| (f.sure(), f.record.rating);
        key(self)
            .cmp(&key(other))
            .then(num(self.record.overall_score).total_cmp(&num(other.record.overall_score)))
            .then(num(self.record.adj_sharpness).total_cmp(&num(other.record.adj_sharpness)))
            .is_gt()
    }
}

/// 列出可以收录的照片，不读照片文件本身。`live` 返回 false 即停下，结果为 `None`。
/// Lists what can be recorded without opening any photo; `None` once `live` says to stop.
pub fn plan_records(db: &AtlasDb, geo: &Geo, source: Source, live: &dyn Fn() -> bool) -> Result<Option<RecordPlan>, String> {
    let (root, paths, chosen) = match source {
        Source::Folder(root) => {
            if !root.is_dir() {
                return Err(format!("{}: file not found", root.display()));
            }
            let Some(paths) = photos_under(&root, live) else { return Ok(None) };
            (root, paths, false)
        }
        Source::Photos(paths) => {
            let root = paths.first().and_then(|p| p.parent()).map(Path::to_path_buf).unwrap_or_default();
            (root, paths.into_iter().filter(|p| is_photo(p)).collect::<Vec<_>>(), true)
        }
    };
    let rels: Vec<String> = paths.iter().map(|p| p.to_string_lossy().into_owned()).collect();
    let Some(read) = superpicky::load_for_folder(&root, &rels).filter(|_| live()) else {
        return Ok(live().then(|| RecordPlan { skipped_photos: if chosen { paths.len() } else { 0 }, ..Default::default() }));
    };

    let conn = db.lock();
    let mut ids: HashMap<String, Option<i64>> = HashMap::new();
    let mut unknown: HashSet<String> = HashSet::new();
    let mut folders = HashSet::new();
    let mut skipped = 0;
    // 同一次选片里同名的只留一张 / One file per name and cull.
    let mut photos: HashMap<(u32, String), Found> = HashMap::new();
    for (path, record) in paths.into_iter().zip(read.records) {
        let Some(record) = record else {
            skipped += usize::from(chosen);
            continue;
        };
        folders.insert(record.batch);
        if !record.has_bird {
            skipped += usize::from(chosen);
            continue;
        }
        let names = [&record.species_en, &record.species_cn];
        let class_id = names.into_iter().flatten().find_map(|n| {
            *ids.entry(n.clone()).or_insert_with(|| class_id_for_name(&conn, n))
        });
        let Some(class_id) = class_id else {
            skipped += 1;
            unknown.extend(record.species_cn.clone().or(record.species_en.clone()));
            continue;
        };
        let stem = path.file_stem().map(|s| s.to_string_lossy().to_lowercase()).unwrap_or_default();
        let found = Found { path, record, class_id };
        match photos.entry((found.record.batch, stem)) {
            std::collections::hash_map::Entry::Vacant(v) => {
                v.insert(found);
            }
            std::collections::hash_map::Entry::Occupied(mut o) => {
                if is_jpeg(&o.get().path) && !is_jpeg(&found.path) {
                    o.insert(found);
                }
            }
        }
    }

    let mut counts: HashMap<(u32, i64), usize> = HashMap::new();
    for f in photos.values() {
        *counts.entry((f.record.batch, f.class_id)).or_default() += 1;
    }
    let mut picked: Vec<Found> = photos.into_values().collect();
    // 先排好顺序，分不出高下时每次挑到的都是同一张 / Ordered first, so a tie always picks the same photo.
    picked.sort_by(|a, b| a.path.cmp(&b.path));
    if !chosen {
        let mut best: HashMap<(u32, i64), Found> = HashMap::new();
        for f in picked {
            let key = (f.record.batch, f.class_id);
            if best.get(&key).is_none_or(|b| f.better_than(b)) {
                best.insert(key, f);
            }
        }
        picked = best.into_values().collect();
    }

    let seen = Seen::load(&conn)?;
    let mut items: Vec<RecordCandidate> = picked
        .into_iter()
        .filter_map(|f| {
            let species = species(&conn, f.class_id)?;
            let file_name = f.path.file_name()?.to_string_lossy().into_owned();
            let shot_at = f.record.taken.as_deref().and_then(normalize_exif_datetime);
            let place = f.record.gps.map(|(lat, lon)| geo.locate(lat, lon)).unwrap_or_default();
            Some(RecordCandidate {
                already_recorded: seen.has(f.class_id, &file_name, shot_at.as_deref(), chosen),
                confidence: if f.record.species_locked {
                    Some(1.0)
                } else {
                    f.record.species_conf.map(|c| (c / 100.0).clamp(0.0, 1.0))
                },
                rating: f.record.rating,
                is_flying: f.record.is_flying,
                photos: counts[&(f.record.batch, f.class_id)],
                photo_path: f.path.to_string_lossy().into_owned(),
                country: place.country,
                region: place.region,
                file_name,
                species,
                shot_at,
            })
        })
        .collect();
    // 还没点亮的在前，同一种鸟排在一起 / Species not lit yet first, each species together.
    items.sort_by(|a, b| {
        let key = |c: &RecordCandidate| (c.already_recorded, seen.lit.contains(&c.species.class_id), c.species.class_id);
        key(a).cmp(&key(b)).then_with(|| b.shot_at.cmp(&a.shot_at)).then_with(|| a.photo_path.cmp(&b.photo_path))
    });
    let mut unknown_names: Vec<String> = unknown.into_iter().collect();
    unknown_names.sort();
    let mut lit_class_ids: Vec<i64> = seen.lit.into_iter().collect();
    lit_class_ids.sort_unstable();
    Ok(Some(RecordPlan {
        folders: folders.len(),
        items,
        lit_class_ids,
        skipped_photos: skipped,
        unknown_names,
        unreadable: read.unreadable,
    }))
}

/// 图鉴里已有的 / What the atlas holds already.
struct Seen {
    lit: HashSet<i64>,
    days: HashSet<(i64, String)>,
    files: HashMap<(i64, String), Vec<Option<String>>>,
}

fn day_of(shot_at: Option<&str>) -> Option<String> {
    shot_at.and_then(|s| s.get(..10)).map(str::to_string)
}

impl Seen {
    fn load(conn: &Connection) -> Result<Seen, String> {
        let mut seen = Seen { lit: HashSet::new(), days: HashSet::new(), files: HashMap::new() };
        let mut stmt = conn
            .prepare(
                "SELECT class_id, shot_at, source_filename FROM field_record
                 UNION ALL SELECT class_id, shot_at, NULL FROM artwork",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, Option<String>>(1)?, r.get::<_, Option<String>>(2)?)))
            .map_err(|e| e.to_string())?;
        for row in rows {
            let (id, shot_at, file) = row.map_err(|e| e.to_string())?;
            let day = day_of(shot_at.as_deref());
            seen.lit.insert(id);
            if let Some(file) = file {
                seen.files.entry((id, file.to_lowercase())).or_default().push(day.clone());
            }
            seen.days.extend(day.map(|d| (id, d)));
        }
        Ok(seen)
    }

    /// 直接选中的照片只看这张收过没有；整个文件夹还看这种鸟这一天有没有。
    /// Chosen photos count as recorded one by one; for a folder, the same species on the same day will do.
    fn has(&self, id: i64, file_name: &str, shot_at: Option<&str>, chosen: bool) -> bool {
        let day = day_of(shot_at);
        let same_file = self
            .files
            .get(&(id, file_name.to_lowercase()))
            .is_some_and(|days| days.iter().any(|d| d.is_none() || day.is_none() || *d == day));
        same_file || (!chosen && day.is_some_and(|d| self.days.contains(&(id, d))))
    }
}

/// 逐张收录；一张出错不影响其余。`on_progress` 返回 false 即停下，已收录的保留。
/// Records one by one, an error stopping none of the others. Once `on_progress` returns false it
/// stops, keeping what is done.
pub fn commit_records(
    db: &AtlasDb,
    geo: &Geo,
    items: Vec<BatchRecordItem>,
    on_progress: &dyn Fn(BatchProgress) -> bool,
) -> BatchRecordResult {
    let total = items.len();
    let mut out = BatchRecordResult { batch_id: new_batch_id(), ..Default::default() };
    for (done, item) in items.into_iter().enumerate() {
        if !on_progress(BatchProgress { done, total }) {
            out.cancelled = true;
            return out;
        }
        let request = AddFieldRecordRequest {
            photo_path: item.photo_path,
            class_id: item.class_id,
            bird_bbox: None,
            shot_at: None,
            country: item.country,
            region: item.region,
            place_note: None,
            is_flying: item.is_flying,
        };
        match add_record(db, geo, request, Some(&out.batch_id)) {
            Ok(r) if r.already_existed => out.already_existed += 1,
            Ok(r) => {
                out.recorded += 1;
                out.new_species += usize::from(r.lit_new_species);
            }
            Err(e) => out.errors.push(e),
        }
    }
    on_progress(BatchProgress { done: total, total });
    out
}

fn new_batch_id() -> String {
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default();
    format!("{:x}", now.as_nanos())
}

/// 一次批量收录还留着的部分 / What is left of one batch.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RecordBatch {
    pub batch_id: String,
    pub recorded_at: String,
    pub records: usize,
    pub species: usize,
    /// 这些照片共同所在的文件夹 / The folder all of its photos are in.
    pub folder: Option<String>,
}

/// 以前的批量收录，最近的在前 / Past batches, latest first.
pub fn list_batches(db: &AtlasDb) -> Result<Vec<RecordBatch>, String> {
    let conn = db.lock();
    let mut stmt = conn
        .prepare(
            "SELECT external_id, recorded_at, class_id, source_folder FROM field_record
             WHERE source = ?1 AND external_id IS NOT NULL ORDER BY recorded_at, id",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([SOURCE], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, i64>(2)?, r.get::<_, Option<String>>(3)?))
        })
        .map_err(|e| e.to_string())?;
    let mut out: Vec<(RecordBatch, HashSet<i64>, Option<PathBuf>)> = Vec::new();
    for row in rows {
        let (id, recorded_at, class_id, folder) = row.map_err(|e| e.to_string())?;
        let folder = folder.map(PathBuf::from);
        let at = out.iter().position(|(b, ..)| b.batch_id == id).unwrap_or_else(|| {
            let batch = RecordBatch { batch_id: id, recorded_at, records: 0, species: 0, folder: None };
            out.push((batch, HashSet::new(), folder.clone()));
            out.len() - 1
        });
        let (batch, species, common) = &mut out[at];
        batch.records += 1;
        species.insert(class_id);
        *common = common.take().zip(folder).and_then(|(a, b)| common_folder(&a, &b));
    }
    Ok(out
        .into_iter()
        .rev()
        .map(|(batch, species, folder)| RecordBatch {
            species: species.len(),
            folder: folder.map(|f| f.to_string_lossy().into_owned()),
            ..batch
        })
        .collect())
}

/// 只剩根目录时等于没有 / Sharing only the root counts as nothing.
fn common_folder(a: &Path, b: &Path) -> Option<PathBuf> {
    a.ancestors().find(|dir| b.starts_with(dir)).filter(|dir| dir.parent().is_some()).map(Path::to_path_buf)
}

/// 撤销一批：只删这一批加进去的记录和缩略图 / Undoes a batch: only the records it added, with their thumbnails.
pub fn undo_batch(db: &AtlasDb, batch_id: &str) -> Result<usize, String> {
    let ids: Vec<i64> = {
        let conn = db.lock();
        let mut stmt = conn
            .prepare("SELECT id FROM field_record WHERE source = ?1 AND external_id = ?2")
            .map_err(|e| e.to_string())?;
        let rows = stmt.query_map(params![SOURCE, batch_id], |r| r.get(0)).map_err(|e| e.to_string())?;
        rows.collect::<Result<_, _>>().map_err(|e| e.to_string())?
    };
    for id in &ids {
        delete_field_record(db, *id)?;
    }
    Ok(ids.len())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testutil::TempDir;
    use std::fs;

    fn jpeg(path: &Path) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        let px = vec![90u8; 64 * 48 * 3];
        let img = turbojpeg::Image { pixels: px.as_slice(), width: 64, pitch: 64 * 3, height: 48, format: turbojpeg::PixelFormat::RGB };
        fs::write(path, turbojpeg::Compressor::new().unwrap().compress_to_vec(img).unwrap()).unwrap();
    }

    /// 文件名、鸟种、星级、把握、综合分、锁定 / Name, species, stars, confidence, score, locked.
    type Row<'a> = (&'a str, &'a str, i32, f64, Option<f64>, bool);

    fn culled(day: &Path, date: &str, rows: &[Row]) {
        fs::create_dir_all(day.join(".superpicky")).unwrap();
        let conn = Connection::open(day.join(".superpicky").join("report.db")).unwrap();
        conn.execute_batch(
            "CREATE TABLE photos (filename TEXT NOT NULL UNIQUE, has_bird INTEGER, rating INTEGER, bird_species_en TEXT,
               birdid_confidence REAL, overall_score REAL, species_locked INTEGER, date_time_original TEXT);",
        )
        .unwrap();
        for (name, en, rating, conf, score, locked) in rows {
            conn.execute(
                "INSERT INTO photos VALUES (?1, 1, ?2, ?3, ?4, ?5, ?6, ?7)",
                params![name, rating, en, conf, score, locked, date],
            )
            .unwrap();
        }
    }

    fn plan(db: &AtlasDb, source: Source) -> RecordPlan {
        plan_records(db, &Geo::empty(), source, &|| true).unwrap().unwrap()
    }

    fn names(p: &RecordPlan) -> Vec<&str> {
        p.items.iter().map(|i| i.file_name.as_str()).collect()
    }

    fn commit(db: &AtlasDb, p: &RecordPlan) -> BatchRecordResult {
        commit_records(db, &Geo::empty(), items(p), &|_| true)
    }

    fn items(p: &RecordPlan) -> Vec<BatchRecordItem> {
        p.items
            .iter()
            .map(|i| BatchRecordItem {
                photo_path: i.photo_path.clone(),
                class_id: i.species.class_id,
                country: None,
                region: None,
                is_flying: false,
            })
            .collect()
    }

    const GALAH: &str = "Musk Lorikeet";
    const KOOKA: &str = "Laughing Kookaburra";

    /// 两天：第一天两种鸟，第二天一种 / Two days: two species on the first, one on the second.
    fn year(dir: &Path) {
        let one = dir.join("2026-10-01");
        culled(
            &one,
            "2026:10:01 08:00:00",
            &[
                ("A", GALAH, 2, 95.0, Some(70.0), false),
                ("B", GALAH, 3, 95.0, Some(60.0), false),
                ("C", GALAH, 3, 95.0, Some(80.0), false),
                ("D", GALAH, 3, 40.0, Some(99.0), false),
                ("E", KOOKA, 1, 50.0, None, false),
                ("F", "No Such Bird", 3, 99.0, None, false),
                ("GONE", "Sacred Kingfisher", 3, 99.0, None, false),
            ],
        );
        for n in ["A", "B", "D", "E", "F"] {
            jpeg(&one.join("3星").join(format!("{n}.jpg")));
        }
        jpeg(&one.join("3星").join("burst_001").join("C.jpg"));
        let two = dir.join("10").join("2026-10-02");
        culled(&two, "2026:10:02 08:00:00", &[("A", GALAH, 1, 20.0, None, true)]);
        jpeg(&two.join("A.jpg"));
    }

    #[test]
    fn a_folder_gives_the_best_photo_of_each_species_and_cull() {
        let dir = TempDir::new("atlas-batch-plan");
        year(dir.path());
        let db = AtlasDb::open_test(dir.path().join("records"));

        let p = plan(&db, Source::Folder(dir.path().to_path_buf()));

        // C 胜 B 靠综合分；D 分最高但没把握；两天各一张 / C beats B on score; D is unsure; one per day.
        assert_eq!(names(&p), ["E.jpg", "A.jpg", "C.jpg"]);
        assert_eq!(p.folders, 2);
        assert_eq!(p.items[2].photos, 4);
        assert_eq!(p.items[0].confidence, Some(0.5));
        assert_eq!(p.items[1].confidence, Some(1.0), "set by hand");
        assert_eq!(p.unknown_names, ["No Such Bird"]);
        assert_eq!(p.skipped_photos, 1);
        assert!(p.items.iter().all(|i| !i.already_recorded));
    }

    #[test]
    fn chosen_photos_are_all_listed() {
        let dir = TempDir::new("atlas-batch-chosen");
        year(dir.path());
        let db = AtlasDb::open_test(dir.path().join("records"));
        let at = |n: &str| dir.path().join("2026-10-01").join("3星").join(n);
        let other = dir.path().join("none").join("X.jpg");
        jpeg(&other);

        let p = plan(&db, Source::Photos(vec![at("A.jpg"), at("B.jpg"), at("F.jpg"), other]));

        assert_eq!(names(&p), ["A.jpg", "B.jpg"]);
        assert_eq!(p.skipped_photos, 2);
    }

    #[test]
    fn a_raw_goes_before_its_jpeg() {
        let dir = TempDir::new("atlas-batch-raw");
        culled(dir.path(), "2026:10:01 08:00:00", &[("A", GALAH, 3, 95.0, None, false)]);
        for n in ["A.JPG", "A.NEF", "A_DxO.dng", "A.tif"] {
            jpeg(&dir.path().join(n));
        }
        let db = AtlasDb::open_test(dir.path().join("records"));
        assert_eq!(names(&plan(&db, Source::Folder(dir.path().to_path_buf()))), ["A.NEF"]);
    }

    #[test]
    fn recording_twice_adds_nothing_and_undo_removes_only_its_own_batch() {
        let dir = TempDir::new("atlas-batch-commit");
        year(dir.path());
        let report = dir.path().join("2026-10-01").join(".superpicky").join("report.db");
        let before = fs::read(&report).unwrap();
        let db = AtlasDb::open_test(dir.path().join("records"));
        let folder = || Source::Folder(dir.path().to_path_buf());

        let first = plan(&db, folder());
        let done = commit(&db, &first);
        assert_eq!((done.recorded, done.new_species, done.errors.len()), (3, 2, 0));

        let again = plan(&db, folder());
        assert!(again.items.iter().all(|i| i.already_recorded));
        assert_eq!(again.lit_class_ids, [102, 104]);
        // 强制全部收入：同一张不会重复 / Recording everything anyway repeats no photo.
        let forced = commit(&db, &again);
        assert_eq!((forced.recorded, forced.already_existed), (0, 3));

        // 什么都没加进去的那次不列 / A batch that added nothing is not listed.
        let listed = list_batches(&db).unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!((listed[0].batch_id.as_str(), listed[0].records, listed[0].species), (done.batch_id.as_str(), 3, 2));
        assert_eq!(listed[0].folder.as_deref(), Some(&*dir.path().to_string_lossy()));

        assert_eq!(undo_batch(&db, &forced.batch_id).unwrap(), 0);
        assert_eq!(undo_batch(&db, &done.batch_id).unwrap(), 3);
        assert_eq!(list_batches(&db).unwrap(), []);
        assert_eq!(fs::read_dir(&db.records_dir).unwrap().count(), 0, "thumbnails are removed");
        assert_eq!(fs::read(&report).unwrap(), before);
    }

    #[test]
    fn stopping_keeps_what_is_done() {
        let dir = TempDir::new("atlas-batch-stop");
        year(dir.path());
        let db = AtlasDb::open_test(dir.path().join("records"));
        let p = plan(&db, Source::Folder(dir.path().to_path_buf()));
        let mut list = items(&p);
        list[0].photo_path = dir.path().join("missing.jpg").to_string_lossy().into_owned();

        let r = commit_records(&db, &Geo::empty(), list, &|p| p.done < 2);

        assert!(r.cancelled);
        assert_eq!((r.recorded, r.errors.len()), (1, 1));
        assert!(plan_records(&db, &Geo::empty(), Source::Folder(dir.path().to_path_buf()), &|| false).unwrap().is_none());
    }
}
