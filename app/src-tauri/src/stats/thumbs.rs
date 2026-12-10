//! `birdthumb://` protocol: thumbnails of bird photos for the life-list wall,
//! with a size-capped disk cache so photos still show when their drive is offline.
//!
//! URL: `birdthumb://localhost/<photo_id>-<s|m|l>`:
//! - `s`: the bird cropped out (480 px, 4:3 around SuperPicky's bird box), cached on disk;
//!   the whole frame when there is no box.
//! - `m` / `l`: the whole frame at 800 / 2048 px, not cached.

use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex};

use rusqlite::params;
use tauri::UriSchemeResponder;
use tauri::http::{Request, Response, StatusCode, header};
use xxhash_rust::xxh3::xxh3_64;

use super::bbox::{BirdBox, detect_red_box, format_bbox, frame, parse_bbox};
use super::catalog::{Catalog, join_mount, mount_of_key, volume_of};

const SMALL_EDGE: u32 = 480;
const MEDIUM_EDGE: u32 = 800;
const LARGE_EDGE: u32 = 2048;
const QUALITY: i32 = 85;
const CACHE_CAP: u64 = 2 << 30;
/// Crops may decode a full-size preview (≈136 MB for 45 MP): keep this small.
const WORKERS: usize = 3;
/// Cached crops live in this subfolder; whole-frame thumbnails of older versions sat in
/// two-hex-digit folders directly in the cache folder and are removed at startup.
const CACHE_SUBDIR: &str = "crop";
/// Debug images are about 100 KB; anything far bigger is not one.
const MAX_YOLO_BYTES: u64 = 16 << 20;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Size {
    S,
    M,
    L,
}

/// `/<id>-<s|m|l>` (leading slash optional) → (photo id, size).
pub fn parse_url(path: &str) -> Option<(i64, Size)> {
    let path = path.split(['?', '#']).next().unwrap_or("");
    let (id, size) = path.trim_start_matches('/').split_once('-')?;
    if id.is_empty() || !id.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let size = match size {
        "s" => Size::S,
        "m" => Size::M,
        "l" => Size::L,
        _ => return None,
    };
    Some((id.parse().ok()?, size))
}

/// Why a request was not answered with an image.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Code {
    NotFound,
}

#[derive(Debug, PartialEq, Eq)]
pub struct Served {
    pub jpeg: Vec<u8>,
    /// Served from or written to the disk cache (long-lived).
    pub cached: bool,
}

struct Job {
    id: i64,
    size: Size,
    responder: UriSchemeResponder,
}

pub struct BirdThumbs {
    cache_dir: PathBuf,
    catalog: Arc<Catalog>,
    cap: u64,
    stack: Mutex<Vec<Job>>,
    ready: Condvar,
    workers: AtomicUsize,
    warmed: std::sync::atomic::AtomicBool,
}

impl BirdThumbs {
    pub fn new(cache_dir: PathBuf, cat: Arc<Catalog>) -> Arc<BirdThumbs> {
        let legacy = cache_dir.clone();
        let _ = std::thread::Builder::new().name("birdthumb-cleanup".into()).spawn(move || remove_legacy_cache(&legacy));
        let me = Self::build(cache_dir, cat, CACHE_CAP);
        for i in 0..WORKERS {
            let w = Arc::clone(&me);
            match std::thread::Builder::new().name(format!("birdthumb-{i}")).spawn(move || w.worker()) {
                Ok(_) => {
                    me.workers.fetch_add(1, Ordering::Relaxed);
                }
                Err(e) => eprintln!("birdthumb: cannot start worker {i}: {e}"),
            }
        }
        me
    }

    fn build(cache_dir: PathBuf, catalog: Arc<Catalog>, cap: u64) -> Arc<BirdThumbs> {
        let _ = std::fs::create_dir_all(&cache_dir);
        Arc::new(BirdThumbs {
            cache_dir,
            catalog,
            cap,
            stack: Mutex::new(Vec::new()),
            ready: Condvar::new(),
            workers: AtomicUsize::new(0),
            warmed: std::sync::atomic::AtomicBool::new(false),
        })
    }

