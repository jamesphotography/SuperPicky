//! `thumb://` protocol: on-demand grid thumbnails with a memory LRU.
//!
//! Requests go onto a LIFO stack served by a fixed pool of worker threads, so
//! whatever the user scrolled to most recently is generated first. Before
//! doing any work a worker checks the job against the range the grid last
//! reported as visible (plus overscan); a job that has left that range is
//! answered with 503 and dropped. The front end re-requests a cell that is
//! still mounted when its image fails, so a cancel is never permanent.
//!
//! URL: `thumb://localhost/<generation>-<index>` (Windows: `http://thumb.localhost/…`).
//! `generation` identifies the folder listing, so a stale grid can never be served
//! thumbnails from a newer folder.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, RwLock};
use std::time::Instant;

use lru::LruCache;
use serde::Serialize;
use tauri::http::{Request, Response, StatusCode, header};
use tauri::UriSchemeResponder;

pub const LONG_EDGE: u32 = 800;
const QUALITY: i32 = 80;
const CACHE_BYTES: usize = 512 << 20;

/// Shown for files that have no usable preview. A real image, so the front
/// end can tell it apart from a cancelled request (which errors).
const NO_PREVIEW_SVG: &str = r##"<svg xmlns="http://www.w3.org/2000/svg" width="300" height="200" viewBox="0 0 300 200"><rect width="300" height="200" fill="#2a2a2a"/><text x="150" y="105" fill="#888" font-family="sans-serif" font-size="18" text-anchor="middle">no preview</text></svg>"##;

type Key = (u64, u32);

struct Job {
    key: Key,
    responder: UriSchemeResponder,
}

struct Folder {
    generation: u64,
    paths: Vec<PathBuf>,
}

struct Cache {
    lru: LruCache<Key, Arc<Vec<u8>>>,
    bytes: usize,
}

#[derive(Default, Serialize, Clone, Copy)]
#[serde(rename_all = "camelCase")]
pub struct Stats {
    pub generated: u64,
    pub gen_ms_total: f64,
    pub cache_hits: u64,
    pub cancelled: u64,
    pub failed: u64,
    pub queued: usize,
    pub cache_mb: f64,
    pub workers: usize,
}

pub struct Thumbs {
    next_gen: AtomicU64,
    folder: RwLock<Option<Arc<Folder>>>,
    marks: Arc<crate::marks::Store>,
    /// (generation, first, last) inclusive; requests outside it are cancelled.
    wanted: Mutex<(u64, u32, u32)>,
    stack: Mutex<Vec<Job>>,
    ready: Condvar,
    cache: Mutex<Cache>,
    stats: Mutex<Stats>,
}

impl Thumbs {
    pub fn new(marks: Arc<crate::marks::Store>) -> Arc<Self> {
        Arc::new(Self {
            next_gen: AtomicU64::new(1),
            folder: RwLock::new(None),
            marks,
            wanted: Mutex::new((0, 0, u32::MAX)),
            stack: Mutex::new(Vec::new()),
            ready: Condvar::new(),
            cache: Mutex::new(Cache { lru: LruCache::unbounded(), bytes: 0 }),
            stats: Mutex::new(Stats::default()),
        })
    }

    pub fn orientation(&self, generation: u64, idx: u32) -> Option<u16> {
        self.marks.orientation(generation, idx as usize)
    }

    pub fn invalidate(&self, generation: u64, idx: u32) {
        let mut c = self.cache.lock().unwrap();
        if let Some(old) = c.lru.pop(&(generation, idx)) {
            c.bytes = c.bytes.saturating_sub(old.len());
        }
    }

    pub fn start_workers(self: &Arc<Self>) -> usize {
        let n = std::thread::available_parallelism().map_or(4, |n| n.get()).saturating_sub(2).max(2);
        for i in 0..n {
            let me = Arc::clone(self);
            std::thread::Builder::new()
                .name(format!("thumb-{i}"))
                .spawn(move || me.worker())
                .expect("spawn thumbnail worker");
        }
        self.stats.lock().unwrap().workers = n;
        n
    }

    /// Installs a new folder listing and returns its generation.
    pub fn set_folder(&self, paths: Vec<PathBuf>) -> u64 {
        let generation = self.next_gen.fetch_add(1, Ordering::Relaxed);
        *self.folder.write().unwrap() = Some(Arc::new(Folder { generation, paths }));
        *self.wanted.lock().unwrap() = (generation, 0, u32::MAX);
        // Old-folder thumbnails are useless now; free the memory.
        let mut c = self.cache.lock().unwrap();
        c.lru.clear();
        c.bytes = 0;
        generation
    }

