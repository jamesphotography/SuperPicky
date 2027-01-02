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
use serde::{Deserialize, Serialize};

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
-- 用户为一种鸟定的最佳；不随文件夹重新收录而清掉 / The user's choice per species; a new cull does not clear it.
CREATE TABLE IF NOT EXISTS chosen(
    species TEXT PRIMARY KEY,
    stem TEXT NOT NULL,
    taken TEXT,
    camera TEXT
);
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
    pub zh_tw: Option<String>,
    pub en: Option<String>,
    pub photos: usize,
    pub folders: usize,
}

#[derive(Deserialize, Clone, Copy, Debug, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Sort {
    #[default]
    Score,
    Sharpness,
    Aesthetics,
    Rating,
    Newest,
    Oldest,
}

/// 怎么列一种鸟的照片 / How to list the photos of a species.
#[derive(Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Query {
    pub sort: Sort,
    pub year: Option<String>,
    pub place: Option<String>,
    pub flying: bool,
    /// 同一幕只出最好的一张 / Only the best photo of each moment.
    pub collapse: bool,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct BestPhotos {
    pub photos: Vec<RankedPhoto>,
    /// 可选的年份（新的在前）、地点，和飞版张数；不随筛选变 / The choices on offer, whatever the filter.
    pub years: Vec<String>,
    pub places: Vec<String>,
    pub flying: usize,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct RankedPhoto {
    pub path: String,
    pub folder: String,
    pub stem: String,
    /// 用户定的最佳 / The user's choice for the species.
    pub chosen: bool,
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
    /// 国家或省州的代码 / Code of the state, or else the country.
    pub place: Option<String>,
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

/// 总库里统一的路径写法：和 [`normal`] 一样唯一，但不带 Windows 的 `\\?\` 前缀。这些路径会交给界面、引擎
/// 和外部程序，带前缀就和它们手里的对不上。
/// How the library writes paths: one spelling each, like [`normal`], but without the `\\?\` Windows adds. They go
/// to the front end, the engine and other programs, where a prefixed path would match nothing.
fn plain(path: &Path) -> PathBuf {
    crate::launch_open::strip_verbatim(normal(path))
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
        let dir = plain(dir);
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
                (SpeciesSummary { key: k.key, class_id: k.class_id, cn, zh_tw: None, en, photos: 0, folders: 0 }, HashSet::new())
            });
            s.photos += 1;
            folders.insert(p.folder_id);
        }
        let mut out: Vec<SpeciesSummary> =
            all.into_values().map(|(s, folders)| SpeciesSummary { folders: folders.len(), ..s }).collect();
        // 名字以对照库为准：同一种鸟在各次选片里可能写法不同 / Names as in the reference, as culls may spell them differently.
        let db = self.db();
        for s in &mut out {
            if let Some(known) = s.class_id.and_then(|id| crate::species_ref::species(&db, id)) {
                (s.cn, s.zh_tw, s.en) = (known.zh, known.zh_tw, Some(known.en));
            }
        }
        out.sort_by(|a, b| b.photos.cmp(&a.photos).then_with(|| a.key.cmp(&b.key)));
        Ok(out)
    }

    /// 一种鸟的全部照片，可以让同一幕只出一张。分数在全部鸟片里排，不只这一种。
    /// 按综合分排时，用户定的最佳在最前，接着是用户自己给的 4、5 星（引擎最多给 3 星）。
    /// `place_of`：坐标换成地点代码。
    ///
    /// Every photo of a species, or one per moment, scored against all bird
    /// photos. By score, the user's choice leads, then their own 4 and 5 stars, which the engine never
    /// gives. `place_of` turns coordinates into a place code.
    pub fn best(&self, key: &str, query: &Query, place_of: &dyn Fn(f64, f64) -> Option<String>) -> Result<BestPhotos, String> {
        let (folders, photos) = self.photos()?;
        let measures: Vec<Measures> = photos.iter().map(|p| p.measures.clone()).collect();
        let keys = self.keys(&photos);
        let chosen = self.chosen(key)?;
        let mut present = Present::default();
        let mut mine: Vec<Candidate> = photos
            .iter()
            .zip(scores(&measures))
            .zip(&keys)
            .filter(|(_, k)| k.key == key)
            .filter_map(|((photo, score), _)| {
                let (folder, state) = &folders[&photo.folder_id];
                let (path, online) = (photo_path(&folder.path, &photo.rel), *state == DirState::Ok);
                (!online || present.has(&path)).then(|| Candidate {
                    chosen: chosen.as_ref().is_some_and(|c| c.is(photo)),
                    place: photo.gps.and_then(|(lat, lon)| place_of(lat, lon)),
                    photo,
                    score,
                    path,
                    online,
                })
            })
            .collect();

        let mut years: Vec<String> = mine.iter().filter_map(|c| c.year()).map(str::to_string).collect();
        years.sort_unstable_by(|a, b| b.cmp(a));
        years.dedup();
        let mut places: Vec<String> = mine.iter().filter_map(|c| c.place.clone()).collect();
        places.sort_unstable();
        places.dedup();
        let flying = mine.iter().filter(|c| c.photo.measures.flying).count();
        mine.retain(|c| {
            (query.year.is_none() || query.year.as_deref() == c.year())
                && (query.place.is_none() || query.place == c.place)
                && (!query.flying || c.photo.measures.flying)
        });

        // 先按要看的顺序排，每一幕由排最前的那张代表；按时间排时由最好的代表，挑完再排时间。
        // Each moment is shown by whichever comes first in the order asked for. By time that would be
        // arbitrary, so the best is taken and only then put in order of time.
        mine.sort_by(|a, b| a.compare(b, query.sort));
        let mut shown: Vec<(Candidate, usize)> = Vec::new();
        for c in mine {
            match shown.iter_mut().find(|(s, _)| query.collapse && same_moment(c.photo, s.photo)) {
                Some((_, count)) => *count += 1,
                None => shown.push((c, 1)),
            }
        }
        if matches!(query.sort, Sort::Newest | Sort::Oldest) {
            // 同一秒里的连拍按文件名 / Shots within one second go by file name.
            shown.sort_by(|(a, _), (b, _)| (a.photo.seconds, &a.photo.stem).cmp(&(b.photo.seconds, &b.photo.stem)));
            if query.sort == Sort::Newest {
                shown.reverse();
            }
            shown.sort_by_key(|(c, _)| c.photo.seconds.is_none());
        }
        Ok(BestPhotos {
            photos: shown
                .into_iter()
                .map(|(c, moment)| c.ranked(&folders[&c.photo.folder_id].0.path, moment))
                .collect(),
            years,
            places,
            flying,
        })
    }

    /// 在结果浏览器里打开一种鸟时用：先对一遍这些文件夹，刚改星、改种搬动的照片才找得到。
    /// `before` 是刷新前的路径，还在的照片保持原来的顺序，免得改个星当前照片就跳走。
    ///
    /// For opening a species in the results browser. Its folders are checked first, so photos just
    /// moved by a rating or a new name are found. `before` holds the paths of the listing being
    /// refreshed: photos still there keep their order, or a new rating would swap the one on screen.
    pub fn listed(
        &self,
        key: &str,
        query: &Query,
        place_of: &dyn Fn(f64, f64) -> Option<String>,
        before: &[String],
    ) -> Result<BestPhotos, String> {
        let folders: std::collections::BTreeSet<PathBuf> =
            self.best(key, query, place_of)?.photos.into_iter().map(|p| PathBuf::from(p.folder)).collect();
        for dir in &folders {
            if let Err(e) = self.sync(dir) {
                eprintln!("bird library: {}: {e}", dir.display());
            }
        }
        let mut found = self.best(key, query, place_of)?;
        // 整理只在选片文件夹内搬动，所以按「文件夹 + 文件名」认 / Sorting moves photos only within their culled folder.
        let mut place = HashMap::new();
        for (i, path) in before.iter().enumerate() {
            let owner = folders.iter().filter(|f| Path::new(path).starts_with(f)).max_by_key(|f| f.as_os_str().len());
            if let Some(owner) = owner {
                place.entry((text(owner), crate::superpicky::stem_key(path))).or_insert(i);
            }
        }
        found.photos.sort_by_key(|p| {
            place.get(&(p.folder.clone(), crate::superpicky::stem_key(&p.path))).copied().unwrap_or(usize::MAX)
        });
        Ok(found)
    }

    fn chosen(&self, key: &str) -> Result<Option<Chosen>, String> {
        self.db()
            .query_row("SELECT stem, taken, camera FROM chosen WHERE species = ?1", [key], |r| {
                Ok(Chosen { stem: r.get(0)?, taken: r.get(1)?, camera: r.get(2)? })
            })
            .optional()
            .map_err(|e| e.to_string())
    }

    /// 把 `photo` 定为这种鸟的最佳；`None` 取消 / Makes `photo` the choice for a species; `None` clears it.
    pub fn choose(&self, key: &str, photo: Option<&Path>) -> Result<(), String> {
        let Some(path) = photo else {
            return self.db().execute("DELETE FROM chosen WHERE species = ?1", [key]).map(|_| ()).map_err(|e| e.to_string());
        };
        let found = self.find(path).ok_or("photo is not in the bird library")?;
        self.db()
            .execute(
                "INSERT OR REPLACE INTO chosen(species, stem, taken, camera)
                 SELECT ?1, stem, taken, camera FROM photo WHERE folder_id = ?2 AND stem = ?3",
                params![key, found.0, found.1],
            )
            .map(|_| ())
            .map_err(|e| e.to_string())
    }

    /// 照片改名后，定过的最佳跟着改；在重新收录之前调用 / Keeps a choice after a rename; call before the next sync.
    pub fn renamed(&self, pairs: &[(PathBuf, PathBuf)]) {
        for (from, to) in pairs {
            let Some((folder, stem)) = self.find(from) else { continue };
            let new = crate::superpicky::stem_key(&text(to));
            let done = self.db().execute(
                "UPDATE chosen SET stem = ?1 FROM photo p
                 WHERE p.folder_id = ?2 AND p.stem = ?3
                   AND chosen.stem = p.stem AND chosen.taken IS p.taken AND chosen.camera IS p.camera",
                params![new, folder, stem],
            );
            if let Err(e) = done {
                eprintln!("bird library: renamed: {e}");
            }
        }
    }

    /// 一张照片在总库里的位置：文件夹编号和文件名 / Where a photo is listed: folder id and stem.
    fn find(&self, path: &Path) -> Option<(i64, String)> {
        let stem = crate::superpicky::stem_key(&text(path));
        let path = plain(path);
        let folders = self.folder_rows().ok()?;
        // 选片文件夹可以套着，取最里面的 / Culled folders may nest: the innermost counts.
        let folder = folders.iter().filter(|f| path.starts_with(&f.path)).max_by_key(|f| f.path.components().count())?;
        self.db()
            .query_row("SELECT 1 FROM photo WHERE folder_id = ?1 AND stem = ?2", params![folder.id, stem], |_| Ok(()))
            .ok()?;
        Some((folder.id, stem))
    }
}

