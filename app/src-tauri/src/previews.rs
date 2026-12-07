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
use std::path::Path;
use std::sync::{Arc, Condvar, Mutex};

use lru::LruCache;
use tauri::http::{Request, Response, StatusCode, header};
use tauri::UriSchemeResponder;

use crate::thumbs::Thumbs;

const WORKERS: usize = 3;
const CACHE_BYTES: usize = 384 << 20;
const QUALITY: i32 = 90;
const MAX_SIZE: u32 = 16384;

const NO_PREVIEW_SVG: &str = r##"<svg xmlns="http://www.w3.org/2000/svg" width="600" height="400" viewBox="0 0 600 400"><rect width="600" height="400" fill="#2a2a2a"/><text x="300" y="210" fill="#888" font-family="sans-serif" font-size="28" text-anchor="middle">no preview</text></svg>"##;

/// (generation, index, size); size 0 = full.
type Key = (u64, u32, u32);

enum Fail {
    NoPreview,
    Status(StatusCode),
}

struct Cache {
    lru: LruCache<Key, Arc<Vec<u8>>>,
    bytes: usize,
}

pub struct Previews {
    thumbs: Arc<Thumbs>,
    /// (generation, entry indices) the loupe currently wants.
    wanted: Mutex<(u64, Vec<u32>)>,
    /// Jobs waiting for a worker, most recent last.
    stack: Mutex<Vec<Key>>,
    ready: Condvar,
    /// Responders per key, for queued and running jobs.
    pending: Mutex<HashMap<Key, Vec<UriSchemeResponder>>>,
    cache: Mutex<Cache>,
}

impl Previews {
    pub fn new(thumbs: Arc<Thumbs>) -> Arc<Self> {
        let me = Arc::new(Self {
            thumbs,
            wanted: Mutex::new((0, Vec::new())),
            stack: Mutex::new(Vec::new()),
            ready: Condvar::new(),
            pending: Mutex::new(HashMap::new()),
            cache: Mutex::new(Cache { lru: LruCache::unbounded(), bytes: 0 }),
        });
        for i in 0..WORKERS {
            let w = Arc::clone(&me);
            std::thread::Builder::new()
                .name(format!("preview-{i}"))
                .spawn(move || w.worker())
                .expect("spawn preview worker");
        }
        me
    }

    pub fn set_wanted(&self, generation: u64, indices: Vec<u32>) {
        *self.wanted.lock().unwrap() = (generation, indices);
        // Drop cached previews of older folders.
        let mut c = self.cache.lock().unwrap();
        let stale: Vec<Key> = c.lru.iter().filter(|(k, _)| k.0 != generation).map(|(k, _)| *k).collect();
        for k in stale {
            if let Some(v) = c.lru.pop(&k) {
                c.bytes -= v.len();
            }
        }
    }

    /// Protocol entry point. Must not block: answers from cache or queues.
    pub fn handle(&self, req: Request<Vec<u8>>, responder: UriSchemeResponder) {
        let Some(key) = parse_key(req.uri().path()) else {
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

    fn worker(&self) {
        loop {
            let key = {
                let mut stack = self.stack.lock().unwrap();
                loop {
                    if let Some(k) = stack.pop() {
                        break k;
                    }
                    stack = self.ready.wait(stack).unwrap();
                }
            };
            let reply = self.run(key);
            let waiting = self.pending.lock().unwrap().remove(&key).unwrap_or_default();
            for r in waiting {
                r.respond(match &reply {
                    Ok(bytes) => jpeg(bytes.as_ref().clone()),
                    Err(Fail::NoPreview) => no_preview(),
                    Err(Fail::Status(code)) => status(*code),
                });
            }
        }
    }

    fn run(&self, key: Key) -> Result<Arc<Vec<u8>>, Fail> {
        let (generation, idx, size) = key;
        let path = self.thumbs.path(generation, idx).ok_or(Fail::Status(StatusCode::GONE))?;
        {
            let (wgen, wanted) = &*self.wanted.lock().unwrap();
            if *wgen == generation && !wanted.contains(&idx) {
                return Err(Fail::Status(StatusCode::SERVICE_UNAVAILABLE));
            }
        }
        if let Some(bytes) = self.cache.lock().unwrap().lru.get(&key).cloned() {
            return Ok(bytes);
        }
        let bytes = Arc::new(make(&path, size, self.thumbs.orientation(generation, idx)).ok_or(Fail::NoPreview)?);
        self.insert(key, Arc::clone(&bytes));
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

/// `size` 0: the largest embedded image at full size. Otherwise scaled so
/// its long edge is at most `size`. Upright either way: the WebView must not
/// apply EXIF orientation itself (the front end sets `image-orientation: none`).
fn make(path: &Path, size: u32, orientation_override: Option<u16>) -> Option<Vec<u8>> {
    let raw = bv_preview::RawFile::open(path).ok()?;
    let info = raw.info();
    let orientation = orientation_override.or(info.orientation).unwrap_or(1);
    let src = if size == 0 { info.largest()? } else { info.smallest_at_least(size).or_else(|| info.largest())? };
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
    bv_preview::thumb::make_preview_oriented(&bytes, target, QUALITY, orientation).ok().map(|t| t.jpeg)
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

/// A real image, so the front end can tell it apart from a cancel (which errors).
fn no_preview() -> Response<Vec<u8>> {
    Response::builder()
        .header(header::CONTENT_TYPE, "image/svg+xml")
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
    use super::parse_key;

    #[test]
    fn keys() {
        assert_eq!(parse_key("/3-17-3072"), Some((3, 17, 3072)));
        assert_eq!(parse_key("/3-17-0"), Some((3, 17, 0)));
        assert_eq!(parse_key("/3-17"), None);
        assert_eq!(parse_key("/3-17-99999"), None);
        assert_eq!(parse_key("/3-17-x"), None);
    }
}
