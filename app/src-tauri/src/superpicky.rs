//! Read-only reader for SuperPicky's `.superpicky/report.db` SQLite database.
//!
//! Automatically detects `.superpicky/report.db` in the opened folder, any close
//! ancestor (e.g. a species subfolder), or across child folders when browsing
//! recursively (e.g. a year folder `2026/`). Opens strictly read-only and
//! `immutable=1`, so no `-shm`/`-wal` file is ever created.

use std::collections::{HashMap, HashSet};
use std::path::{Component, Path, PathBuf};

use rusqlite::{Connection, Row};
use serde::Serialize;

pub use crate::cull_folder::find_db;
use crate::bird_crop::{BirdBox, Head, parse_bbox, parse_head};

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SuperPickyRecord {
    pub has_bird: bool,
    pub rating: i32,
    pub picked: bool,
    pub is_flying: bool,
    pub focus_status: Option<String>,
    pub head_sharp: Option<f64>,
    pub adj_sharpness: Option<f64>,
    pub nima_score: Option<f64>,
    pub adj_topiq: Option<f64>,
    pub species_cn: Option<String>,
    pub species_en: Option<String>,
    pub species_conf: Option<f64>,
    pub alt_species_cn: Option<String>,
    pub alt_species_en: Option<String>,
    pub alt_conf: Option<f64>,
    pub iucn: Option<String>,
    pub rarity: Option<f64>,
    pub aesthetic_index: Option<f64>,
    /// 选片排名用的综合分，只在同一次选片内可比；旧结果没有。
    /// The score photos were ranked by, comparable within one cull; absent from older results.
    pub overall_score: Option<f64>,
    pub exposure_status: Option<String>,
    pub burst_id: Option<i64>,
    pub burst_pos: Option<i64>,
    pub caption: Option<String>,
    pub species_locked: bool,
    /// Which report.db this record came from (0, 1, … in load order). `burst_id` is only
    /// unique within one report.db, so a recursive view merging several batches groups
    /// bursts by `(batch, burst_id)`.
    pub batch: u32,
    /// Token of the grid's bird crop (`thumb://…-bird-<token>`); `None`: no box to crop by.
    /// Changes with the box, so a re-culled photo gets a new image address.
    pub bird_crop: Option<String>,
    /// What the token stands for; stays in the back end.
    #[serde(skip)]
    pub bird: Option<BirdHint>,
    /// Where SuperPicky last knew the photo, relative to the culled folder. Untrusted.
    #[serde(skip)]
    current_path: Option<String>,
    /// 拍摄时间（EXIF 写法）和 GPS，批量收录到图鉴用 / Capture time as in EXIF and GPS, for the atlas.
    #[serde(skip)]
    pub taken: Option<String>,
    #[serde(skip)]
    pub gps: Option<(f64, f64)>,
}

/// Where the bird is, for the grid's crops.
#[derive(Clone, Debug, PartialEq)]
pub enum BirdHint {
    Box { bird: BirdBox, head: Option<Head> },
    /// Results from before `bird_bbox`: the debug image with the box drawn, read when needed.
    Debug(PathBuf),
}