    /// Protocol entry point; never blocks.
    pub fn handle(&self, req: Request<Vec<u8>>, responder: UriSchemeResponder) {
        match parse_url(req.uri().path()) {
            Some(_) if self.workers.load(Ordering::Relaxed) == 0 => {
                responder.respond(status(StatusCode::SERVICE_UNAVAILABLE))
            }
            Some((id, size)) => {
                self.stack.lock().unwrap_or_else(|e| e.into_inner()).push(Job { id, size, responder });
                self.ready.notify_one();
            }
            None => responder.respond(status(StatusCode::BAD_REQUEST)),
        }
    }

    /// Jobs already queued for photos outside this set are answered 204 and dropped.
    /// Jobs queued later are always served (a request can race ahead of this call).
    /// An empty set drops everything queued at this moment.
    pub fn set_wanted(&self, photo_ids: Vec<i64>) {
        let wanted: Option<std::collections::HashSet<i64>> = Some(photo_ids.into_iter().collect());
        let dropped: Vec<Job> = {
            let mut stack = self.stack.lock().unwrap_or_else(|e| e.into_inner());
            let (keep, drop): (Vec<Job>, Vec<Job>) =
                std::mem::take(&mut *stack).into_iter().partition(|j| is_wanted(&wanted, j.id));
            *stack = keep;
            drop
        };
        for j in dropped {
            j.responder.respond(status(StatusCode::NO_CONTENT));
        }
    }