/// `rel` 里一律是 `/`，换成系统的分隔符，和其他地方的路径一致。要整体接一次：逐段接的话，
/// Windows 上中间的 `D:` 会跳到别的盘，绕过 `stays_inside`。
/// `rel` always uses `/`; switch to the system's separator, like paths elsewhere. Joined in one go:
/// part by part, a `D:` in the middle would jump to another drive on Windows, past `stays_inside`.
fn photo_path(folder: &Path, rel: &str) -> PathBuf {
    folder.join(rel.replace('/', std::path::MAIN_SEPARATOR_STR))
}

struct Chosen {
    stem: String,
    taken: Option<String>,
    camera: Option<String>,
}

impl Chosen {
    fn is(&self, p: &Photo) -> bool {
        self.stem == p.stem && self.taken == p.taken && self.camera == p.camera
    }
}

/// 一次查询里的一张照片 / A photo within one query.
struct Candidate<'a> {
    photo: &'a Photo,
    score: rank::Score,
    path: PathBuf,
    online: bool,
    chosen: bool,
    place: Option<String>,
}

impl Candidate<'_> {
    fn year(&self) -> Option<&str> {
        self.photo.seconds.and(self.photo.taken.as_deref()?.get(..4))
    }

    /// 谁排前面；同分时比综合分，再比时间，结果每次都一样。
    /// Which goes first; ties fall back to the score and then the time, so the order is stable.
    fn compare(&self, other: &Self, sort: Sort) -> std::cmp::Ordering {
        let high = |a: Option<f64>, b: Option<f64>| b.unwrap_or(f64::NEG_INFINITY).total_cmp(&a.unwrap_or(f64::NEG_INFINITY));
        let (a, b) = (&self.photo.measures, &other.photo.measures);
        let stars = |c: &Self| if c.photo.rating >= 4 { c.photo.rating } else { 0 };
        let by_score = (other.chosen, stars(other), other.score.passes)
            .cmp(&(self.chosen, stars(self), self.score.passes))
            .then(other.score.q.total_cmp(&self.score.q))
            .then_with(|| (&self.photo.taken, &self.photo.stem).cmp(&(&other.photo.taken, &other.photo.stem)));
        match sort {
            Sort::Score | Sort::Newest | Sort::Oldest => by_score,
            Sort::Sharpness => high(a.sharpness(), b.sharpness()).then(by_score),
            Sort::Aesthetics => high(a.topiq, b.topiq).then(by_score),
            Sort::Rating => other.photo.rating.cmp(&self.photo.rating).then(by_score),
        }
    }

    fn ranked(&self, folder: &Path, moment: usize) -> RankedPhoto {
        let p = self.photo;
        RankedPhoto {
            path: text(&self.path),
            folder: text(folder),
            stem: p.stem.clone(),
            chosen: self.chosen,
            online: self.online,
            rating: p.rating,
            score: self.score.q,
            passes: self.score.passes,
            sharpness: p.measures.sharpness(),
            aesthetics: p.measures.topiq,
            flying: p.measures.flying,
            focus: p.measures.focus.clone(),
            species_cn: p.species_cn.clone(),
            species_en: p.species_en.clone(),
            species_conf: p.species_conf,
            species_locked: p.species_locked,
            scene_photos: moment,
            taken: p.taken.as_deref().and_then(crate::atlas::db::normalize_exif_datetime),
            place: self.place.clone(),
            bbox: p.bbox.clone(),
            head: p.head.clone(),
        }
    }
}

/// 照片还在不在。一个文件夹只列一次，网络硬盘上比逐个查快得多。
/// Whether photos are still there, listing each folder once: far quicker than asking one by one on a
/// network drive.
#[derive(Default)]
struct Present(HashMap<PathBuf, HashSet<std::ffi::OsString>>);

impl Present {
    fn has(&mut self, path: &Path) -> bool {
        let (Some(dir), Some(name)) = (path.parent(), path.file_name()) else { return false };
        let names = self.0.entry(dir.to_path_buf()).or_insert_with(|| {
            std::fs::read_dir(dir).map(|d| d.flatten().map(|e| e.file_name()).collect()).unwrap_or_default()
        });
        // 大小写或 Unicode 写法不同时，名单里没有但文件在 / The listing may spell the name differently.
        names.contains(name) || path.is_file()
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
