//! `preview://` protocol: single-image (loupe) previews.
//!
//! URL: `preview://localhost/<generation>-<index>-<size>` (Windows:
//! `http://preview.localhost/…`). `size` is the long edge the view needs in
//! device pixels; `0` asks for the largest embedded image at full size (100%).
//!
//! A small worker pool of its own, so the loupe never waits behind grid
//! thumbnails. Identical requests (the prefetch and the `<img>` that later
//! shows it) share one job. The loupe reports which entries it wants (the
//! current one and its prefetch neighbours); a queued job for anything else
//! is answered with 503 and dropped.

use std::collections::HashMap;
#[cfg(feature = "culling")]
use std::collections::VecDeque;
use std::path::{Path, PathBuf};
#[cfg(feature = "culling")]
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex};

use lru::LruCache;
use tauri::http::{Request, Response, StatusCode, header};
use tauri::UriSchemeResponder;

use crate::thumbs::Thumbs;

const WORKERS: usize = 3;
const CACHE_BYTES: usize = 384 << 20;
const QUALITY: i32 = 90;
const MAX_SIZE: u32 = 16384;
/// When zooming to full size (size == 0) on a RAW file whose largest embedded JPEG
/// is smaller than this long edge (e.g. DJI drone DNGs with 960×720 previews),
/// decode full-resolution sensor data via `rawler` on demand.
const HD_RAW_FALLBACK_LONG_EDGE: u32 = 2560;

/// 图标代替文字，各语言通用 / A picture instead of words, so it suits every language.
const NO_PREVIEW_SVG: &str = r##"<svg xmlns="http://www.w3.org/2000/svg" width="600" height="400" viewBox="0 0 600 400"><rect width="600" height="400" fill="#2a2a2a"/><g data-kind="no-preview" transform="translate(252 152) scale(4)" fill="none" stroke="#777" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3-3a2 2 0 0 0-3 0l-9 9"/><path d="M2 2l20 20"/></g></svg>"##;

/// (generation, index, size); size 0 = full.
type Key = (u64, u32, u32);

struct RawJob {
    key: Key,
    path: PathBuf,
    orientation: Option<u16>,
}

enum Fail {
    NoPreview,
    VideoSvg(Vec<u8>),
    Status(StatusCode),
}

enum FastResult {
    Ready(Vec<u8>),
    VideoSvg(Vec<u8>),
    NeedsRawDecode { orientation: Option<u16> },
    Fail(Fail),
}

struct Cache {
    lru: LruCache<Key, Arc<Vec<u8>>>,
    bytes: usize,
}

pub struct Previews {
    thumbs: Arc<Thumbs>,
    /// (generation, entry indices) the loupe currently wants, ordered by priority
    /// (currently displayed photo(s) first, then prefetch neighbours).
    wanted: Mutex<(u64, Vec<u32>)>,
    /// Fast embedded-JPEG jobs waiting for a worker.
    stack: Mutex<Vec<Key>>,
    ready: Condvar,
    /// Slow full-sensor `rawler` jobs waiting for the single dedicated RAW decoder thread.
    /// Kept separate from `stack` so fast embedded-JPEG previews never stall behind `rawler`.
    raw_stack: Mutex<Vec<RawJob>>,
    raw_ready: Condvar,
    /// Responders per key, for queued and running jobs.
    pending: Mutex<HashMap<Key, Vec<UriSchemeResponder>>>,
    cache: Mutex<Cache>,
    /// Whitelisted ad-hoc image paths (e.g. BirdID panel dropped/pasted/screenshot files),
    /// keyed by an opaque token so `preview://` never accepts arbitrary paths from the URL.
    #[cfg(feature = "culling")]
    adhoc: Mutex<(HashMap<u64, PathBuf>, VecDeque<u64>)>,
    #[cfg(feature = "culling")]
    adhoc_seq: AtomicU64,
}

#[cfg(feature = "culling")]
const MAX_ADHOC_TOKENS: usize = 32;

impl Previews {
    pub fn new(thumbs: Arc<Thumbs>) -> Arc<Self> {
        let me = Arc::new(Self {
            thumbs,
            wanted: Mutex::new((0, Vec::new())),
            stack: Mutex::new(Vec::new()),
            ready: Condvar::new(),
            raw_stack: Mutex::new(Vec::new()),
            raw_ready: Condvar::new(),
            pending: Mutex::new(HashMap::new()),
            cache: Mutex::new(Cache { lru: LruCache::unbounded(), bytes: 0 }),
            #[cfg(feature = "culling")]
            adhoc: Mutex::new((HashMap::new(), VecDeque::new())),
            #[cfg(feature = "culling")]
            adhoc_seq: AtomicU64::new(1),
        });
        for i in 0..WORKERS {
            let w = Arc::clone(&me);
            std::thread::Builder::new()
                .name(format!("preview-{i}"))
                .spawn(move || w.worker())
                .expect("spawn preview worker");
        }
        {
            let w = Arc::clone(&me);
            std::thread::Builder::new()
                .name("preview-raw".into())
                .spawn(move || w.raw_worker())
                .expect("spawn preview raw worker");
        }
        me
    }