    /// Where the original lives now; `None` while its volume is offline.
    pub fn resolve_path(&self, photo_id: i64) -> Option<PathBuf> {
        let (vol, rel): (String, String) = {
            let conn = self.catalog.conn.lock().unwrap_or_else(|e| e.into_inner());
            conn.query_row("SELECT volume_key, path_rel FROM sp_photo WHERE id = ?1", [photo_id], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .ok()?
        };
        let p = join_mount(&mount_of_key(&vol)?, &rel);
        p.is_file().then_some(p)
    }

    /// Removes every cached thumbnail; returns the bytes freed. The catalog
    /// lock is held only to read and delete rows, never while deleting files.
    pub fn clear_cache(&self) -> std::io::Result<u64> {
        let mut freed = 0;
        loop {
            let batch = self.lru_batch(1000, None).map_err(io_err)?;
            if batch.is_empty() {
                return Ok(freed);
            }
            for (key, bytes) in &batch {
                match std::fs::remove_file(self.cache_path(key)) {
                    Ok(()) => freed += (*bytes).max(0) as u64,
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                    Err(e) => return Err(e),
                }
            }
            self.drop_rows(&batch).map_err(io_err)?;
        }
    }

    /// Up to `n` oldest rows (all rows when `after` is None, else rows strictly
    /// after that (last_used, key) position).
    fn lru_batch(&self, n: i64, after: Option<(String, String)>) -> rusqlite::Result<Vec<(String, i64)>> {
        let conn = self.catalog.conn.lock().unwrap_or_else(|e| e.into_inner());
        let (lu, k) = after.unwrap_or_default();
        let mut st = conn.prepare(
            "SELECT photo_key, bytes FROM thumb_cache WHERE (last_used, photo_key) > (?1, ?2)
             ORDER BY last_used ASC, photo_key ASC LIMIT ?3",
        )?;
        st.query_map(params![lu, k, n], |r| Ok((r.get(0)?, r.get(1)?)))?.collect()
    }

    fn drop_rows(&self, rows: &[(String, i64)]) -> rusqlite::Result<()> {
        let mut conn = self.catalog.conn.lock().unwrap_or_else(|e| e.into_inner());
        let tx = conn.transaction()?;
        for (k, _) in rows {
            tx.execute("DELETE FROM thumb_cache WHERE photo_key = ?1", [k])?;
        }
        tx.commit()
    }

    fn cache_path(&self, photo_key: &str) -> PathBuf {
        let h = format!("{:016x}", xxh3_64(photo_key.as_bytes()));
        self.cache_dir.join(CACHE_SUBDIR).join(&h[..2]).join(format!("{h}.jpg"))
    }

    /// Where the bird is: the stored box, else read back once from SuperPicky's
    /// debug image (and stored). `None`: no box to be had.
    fn bird_box(&self, id: i64) -> Option<BirdBox> {
        let (bbox, yolo, vol): (Option<String>, Option<String>, String) = {
            let conn = self.catalog.conn.lock().unwrap_or_else(|e| e.into_inner());
            conn.query_row("SELECT bbox, yolo_rel, volume_key FROM sp_photo WHERE id = ?1", [id], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?))
            })
            .ok()?
        };
        if let Some(b) = bbox.as_deref().and_then(parse_bbox) {
            return Some(b);
        }
        let path = join_mount(&mount_of_key(&vol)?, &yolo?);
        let len = std::fs::metadata(&path).ok()?.len();
        if len > MAX_YOLO_BYTES {
            return None;
        }
        let found = detect_red_box(&std::fs::read(&path).ok()?)?;
        let conn = self.catalog.conn.lock().unwrap_or_else(|e| e.into_inner());
        let _ = conn.execute(
            "UPDATE sp_photo SET bbox = ?2 WHERE id = ?1 AND bbox IS NULL",
            params![id, format_bbox(&found)],
        );
        Some(found)
    }

    fn photo_key(&self, id: i64) -> Option<String> {
        let conn = self.catalog.conn.lock().unwrap_or_else(|e| e.into_inner());
        conn.query_row("SELECT photo_key FROM sp_photo WHERE id = ?1", [id], |r| r.get(0)).ok()
    }

    /// Core of a request, independent of the protocol plumbing.
    pub fn serve(&self, id: i64, size: Size) -> Result<Served, Code> {
        let key = self.photo_key(id).ok_or(Code::NotFound)?;
        if size == Size::S
            && let Some(jpeg) = self.read_cached(&key)
        {
            return Ok(Served { jpeg, cached: true });
        }
        let path = self.resolve_path(id).ok_or(Code::NotFound)?;
        let jpeg = match size {
            Size::S => {
                let bird = self.bird_box(id);
                bird.and_then(|b| crop_bird(&path, &b, SMALL_EDGE))
                    .or_else(|| crate::thumbs::make_sized(&path, SMALL_EDGE, None))
            }
            Size::M => crate::thumbs::make_sized(&path, MEDIUM_EDGE, None),
            Size::L => crate::thumbs::make_sized(&path, LARGE_EDGE, None),
        }
        .ok_or(Code::NotFound)?;
        if size == Size::S {
            let stored = self.write_cached(&key, &jpeg);
            return Ok(Served { jpeg, cached: stored });
        }
        Ok(Served { jpeg, cached: false })
    }

    fn read_cached(&self, key: &str) -> Option<Vec<u8>> {
        let path = self.cache_path(key);
        let bytes = std::fs::read(&path).ok().filter(|b| !b.is_empty());
        let conn = self.catalog.conn.lock().unwrap_or_else(|e| e.into_inner());
        match bytes {
            Some(bytes) => {
                // Upsert: a file without a row becomes tracked (and evictable).
                let _ = conn.execute(
                    "INSERT INTO thumb_cache(photo_key, bytes, last_used)
                     VALUES (?1, ?2, strftime('%Y-%m-%dT%H:%M:%SZ','now'))
                     ON CONFLICT(photo_key) DO UPDATE SET last_used = excluded.last_used",
                    params![key, bytes.len() as i64],
                );
                Some(bytes)
            }
            None => {
                // File gone (or empty): forget the row so totals stay honest.
                let _ = conn.execute("DELETE FROM thumb_cache WHERE photo_key = ?1", [key]);
                None
            }
        }
    }

    fn write_cached(&self, key: &str, jpeg: &[u8]) -> bool {
        let path = self.cache_path(key);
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
        {
            let conn = self.catalog.conn.lock().unwrap_or_else(|e| e.into_inner());
            let _ = conn.execute(
                "INSERT INTO thumb_cache(photo_key, bytes, last_used)
                 VALUES (?1, ?2, strftime('%Y-%m-%dT%H:%M:%SZ','now'))
                 ON CONFLICT(photo_key) DO UPDATE SET bytes = ?2, last_used = excluded.last_used",
                params![key, jpeg.len() as i64],
            );
        }
        self.evict();
        true
    }

    /// Over the cap → delete least-recently-used entries down to 90% of it.
    /// Files are deleted with the catalog lock released.
    fn evict(&self) {
        let total: i64 = {
            let conn = self.catalog.conn.lock().unwrap_or_else(|e| e.into_inner());
            conn.query_row("SELECT COALESCE(SUM(bytes),0) FROM thumb_cache", [], |r| r.get(0)).unwrap_or(0)
        };
        let mut total = total.max(0) as u64;
        if total <= self.cap {
            return;
        }
        let target = self.cap / 10 * 9;
        let mut victims: Vec<(String, i64)> = Vec::new();
        let mut after: Option<(String, String)> = None;
        'collect: while total > target {
            let conn_batch = {
                let conn = self.catalog.conn.lock().unwrap_or_else(|e| e.into_inner());
                let (lu, k) = after.clone().unwrap_or_default();
                let Ok(mut st) = conn.prepare(
                    "SELECT photo_key, bytes, last_used FROM thumb_cache WHERE (last_used, photo_key) > (?1, ?2)
                     ORDER BY last_used ASC, photo_key ASC LIMIT 500",
                ) else {
                    break;
                };
                let Ok(it) = st.query_map(params![lu, k], |r| {
                    Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?, r.get::<_, String>(2)?))
                }) else {
                    break;
                };
                it.flatten().collect::<Vec<_>>()
            };
            if conn_batch.is_empty() {
                break;
            }
            for (key, bytes, lu) in conn_batch {
                if total <= target {
                    break 'collect;
                }
                total = total.saturating_sub(bytes.max(0) as u64);
                after = Some((lu, key.clone()));
                victims.push((key, bytes));
            }
        }
        for (key, _) in &victims {
            let _ = std::fs::remove_file(self.cache_path(key));
        }
        let _ = self.drop_rows(&victims);
    }

    fn worker(&self) {
        loop {
            let job = {
                let mut stack = self.stack.lock().unwrap_or_else(|e| e.into_inner());
                loop {
                    if let Some(j) = stack.pop() {
                        break j;
                    }
                    stack = self.ready.wait(stack).unwrap_or_else(|e| e.into_inner());
                }
            };
            job.responder.respond(self.run_job(job.id, job.size));
        }
    }

    /// A worker never rejects a job for being unwanted (see `set_wanted`).
    fn run_job(&self, id: i64, size: Size) -> Response<Vec<u8>> {
        match std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| self.serve(id, size))) {
            Ok(Ok(s)) => jpeg(s.jpeg, s.cached && size == Size::S),
            Ok(Err(_)) | Err(_) => status(StatusCode::NOT_FOUND),
        }
    }

    /// Resolve every catalog root's volume once per process (statfs/diskutil can stall
    /// on a stale mount, so this runs on its own thread when the stats page opens).
    pub fn warm_once(self: &Arc<Self>) {
        if self.warmed.swap(true, Ordering::AcqRel) {
            return;
        }
        let me = Arc::clone(self);
        let _ = std::thread::Builder::new().name("birdthumb-warm".into()).spawn(move || warm_volumes(&me.catalog));
    }
}

