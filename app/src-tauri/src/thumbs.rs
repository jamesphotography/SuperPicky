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
//!
//! Folders on slow drives (the front end decides, from the drive speed test) also
//! use a disk cache: a request that misses memory goes to two disk-lookup threads
//! first, and only a miss there joins the generation stack. The cache key is the
//! path plus the size and mtime from the folder listing plus the orientation
//! override, so a lookup never touches the original file.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, OnceLock, RwLock};
use std::time::Instant;

use lru::LruCache;
use serde::Serialize;
use tauri::http::{Request, Response, StatusCode, header};
use tauri::UriSchemeResponder;

use crate::diskcache::DiskCache;
#[cfg(feature = "culling")]
use crate::superpicky::BirdHint;

pub const LONG_EDGE: u32 = 800;
const QUALITY: i32 = 80;
const CACHE_BYTES: usize = 512 << 20;
pub const DISK_CAP: u64 = 5 << 30;
const DISK_WORKERS: usize = 2;
/// SuperPicky's debug images are well under 1 MB; anything bigger is not one.
#[cfg(feature = "culling")]
const MAX_DEBUG_BYTES: u64 = 20 << 20;
/// Video frames come from AVFoundation/ffmpeg: slow, so on their own threads.
const VIDEO_WORKERS: usize = 2;

/// Shown for files that have no usable preview. A real image, so the front
/// end can tell it apart from a cancelled request (which errors).
/// 图标代替文字，各语言通用 / A picture instead of words, so it suits every language.
const NO_PREVIEW_SVG: &str = r##"<svg xmlns="http://www.w3.org/2000/svg" width="300" height="200" viewBox="0 0 300 200"><rect width="300" height="200" fill="#2a2a2a"/><g data-kind="no-preview" transform="translate(126 76) scale(2)" fill="none" stroke="#777" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3-3a2 2 0 0 0-3 0l-9 9"/><path d="M2 2l20 20"/></g></svg>"##;

/// What a `thumb://` request asks for: the grid thumbnail (a video's poster)
/// a video's 12-frame skim strip (`/<gen>-<idx>-strip`), or the bird cropped out of a
/// culled photo (`/<gen>-<idx>-bird-<token>`, token from `BirdHint::token`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Kind {
    Thumb,
    Strip,
    #[cfg(feature = "culling")]
    Bird(u64),
}

type Key = (u64, u32, Kind);

struct Job {
    key: Key,
    responder: UriSchemeResponder,
}

struct Folder {
    generation: u64,
    paths: Vec<PathBuf>,
    /// (size, mtime ms) per path from the listing; part of the disk cache key.
    stamps: Vec<(u64, u64)>,
    /// Use the disk cache for this folder.
    disk: AtomicBool,
}

/// A folder's disk-cache state for the folder tree.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct FolderCache {
    /// Cached thumbnails in the folder and the folders inside it.
    pub cached: u64,
    /// Items in them when last opened with the disk cache on; `None` = never.
    pub total: Option<u64>,
}

/// One disk-cache lookup's result.
enum DiskOutcome {
    Hit(Response<Vec<u8>>),
    Miss,
    Cancelled(Response<Vec<u8>>),
}

/// Part of every cached picture's key: raise it when the same photo renders differently.
/// c1: colours follow the photo's colour space (Adobe RGB).
pub(crate) const RENDER_VERSION: &str = "c1";

/// Disk cache key: `None` when the mtime is unknown (the key would not notice a rewrite).
pub fn grid_key(path: &Path, size: u64, mtime_ms: u64, orientation: Option<u16>) -> Option<String> {
    (mtime_ms != 0).then(|| format!("{}\0{size}\0{mtime_ms}\0{}\0{RENDER_VERSION}", path.display(), orientation.unwrap_or(0)))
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
    pub disk_hits: u64,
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
    /// Bird positions of a generation's items, from SuperPicky's results.
    #[cfg(feature = "culling")]
    birds: Mutex<(u64, Vec<Option<BirdHint>>)>,
    /// (generation, first, last) inclusive; requests outside it are cancelled.
    wanted: Mutex<(u64, u32, u32)>,
    /// (generation, vis_first, vis_last) inclusive: strictly on-screen cells,
    /// prioritised ahead of overscan rows in the worker queues.
    viewport: Mutex<(u64, u32, u32)>,
    stack: Mutex<Vec<Job>>,
    ready: Condvar,
    disk: OnceLock<DiskCache>,
    disk_stack: Mutex<Vec<Job>>,
    disk_ready: Condvar,
    video_stack: Mutex<Vec<Job>>,
    video_ready: Condvar,
    /// Last `thumb://` or `preview://` request: background readers wait for quiet.
    last_activity: Mutex<Option<Instant>>,
    cache: Mutex<Cache>,
    stats: Mutex<Stats>,
}

impl Thumbs {
    pub fn new(marks: Arc<crate::marks::Store>) -> Arc<Self> {
        Arc::new(Self {
            next_gen: AtomicU64::new(1),
            folder: RwLock::new(None),
            marks,
            #[cfg(feature = "culling")]
            birds: Mutex::new((0, Vec::new())),
            wanted: Mutex::new((0, 0, u32::MAX)),
            viewport: Mutex::new((0, 0, u32::MAX)),
            stack: Mutex::new(Vec::new()),
            ready: Condvar::new(),
            disk: OnceLock::new(),
            disk_stack: Mutex::new(Vec::new()),
            disk_ready: Condvar::new(),
            video_stack: Mutex::new(Vec::new()),
            video_ready: Condvar::new(),
            last_activity: Mutex::new(None),
            cache: Mutex::new(Cache { lru: LruCache::unbounded(), bytes: 0 }),
            stats: Mutex::new(Stats::default()),
        })
    }

    pub fn orientation(&self, generation: u64, idx: u32) -> Option<u16> {
        self.marks.orientation(generation, idx as usize)
    }

    pub fn invalidate(&self, generation: u64, idx: u32) {
        #[cfg(feature = "culling")]
        let bird = self.bird(generation, idx).map(|b| Kind::Bird(b.token()));
        #[cfg(not(feature = "culling"))]
        let bird = None;
        let mut c = self.cache.lock().unwrap();
        for kind in std::iter::once(Kind::Thumb).chain(bird) {
            if let Some(old) = c.lru.pop(&(generation, idx, kind)) {
                c.bytes = c.bytes.saturating_sub(old.len());
            }
        }
    }

    /// Bird positions for the open folder, aligned with its items; ignored for an older one.
    #[cfg(feature = "culling")]
    pub fn set_birds(&self, generation: u64, birds: Vec<Option<BirdHint>>) {
        if self.is_current(generation) {
            *self.birds.lock().unwrap() = (generation, birds);
        }
    }

    #[cfg(feature = "culling")]
    fn bird(&self, generation: u64, idx: u32) -> Option<BirdHint> {
        let b = self.birds.lock().unwrap();
        if b.0 == generation { b.1.get(idx as usize).cloned().flatten() } else { None }
    }

