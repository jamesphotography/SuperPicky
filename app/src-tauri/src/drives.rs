//! Drive read-speed indicator for the folder tree.
//!
//! Measures how fast a drive reads by timing uncached reads of a fixed
//! amount from photos already on it. Read-only: nothing is ever written.

use std::collections::{HashSet, VecDeque};
use std::fs::File;
use std::io;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use crate::folders::{Kind, is_hidden};

/// Files smaller than this are not used: too little to time reliably.
pub const MIN_FILE: u64 = 16 << 20;
const CHUNK: u64 = 1 << 20;
const LATENCY_PROBE: u64 = 64 << 10;
/// Directory entries looked at per folder while hunting for files.
const MAX_ENTRIES: usize = 5000;
const MAX_DEPTH: usize = 4;

pub struct Budget {
    /// Always read this much (unless the files or the time run out).
    pub first: u64,
    /// Fast drives keep reading up to this much in total.
    pub max: u64,
    /// Reading `first` quicker than this counts as fast.
    pub fast: Duration,
    /// Give up reading after this long and use what was read.
    pub timeout: Duration,
}

pub const BUDGET: Budget =
    Budget { first: 16 << 20, max: 128 << 20, fast: Duration::from_millis(100), timeout: Duration::from_secs(10) };

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Sample {
    /// Decimal megabytes (10^6 bytes) per second.
    pub mbps: f64,
    /// Opening the first file and reading 64 KiB from it.
    pub latency_ms: f64,
    pub bytes: u64,
    /// Stopped short for lack of data or time, so the figure is less certain.
    pub small_sample: bool,
}

/// xorshift64: enough randomness to spread offsets and file choices.
struct Rng(u64);

impl Rng {
    fn new(seed: u64) -> Self {
        Rng(if seed == 0 { 0x9e37_79b9_7f4a_7c15 } else { seed })
    }
    fn next(&mut self) -> u64 {
        let mut x = self.0;
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        self.0 = x;
        x
    }
}

/// A 4 KiB-aligned start so that `amount` bytes from it fit in `len`.
fn pick_offset(len: u64, amount: u64, seed: u64) -> u64 {
    if amount >= len {
        return 0;
    }
    let span = len - amount;
    (Rng::new(seed).next() % (span + 1)) & !4095
}

/// Where to start reading a file: anywhere in it (reads wrap around), so
/// a slow drive's 16 MiB is not always the start the thumbnails just read.
fn read_start(len: u64, seed: u64) -> u64 {
    if len == 0 {
        return 0;
    }
    (Rng::new(seed).next() % len) & !4095
}

/// macOS: an iCloud file whose data is not on this Mac.
const SF_DATALESS: u32 = 0x4000_0000;

/// Big enough to time, and its data actually on the drive (reading an
/// evicted iCloud file would download it and write it to disk).
fn usable_file(len: u64, flags: u32) -> bool {
    len >= MIN_FILE && flags & SF_DATALESS == 0
}

fn file_flags(meta: &std::fs::Metadata) -> u32 {
    #[cfg(target_os = "macos")]
    {
        use std::os::macos::fs::MetadataExt;
        meta.st_flags()
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = meta;
        0
    }
}

/// Runs `f` on its own thread; `None` if it has not finished in `limit`.
/// A hung network read then costs a parked thread, not the worker.
fn run_with_timeout<T: Send + 'static>(limit: Duration, f: impl FnOnce() -> T + Send + 'static) -> Option<T> {
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::Builder::new()
        .name("drive-speed-io".into())
        .spawn(move || {
            let _ = tx.send(f());
        })
        .ok()?;
    rx.recv_timeout(limit).ok()
}