/// The bird cut out of the photo's embedded preview: 4:3 around the box, `edge` px long.
fn crop_bird(path: &std::path::Path, bird: &BirdBox, edge: u32) -> Option<Vec<u8>> {
    let raw = bv_preview::RawFile::open(path).ok()?;
    let info = raw.info();
    let orientation = info.orientation.unwrap_or(1);
    let largest = info.largest()?;
    let stored = (largest.width, largest.height);
    let (uw, uh) = if (5..=8).contains(&orientation) { (stored.1, stored.0) } else { stored };
    if uw == 0 || uh == 0 {
        return None;
    }
    let rect = frame(bird.upright(stored, orientation), uw as f64 / uh as f64);
    // The cheapest preview whose crop still has `edge` pixels on its long side.
    let share = (rect[2] * uw as f64).max(rect[3] * uh as f64) / uw.max(uh) as f64;
    let need = (edge as f64 / share.max(0.01)).ceil().min(u32::MAX as f64) as u32;
    let src = info.smallest_at_least(need)?;
    // Smaller previews can be cropped differently (e.g. 3:2 inside a 4:3 frame): only use
    // one with the same shape as the largest.
    let same_shape = (src.width as f64 / src.height.max(1) as f64 - stored.0 as f64 / stored.1.max(1) as f64).abs() < 0.02;
    let src = if same_shape { src } else { largest };
    let bytes = raw.read(src).ok()?;
    bv_preview::thumb::make_crop_oriented(&bytes, rect, edge, QUALITY, orientation).ok().map(|t| t.jpeg)
}