impl BirdHint {
    /// Stable across runs (part of the disk cache key): FNV-1a of the contents.
    /// The leading number is the crop rule's version; raise it when the rule changes.
    pub fn token(&self) -> u64 {
        format!("1|{self:?}").bytes().fold(0xcbf2_9ce4_8422_2325, |h, b| (h ^ u64::from(b)).wrapping_mul(0x100_0000_01b3))
    }
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SuperPickyFolder {
    pub db_path: String,
    pub matched: usize,
    /// 读到的记录总数：`matched` 为 0 时用来区分「记录是空的」和「名字对不上」。
    /// Records in the databases read: with `matched` at 0, tells an empty one from names that do not match.
    pub recorded: usize,
    /// Aligned 1-to-1 with the folder's entries.
    pub records: Vec<Option<SuperPickyRecord>>,
    /// `report.db` files that exist but could not be read (corrupt, locked, other schema).
    pub unreadable: Vec<String>,
}

pub(crate) fn stem_key(rel: &str) -> String {
    let file = rel.rsplit(['/', '\\']).next().unwrap_or(rel);
    let stem = match file.rfind('.') {
        Some(dot) if dot > 0 => &file[..dot],
        _ => file,
    };
    stem.to_ascii_lowercase()
}

fn non_empty(s: Option<String>) -> Option<String> {
    s.map(|v| v.trim().to_string()).filter(|v| !v.is_empty())
}

const WANTED_COLS: &[&str] = &[
    "filename",
    "has_bird",
    "rating",
    "picked",
    "is_flying",
    "focus_status",
    "head_sharp",
    "adj_sharpness",
    "nima_score",
    "adj_topiq",
    "bird_species_cn",
    "bird_species_en",
    "birdid_confidence",
    "alt_species_cn",
    "alt_species_en",
    "alt_confidence",
    "iucn_category",
    "gbif_rarity_100",
    "aesthetic_index",
    "exposure_status",
    "burst_id",
    "burst_position",
    "caption",
    "species_locked",
    "bird_bbox",
    "bird_head",
    "yolo_debug_path",
    "current_path",
    "overall_score",
    "date_time_original",
    "gps_latitude",
    "gps_longitude",
];

/// Whether a path from the (untrusted) database is plainly relative: no absolute, drive,
/// network or `..` parts. Check it before touching the disk.
pub(crate) fn stays_inside(p: &Path) -> bool {
    p.components().next().is_some() && p.components().all(|c| matches!(c, Component::Normal(_) | Component::CurDir))
}

/// SuperPicky's debug image of a photo: the stored path if it stays inside `dir`, else the
/// usual place. The database is untrusted: absolute, drive, network and `..` paths are refused.
fn debug_image(dir: &Path, filename: &str, stored: Option<&str>) -> Option<PathBuf> {
    let usual = || Path::new(".superpicky").join("cache").join("yolo_debug").join(format!("{filename}.jpg"));
    let rel = stored.map(PathBuf::from).filter(|p| stays_inside(p)).unwrap_or_else(usual);
    stays_inside(&rel).then(|| dir.join(rel))
}

/// `dir`: the culled folder (the one holding `.superpicky`).
fn read_table(conn: &Connection, dir: &Path) -> Option<HashMap<String, SuperPickyRecord>> {
    let _ = conn.busy_timeout(std::time::Duration::from_millis(1500));

    let mut existing = HashSet::new();
    {
        let mut stmt = conn.prepare("PRAGMA table_info(photos)").ok()?;
        let rows = stmt.query_map([], |r| r.get::<_, String>(1)).ok()?;
        for col in rows.flatten() {
            existing.insert(col);
        }
    }
    if !existing.contains("filename") {
        return None;
    }

    let select_exprs: Vec<String> = WANTED_COLS
        .iter()
        .map(|c| {
            if existing.contains(*c) {
                (*c).to_string()
            } else {
                format!("NULL AS {c}")
            }
        })
        .collect();
    let sql = format!("SELECT {} FROM photos", select_exprs.join(", "));
    let mut stmt = conn.prepare(&sql).ok()?;

    let get_opt_str = |r: &Row<'_>, i: usize| non_empty(r.get::<_, Option<String>>(i).ok().flatten());
    let get_opt_f64 = |r: &Row<'_>, i: usize| r.get::<_, Option<f64>>(i).ok().flatten();
    let get_opt_i64 = |r: &Row<'_>, i: usize| r.get::<_, Option<i64>>(i).ok().flatten();

    let rows = stmt
        .query_map([], |r| {
            let filename: String = r.get(0)?;
            let has_bird = get_opt_i64(r, 1).unwrap_or(0) != 0;
            let bird = if !has_bird {
                None
            } else if let Some(bird) = get_opt_str(r, 24).as_deref().and_then(parse_bbox) {
                Some(BirdHint::Box { bird, head: get_opt_str(r, 25).as_deref().and_then(parse_head) })
            } else {
                debug_image(dir, &filename, get_opt_str(r, 26).as_deref()).map(BirdHint::Debug)
            };
            let rec = SuperPickyRecord {
                has_bird,
                rating: get_opt_i64(r, 2).unwrap_or(0) as i32,
                picked: get_opt_i64(r, 3).unwrap_or(0) != 0,
                is_flying: get_opt_i64(r, 4).unwrap_or(0) != 0,
                focus_status: get_opt_str(r, 5),
                head_sharp: get_opt_f64(r, 6),
                adj_sharpness: get_opt_f64(r, 7),
                nima_score: get_opt_f64(r, 8),
                adj_topiq: get_opt_f64(r, 9),
                species_cn: get_opt_str(r, 10),
                species_en: get_opt_str(r, 11),
                species_conf: get_opt_f64(r, 12),
                alt_species_cn: get_opt_str(r, 13),
                alt_species_en: get_opt_str(r, 14),
                alt_conf: get_opt_f64(r, 15),
                iucn: get_opt_str(r, 16),
                rarity: get_opt_f64(r, 17),
                aesthetic_index: get_opt_f64(r, 18),
                overall_score: get_opt_f64(r, 28),
                exposure_status: get_opt_str(r, 19),
                burst_id: get_opt_i64(r, 20),
                burst_pos: get_opt_i64(r, 21),
                caption: get_opt_str(r, 22),
                species_locked: get_opt_i64(r, 23).unwrap_or(0) != 0,
                batch: 0,
                bird_crop: bird.as_ref().map(|b| format!("{:016x}", b.token())),
                bird,
                current_path: get_opt_str(r, 27),
                taken: get_opt_str(r, 29),
                gps: get_opt_f64(r, 30).zip(get_opt_f64(r, 31)),
            };
            Ok((filename, rec))
        })
        .ok()?;

    let mut map = HashMap::new();
    for item in rows.flatten() {
        map.insert(stem_key(&item.0), item.1);
    }
    Some(map)
}

/// 一张选过片的照片：何时拍的、是什么鸟 / A culled photo: when it was taken and which bird it shows.
#[derive(Clone, Debug)]
pub struct CulledShot {
    pub stem: String,
    pub taken: String,
    pub camera: Option<String>,
    pub species_cn: Option<String>,
    pub species_en: Option<String>,
    /// 0–100
    pub confidence: Option<f64>,
}

/// `culled`（装着 `.superpicky` 的文件夹）里每张照片的拍摄时间和鸟种；没有时间的不返回。
/// 读不出来或太旧、没有这些列的库返回 `None`。
///
/// Time and species of the photos in `culled`, the folder holding `.superpicky`; those without a
/// time are left out. `None` when the database cannot be read or is too old to have the columns.
pub fn culled_shots(culled: &Path) -> Option<Vec<CulledShot>> {
    let conn = open_for_display(&culled.join(".superpicky").join("report.db"))?.conn;
    let _ = conn.busy_timeout(std::time::Duration::from_millis(1500));
    let existing: HashSet<String> = conn
        .prepare("PRAGMA table_info(photos)")
        .ok()?
        .query_map([], |r| r.get::<_, String>(1))
        .ok()?
        .flatten()
        .collect();
    let col = |c: &str| if existing.contains(c) { c.to_string() } else { format!("NULL AS {c}") };
    let sql = format!(
        "SELECT filename, date_time_original, {}, {}, {}, {} FROM photos WHERE date_time_original IS NOT NULL",
        col("camera_model"),
        col("bird_species_cn"),
        col("bird_species_en"),
        col("birdid_confidence"),
    );
    let mut stmt = conn.prepare(&sql).ok()?;
    let text = |r: &Row<'_>, i: usize| non_empty(r.get::<_, Option<String>>(i).ok().flatten());
    let rows = stmt
        .query_map([], |r| {
            Ok(CulledShot {
                stem: stem_key(&r.get::<_, String>(0)?),
                taken: r.get(1)?,
                camera: text(r, 2),
                species_cn: text(r, 3),
                species_en: text(r, 4),
                confidence: r.get::<_, Option<f64>>(5).ok().flatten(),
            })
        })
        .ok()?;
    Some(rows.flatten().collect())
}

/// Same strategy as the statistics scan, never opening the original
/// non-immutably: a live (fresh WAL) database falls back to the immutable
/// view, which is fine for a display-only overlay.
fn open_for_display(db_path: &Path) -> Option<crate::sqlite_snapshot::Snapshot> {
    use crate::sqlite_snapshot::{Snapshot, open_snapshot};
    match open_snapshot(db_path, std::time::SystemTime::now()) {
        Ok(s) => Some(s),
        Err(_) => Snapshot::immutable(db_path).ok(),
    }
}

fn load_from_db(db_path: &Path) -> Option<HashMap<String, SuperPickyRecord>> {
    let snap = open_for_display(db_path)?;
    read_table(&snap.conn, db_path.parent()?.parent()?)
}

/// 从照片导出的 JPEG 与原图同名但可能裁剪过，原图的鸟框套上去会错位。库里记的文件还在
/// 别的文件夹里、这张又不是 RAW 时，就当它是导出的副本；相机直出的同名 JPEG 与 RAW 在一起，
/// 不受影响。
///
/// A JPEG exported from a photo shares its name but may be cropped, so the photo's box would
/// land elsewhere. A non-RAW whose recorded photo still sits in another folder is taken for
/// such a copy; the camera's own JPEG lies next to its RAW and keeps the box.
fn is_exported_copy(rec: &SuperPickyRecord, culled: &Path, dir: &Path, rel: &str) -> bool {
    const RENDERED: &[&str] = &["jpg", "jpeg", "png", "tif", "tiff", "webp", "heic", "heif", "avif"];
    let ext = Path::new(rel).extension().map(|e| e.to_string_lossy().to_ascii_lowercase());
    let Some(at) = rec.current_path.as_deref().filter(|_| ext.is_some_and(|e| RENDERED.contains(&&*e))) else {
        return false;
    };
    let at = at.replace('\\', "/");
    if !stays_inside(Path::new(&at)) {
        return false;
    }
    let at = culled.join(at);
    at.parent() != Some(dir) && at.is_file()
}

/// 一种鸟在选片记录里有几张 / How many photos the cull records hold of a species.
#[derive(Debug, Clone, PartialEq)]
pub struct SpeciesCount {
    pub cn: String,
    pub en: String,
    pub photos: usize,
}

/// 统计这些照片所属的整次选片，不只是打开的文件夹：打开某个鸟种的子文件夹时，
/// 里面只有一种鸟，而改鸟种要选的正是其他几种。
///
/// Counts over the whole culls these photos belong to, not just the open folder: a species
/// subfolder holds one species, while a correction needs the others.
pub fn species_counts(root: &Path, rels: &[String]) -> Vec<SpeciesCount> {
    let dirs: HashSet<PathBuf> =
        rels.iter().map(|rel| root.join(Path::new(rel).parent().unwrap_or(Path::new("")))).collect();
    let dbs: HashSet<PathBuf> = dirs.iter().filter_map(|d| find_db(d)).collect();
    let mut counts: HashMap<(String, String), usize> = HashMap::new();
    for rec in dbs.iter().filter_map(|db| load_from_db(db)).flat_map(HashMap::into_values) {
        let key = (rec.species_cn.unwrap_or_default(), rec.species_en.unwrap_or_default());
        if rec.has_bird && key != Default::default() {
            *counts.entry(key).or_default() += 1;
        }
    }
    counts.into_iter().map(|((cn, en), photos)| SpeciesCount { cn, en, photos }).collect()
}

pub fn load_for_folder(root: &Path, rels: &[String]) -> Option<SuperPickyFolder> {
    let mut dir_to_db: HashMap<PathBuf, Option<PathBuf>> = HashMap::new();
    let mut db_cache: HashMap<PathBuf, Option<HashMap<String, SuperPickyRecord>>> = HashMap::new();
    let mut db_batch: HashMap<PathBuf, u32> = HashMap::new();

    let root_db = find_db(root);
    dir_to_db.insert(root.to_path_buf(), root_db.clone());

    let mut matched = 0usize;
    let mut first_db: Option<PathBuf> = None;
    let mut db_count = 0usize;
    let mut unreadable: Vec<String> = Vec::new();
    let mut records = Vec::with_capacity(rels.len());

    for rel in rels {
        let dir = match Path::new(rel).parent() {
            Some(p) if !p.as_os_str().is_empty() => root.join(p),
            _ => root.to_path_buf(),
        };
        let db_opt = dir_to_db
            .entry(dir.clone())
            .or_insert_with(|| find_db(&dir))
            .clone();
        let rec = if let Some(db_path) = db_opt {
            let table = db_cache.entry(db_path.clone()).or_insert_with(|| {
                let loaded = load_from_db(&db_path);
                if loaded.is_some() {
                    if first_db.is_none() {
                        first_db = Some(db_path.clone());
                    }
                    db_count += 1;
                } else {
                    unreadable.push(db_path.to_string_lossy().into_owned());
                }
                loaded
            });
            let next = db_batch.len() as u32;
            let batch = *db_batch.entry(db_path.clone()).or_insert(next);
            // A finished TIFF is not the photo SuperPicky rated, whatever its name.
            let table = table.as_ref().filter(|_| !crate::scanner::is_finished_path(Path::new(rel)));
            table.and_then(|m| m.get(&stem_key(rel)).cloned()).map(|mut r| {
                r.batch = batch;
                let culled = db_path.parent().and_then(Path::parent);
                if r.bird.is_some() && culled.is_some_and(|c| is_exported_copy(&r, c, &dir, rel)) {
                    r.bird = None;
                    r.bird_crop = None;
                }
                r
            })
        } else {
            None
        };
        if rec.is_some() {
            matched += 1;
        }
        records.push(rec);
    }

    let recorded = db_cache.values().flatten().map(HashMap::len).sum();
    if matched == 0 {
        let same_dir = root_db.as_ref().and_then(|p| p.parent()).and_then(Path::parent) == Some(root);
        let db = match root_db.filter(|_| same_dir) {
            Some(db) => db.to_string_lossy().into_owned(),
            // No usable DB here, but some exist and failed: say so rather than show nothing.
            None => unreadable.first()?.clone(),
        };
        return Some(SuperPickyFolder { db_path: db, matched: 0, recorded, records, unreadable });
    }

    let db_label = if db_count > 1 {
        format!("{} ({} DBs)", root.to_string_lossy(), db_count)
    } else {
        first_db.unwrap_or_else(|| root.to_path_buf()).to_string_lossy().into_owned()
    };

    Some(SuperPickyFolder { db_path: db_label, matched, recorded, records, unreadable })
}

/// 清理照片前用的选片结论，读得比界面严格 / The verdict on a photo, read more strictly than for display.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Judgement {
    /// 没有选片记录 / No culling record.
    None,
    /// 这个选片文件夹的记录读不出来或正在写入 / The records of this culled folder cannot be read, or are being written.
    Unreadable(PathBuf),
    Bird { rating: i64 },
    NoBird { rating: i64 },
}