    /// Records the mounted range, widened by one range-length on each side:
    /// a newly mounted cell's request can reach a worker before the
    /// `set_visible` call that mounted it, and must not be cancelled for that.
    pub fn set_wanted(&self, generation: u64, first: u32, last: u32) {
        let span = last.saturating_sub(first).saturating_add(1);
        *self.wanted.lock().unwrap() =
            (generation, first.saturating_sub(span), last.saturating_add(span));
    }

    /// The file behind a grid index, if `generation` is still current.
    pub fn path(&self, generation: u64, idx: u32) -> Option<PathBuf> {
        let folder = self.folder.read().unwrap();
        let f = folder.as_ref().filter(|f| f.generation == generation)?;
        f.paths.get(idx as usize).cloned()
    }

    /// Thumbnails are waiting to be generated.
    pub fn busy(&self) -> bool {
        !self.stack.lock().unwrap().is_empty()
    }

    pub fn stats(&self) -> Stats {
        let mut s = *self.stats.lock().unwrap();
        s.queued = self.stack.lock().unwrap().len();
        s.cache_mb = self.cache.lock().unwrap().bytes as f64 / 1048576.0;
        s
    }

    /// Protocol entry point. Must not block: answers from cache or queues.
    pub fn handle(&self, req: Request<Vec<u8>>, responder: UriSchemeResponder) {
        let Some(key) = parse_key(req.uri().path()) else {
            responder.respond(status(StatusCode::BAD_REQUEST));
            return;
        };
        if let Some(bytes) = self.cache.lock().unwrap().lru.get(&key).cloned() {
            self.stats.lock().unwrap().cache_hits += 1;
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
                    if let Some(j) = stack.pop() {
                        break j;
                    }
                    stack = self.ready.wait(stack).unwrap();
                }
            };
            let Job { key, responder } = job;
            let resp = match std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| self.run(key))) {
                Ok(r) => r,
                Err(_) => {
                    self.stats.lock().unwrap().failed += 1;
                    no_preview()
                }
            };
            responder.respond(resp);
        }
    }

    fn run(&self, key: Key) -> Response<Vec<u8>> {
        let (generation, idx) = key;
        let path = {
            let folder = self.folder.read().unwrap();
            match folder.as_ref() {
                Some(f) if f.generation == generation => f.paths.get(idx as usize).cloned(),
                _ => None,
            }
        };
        let Some(path) = path else {
            return status(StatusCode::GONE);
        };
        let (wgen, first, last) = *self.wanted.lock().unwrap();
        if wgen != generation || idx < first || idx > last {
            self.stats.lock().unwrap().cancelled += 1;
            return status(StatusCode::SERVICE_UNAVAILABLE);
        }
        // Another worker may have finished the same key meanwhile (a retry
        // racing the original request).
        if let Some(bytes) = self.cache.lock().unwrap().lru.get(&key).cloned() {
            return jpeg(bytes.as_ref().clone());
        }

        let t = Instant::now();
        let ori_override = self.marks.orientation(generation, idx as usize);
        match make_item(&path, ori_override) {
            MakeItem::Jpeg(bytes) => {
                let ms = t.elapsed().as_secs_f64() * 1000.0;
                {
                    let mut s = self.stats.lock().unwrap();
                    s.generated += 1;
                    s.gen_ms_total += ms;
                }
                self.insert(key, bytes.clone());
                jpeg(bytes)
            }
            MakeItem::Svg(bytes) => svg(bytes),
            MakeItem::NoPreview => {
                self.stats.lock().unwrap().failed += 1;
                no_preview()
            }
        }
    }

    fn insert(&self, key: Key, bytes: Vec<u8>) {
        let mut c = self.cache.lock().unwrap();
        // Only the current folder's thumbnails are worth keeping.
        if self.folder.read().unwrap().as_ref().is_none_or(|f| f.generation != key.0) {
            return;
        }
        c.bytes += bytes.len();
        if let Some(old) = c.lru.put(key, Arc::new(bytes)) {
            c.bytes -= old.len();
        }
        while c.bytes > CACHE_BYTES {
            match c.lru.pop_lru() {
                Some((_, v)) => c.bytes -= v.len(),
                None => break,
            }
        }
    }
}

