//! 导入台账：记下每个导入过的文件存成了什么名字、在哪个日期文件夹，以及是否被用户删掉。
//! 选鸟会把照片搬进子文件夹、改写元数据，只看目标位置认不出「已经导入过」。
//! 台账只用来避免重复导入：读写失败只记日志，结果是多导一份，不会漏导。
//!
//! Import ledger: under what name and in which day folder every imported file was stored, and
//! whether the user has deleted it. Culling moves photos into subfolders and rewrites metadata,
//! so the destination alone no longer tells "already imported". A failure here is logged only:
//! at worst a file is copied again, never left out.

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use rusqlite::{Connection, params};

/// 卡上与台账里的修改时间允许差这么多（exFAT / FAT 的精度是 2 秒）。
/// Allowed difference of modification times (FAT keeps two seconds).
pub const MTIME_TOLERANCE_MS: u64 = 2_000;

/// 导入成功的一个文件 / One imported file.
#[derive(Clone, Debug)]
pub struct Entry {
    pub dest_root: PathBuf,
    /// 照片的日期文件夹（视频也记这一层，不含 `Video`）/ The day folder, also for videos.
    pub day_dir: PathBuf,
    /// 卡上的名字、大小、修改时间 / Name, size and time on the card.
    pub name: String,
    pub size: u64,
    pub mtime_ms: u64,
    /// 存到硬盘上的名字（重名时带 `-2`）/ Name on disk (`-2` after a collision).
    pub stored: String,
}

/// 台账里对得上的一条 / A matching ledger row.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Known {
    pub day_dir: PathBuf,
    pub stored: String,
    /// 用户在本软件里删掉了 / Deleted by the user in this app.
    pub discarded: bool,
}

pub struct Ledger {
    /// 「待复核」也存在这个库里（`review.rs`）/ `review.rs` keeps its tables in here too.
    pub(crate) db: Mutex<Connection>,
}

/// 同一个文件夹只有一种写法：已存在的部分取真实路径，其余原样接上。
/// One spelling per folder: the existing part resolved, the rest appended.
pub(crate) fn normal(path: &Path) -> PathBuf {
    for dir in path.ancestors() {
        if let Ok(real) = dir.canonicalize() {
            return match path.strip_prefix(dir) {
                Ok(rest) if !rest.as_os_str().is_empty() => real.join(rest),
                _ => real,
            };
        }
    }
    path.to_path_buf()
}