/// Deletes the whole-frame thumbnails older versions kept directly in the cache folder.
fn remove_legacy_cache(dir: &std::path::Path) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for e in entries.flatten() {
        let name = e.file_name();
        let name = name.to_string_lossy();
        if name.len() == 2 && name.bytes().all(|b| b.is_ascii_hexdigit()) && e.path().is_dir() {
            let _ = std::fs::remove_dir_all(e.path());
        }
    }
}

fn is_wanted(w: &Option<std::collections::HashSet<i64>>, id: i64) -> bool {
    w.as_ref().is_none_or(|s| s.contains(&id))
}

fn warm_volumes(cat: &Catalog) {
    let paths: Vec<String> = {
        let conn = cat.conn.lock().unwrap_or_else(|e| e.into_inner());
        let Ok(mut st) = conn.prepare("SELECT path FROM root") else { return };
        let Ok(it) = st.query_map([], |r| r.get::<_, String>(0)) else { return };
        it.flatten().collect()
    };
    for p in paths {
        let _ = volume_of(std::path::Path::new(&p));
    }
}

fn io_err(e: rusqlite::Error) -> std::io::Error {
    std::io::Error::other(e.to_string())
}

fn jpeg(bytes: Vec<u8>, long_lived: bool) -> Response<Vec<u8>> {
    let mut b = Response::builder()
        .header(header::CONTENT_TYPE, "image/jpeg")
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*");
    if long_lived {
        b = b.header(header::CACHE_CONTROL, "max-age=31536000");
    }
    b.body(bytes).unwrap()
}

