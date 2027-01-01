//! 「待复核」：一次导入的照片是一批，由一组日期文件夹组成；记住每张照片看过没有。
//! 打开时重新列出这些文件夹，不记照片路径：改星级、改鸟种会搬动照片。
//! 「已看」按「日期文件夹 + 文件名」存，照片换了子文件夹仍然有效。
//!
//! Photos waiting to be reviewed. The photos of an import form a batch: a set of day folders,
//! listed afresh when opened, as ratings and species changes move photos around. Which photos
//! were seen is kept by day folder and file name, so it survives those moves.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};

use rusqlite::{Connection, params};
use serde::Serialize;

use crate::import_ledger::{Ledger, logged, normal, text};
use crate::scanner::{self, Listing};

/// `key` 是规范化路径，只用来比较；`dir` 是原样路径，用来打开和显示（Windows 的规范化路径带 `\\?\`）。
/// `key` is the resolved path, for comparing only; `dir` is as given, to open and show (a resolved
/// Windows path starts with `\\?\`).
pub(crate) const SCHEMA: &str = "
    CREATE TABLE IF NOT EXISTS review(id INTEGER PRIMARY KEY AUTOINCREMENT, closed INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS review_dir(
        review_id INTEGER NOT NULL, key TEXT NOT NULL, dir TEXT NOT NULL, PRIMARY KEY(review_id, key));
    CREATE INDEX IF NOT EXISTS review_dir_key ON review_dir(key);
    CREATE TABLE IF NOT EXISTS seen(key TEXT NOT NULL, name TEXT NOT NULL, PRIMARY KEY(key, name));";

/// 还没收尾的一批 / A batch still to be reviewed.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Review {
    pub id: i64,
    pub dirs: Vec<PathBuf>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum DirState {
    Ok,
    /// 硬盘没接上 / Its drive is not connected.
    Offline,
    /// 改名或删除了 / Renamed or deleted.
    Missing,
}

fn seen_name(name: &str) -> String {
    name.to_lowercase()
}

/// `path` 所在的批次文件夹（最贴近的一层）和文件名 / The nearest batch folder above `path`, and its name.
fn place(db: &Connection, path: &Path) -> rusqlite::Result<Option<(String, String)>> {
    let (Some(parent), Some(name)) = (path.parent(), path.file_name()) else { return Ok(None) };
    Ok(owner(db, parent)?.map(|key| (key, seen_name(&name.to_string_lossy()))))
}

/// `dir` 本身或最贴近的上级批次文件夹，收尾了的也算 / `dir` or the nearest batch folder above it,
/// finished batches included.
fn owner(db: &Connection, dir: &Path) -> rusqlite::Result<Option<String>> {
    let mut known = db.prepare_cached("SELECT 1 FROM review_dir WHERE key = ?1")?;
    for dir in normal(dir).ancestors() {
        let key = text(dir);
        if known.exists([&key])? {
            return Ok(Some(key));
        }
    }
    Ok(None)
}

/// 列着 `dir` 或它上级的未收尾批次 / The open batch that lists `dir` or a folder above it.
fn open_batch(db: &Connection, dir: &Path) -> rusqlite::Result<Option<i64>> {
    let mut q = db.prepare_cached(
        "SELECT max(d.review_id) FROM review_dir d JOIN review r ON r.id = d.review_id
         WHERE d.key = ?1 AND r.closed = 0",
    )?;
    for dir in normal(dir).ancestors() {
        if let Some(id) = q.query_row([text(dir)], |r| r.get::<_, Option<i64>>(0))? {
            return Ok(Some(id));
        }
    }
    Ok(None)
}

/// `dir` 里面还有别的选过片的文件夹：多半是图库的上级 / Other culled folders lie in `dir`: most
/// likely it is a folder of the whole library.
#[cfg(feature = "culling")]
fn holds_culled_folders(dir: &Path) -> bool {
    walkdir::WalkDir::new(dir)
        .min_depth(1)
        .into_iter()
        .filter_entry(|e| e.file_type().is_dir() && !e.file_name().to_string_lossy().starts_with('.'))
        .flatten()
        .any(|e| crate::cull_folder::has_results(e.path()))
}

pub(crate) fn unsee(db: &Connection, day_dir: &Path, name: &str) -> rusqlite::Result<usize> {
    let Some((key, name)) = place(db, &day_dir.join(name))? else { return Ok(0) };
    db.execute("DELETE FROM seen WHERE key = ?1 AND name = ?2", params![key, name])
}

/// 改名的照片仍算看过；先全部取出再写，互换名字也不会串。
/// Renamed photos stay seen. All are read before any is written, so swapped names do not mix.
pub(crate) fn rename_seen(db: &mut Connection, pairs: &[(PathBuf, PathBuf)]) -> rusqlite::Result<()> {
    let tx = db.transaction()?;
    let mut moved = Vec::new();
    for (old, new) in pairs {
        let Some((key, name)) = place(&tx, old)? else { continue };
        if tx.execute("DELETE FROM seen WHERE key = ?1 AND name = ?2", [&key, &name])? > 0 {
            moved.push(new);
        }
    }
    for new in moved {
        if let Some((key, name)) = place(&tx, new)? {
            tx.execute("INSERT OR IGNORE INTO seen(key, name) VALUES (?1, ?2)", [&key, &name])?;
        }
    }
    tx.commit()
}

impl Ledger {
    /// 导入写入过照片的文件夹进入「待复核」：已有文件夹在某一批里就并入那一批，否则新建。
    /// Folders an import put photos in: joined to the open batch that has one of them already,
    /// else a new batch.
    pub fn add_to_review(&self, dirs: &[PathBuf]) {
        if dirs.is_empty() {
            return;
        }
        let mut db = self.db.lock().unwrap();
        logged("review", (|| {
            let tx = db.transaction()?;
            let mut fresh = Vec::new();
            let mut batch: Option<i64> = None;
            for dir in dirs {
                match open_batch(&tx, dir)? {
                    Some(id) => batch = batch.max(Some(id)),
                    None => fresh.push((text(&normal(dir)), dir)),
                }
            }
            if !fresh.is_empty() {
                let id = match batch {
                    Some(id) => id,
                    None => {
                        tx.execute("INSERT INTO review DEFAULT VALUES", [])?;
                        tx.last_insert_rowid()
                    }
                };
                for (key, dir) in fresh {
                    tx.execute(
                        "INSERT OR IGNORE INTO review_dir(review_id, key, dir) VALUES (?1, ?2, ?3)",
                        params![id, key, text(dir)],
                    )?;
                }
            }
            tx.commit()
        })());
    }

    /// 刚选过片的文件夹进入「待复核」，一起选的是一批。里面还有别的选过片的文件夹时不加
    /// （那是图库的上级，会把整个图库列进来），返回这些没加的。
    ///
    /// Folders just culled go on the review list, one batch for those culled together. A folder
    /// that holds other culled ones is left out, as it would list the whole library; those are
    /// returned.
    #[cfg(feature = "culling")]
    pub fn add_culled(&self, dirs: &[PathBuf]) -> Vec<PathBuf> {
        let listed = |dir: &Path| {
            let db = self.db.lock().unwrap();
            logged("review", open_batch(&db, dir)).flatten().is_some()
        };
        let (left_out, add): (Vec<PathBuf>, Vec<PathBuf>) = dirs
            .iter()
            .filter(|d| crate::cull_folder::has_results(d) && !listed(d))
            .cloned()
            .partition(|d| holds_culled_folders(d));
        self.add_to_review(&add);
        left_out
    }

    /// 还没收尾的批次，新的在前 / The open batches, newest first.
    pub fn reviews(&self) -> Vec<Review> {
        let db = self.db.lock().unwrap();
        let rows: Option<Vec<(i64, String)>> = logged(
            "reviews",
            db.prepare_cached(
                "SELECT r.id, d.dir FROM review r JOIN review_dir d ON d.review_id = r.id
                 WHERE r.closed = 0 ORDER BY r.id, d.dir",
            )
            .and_then(|mut q| q.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect()),
        );
        let mut by_id: BTreeMap<i64, Vec<PathBuf>> = BTreeMap::new();
        for (id, dir) in rows.unwrap_or_default() {
            by_id.entry(id).or_default().push(dir.into());
        }
        by_id.into_iter().rev().map(|(id, dirs)| Review { id, dirs }).collect()
    }

    /// 导入或选过片的所有文件夹，收尾的也算 / Every folder imported or culled, closed batches included.
    #[cfg(feature = "culling")]
    pub fn known_folders(&self) -> Vec<PathBuf> {
        let db = self.db.lock().unwrap();
        let dirs: Option<Vec<String>> = logged(
            "known folders",
            db.prepare_cached("SELECT DISTINCT dir FROM review_dir ORDER BY dir")
                .and_then(|mut q| q.query_map([], |r| r.get(0))?.collect()),
        );
        dirs.unwrap_or_default().into_iter().map(PathBuf::from).collect()
    }

    /// 不再列出这一批。照片、文件夹和已看记录都不动。
    /// Takes the batch off the list. Photos, folders and what was seen stay as they are.
    pub fn close_review(&self, id: i64) {
        let db = self.db.lock().unwrap();
        logged("close review", db.execute("UPDATE review SET closed = 1 WHERE id = ?1", [id]));
    }

    /// 这些照片看过了；不属于任何一批的忽略 / These photos were seen; those in no batch are ignored.
    pub fn see(&self, paths: &[PathBuf]) {
        let mut db = self.db.lock().unwrap();
        logged("see", (|| {
            let tx = db.transaction()?;
            for path in paths {
                if let Some((key, name)) = place(&tx, path)? {
                    tx.execute("INSERT OR IGNORE INTO seen(key, name) VALUES (?1, ?2)", [&key, &name])?;
                }
            }
            tx.commit()
        })());
    }

    /// `dir` 里看过的文件名（小写）/ Names seen in `dir`, in lower case.
    pub fn seen_in(&self, dir: &Path) -> HashSet<String> {
        let db = self.db.lock().unwrap();
        logged(
            "seen",
            db.prepare_cached("SELECT name FROM seen WHERE key = ?1")
                .and_then(|mut q| q.query_map([text(&normal(dir))], |r| r.get(0))?.collect()),
        )
        .unwrap_or_default()
    }

    /// 每张看过没有，和 [`Ledger::see`] 用同一个文件夹对照 / Whether each was seen, looked up
    /// under the same folder [`Ledger::see`] keeps it under.
    fn seen_flags(&self, paths: &[PathBuf]) -> Vec<bool> {
        let mut names: HashMap<&Path, HashSet<String>> = HashMap::new();
        paths
            .iter()
            .map(|path| {
                let (Some(parent), Some(name)) = (path.parent(), path.file_name()) else { return false };
                names
                    .entry(parent)
                    .or_insert_with(|| {
                        let key = logged("seen", owner(&self.db.lock().unwrap(), parent)).flatten();
                        key.map(|k| self.seen_in(Path::new(&k))).unwrap_or_default()
                    })
                    .contains(&seen_name(&name.to_string_lossy()))
            })
            .collect()
    }
}

/// 分清「硬盘没接上」和「文件夹没了」/ Tells an unplugged drive from a folder that is gone.
pub fn dir_state(dir: &Path) -> DirState {
    if dir.is_dir() {
        return DirState::Ok;
    }
    let parts: Vec<_> = dir.components().collect();
    // macOS 的外接盘是 `/Volumes/名字`；Windows 是盘符或网络共享。
    // External drives: `/Volumes/NAME` on macOS, a drive letter or share on Windows.
    let depth = if dir.starts_with("/Volumes") { 3 } else if cfg!(windows) { 2 } else { 1 };
    let drive: PathBuf = parts.iter().take(depth).collect();
    if drive.exists() { DirState::Missing } else { DirState::Offline }
}

fn slashes(path: &str) -> String {
    if cfg!(windows) { path.replace('\\', "/") } else { path.to_string() }
}

/// 一批里的照片和它们看过没有 / The photos of a batch, and which were seen.
pub struct BatchListing {
    pub listing: Listing,
    pub seen: Vec<bool>,
}

/// 列出各文件夹（含子文件夹）。条目的 `rel` 是完整路径，用 `/` 分隔，和收藏夹一样。
/// 列不出来的文件夹跳过；一个都列不出来时报错。
///
/// Lists the folders with their subfolders. Each `rel` is a full path with `/`, as in collections.
/// Folders that cannot be listed are left out; it is an error only when none can.
pub fn list_batch(ledger: &Ledger, dirs: &[PathBuf], show_hidden: bool, show_exports: bool) -> std::io::Result<BatchListing> {
    let mut all = Listing { entries: Vec::new(), paths: Vec::new(), xmp: Vec::new() };
    let mut listed: HashSet<PathBuf> = HashSet::new();
    let mut problem = None;
    let mut any = false;
    for dir in dirs {
        let part = match scanner::list(dir, true, show_hidden, show_exports) {
            Ok(part) => part,
            Err(e) => {
                problem = Some(std::io::Error::new(e.kind(), format!("{}: {e}", dir.display())));
                continue;
            }
        };
        any = true;
        let base = slashes(&text(dir));
        let base = base.trim_end_matches('/');
        for ((mut entry, path), xmp) in part.entries.into_iter().zip(part.paths).zip(part.xmp) {
            if !listed.insert(path.clone()) {
                continue;
            }
            entry.rel = format!("{base}/{}", entry.rel);
            all.entries.push(entry);
            all.paths.push(path);
            all.xmp.push(xmp);
        }
    }
    match problem {
        Some(e) if !any => Err(e),
        _ => {
            let seen = ledger.seen_flags(&all.paths);
            Ok(sorted(all, seen))
        }
    }
}

fn sorted(l: Listing, seen: Vec<bool>) -> BatchListing {
    let mut rows: Vec<_> = l.entries.into_iter().zip(l.paths).zip(l.xmp).zip(seen).collect();
    rows.sort_by(|a, b| a.0.0.0.rel.cmp(&b.0.0.0.rel));
    let mut out = Listing { entries: Vec::new(), paths: Vec::new(), xmp: Vec::new() };
    let mut seen = Vec::new();
    for (((entry, path), xmp), s) in rows {
        out.entries.push(entry);
        out.paths.push(path);
        out.xmp.push(xmp);
        seen.push(s);
    }
    BatchListing { listing: out, seen }
}

/// 卡片上的一批 / A batch as its card shows it.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchInfo {
    pub id: i64,
    pub dirs: Vec<String>,
    /// 与 `dirs` 对应 / One per entry of `dirs`.
    pub states: Vec<DirState>,
    /// 照片数，不含视频 / Photos, videos left out.
    pub total: usize,
    pub seen: usize,
    /// 每个找得到的文件夹都选过片 / Every folder found has been culled.
    pub culled: bool,
}