fn svg(bytes: Vec<u8>) -> Response<Vec<u8>> {
    Response::builder()
        .header(header::CONTENT_TYPE, "image/svg+xml")
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .body(bytes)
        .unwrap()
}

fn no_preview() -> Response<Vec<u8>> {
    svg(NO_PREVIEW_SVG.as_bytes().to_vec())
}

/// Generates a dark-grey SVG placeholder with a play triangle and upper-case extension
/// (e.g. `MOV`, `MP4`) without opening the video file.
pub fn video_placeholder_svg(path: &Path) -> Vec<u8> {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| {
            e.chars()
                .filter(|c| c.is_ascii_alphanumeric())
                .take(8)
                .collect::<String>()
                .to_ascii_uppercase()
        })
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "VIDEO".to_string());
    format!(
        r##"<svg xmlns="http://www.w3.org/2000/svg" width="300" height="200" viewBox="0 0 300 200"><rect width="300" height="200" fill="#1e2024"/><circle cx="150" cy="88" r="30" fill="#ffffff" fill-opacity="0.12" stroke="#ffffff" stroke-opacity="0.35" stroke-width="2"/><polygon points="141,74 141,102 166,88" fill="#e5e7eb"/><text x="150" y="148" fill="#9ca3af" font-family="sans-serif" font-size="16" font-weight="600" letter-spacing="1.5" text-anchor="middle">{ext}</text></svg>"##
    )
    .into_bytes()
}

#[derive(Debug, PartialEq, Eq)]
enum MakeItem {
    Jpeg(Vec<u8>),
    Svg(Vec<u8>),
    NoPreview,
}

fn make_item(path: &Path, orientation_override: Option<u16>) -> MakeItem {
    if crate::scanner::is_video_path(path) {
        return MakeItem::Svg(video_placeholder_svg(path));
    }
    match make(path, orientation_override) {
        Some(bytes) => MakeItem::Jpeg(bytes),
        None => MakeItem::NoPreview,
    }
}

fn make(path: &Path, orientation_override: Option<u16>) -> Option<Vec<u8>> {
    make_sized(path, LONG_EDGE, orientation_override)
}

/// Embedded JPEG → thumbnail with the given long edge.
pub(crate) fn make_sized(path: &Path, long_edge: u32, orientation_override: Option<u16>) -> Option<Vec<u8>> {
    let raw = bv_preview::RawFile::open(path).ok()?;
    let src = raw.info().smallest_at_least(long_edge)?;
    let bytes = raw.read(src).ok()?;
    let orientation = orientation_override.or(raw.info().orientation).unwrap_or(1);
    let th = bv_preview::thumb::make_thumbnail_oriented(&bytes, long_edge, QUALITY, orientation).ok()?;
    Some(th.jpeg)
}

/// `/<generation>-<index>` → key.
fn parse_key(path: &str) -> Option<Key> {
    let (g, i) = path.trim_start_matches('/').split_once('-')?;
    Some((g.parse().ok()?, i.parse().ok()?))
}

fn jpeg(bytes: Vec<u8>) -> Response<Vec<u8>> {
    Response::builder()
        .header(header::CONTENT_TYPE, "image/jpeg")
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .body(bytes)
        .unwrap()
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

    #[test]
    fn keys() {
        assert_eq!(parse_key("/3-17"), Some((3, 17)));
        assert_eq!(parse_key("3-17"), Some((3, 17)));
        assert_eq!(parse_key("/3"), None);
        assert_eq!(parse_key("/a-1"), None);
        assert_eq!(parse_key("/1-99999999999"), None);
    }

    #[test]
    fn video_short_circuits_without_opening_file() {
        let dir = std::env::temp_dir().join(format!("bv-thumb-vid-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        // Even a real JPEG/NEF or garbage renamed to .mp4 must return the video SVG without decoding.
        let fake_mp4 = dir.join("clip.mp4");
        std::fs::write(&fake_mp4, [0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, b'J', b'F', b'I', b'F']).unwrap();
        let res = make_item(&fake_mp4, None);
        let _ = std::fs::remove_dir_all(&dir);
        match res {
            MakeItem::Svg(bytes) => {
                let text = String::from_utf8(bytes).unwrap();
                assert!(text.contains("<svg") && text.contains("MP4"));
                assert!(!text.contains("no preview"));
            }
            other => panic!("expected video SVG placeholder, got {other:?}"),
        }
    }
}