    /// The head-keeping bird crop for this photo, `[x, y, w, h]` of the shown frame.
    /// When `crop_aspect` and `room` are `None`, matches the grid thumbnail's crop exactly.
    /// `None`: no bird position, or it does not fit this file.
    #[cfg(feature = "culling")]
    pub fn bird_crop_with(
        &self,
        generation: u64,
        idx: u32,
        path: &Path,
        crop_aspect: Option<f64>,
        room: Option<f64>,
    ) -> Option<[f64; 4]> {
        let (bird, head) = locate_bird(&self.bird(generation, idx)?)?;
        let view = crate::bird_crop::read_view(path, self.orientation(generation, idx))?;
        bird_rect_with(&bird, head, &view, crop_aspect, room)
    }

    #[cfg(all(test, feature = "culling"))]
    pub fn bird_crop(&self, generation: u64, idx: u32, path: &Path) -> Option<[f64; 4]> {
        self.bird_crop_with(generation, idx, path, None, None)
    }

    /// 鸟本身的框（归一化，按显示方向），四周不留空，用来测光；其余同 `bird_crop`。
    /// The bird's own box, `[x, y, w, h]` of the shown frame, without the room `bird_crop`
    /// adds: for metering. `None` in the same cases.
    #[cfg(feature = "culling")]
    pub fn bird_box(&self, generation: u64, idx: u32, path: &Path) -> Option<[f64; 4]> {
        let (bird, _) = locate_bird(&self.bird(generation, idx)?)?;
        let view = crate::bird_crop::read_view(path, self.orientation(generation, idx))?;
        shown_bird(&bird, &view)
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
        for i in 0..DISK_WORKERS {
            let me = Arc::clone(self);
            std::thread::Builder::new()
                .name(format!("thumb-disk-{i}"))
                .spawn(move || me.disk_worker())
                .expect("spawn thumbnail disk worker");
        }
        for i in 0..VIDEO_WORKERS {
            let me = Arc::clone(self);
            std::thread::Builder::new()
                .name(format!("thumb-video-{i}"))
                .spawn(move || me.video_worker())
                .expect("spawn video frame worker");
        }
        self.stats.lock().unwrap().workers = n;
        n
    }

    /// Enables the disk cache (once, at startup).
    pub fn attach_disk(&self, cache: DiskCache) {
        let _ = self.disk.set(cache);
    }

    /// Turns the disk cache on or off for the current folder; ignored for an older one.
    pub fn set_disk_enabled(&self, generation: u64, enabled: bool) {
        let folder = self.folder.read().unwrap().as_ref().filter(|f| f.generation == generation).cloned();
        if let Some(f) = folder {
            let was = f.disk.swap(enabled, Ordering::Relaxed);
            if enabled && !was {
                self.record_totals(&f.paths);
            }
        }
    }

    /// Per-folder item counts of a listing, for the folder tree's "cached N / M".
    fn record_totals(&self, paths: &[PathBuf]) {
        let Some(disk) = self.disk.get() else { return };
        let mut counts: std::collections::HashMap<String, u64> = std::collections::HashMap::new();
        for p in paths {
            if let Some(d) = p.parent() {
                *counts.entry(d.to_string_lossy().into_owned()).or_default() += 1;
            }
        }
        disk.set_folder_totals(&counts.into_iter().collect::<Vec<_>>());
    }

    /// Disk-cache state of each folder, in order.
    pub fn folder_cache(&self, dirs: &[String]) -> Vec<FolderCache> {
        let disk = self.disk.get();
        dirs.iter()
            .map(|d| FolderCache {
                cached: disk.map_or(0, |c| c.cached_under(d)),
                total: disk.and_then(|c| c.total_under(d)),
            })
            .collect()
    }

    /// Writes buffered disk-cache hit times (idle disk workers, app exit).
    pub fn flush_disk(&self) {
        if let Some(d) = self.disk.get() {
            d.flush();
        }
    }

    /// Disk-cache hits not yet written to its index.
    #[cfg(test)]
    pub fn disk_pending(&self) -> usize {
        self.disk.get().map_or(0, DiskCache::pending)
    }

    pub fn disk_bytes(&self) -> u64 {
        self.disk.get().map_or(0, DiskCache::total_bytes)
    }

    pub fn clear_disk(&self) -> std::io::Result<u64> {
        self.disk.get().map_or(Ok(0), DiskCache::clear)
    }

    pub fn purge_disk_older_than(&self, days: u32) -> std::io::Result<u64> {
        self.disk.get().map_or(Ok(0), |d| d.purge_older_than(days))
    }

    /// The disk cache, if attached and enabled for `generation` (the current folder).
    fn disk_for(&self, generation: u64) -> Option<&DiskCache> {
        let on = self
            .folder
            .read()
            .unwrap()
            .as_ref()
            .is_some_and(|f| f.generation == generation && f.disk.load(Ordering::Relaxed));
        if on { self.disk.get() } else { None }
    }

    /// Disk cache key of a grid item with the given orientation override.
    fn disk_key(&self, (generation, idx, kind): Key, orientation: Option<u16>) -> Option<String> {
        let folder = self.folder.read().unwrap();
        let f = folder.as_ref().filter(|f| f.generation == generation)?;
        let (size, mtime) = *f.stamps.get(idx as usize)?;
        let k = grid_key(f.paths.get(idx as usize)?, size, mtime, orientation)?;
        Some(match kind {
            Kind::Thumb => k,
            Kind::Strip => k + "\0strip",
            #[cfg(feature = "culling")]
            Kind::Bird(token) => format!("{k}\0bird\0{token:016x}"),
        })
    }

    /// Goes to the video queue: a strip, or a video's poster.
    fn is_video_job(&self, (generation, idx, kind): Key) -> bool {
        kind == Kind::Strip || self.path(generation, idx).is_some_and(|p| crate::scanner::is_video_path(&p))
    }

    /// Installs a new folder listing and returns its generation.
    /// `stamps[i]` is `(size, mtime ms)` of `paths[i]` from the listing; `disk`
    /// turns the disk cache on for this folder.
    pub fn set_folder(&self, paths: Vec<PathBuf>, stamps: Vec<(u64, u64)>, disk: bool) -> u64 {
        let generation = self.next_gen.fetch_add(1, Ordering::Relaxed);
        if disk {
            self.record_totals(&paths);
        }
        let disk = AtomicBool::new(disk);
        *self.folder.write().unwrap() = Some(Arc::new(Folder { generation, paths, stamps, disk }));
        *self.wanted.lock().unwrap() = (generation, 0, u32::MAX);
        *self.viewport.lock().unwrap() = (generation, 0, u32::MAX);
        // Old-folder thumbnails are useless now; free the memory.
        let mut c = self.cache.lock().unwrap();
        c.lru.clear();
        c.bytes = 0;
        generation
    }

    /// Records the mounted range, widened by one range-length on each side:
    /// a newly mounted cell's request can reach a worker before the
    /// `set_visible` call that mounted it, and must not be cancelled for that.
    #[cfg(test)]
    pub fn set_wanted(&self, generation: u64, first: u32, last: u32) {
        self.set_wanted_with_viewport(generation, first, last, first, last);
    }

