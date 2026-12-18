//! EXIF capture times (`DateTimeOriginal`) for "time" sorting. Read from the file
//! head only (`bv-preview`), never decoded. Slow drives keep them in a small
//! SQLite cache in the app's cache folder, filled in the background once the
//! thumbnail queue is idle; fast drives read them every time.

use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use rusqlite::Connection;

use crate::thumbs::Thumbs;

pub struct Captures {
    db: Mutex<Connection>,
    thumbs: Arc<Thumbs>,
}

/// Normalizes EXIF `SubSecTimeOriginal` (e.g. `"5"` -> `"500"`, `"04"` -> `"040"`,
/// `"123456"` -> `"123"`) to a 3-digit millisecond string.
pub(crate) fn normalize_subsec(sub: &str) -> Option<String> {
    let digits: String = sub.trim().chars().take_while(|c| c.is_ascii_digit()).collect();
    if digits.is_empty() {
        return None;
    }
    let mut ms = String::with_capacity(3);
    for (i, ch) in digits.chars().enumerate() {
        if i >= 3 {
            break;
        }
        ms.push(ch);
    }
    while ms.len() < 3 {
        ms.push('0');
    }
    Some(ms)
}

/// EXIF DateTimeOriginal, `"YYYY:MM:DD HH:MM:SS"` or `"YYYY:MM:DD HH:MM:SS.fff"`
/// when `SubSecTimeOriginal` is present; None for videos, unreadable or undated files.
pub fn read_taken(path: &Path) -> Option<String> {
    if crate::scanner::is_video_path(path) {
        return None;
    }
    let raw = bv_preview::RawFile::open(path).ok()?;
    let meta = &raw.info().meta;
    let t = meta.taken.as_deref()?;
    if t.len() != 19 || !t.is_ascii() {
        return None;
    }
    if let Some(ms) = meta.subsec_original.as_deref().and_then(normalize_subsec) {
        Some(format!("{t}.{ms}"))
    } else {
        Some(t.to_string())
    }
}

/// Pause between background reads, so the drive stays responsive.
const FILL_GAP: Duration = Duration::from_millis(5);
const IDLE_POLL: Duration = Duration::from_millis(200);
/// No image request for this long before a background read (grid, loupe and compare all count).
const QUIET: Duration = Duration::from_secs(3);
const READ_THREADS: usize = 8;

impl Captures {
    pub fn open(db: &Path, thumbs: Arc<Thumbs>) -> rusqlite::Result<Arc<Self>> {
        if let Some(dir) = db.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let conn = Connection::open(db)?;
        conn.execute_batch(
            "PRAGMA journal_mode=WAL;
             CREATE TABLE IF NOT EXISTS taken_ms(key TEXT PRIMARY KEY, taken TEXT NOT NULL);",
        )?;
        Ok(Arc::new(Self { db: Mutex::new(conn), thumbs }))
    }

    fn cached(&self, key: &str) -> Option<String> {
        let db = self.db.lock().unwrap();
        db.query_row("SELECT taken FROM taken_ms WHERE key = ?1", [key], |r| r.get(0)).ok()
    }

    fn put(&self, key: &str, taken: &str) {
        let db = self.db.lock().unwrap();
        let _ = db.execute("INSERT OR REPLACE INTO taken_ms(key, taken) VALUES (?1, ?2)", [key, taken]);
    }

    /// Capture time per item of `generation` (None: unknown). `read`: read every
    /// file now (fast drives; not cached); otherwise only cached values.
    /// None when the folder has changed.
    pub fn times(&self, generation: u64, read: bool) -> Option<Vec<Option<String>>> {
        let items = self.thumbs.items(generation)?;
        if !read {
            return Some(items.iter().map(|(p, s, m)| key(p, *s, *m).and_then(|k| self.cached(&k))).collect());
        }
        let chunk = items.len().div_ceil(READ_THREADS).max(1);
        let out = std::thread::scope(|sc| {
            let handles: Vec<_> = items
                .chunks(chunk)
                .map(|c| sc.spawn(move || c.iter().map(|(p, _, _)| read_taken(p)).collect::<Vec<_>>()))
                .collect();
            handles.into_iter().flat_map(|h| h.join().unwrap_or_default()).collect::<Vec<_>>()
        });
        (out.len() == items.len() && self.thumbs.is_current(generation)).then_some(out)
    }

    /// Reads, one at a time, the capture times the cache lacks, while the thumbnail
    /// queues are empty and no image was requested for `QUIET`; stops when the folder changes. Used on slow drives.
    pub fn fill_in_background(self: &Arc<Self>, generation: u64) {
        let me = Arc::clone(self);
        let _ = std::thread::Builder::new()
            .name("capture-fill".into())
            .spawn(move || me.fill(generation, true));
    }

    #[cfg(test)]
    fn fill_once(&self, generation: u64) {
        self.fill(generation, false);
    }

