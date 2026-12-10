//! Size-capped disk cache of small JPEGs: one file per key under
//! `dir/<h[..2]>/<h>.jpg` (`h` = xxh3 of the key) plus an SQLite index of
//! (key, bytes, last_used) for least-recently-used eviction and age purges.
//! Shared by the grid thumbnails (own database) and the bird-stats crops
//! (a table in the stats catalog).

use std::path::PathBuf;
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
    dir: PathBuf,
    cap: u64,
    /// (key, bytes) hit since the last flush, and when that flush was.
    touched: Mutex<(Vec<(String, i64)>, Instant)>,
}

impl DiskCache {
    /// `table` must exist with columns (`key_col` TEXT PRIMARY KEY, bytes INTEGER, last_used TEXT).
    pub fn new(db: Arc<dyn IndexDb>, table: &'static str, key_col: &'static str, dir: PathBuf, cap: u64) -> Self {
        let _ = std::fs::create_dir_all(&dir);
        DiskCache { db, table, key_col, dir, cap, touched: Mutex::new((Vec::new(), Instant::now())) }
    }

    /// A cache with its own index database, `dir/index.sqlite`.
    pub fn open_standalone(dir: PathBuf, cap: u64) -> rusqlite::Result<Self> {
        let _ = std::fs::create_dir_all(&dir);
        let conn = Connection::open(dir.join("index.sqlite"))?;
        conn.busy_timeout(Duration::from_secs(5))?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS thumb(key TEXT PRIMARY KEY, bytes INTEGER NOT NULL, last_used TEXT NOT NULL);
             CREATE INDEX IF NOT EXISTS idx_thumb_used ON thumb(last_used);",
        )?;
        Ok(Self::new(Arc::new(Mutex::new(conn)), "thumb", "key", dir, cap))
    }

    fn lock(&self) -> MutexGuard<'_, Connection> {
        self.db.conn().lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn path_of(&self, key: &str) -> PathBuf {
        let h = format!("{:016x}", xxh3_64(key.as_bytes()));
        self.dir.join(&h[..2]).join(format!("{h}.jpg"))
    }

    /// The cached bytes; a missing or empty file is a miss and forgets its row.
    pub fn get(&self, key: &str) -> Option<Vec<u8>> {
        match std::fs::read(self.path_of(key)).ok().filter(|b| !b.is_empty()) {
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
                let _ = self.lock().execute(&sql, [key]);
                None
            }
        }
    }

    /// Writes buffered hits: last_used = now; a file without a row becomes tracked.
    pub fn flush(&self) {
        let rows = {
            let mut t = self.touched.lock().unwrap_or_else(|e| e.into_inner());
            t.1 = Instant::now();
            std::mem::take(&mut t.0)
        };
        if rows.is_empty() {
            return;
        }
        let sql = format!(
            "INSERT INTO {t}({k}, bytes, last_used) VALUES (?1, ?2, strftime('%Y-%m-%dT%H:%M:%SZ','now'))
             ON CONFLICT({k}) DO UPDATE SET last_used = excluded.last_used",
            t = self.table,
            k = self.key_col
        );
        let mut conn = self.lock();
        let Ok(tx) = conn.transaction() else { return };
        for (k, b) in &rows {
            let _ = tx.execute(&sql, params![k, b]);
        }
        let _ = tx.commit();
    }

    /// Stores `jpeg` under `key` (temp file + rename), then evicts if over the cap.
    /// False when it could not be written; nothing else happens then.
    pub fn put(&self, key: &str, jpeg: &[u8]) -> bool {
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
        let sql = format!(
            "INSERT INTO {t}({k}, bytes, last_used) VALUES (?1, ?2, strftime('%Y-%m-%dT%H:%M:%SZ','now'))
             ON CONFLICT({k}) DO UPDATE SET bytes = ?2, last_used = excluded.last_used",
            t = self.table,
            k = self.key_col
        );
        let _ = self.lock().execute(&sql, params![key, jpeg.len() as i64]);
        self.evict();
        true
    }

    pub fn total_bytes(&self) -> u64 {
        self.flush();
        let sql = format!("SELECT COALESCE(SUM(bytes),0) FROM {}", self.table);
        self.lock().query_row(&sql, [], |r| r.get::<_, i64>(0)).unwrap_or(0).max(0) as u64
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
        self.drop_rows(&victims);
    }

    /// Removes every entry; returns the bytes freed.
    pub fn clear(&self) -> std::io::Result<u64> {
        self.flush();
        let sql = format!("SELECT {}, bytes FROM {} LIMIT ?1", self.key_col, self.table);
        self.remove_matching(&sql, params![BATCH], true)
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
            self.drop_rows(&batch);
        }
    }

    fn drop_rows(&self, rows: &[(String, i64)]) {
        let sql = format!("DELETE FROM {} WHERE {} = ?1", self.table, self.key_col);
        let mut conn = self.lock();
        let Ok(tx) = conn.transaction() else { return };
        for (k, _) in rows {
            let _ = tx.execute(&sql, [k]);
        }
        let _ = tx.commit();
    }
}

fn io_err(e: rusqlite::Error) -> std::io::Error {
    std::io::Error::other(e)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::stats::testutil::TempDir;

    fn cache(cap: u64) -> (TempDir, DiskCache) {
        let d = TempDir::new("diskcache");
        let c = DiskCache::open_standalone(d.path().join("c"), cap).unwrap();
        (d, c)
    }

    /// Inserts a file and its row with `last_used` = now minus `days_ago` days.
    fn aged(c: &DiskCache, key: &str, bytes: usize, days_ago: i64) {
        let p = c.path_of(key);
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(&p, vec![1u8; bytes]).unwrap();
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

    #[test]
    fn put_then_get() {
        let (_d, c) = cache(1 << 20);
        assert!(c.put("a", b"xyz"));
        assert_eq!(c.get("a").as_deref(), Some(&b"xyz"[..]));
        assert_eq!(c.total_bytes(), 3);
    }

    #[test]
    fn missing_or_empty_file_is_miss() {
        let (_d, c) = cache(1 << 20);
        assert!(c.put("a", b"xyz"));
        std::fs::remove_file(c.path_of("a")).unwrap();
        assert_eq!(c.get("a"), None);
        assert_eq!(c.total_bytes(), 0);
        assert!(c.put("b", b"abcd"));
        std::fs::write(c.path_of("b"), b"").unwrap();
        assert_eq!(c.get("b"), None);
        assert_eq!(c.total_bytes(), 0);
    }

    #[test]
    fn untracked_file_becomes_tracked() {
        let (_d, c) = cache(1 << 20);
        let p = c.path_of("u");
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(&p, b"12345").unwrap();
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
        assert!(c.put("new", &[7u8; 150]));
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
        assert!(c.put("d", &[1u8; 150]));
        assert!(c.get("a").is_some());
        assert_eq!(c.get("b"), None);
    }

    #[test]
    fn clear_frees_all() {
        let (_d, c) = cache(1 << 20);
        assert!(c.put("a", &[1u8; 100]));
        assert!(c.put("b", &[1u8; 50]));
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