    /// Same as `set_wanted`, plus the strictly on-screen `[vis_first, vis_last]`
    /// range so workers always finish visible cells before overscan rows.
    pub fn set_wanted_with_viewport(&self, generation: u64, first: u32, last: u32, vis_first: u32, vis_last: u32) {
        let span = last.saturating_sub(first).saturating_add(1);
        *self.wanted.lock().unwrap() =
            (generation, first.saturating_sub(span), last.saturating_add(span));
        *self.viewport.lock().unwrap() = (generation, vis_first, vis_last);
    }

    /// The file behind a grid index, if `generation` is still current.
    pub fn path(&self, generation: u64, idx: u32) -> Option<PathBuf> {
        let folder = self.folder.read().unwrap();
        let f = folder.as_ref().filter(|f| f.generation == generation)?;
        f.paths.get(idx as usize).cloned()
    }

    /// Every item of `generation` with its listing stamp `(size, mtime ms)`; None once replaced.
    pub fn items(&self, generation: u64) -> Option<Vec<(PathBuf, u64, u64)>> {
        let folder = self.folder.read().unwrap();
        let f = folder.as_ref().filter(|f| f.generation == generation)?;
        Some(f.paths.iter().zip(&f.stamps).map(|(p, &(size, mtime))| (p.clone(), size, mtime)).collect())
    }

    /// `generation` is still the open folder.
    pub fn is_current(&self, generation: u64) -> bool {
        self.folder.read().unwrap().as_ref().is_some_and(|f| f.generation == generation)
    }

    /// An image request just arrived (thumbnails, or previews in loupe/compare).
    pub fn note_activity(&self) {
        *self.last_activity.lock().unwrap() = Some(Instant::now());
    }

    /// Nothing queued (generation, disk lookups, video frames) and no image request
    /// for `d`: a background reader may use the drive.
    pub fn quiet_for(&self, d: std::time::Duration) -> bool {
        self.stack.lock().unwrap().is_empty()
            && self.disk_stack.lock().unwrap().is_empty()
            && self.video_stack.lock().unwrap().is_empty()
            && self.last_activity.lock().unwrap().is_none_or(|t| t.elapsed() >= d)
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
        self.note_activity();
        let Some(key) = parse_key(req.uri().path()) else {
            responder.respond(status(StatusCode::BAD_REQUEST));
            return;
        };
        if let Some(bytes) = self.cache.lock().unwrap().lru.get(&key).cloned() {
            self.stats.lock().unwrap().cache_hits += 1;
            responder.respond(jpeg(bytes.as_ref().clone()));
            return;
        }
        if self.disk_for(key.0).is_some() {
            self.disk_stack.lock().unwrap().push(Job { key, responder });
            self.disk_ready.notify_one();
        } else {
            self.push_generate(Job { key, responder });
        }
    }

    fn push_generate(&self, job: Job) {
        if self.is_video_job(job.key) {
            self.video_stack.lock().unwrap().push(job);
            self.video_ready.notify_one();
        } else {
            self.stack.lock().unwrap().push(job);
            self.ready.notify_one();
        }
    }

    fn disk_worker(&self) {
        loop {
            let job = {
                let mut stack = self.disk_stack.lock().unwrap();
                loop {
                    let vp = *self.viewport.lock().unwrap();
                    if let Some(j) = pop_prioritized(&mut stack, vp) {
                        break j;
                    }
                    // Idle: write buffered hit times before sleeping.
                    drop(stack);
                    self.flush_disk();
                    stack = self.disk_stack.lock().unwrap();
                    if !stack.is_empty() {
                        continue;
                    }
                    stack = self.disk_ready.wait(stack).unwrap();
                }
            };
            match self.guarded_disk_lookup(job.key) {
                DiskOutcome::Hit(r) | DiskOutcome::Cancelled(r) => job.responder.respond(r),
                DiskOutcome::Miss => self.push_generate(job),
            }
        }
    }

