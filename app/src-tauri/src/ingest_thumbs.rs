//! `ingestthumb://` protocol: lightweight in-memory thumbnail and lightbox
//! previews for the card/folder ingest dialog.
//!
//! URL:
//! - `ingestthumb://localhost/<scan_id>-<index>`      -> 320 px grid thumbnail
//! - `ingestthumb://localhost/<scan_id>-<index>-lg`   -> 1600 px lightbox preview
//!
//! (Windows: `http://ingestthumb.localhost/...`).
//!
//! Kept strictly separate from the main grid's `Thumbs` cache and disk cache so
//! browsing a memory card before import never pollutes the main library cache,
//! and all memory is freed when the ingest dialog closes.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, RwLock};

use lru::LruCache;
use tauri::http::{Request, Response, StatusCode, header};
use tauri::UriSchemeResponder;

use crate::ingest::{FileCategory, ScannedFile};

const WORKERS: usize = 4;
const GRID_EDGE: u32 = 320;
const GRID_QUALITY: i32 = 75;
const LARGE_EDGE: u32 = 1600;
const LARGE_QUALITY: i32 = 88;
const CACHE_BYTES: usize = 128 << 20; // 128 MiB

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Size {
    Grid,
    Large,
}

type Key = (u64, u32, Size);

#[derive(Clone, Debug)]
struct Entry {
    path: PathBuf,
    is_video: bool,
    is_remote: bool,
    ext: String,
}

struct ScanList {
    scan_id: u64,
    entries: Vec<Entry>,
}

struct Job {
    key: Key,
    responder: UriSchemeResponder,
}

struct Cache {
    lru: LruCache<Key, Arc<Vec<u8>>>,
    bytes: usize,
}

pub struct IngestThumbs {
    next_id: AtomicU64,
    scan: RwLock<Option<Arc<ScanList>>>,
    /// `(scan_id, first, last)` inclusive; grid jobs outside this range return 503.
    wanted: Mutex<(u64, u32, u32)>,
    stack: Mutex<Vec<Job>>,
    ready: Condvar,
    cache: Mutex<Cache>,
}

impl IngestThumbs {
    pub fn new() -> Arc<Self> {
        let me = Arc::new(Self {
            next_id: AtomicU64::new(1),
            scan: RwLock::new(None),
            wanted: Mutex::new((0, 0, u32::MAX)),
            stack: Mutex::new(Vec::new()),
            ready: Condvar::new(),
            cache: Mutex::new(Cache {
                lru: LruCache::unbounded(),
                bytes: 0,
            }),
        });
        for i in 0..WORKERS {
            let w = Arc::clone(&me);
            std::thread::Builder::new()
                .name(format!("ingest-thumb-{i}"))
                .spawn(move || w.worker())
                .expect("spawn ingest thumb worker");
        }
        me
    }

    /// Registers a freshly scanned ingest file list and returns its `scan_id`.
    pub fn register_scan(&self, files: &[ScannedFile]) -> u64 {
        let scan_id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let entries = files
            .iter()
            .map(|f| Entry {
                path: f.path.clone(),
                is_video: f.category == FileCategory::Video,
                is_remote: f.remote.is_some(),
                ext: Path::new(&f.file_name)
                    .extension()
                    .map(|e| e.to_string_lossy().to_ascii_uppercase())
                    .unwrap_or_default(),
            })
            .collect();
        *self.scan.write().unwrap() = Some(Arc::new(ScanList { scan_id, entries }));
        *self.wanted.lock().unwrap() = (scan_id, 0, u32::MAX);
        self.clear_cache();
        scan_id
    }

    /// Updates the mounted index range (widened by one span on each side so
    /// newly mounted cells are not cancelled before `ingest_set_visible` arrives).
    pub fn set_wanted(&self, scan_id: u64, first: u32, last: u32) {
        let span = last.saturating_sub(first).saturating_add(1);
        *self.wanted.lock().unwrap() = (
            scan_id,
            first.saturating_sub(span),
            last.saturating_add(span),
        );
    }

    /// Drops the registered scan list and frees all cached thumbnail bytes.
    pub fn clear(&self) {
        *self.scan.write().unwrap() = None;
        *self.wanted.lock().unwrap() = (0, 0, 0);
        self.clear_cache();
    }

    fn clear_cache(&self) {
        let mut c = self.cache.lock().unwrap();
        c.lru.clear();
        c.bytes = 0;
    }

    fn insert(&self, key: Key, bytes: Vec<u8>) {
        let len = bytes.len();
        let mut c = self.cache.lock().unwrap();
        if let Some(old) = c.lru.put(key, Arc::new(bytes)) {
            c.bytes = c.bytes.saturating_sub(old.len());
        }
        c.bytes += len;
        while c.bytes > CACHE_BYTES {
            let Some((_, old)) = c.lru.pop_lru() else {
                break;
            };
            c.bytes = c.bytes.saturating_sub(old.len());
        }
    }

    pub fn handle(&self, req: Request<Vec<u8>>, responder: UriSchemeResponder) {
        let Some(key) = parse_key(req.uri().path()) else {
            responder.respond(status(StatusCode::BAD_REQUEST));
            return;
        };
        if let Some(bytes) = self.cache.lock().unwrap().lru.get(&key).cloned() {
            responder.respond(jpeg(bytes.as_ref().clone()));
            return;
        }
        self.stack.lock().unwrap().push(Job { key, responder });
        self.ready.notify_one();
    }