fn status(code: StatusCode) -> Response<Vec<u8>> {
    Response::builder()
        .status(code)
        .header(header::CACHE_CONTROL, "no-store")
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .body(Vec::new())
        .unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::stats::testutil::TempDir;
    use std::path::Path;

    fn sample_dir() -> PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../samples/raw-pixls/nikon-z8")
    }

    fn sample_nef() -> Option<PathBuf> {
        let mut v: Vec<PathBuf> = std::fs::read_dir(sample_dir())
            .ok()?
            .flatten()
            .map(|e| e.path())
            .filter(|p| p.extension().is_some_and(|e| e.eq_ignore_ascii_case("nef")))
            .collect();
        v.sort();
        v.into_iter().next()
    }

    fn insert_photo(cat: &Catalog, id: i64, key: &str, vol: &str, rel: &str) {
        let conn = cat.conn.lock().unwrap();
        conn.execute(
            "INSERT OR IGNORE INTO source_db(id, volume_key, dir_rel, status) VALUES (1, 'v', '', 'ok')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO sp_photo(id, photo_key, source_db_id, volume_key, path_rel, stem, has_bird)
             VALUES (?1, ?2, 1, ?3, ?4, 'x', 1)",
            params![id, key, vol, rel],
        )
        .unwrap();
    }

    fn setup(cap: u64) -> (TempDir, Arc<Catalog>, Arc<BirdThumbs>) {
        let dir = TempDir::new("birdthumb");
        let cat = Arc::new(Catalog::open_test());
        let t = BirdThumbs::build(dir.path().join("cache"), Arc::clone(&cat), cap);
        (dir, cat, t)
    }

    #[test]
    fn parse_url_cases() {
        assert_eq!(parse_url("12-s"), Some((12, Size::S)));
        assert_eq!(parse_url("12-m"), Some((12, Size::M)));
        assert_eq!(parse_url("/12-s"), Some((12, Size::S)));
        for bad in ["12-x", "abc-s", "", "/", "-1-s", "12-", "-s", "12", "99999999999999999999999-s", "1-s-s"] {
            assert_eq!(parse_url(bad), None, "{bad}");
        }
    }

    #[test]
    fn missing_source_404() {
        let (_d, cat, t) = setup(CACHE_CAP);
        insert_photo(&cat, 1, "k1", "uuid:gone", "a.nef");
        assert_eq!(t.serve(1, Size::S), Err(Code::NotFound));
        assert_eq!(t.serve(999, Size::M), Err(Code::NotFound));
        assert_eq!(t.resolve_path(1), None);
    }

    #[test]
    fn cache_hit_without_source() {
        let Some(nef) = sample_nef() else {
            eprintln!("skipped: samples/raw-pixls/nikon-z8 missing");
            return;
        };
        let nef = nef.canonicalize().unwrap();
        let (_d, cat, t) = setup(CACHE_CAP);
        let v = volume_of(&nef).expect("volume");
        // The system volume mounts at /System/Volumes/Data, firmlinked to `/`.
        let rel = super::super::catalog::rel_to_mount(&nef, &v.mount)
            .or_else(|| super::super::catalog::rel_to_mount(&nef, Path::new("/")))
            .expect("rel");
        insert_photo(&cat, 1, "k1", &v.key, &rel);
        assert!(t.resolve_path(1).is_some());
        let first = t.serve(1, Size::S).expect("generate");
        assert!(first.cached && !first.jpeg.is_empty());
        assert!(t.cache_path("k1").is_file());
        // Source goes offline; the old row stamp lets us see the hit refresh it.
        {
            let conn = cat.conn.lock().unwrap();
            conn.execute("UPDATE sp_photo SET volume_key = 'uuid:unknown'", []).unwrap();
            conn.execute("UPDATE thumb_cache SET last_used = '2000-01-01T00:00:00Z'", []).unwrap();
        }
        assert_eq!(t.resolve_path(1), None);
        let again = t.serve(1, Size::S).expect("cache hit");
        assert_eq!(again.jpeg, first.jpeg);
        let last: String = cat
            .conn
            .lock()
            .unwrap()
            .query_row("SELECT last_used FROM thumb_cache WHERE photo_key='k1'", [], |r| r.get(0))
            .unwrap();
        assert!(last.as_str() > "2000-01-01T00:00:00Z", "{last}");
        // `m` is never cached and needs the source.
        assert_eq!(t.serve(1, Size::M), Err(Code::NotFound));
    }

    fn fake_entry(t: &BirdThumbs, cat: &Catalog, key: &str, bytes: usize, last_used: &str) {
        let p = t.cache_path(key);
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(&p, vec![0u8; bytes]).unwrap();
        cat.conn
            .lock()
            .unwrap()
            .execute(
                "INSERT INTO thumb_cache(photo_key, bytes, last_used) VALUES (?1, ?2, ?3)",
                params![key, bytes as i64, last_used],
            )
            .unwrap();
    }

    fn total(cat: &Catalog) -> i64 {
        cat.conn
            .lock()
            .unwrap()
            .query_row("SELECT COALESCE(SUM(bytes),0) FROM thumb_cache", [], |r| r.get(0))
            .unwrap()
    }

    #[test]
    fn eviction_to_target() {
        let (_d, cat, t) = setup(1000); // target 900
        for (i, k) in ["a", "b", "c", "d", "e", "f"].iter().enumerate() {
            fake_entry(&t, &cat, k, 200, &format!("2026-01-0{}T00:00:00Z", i + 1));
        }
        assert_eq!(total(&cat), 1200);
        t.evict();
        assert!(total(&cat) <= 900);
        assert_eq!(total(&cat), 800); // oldest two gone, minimal deletion
        for k in ["a", "b"] {
            assert!(!t.cache_path(k).exists(), "{k}");
        }
        for k in ["c", "d", "e", "f"] {
            assert!(t.cache_path(k).exists(), "{k}");
        }
    }

    #[test]
    fn missing_cache_file_is_miss() {
        let (_d, cat, t) = setup(CACHE_CAP);
        insert_photo(&cat, 1, "k1", "uuid:gone", "a.nef");
        fake_entry(&t, &cat, "k1", 10, "2026-01-01T00:00:00Z");
        std::fs::remove_file(t.cache_path("k1")).unwrap();
        assert_eq!(t.serve(1, Size::S), Err(Code::NotFound));
        assert_eq!(total(&cat), 0);
    }

    #[test]
    fn clear_cache_frees_all() {
        let (_d, cat, t) = setup(CACHE_CAP);
        fake_entry(&t, &cat, "a", 100, "2026-01-01T00:00:00Z");
        fake_entry(&t, &cat, "b", 50, "2026-01-02T00:00:00Z");
        assert_eq!(t.clear_cache().unwrap(), 150);
        assert_eq!(total(&cat), 0);
        assert!(!t.cache_path("a").exists() && !t.cache_path("b").exists());
    }

    #[test]
    fn parse_url_ignores_query() {
        assert_eq!(parse_url("/12-s?attempt=1"), Some((12, Size::S)));
        assert_eq!(parse_url("12-m?attempt=2&x=y"), Some((12, Size::M)));
        let uri: tauri::http::Uri = "birdthumb://localhost/12-s?attempt=1".parse().unwrap();
        assert_eq!(parse_url(uri.path()), Some((12, Size::S)));
    }

    #[test]
    fn job_after_set_wanted_is_still_served() {
        let (_d, cat, t) = setup(CACHE_CAP);
        insert_photo(&cat, 7, "k7", "uuid:gone", "a.nef");
        t.set_wanted(vec![1]);
        // id 7 is outside the set but was requested afterwards: worker must try it (404 = source
        // offline here), never 204.
        assert_eq!(t.run_job(7, Size::S).status(), StatusCode::NOT_FOUND);
    }

    #[test]
    fn wanted_filter() {
        assert!(is_wanted(&None, 5));
        let s: std::collections::HashSet<i64> = [1].into();
        assert!(is_wanted(&Some(s.clone()), 1));
        assert!(!is_wanted(&Some(s), 2));
    }
}