    /// `disk_lookup`, with a panic treated as a miss so the request still gets answered.
    fn guarded_disk_lookup(&self, key: Key) -> DiskOutcome {
        std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| self.disk_lookup(key))).unwrap_or(DiskOutcome::Miss)
    }

    /// After the folder's XMP marks have loaded: indices with an orientation override.
    /// Their memory thumbnails (made, or read from disk, before the override was known)
    /// are dropped so the grid can ask again with the right key.
    pub fn refresh_oriented(&self, generation: u64) -> Vec<u32> {
        let n = {
            let folder = self.folder.read().unwrap();
            match folder.as_ref().filter(|f| f.generation == generation) {
                Some(f) => f.paths.len() as u32,
                None => return Vec::new(),
            }
        };
        let idxs: Vec<u32> = (0..n).filter(|&i| self.marks.orientation(generation, i as usize).is_some()).collect();
        for &i in &idxs {
            self.invalidate(generation, i);
        }
        idxs
    }

    /// Answers from the disk cache, applying the same staleness and visible-range
    /// checks as generation. `Miss`: generate it.
    fn disk_lookup(&self, key: Key) -> DiskOutcome {
        if let Err(r) = self.check_current(key) {
            return DiskOutcome::Cancelled(r);
        }
        if let Some(bytes) = self.cache.lock().unwrap().lru.get(&key).cloned() {
            return DiskOutcome::Hit(jpeg(bytes.as_ref().clone()));
        }
        let Some(disk) = self.disk_for(key.0) else { return DiskOutcome::Miss };
        let ori = self.marks.orientation(key.0, key.1 as usize);
        let Some(bytes) = self.disk_key(key, ori).and_then(|k| disk.get(&k)) else {
            return DiskOutcome::Miss;
        };
        self.stats.lock().unwrap().disk_hits += 1;
        self.insert(key, bytes.clone());
        DiskOutcome::Hit(jpeg(bytes))
    }

    /// The item's path if `key` is from the current folder and still wanted;
    /// otherwise the response that ends the request (410 stale, 503 cancelled).
    fn check_current(&self, key: Key) -> Result<PathBuf, Response<Vec<u8>>> {
        let (generation, idx, _) = key;
        let path = {
            let folder = self.folder.read().unwrap();
            match folder.as_ref() {
                Some(f) if f.generation == generation => f.paths.get(idx as usize).cloned(),
                _ => None,
            }
        };
        let Some(path) = path else {
            return Err(status(StatusCode::GONE));
        };
        let (wgen, first, last) = *self.wanted.lock().unwrap();
        if wgen != generation || idx < first || idx > last {
            self.stats.lock().unwrap().cancelled += 1;
            return Err(status(StatusCode::SERVICE_UNAVAILABLE));
        }
        Ok(path)
    }

    fn video_worker(&self) {
        loop {
            let job = {
                let mut stack = self.video_stack.lock().unwrap();
                loop {
                    if let Some(j) = pop_video(&mut stack, |j: &Job| j.key.2 == Kind::Strip) {
                        break j;
                    }
                    stack = self.video_ready.wait(stack).unwrap();
                }
            };
            self.answer(job);
        }
    }

    fn answer(&self, Job { key, responder }: Job) {
        let resp = match std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| self.run(key))) {
            Ok(r) => r,
            Err(_) => {
                self.stats.lock().unwrap().failed += 1;
                no_preview()
            }
        };
        responder.respond(resp);
    }

    fn worker(&self) {
        loop {
            let job = {
                let mut stack = self.stack.lock().unwrap();
                loop {
                    let vp = *self.viewport.lock().unwrap();
                    if let Some(j) = pop_prioritized(&mut stack, vp) {
                        break j;
                    }
                    stack = self.ready.wait(stack).unwrap();
                }
            };
            self.answer(job);
        }
    }

    fn run(&self, key: Key) -> Response<Vec<u8>> {
        let (generation, idx, kind) = key;
        let path = match self.check_current(key) {
            Ok(p) => p,
            Err(r) => return r,
        };
        if kind == Kind::Strip && !crate::scanner::is_video_path(&path) {
            return status(StatusCode::BAD_REQUEST);
        }
        // Another worker may have finished the same key meanwhile (a retry
        // racing the original request).
        if let Some(bytes) = self.cache.lock().unwrap().lru.get(&key).cloned() {
            return jpeg(bytes.as_ref().clone());
        }

        let ori_override = self.marks.orientation(generation, idx as usize);
        // Queued while the disk cache was off (drive speed arrived later): try it now.
        if let Some(disk) = self.disk_for(generation)
            && let Some(bytes) = self.disk_key(key, ori_override).and_then(|k| disk.get(&k))
        {
            self.stats.lock().unwrap().disk_hits += 1;
            self.insert(key, bytes.clone());
            return jpeg(bytes);
        }
        let t = Instant::now();
        // A bird crop that falls back to the whole frame is not kept on disk: the reason may pass.
        #[cfg(feature = "culling")]
        let mut keep = true;
        #[cfg(not(feature = "culling"))]
        let keep = true;
        let item = match kind {
            Kind::Thumb => make_item(&path, ori_override),
            #[cfg(feature = "culling")]
            Kind::Bird(token) => {
                // The results were re-read since: the grid asks again with the new address.
                let Some(bird) = self.bird(generation, idx).filter(|b| b.token() == token) else {
                    return status(StatusCode::GONE);
                };
                match make_bird(&path, ori_override, &bird) {
                    Some(bytes) => MakeItem::Jpeg(bytes),
                    None => {
                        keep = false;
                        make_item(&path, ori_override)
                    }
                }
            }
            Kind::Strip => match crate::video::strip(&path) {
                Some(bytes) => MakeItem::Jpeg(bytes),
                None => MakeItem::Svg(video_placeholder_svg(&path)),
            },
        };
        match item {
            MakeItem::Jpeg(bytes) => {
                let ms = t.elapsed().as_secs_f64() * 1000.0;
                {
                    let mut s = self.stats.lock().unwrap();
                    s.generated += 1;
                    s.gen_ms_total += ms;
                }
                self.insert(key, bytes.clone());
                if keep
                    && let Some(disk) = self.disk_for(generation)
                    && let Some(k) = self.disk_key(key, ori_override)
                {
                    // Strips and bird crops are extra files, not folder items: kept out of the tree's counts.
                    let folder = (kind == Kind::Thumb).then(|| path.parent().map(|d| d.to_string_lossy().into_owned())).flatten();
                    disk.put_grouped(&k, folder.as_deref(), &bytes);
                }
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
        return match crate::video::poster(path) {
            Some(bytes) => MakeItem::Jpeg(bytes),
            None => MakeItem::Svg(video_placeholder_svg(path)),
        };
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

/// Where the bird (and its head) is, reading the old red-box picture when that is all there is.
#[cfg(feature = "culling")]
fn locate_bird(hint: &BirdHint) -> Option<(crate::bird_crop::BirdBox, Option<crate::bird_crop::Head>)> {
    match hint {
        BirdHint::Box { bird, head } => Some((*bird, *head)),
        BirdHint::Debug(p) => {
            if std::fs::metadata(p).ok()?.len() > MAX_DEBUG_BYTES {
                return None;
            }
            Some((crate::bird_crop::detect_red_box(&std::fs::read(p).ok()?)?, None))
        }
    }
}

/// 鸟框换算到显示方向；检测图和照片形状不同时为 `None`（框会落到别处）。
/// The bird's box in the shown frame. `None`: the box was found on a picture of another
/// shape (it would land elsewhere).
#[cfg(feature = "culling")]
fn shown_bird(bird: &crate::bird_crop::BirdBox, v: &crate::bird_crop::View) -> Option<[f64; 4]> {
    if let Some((fw, fh)) = bird.frame {
        let shape = |w: u32, h: u32| f64::from(w.max(h)) / f64::from(w.min(h).max(1));
        if (shape(fw, fh) - shape(v.stored.0, v.stored.1)).abs() > 0.03 {
            return None;
        }
    }
    Some(crate::bird_crop::to_shown(bird.rect, bird.frame, v.stored, v.file, v.shown))
}

/// 网格与快速导出共用的保头裁剪矩形（归一化，按显示方向）。
/// The head-keeping crop, normalized to the shown frame: the one rule behind the grid and
/// Quick Export. `None` as for `shown_bird`.
#[cfg(feature = "culling")]
fn bird_rect(
    bird: &crate::bird_crop::BirdBox,
    head: Option<crate::bird_crop::Head>,
    v: &crate::bird_crop::View,
) -> Option<[f64; 4]> {
    let rect = shown_bird(bird, v)?;
    let head = head.map(|h| h.to_shown(bird.frame, v.stored, v.file, v.shown));
    Some(crate::bird_crop::head_frame(rect, head, v.aspect))
}

#[cfg(feature = "culling")]
fn bird_rect_with(
    bird: &crate::bird_crop::BirdBox,
    head: Option<crate::bird_crop::Head>,
    v: &crate::bird_crop::View,
    crop_aspect: Option<f64>,
    room: Option<f64>,
) -> Option<[f64; 4]> {
    if crop_aspect.is_none() && room.is_none() {
        return bird_rect(bird, head, v);
    }
    let rect = shown_bird(bird, v)?;
    let head = head.map(|h| h.to_shown(bird.frame, v.stored, v.file, v.shown));
    let room = room.unwrap_or(crate::bird_crop::DEFAULT_HEAD_ROOM);
    Some(crate::bird_crop::head_frame_with(rect, head, v.aspect, crop_aspect, room))
}

/// The photo cropped around its bird, head kept (`bird_crop::head_frame`). `None`: no usable box.
#[cfg(feature = "culling")]
fn make_bird(path: &Path, orientation_override: Option<u16>, hint: &BirdHint) -> Option<Vec<u8>> {
    crop_to_bird(path, orientation_override, hint, LONG_EDGE, QUALITY)
}

/// 与网格同一套保头裁剪，尺寸由调用方定（记录版缩略图用）。
/// The grid's head-keeping crop at a size the caller picks (field record thumbnails).
#[cfg(feature = "culling")]
pub(crate) fn crop_to_bird(
    path: &Path,
    orientation_override: Option<u16>,
    hint: &BirdHint,
    edge: u32,
    quality: i32,
) -> Option<Vec<u8>> {
    crop_to_bird_shaped(path, orientation_override, hint, edge, quality, None)
}

/// 同上，画面的宽高比可以指定 / The same with a given width-to-height ratio.
#[cfg(feature = "culling")]
pub(crate) fn crop_to_bird_shaped(
    path: &Path,
    orientation_override: Option<u16>,
    hint: &BirdHint,
    edge: u32,
    quality: i32,
    ratio: Option<f64>,
) -> Option<Vec<u8>> {
    let (bird, head) = locate_bird(hint)?;
    crate::bird_crop::crop_preview(path, edge, quality, orientation_override, |v| bird_rect_with(&bird, head, v, ratio, None))
}

/// Picks the next thumbnail job: strictly on-screen cells (lowest index first,
/// so the visible viewport fills top-left to bottom-right) ahead of off-screen
/// overscan rows (LIFO, so the most recently scrolled area is warmed first).
fn pop_prioritized_by<T>(
    jobs: &mut Vec<T>,
    viewport: (u64, u32, u32),
    key_of: impl Fn(&T) -> (u64, u32),
) -> Option<T> {
    let (vgen, vfirst, vlast) = viewport;
    let mut best: Option<(usize, u32)> = None;
    for (pos, j) in jobs.iter().enumerate() {
        let (g, idx) = key_of(j);
        if g == vgen
            && idx >= vfirst
            && idx <= vlast
            && best.is_none_or(|(_, best_idx)| idx < best_idx)
        {
            best = Some((pos, idx));
        }
    }
    match best {
        Some((pos, _)) => Some(jobs.remove(pos)),
        None => jobs.pop(),
    }
}

fn pop_prioritized(jobs: &mut Vec<Job>, viewport: (u64, u32, u32)) -> Option<Job> {
    pop_prioritized_by(jobs, viewport, |j| (j.key.0, j.key.1))
}

/// Next video job: the newest poster if any (posters are what an empty cell
/// waits for), else the newest strip.
fn pop_video<T>(jobs: &mut Vec<T>, is_strip: impl Fn(&T) -> bool) -> Option<T> {
    match jobs.iter().rposition(|j| !is_strip(j)) {
        Some(i) => Some(jobs.remove(i)),
        None => jobs.pop(),
    }
}

/// `/<generation>-<index>` → thumbnail key; `…-strip` → strip key; `…-bird-<hex>` → bird crop.
fn parse_key(path: &str) -> Option<Key> {
    let mut parts = path.trim_start_matches('/').split('-');
    let g = parts.next()?.parse().ok()?;
    let i = parts.next()?.parse().ok()?;
    let kind = match parts.next() {
        None => Kind::Thumb,
        Some("strip") => Kind::Strip,
        #[cfg(feature = "culling")]
        Some("bird") => Kind::Bird(u64::from_str_radix(parts.next()?, 16).ok()?),
        Some(_) => return None,
    };
    parts.next().is_none().then_some((g, i, kind))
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

    use crate::testutil::TempDir;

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

    fn stamp(p: &Path) -> (u64, u64) {
        let m = std::fs::metadata(p).unwrap();
        let ms = m.modified().unwrap().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as u64;
        (m.len(), ms)
    }

    /// Thumbs with a disk cache in `dir`, its marks store, and the folder `paths` installed.
    fn with_disk(dir: &Path, paths: Vec<PathBuf>, stamps: Vec<(u64, u64)>, disk: bool) -> (Arc<Thumbs>, Arc<crate::marks::Store>, u64) {
        let marks = Arc::new(crate::marks::Store::default());
        let t = Thumbs::new(Arc::clone(&marks));
        t.attach_disk(DiskCache::open_standalone(dir.to_path_buf(), DISK_CAP).unwrap());
        let n = paths.len();
        let g = t.set_folder(paths.clone(), stamps, disk);
        marks.set_folder(g, paths, vec![None; n]);
        (t, marks, g)
    }

    #[test]
    fn key_changes_with_size_mtime_orientation() {
        let p = Path::new("/Volumes/NAS/a.nef");
        let base = grid_key(p, 10, 1000, None).unwrap();
        assert_eq!(grid_key(p, 10, 1000, None).unwrap(), base);
        assert_ne!(grid_key(p, 11, 1000, None).unwrap(), base);
        assert_ne!(grid_key(p, 10, 1001, None).unwrap(), base);
        assert_ne!(grid_key(p, 10, 1000, Some(6)).unwrap(), base);
        assert_ne!(grid_key(Path::new("/Volumes/NAS/b.nef"), 10, 1000, None).unwrap(), base);
    }

    #[test]
    fn unknown_mtime_not_cached() {
        assert_eq!(grid_key(Path::new("/x.nef"), 10, 0, None), None);
        let Some(nef) = sample_nef() else { return };
        let d = TempDir::new("thumb-mtime0");
        let (size, _) = stamp(&nef);
        let (t, _m, g) = with_disk(d.path(), vec![nef], vec![(size, 0)], true);
        assert_eq!(t.run((g, 0, Kind::Thumb)).status(), StatusCode::OK);
        assert_eq!(t.disk_bytes(), 0);
    }

    #[test]
    fn generated_is_written_then_served_from_disk() {
        let Some(nef) = sample_nef() else {
            eprintln!("skipped: samples/raw-pixls/nikon-z8 missing");
            return;
        };
        let d = TempDir::new("thumb-disk");
        let st = stamp(&nef);
        let (t, _m, g) = with_disk(d.path(), vec![nef.clone()], vec![st], true);
        assert!(matches!(t.disk_lookup((g, 0, Kind::Thumb)), DiskOutcome::Miss));
        let first = t.run((g, 0, Kind::Thumb));
        assert_eq!(first.status(), StatusCode::OK);
        assert!(t.disk_bytes() > 0);
        // A fresh process: empty memory, same cache folder.
        let (t2, _m2, g2) = with_disk(d.path(), vec![nef], vec![st], true);
        match t2.disk_lookup((g2, 0, Kind::Thumb)) {
            DiskOutcome::Hit(r) => assert_eq!(r.body(), first.body()),
            _ => panic!("expected a disk hit"),
        }
        assert_eq!(t2.stats().disk_hits, 1);
    }

    #[test]
    fn disabled_writes_nothing() {
        let Some(nef) = sample_nef() else { return };
        let d = TempDir::new("thumb-off");
        let st = stamp(&nef);
        let (t, _m, g) = with_disk(d.path(), vec![nef], vec![st], false);
        assert_eq!(t.run((g, 0, Kind::Thumb)).status(), StatusCode::OK);
        assert_eq!(t.disk_bytes(), 0);
        // Enabling it later (drive measured slow) starts caching.
        t.set_disk_enabled(g, true);
        t.invalidate(g, 0);
        assert_eq!(t.run((g, 0, Kind::Thumb)).status(), StatusCode::OK);
        assert!(t.disk_bytes() > 0);
    }

    #[test]
    fn rotation_uses_new_key() {
        let Some(nef) = sample_nef() else { return };
        let d = TempDir::new("thumb-rot");
        let st = stamp(&nef);
        let (t, _m, g) = with_disk(&d.path().join("c"), vec![nef.clone()], vec![st], true);
        assert_eq!(t.run((g, 0, Kind::Thumb)).status(), StatusCode::OK);
        // Same file, now with a sidecar that rotates it.
        let xmp = d.path().join("rot.xmp");
        std::fs::write(
            &xmp,
            r#"<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:tiff="http://ns.adobe.com/tiff/1.0/" tiff:Orientation="6"/></rdf:RDF></x:xmpmeta>"#,
        )
        .unwrap();
        let marks = Arc::new(crate::marks::Store::default());
        let t2 = Thumbs::new(Arc::clone(&marks));
        t2.attach_disk(DiskCache::open_standalone(d.path().join("c"), DISK_CAP).unwrap());
        let g2 = t2.set_folder(vec![nef.clone()], vec![st], true);
        marks.set_folder(g2, vec![nef], vec![Some(xmp)]);
        marks.load(g2).unwrap();
        assert_eq!(t2.orientation(g2, 0), Some(6));
        assert!(matches!(t2.disk_lookup((g2, 0, Kind::Thumb)), DiskOutcome::Miss));
    }

    #[test]
    fn loaded_rotation_refreshes_memory_thumbnail() {
        let Some(nef) = sample_nef() else { return };
        let d = TempDir::new("thumb-reorient");
        let st = stamp(&nef);
        let xmp = d.path().join("rot.xmp");
        std::fs::write(
            &xmp,
            r#"<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:tiff="http://ns.adobe.com/tiff/1.0/" tiff:Orientation="6"/></rdf:RDF></x:xmpmeta>"#,
        )
        .unwrap();
        let marks = Arc::new(crate::marks::Store::default());
        let t = Thumbs::new(Arc::clone(&marks));
        t.attach_disk(DiskCache::open_standalone(d.path().join("c"), DISK_CAP).unwrap());
        let g = t.set_folder(vec![nef.clone(), nef.clone()], vec![st, st], true);
        marks.set_folder(g, vec![nef.clone(), nef], vec![Some(xmp), None]);
        // Served before the marks loaded: camera orientation.
        assert_eq!(t.run((g, 0, Kind::Thumb)).status(), StatusCode::OK);
        assert!(matches!(t.disk_lookup((g, 0, Kind::Thumb)), DiskOutcome::Hit(_)));
        marks.load(g).unwrap();
        assert_eq!(t.refresh_oriented(g), vec![0]);
        // The stale thumbnail is gone from memory, and the disk key now includes the rotation.
        assert!(matches!(t.disk_lookup((g, 0, Kind::Thumb)), DiskOutcome::Miss));
    }

    #[test]
    fn disk_lookup_panic_falls_back_to_generation() {
        let d = TempDir::new("thumb-panic");
        let (t, _m, g) = with_disk(d.path(), vec![PathBuf::from("/nope/a.nef")], vec![(1, 1)], true);
        t.set_wanted(g, 100, 110);
        let t2 = Arc::clone(&t);
        let _ = std::thread::spawn(move || {
            let _guard = t2.stats.lock().unwrap();
            panic!("poison stats");
        })
        .join();
        assert!(matches!(t.guarded_disk_lookup((g, 0, Kind::Thumb)), DiskOutcome::Miss));
    }

    #[test]
    fn queued_job_reads_disk_before_generating() {
        let d = TempDir::new("thumb-late");
        let missing = PathBuf::from("/nope/late.nef");
        let (t, _m, g) = with_disk(d.path(), vec![missing.clone()], vec![(5, 5)], true);
        let k = grid_key(&missing, 5, 5, None).unwrap();
        let bytes = vec![0xFF, 0xD8, 1, 2, 3, 0xFF, 0xD9];
        assert!(t.disk.get().unwrap().put(&k, &bytes));
        // A job that reached the generation stack (cache was off when queued) is served from disk.
        let r = t.run((g, 0, Kind::Thumb));
        assert_eq!(r.status(), StatusCode::OK);
        assert_eq!(r.body(), &bytes);
    }

    #[test]
    fn idle_flush_records_hits() {
        let d = TempDir::new("thumb-idle");
        let p = PathBuf::from("/nope/idle.nef");
        let (t, _m, g) = with_disk(d.path(), vec![p.clone()], vec![(5, 5)], true);
        let k = grid_key(&p, 5, 5, None).unwrap();
        let disk = t.disk.get().unwrap();
        assert!(disk.put(&k, &[0xFF, 0xD8, 9, 0xFF, 0xD9]));
        assert!(matches!(t.disk_lookup((g, 0, Kind::Thumb)), DiskOutcome::Hit(_)));
        assert!(t.disk_pending() > 0);
        t.flush_disk();
        assert_eq!(t.disk_pending(), 0);
    }

    #[test]
    fn records_folder_of_cached_thumbs_and_totals() {
        let Some(nef) = sample_nef() else { return };
        let d = TempDir::new("thumb-folders");
        let st = stamp(&nef);
        let other = PathBuf::from("/nope/elsewhere/x.nef");
        let (t, _m, g) = with_disk(d.path(), vec![nef.clone(), other], vec![st, (1, 1)], true);
        assert_eq!(t.run((g, 0, Kind::Thumb)).status(), StatusCode::OK);
        let dir = nef.parent().unwrap().to_string_lossy().into_owned();
        let info = t.folder_cache(&[dir.clone(), "/nope/elsewhere".into()]);
        assert_eq!(info[0], FolderCache { cached: 1, total: Some(1) });
        assert_eq!(info[1], FolderCache { cached: 0, total: Some(1) });
    }

    #[test]
    fn fast_folder_records_no_totals() {
        let d = TempDir::new("thumb-fast-totals");
        let (t, _m, _g) = with_disk(d.path(), vec![PathBuf::from("/fast/a.nef")], vec![(1, 1)], false);
        assert_eq!(t.folder_cache(&["/fast".into()])[0], FolderCache { cached: 0, total: None });
    }

    #[test]
    fn no_preview_not_cached() {
        let d = TempDir::new("thumb-nopreview");
        let bad = d.path().join("bad.nef");
        std::fs::write(&bad, b"not a raw file").unwrap();
        let st = stamp(&bad);
        let (t, _m, g) = with_disk(&d.path().join("c"), vec![bad], vec![st], true);
        let r = t.run((g, 0, Kind::Thumb));
        assert_eq!(r.headers()[header::CONTENT_TYPE], "image/svg+xml");
        assert_eq!(t.disk_bytes(), 0);
    }

    #[test]
    fn out_of_range_disk_lookup_cancelled() {
        let d = TempDir::new("thumb-range");
        let paths: Vec<PathBuf> = (0..200).map(|i| PathBuf::from(format!("/nope/{i}.nef"))).collect();
        let stamps = vec![(1, 1); 200];
        let (t, _m, g) = with_disk(d.path(), paths, stamps, true);
        t.set_wanted(g, 100, 110);
        match t.disk_lookup((g, 0, Kind::Thumb)) {
            DiskOutcome::Cancelled(r) => assert_eq!(r.status(), StatusCode::SERVICE_UNAVAILABLE),
            _ => panic!("expected cancel"),
        }
    }

    /// The crop is a real JPEG of the photo's shape, differs from the
    /// whole frame, is cached on disk apart from it, and follows a rotation.
    #[cfg(feature = "culling")]
    #[test]
    fn bird_crop_is_served_and_cached() {
        use crate::bird_crop::{BirdBox, Head};
        let Some(sample) = sample_nef() else { return };
        let dir = TempDir::new("birdcrop");
        // A copy: rotating writes a sidecar next to the photo.
        let nef = dir.path().join("a.NEF");
        std::fs::copy(sample, &nef).unwrap();
        let (t, marks, g) = with_disk(dir.path(), vec![nef.clone()], vec![stamp(&nef)], true);
        let hint = |x: f64| BirdHint::Box {
            bird: BirdBox { rect: [x, 0.4, 0.1, 0.1], frame: None },
            head: Some(Head { at: (x + 0.05, 0.42), beak: None }),
        };
        let kind = Kind::Bird(hint(0.4).token());
        assert_eq!(t.run((g, 0, kind)).status(), StatusCode::GONE, "no positions yet");
        t.set_birds(g + 1, vec![Some(hint(0.4))]);
        assert_eq!(t.run((g, 0, kind)).status(), StatusCode::GONE, "another folder's positions");
        t.set_birds(g, vec![Some(hint(0.4))]);

        let whole = t.run((g, 0, Kind::Thumb));
        let crop = t.run((g, 0, kind));
        assert_eq!(content_type(&crop), "image/jpeg");
        assert_ne!(whole.body(), crop.body());
        let size = |b: &[u8]| turbojpeg::read_header(b).map(|h| (h.width, h.height)).unwrap();
        let ((ww, wh), (cw, ch)) = (size(whole.body()), size(crop.body()));
        assert_eq!(cw.max(ch), LONG_EDGE as usize);
        assert!((ww as f64 / wh as f64 - cw as f64 / ch as f64).abs() < 0.02, "same shape");
        assert_eq!(t.stats().generated, 2);
        assert!(matches!(t.disk_lookup((g, 0, kind)), DiskOutcome::Hit(_)));

        let path = nef.clone();
        let unturned = t.bird_crop(g, 0, &path).expect("crop rect");
        let near = |a: [f64; 4], b: [f64; 4]| a.iter().zip(b).all(|(a, b)| (a - b).abs() < 1e-6);
        assert!(near(t.bird_box(g, 0, &path).expect("bird box"), [0.4, 0.4, 0.1, 0.1]), "no room added");

        // Turned by the user: the old crop is dropped and the new one is portrait.
        marks.set_folder(g, vec![nef], vec![None]);
        marks.rotate(g, 0, 1).unwrap();
        t.invalidate(g, 0);
        let (w, h) = size(t.run((g, 0, kind)).body());
        assert_eq!((w > h), (ch > cw), "turned");
        // Quick Export asks for the same crop, in the turned frame.
        let r = t.bird_crop(g, 0, &path).expect("crop rect");
        assert!(r.iter().all(|v| (0.0..=1.0).contains(v)) && r[0] + r[2] <= 1.0001 && r[1] + r[3] <= 1.0001);
        assert_ne!(r, unturned);
        assert_eq!(t.bird_crop(g + 1, 0, &path), None, "another folder");
        let turned = t.bird_box(g, 0, &path).expect("bird box");
        assert!(near(turned, [0.5, 0.4, 0.1, 0.1]), "turned clockwise: {turned:?}");
        assert_eq!(t.bird_box(g + 1, 0, &path), None, "another folder");

        // Re-culled: a new address with a new picture.
        t.set_birds(g, vec![Some(hint(0.2))]);
        let fresh = t.run((g, 0, Kind::Bird(hint(0.2).token())));
        assert_eq!(fresh.status(), StatusCode::OK);
        assert_ne!(fresh.body(), crop.body());
    }

    /// Every EXIF turn, with the box found before or after it, lands on the same bird.
    #[cfg(feature = "culling")]
    #[test]
    fn shown_bird_follows_orientation() {
        use crate::bird_crop::{BirdBox, View};
        let near = |a: Option<[f64; 4]>, b: [f64; 4]| {
            let a = a.expect("box");
            assert!(a.iter().zip(b).all(|(a, b)| (a - b).abs() < 1e-6), "{a:?} vs {b:?}");
        };
        let view = |o: u16| View { stored: (6000, 4000), file: o, shown: o, aspect: if o >= 5 { 2.0 / 3.0 } else { 1.5 } };
        let bird = |rect, frame| BirdBox { rect, frame: Some(frame) };
        let stored = [0.1, 0.2, 0.3, 0.1];
        near(super::shown_bird(&bird(stored, (1024, 683)), &view(1)), stored);
        // 6: 顺时针转 90° 显示；8: 逆时针 / 6 is shown turned clockwise, 8 counter-clockwise.
        for (o, upright) in [(6, [0.7, 0.1, 0.1, 0.3]), (8, [0.2, 0.6, 0.1, 0.3])] {
            near(super::shown_bird(&bird(stored, (1024, 683)), &view(o)), upright);
            near(super::shown_bird(&bird(upright, (683, 1024)), &view(o)), upright);
        }
        assert_eq!(super::shown_bird(&bird(stored, (1000, 1000)), &view(1)), None, "another shape");
    }

    /// No usable box: the whole frame, and nothing kept on disk under the crop's key.
    #[cfg(feature = "culling")]
    #[test]
    fn bird_crop_falls_back_to_whole_frame() {
        use crate::bird_crop::BirdBox;
        let Some(nef) = sample_nef() else { return };
        let dir = TempDir::new("birdcrop-fallback");
        let (t, _marks, g) = with_disk(dir.path(), vec![nef.clone()], vec![stamp(&nef)], true);
        let whole = t.run((g, 0, Kind::Thumb)).into_body();
        for hint in [
            BirdHint::Debug(dir.path().join("missing.jpg")),
            BirdHint::Box { bird: BirdBox { rect: [0.4, 0.4, 0.1, 0.1], frame: Some((1000, 1000)) }, head: None },
        ] {
            let key = (g, 0, Kind::Bird(hint.token()));
            t.set_birds(g, vec![Some(hint)]);
            assert_eq!(t.run(key).body(), &whole);
            assert_eq!(t.bird_crop(g, 0, &nef), None);
            assert_eq!(t.bird_box(g, 0, &nef), None);
            assert!(t.disk_key(key, None).and_then(|k| t.disk_for(g)?.get(&k)).is_none());
        }
    }

    #[test]
    fn keys() {
        #[cfg(feature = "culling")]
        assert_eq!(parse_key("/3-17-bird-00000000000000ff"), Some((3, 17, Kind::Bird(255))));
        #[cfg(not(feature = "culling"))]
        assert_eq!(parse_key("/3-17-bird-00000000000000ff"), None);
        assert_eq!(parse_key("/3-17-bird"), None);
        assert_eq!(parse_key("/3-17-bird-xyz"), None);
        assert_eq!(parse_key("/3-17-bird-1-2"), None);
        assert_eq!(parse_key("/3-17"), Some((3, 17, Kind::Thumb)));
        assert_eq!(parse_key("3-17"), Some((3, 17, Kind::Thumb)));
        assert_eq!(parse_key("/3-17-strip"), Some((3, 17, Kind::Strip)));
        assert_eq!(parse_key("/3-17-x"), None);
        assert_eq!(parse_key("/3-17-strip-1"), None);
        assert_eq!(parse_key("/3"), None);
        assert_eq!(parse_key("/a-1"), None);
        assert_eq!(parse_key("/1-99999999999"), None);
    }

    #[test]
    fn undecodable_video_gets_placeholder() {
        let dir = std::env::temp_dir().join(format!("bv-thumb-vid-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        // A JPEG renamed to .mp4 is not a video: placeholder, never the photo path.
        let fake_mp4 = dir.join("clip.mp4");
        std::fs::write(&fake_mp4, [0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, b'J', b'F', b'I', b'F']).unwrap();
        let res = make_item(&fake_mp4, None);
        let _ = std::fs::remove_dir_all(&dir);
        match res {
            MakeItem::Svg(bytes) => {
                let text = String::from_utf8(bytes).unwrap();
                assert!(text.contains("<svg") && text.contains("MP4"));
                assert!(!text.contains("no-preview"));
            }
            other => panic!("expected video SVG placeholder, got {other:?}"),
        }
    }

    fn video_folder(dir: &Path, disk: bool) -> Option<(Arc<Thumbs>, u64, PathBuf)> {
        let mp4 = crate::video::tests::test_video(dir, "clip.mp4", &[])?;
        let st = stamp(&mp4);
        let (t, _m, g) = with_disk(&dir.join("cache"), vec![mp4.clone()], vec![st], disk);
        Some((t, g, mp4))
    }

    fn content_type(r: &Response<Vec<u8>>) -> &str {
        r.headers().get(header::CONTENT_TYPE).and_then(|v| v.to_str().ok()).unwrap_or("")
    }

    #[test]
    fn video_poster_is_jpeg() {
        let d = TempDir::new("thumb-vposter");
        let Some((t, g, _)) = video_folder(d.path(), false) else { return };
        let r = t.run((g, 0, Kind::Thumb));
        assert_eq!(content_type(&r), "image/jpeg");
        let hdr = turbojpeg::read_header(r.body()).unwrap();
        assert_eq!((hdr.width, hdr.height), (320, 240));
    }

    #[test]
    fn video_strip_cached_on_slow_drive() {
        let d = TempDir::new("thumb-vstrip");
        let Some((t, g, mp4)) = video_folder(d.path(), true) else { return };
        let r = t.run((g, 0, Kind::Strip));
        assert_eq!(content_type(&r), "image/jpeg");
        assert_eq!(turbojpeg::read_header(r.body()).unwrap().width, 12 * 320);
        assert!(t.disk_bytes() > 0);
        let (t2, _m, g2) = with_disk(&d.path().join("cache"), vec![mp4.clone()], vec![stamp(&mp4)], true);
        // Strip and poster are different cache entries.
        assert!(matches!(t2.disk_lookup((g2, 0, Kind::Thumb)), DiskOutcome::Miss));
        match t2.disk_lookup((g2, 0, Kind::Strip)) {
            DiskOutcome::Hit(h) => assert_eq!(h.body(), r.body()),
            _ => panic!("expected strip disk hit"),
        }
    }

    #[test]
    fn broken_video_gets_placeholder() {
        let d = TempDir::new("thumb-vbad");
        let bad = d.path().join("bad.mov");
        std::fs::write(&bad, b"not a movie at all").unwrap();
        let st = stamp(&bad);
        let (t, _m, g) = with_disk(&d.path().join("cache"), vec![bad], vec![st], true);
        for kind in [Kind::Thumb, Kind::Strip] {
            let r = t.run((g, 0, kind));
            assert_eq!(content_type(&r), "image/svg+xml");
        }
        assert_eq!(t.disk_bytes(), 0);
    }

    #[test]
    fn strip_of_a_photo_is_rejected() {
        let d = TempDir::new("thumb-photo-strip");
        let (t, _m, g) = with_disk(d.path(), vec![PathBuf::from("/nope/a.nef")], vec![(1, 1)], false);
        assert_eq!(t.run((g, 0, Kind::Strip)).status(), StatusCode::BAD_REQUEST);
    }

    #[test]
    fn strip_cancelled_outside_range() {
        // A mouse sweep queues strips; once their cells scroll away they must not hold the video workers.
        let d = TempDir::new("thumb-strip-range");
        let paths: Vec<PathBuf> = (0..200).map(|i| PathBuf::from(format!("/nope/{i}.mov"))).collect();
        let (t, _m, g) = with_disk(d.path(), paths, vec![(1, 1); 200], false);
        t.set_wanted(g, 100, 110);
        assert_eq!(t.check_current((g, 0, Kind::Strip)).unwrap_err().status(), StatusCode::SERVICE_UNAVAILABLE);
        assert!(t.check_current((g, 105, Kind::Strip)).is_ok());
    }

    #[test]
    fn video_queue_takes_posters_before_strips() {
        let mut q = vec![(1, 0, Kind::Thumb), (1, 1, Kind::Strip), (1, 2, Kind::Thumb), (1, 3, Kind::Strip)];
        let order: Vec<_> = std::iter::from_fn(|| pop_video(&mut q, |k| k.2 == Kind::Strip)).collect();
        assert_eq!(order, vec![(1, 2, Kind::Thumb), (1, 0, Kind::Thumb), (1, 3, Kind::Strip), (1, 1, Kind::Strip)]);
    }

    #[test]
    fn strips_not_counted_as_folder_items() {
        let d = TempDir::new("thumb-strip-count");
        let Some((t, g, mp4)) = video_folder(d.path(), true) else { return };
        assert_eq!(content_type(&t.run((g, 0, Kind::Strip))), "image/jpeg");
        assert!(t.disk_bytes() > 0);
        t.flush_disk();
        let dir = mp4.parent().unwrap().to_string_lossy().into_owned();
        assert_eq!(t.folder_cache(&[dir])[0].cached, 0);
    }

    #[test]
    fn videos_use_their_own_queue() {
        let d = TempDir::new("thumb-vqueue");
        let paths = vec![PathBuf::from("/x/a.nef"), PathBuf::from("/x/b.MOV")];
        let (t, _m, g) = with_disk(d.path(), paths, vec![(1, 1); 2], false);
        assert!(!t.is_video_job((g, 0, Kind::Thumb)));
        assert!(t.is_video_job((g, 1, Kind::Thumb)));
        assert!(t.is_video_job((g, 1, Kind::Strip)));
    }

    #[test]
    fn quiet_only_after_requests_stop() {
        let t = Thumbs::new(Arc::new(crate::marks::Store::default()));
        assert!(t.quiet_for(std::time::Duration::ZERO));
        t.note_activity();
        assert!(!t.quiet_for(std::time::Duration::from_secs(5)));
        assert!(t.quiet_for(std::time::Duration::ZERO));
    }

    #[test]
    fn viewport_jobs_pop_before_overscan() {
        let mut q = vec![(1, 0), (1, 1), (1, 2), (1, 10), (1, 11), (0, 0)];
        let vp = (1, 0, 2);
        let order: Vec<_> = std::iter::from_fn(|| pop_prioritized_by(&mut q, vp, |&k| k)).collect();
        // On-screen indices 0..=2 come first top-to-bottom; then off-screen LIFO.
        assert_eq!(order, vec![(1, 0), (1, 1), (1, 2), (0, 0), (1, 11), (1, 10)]);
    }
}