    pub fn set_wanted(&self, generation: u64, indices: Vec<u32>) {
        *self.wanted.lock().unwrap() = (generation, indices);
        // Immediately drop queued (not yet running) raw-decode jobs that are no longer wanted.
        let dropped: Vec<Key> = {
            let mut raw = self.raw_stack.lock().unwrap();
            let mut removed = Vec::new();
            let mut i = 0;
            while i < raw.len() {
                let k = raw[i].key;
                if !self.is_wanted(k.0, k.1) {
                    raw.swap_remove(i);
                    removed.push(k);
                } else {
                    i += 1;
                }
            }
            removed
        };
        for k in dropped {
            self.respond(k, Err(Fail::Status(StatusCode::SERVICE_UNAVAILABLE)));
        }
        // Drop cached previews of older folders.
        let mut c = self.cache.lock().unwrap();
        let stale: Vec<Key> = c.lru.iter().filter(|(k, _)| k.0 != generation).map(|(k, _)| *k).collect();
        for k in stale {
            if let Some(v) = c.lru.pop(&k) {
                c.bytes -= v.len();
            }
        }
    }

    /// Registers an ad-hoc file path (for the BirdID panel) and returns an opaque token.
    #[cfg(feature = "culling")]
    pub fn register_adhoc(&self, path: PathBuf) -> u64 {
        let id = self.adhoc_seq.fetch_add(1, Ordering::Relaxed);
        let mut guard = self.adhoc.lock().unwrap();
        guard.0.insert(id, path);
        guard.1.push_back(id);
        while guard.1.len() > MAX_ADHOC_TOKENS {
            if let Some(old) = guard.1.pop_front() {
                guard.0.remove(&old);
            }
        }
        id
    }

    /// Protocol entry point. Must not block: answers from cache or queues.
    pub fn handle(&self, req: Request<Vec<u8>>, responder: UriSchemeResponder) {
        self.thumbs.note_activity();
        let req_path = req.uri().path();
        #[cfg(feature = "culling")]
        if let Some((id, size)) = parse_adhoc_key(req_path) {
            let path = self.adhoc.lock().unwrap().0.get(&id).cloned();
            let Some(path) = path else {
                responder.respond(status(StatusCode::NOT_FOUND));
                return;
            };
            std::thread::spawn(move || {
                responder.respond(serve_adhoc(&path, size));
            });
            return;
        }
        let Some(key) = parse_key(req_path) else {
            responder.respond(status(StatusCode::BAD_REQUEST));
            return;
        };
        if let Some(bytes) = self.cache.lock().unwrap().lru.get(&key).cloned() {
            responder.respond(jpeg(bytes.as_ref().clone()));
            return;
        }
        {
            let mut pending = self.pending.lock().unwrap();
            if let Some(waiting) = pending.get_mut(&key) {
                waiting.push(responder);
                return;
            }
            pending.insert(key, vec![responder]);
        }
        self.stack.lock().unwrap().push(key);
        self.ready.notify_one();
    }

    fn respond(&self, key: Key, reply: Result<Arc<Vec<u8>>, Fail>) {
        let waiting = self.pending.lock().unwrap().remove(&key).unwrap_or_default();
        for r in waiting {
            r.respond(match &reply {
                Ok(bytes) => jpeg(bytes.as_ref().clone()),
                Err(Fail::NoPreview) => no_preview(),
                Err(Fail::VideoSvg(bytes)) => svg(bytes.clone()),
                Err(Fail::Status(code)) => status(*code),
            });
        }
    }

    /// Lower rank = higher priority: current photo (`wanted[0]`) always jumps ahead of neighbours.
    fn priority_of(&self, key: Key) -> usize {
        let (wgen, wanted) = &*self.wanted.lock().unwrap();
        if *wgen != key.0 {
            return usize::MAX - 1;
        }
        wanted.iter().position(|&idx| idx == key.1).unwrap_or(usize::MAX)
    }