pub(crate) fn text(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

pub(crate) fn logged<T>(what: &str, res: rusqlite::Result<T>) -> Option<T> {
    res.map_err(|e| eprintln!("import ledger: {what}: {e}")).ok()
}

impl Ledger {
    pub fn open(db: &Path) -> rusqlite::Result<Self> {
        if let Some(dir) = db.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let conn = Connection::open(db)?;
        // 主键是硬盘上的位置：同一位置换了别的照片，旧记录自动作废，不会把没导过的当成导过。
        // Keyed by the place on disk: another photo stored there replaces the old row, which
        // would otherwise vouch for a file that is gone.
        conn.execute_batch(
            "PRAGMA journal_mode=WAL;
             PRAGMA synchronous=NORMAL;
             CREATE TABLE IF NOT EXISTS imported(
                 day_dir TEXT NOT NULL,
                 stored TEXT NOT NULL COLLATE NOCASE,
                 dest_root TEXT NOT NULL,
                 name TEXT NOT NULL COLLATE NOCASE,
                 size INTEGER NOT NULL,
                 mtime_ms INTEGER NOT NULL,
                 discarded INTEGER NOT NULL DEFAULT 0,
                 PRIMARY KEY(day_dir, stored));
             CREATE INDEX IF NOT EXISTS imported_name ON imported(name, size);
             CREATE INDEX IF NOT EXISTS imported_stored ON imported(stored);",
        )?;
        conn.execute_batch(crate::review::SCHEMA)?;
        Ok(Self { db: Mutex::new(conn) })
    }

    pub fn record(&self, e: &Entry) {
        let db = self.db.lock().unwrap();
        logged(
            "record",
            db.execute(
                "INSERT OR REPLACE INTO imported(day_dir, stored, dest_root, name, size, mtime_ms, discarded)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0)",
                params![
                    text(&normal(&e.day_dir)),
                    e.stored,
                    text(&normal(&e.dest_root)),
                    e.name,
                    e.size as i64,
                    e.mtime_ms as i64
                ],
            ),
        );
        // 位置相同但照片是新的 / The place is the same, the photo is new.
        logged("unsee", crate::review::unsee(&db, &e.day_dir, &e.stored));
    }

    /// 卡上这个文件以前导入到哪里 / Where this file from a card was imported to before.
    pub fn find(&self, dest_root: &Path, name: &str, size: u64, mtime_ms: u64) -> Vec<Known> {
        let db = self.db.lock().unwrap();
        let rows = db
            .prepare_cached(
                "SELECT day_dir, stored, discarded FROM imported
                 WHERE name = ?1 AND size = ?2 AND dest_root = ?3 AND abs(mtime_ms - ?4) <= ?5",
            )
            .and_then(|mut q| {
                q.query_map(
                    params![name, size as i64, text(&normal(dest_root)), mtime_ms as i64, MTIME_TOLERANCE_MS as i64],
                    |r| Ok(Known { day_dir: PathBuf::from(r.get::<_, String>(0)?), stored: r.get(1)?, discarded: r.get(2)? }),
                )?
                .collect()
            });
        logged("find", rows).unwrap_or_default()
    }

    /// `paths` 里确实删掉了的记为「已丢弃」。所在文件夹也不见了的不算：可能只是硬盘断开。
    /// Marks those of `paths` that are gone. Not when their folder is gone as well: the drive
    /// may just have been unplugged.
    pub fn discard_gone(&self, paths: &[PathBuf]) {
        let gone: Vec<PathBuf> =
            paths.iter().filter(|p| !p.exists() && p.parent().is_some_and(Path::is_dir)).cloned().collect();
        self.discard(&gone);
    }

    /// 把 `paths` 记为「已丢弃」；调用方已确认删除成功。
    /// Marks `paths` as discarded; the caller knows that they were deleted.
    pub fn discard(&self, paths: &[PathBuf]) {
        self.update(paths, "UPDATE imported SET discarded = 1 WHERE rowid = ?1", |_, _| Vec::new());
    }

    /// 照片改名后跟着换名字，`pairs` 是 (旧, 新)。先整批取出旧记录再写，互换名字也不会串。
    /// Follows renamed photos, `(old, new)`. All rows are read before any is written, so that
    /// swapped names do not mix.
    pub fn renamed(&self, pairs: &[(PathBuf, PathBuf)]) {
        let old: Vec<PathBuf> = pairs.iter().map(|(o, _)| o.clone()).collect();
        // Temporary names first, as (day_dir, stored) is unique; no file name contains a slash.
        self.update(&old, "UPDATE imported SET stored = ?2 WHERE rowid = ?1", |i, _| vec![format!("/{i}")]);
        let staged: Vec<(String, &Path)> =
            pairs.iter().enumerate().map(|(i, (_, new))| (format!("/{i}"), new.as_path())).collect();
        let mut db = self.db.lock().unwrap();
        logged("rename", (|| {
            let tx = db.transaction()?;
            for (tmp, new) in &staged {
                let Some(name) = new.file_name() else { continue };
                tx.execute("UPDATE OR REPLACE imported SET stored = ?2 WHERE stored = ?1", params![tmp, name.to_string_lossy()])?;
            }
            tx.commit()
        })());
        logged("rename seen", crate::review::rename_seen(&mut db, pairs));
    }

    /// 对 `paths` 各自对应的记录执行 `sql`（?1 是行号，其余由 `extra` 给出）。
    /// Runs `sql` for the row behind each path (?1 is the row, the rest comes from `extra`).
    fn update(&self, paths: &[PathBuf], sql: &str, extra: impl Fn(usize, &Path) -> Vec<String>) {
        if paths.is_empty() {
            return;
        }
        let mut db = self.db.lock().unwrap();
        logged("update", (|| {
            let tx = db.transaction()?;
            for (i, path) in paths.iter().enumerate() {
                let (Some(name), Some(parent)) = (path.file_name(), path.parent()) else { continue };
                let parent = normal(parent);
                let rows: Vec<(i64, String)> = tx
                    .prepare_cached("SELECT rowid, day_dir FROM imported WHERE stored = ?1")?
                    .query_map([name.to_string_lossy()], |r| Ok((r.get(0)?, r.get(1)?)))?
                    .collect::<rusqlite::Result<_>>()?;
                // 照片可能在日期文件夹的子文件夹里；取最贴近的一层。
                // The photo may sit in a subfolder of its day folder; the nearest one owns it.
                let row = rows
                    .into_iter()
                    .filter(|(_, day)| parent.starts_with(day))
                    .max_by_key(|(_, day)| day.len());
                if let Some((id, _)) = row {
                    let mut values: Vec<rusqlite::types::Value> = vec![id.into()];
                    values.extend(extra(i, path).into_iter().map(Into::into));
                    tx.execute(sql, rusqlite::params_from_iter(values))?;
                }
            }
            tx.commit()
        })());
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testutil::TempDir;

    fn ledger(dir: &TempDir) -> Ledger {
        Ledger::open(&dir.path().join("db/workflow.sqlite")).unwrap()
    }

    fn entry(dir: &TempDir, name: &str, size: u64, stored: &str) -> Entry {
        let root = dir.path().join("photos");
        let day = root.join("2026-12-27");
        std::fs::create_dir_all(&day).unwrap();
        Entry { day_dir: day, dest_root: root, name: name.into(), size, mtime_ms: 1_000_000, stored: stored.into() }
    }

    fn names(l: &Ledger, e: &Entry) -> Vec<(String, bool)> {
        l.find(&e.dest_root, &e.name, e.size, e.mtime_ms).into_iter().map(|k| (k.stored, k.discarded)).collect()
    }

    #[test]
    fn finds_the_same_file_only() {
        let dir = TempDir::new("ledger-find");
        let e = entry(&dir, "A.NEF", 10, "A-2.NEF");
        ledger(&dir).record(&e);
        let l = ledger(&dir); // reopened: it is kept
        assert_eq!(names(&l, &e), [("A-2.NEF".to_string(), false)]);
        assert_eq!(l.find(&e.dest_root, "a.nef", 10, 1_002_000).len(), 1, "2 s off, other case");
        assert!(l.find(&e.dest_root, "A.NEF", 10, 1_002_001).is_empty(), "other time");
        assert!(l.find(&e.dest_root, "A.NEF", 11, 1_000_000).is_empty(), "other size");
        assert!(l.find(&dir.path().join("elsewhere"), "A.NEF", 10, 1_000_000).is_empty(), "other library");
    }

    #[test]
    fn another_photo_in_the_same_place_replaces_the_row() {
        let dir = TempDir::new("ledger-replace");
        let l = ledger(&dir);
        let first = entry(&dir, "A.NEF", 10, "A.NEF");
        let second = entry(&dir, "A.NEF", 99, "A.NEF");
        l.record(&first);
        l.record(&second);
        assert!(names(&l, &first).is_empty());
        assert_eq!(names(&l, &second).len(), 1);
    }

    #[test]
    fn deleted_photos_are_remembered_until_imported_again() {
        let dir = TempDir::new("ledger-discard");
        let l = ledger(&dir);
        let (a, b, c) = (entry(&dir, "A.NEF", 10, "A.NEF"), entry(&dir, "B.NEF", 20, "B.NEF"), entry(&dir, "C.NEF", 30, "C.NEF"));
        for e in [&a, &b, &c] {
            l.record(e);
        }
        let species = a.day_dir.join("Robin");
        std::fs::create_dir_all(&species).unwrap();
        std::fs::write(species.join("B.NEF"), b"still here").unwrap();
        l.discard_gone(&[
            species.join("A.NEF"),
            species.join("B.NEF"),
            // The drive went away: the folder is missing too.
            a.day_dir.join("unplugged").join("C.NEF"),
        ]);
        assert_eq!(names(&l, &a), [("A.NEF".to_string(), true)]);
        assert_eq!(names(&l, &b), [("B.NEF".to_string(), false)]);
        assert_eq!(names(&l, &c), [("C.NEF".to_string(), false)]);
        l.record(&a);
        assert_eq!(names(&l, &a), [("A.NEF".to_string(), false)]);
    }

    #[test]
    fn follows_renames_even_when_names_are_swapped() {
        let dir = TempDir::new("ledger-rename");
        let l = ledger(&dir);
        let (a, b) = (entry(&dir, "A.NEF", 10, "A.NEF"), entry(&dir, "B.NEF", 20, "B.NEF"));
        l.record(&a);
        l.record(&b);
        let p = |n: &str| a.day_dir.join("Robin").join(n);
        l.renamed(&[(p("A.NEF"), p("B.NEF")), (p("B.NEF"), p("A.NEF")), (p("A.xmp"), p("B.xmp"))]);
        assert_eq!(names(&l, &a), [("B.NEF".to_string(), false)]);
        assert_eq!(names(&l, &b), [("A.NEF".to_string(), false)]);
    }
}