/// Up to `want` files of at least `MIN_FILE` bytes under `start`, breadth
/// first, visiting at most `max_dirs` folders. Hidden entries are skipped;
/// files in `avoid` (used last time) come last.
pub fn candidates(start: &Path, max_dirs: usize, want: usize, avoid: &HashSet<PathBuf>, seed: u64) -> Vec<PathBuf> {
    let mut found = Vec::new();
    let mut queue = VecDeque::from([(start.to_path_buf(), 0usize)]);
    let mut visited = 0;
    while let Some((dir, depth)) = queue.pop_front() {
        if visited >= max_dirs || found.len() >= want * 2 {
            break;
        }
        visited += 1;
        let Ok(rd) = std::fs::read_dir(&dir) else { continue };
        for e in rd.flatten().take(MAX_ENTRIES) {
            let name = e.file_name();
            // DirEntry::metadata does not follow symlinks.
            let Ok(meta) = e.metadata() else { continue };
            if is_hidden(&name.to_string_lossy(), Some(&meta)) {
                continue;
            }
            if meta.is_dir() {
                if depth < MAX_DEPTH {
                    queue.push_back((e.path(), depth + 1));
                }
            } else if meta.is_file() && usable_file(meta.len(), file_flags(&meta)) {
                found.push(e.path());
                if found.len() >= want * 2 {
                    break; // enough: don't stat the rest of a big NAS folder
                }
            }
        }
    }
    let mut rng = Rng::new(seed);
    for i in (1..found.len()).rev() {
        found.swap(i, (rng.next() % (i as u64 + 1)) as usize);
    }
    found.sort_by_key(|p| avoid.contains(p));
    found.truncate(want);
    found
}

/// Opens a file for reading, bypassing the OS page cache where possible.
fn open_uncached(path: &Path) -> io::Result<File> {
    let f = File::open(path)?;
    #[cfg(target_os = "macos")]
    {
        use std::os::fd::AsRawFd;
        // SAFETY: valid fd; F_NOCACHE only changes caching for this descriptor.
        unsafe { libc::fcntl(f.as_raw_fd(), libc::F_NOCACHE, 1) };
    }
    Ok(f)
}

fn read_at(f: &File, buf: &mut [u8], off: u64) -> io::Result<usize> {
    #[cfg(unix)]
    {
        std::os::unix::fs::FileExt::read_at(f, buf, off)
    }
    #[cfg(windows)]
    {
        std::os::windows::fs::FileExt::seek_read(f, buf, off)
    }
}

/// Times uncached reads from `files` in order (skipping any that fail):
/// `budget.first` bytes, continuing to `budget.max` while the drive is fast.
pub fn measure(files: &[PathBuf], budget: &Budget, seed: u64) -> io::Result<Sample> {
    let wall = Instant::now();
    let mut rng = Rng::new(seed);
    let mut buf = vec![0u8; CHUNK as usize];
    let mut bytes = 0u64;
    let mut read_time = Duration::ZERO;
    let mut latency: Option<Duration> = None;
    let done = |bytes: u64, read_time: Duration| {
        (bytes >= budget.first && read_time >= budget.fast) || bytes >= budget.max || wall.elapsed() >= budget.timeout
    };

    'files: for path in files {
        if bytes > 0 && done(bytes, read_time) {
            break;
        }
        let t = Instant::now();
        let Ok(f) = open_uncached(path) else { continue };
        let Ok(len) = f.metadata().map(|m| m.len()) else { continue };
        if len == 0 {
            continue;
        }
        if latency.is_none() {
            let probe = LATENCY_PROBE.min(len);
            let off = pick_offset(len, probe, rng.next());
            if read_at(&f, &mut buf[..probe as usize], off).is_err() {
                continue;
            }
            latency = Some(t.elapsed());
        }
        // Start anywhere and wrap around, so each byte is read at most once.
        let amount = (budget.max - bytes).min(len);
        let start = read_start(len, rng.next());
        let mut pos = 0u64;
        while pos < amount {
            let at = (start + pos) % len;
            // Land exactly on `first`, where a slow drive stops.
            let mut n = CHUNK.min(amount - pos).min(len - at);
            if bytes < budget.first {
                n = n.min(budget.first - bytes);
            }
            let t = Instant::now();
            let got = match read_at(&f, &mut buf[..n as usize], at) {
                Ok(0) | Err(_) => continue 'files,
                Ok(got) => got as u64,
            };
            read_time += t.elapsed();
            bytes += got;
            pos += got;
            if done(bytes, read_time) {
                break 'files;
            }
        }
    }

    if bytes == 0 {
        return Err(io::Error::new(io::ErrorKind::NotFound, "nothing readable"));
    }
    let secs = read_time.as_secs_f64().max(1e-6);
    Ok(Sample {
        mbps: bytes as f64 / secs / 1e6,
        latency_ms: latency.unwrap_or_default().as_secs_f64() * 1000.0,
        bytes,
        small_sample: bytes < budget.first || (bytes < budget.max && read_time < budget.fast),
    })
}

