//! Size-capped disk cache of small JPEGs: one file per key under
//! `dir/<h[..2]>/<h>.jpg` (`h` = xxh3 of the key) plus an SQLite index of
//! (key, bytes, last_used) for least-recently-used eviction and age purges.
//! Shared by the grid thumbnails (own database) and the bird-stats crops
//! (a table in the stats catalog).

use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use rusqlite::{Connection, params};
use xxhash_rust::xxh3::xxh3_64;

/// Where a cache keeps its index table.
pub trait IndexDb: Send + Sync {
    fn conn(&self) -> &Mutex<Connection>;
}

impl IndexDb for Mutex<Connection> {
    fn conn(&self) -> &Mutex<Connection> {
        self
    }
}

/// Hits are recorded in memory and written to the index in one transaction
/// after this many, or this long after the previous write.
const FLUSH_COUNT: usize = 256;
const FLUSH_EVERY: Duration = Duration::from_secs(2);
const BATCH: i64 = 500;

pub struct DiskCache {
    db: Arc<dyn IndexDb>,
    /// Table and key column names: constants of the caller, never user input.
    table: &'static str,
    key_col: &'static str,
    /// Column recording each entry's folder (grid cache only), for per-folder counts.
    group_col: Option<&'static str>,
    dir: PathBuf,
    cap: u64,
    /// (key, bytes) hit since the last flush, and when that flush was.
    touched: Mutex<(Vec<(String, i64)>, Instant)>,
    /// Sum of `bytes` in the index, kept up to date by `put` and `flush`; `None` = recount.
    total: Mutex<Option<u64>>,
    /// How many times the total was recounted with SUM (tests check puts avoid it).
    sum_queries: AtomicU64,
}

impl DiskCache {
    /// `table` must exist with columns (`key_col` TEXT PRIMARY KEY, bytes INTEGER, last_used TEXT).
    pub fn new(db: Arc<dyn IndexDb>, table: &'static str, key_col: &'static str, dir: PathBuf, cap: u64) -> Self {
        let _ = std::fs::create_dir_all(&dir);
        DiskCache {
            db,
            table,
            key_col,
            group_col: None,
            dir,
            cap,
            touched: Mutex::new((Vec::new(), Instant::now())),
            total: Mutex::new(None),
            sum_queries: AtomicU64::new(0),
        }
    }