/// Writes bird crops of a real library to look at: `BV_CROP_ROOT=/Volumes/…/2026/2026-10-25
/// BV_CROP_OUT=/tmp/x cargo test -p birdsville --release --lib real_crops -- --ignored --nocapture`.
#[cfg(test)]
#[test]
#[ignore]
fn real_crops() {
    let (Ok(root), Ok(out)) = (std::env::var("BV_CROP_ROOT"), std::env::var("BV_CROP_OUT")) else { return };
    let tmp = super::testutil::TempDir::new("crops");
    let cat = Arc::new(Catalog::open_test());
    let rep = super::scan::scan(&cat, &super::geo::Geo::empty(), &[PathBuf::from(root)], &std::sync::atomic::AtomicBool::new(false), &mut |_| {});
    println!("{rep:?}");
    let t = BirdThumbs::build(tmp.path().to_path_buf(), Arc::clone(&cat), CACHE_CAP);
    let ids: Vec<i64> = cat
        .conn
        .lock()
        .unwrap()
        .prepare("SELECT id FROM sp_photo WHERE has_bird = 1 AND file_missing = 0 ORDER BY id LIMIT 400")
        .unwrap()
        .query_map([], |r| r.get(0))
        .unwrap()
        .flatten()
        .collect();
    std::fs::create_dir_all(&out).unwrap();
    for id in ids.iter().step_by((ids.len() / 8).max(1)) {
        let start = std::time::Instant::now();
        match t.serve(*id, Size::S) {
            Ok(s) => {
                std::fs::write(PathBuf::from(&out).join(format!("{id}.jpg")), &s.jpeg).unwrap();
                println!("{id}: {} bytes in {:?}", s.jpeg.len(), start.elapsed());
            }
            Err(e) => println!("{id}: {e:?}"),
        }
    }
}