// ---------------------------------------------------------------------------
// Scheduling: SSDs at startup, other drives only while the user is on them
// (so a sleeping disk is never spun up), one drive at a time, throttled.

/// Event carrying every state change of a drive's measurement.
pub const EVENT: &str = "drive-speed";
/// A used drive is measured this long after it was touched, so the test
/// does not compete with the burst of thumbnail reads.
const TOUCH_DELAY: Duration = Duration::from_secs(3);
const RETEST: Duration = Duration::from_secs(600);
const RETRY_NO_FILE: Duration = Duration::from_secs(60);
const STARTUP_DIRS: usize = 200;
const TOUCH_DIRS: usize = 50;
const FILES: usize = 8;
/// Finding files plus reading them; past this the drive counts as hung.
const JOB_TIMEOUT: Duration = Duration::from_secs(30);
const THUMBS_IDLE_WAIT: Duration = Duration::from_secs(20);

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Medium {
    Solid,
    /// Spinning disk, or anything that could not be identified.
    Rotational,
    Network,
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum Outcome {
    Done,
    NoFile,
    Failed,
}

#[derive(Deserialize)]
pub struct DriveRoot {
    pub path: String,
    pub kind: Kind,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DriveEvent {
    pub root: String,
    /// "testing" | "done" | "noFile" | "failed"
    pub state: &'static str,
    pub medium: Option<Medium>,
    pub sample: Option<Sample>,
    /// Milliseconds since the Unix epoch.
    pub tested_at: u64,
}

/// `<key>SolidState</key><true/>` in `diskutil info -plist` output.
fn parse_solid_state(plist: &str) -> Option<bool> {
    let rest = &plist[plist.find("<key>SolidState</key>")? + "<key>SolidState</key>".len()..];
    let rest = rest.trim_start();
    if rest.starts_with("<true/>") {
        Some(true)
    } else if rest.starts_with("<false/>") {
        Some(false)
    } else {
        None
    }
}

/// Network shares by their kind; local disks asked of the OS. Unknown
/// counts as rotational: better unmeasured than woken.
fn medium(root: &Path, kind: Kind) -> Medium {
    if kind == Kind::Network {
        return Medium::Network;
    }
    #[cfg(target_os = "macos")]
    {
        let out = std::process::Command::new("/usr/sbin/diskutil").arg("info").arg("-plist").arg(root).output();
        if let Ok(o) = out
            && o.status.success()
            && parse_solid_state(&String::from_utf8_lossy(&o.stdout)) == Some(true)
        {
            return Medium::Solid;
        }
    }
    let _ = root;
    Medium::Rotational
}

fn due(last: Option<(Instant, Outcome)>, now: Instant) -> bool {
    match last {
        None => true,
        Some((t, Outcome::NoFile)) => now.saturating_duration_since(t) >= RETRY_NO_FILE,
        Some((t, _)) => now.saturating_duration_since(t) >= RETEST,
    }
}

struct Job {
    root: String,
    /// Where to look for files to read.
    hint: PathBuf,
    medium: Medium,
    startup: bool,
    not_before: Instant,
}

#[derive(Default)]
struct Queue {
    jobs: Vec<Job>,
    last: std::collections::HashMap<String, (Instant, Outcome)>,
    running: Option<String>,
    /// Files read last time per drive, avoided next time (the drive's own
    /// cache may still hold them).
    used: std::collections::HashMap<String, HashSet<PathBuf>>,
}

impl Queue {
    /// Whether a new job for `root` would be queued now.
    fn accepts(&self, root: &str, now: Instant) -> bool {
        self.running.as_deref() != Some(root)
            && !self.jobs.iter().any(|j| j.root == root)
            && due(self.last.get(root).copied(), now)
    }

    /// Adds the job unless its drive is queued, being measured, or was
    /// measured too recently. A job already queued for the drive takes the
    /// new hint: the folder the user is on now is the best place to look.
    fn push(&mut self, job: Job, now: Instant) -> bool {
        if let Some(q) = self.jobs.iter_mut().find(|j| j.root == job.root) {
            q.hint = job.hint;
            return false;
        }
        if !self.accepts(&job.root, now) {
            return false;
        }
        self.jobs.push(job);
        true
    }

    /// The earliest job whose time has come, or else when the next one is due.
    fn pop_ready(&mut self, now: Instant) -> Result<Job, Option<Instant>> {
        let Some(i) = (0..self.jobs.len()).min_by_key(|&i| self.jobs[i].not_before) else { return Err(None) };
        if self.jobs[i].not_before > now {
            return Err(Some(self.jobs[i].not_before));
        }
        Ok(self.jobs.swap_remove(i))
    }
}

pub struct Drives {
    queue: std::sync::Mutex<Queue>,
    wake: std::sync::Condvar,
    app: tauri::AppHandle,
    /// Each drive's medium, found once (it costs a diskutil process).
    media: std::sync::Mutex<std::collections::HashMap<String, Medium>>,
    /// Waited on before measuring, so the test does not compete with
    /// thumbnail reads from the same drive.
    thumbs: std::sync::Arc<crate::thumbs::Thumbs>,
}

fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64)
}