    /// A cache with its own index database, `dir/index.sqlite`.
    pub fn open_standalone(dir: PathBuf, cap: u64) -> rusqlite::Result<Self> {
        let _ = std::fs::create_dir_all(&dir);
        let conn = Connection::open(dir.join("index.sqlite"))?;
        conn.busy_timeout(Duration::from_secs(5))?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS thumb(key TEXT PRIMARY KEY, bytes INTEGER NOT NULL, last_used TEXT NOT NULL, dir TEXT);
             CREATE INDEX IF NOT EXISTS idx_thumb_used ON thumb(last_used);
             CREATE TABLE IF NOT EXISTS folder_total(dir TEXT PRIMARY KEY, total INTEGER NOT NULL);",
        )?;
        let has_dir: bool = conn.query_row("SELECT COUNT(*) FROM pragma_table_info('thumb') WHERE name = 'dir'", [], |r| {
            r.get::<_, i64>(0)
        })? > 0;
        if !has_dir {
            conn.execute_batch("ALTER TABLE thumb ADD COLUMN dir TEXT;")?;
        }
        conn.execute_batch("CREATE INDEX IF NOT EXISTS idx_thumb_dir ON thumb(dir);")?;
        let mut c = Self::new(Arc::new(Mutex::new(conn)), "thumb", "key", dir, cap);
        c.group_col = Some("dir");
        Ok(c)
    }

    fn lock(&self) -> MutexGuard<'_, Connection> {
        self.db.conn().lock().unwrap_or_else(|e| e.into_inner())
    }

    fn total_lock(&self) -> MutexGuard<'_, Option<u64>> {
        self.total.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Adds `delta` to the running total, if it is known.
    fn adjust_total(&self, delta: i64) {
        if let Some(t) = self.total_lock().as_mut() {
            *t = t.saturating_add_signed(delta);
        }
    }

    /// Hits not yet written to the index.
    #[cfg(test)]
    pub fn pending(&self) -> usize {
        self.touched.lock().unwrap_or_else(|e| e.into_inner()).0.len()
    }

    fn old_bytes(conn: &Connection, table: &str, key_col: &str, key: &str) -> Option<i64> {
        let sql = format!("SELECT bytes FROM {table} WHERE {key_col} = ?1");
        conn.query_row(&sql, [key], |r| r.get(0)).ok()
    }

    pub fn path_of(&self, key: &str) -> PathBuf {
        let h = format!("{:016x}", xxh3_64(key.as_bytes()));
        self.dir.join(&h[..2]).join(format!("{h}.jpg"))
    }

    /// The cached bytes. A missing file, or one that is not a whole JPEG (SOI … EOI,
    /// e.g. cut short by a crash), is a miss: the file is removed and its row forgotten.
    pub fn get(&self, key: &str) -> Option<Vec<u8>> {
        let path = self.path_of(key);
        let read = std::fs::read(&path).ok();
        if read.as_ref().is_some_and(|b| !is_whole_jpeg(b)) {
            let _ = std::fs::remove_file(&path);
        }
        match read.filter(|b| is_whole_jpeg(b)) {
            Some(bytes) => {
                let due = {
                    let mut t = self.touched.lock().unwrap_or_else(|e| e.into_inner());
                    t.0.push((key.to_owned(), bytes.len() as i64));
                    t.0.len() >= FLUSH_COUNT || t.1.elapsed() >= FLUSH_EVERY
                };
                if due {
                    self.flush();
                }
                Some(bytes)
            }
            None => {
                self.touched.lock().unwrap_or_else(|e| e.into_inner()).0.retain(|(k, _)| k != key);
                let sql = format!("DELETE FROM {} WHERE {} = ?1", self.table, self.key_col);
                let conn = self.lock();
                if let Some(old) = Self::old_bytes(&conn, self.table, self.key_col, key)
                    && conn.execute(&sql, [key]).is_ok()
                {
                    drop(conn);
                    self.adjust_total(-old);
                }
                None
            }
        }
    }

    /// Writes buffered hits: last_used = now; a file without a row becomes tracked.
    /// Hits whose file has gone since (a `clear` in between) are dropped.
    pub fn flush(&self) {
        let mut rows = {
            let mut t = self.touched.lock().unwrap_or_else(|e| e.into_inner());
            t.1 = Instant::now();
            std::mem::take(&mut t.0)
        };
        rows.retain(|(k, _)| self.path_of(k).is_file());
        if rows.is_empty() {
            return;
        }
        let sql = format!(
            "INSERT INTO {t}({k}, bytes, last_used) VALUES (?1, ?2, strftime('%Y-%m-%dT%H:%M:%SZ','now'))
             ON CONFLICT({k}) DO UPDATE SET last_used = excluded.last_used",
            t = self.table,
            k = self.key_col
        );
        let mut added = 0i64;
        {
            let mut conn = self.lock();
            let Ok(tx) = conn.transaction() else { return };
            for (k, b) in &rows {
                let known = Self::old_bytes(&tx, self.table, self.key_col, k).is_some();
                if tx.execute(&sql, params![k, b]).is_ok() && !known {
                    added += b;
                }
            }
            if tx.commit().is_err() {
                *self.total_lock() = None;
                return;
            }
        }
        self.adjust_total(added);
    }

    /// Stores `jpeg` under `key` (temp file + rename), then evicts if over the cap.
    /// False when it could not be written; nothing else happens then.
    #[cfg(any(test, feature = "culling"))]
    pub fn put(&self, key: &str, jpeg: &[u8]) -> bool {
        self.put_grouped(key, None, jpeg)
    }

    /// `put`, recording the entry's folder (when this cache tracks folders).
    pub fn put_grouped(&self, key: &str, folder: Option<&str>, jpeg: &[u8]) -> bool {
        let path = self.path_of(key);
        let Some(dir) = path.parent() else { return false };
        let ok = std::fs::create_dir_all(dir).is_ok() && {
            let tmp = dir.join(format!(
                ".{}.{:?}.tmp",
                path.file_name().and_then(|n| n.to_str()).unwrap_or("x"),
                std::thread::current().id()
            ));
            let r = std::fs::write(&tmp, jpeg).and_then(|()| std::fs::rename(&tmp, &path));
            if r.is_err() {
                let _ = std::fs::remove_file(&tmp);
            }
            r.is_ok()
        };
        if !ok {
            return false;
        }
        self.flush();
        let sql = match self.group_col {
            Some(g) => format!(
                "INSERT INTO {t}({k}, bytes, last_used, {g}) VALUES (?1, ?2, strftime('%Y-%m-%dT%H:%M:%SZ','now'), ?3)
                 ON CONFLICT({k}) DO UPDATE SET bytes = ?2, last_used = excluded.last_used, {g} = COALESCE(?3, {g})",
                t = self.table,
                k = self.key_col
            ),
            None => format!(
                "INSERT INTO {t}({k}, bytes, last_used) VALUES (?1, ?2, strftime('%Y-%m-%dT%H:%M:%SZ','now'))
                 ON CONFLICT({k}) DO UPDATE SET bytes = ?2, last_used = excluded.last_used",
                t = self.table,
                k = self.key_col
            ),
        };
        let delta = {
            let conn = self.lock();
            let old = Self::old_bytes(&conn, self.table, self.key_col, key).unwrap_or(0);
            let r = match self.group_col {
                Some(_) => conn.execute(&sql, params![key, jpeg.len() as i64, folder]),
                None => conn.execute(&sql, params![key, jpeg.len() as i64]),
            };
            r.ok().map(|_| jpeg.len() as i64 - old)
        };
        match delta {
            Some(d) => self.adjust_total(d),
            None => *self.total_lock() = None,
        }
        self.evict();
        true
    }

    pub fn total_bytes(&self) -> u64 {
        self.flush();
        if let Some(t) = *self.total_lock() {
            return t;
        }
        self.sum_queries.fetch_add(1, Ordering::Relaxed);
        let sql = format!("SELECT COALESCE(SUM(bytes),0) FROM {}", self.table);
        let t = self.lock().query_row(&sql, [], |r| r.get::<_, i64>(0)).unwrap_or(0).max(0) as u64;
        *self.total_lock() = Some(t);
        t
    }

    /// Over the cap → delete least-recently-used entries down to 90% of it.
    /// Files are deleted with the index lock released.
    pub fn evict(&self) {
        let mut total = self.total_bytes();
        if total <= self.cap {
            return;
        }
        let target = self.cap / 10 * 9;
        let sql = format!(
            "SELECT {k}, bytes, last_used FROM {t} WHERE (last_used, {k}) > (?1, ?2)
             ORDER BY last_used ASC, {k} ASC LIMIT ?3",
            t = self.table,
            k = self.key_col
        );
        let mut victims: Vec<(String, i64)> = Vec::new();
        let mut after = (String::new(), String::new());
        'collect: while total > target {
            let batch: Vec<(String, i64, String)> = {
                let conn = self.lock();
                let Ok(mut st) = conn.prepare(&sql) else { break };
                let Ok(it) = st.query_map(params![after.0, after.1, BATCH], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
                else {
                    break;
                };
                it.flatten().collect()
            };
            if batch.is_empty() {
                break;
            }
            for (key, bytes, lu) in batch {
                if total <= target {
                    break 'collect;
                }
                total = total.saturating_sub(bytes.max(0) as u64);
                after = (lu, key.clone());
                victims.push((key, bytes));
            }
        }
        for (key, _) in &victims {
            let _ = std::fs::remove_file(self.path_of(key));
        }
        let _ = self.drop_rows(&victims);
        *self.total_lock() = None;
    }

    /// Entries whose folder is `folder` or lies inside it (0 when folders are not tracked).
    pub fn cached_under(&self, folder: &str) -> u64 {
        let Some(g) = self.group_col else { return 0 };
        let f = folder.trim_end_matches('/');
        let conn = self.lock();
        let n: rusqlite::Result<i64> = if f.is_empty() {
            conn.query_row(&format!("SELECT COUNT(*) FROM {} WHERE {g} IS NOT NULL", self.table), [], |r| r.get(0))
        } else {
            // Range on the index: '/' + 1 = '0', so (f + '/', f + '0') is everything inside f.
            conn.query_row(
                &format!("SELECT COUNT(*) FROM {} WHERE {g} = ?1 OR ({g} > ?1 || '/' AND {g} < ?1 || '0')", self.table),
                [f],
                |r| r.get(0),
            )
        };
        n.unwrap_or(0).max(0) as u64
    }

    /// Records how many items each folder had when last opened (grid cache only).
    pub fn set_folder_totals(&self, totals: &[(String, u64)]) {
        if self.group_col.is_none() {
            return;
        }
        let mut conn = self.lock();
        let Ok(tx) = conn.transaction() else { return };
        for (dir, n) in totals {
            let _ = tx.execute(
                "INSERT INTO folder_total(dir, total) VALUES (?1, ?2) ON CONFLICT(dir) DO UPDATE SET total = ?2",
                params![dir.trim_end_matches('/'), *n as i64],
            );
        }
        let _ = tx.commit();
    }

    /// Items in `folder` and the folders inside it, as last opened; `None` if none was ever recorded.
    pub fn total_under(&self, folder: &str) -> Option<u64> {
        self.group_col?;
        let f = folder.trim_end_matches('/');
        let conn = self.lock();
        let (rows, sum): (i64, i64) = if f.is_empty() {
            conn.query_row("SELECT COUNT(*), COALESCE(SUM(total),0) FROM folder_total", [], |r| Ok((r.get(0)?, r.get(1)?)))
        } else {
            conn.query_row(
                "SELECT COUNT(*), COALESCE(SUM(total),0) FROM folder_total
                 WHERE dir = ?1 OR (dir > ?1 || '/' AND dir < ?1 || '0')",
                [f],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
        }
        .ok()?;
        (rows > 0).then_some(sum.max(0) as u64)
    }

    /// Removes every entry; returns the bytes freed.
    pub fn clear(&self) -> std::io::Result<u64> {
        self.flush();
        let sql = format!("SELECT {}, bytes FROM {} LIMIT ?1", self.key_col, self.table);
        let freed = self.remove_matching(&sql, params![BATCH], true);
        self.remove_temp_files();
        freed
    }

    /// Temp files left by a crash between write and rename (never tracked).
    fn remove_temp_files(&self) {
        let Ok(buckets) = std::fs::read_dir(&self.dir) else { return };
        for b in buckets.flatten().filter(|b| b.file_type().is_ok_and(|t| t.is_dir())) {
            let Ok(files) = std::fs::read_dir(b.path()) else { continue };
            for f in files.flatten() {
                if f.file_name().to_string_lossy().ends_with(".tmp") {
                    let _ = std::fs::remove_file(f.path());
                }
            }
        }
    }

    /// Removes entries not used for more than `days` days; returns the bytes freed.
    pub fn purge_older_than(&self, days: u32) -> std::io::Result<u64> {
        self.flush();
        let sql = format!(
            "SELECT {}, bytes FROM {} WHERE last_used < strftime('%Y-%m-%dT%H:%M:%SZ','now', ?1) LIMIT ?2",
            self.key_col, self.table
        );
        self.remove_matching(&sql, params![format!("-{days} days"), BATCH], false)
    }

    /// Repeatedly selects a batch with `sql`, deletes its files then its rows,
    /// until the selection is empty. A file that cannot be deleted stops the run
    /// with an error when `strict`; otherwise its row is dropped anyway.
    fn remove_matching(&self, sql: &str, args: impl rusqlite::Params + Clone, strict: bool) -> std::io::Result<u64> {
        *self.total_lock() = None;
        let mut freed = 0;
        loop {
            let batch: Vec<(String, i64)> = {
                let conn = self.lock();
                let mut st = conn.prepare(sql).map_err(io_err)?;
                st.query_map(args.clone(), |r| Ok((r.get(0)?, r.get(1)?))).map_err(io_err)?.flatten().collect()
            };
            if batch.is_empty() {
                return Ok(freed);
            }
            for (key, bytes) in &batch {
                match std::fs::remove_file(self.path_of(key)) {
                    Ok(()) => freed += (*bytes).max(0) as u64,
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                    Err(e) if strict => return Err(e),
                    Err(_) => {}
                }
            }
            // Rows that cannot be deleted would be selected again forever: stop instead.
            self.drop_rows(&batch).map_err(io_err)?;
        }
    }

    fn drop_rows(&self, rows: &[(String, i64)]) -> rusqlite::Result<()> {
        let sql = format!("DELETE FROM {} WHERE {} = ?1", self.table, self.key_col);
        let mut conn = self.lock();
        let tx = conn.transaction()?;
        for (k, _) in rows {
            tx.execute(&sql, [k])?;
        }
        tx.commit()
    }
}