pub fn batch_info(ledger: &Ledger, review: &Review, show_hidden: bool, show_exports: bool) -> BatchInfo {
    let states: Vec<DirState> = review.dirs.iter().map(|d| dir_state(d)).collect();
    let (mut total, mut seen) = (0, 0);
    if let Ok(b) = list_batch(ledger, &review.dirs, show_hidden, show_exports) {
        for (e, s) in b.listing.entries.iter().zip(&b.seen) {
            total += usize::from(!e.is_video);
            seen += usize::from(!e.is_video && *s);
        }
    }
    let mut found = review.dirs.iter().zip(&states).filter(|(_, s)| **s == DirState::Ok).map(|(d, _)| d);
    BatchInfo {
        id: review.id,
        dirs: review.dirs.iter().map(|d| text(d)).collect(),
        total,
        seen,
        // 只看这一天自己的记录：上级文件夹选过不算 / Its own results only, not those of a folder above.
        culled: found.all(|d| crate::cull_folder::has_results(d)),
        states,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::import_ledger::Entry;
    use crate::testutil::TempDir;

    fn file_name(rel: &str) -> &str {
        rel.rsplit('/').next().unwrap_or(rel)
    }

    struct Setup {
        dir: TempDir,
        ledger: Ledger,
    }

    impl Setup {
        fn new(name: &str) -> Self {
            let dir = TempDir::new(name);
            let ledger = Ledger::open(&dir.path().join("workflow.sqlite")).unwrap();
            Self { dir, ledger }
        }
        fn day(&self, name: &str) -> PathBuf {
            let d = self.dir.path().join("photos").join(name);
            std::fs::create_dir_all(&d).unwrap();
            d
        }
        fn photo(&self, dir: &Path, name: &str) -> PathBuf {
            std::fs::create_dir_all(dir).unwrap();
            let p = dir.join(name);
            std::fs::write(&p, b"photo").unwrap();
            p
        }
        /// (文件名, 看过没有) / (file name, seen).
        fn list(&self, dirs: &[PathBuf]) -> Vec<(String, bool)> {
            let b = list_batch(&self.ledger, dirs, false, false).unwrap();
            b.listing.entries.iter().zip(b.seen).map(|(e, s)| (file_name(&e.rel).to_string(), s)).collect()
        }
    }

    #[test]
    fn an_import_of_known_days_joins_their_batch() {
        let s = Setup::new("review-join");
        let (a, b, c) = (s.day("2026-12-25"), s.day("2026-12-26"), s.day("2026-12-27"));
        s.ledger.add_to_review(&[]);
        assert!(s.ledger.reviews().is_empty());
        s.ledger.add_to_review(std::slice::from_ref(&a));
        s.ledger.add_to_review(std::slice::from_ref(&b));
        s.ledger.add_to_review(&[b.clone(), c.clone()]);
        s.ledger.add_to_review(std::slice::from_ref(&a));
        let got: Vec<_> = s.ledger.reviews().into_iter().map(|r| r.dirs).collect();
        assert_eq!(got, [vec![b, c], vec![a]], "newest first");
    }

    #[test]
    fn a_closed_batch_is_not_joined_but_what_was_seen_stays() {
        let s = Setup::new("review-close");
        let day = s.day("2026-12-27");
        let old = s.photo(&day, "A.NEF");
        s.ledger.add_to_review(std::slice::from_ref(&day));
        s.ledger.see(&[old]);
        let first = s.ledger.reviews()[0].id;
        s.ledger.close_review(first);
        assert!(s.ledger.reviews().is_empty());
        s.photo(&day, "B.NEF");
        s.ledger.add_to_review(std::slice::from_ref(&day));
        assert_ne!(s.ledger.reviews()[0].id, first);
        assert_eq!(s.list(&[day]), [("A.NEF".into(), true), ("B.NEF".into(), false)]);
    }

    #[test]
    fn seen_survives_subfolders_and_renames() {
        let s = Setup::new("review-seen");
        let day = s.day("2026-12-27");
        let (a, b) = (s.photo(&day, "A.NEF"), s.photo(&day, "B.NEF"));
        let elsewhere = s.photo(&s.day("other"), "A.NEF");
        s.ledger.add_to_review(std::slice::from_ref(&day));
        s.ledger.see(&[a.clone(), elsewhere]);
        assert!(s.ledger.seen_in(&s.day("other")).is_empty(), "in no batch");

        let robin = day.join("Robin");
        std::fs::create_dir_all(&robin).unwrap();
        std::fs::rename(&a, robin.join("A.NEF")).unwrap();
        assert_eq!(s.list(std::slice::from_ref(&day)), [("B.NEF".into(), false), ("A.NEF".into(), true)]);

        // Names swapped: the seen one is now B.
        s.ledger.renamed(&[(robin.join("A.NEF"), robin.join("B.NEF")), (b, day.join("A.NEF"))]);
        assert_eq!(s.ledger.seen_in(&day), HashSet::from(["b.nef".to_string()]));
    }

    #[test]
    fn another_photo_imported_to_the_same_place_is_unseen() {
        let s = Setup::new("review-new-photo");
        let day = s.day("2026-12-27");
        let a = s.photo(&day, "A.NEF");
        s.ledger.add_to_review(std::slice::from_ref(&day));
        s.ledger.see(&[a]);
        s.ledger.record(&Entry {
            dest_root: s.dir.path().join("photos"),
            day_dir: day.clone(),
            name: "A.NEF".into(),
            size: 9,
            mtime_ms: 1,
            stored: "A.NEF".into(),
        });
        assert_eq!(s.list(&[day]), [("A.NEF".into(), false)]);
    }

    #[cfg(feature = "culling")]
    fn culled(dir: &Path) {
        std::fs::create_dir_all(dir.join(".superpicky")).unwrap();
        std::fs::write(dir.join(".superpicky").join("report.db"), b"").unwrap();
    }

    #[cfg(feature = "culling")]
    #[test]
    fn culled_folders_form_a_batch_once() {
        let s = Setup::new("review-culled");
        let (a, b, empty) = (s.day("a"), s.day("b"), s.day("not culled"));
        culled(&a);
        culled(&b);
        assert!(s.ledger.add_culled(&[a.clone(), b.clone(), empty]).is_empty());
        assert_eq!(s.ledger.reviews().into_iter().map(|r| r.dirs).collect::<Vec<_>>(), [vec![a.clone(), b]]);
        // Culled again, or a folder inside one that is listed already.
        let inner = s.day("a").join("Robin");
        culled(&inner);
        assert!(s.ledger.add_culled(&[inner]).is_empty());
        assert_eq!(s.ledger.reviews().len(), 1);
        assert_eq!(s.ledger.reviews()[0].dirs.len(), 2);
        s.ledger.close_review(s.ledger.reviews()[0].id);
        std::fs::remove_dir_all(a.join("Robin")).unwrap();
        s.ledger.add_culled(std::slice::from_ref(&a));
        assert_eq!(s.ledger.reviews()[0].dirs, [a], "finished, then culled again");
    }

    #[cfg(feature = "culling")]
    #[test]
    fn a_folder_above_other_culled_ones_is_left_out() {
        let s = Setup::new("review-library");
        let day = s.day("2026").join("2026-12-27");
        culled(&day);
        let library = s.day("2026");
        culled(&library);
        assert_eq!(s.ledger.add_culled(std::slice::from_ref(&library)), [library]);
        assert!(s.ledger.reviews().is_empty());
    }

    #[test]
    fn photos_of_an_earlier_batch_further_in_can_be_seen() {
        let s = Setup::new("review-inner");
        let day = s.day("trip").join("2026-12-27");
        let a = s.photo(&day, "A.NEF");
        s.ledger.add_to_review(std::slice::from_ref(&day));
        s.ledger.close_review(s.ledger.reviews()[0].id);
        let trip = s.day("trip");
        s.ledger.add_to_review(std::slice::from_ref(&trip));
        s.ledger.see(&[a]);
        assert_eq!(s.list(&[trip]), [("A.NEF".into(), true)]);
    }

    #[test]
    fn a_batch_lists_full_paths_once_and_keeps_what_it_can_reach() {
        let s = Setup::new("review-list");
        let (a, b) = (s.day("2026-12-26"), s.day("2026-12-27"));
        let first = s.photo(&a.join("Robin"), "A.NEF");
        s.photo(&b, "B.NEF");
        let gone = s.dir.path().join("photos").join("gone");
        // The outer folder holds both days: nothing is listed twice.
        let outer = s.dir.path().join("photos");
        let l = list_batch(&s.ledger, &[b, outer, gone.clone(), a], false, false).unwrap().listing;
        assert_eq!(l.entries.len(), 2);
        assert_eq!(l.entries[0].rel, slashes(&text(&first)));
        assert_eq!(Path::new(&l.entries[0].rel), first);
        assert_eq!(l.paths[0], first);
        assert!(list_batch(&s.ledger, &[gone], false, false).is_err());
    }

    #[test]
    fn the_card_counts_photos_and_tells_missing_folders() {
        let s = Setup::new("review-info");
        let day = s.day("2026-12-27");
        let a = s.photo(&day, "A.NEF");
        s.photo(&day, "B.NEF");
        s.photo(&day, "C.MP4");
        let gone = s.dir.path().join("photos").join("gone");
        s.ledger.add_to_review(&[day.clone(), gone]);
        s.ledger.see(&[a]);
        let info = batch_info(&s.ledger, &s.ledger.reviews()[0], false, false);
        assert_eq!((info.total, info.seen), (2, 1));
        assert_eq!(info.states, [DirState::Ok, DirState::Missing]);
        assert!(!info.culled);
        std::fs::create_dir_all(day.join(".superpicky")).unwrap();
        std::fs::write(day.join(".superpicky").join("report.db"), b"").unwrap();
        assert!(batch_info(&s.ledger, &s.ledger.reviews()[0], false, false).culled);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn an_unplugged_drive_is_not_a_missing_folder() {
        assert_eq!(dir_state(Path::new("/Volumes/no-such-drive-5f3a/2026-12-27")), DirState::Offline);
    }
}