    fn pop_best_key(&self, stack: &mut Vec<Key>) -> Option<Key> {
        if stack.is_empty() {
            return None;
        }
        // Scan from the back so ties preserve LIFO order (most recent first).
        let mut best_pos = stack.len() - 1;
        let mut best_prio = self.priority_of(stack[best_pos]);
        if best_prio > 0 {
            for i in (0..best_pos).rev() {
                let p = self.priority_of(stack[i]);
                if p < best_prio {
                    best_prio = p;
                    best_pos = i;
                    if best_prio == 0 {
                        break;
                    }
                }
            }
        }
        Some(stack.remove(best_pos))
    }

    fn pop_best_raw(&self, stack: &mut Vec<RawJob>) -> Option<RawJob> {
        if stack.is_empty() {
            return None;
        }
        let mut best_pos = stack.len() - 1;
        let mut best_prio = self.priority_of(stack[best_pos].key);
        if best_prio > 0 {
            for i in (0..best_pos).rev() {
                let p = self.priority_of(stack[i].key);
                if p < best_prio {
                    best_prio = p;
                    best_pos = i;
                    if best_prio == 0 {
                        break;
                    }
                }
            }
        }
        Some(stack.remove(best_pos))
    }

    fn worker(&self) {
        loop {
            let key = {
                let mut stack = self.stack.lock().unwrap();
                loop {
                    if let Some(k) = self.pop_best_key(&mut stack) {
                        break k;
                    }
                    stack = self.ready.wait(stack).unwrap();
                }
            };
            let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| self.run_fast(key)));
            match outcome {
                Ok(Some(reply)) => self.respond(key, reply),
                Ok(None) => {
                    // Handed off to the dedicated single `raw_worker` thread; `pending` stays intact.
                }
                Err(_) => self.respond(key, Err(Fail::NoPreview)),
            }
        }
    }

    fn raw_worker(&self) {
        loop {
            let job = {
                let mut stack = self.raw_stack.lock().unwrap();
                loop {
                    if let Some(j) = self.pop_best_raw(&mut stack) {
                        break j;
                    }
                    stack = self.raw_ready.wait(stack).unwrap();
                }
            };
            let key = job.key;
            let reply = match std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| self.run_raw(job))) {
                Ok(r) => r,
                Err(_) => Err(Fail::NoPreview),
            };
            self.respond(key, reply);
        }
    }

    fn is_wanted(&self, generation: u64, idx: u32) -> bool {
        let (wgen, wanted) = &*self.wanted.lock().unwrap();
        *wgen != generation || wanted.contains(&idx)
    }

    /// Returns `Some(reply)` when finished on the fast worker, or `None` when handed off to `raw_worker`.
    fn run_fast(&self, key: Key) -> Option<Result<Arc<Vec<u8>>, Fail>> {
        let (generation, idx, size) = key;
        let Some(path) = self.thumbs.path(generation, idx) else {
            return Some(Err(Fail::Status(StatusCode::GONE)));
        };
        if !self.is_wanted(generation, idx) {
            return Some(Err(Fail::Status(StatusCode::SERVICE_UNAVAILABLE)));
        }
        if let Some(bytes) = self.cache.lock().unwrap().lru.get(&key).cloned() {
            return Some(Ok(bytes));
        }
        match make_fast(&path, size, self.thumbs.orientation(generation, idx)) {
            FastResult::Ready(bytes) => {
                let bytes = Arc::new(bytes);
                self.insert(key, Arc::clone(&bytes));
                Some(Ok(bytes))
            }
            FastResult::VideoSvg(bytes) => Some(Err(Fail::VideoSvg(bytes))),
            FastResult::NeedsRawDecode { orientation } => {
                self.raw_stack.lock().unwrap().push(RawJob { key, path, orientation });
                self.raw_ready.notify_one();
                None
            }
            FastResult::Fail(f) => Some(Err(f)),
        }
    }

    fn run_raw(&self, job: RawJob) -> Result<Arc<Vec<u8>>, Fail> {
        let (generation, idx, size) = job.key;
        if !self.is_wanted(generation, idx) {
            return Err(Fail::Status(StatusCode::SERVICE_UNAVAILABLE));
        }
        if let Some(bytes) = self.cache.lock().unwrap().lru.get(&job.key).cloned() {
            return Ok(bytes);
        }
        // If full-res (`size == 0`) is already cached, resize from it instead of running `rawler` twice.
        if size > 0
            && let Some(full) = self.cache.lock().unwrap().lru.get(&(generation, idx, 0)).cloned()
        {
            let scaled = bv_preview::thumb::make_preview_oriented(&full, size, QUALITY, 1)
                .map(|t| t.jpeg)
                .map_err(|_| Fail::NoPreview)?;
            let bytes = Arc::new(scaled);
            self.insert(job.key, Arc::clone(&bytes));
            return Ok(bytes);
        }
        let bytes = match bv_preview::raw_decode::decode_raw_to_jpeg(&job.path, QUALITY, job.orientation) {
            Ok(decoded) => {
                if size == 0 {
                    decoded
                } else {
                    bv_preview::thumb::make_preview_oriented(&decoded, size, QUALITY, 1)
                        .map(|t| t.jpeg)
                        .map_err(|_| Fail::NoPreview)?
                }
            }
            Err(_) => {
                // Fall back to whatever small embedded JPEG the file carries (if any).
                make_embedded(&job.path, size, job.orientation).ok_or(Fail::NoPreview)?
            }
        };
        let bytes = Arc::new(bytes);
        self.insert(job.key, Arc::clone(&bytes));
        Ok(bytes)
    }

    pub fn invalidate(&self, generation: u64, idx: u32) {
        let mut c = self.cache.lock().unwrap();
        let keys: Vec<Key> = c.lru.iter().map(|(&k, _)| k).filter(|&(g, i, _)| g == generation && i == idx).collect();
        for k in keys {
            if let Some(old) = c.lru.pop(&k) {
                c.bytes = c.bytes.saturating_sub(old.len());
            }
        }
    }

    fn insert(&self, key: Key, bytes: Arc<Vec<u8>>) {
        let mut c = self.cache.lock().unwrap();
        // Only the folder the loupe is showing is worth keeping.
        if self.wanted.lock().unwrap().0 != key.0 {
            return;
        }
        c.bytes += bytes.len();
        if let Some(old) = c.lru.put(key, bytes) {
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

fn is_jpeg_ext(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("jpg") || e.eq_ignore_ascii_case("jpeg"))
}

/// Fast path: serves embedded JPEGs immediately or requests handoff to the dedicated `rawler` thread.
fn make_fast(path: &Path, size: u32, orientation_override: Option<u16>) -> FastResult {
    if crate::scanner::is_video_path(path) {
        return FastResult::VideoSvg(crate::thumbs::video_placeholder_svg(path));
    }
    let raw = match bv_preview::RawFile::open(path) {
        Ok(r) => r,
        Err(_) => {
            if is_jpeg_ext(path) {
                return FastResult::Fail(Fail::NoPreview);
            }
            return FastResult::NeedsRawDecode { orientation: orientation_override };
        }
    };

    let info = raw.info();
    let is_raw = !matches!(info.format, bv_preview::Format::Jpeg | bv_preview::Format::Still);
    let orientation = orientation_override.or(info.orientation).unwrap_or(1);
    let largest = info.largest();

    // On-demand full-resolution RAW decode when zooming into a RAW with no/small embedded preview.
    if is_raw && ((size == 0 && largest.is_none_or(|j| j.long_edge() < HD_RAW_FALLBACK_LONG_EDGE)) || largest.is_none()) {
        return FastResult::NeedsRawDecode { orientation: orientation_override.or(info.orientation) };
    }

    match extract_embedded(&raw, size, orientation) {
        Some(bytes) => FastResult::Ready(bytes),
        None => FastResult::Fail(Fail::NoPreview),
    }
}

fn make_embedded(path: &Path, size: u32, orientation_override: Option<u16>) -> Option<Vec<u8>> {
    let raw = bv_preview::RawFile::open(path).ok()?;
    let orientation = orientation_override.or(raw.info().orientation).unwrap_or(1);
    extract_embedded(&raw, size, orientation)
}

fn extract_embedded(raw: &bv_preview::RawFile, size: u32, orientation: u16) -> Option<Vec<u8>> {
    let info = raw.info();
    let largest = info.largest();
    let src = if size == 0 {
        largest?
    } else {
        info.smallest_at_least(size).or(largest)?
    };
    let bytes = raw.read(src).ok()?;
    let upright = !(2..=8).contains(&orientation);
    let fits = size == 0 || src.width.max(src.height) <= size;
    if upright && fits {
        // Hand the camera's JPEG over untouched, once it passes the same
        // size limits a decode would.
        bv_preview::thumb::check_source(&bytes).ok()?;
        return Some(bytes);
    }
    let target = if size == 0 { u32::MAX } else { size };
    bv_preview::thumb::make_preview_oriented(&bytes, target, QUALITY, orientation)
        .ok()
        .map(|t| t.jpeg)
}

/// `/adhoc-<id>-<size>` → (id, size) for whitelisted BirdID panel files.
#[cfg(feature = "culling")]
fn parse_adhoc_key(path: &str) -> Option<(u64, u32)> {
    let rest = path.trim_start_matches('/').strip_prefix("adhoc-")?;
    let mut it = rest.splitn(2, '-');
    let id = it.next()?.parse().ok()?;
    let s: u32 = it.next()?.parse().ok()?;
    (s <= MAX_SIZE).then_some((id, s))
}

#[cfg(feature = "culling")]
fn direct_image_mime(path: &Path) -> Option<&'static str> {
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    match ext.as_str() {
        "png" => Some("image/png"),
        "webp" => Some("image/webp"),
        "gif" => Some("image/gif"),
        _ => None,
    }
}