fn strict_table(db: &Path) -> Option<HashMap<String, Judgement>> {
    // Never the immutable fallback: it leaves out what is still in the WAL.
    let snap = crate::sqlite_snapshot::open_snapshot(db, std::time::SystemTime::now()).ok()?;
    let mut stmt = snap.conn.prepare("SELECT filename, has_bird, rating FROM photos").ok()?;
    let rows = stmt.query_map([], |r| {
        let rating = r.get::<_, Option<i64>>(2)?.unwrap_or(0);
        let bird = r.get::<_, Option<i64>>(1)?.unwrap_or(0) != 0;
        let judged = if bird { Judgement::Bird { rating } } else { Judgement::NoBird { rating } };
        Ok((stem_key(&r.get::<_, String>(0)?), judged))
    });
    rows.ok()?.collect::<Result<_, _>>().ok()
}

/// 每张照片的选片结论。只要有一行读不出，整个文件夹都算读不出：漏掉的记录会让引擎排除的
/// 照片看起来像是用户排除的。
///
/// The verdict on each photo. One bad row makes the whole folder unreadable: with a record missing,
/// a photo rejected by the engine would look like one the user rejected.
pub fn judgements(paths: &[PathBuf]) -> Vec<Judgement> {
    let mut dbs: HashMap<PathBuf, Option<PathBuf>> = HashMap::new();
    let mut tables: HashMap<PathBuf, Option<HashMap<String, Judgement>>> = HashMap::new();
    paths
        .iter()
        .map(|path| {
            let Some(dir) = path.parent() else { return Judgement::None };
            let Some(db) = dbs.entry(dir.to_path_buf()).or_insert_with(|| find_db(dir)).clone() else {
                return Judgement::None;
            };
            let Some(table) = tables.entry(db.clone()).or_insert_with(|| strict_table(&db)) else {
                let root = db.parent().and_then(Path::parent).unwrap_or(dir);
                return Judgement::Unreadable(root.to_path_buf());
            };
            if crate::scanner::is_finished_path(path) {
                return Judgement::None;
            }
            table.get(&stem_key(&path.to_string_lossy())).cloned().unwrap_or(Judgement::None)
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn judgements_are_strict() {
        let dir = crate::testutil::TempDir::new("sp-judge");
        let culled = |name: &str, sql: &str| {
            let day = dir.path().join(name);
            fs::create_dir_all(day.join(".superpicky")).unwrap();
            let conn = Connection::open(day.join(".superpicky").join("report.db")).unwrap();
            conn.execute_batch(sql).unwrap();
            day
        };
        let table = "CREATE TABLE photos (filename TEXT, has_bird INTEGER, rating INTEGER);";
        let good = culled("good", &format!("{table} INSERT INTO photos VALUES ('A',1,2),('B',0,-1),('C',NULL,NULL);"));
        let sub = good.join("Robin");
        let paths = [sub.join("A.NEF"), good.join("b.nef"), good.join("C.NEF"), good.join("D.NEF"), good.join("A.tif")];
        use Judgement::*;
        assert_eq!(judgements(&paths), [Bird { rating: 2 }, NoBird { rating: -1 }, NoBird { rating: 0 }, None, None]);
        assert_eq!(judgements(&[dir.path().join("A.NEF")]), [None]);

        // One row that cannot be read, a missing column, a file that is no database.
        let odd = culled("odd", &format!("{table} INSERT INTO photos VALUES ('A',1,2),('B','yes',0);"));
        let old = culled("old", "CREATE TABLE photos (filename TEXT, rating INTEGER);");
        let junk = culled("junk", table);
        fs::write(junk.join(".superpicky").join("report.db"), b"not a database").unwrap();
        // Still being written: some records are in the WAL only.
        let live = culled("live", table);
        fs::write(live.join(".superpicky").join("report.db-wal"), b"fresh").unwrap();
        for bad in [odd, old, junk, live] {
            assert_eq!(judgements(&[bad.join("A.NEF")]), [Unreadable(bad)]);
        }
    }

    /// A report.db that exists but cannot be read is reported, not silently treated as "no data".
    #[test]
    fn unreadable_db_is_reported() {
        let dir = std::env::temp_dir().join(format!("bv-sp-bad-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join(".superpicky")).unwrap();
        // 分段 join：Windows 上实际路径用 `\`，不能写成 ".superpicky/report.db"。
        // Join per segment: on Windows the real path uses `\`.
        let db = dir.join(".superpicky").join("report.db");
        fs::write(&db, b"this is not a sqlite database, just garbage bytes").unwrap();

        let folder = load_for_folder(&dir, &["DSC_0001.NEF".to_string()]).expect("reported, not None");
        assert_eq!(folder.matched, 0);
        assert_eq!(folder.unreadable, vec![db.to_string_lossy().into_owned()]);
        let _ = fs::remove_dir_all(&dir);
    }

    /// 只打开一个鸟种的子文件夹，也要统计整次选片 / A species subfolder still counts the whole cull.
    #[test]
    fn species_counts_cover_the_whole_cull() {
        let dir = crate::testutil::TempDir::new("sp-session");
        fs::create_dir_all(dir.path().join(".superpicky")).unwrap();
        let sub = dir.path().join("2星_良好").join("甲");
        fs::create_dir_all(&sub).unwrap();
        let conn = Connection::open(dir.path().join(".superpicky").join("report.db")).unwrap();
        conn.execute_batch(
            "CREATE TABLE photos (filename TEXT, has_bird INTEGER, rating INTEGER, bird_species_cn TEXT, bird_species_en TEXT);
             INSERT INTO photos VALUES ('A',1,2,'甲','Aa'),('B',1,2,'乙','Bb'),('C',1,0,'乙','Bb'),('D',1,1,'',''),('E',0,0,'丙','Cc');",
        )
        .unwrap();
        let mut got = species_counts(&sub, &["A.NEF".to_string()]);
        got.sort_by_key(|c| c.photos);
        let want = |cn: &str, en: &str, photos| SpeciesCount { cn: cn.into(), en: en.into(), photos };
        assert_eq!(got, [want("甲", "Aa", 1), want("乙", "Bb", 2)]);
    }

    /// 一张都没对上时，能分出「记录是空的」和「名字对不上」/ No match: empty records or other names.
    #[test]
    fn tells_empty_records_from_other_names() {
        let dir = crate::testutil::TempDir::new("sp-nomatch");
        fs::create_dir_all(dir.path().join(".superpicky")).unwrap();
        let conn = Connection::open(dir.path().join(".superpicky").join("report.db")).unwrap();
        conn.execute_batch("CREATE TABLE photos (filename TEXT, has_bird INTEGER, rating INTEGER);").unwrap();
        let load = || {
            let f = load_for_folder(dir.path(), &["DSC_0001.NEF".to_string()]).unwrap();
            (f.matched, f.recorded, f.unreadable.len())
        };
        assert_eq!(load(), (0, 0, 0));
        conn.execute_batch("INSERT INTO photos VALUES ('OLD_1',1,2),('OLD_2',1,3);").unwrap();
        assert_eq!(load(), (0, 2, 0));
        conn.execute_batch("INSERT INTO photos VALUES ('DSC_0001',1,2);").unwrap();
        assert_eq!(load(), (1, 3, 0));
    }

    #[test]
    fn reads_minimal_wal_schema_and_finds_ancestor_and_child_dbs() {
        let dir = std::env::temp_dir().join(format!("bv-sp-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let day = dir.join("2026-12-03");
        let sp_dir = day.join(".superpicky");
        let sub = day.join("红胁蓝尾鸲");
        fs::create_dir_all(&sp_dir).unwrap();
        fs::create_dir_all(&sub).unwrap();

        let db = sp_dir.join("report.db");
        let conn = Connection::open(&db).unwrap();
        // Enable WAL mode just like SuperPicky does, then close cleanly so -shm is removed.
        conn.pragma_update(None, "journal_mode", "WAL").unwrap();
        conn.execute(
            "CREATE TABLE photos (
                filename TEXT NOT NULL UNIQUE,
                has_bird INTEGER,
                rating INTEGER,
                picked INTEGER,
                is_flying INTEGER,
                focus_status TEXT,
                head_sharp REAL,
                bird_species_cn TEXT,
                bird_species_en TEXT,
                overall_score REAL
            )",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO photos VALUES ('DSC_001', 1, 3, 1, 1, 'BEST', 88.5, '红胁蓝尾鸲', 'Red-flanked Bluetail', 0.87)",
            [],
        )
        .unwrap();
        drop(conn);

        // 1. Opening a species subfolder finds the ancestor report.db.
        let res = load_for_folder(&sub, &["DSC_001.NEF".into(), "DSC_002.NEF".into()]).unwrap();
        assert_eq!(res.matched, 1);
        let r0 = res.records[0].as_ref().unwrap();
        assert!(r0.has_bird && r0.picked && r0.is_flying);
        assert_eq!(r0.focus_status.as_deref(), Some("BEST"));
        assert_eq!(r0.species_cn.as_deref(), Some("红胁蓝尾鸲"));
        assert_eq!(r0.overall_score, Some(0.87));
        assert!(res.records[1].is_none());

        // 2. Opening the parent year folder recursively finds the child day's report.db.
        let res2 = load_for_folder(&dir, &["2026-12-03/红胁蓝尾鸲/DSC_001.NEF".into()]).unwrap();
        assert_eq!(res2.matched, 1);
        assert_eq!(res2.records[0].as_ref().unwrap().species_en.as_deref(), Some("Red-flanked Bluetail"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn records_say_where_the_bird_is() {
        let dir = crate::testutil::TempDir::new("sp-bird");
        let sp = dir.path().join(".superpicky");
        fs::create_dir_all(&sp).unwrap();
        let conn = Connection::open(sp.join("report.db")).unwrap();
        conn.execute_batch(
            "CREATE TABLE photos (filename TEXT NOT NULL UNIQUE, has_bird INTEGER, bird_bbox TEXT, bird_head TEXT, yolo_debug_path TEXT);
             INSERT INTO photos VALUES ('A', 1, '0.1,0.2,0.3,0.4,1024,682', '0.2,0.3', NULL),
                                       ('B', 1, '0.1,0.2,0.3,0.4,1024,682', '0.2,0.35', NULL),
                                       ('C', 1, NULL, NULL, NULL),
                                       ('D', 0, '0.1,0.2,0.3,0.4', NULL, NULL);",
        )
        .unwrap();
        drop(conn);
        let rels: Vec<String> = ["A.NEF", "B.NEF", "C.NEF", "D.NEF"].map(String::from).into();
        let load = || load_for_folder(dir.path(), &rels).unwrap().records.into_iter().map(Option::unwrap).collect::<Vec<_>>();
        let r = load();
        assert!(matches!(r[0].bird, Some(BirdHint::Box { head: Some(_), .. })));
        assert_eq!(r[2].bird, Some(BirdHint::Debug(dir.path().join(".superpicky").join("cache").join("yolo_debug").join("C.jpg"))));
        assert!(r[3].bird.is_none() && r[3].bird_crop.is_none(), "no bird, no crop");
        assert_eq!(r[0].bird_crop, load()[0].bird_crop, "same contents, same address");
        assert_ne!(r[0].bird_crop, r[1].bird_crop, "the head moved");
        assert!(!serde_json::to_string(&r[2]).unwrap().contains("yolo_debug"), "paths stay in the back end");
    }

    /// A JPEG exported from a photo has its name, but may be cropped: the photo's box would
    /// land elsewhere. The camera's own JPEG next to the RAW keeps it.
    #[test]
    fn an_exported_jpeg_does_not_take_the_photos_box() {
        let dir = crate::testutil::TempDir::new("sp-export");
        let sp = dir.path().join(".superpicky");
        fs::create_dir_all(&sp).unwrap();
        fs::create_dir_all(dir.path().join("3star")).unwrap();
        fs::write(dir.path().join("3star/A.NEF"), b"raw").unwrap();
        let conn = Connection::open(sp.join("report.db")).unwrap();
        conn.execute_batch(
            "CREATE TABLE photos (filename TEXT NOT NULL UNIQUE, has_bird INTEGER, bird_bbox TEXT, current_path TEXT);
             INSERT INTO photos VALUES ('A', 1, '0.1,0.2,0.3,0.4,1024,682', '3star/A.NEF'),
                                       ('B', 1, '0.1,0.2,0.3,0.4,1024,682', 'gone/B.NEF');",
        )
        .unwrap();
        drop(conn);
        let rels: Vec<String> = ["3star/A.NEF", "3star/A.jpg", "Export/A.jpg", "backup/A.NEF", "moved/B.jpg"].map(String::from).into();
        let has: Vec<bool> = load_for_folder(dir.path(), &rels)
            .unwrap()
            .records
            .into_iter()
            .map(|r| {
                let r = r.unwrap();
                assert_eq!(r.bird.is_some(), r.bird_crop.is_some());
                r.bird.is_some()
            })
            .collect();
        // B: the recorded file is gone, so the JPEG was most likely moved by the user: keep.
        assert_eq!(has, [true, true, false, true, true]);
    }

    /// The recorded path is untrusted: one that leaves the culled folder (absolute, `..`,
    /// network share) is never looked up on disk, so it cannot mark a photo as a copy.
    #[test]
    fn a_recorded_path_outside_the_folder_is_not_looked_up() {
        let dir = crate::testutil::TempDir::new("sp-outside");
        let culled = dir.path().join("culled");
        let sp = culled.join(".superpicky");
        fs::create_dir_all(&sp).unwrap();
        let outside = dir.path().join("A.NEF");
        fs::write(&outside, b"raw").unwrap();
        for stored in [outside.to_string_lossy().into_owned(), "../A.NEF".into(), "..\\A.NEF".into()] {
            let _ = fs::remove_file(sp.join("report.db"));
            let conn = Connection::open(sp.join("report.db")).unwrap();
            conn.execute_batch("CREATE TABLE photos (filename TEXT NOT NULL UNIQUE, has_bird INTEGER, bird_bbox TEXT, current_path TEXT);").unwrap();
            conn.execute("INSERT INTO photos VALUES ('A', 1, '0.1,0.2,0.3,0.4,1024,682', ?1)", [&stored]).unwrap();
            drop(conn);
            let got = load_for_folder(&culled, &["A.jpg".to_string()]).unwrap();
            assert!(got.records[0].as_ref().unwrap().bird.is_some(), "{stored}");
        }
        assert!(!stays_inside(Path::new("//host/share/A.NEF")));
    }

    /// report.db may come from someone else: its paths must stay inside the culled folder.
    #[test]
    fn debug_image_paths_stay_in_the_folder() {
        let dir = Path::new("culled");
        let usual = dir.join(".superpicky").join("cache").join("yolo_debug").join("A.jpg");
        assert_eq!(debug_image(dir, "A", Some("sub/x.jpg")), Some(dir.join("sub/x.jpg")));
        assert_eq!(debug_image(dir, "A", None), Some(usual.clone()));
        for bad in ["/etc/x.jpg", "../x.jpg", "a/../../x.jpg", ""] {
            assert_eq!(debug_image(dir, "A", Some(bad)), Some(usual.clone()), "{bad}");
        }
        #[cfg(windows)]
        for bad in [r"C:\x.jpg", r"C:x.jpg", r"\\host\share\x.jpg", r"\x.jpg"] {
            assert_eq!(debug_image(dir, "A", Some(bad)), Some(usual.clone()), "{bad}");
        }
        assert_eq!(debug_image(dir, "../../../../x", None), None);
    }

    /// Two batches in a recursive view get different `batch` numbers, so their burst ids
    /// (both starting at 1) are not merged into one stack.
    #[test]
    fn records_carry_their_batch() {
        let dir = std::env::temp_dir().join(format!("bv-sp-batch-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        for day in ["d1", "d2"] {
            let sp = dir.join(day).join(".superpicky");
            fs::create_dir_all(&sp).unwrap();
            let conn = Connection::open(sp.join("report.db")).unwrap();
            conn.execute(
                "CREATE TABLE photos (filename TEXT NOT NULL UNIQUE, rating INTEGER, burst_id INTEGER, burst_position INTEGER)",
                [],
            )
            .unwrap();
            conn.execute("INSERT INTO photos VALUES ('A', 2, 1, 1), ('B', 2, 1, 2)", []).unwrap();
        }
        let rels: Vec<String> = ["d1/A.NEF", "d1/B.NEF", "d2/A.NEF"].iter().map(|s| s.to_string()).collect();
        let res = load_for_folder(&dir, &rels).unwrap();
        let batches: Vec<u32> = res.records.iter().map(|r| r.as_ref().unwrap().batch).collect();
        assert_eq!(batches[0], batches[1]);
        assert_ne!(batches[0], batches[2]);
        assert_eq!(res.records[2].as_ref().unwrap().burst_id, Some(1));
        let _ = fs::remove_dir_all(&dir);
    }
}