    fn fill(&self, generation: u64, pace: bool) {
        let Some(items) = self.thumbs.items(generation) else { return };
        for (p, size, mtime) in items {
            let Some(k) = key(&p, size, mtime) else { continue };
            if self.cached(&k).is_some() {
                continue;
            }
            if pace {
                while !self.thumbs.quiet_for(QUIET) {
                    if !self.thumbs.is_current(generation) {
                        return;
                    }
                    std::thread::sleep(IDLE_POLL);
                }
            }
            if !self.thumbs.is_current(generation) {
                return;
            }
            if let Some(t) = read_taken(&p) {
                self.put(&k, &t);
            }
            if pace {
                std::thread::sleep(FILL_GAP);
            }
        }
    }
}

fn key(path: &Path, size: u64, mtime: u64) -> Option<String> {
    (mtime != 0).then(|| format!("{}\0{size}\0{mtime}", path.display()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::stats::testutil::TempDir;
    use std::path::PathBuf;

    fn sample_nef() -> Option<PathBuf> {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../samples/raw-pixls/nikon-z8");
        let mut v: Vec<PathBuf> = std::fs::read_dir(dir)
            .ok()?
            .flatten()
            .map(|e| e.path())
            .filter(|p| p.extension().is_some_and(|e| e.eq_ignore_ascii_case("nef")))
            .collect();
        v.sort();
        v.into_iter().next()
    }

    fn setup(dir: &Path, paths: Vec<PathBuf>, stamps: Vec<(u64, u64)>) -> (Arc<Captures>, u64) {
        let marks = Arc::new(crate::marks::Store::default());
        let thumbs = Thumbs::new(marks);
        let g = thumbs.set_folder(paths, stamps, false);
        (Captures::open(&dir.join("capture.sqlite"), thumbs).unwrap(), g)
    }

    #[test]
    fn reads_taken_from_sample() {
        let Some(nef) = sample_nef() else { return };
        let t = read_taken(&nef).expect("taken");
        assert!(t.len() == 19 || t.len() == 23, "{t}");
        assert_eq!(&t[4..5], ":");
        if t.len() == 23 {
            assert_eq!(&t[19..20], ".");
        }
    }

    #[test]
    fn normalizes_subsec_variants() {
        assert_eq!(normalize_subsec("5").as_deref(), Some("500"));
        assert_eq!(normalize_subsec("04").as_deref(), Some("040"));
        assert_eq!(normalize_subsec("045").as_deref(), Some("045"));
        assert_eq!(normalize_subsec("123456").as_deref(), Some("123"));
        assert_eq!(normalize_subsec(" 78 \0").as_deref(), Some("780"));
        assert_eq!(normalize_subsec(""), None);
        assert_eq!(normalize_subsec("   "), None);
    }

    #[test]
    fn garbage_is_none() {
        let d = TempDir::new("cap-garbage");
        let p = d.path().join("x.nef");
        std::fs::write(&p, b"nope").unwrap();
        assert_eq!(read_taken(&p), None);
        assert_eq!(read_taken(&d.path().join("missing.nef")), None);
    }

    #[test]
    fn cached_value_served_without_reading() {
        let d = TempDir::new("cap-cached");
        let p = d.path().join("x.nef");
        std::fs::write(&p, b"nope").unwrap();
        let (c, g) = setup(d.path(), vec![p.clone()], vec![(4, 1000)]);
        assert_eq!(c.times(g, false), Some(vec![None]));
        c.put(&key(&p, 4, 1000).unwrap(), "2025:02:25 07:00:00");
        assert_eq!(c.times(g, false), Some(vec![Some("2025:02:25 07:00:00".into())]));
        assert_eq!(c.times(g + 1, false), None);
    }

    #[test]
    fn changed_mtime_misses_cache() {
        let d = TempDir::new("cap-mtime");
        let p = d.path().join("x.nef");
        let (c, _) = setup(d.path(), vec![p.clone()], vec![(4, 1000)]);
        c.put(&key(&p, 4, 1000).unwrap(), "2025:02:25 07:00:00");
        let g2 = c.thumbs.set_folder(vec![p], vec![(4, 2000)], false);
        assert_eq!(c.times(g2, false), Some(vec![None]));
    }

    #[test]
    fn fill_writes_cache_and_read_mode_reads() {
        let Some(nef) = sample_nef() else { return };
        let d = TempDir::new("cap-fill");
        let m = std::fs::metadata(&nef).unwrap();
        let ms = m.modified().unwrap().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as u64;
        let (c, g) = setup(d.path(), vec![nef], vec![(m.len(), ms)]);
        let direct = c.times(g, true).unwrap();
        assert!(direct[0].is_some());
        assert_eq!(c.times(g, false), Some(vec![None]), "read mode does not cache");
        c.fill_once(g);
        assert_eq!(c.times(g, false).unwrap(), direct);
    }
}