/// Renders one whitelisted ad-hoc image (PNG/WebP/GIF directly, JPEG/RAW via embedded preview or RAW decode).
#[cfg(feature = "culling")]
fn serve_adhoc(path: &Path, size: u32) -> Response<Vec<u8>> {
    if let Some(mime) = direct_image_mime(path) {
        return match std::fs::read(path) {
            Ok(bytes) => Response::builder()
                .header(header::CONTENT_TYPE, mime)
                .header(header::CACHE_CONTROL, "no-store")
                .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
                .body(bytes)
                .unwrap(),
            Err(_) => no_preview(),
        };
    }
    match make_fast(path, size, None) {
        FastResult::Ready(bytes) => jpeg(bytes),
        FastResult::NeedsRawDecode { orientation } => {
            match bv_preview::raw_decode::decode_raw_to_jpeg(path, QUALITY, orientation) {
                Ok(decoded) => {
                    let bytes = if size == 0 {
                        decoded
                    } else {
                        bv_preview::thumb::make_preview_oriented(&decoded, size, QUALITY, 1)
                            .map(|t| t.jpeg)
                            .unwrap_or(decoded)
                    };
                    jpeg(bytes)
                }
                Err(_) => match make_embedded(path, size, orientation) {
                    Some(bytes) => jpeg(bytes),
                    None => no_preview(),
                },
            }
        }
        FastResult::VideoSvg(bytes) => svg(bytes),
        FastResult::Fail(_) => no_preview(),
    }
}

