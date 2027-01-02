//! 本机的鸟片总库（应用数据目录 `birdlibrary.sqlite`）：记下选过哪些文件夹、每张鸟片的测量值，
//! 用来跨文件夹找一种鸟最好的照片。
//!
//! 它只是各文件夹 `.superpicky/report.db` 的汇总，随时可以重建：对用户的文件夹只读，连 SQLite 的
//! 附属文件也不在旁边生成；读写失败只影响这里的结果，不影响选片。
//!
//! The library of bird photos on this computer (`birdlibrary.sqlite` in the app data): which folders
//! were culled and what was measured on each bird photo, to find the best photo of a species across
//! them. Only a digest of each folder's `.superpicky/report.db`, which can be rebuilt at any time.
//! The user's folders are read only, without even SQLite's side files appearing in them, and a
//! failure here never affects culling.

pub mod commands;
pub mod keeper;
mod rank;
#[cfg(test)]
mod tests;

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;

use crate::cull_folder::has_results;
use crate::import_ledger::{normal, text};
use crate::review::{DirState, dir_state};
use crate::species_ref::class_id_for_name;
use crate::sqlite_snapshot::{fingerprint, open_settled};
use rank::{Measures, scores};

/// 找文件夹时最多往下几层 / How deep a scan looks for culled folders.
const MAX_DEPTH: usize = 8;

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS folder(
    id INTEGER PRIMARY KEY,
    path TEXT NOT NULL UNIQUE,
    -- 读到的那份 report.db 的时间和大小，没变就不用重读 / State of the report.db that was read.
    fingerprint TEXT NOT NULL,
    culled_ms INTEGER NOT NULL,
    photos INTEGER NOT NULL,
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS photo(
    folder_id INTEGER NOT NULL REFERENCES folder(id) ON DELETE CASCADE,
    stem TEXT NOT NULL,
    rel TEXT NOT NULL,
    rating INTEGER NOT NULL,
    species_cn TEXT, species_en TEXT, species_conf REAL, species_locked INTEGER NOT NULL,
    head_sharp REAL, iso REAL, eye REAL NOT NULL, beak REAL NOT NULL, confidence REAL NOT NULL,
    topiq REAL, flying INTEGER NOT NULL, focus TEXT, exposure TEXT,
    burst_id INTEGER, taken TEXT, camera TEXT, lat REAL, lon REAL, bbox TEXT, head TEXT,
    PRIMARY KEY(folder_id, stem)
) WITHOUT ROWID;
PRAGMA user_version = 1;";

pub struct Library {
    db: Mutex<Connection>,
}

/// 一个文件夹对上之后的结果 / What bringing a folder up to date came to.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Synced {
    Updated,
    Unchanged,
    /// 重置过，已从总库移除 / Was reset, so it is no longer listed.
    Forgotten,
    NotCulled,
    /// 硬盘没接上，或文件夹被移走；记录留着 / Unplugged or moved away; its records are kept.
    Unreachable,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct FolderInfo {
    pub path: String,
    pub photos: usize,
    pub birds: usize,
    pub state: DirState,
    /// 最近一次选片或修改的时间，毫秒 / When its results last changed, in ms.
    pub culled_ms: i64,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SpeciesSummary {
    /// 交给 [`Library::best`]；空的是没认出鸟种的 / For `Library::best`; empty for unnamed birds.
    pub key: String,
    pub class_id: Option<i64>,
    pub cn: Option<String>,
    pub en: Option<String>,
    pub photos: usize,
    pub folders: usize,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct RankedPhoto {
    pub path: String,
    pub folder: String,
    pub stem: String,
    /// 所在硬盘接着 / Its drive is connected.
    pub online: bool,
    pub rating: i32,
    pub score: f64,
    /// 过了引擎的硬门槛 / Passed the engine's gates.
    pub passes: bool,
    pub sharpness: Option<f64>,
    pub aesthetics: Option<f64>,
    pub flying: bool,
    pub focus: Option<String>,
    pub species_cn: Option<String>,
    pub species_en: Option<String>,
    /// 0–100
    pub species_conf: Option<f64>,
    pub species_locked: bool,
    /// 同一幕里这种鸟的张数，自己算一张 / Photos of the bird at that moment, itself included.
    pub scene_photos: usize,
    pub taken: Option<String>,
    pub lat: Option<f64>,
    pub lon: Option<f64>,
    pub bbox: Option<String>,
    pub head: Option<String>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ScanProgress {
    pub done: usize,
    pub total: usize,
    pub folder: String,
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct ScanResult {
    /// 读到的选片文件夹，含没有变化的 / Culled folders read, unchanged ones included.
    pub folders: usize,
    pub unreadable: Vec<String>,
    pub cancelled: bool,
}

/// 从 `report.db` 读来的一张鸟片 / A bird photo read from a `report.db`.
#[derive(Clone, Debug)]
struct Photo {
    folder_id: i64,
    stem: String,
    rel: String,
    rating: i32,
    species_cn: Option<String>,
    species_en: Option<String>,
    species_conf: Option<f64>,
    species_locked: bool,
    measures: Measures,
    burst_id: Option<i64>,
    taken: Option<String>,
    seconds: Option<i64>,
    camera: Option<String>,
    gps: Option<(f64, f64)>,
    bbox: Option<String>,
    head: Option<String>,
}

/// 按编号找文件夹，以及它现在在不在 / Folders by id, and whether each is there now.
type Folders = HashMap<i64, (Folder, DirState)>;

struct Folder {
    id: i64,
    path: PathBuf,
    photos: usize,
    culled_ms: i64,
}

impl Library {
    /// `ref_path`：鸟名对照库，打不开也能用，只是中英文名各算各的。
    /// `ref_path`: the species names; without them a bird's two names count apart.
    pub fn open(db: &Path, ref_path: &Path) -> rusqlite::Result<Library> {
        if let Some(dir) = db.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let conn = Connection::open(db)?;
        conn.busy_timeout(std::time::Duration::from_secs(5))?;
        conn.execute_batch("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;")?;
        crate::species_ref::attach_ref(&conn, ref_path)?;
        conn.execute_batch(SCHEMA)?;
        Ok(Library { db: Mutex::new(conn) })
    }

    fn db(&self) -> MutexGuard<'_, Connection> {
        self.db.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// 让总库里这个文件夹与它的 `report.db` 一致；没变化时只看一眼文件时间。
    /// Brings one folder in line with its `report.db`; when nothing changed it only looks at the file.
    pub fn sync(&self, dir: &Path) -> Result<Synced, String> {
        let dir = normal(dir);
        let path = text(&dir);
        let known: Option<(i64, String)> = self
            .db()
            .query_row("SELECT id, fingerprint FROM folder WHERE path = ?1", [&path], |r| Ok((r.get(0)?, r.get(1)?)))
            .optional()
            .map_err(|e| e.to_string())?;
        if dir_state(&dir) != DirState::Ok {
            return Ok(if known.is_some() { Synced::Unreachable } else { Synced::NotCulled });
        }
        if !has_results(&dir) {
            let Some((id, _)) = known else { return Ok(Synced::NotCulled) };
            self.db().execute("DELETE FROM folder WHERE id = ?1", [id]).map_err(|e| e.to_string())?;
            return Ok(Synced::Forgotten);
        }
        let report = dir.join(".superpicky").join("report.db");
        // 引擎可能正在写：读完再看一次，变了就重读 / The engine may be writing: read again if it changed meanwhile.
        for _ in 0..3 {
            let before = fingerprint(&report).ok_or("report.db cannot be read")?;
            if known.as_ref().is_some_and(|(_, seen)| *seen == before.text) {
                return Ok(Synced::Unchanged);
            }
            let (total, photos) = read_report(&report)?;
            if fingerprint(&report).is_some_and(|after| after.text == before.text) {
                self.store(&path, &before.text, before.changed_ms, total, &photos).map_err(|e| e.to_string())?;
                return Ok(Synced::Updated);
            }
        }
        Err("report.db is being written".into())
    }

    fn store(&self, path: &str, print: &str, culled_ms: i64, total: usize, photos: &[Photo]) -> rusqlite::Result<()> {
        let mut db = self.db();
        let tx = db.transaction()?;
        let id: i64 = tx.query_row(
            "INSERT INTO folder(path, fingerprint, culled_ms, photos) VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(path) DO UPDATE SET fingerprint = excluded.fingerprint, culled_ms = excluded.culled_ms,
                 photos = excluded.photos, updated_at = datetime('now')
             RETURNING id",
            params![path, print, culled_ms, total as i64],
            |r| r.get(0),
        )?;
        tx.execute("DELETE FROM photo WHERE folder_id = ?1", [id])?;
        {
            let mut put = tx.prepare(
                "INSERT OR REPLACE INTO photo VALUES
                 (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20,?21,?22,?23,?24)",
            )?;
            for p in photos {
                let m = &p.measures;
                put.execute(params![
                    id, p.stem, p.rel, p.rating, p.species_cn, p.species_en, p.species_conf, p.species_locked,
                    m.head_sharp, m.iso, m.eye, m.beak, m.confidence, m.topiq, m.flying, m.focus, m.exposure,
                    p.burst_id, p.taken, p.camera, p.gps.map(|g| g.0), p.gps.map(|g| g.1), p.bbox, p.head,
                ])?;
            }
        }
        tx.commit()
    }

    /// 把 `root` 之下选过片的文件夹都收进来；`on_progress` 返回 false 即停下，已收的保留。
    /// Takes in every culled folder below `root`. Once `on_progress` returns false it stops, keeping
    /// what it has.
    pub fn scan(&self, root: &Path, mut on_progress: impl FnMut(ScanProgress) -> bool) -> ScanResult {
        let mut result = ScanResult::default();
        let mut found = Vec::new();
        let walk = walkdir::WalkDir::new(root)
            .max_depth(MAX_DEPTH)
            .sort_by_file_name()
            .into_iter()
            .filter_entry(|e| e.file_type().is_dir() && (e.depth() == 0 || !e.file_name().to_string_lossy().starts_with('.')));
        // 没有权限的文件夹跳过 / Folders that cannot be opened are skipped.
        for entry in walk.flatten() {
            if has_results(entry.path()) {
                found.push(entry.into_path());
            }
            if !on_progress(ScanProgress { done: 0, total: 0, folder: String::new() }) {
                result.cancelled = true;
                return result;
            }
        }
        for (i, dir) in found.iter().enumerate() {
            match self.sync(dir) {
                Ok(_) => result.folders += 1,
                Err(e) => {
                    eprintln!("bird library: {}: {e}", dir.display());
                    result.unreadable.push(text(dir));
                }
            }
            if !on_progress(ScanProgress { done: i + 1, total: found.len(), folder: text(dir) }) {
                result.cancelled = i + 1 < found.len();
                return result;
            }
        }
        result
    }

    fn folder_rows(&self) -> rusqlite::Result<Vec<Folder>> {
        let db = self.db();
        let mut q = db.prepare("SELECT id, path, photos, culled_ms FROM folder ORDER BY path")?;
        let rows = q.query_map([], |r| {
            Ok(Folder {
                id: r.get(0)?,
                path: PathBuf::from(r.get::<_, String>(1)?),
                photos: r.get::<_, i64>(2)? as usize,
                culled_ms: r.get(3)?,
            })
        })?;
        rows.collect()
    }

    /// 选过的文件夹，按路径排 / The culled folders, by path.
    pub fn folders(&self) -> Result<Vec<FolderInfo>, String> {
        let folders = self.folder_rows().map_err(|e| e.to_string())?;
        let birds: HashMap<i64, i64> = self
            .db()
            .prepare("SELECT folder_id, count(*) FROM photo GROUP BY folder_id")
            .and_then(|mut q| q.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect())
            .map_err(|e| e.to_string())?;
        Ok(folders
            .into_iter()
            .map(|f| FolderInfo {
                state: dir_state(&f.path),
                path: text(&f.path),
                photos: f.photos,
                birds: birds.get(&f.id).map_or(0, |n| *n as usize),
                culled_ms: f.culled_ms,
            })
            .collect())
    }

    /// 全部鸟片，同一张只留一份；文件夹已不在的不算。
    /// All bird photos, each once; those of folders that are gone are left out.
    fn photos(&self) -> Result<(Folders, Vec<Photo>), String> {
        let folders: Folders = self
            .folder_rows()
            .map_err(|e| e.to_string())?
            .into_iter()
            .map(|f| (f.id, dir_state(&f.path), f))
            .filter(|(_, state, _)| *state != DirState::Missing)
            .map(|(id, state, f)| (id, (f, state)))
            .collect();
        let mut photos = load_photos(&self.db()).map_err(|e| e.to_string())?;
        photos.retain(|p| folders.contains_key(&p.folder_id));
        // 备份盘、换了盘符的同一块盘：优先接着的，再看哪份是后选的。
        // A backup drive, or one whose letter changed: prefer a connected one, then the later cull.
        photos.sort_by_key(|p| {
            let (folder, state) = &folders[&p.folder_id];
            (*state != DirState::Ok, std::cmp::Reverse(folder.culled_ms), p.folder_id)
        });
        let mut seen = HashSet::new();
        photos.retain(|p| match &p.taken {
            Some(taken) => seen.insert((p.stem.clone(), taken.clone(), p.camera.clone())),
            None => true,
        });
        Ok((folders, photos))
    }

    /// 每张照片属于哪种鸟 / The species key of each photo.
    fn keys(&self, photos: &[Photo]) -> Vec<SpeciesKey> {
        let db = self.db();
        let mut ids: HashMap<String, Option<i64>> = HashMap::new();
        photos
            .iter()
            .map(|p| {
                let class_id = [&p.species_en, &p.species_cn]
                    .into_iter()
                    .flatten()
                    .find_map(|n| *ids.entry(n.clone()).or_insert_with(|| class_id_for_name(&db, n)));
                let key = match (class_id, p.species_en.as_ref().or(p.species_cn.as_ref())) {
                    (Some(id), _) => format!("id:{id}"),
                    (None, Some(name)) => format!("name:{}", name.to_lowercase()),
                    (None, None) => String::new(),
                };
                SpeciesKey { key, class_id }
            })
            .collect()
    }

    /// 拍过的鸟种，张数多的在前 / The species photographed, those with most photos first.
    pub fn species(&self) -> Result<Vec<SpeciesSummary>, String> {
        let (_, photos) = self.photos()?;
        let mut all: HashMap<String, (SpeciesSummary, HashSet<i64>)> = HashMap::new();
        for (k, p) in self.keys(&photos).into_iter().zip(&photos) {
            let (s, folders) = all.entry(k.key.clone()).or_insert_with(|| {
                let (cn, en) = (p.species_cn.clone(), p.species_en.clone());
                (SpeciesSummary { key: k.key, class_id: k.class_id, cn, en, photos: 0, folders: 0 }, HashSet::new())
            });
            s.photos += 1;
            folders.insert(p.folder_id);
        }
        let mut out: Vec<SpeciesSummary> =
            all.into_values().map(|(s, folders)| SpeciesSummary { folders: folders.len(), ..s }).collect();
        out.sort_by(|a, b| b.photos.cmp(&a.photos).then_with(|| a.key.cmp(&b.key)));
        Ok(out)
    }

    /// 一种鸟最好的照片，好的在前，同一幕只出一张。排名的范围是全部鸟片，不只这一种。
    /// 用户自己给的 4、5 星（引擎最多给 3 星）排在算出来的前面。
    ///
    /// The best photos of a species, one per moment, scored against all bird photos. The user's own 4
    /// and 5 stars, which the engine never gives, go before the computed order.
    pub fn best(&self, key: &str, limit: usize) -> Result<Vec<RankedPhoto>, String> {
        let (folders, photos) = self.photos()?;
        let measures: Vec<Measures> = photos.iter().map(|p| p.measures.clone()).collect();
        let keys = self.keys(&photos);
        let mut mine: Vec<(&Photo, rank::Score)> =
            photos.iter().zip(scores(&measures)).zip(&keys).filter(|(_, k)| k.key == key).map(|(p, _)| p).collect();
        let stars = |p: &Photo| if p.rating >= 4 { p.rating } else { 0 };
        mine.sort_by(|(a, x), (b, y)| {
            (stars(b), y.passes)
                .cmp(&(stars(a), x.passes))
                .then(y.q.total_cmp(&x.q))
                .then_with(|| (&a.taken, &a.stem).cmp(&(&b.taken, &b.stem)))
        });
        let mut shown: Vec<&Photo> = Vec::new();
        let mut out: Vec<RankedPhoto> = Vec::new();
        for (p, score) in mine {
            if let Some(i) = shown.iter().position(|q| same_moment(p, q)) {
                out[i].scene_photos += 1;
                continue;
            }
            let (folder, state) = &folders[&p.folder_id];
            let path = folder.path.join(&p.rel);
            let online = *state == DirState::Ok;
            // 张数够了还要看完，才知道每一幕有几张 / Past the limit, only the counts still matter.
            if out.len() >= limit || (online && !path.is_file()) {
                continue;
            }
            shown.push(p);
            out.push(RankedPhoto {
                path: text(&path),
                folder: text(&folder.path),
                stem: p.stem.clone(),
                online,
                rating: p.rating,
                score: score.q,
                passes: score.passes,
                sharpness: p.measures.sharpness(),
                aesthetics: p.measures.topiq,
                flying: p.measures.flying,
                focus: p.measures.focus.clone(),
                species_cn: p.species_cn.clone(),
                species_en: p.species_en.clone(),
                species_conf: p.species_conf,
                species_locked: p.species_locked,
                scene_photos: 1,
                taken: p.taken.clone(),
                lat: p.gps.map(|g| g.0),
                lon: p.gps.map(|g| g.1),
                bbox: p.bbox.clone(),
                head: p.head.clone(),
            });
        }
        Ok(out)
    }
}

struct SpeciesKey {
    key: String,
    class_id: Option<i64>,
}

/// 同一组连拍，或同一个文件夹里相隔不到 10 秒：引擎只把间隔极短的算连拍，同一只鸟的姿势几秒内变化不大。
/// One burst, or within ten seconds in one folder: the engine calls only the fastest shots a burst.
fn same_moment(a: &Photo, b: &Photo) -> bool {
    const SECONDS: i64 = 10;
    a.folder_id == b.folder_id
        && ((a.burst_id.is_some() && a.burst_id == b.burst_id)
            || a.seconds.zip(b.seconds).is_some_and(|(x, y)| (x - y).abs() <= SECONDS))
}

/// EXIF 时间换成秒，只用来算间隔 / An EXIF time in seconds, for intervals only.
fn exif_seconds(taken: &str) -> Option<i64> {
    let n: Vec<i64> =
        taken.split([':', '-', ' ', 'T', '.', '+', 'Z']).take(6).map(|p| p.parse().ok()).collect::<Option<_>>()?;
    let [y, m, d, h, min, s] = <[i64; 6]>::try_from(n).ok()?;
    if !(1..=9999).contains(&y) || !(1..=12).contains(&m) || !(1..=31).contains(&d) {
        return None;
    }
    // 把一月二月算作上一年，闰日就落在年末 / Counting from March puts the leap day last.
    let (y, m) = if m <= 2 { (y - 1, m + 9) } else { (y, m - 3) };
    let days = 365 * y + y / 4 - y / 100 + y / 400 + (153 * m + 2) / 5 + d;
    Some(days * 86_400 + h * 3_600 + min * 60 + s)
}

fn load_photos(db: &Connection) -> rusqlite::Result<Vec<Photo>> {
    let mut q = db.prepare("SELECT * FROM photo")?;
    let rows = q.query_map([], |r| {
        let taken: Option<String> = r.get("taken")?;
        let (lat, lon): (Option<f64>, Option<f64>) = (r.get("lat")?, r.get("lon")?);
        Ok(Photo {
            folder_id: r.get("folder_id")?,
            stem: r.get("stem")?,
            rel: r.get("rel")?,
            rating: r.get("rating")?,
            species_cn: r.get("species_cn")?,
            species_en: r.get("species_en")?,
            species_conf: r.get("species_conf")?,
            species_locked: r.get("species_locked")?,
            measures: Measures {
                head_sharp: r.get("head_sharp")?,
                iso: r.get("iso")?,
                eye: r.get("eye")?,
                beak: r.get("beak")?,
                confidence: r.get("confidence")?,
                topiq: r.get("topiq")?,
                flying: r.get("flying")?,
                focus: r.get("focus")?,
                exposure: r.get("exposure")?,
            },
            burst_id: r.get("burst_id")?,
            seconds: taken.as_deref().and_then(exif_seconds),
            taken,
            camera: r.get("camera")?,
            gps: lat.zip(lon),
            bbox: r.get("bbox")?,
            head: r.get("head")?,
        })
    })?;
    rows.collect()
}

/// 读一个 `report.db`：照片总数，和其中有鸟的。旧版本没有的列当作空；路径指到文件夹外的不要。
/// Reads a `report.db`: how many photos it holds, and those with a bird. Columns an older version
/// lacks count as empty; a photo whose path leads out of the folder is left out.
fn read_report(report: &Path) -> Result<(usize, Vec<Photo>), String> {
    let snap = open_settled(report)?;
    let err = |e: rusqlite::Error| e.to_string();
    let columns: HashSet<String> = snap
        .conn
        .prepare("PRAGMA table_info(photos)")
        .and_then(|mut q| q.query_map([], |r| r.get(1))?.collect())
        .map_err(err)?;
    if !columns.contains("filename") || !columns.contains("has_bird") {
        return Err("report.db has no usable photos table".into());
    }
    let total: i64 = snap.conn.query_row("SELECT count(*) FROM photos", [], |r| r.get(0)).map_err(err)?;
    const WANTED: [&str; 24] = [
        "filename", "current_path", "rating", "bird_species_cn", "bird_species_en", "birdid_confidence",
        "species_locked", "head_sharp", "iso", "left_eye", "right_eye", "beak", "confidence", "nima_score",
        "is_flying", "focus_status", "exposure_status", "burst_id", "date_time_original", "camera_model",
        "gps_latitude", "gps_longitude", "bird_bbox", "bird_head",
    ];
    let list: Vec<String> =
        WANTED.iter().map(|c| if columns.contains(*c) { c.to_string() } else { format!("NULL AS {c}") }).collect();
    let mut q = snap.conn.prepare(&format!("SELECT {} FROM photos WHERE has_bird", list.join(", "))).map_err(err)?;
    let rows = q
        .query_map([], |r| {
            // 列的类型不可信，读不出就当没有 / Column types are not to be trusted: unreadable counts as empty.
            let num = |c: &str| r.get::<_, Option<f64>>(c).ok().flatten();
            let int = |c: &str| r.get::<_, Option<i64>>(c).ok().flatten();
            let word = |c: &str| {
                let s = r.get::<_, Option<String>>(c).ok().flatten()?;
                Some(s.trim().to_string()).filter(|s| !s.is_empty())
            };
            let name: String = r.get("filename")?;
            Ok(Photo {
                folder_id: 0,
                stem: crate::superpicky::stem_key(&name),
                rel: word("current_path").unwrap_or(name).replace('\\', "/"),
                rating: int("rating").unwrap_or(0) as i32,
                species_cn: word("bird_species_cn"),
                species_en: word("bird_species_en"),
                species_conf: num("birdid_confidence"),
                species_locked: int("species_locked").unwrap_or(0) != 0,
                measures: Measures {
                    head_sharp: num("head_sharp"),
                    iso: num("iso"),
                    eye: num("left_eye").unwrap_or(0.0).max(num("right_eye").unwrap_or(0.0)),
                    beak: num("beak").unwrap_or(0.0),
                    confidence: num("confidence").unwrap_or(0.0),
                    topiq: num("nima_score"),
                    flying: int("is_flying").unwrap_or(0) != 0,
                    focus: word("focus_status"),
                    exposure: word("exposure_status"),
                },
                burst_id: int("burst_id"),
                taken: word("date_time_original"),
                seconds: None,
                camera: word("camera_model"),
                gps: num("gps_latitude").zip(num("gps_longitude")),
                bbox: word("bird_bbox"),
                head: word("bird_head"),
            })
        })
        .map_err(err)?;
    let photos: Vec<Photo> = rows.collect::<Result<_, _>>().map_err(err)?;
    Ok((total as usize, photos.into_iter().filter(|p| crate::superpicky::stays_inside(Path::new(&p.rel))).collect()))
}