fn seed() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(1, |d| d.as_nanos() as u64)
}

impl Drives {
    pub fn new(app: tauri::AppHandle, thumbs: std::sync::Arc<crate::thumbs::Thumbs>) -> std::sync::Arc<Self> {
        let me = std::sync::Arc::new(Self {
            queue: Default::default(),
            wake: Default::default(),
            app,
            media: Default::default(),
            thumbs,
        });
        let worker = std::sync::Arc::clone(&me);
        std::thread::Builder::new()
            .name("drive-speed".into())
            .spawn(move || worker.worker())
            .expect("spawn drive-speed thread");
        me
    }

    /// Queues the solid-state drives among `roots` (identifying them takes a
    /// process per drive, so it runs off the caller's thread).
    pub fn startup(self: &std::sync::Arc<Self>, roots: Vec<DriveRoot>) {
        let me = std::sync::Arc::clone(self);
        std::thread::spawn(move || {
            for r in roots {
                let root = PathBuf::from(&r.path);
                if me.medium_of(&r.path, r.kind) != Medium::Solid {
                    continue;
                }
                let hint = match (r.kind, std::env::var_os("HOME")) {
                    (Kind::System, Some(home)) => PathBuf::from(home).join("Pictures"),
                    _ => root,
                };
                let job = Job { root: r.path, hint, medium: Medium::Solid, startup: true, not_before: Instant::now() };
                me.enqueue(job);
            }
        });
    }

    /// The user is on this drive, so it is awake: measure it shortly.
    pub fn touch(self: &std::sync::Arc<Self>, root: String, kind: Kind, hint: String) {
        let hint = PathBuf::from(hint);
        {
            let mut q = self.queue.lock().unwrap();
            if !q.accepts(&root, Instant::now()) {
                // Already queued: look where the user is now. Otherwise nothing to do.
                if let Some(j) = q.jobs.iter_mut().find(|j| j.root == root) {
                    j.hint = hint;
                }
                return;
            }
        }
        let cached = self.media.lock().unwrap().get(&root).copied();
        let me = std::sync::Arc::clone(self);
        let run = move || {
            let medium = cached.unwrap_or_else(|| me.medium_of(&root, kind));
            me.enqueue(Job { root, hint, medium, startup: false, not_before: Instant::now() + TOUCH_DELAY });
        };
        if cached.is_some() {
            run();
        } else {
            // diskutil can take a while; keep it off the IPC thread.
            std::thread::spawn(run);
        }
    }

    fn medium_of(&self, root: &str, kind: Kind) -> Medium {
        if let Some(&m) = self.media.lock().unwrap().get(root) {
            return m;
        }
        let m = medium(Path::new(root), kind);
        self.media.lock().unwrap().insert(root.to_string(), m);
        m
    }

    fn enqueue(&self, job: Job) {
        if self.queue.lock().unwrap().push(job, Instant::now()) {
            self.wake.notify_one();
        }
    }