/// `/<generation>-<index>-<size>` → key.
fn parse_key(path: &str) -> Option<Key> {
    let mut it = path.trim_start_matches('/').splitn(3, '-');
    let g = it.next()?.parse().ok()?;
    let i = it.next()?.parse().ok()?;
    let s: u32 = it.next()?.parse().ok()?;
    (s <= MAX_SIZE).then_some((g, i, s))
}

fn jpeg(bytes: Vec<u8>) -> Response<Vec<u8>> {
    Response::builder()
        .header(header::CONTENT_TYPE, "image/jpeg")
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .body(bytes)
        .unwrap()
}

fn svg(bytes: Vec<u8>) -> Response<Vec<u8>> {
    Response::builder()
        .header(header::CONTENT_TYPE, "image/svg+xml")
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .body(bytes)
        .unwrap()
}

/// A real image, so the front end can tell it apart from a cancel (which errors).
/// `no-store`: a failure (e.g. a NAS read hiccup) must not stick to the URL in
/// the WebView cache; coming back to the photo asks again.
fn no_preview() -> Response<Vec<u8>> {
    Response::builder()
        .header(header::CONTENT_TYPE, "image/svg+xml")
        .header(header::CACHE_CONTROL, "no-store")
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .body(NO_PREVIEW_SVG.as_bytes().to_vec())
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
        assert_eq!(parse_key("/3-17-3072"), Some((3, 17, 3072)));
        assert_eq!(parse_key("/3-17-0"), Some((3, 17, 0)));
        assert_eq!(parse_key("/3-17"), None);
        assert_eq!(parse_key("/3-17-99999"), None);
        assert_eq!(parse_key("/3-17-x"), None);
    }

    #[test]
    fn video_never_enters_raw_decode() {
        let dir = std::env::temp_dir().join(format!("bv-preview-vid-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let fake_mov = dir.join("clip.MOV");
        std::fs::write(&fake_mov, b"not a real video or raw").unwrap();
        let res = make_fast(&fake_mov, 0, None);
        let _ = std::fs::remove_dir_all(&dir);
        match res {
            FastResult::VideoSvg(bytes) => {
                let text = String::from_utf8(bytes).unwrap();
                assert!(text.contains("<svg") && text.contains("MOV"));
            }
            FastResult::NeedsRawDecode { .. } => panic!("video must never enter rawler"),
            FastResult::Ready(_) => panic!("video should not decode as JPEG"),
            FastResult::Fail(_) => panic!("video should return video SVG"),
        }
    }
}