    fn worker(&self) {
        loop {
            let job = {
                let mut stack = self.stack.lock().unwrap();
                loop {
                    if let Some(j) = pop_next(&mut stack, |j| j.key.2 == Size::Large) {
                        break j;
                    }
                    stack = self.ready.wait(stack).unwrap();
                }
            };
            let resp = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| self.run(job.key)))
                .unwrap_or_else(|_| svg(placeholder_svg("ERR")));
            job.responder.respond(resp);
        }
    }

    fn run(&self, key: Key) -> Response<Vec<u8>> {
        let (scan_id, idx, size) = key;
        let entry = {
            let scan = self.scan.read().unwrap();
            match scan.as_ref() {
                Some(s) if s.scan_id == scan_id => s.entries.get(idx as usize).cloned(),
                _ => None,
            }
        };
        let Some(entry) = entry else {
            return status(StatusCode::GONE);
        };
        if size == Size::Grid {
            let (w_id, first, last) = *self.wanted.lock().unwrap();
            if w_id != scan_id || idx < first || idx > last {
                return status(StatusCode::SERVICE_UNAVAILABLE);
            }
        }
        if let Some(bytes) = self.cache.lock().unwrap().lru.get(&key).cloned() {
            return jpeg(bytes.as_ref().clone());
        }
        if entry.is_remote {
            let label = if entry.ext.is_empty() { "USB" } else { &entry.ext };
            return svg(placeholder_svg(label));
        }

        let bytes = if entry.is_video {
            crate::video::poster(&entry.path)
        } else {
            make_photo_preview(&entry.path, size)
        };
        match bytes {
            Some(data) => {
                self.insert(key, data.clone());
                jpeg(data)
            }
            None => {
                let label = if entry.ext.is_empty() { "—" } else { &entry.ext };
                svg(placeholder_svg(label))
            }
        }
    }
}

/// Picks the newest `Large` (lightbox) job ahead of `Grid` thumbnails (LIFO).
fn pop_next<T>(jobs: &mut Vec<T>, is_large: impl Fn(&T) -> bool) -> Option<T> {
    match jobs.iter().rposition(&is_large) {
        Some(pos) => Some(jobs.remove(pos)),
        None => jobs.pop(),
    }
}

fn make_photo_preview(path: &Path, size: Size) -> Option<Vec<u8>> {
    let (long_edge, quality) = match size {
        Size::Grid => (GRID_EDGE, GRID_QUALITY),
        Size::Large => (LARGE_EDGE, LARGE_QUALITY),
    };
    let raw = bv_preview::RawFile::open(path).ok()?;
    let ori = raw.info().orientation.unwrap_or(1);
    let img = *raw
        .info()
        .smallest_at_least(long_edge)
        .or_else(|| raw.info().largest())?;
    let bytes = raw.read(&img).ok()?;
    let out = bv_preview::thumb::make_preview_oriented(&bytes, long_edge, quality, ori).ok()?;
    Some(out.jpeg)
}

/// `/<scan_id>-<index>` -> Grid, `/<scan_id>-<index>-lg` -> Large.
fn parse_key(path: &str) -> Option<Key> {
    let mut parts = path.trim_start_matches('/').split('-');
    let scan_id = parts.next()?.parse().ok()?;
    let idx = parts.next()?.parse().ok()?;
    let size = match parts.next() {
        None => Size::Grid,
        Some("lg") => Size::Large,
        Some(_) => return None,
    };
    parts.next().is_none().then_some((scan_id, idx, size))
}

fn placeholder_svg(label: &str) -> Vec<u8> {
    let safe: String = label
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '—' || *c == '+')
        .take(8)
        .collect();
    format!(
        r##"<svg xmlns="http://www.w3.org/2000/svg" width="320" height="240" viewBox="0 0 320 240"><rect width="320" height="240" fill="#232323"/><text x="160" y="128" fill="#888" font-family="sans-serif" font-size="24" font-weight="600" text-anchor="middle">{safe}</text></svg>"##
    )
    .into_bytes()
}

fn jpeg(bytes: Vec<u8>) -> Response<Vec<u8>> {
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "image/jpeg")
        .header(header::CACHE_CONTROL, "public, max-age=300")
        .body(bytes)
        .unwrap()
}

fn svg(bytes: Vec<u8>) -> Response<Vec<u8>> {
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "image/svg+xml")
        .header(header::CACHE_CONTROL, "no-store")
        .body(bytes)
        .unwrap()
}

fn status(code: StatusCode) -> Response<Vec<u8>> {
    Response::builder().status(code).body(Vec::new()).unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_grid_and_large_keys() {
        assert_eq!(parse_key("/7-42"), Some((7, 42, Size::Grid)));
        assert_eq!(parse_key("/7-42-lg"), Some((7, 42, Size::Large)));
        assert_eq!(parse_key("/7-42-xl"), None);
        assert_eq!(parse_key("/bad"), None);
    }

    #[test]
    fn large_jobs_pop_before_grid_jobs() {
        let mut q = vec![
            (1, 0, Size::Grid),
            (1, 1, Size::Large),
            (1, 2, Size::Grid),
            (1, 3, Size::Large),
        ];
        let order: Vec<_> =
            std::iter::from_fn(|| pop_next(&mut q, |k| k.2 == Size::Large)).collect();
        assert_eq!(
            order,
            vec![
                (1, 3, Size::Large),
                (1, 1, Size::Large),
                (1, 2, Size::Grid),
                (1, 0, Size::Grid),
            ]
        );
    }
}