    fn emit(&self, root: &str, state: &'static str, medium: Medium, sample: Option<Sample>) {
        use tauri::Emitter;
        let ev = DriveEvent { root: root.to_string(), state, medium: Some(medium), sample, tested_at: now_ms() };
        let _ = self.app.emit(EVENT, ev);
    }

    fn worker(&self) {
        loop {
            let (job, avoid) = {
                let mut q = self.queue.lock().unwrap();
                let job = loop {
                    match q.pop_ready(Instant::now()) {
                        Ok(j) => break j,
                        Err(Some(at)) => {
                            let wait = at.saturating_duration_since(Instant::now());
                            q = self.wake.wait_timeout(q, wait).unwrap().0;
                        }
                        Err(None) => q = self.wake.wait(q).unwrap(),
                    }
                };
                q.running = Some(job.root.clone());
                let avoid = q.used.get(&job.root).cloned().unwrap_or_default();
                (job, avoid)
            };

            self.emit(&job.root, "testing", job.medium, None);
            // Let thumbnail generation finish first (bounded): they would
            // share the drive's bandwidth and drag the figure down.
            let idle_by = Instant::now() + THUMBS_IDLE_WAIT;
            while self.thumbs.busy() && Instant::now() < idle_by {
                std::thread::sleep(Duration::from_millis(250));
            }
            let dirs = if job.startup { STARTUP_DIRS } else { TOUCH_DIRS };
            let hint = job.hint.clone();
            let result = run_with_timeout(JOB_TIMEOUT, move || {
                let files = candidates(&hint, dirs, FILES, &avoid, seed());
                let sample = if files.is_empty() { None } else { Some(measure(&files, &BUDGET, seed())) };
                (files, sample)
            });
            let (files, outcome) = match result {
                Some((files, None)) => {
                    self.emit(&job.root, "noFile", job.medium, None);
                    (files, Outcome::NoFile)
                }
                Some((files, Some(Ok(s)))) => {
                    self.emit(&job.root, "done", job.medium, Some(s));
                    (files, Outcome::Done)
                }
                // Read errors, or the drive stopped answering.
                Some((files, Some(Err(_)))) => {
                    self.emit(&job.root, "failed", job.medium, None);
                    (files, Outcome::Failed)
                }
                None => {
                    self.emit(&job.root, "failed", job.medium, None);
                    (Vec::new(), Outcome::Failed)
                }
            };

            let mut q = self.queue.lock().unwrap();
            q.running = None;
            q.last.insert(job.root.clone(), (Instant::now(), outcome));
            q.used.insert(job.root, files.into_iter().collect());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;
    use std::fs::File;
    use std::path::{Path, PathBuf};
    use std::time::Duration;

    const MIB: u64 = 1 << 20;

    /// A fresh temp folder; removed when dropped.
    struct Tmp(PathBuf);
    impl Tmp {
        fn new(name: &str) -> Self {
            let p = std::env::temp_dir().join(format!("bv-drives-{name}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&p);
            std::fs::create_dir_all(&p).unwrap();
            Tmp(p)
        }
        /// Sparse file of `len` bytes (takes no disk space).
        fn file(&self, rel: &str, len: u64) -> PathBuf {
            let p = self.0.join(rel);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            File::create(&p).unwrap().set_len(len).unwrap();
            p
        }
    }
    impl Drop for Tmp {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn budget(fast_ms: u64, max: u64) -> Budget {
        Budget { first: 16 * MIB, max, fast: Duration::from_millis(fast_ms), timeout: Duration::from_secs(60) }
    }

    #[test]
    fn measure_stops_at_first_when_slow_enough() {
        let t = Tmp::new("first");
        let files = vec![t.file("a.nef", 20 * MIB), t.file("b.nef", 20 * MIB)];
        let s = measure(&files, &budget(0, 128 * MIB), 1).unwrap();
        assert_eq!(s.bytes, 16 * MIB);
        assert!(!s.small_sample);
        assert!(s.mbps > 0.0);
        assert!(s.latency_ms >= 0.0);
    }

    #[test]
    fn measure_continues_to_max_across_files() {
        let t = Tmp::new("max");
        let files: Vec<_> = (0..3).map(|i| t.file(&format!("{i}.nef"), 20 * MIB)).collect();
        let s = measure(&files, &budget(3_600_000, 48 * MIB), 1).unwrap();
        assert_eq!(s.bytes, 48 * MIB);
        assert!(!s.small_sample);
    }

    #[test]
    fn measure_small_sample_when_files_run_out() {
        let t = Tmp::new("small");
        let files = vec![t.file("a.nef", 20 * MIB)];
        let s = measure(&files, &budget(3_600_000, 128 * MIB), 1).unwrap();
        assert_eq!(s.bytes, 20 * MIB);
        assert!(s.small_sample);
    }

    #[test]
    fn measure_stops_at_timeout() {
        let t = Tmp::new("timeout");
        let files = vec![t.file("a.nef", 20 * MIB)];
        let b = Budget { timeout: Duration::ZERO, ..budget(3_600_000, 128 * MIB) };
        let s = measure(&files, &b, 1).unwrap();
        assert_eq!(s.bytes, MIB);
        assert!(s.small_sample);
    }

    #[test]
    fn measure_no_files_errors() {
        assert!(measure(&[], &BUDGET, 1).is_err());
    }

    #[test]
    fn measure_skips_unreadable_file() {
        let t = Tmp::new("skip");
        let files = vec![t.0.join("missing.nef"), t.file("a.nef", 20 * MIB)];
        assert_eq!(measure(&files, &budget(0, 128 * MIB), 1).unwrap().bytes, 16 * MIB);
    }

    #[test]
    fn measure_offsets_are_aligned_and_in_range() {
        for seed in 1..200u64 {
            let len = 50 * MIB + seed * 12345;
            let amount = 16 * MIB;
            let off = pick_offset(len, amount, seed);
            assert_eq!(off % 4096, 0);
            assert!(off + amount <= len);
        }
        assert_eq!(pick_offset(16 * MIB, 16 * MIB, 7), 0);
    }

    #[test]
    fn read_start_spreads_over_whole_file() {
        // A slow drive reads only 16 MiB per file; starting at 0 every time
        // would only ever touch the embedded preview the thumbnails just read.
        let len = 50 * MIB;
        let starts: Vec<u64> = (1..200u64).map(|s| read_start(len, s)).collect();
        assert!(starts.iter().all(|&o| o % 4096 == 0 && o < len));
        assert!(starts.iter().any(|&o| o > 16 * MIB));
        assert!(starts.iter().filter(|&&o| o == 0).count() < 5);
    }

    #[test]
    fn measure_wraps_around_to_read_whole_file() {
        // Start anywhere, still read every byte of a short file once.
        let t = Tmp::new("wrap");
        let files = vec![t.file("a.nef", 20 * MIB + 12345)];
        for seed in 1..5 {
            assert_eq!(measure(&files, &budget(3_600_000, 128 * MIB), seed).unwrap().bytes, 20 * MIB + 12345);
        }
    }

    #[test]
    fn run_with_timeout_gives_up_on_hung_work() {
        let t = Instant::now();
        assert_eq!(run_with_timeout(Duration::from_millis(50), || std::thread::sleep(Duration::from_secs(2))), None);
        assert!(t.elapsed() < Duration::from_secs(1));
        assert_eq!(run_with_timeout(Duration::from_secs(5), || 7), Some(7));
    }

    #[test]
    fn dataless_files_are_not_used() {
        // iCloud-evicted files report their full size but reading them downloads them.
        assert!(usable_file(20 * MIB, 0));
        assert!(!usable_file(20 * MIB, 0x4000_0000));
        assert!(!usable_file(MIB, 0));
    }

    #[test]
    fn queued_job_takes_the_latest_hint() {
        let now = Instant::now();
        let mut q = Queue::default();
        q.push(job("/Volumes/NAS", now), now);
        let mut deeper = job("/Volumes/NAS", now);
        deeper.hint = PathBuf::from("/Volumes/NAS/2025/02");
        assert!(!q.push(deeper, now));
        assert_eq!(q.jobs[0].hint, PathBuf::from("/Volumes/NAS/2025/02"));
    }

    #[test]
    fn accepts_matches_push() {
        let now = Instant::now();
        let mut q = Queue::default();
        assert!(q.accepts("/a", now));
        q.push(job("/a", now), now);
        assert!(!q.accepts("/a", now));
        q.last.insert("/b".into(), (now, Outcome::Done));
        assert!(!q.accepts("/b", now));
        assert!(q.accepts("/b", now + Duration::from_secs(600)));
    }

    fn names(v: &[PathBuf], root: &Path) -> HashSet<String> {
        v.iter().map(|p| p.strip_prefix(root).unwrap().to_string_lossy().replace('\\', "/")).collect()
    }

    #[test]
    fn candidates_only_large_visible_files() {
        let t = Tmp::new("cand");
        t.file("a.nef", 20 * MIB);
        t.file("b.jpg", MIB);
        t.file(".hidden/c.nef", 20 * MIB);
        t.file("sub/d.nef", 20 * MIB);
        t.file("._e.nef", 20 * MIB);
        let c = candidates(&t.0, 10, 8, &HashSet::new(), 1);
        assert_eq!(names(&c, &t.0), HashSet::from(["a.nef".to_string(), "sub/d.nef".to_string()]));
    }

    #[test]
    fn solid_state_from_diskutil_plist() {
        assert_eq!(parse_solid_state("<key>SolidState</key>\n\t<true/>"), Some(true));
        assert_eq!(parse_solid_state("<key>SolidState</key><false/>"), Some(false));
        assert_eq!(parse_solid_state("<key>Other</key><true/>"), None);
    }

    #[test]
    fn due_after_ten_minutes() {
        let t0 = Instant::now();
        assert!(due(None, t0));
        assert!(!due(Some((t0, Outcome::Done)), t0 + Duration::from_secs(599)));
        assert!(due(Some((t0, Outcome::Done)), t0 + Duration::from_secs(600)));
    }

    #[test]
    fn due_after_no_file_is_short() {
        let t0 = Instant::now();
        assert!(!due(Some((t0, Outcome::NoFile)), t0 + Duration::from_secs(59)));
        assert!(due(Some((t0, Outcome::NoFile)), t0 + Duration::from_secs(60)));
    }

    fn job(root: &str, at: Instant) -> Job {
        Job { root: root.into(), hint: PathBuf::from(root), medium: Medium::Network, startup: false, not_before: at }
    }

    #[test]
    fn touch_dedupes_queued_root() {
        let now = Instant::now();
        let mut q = Queue::default();
        assert!(q.push(job("/Volumes/NAS", now), now));
        assert!(!q.push(job("/Volumes/NAS", now), now));
        assert_eq!(q.jobs.len(), 1);
        assert!(q.push(job("/Volumes/Other", now), now));
        assert_eq!(q.jobs.len(), 2);
    }

    #[test]
    fn queue_skips_running_and_recent_roots() {
        let now = Instant::now();
        let mut q = Queue { running: Some("/a".into()), ..Default::default() };
        assert!(!q.push(job("/a", now), now));
        q.last.insert("/b".into(), (now, Outcome::Done));
        assert!(!q.push(job("/b", now), now + Duration::from_secs(60)));
    }

    #[test]
    fn queue_pops_only_ready_jobs_earliest_first() {
        let now = Instant::now();
        let mut q = Queue::default();
        q.push(job("/late", now + Duration::from_secs(5)), now);
        q.push(job("/soon", now + Duration::from_secs(3)), now);
        assert_eq!(q.pop_ready(now).err(), Some(Some(now + Duration::from_secs(3))));
        assert_eq!(q.pop_ready(now + Duration::from_secs(4)).unwrap().root, "/soon");
        assert!(Queue::default().pop_ready(now).err() == Some(None));
    }

    #[test]
    fn candidates_respects_want_and_avoid() {
        let t = Tmp::new("avoid");
        let all: Vec<_> = ["a", "b", "c", "d", "e"].iter().map(|n| t.file(&format!("{n}.nef"), 20 * MIB)).collect();
        assert_eq!(candidates(&t.0, 10, 2, &HashSet::new(), 1).len(), 2);
        let avoid = HashSet::from([all[0].clone()]);
        for seed in 1..20 {
            let c = candidates(&t.0, 10, 2, &avoid, seed);
            assert_eq!(c.len(), 2);
            assert!(!c.contains(&all[0]));
        }
    }
}