fn is_whole_jpeg(b: &[u8]) -> bool {
    b.len() >= 4 && b.starts_with(&[0xFF, 0xD8]) && b.ends_with(&[0xFF, 0xD9])
}

fn io_err(e: rusqlite::Error) -> std::io::Error {
    std::io::Error::other(e)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testutil::TempDir;

    fn cache(cap: u64) -> (TempDir, DiskCache) {
        let d = TempDir::new("diskcache");
        let c = DiskCache::open_standalone(d.path().join("c"), cap).unwrap();
        (d, c)
    }

    /// Inserts a file and its row with `last_used` = now minus `days_ago` days.
    fn aged(c: &DiskCache, key: &str, bytes: usize, days_ago: i64) {
        let p = c.path_of(key);
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(&p, jpg(bytes - 4)).unwrap();
        c.db.conn()
            .lock()
            .unwrap()
            .execute(
                "INSERT INTO thumb(key, bytes, last_used)
                 VALUES (?1, ?2, strftime('%Y-%m-%dT%H:%M:%SZ','now', ?3))",
                rusqlite::params![key, bytes as i64, format!("-{days_ago} days")],
            )
            .unwrap();
    }

    /// A minimal complete JPEG frame: SOI, `n` filler bytes, EOI.
    fn jpg(n: usize) -> Vec<u8> {
        let mut v = vec![0xFF, 0xD8];
        v.extend(std::iter::repeat_n(7u8, n));
        v.extend([0xFF, 0xD9]);
        v
    }

    #[test]
    fn truncated_jpeg_is_miss() {
        let (_d, c) = cache(1 << 20);
        let full = jpg(20);
        assert!(c.put("t", &full));
        std::fs::write(c.path_of("t"), &full[..10]).unwrap();
        assert_eq!(c.get("t"), None);
        assert!(!c.path_of("t").exists());
        assert_eq!(c.total_bytes(), 0);
    }

    #[test]
    fn clear_stops_when_index_cannot_delete() {
        let (_d, c) = cache(1 << 20);
        assert!(c.put("a", &jpg(10)));
        c.db.conn()
            .lock()
            .unwrap()
            .execute_batch("CREATE TRIGGER no_del BEFORE DELETE ON thumb BEGIN SELECT RAISE(ABORT, 'locked'); END;")
            .unwrap();
        let c = Arc::new(c);
        let (tx, rx) = std::sync::mpsc::channel();
        let c2 = Arc::clone(&c);
        std::thread::spawn(move || {
            let _ = tx.send(c2.clear().is_err());
        });
        let errored = rx.recv_timeout(Duration::from_secs(5)).expect("clear() must not loop forever");
        assert!(errored);
    }

    fn row_count(c: &DiskCache) -> i64 {
        c.db.conn().lock().unwrap().query_row("SELECT COUNT(*) FROM thumb", [], |r| r.get(0)).unwrap()
    }

    fn sum_queries(c: &DiskCache) -> u64 {
        c.sum_queries.load(std::sync::atomic::Ordering::Relaxed)
    }

    #[test]
    fn put_keeps_running_total_without_rescanning() {
        let (_d, c) = cache(1 << 20);
        assert!(c.put("a", &jpg(10)));
        let before = sum_queries(&c);
        assert!(c.put("b", &jpg(20)));
        assert!(c.put("a", &jpg(30))); // replacing a key counts the new size only
        assert_eq!(sum_queries(&c), before);
        assert_eq!(c.total_bytes(), 24 + 34);
    }

    #[test]
    fn flush_skips_hits_whose_file_is_gone() {
        let (_d, c) = cache(1 << 20);
        let p = c.path_of("u");
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(&p, jpg(6)).unwrap();
        assert!(c.get("u").is_some()); // untracked: buffered for an upsert
        std::fs::remove_file(&p).unwrap(); // e.g. clear() ran in between
        c.flush();
        assert_eq!(row_count(&c), 0);
    }

    #[test]
    fn clear_removes_leftover_temp_files() {
        let (_d, c) = cache(1 << 20);
        assert!(c.put("a", &jpg(10)));
        let tmp = c.path_of("a").parent().unwrap().join(".x.jpg.ThreadId(3).tmp");
        std::fs::write(&tmp, b"partial").unwrap();
        c.clear().unwrap();
        assert!(!tmp.exists());
    }

    #[test]
    fn counts_cached_under_a_folder() {
        let (_d, c) = cache(1 << 20);
        assert!(c.put_grouped("1", Some("/V/2025/a"), &jpg(1)));
        assert!(c.put_grouped("2", Some("/V/2025/a"), &jpg(1)));
        assert!(c.put_grouped("3", Some("/V/2025/a/sub"), &jpg(1)));
        assert!(c.put_grouped("4", Some("/V/2025/ab"), &jpg(1))); // sibling sharing a prefix
        assert!(c.put("5", &jpg(1))); // no folder recorded
        assert_eq!(c.cached_under("/V/2025/a"), 3);
        assert_eq!(c.cached_under("/V/2025/a/"), 3);
        assert_eq!(c.cached_under("/V/2025/ab"), 1);
        assert_eq!(c.cached_under("/V/2025"), 4);
        assert_eq!(c.cached_under("/"), 4);
        assert_eq!(c.cached_under("/V/2024"), 0);
    }

    #[test]
    fn folder_totals_sum_under_a_folder() {
        let (_d, c) = cache(1 << 20);
        assert_eq!(c.total_under("/V/2025"), None);
        c.set_folder_totals(&[("/V/2025/a".into(), 300), ("/V/2025/a/sub".into(), 38), ("/V/2025/ab".into(), 5)]);
        assert_eq!(c.total_under("/V/2025/a"), Some(338));
        c.set_folder_totals(&[("/V/2025/a".into(), 301)]); // reopened: replaced, not added
        assert_eq!(c.total_under("/V/2025/a"), Some(339));
        assert_eq!(c.total_under("/V/2025"), Some(344));
    }

    #[test]
    fn old_index_gains_folder_column() {
        let d = TempDir::new("diskcache-old");
        let dir = d.path().join("c");
        std::fs::create_dir_all(&dir).unwrap();
        Connection::open(dir.join("index.sqlite"))
            .unwrap()
            .execute_batch("CREATE TABLE thumb(key TEXT PRIMARY KEY, bytes INTEGER NOT NULL, last_used TEXT NOT NULL);")
            .unwrap();
        let c = DiskCache::open_standalone(dir, 1 << 20).unwrap();
        assert!(c.put_grouped("k", Some("/V/x"), &jpg(1)));
        assert_eq!(c.cached_under("/V"), 1);
    }

    #[test]
    fn put_then_get() {
        let (_d, c) = cache(1 << 20);
        assert!(c.put("a", &jpg(3)));
        assert_eq!(c.get("a"), Some(jpg(3)));
        assert_eq!(c.total_bytes(), 7);
    }

    #[test]
    fn missing_or_empty_file_is_miss() {
        let (_d, c) = cache(1 << 20);
        assert!(c.put("a", &jpg(3)));
        std::fs::remove_file(c.path_of("a")).unwrap();
        assert_eq!(c.get("a"), None);
        assert_eq!(c.total_bytes(), 0);
        assert!(c.put("b", &jpg(4)));
        std::fs::write(c.path_of("b"), b"").unwrap();
        assert_eq!(c.get("b"), None);
        assert_eq!(c.total_bytes(), 0);
    }

    #[test]
    fn untracked_file_becomes_tracked() {
        let (_d, c) = cache(1 << 20);
        let p = c.path_of("u");
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(&p, jpg(1)).unwrap();
        assert!(c.get("u").is_some());
        c.flush();
        assert_eq!(c.total_bytes(), 5);
    }

    #[test]
    fn evicts_oldest_to_90_percent() {
        let (_d, c) = cache(1000);
        for i in 0..9 {
            aged(&c, &format!("k{i}"), 150, 20 - i);
        }
        assert!(c.put("new", &jpg(146)));
        assert!(c.total_bytes() <= 900, "{}", c.total_bytes());
        assert!(c.get("new").is_some());
        assert_eq!(c.get("k0"), None);
        assert!(!c.path_of("k0").exists());
    }

    #[test]
    fn hit_refreshes_last_used() {
        let (_d, c) = cache(450);
        aged(&c, "a", 150, 3);
        aged(&c, "b", 150, 2);
        aged(&c, "c", 150, 1);
        assert!(c.get("a").is_some());
        c.flush();
        assert!(c.put("d", &jpg(146)));
        assert!(c.get("a").is_some());
        assert_eq!(c.get("b"), None);
    }

    #[test]
    fn clear_frees_all() {
        let (_d, c) = cache(1 << 20);
        assert!(c.put("a", &jpg(96)));
        assert!(c.put("b", &jpg(46)));
        assert_eq!(c.clear().unwrap(), 150);
        assert_eq!(c.total_bytes(), 0);
        assert!(!c.path_of("a").exists() && !c.path_of("b").exists());
    }

    #[test]
    fn purge_older_than_days() {
        let (_d, c) = cache(1 << 20);
        aged(&c, "a", 150, 100);
        aged(&c, "b", 150, 10);
        assert_eq!(c.purge_older_than(90).unwrap(), 150);
        assert!(!c.path_of("a").exists());
        assert!(c.path_of("b").exists());
        assert_eq!(c.total_bytes(), 150);
        assert_eq!(c.purge_older_than(5).unwrap(), 150);
        assert_eq!(c.total_bytes(), 0);
    }

    #[test]
    fn path_layout_matches_bird_cache() {
        let (_d, c) = cache(1 << 20);
        let h = format!("{:016x}", xxhash_rust::xxh3::xxh3_64(b"k"));
        assert_eq!(c.path_of("k"), c.dir.join(&h[..2]).join(format!("{h}.jpg")));
    }
}
