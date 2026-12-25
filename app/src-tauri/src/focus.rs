//! Camera autofocus point extraction via a persistent `exiftool -stay_open` worker.
//!
//! Covers Nikon, Sony, Canon, Olympus/OM System, Fujifilm (including bird/face/eye
//! boxes when present), and Panasonic. Coordinates are normalized to `[0, 1]` in
//! the final display orientation (after EXIF `Orientation` rotation).

use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::num::NonZeroUsize;
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::Mutex;
use std::sync::mpsc::{self, Receiver, RecvTimeoutError};
use std::time::{Duration, Instant, UNIX_EPOCH};

use lru::LruCache;
use serde::Serialize;
use serde_json::Value;

const CACHE_CAP: usize = 512;

/// Longest wait for one file's answer. Past it the worker is killed (a hung
/// exiftool would otherwise hold the lock and stall every later request).
#[cfg(not(test))]
const QUERY_TIMEOUT: Duration = Duration::from_secs(15);
#[cfg(test)]
const QUERY_TIMEOUT: Duration = Duration::from_secs(1);
/// Bound on one answer's text; the tags we ask for are a few KB.
const MAX_REPLY: usize = 1 << 20;

const TAGS: &[&str] = &[
    "Make",
    "Model",
    "FocusMode",
    "Orientation",
    "AFAreaMode",
    // Nikon
    "AFAreaXPosition",
    "AFAreaYPosition",
    "AFAreaWidth",
    "AFAreaHeight",
    "AFImageWidth",
    "AFImageHeight",
    "FocusResult",
    "CropHiSpeed",
    "CropArea",
    // Sony
    "FocusLocation",
    "FocusFrameSize",
    // Canon
    "AFPointsInFocus",
    "AFAreaXPositions",
    "AFAreaYPositions",
    "AFAreaWidths",
    "AFAreaHeights",
    "ExifImageWidth",
    "ExifImageHeight",
    // Olympus / OM System
    "AFPointSelected",
    "AFFrameSize",
    "AFFocusArea",
    // Fujifilm
    "FocusPixel",
    "AFMode",
    "FaceElementTypes",
    "FaceElementPositions",
    // Panasonic
    "AFPointPosition",
    "AFAreaSize",
];

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum BoxKind {
    Focus,
    Subject,
    Eye,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FocusBox {
    /// Center in normalized display coordinates `[0, 1]`.
    pub x: f64,
    pub y: f64,
    /// Box size in normalized display coordinates (`0` when camera only stores a point).
    pub w: f64,
    pub h: f64,
    pub kind: BoxKind,
    pub focused: bool,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FocusInfo {
    /// Primary focus center in display coordinates `[0, 1]` (for smart 100% zoom).
    pub x: f64,
    pub y: f64,
    pub focused: bool,
    pub boxes: Vec<FocusBox>,
}

struct ExifToolProc {
    child: Child,
    stdin: ChildStdin,
    /// Lines of exiftool's stdout, read on a helper thread so a reply can time out.
    lines: Receiver<String>,
    seq: u64,
}

/// `path` as one line of exiftool's `-@` argument stream, or `None` if it cannot
/// be passed safely. The stream is newline-separated, so a CR/LF in a file name
/// would start new arguments (`-Comment=…`, `-overwrite_original`, other files):
/// a crafted name could make exiftool rewrite, rename or delete originals.
/// Non-UTF-8 names are refused too (a lossy conversion names a different file),
/// and so is anything not absolute (a leading `-` reads as an option).
pub fn argfile_line(path: &Path) -> Option<&str> {
    let s = path.to_str()?;
    if s.contains(['\n', '\r']) || s.starts_with('-') || !path.is_absolute() {
        return None;
    }
    Some(s)
}

impl ExifToolProc {
    fn spawn(bin: &Path) -> std::io::Result<Self> {
        let mut cmd = Command::new(bin);
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
        let mut child = cmd
            .args(["-stay_open", "True", "-@", "-"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()?;
        let stdin = child.stdin.take().ok_or_else(|| std::io::Error::other("missing stdin"))?;
        let stdout = child.stdout.take().ok_or_else(|| std::io::Error::other("missing stdout"))?;
        let (tx, lines) = mpsc::channel();
        let reader = std::thread::Builder::new().name("exiftool-focus-reader".into()).spawn(move || {
            let mut stdout = BufReader::new(stdout);
            loop {
                let mut line = String::new();
                match stdout.read_line(&mut line) {
                    Ok(0) | Err(_) => break,
                    Ok(_) => {
                        if tx.send(line).is_err() {
                            break;
                        }
                    }
                }
            }
        });
        if let Err(e) = reader {
            let _ = child.kill();
            let _ = child.wait();
            return Err(e);
        }
        Ok(Self { child, stdin, lines, seq: 0 })
    }

    /// `path` must come from `argfile_line`.
    fn query(&mut self, path: &str) -> std::io::Result<Option<serde_json::Map<String, Value>>> {
        self.seq += 1;
        let sentinel = format!("{{ready{}}}", self.seq);
        writeln!(self.stdin, "-j")?;
        writeln!(self.stdin, "-n")?;
        writeln!(self.stdin, "-charset")?;
        writeln!(self.stdin, "utf8")?;
        writeln!(self.stdin, "-charset")?;
        writeln!(self.stdin, "filename=utf8")?;
        for tag in TAGS {
            writeln!(self.stdin, "-{tag}")?;
        }
        writeln!(self.stdin, "{path}")?;
        writeln!(self.stdin, "-execute{}", self.seq)?;
        self.stdin.flush()?;

        let deadline = Instant::now() + QUERY_TIMEOUT;
        let mut buf = String::new();
        loop {
            let wait = deadline.saturating_duration_since(Instant::now());
            let line = match self.lines.recv_timeout(wait) {
                Ok(l) => l,
                Err(RecvTimeoutError::Timeout) => {
                    return Err(std::io::Error::new(std::io::ErrorKind::TimedOut, "exiftool timed out"));
                }
                Err(RecvTimeoutError::Disconnected) => {
                    return Err(std::io::Error::new(std::io::ErrorKind::UnexpectedEof, "exiftool exited"));
                }
            };
            if line.trim_end_matches(&['\r', '\n'][..]) == sentinel {
                break;
            }
            if buf.len() + line.len() > MAX_REPLY {
                return Err(std::io::Error::new(std::io::ErrorKind::InvalidData, "exiftool reply too large"));
            }
            buf.push_str(&line);
        }
        let trimmed = buf.trim();
        if trimmed.is_empty() {
            return Ok(None);
        }
        let parsed: Value = serde_json::from_str(trimmed).map_err(std::io::Error::other)?;
        Ok(parsed.as_array().and_then(|a| a.first()).and_then(Value::as_object).cloned())
    }

    /// Ends a worker that is stuck or out of step with its replies.
    fn kill(mut self) {
        let _ = self.child.kill();
        // Drop then closes stdin and reaps the (now dead) child without blocking.
    }
}

impl Drop for ExifToolProc {
    fn drop(&mut self) {
        let _ = writeln!(self.stdin, "-stay_open\nFalse");
        let _ = self.stdin.flush();
        // Wait briefly for graceful exit, then force-kill so app shutdown never hangs.
        let deadline = Instant::now() + Duration::from_millis(500);
        loop {
            match self.child.try_wait() {
                Ok(Some(_)) | Err(_) => return,
                Ok(None) => {
                    if Instant::now() >= deadline {
                        let _ = self.child.kill();
                        let _ = self.child.wait();
                        return;
                    }
                    std::thread::sleep(Duration::from_millis(15));
                }
            }
        }
    }
}

fn find_exiftool() -> Option<PathBuf> {
    crate::exiftool::find_exiftool(None)
}

type CacheKey = (PathBuf, u64, u64, Option<u16>);

pub struct FocusStore {
    bin: Option<PathBuf>,
    proc: Mutex<Option<ExifToolProc>>,
    cache: Mutex<LruCache<CacheKey, Option<FocusInfo>>>,
}

impl Default for FocusStore {
    fn default() -> Self {
        Self::new()
    }
}

impl FocusStore {
    pub fn new() -> Self {
        Self {
            bin: find_exiftool(),
            proc: Mutex::new(None),
            cache: Mutex::new(LruCache::new(NonZeroUsize::new(CACHE_CAP).unwrap())),
        }
    }

    /// Explicitly shuts down the persistent ExifTool process on app exit.
    pub fn shutdown_on_exit(&self) {
        if let Ok(mut guard) = self.proc.lock() {
            guard.take();
        }
    }

    pub fn detect(&self, path: &Path, orientation_override: Option<u16>) -> Option<FocusInfo> {
        let bin = self.bin.as_ref()?;
        let meta = fs::metadata(path).ok()?;
        let mtime = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map_or(0, |d| d.as_millis() as u64);
        let key = (path.to_path_buf(), meta.len(), mtime, orientation_override);

        if let Some(hit) = self.cache.lock().unwrap().get(&key) {
            return hit.clone();
        }

        // A name exiftool cannot take safely has no focus point (cached like any miss).
        let Some(arg) = argfile_line(path) else {
            self.cache.lock().unwrap().put(key, None);
            return None;
        };

        let map = {
            let mut guard = self.proc.lock().unwrap();
            if guard.is_none() {
                *guard = ExifToolProc::spawn(bin).ok();
            }
            let res = guard.as_mut().map(|p| p.query(arg));
            match res {
                Some(Ok(m)) => m,
                Some(Err(e)) if e.kind() == std::io::ErrorKind::TimedOut => {
                    // Stuck on this file: kill the worker (the next request starts a fresh one)
                    // and remember the miss, so the same file cannot stall us twice.
                    if let Some(p) = guard.take() {
                        p.kill();
                    }
                    drop(guard);
                    self.cache.lock().unwrap().put(key, None);
                    return None;
                }
                Some(Err(_)) => {
                    // Restart once on broken pipe / crash / garbled reply.
                    if let Some(p) = guard.take() {
                        p.kill();
                    }
                    *guard = ExifToolProc::spawn(bin).ok();
                    match guard.as_mut().map(|p| p.query(arg)) {
                        Some(Ok(m)) => m,
                        Some(Err(_)) => {
                            if let Some(p) = guard.take() {
                                p.kill();
                            }
                            return None;
                        }
                        None => return None,
                    }
                }
                None => return None,
            }
        };

        let info = map.as_ref().and_then(|m| parse_focus_with_orientation(m, orientation_override));
        self.cache.lock().unwrap().put(key, info.clone());
        info
    }
}

// --- Pure brand parsers ---

fn val_str(map: &serde_json::Map<String, Value>, key: &str) -> Option<String> {
    match map.get(key)? {
        Value::String(s) => Some(s.clone()),
        Value::Number(n) => Some(n.to_string()),
        _ => None,
    }
}

fn val_f64(map: &serde_json::Map<String, Value>, key: &str) -> Option<f64> {
    match map.get(key)? {
        Value::Number(n) => n.as_f64(),
        Value::String(s) => s.trim().parse().ok(),
        _ => None,
    }
}

fn val_i64(map: &serde_json::Map<String, Value>, key: &str) -> Option<i64> {
    val_f64(map, key).map(|v| v.round() as i64)
}

fn parse_ints(s: &str) -> Vec<i64> {
    s.split_whitespace().filter_map(|p| p.parse::<i64>().ok()).collect()
}

fn parse_f64s(s: &str) -> Vec<f64> {
    s.split_whitespace().filter_map(|p| p.parse::<f64>().ok()).collect()
}

/// 手动对焦：`-n` 下除尼康外都是数字，各品牌含义不同。与引擎
/// `core/focus_point_detector.py` 的 `is_manual_focus_mode` 是同一张表，改动要同步。
/// Manual focus. Under `-n` FocusMode is a number for every brand but Nikon, and the numbers
/// differ per brand. Same table as the engine's `is_manual_focus_mode`; keep them in step.
fn is_manual_mode(map: &serde_json::Map<String, Value>) -> bool {
    let mode = val_str(map, "FocusMode").unwrap_or_default().trim().to_ascii_uppercase();
    if mode.contains("MF") || mode.contains("MANUAL") {
        return true;
    }
    let Some(value) = mode.split_whitespace().next().and_then(|v| v.parse::<i64>().ok()) else {
        return false;
    };
    let make = val_str(map, "Make").unwrap_or_default().to_ascii_uppercase();
    let manual: &[i64] = if make.contains("PANASONIC") {
        &[2]
    } else if make.contains("CANON") {
        &[3, 6]
    } else if make.contains("FUJI") {
        &[1]
    } else if make.contains("SONY") {
        &[0] // 1 是老机型的 AF-S / 1 is AF-S on older bodies
    } else if make.contains("OLYMPUS") || make.contains("OM DIGITAL") {
        &[10]
    } else {
        &[]
    };
    manual.contains(&value)
}

/// Applies EXIF orientation (3 = 180°, 6 = 90° CW, 8 = 270° CW) to a normalized box.
fn orient_box(x: f64, y: f64, w: f64, h: f64, orientation: i64) -> (f64, f64, f64, f64) {
    let (nx, ny, nw, nh) = match orientation {
        3 => (1.0 - x, 1.0 - y, w, h),
        6 => (1.0 - y, x, h, w),
        8 => (y, 1.0 - x, h, w),
        _ => (x, y, w, h),
    };
    (nx.clamp(0.0, 1.0), ny.clamp(0.0, 1.0), nw.clamp(0.0, 1.0), nh.clamp(0.0, 1.0))
}

fn make_single(x: f64, y: f64, w: f64, h: f64, orientation: i64, focused: bool) -> Option<FocusInfo> {
    if !x.is_finite() || !y.is_finite() {
        return None;
    }
    let (nx, ny, nw, nh) = orient_box(x, y, w, h, orientation);
    Some(FocusInfo {
        x: nx,
        y: ny,
        focused,
        boxes: vec![FocusBox { x: nx, y: ny, w: nw, h: nh, kind: BoxKind::Focus, focused }],
    })
}

#[cfg(test)]
pub fn parse_focus(map: &serde_json::Map<String, Value>) -> Option<FocusInfo> {
    parse_focus_with_orientation(map, None)
}

pub fn parse_focus_with_orientation(
    map: &serde_json::Map<String, Value>,
    orientation_override: Option<u16>,
) -> Option<FocusInfo> {
    let make = val_str(map, "Make")?.to_ascii_uppercase();
    let orientation = orientation_override.map(i64::from).or_else(|| val_i64(map, "Orientation")).unwrap_or(1);

    if make.contains("NIKON") {
        parse_nikon(map, orientation)
    } else if make.contains("SONY") {
        parse_sony(map, orientation)
    } else if make.contains("CANON") {
        parse_canon(map, orientation)
    } else if make.contains("OLYMPUS") || make.contains("OM DIGITAL") {
        parse_olympus(map, orientation)
    } else if make.contains("FUJIFILM") || make.contains("FUJI") {
        parse_fujifilm(map, orientation)
    } else if make.contains("PANASONIC") {
        parse_panasonic(map, orientation)
    } else {
        None
    }
}

fn parse_nikon(map: &serde_json::Map<String, Value>, orientation: i64) -> Option<FocusInfo> {
    let fm = val_str(map, "FocusMode").unwrap_or_default();
    if fm.trim().is_empty() || is_manual_mode(map) {
        return None;
    }
    let mut raw_x = val_f64(map, "AFAreaXPosition")?;
    let mut raw_y = val_f64(map, "AFAreaYPosition")?;
    let mut img_w = val_f64(map, "AFImageWidth")?;
    let mut img_h = val_f64(map, "AFImageHeight")?;
    if img_w <= 0.0 || img_h <= 0.0 {
        return None;
    }
    let mut area_w = val_f64(map, "AFAreaWidth").unwrap_or(0.0);
    let mut area_h = val_f64(map, "AFAreaHeight").unwrap_or(0.0);

    // DX crop correction: prefer CropHiSpeed ("mode fullW fullH cropW cropH cropLeft cropTop").
    let mut cropped = false;
    if let Some(chs) = val_str(map, "CropHiSpeed") {
        let p = parse_ints(&chs);
        if p.len() >= 7 && p[0] > 0 && p[5] > 0 && p[6] > 0 && p[3] > 0 && p[4] > 0 {
            let sx = p[1] as f64 / img_w;
            let sy = p[2] as f64 / img_h;
            raw_x = raw_x * sx - p[5] as f64;
            raw_y = raw_y * sy - p[6] as f64;
            area_w *= sx;
            area_h *= sy;
            img_w = p[3] as f64;
            img_h = p[4] as f64;
            cropped = true;
        }
    }
    if !cropped
        && let Some(ca) = val_str(map, "CropArea")
    {
        let p = parse_ints(&ca);
        if p.len() >= 4 && p[2] > 0 && p[3] > 0 {
            let cw = p[2] as f64;
            let ch = p[3] as f64;
            if (cw - img_w).abs() > img_w * 0.05 || (ch - img_h).abs() > img_h * 0.05 {
                raw_x -= p[0] as f64;
                raw_y -= p[1] as f64;
                img_w = cw;
                img_h = ch;
            }
        }
    }

    let focused = match map.get("FocusResult") {
        Some(Value::Number(n)) => n.as_i64() == Some(1),
        Some(Value::String(s)) => s.trim().eq_ignore_ascii_case("focus") || s.trim() == "1",
        _ => true,
    };
    make_single(raw_x / img_w, raw_y / img_h, area_w / img_w, area_h / img_h, orientation, focused)
}

fn parse_sony(map: &serde_json::Map<String, Value>, orientation: i64) -> Option<FocusInfo> {
    if is_manual_mode(map) {
        return None;
    }
    let loc = parse_ints(&val_str(map, "FocusLocation")?);
    if loc.len() < 4 || loc[0] <= 0 || loc[1] <= 0 {
        return None;
    }
    let (img_w, img_h, raw_x, raw_y) = (loc[0] as f64, loc[1] as f64, loc[2] as f64, loc[3] as f64);
    let mut area_w = 0.0;
    let mut area_h = 0.0;
    let mut focused = true;
    if let Some(fs) = val_str(map, "FocusFrameSize") {
        let p = parse_ints(&fs);
        if p.len() >= 2 {
            area_w = p[0].max(0) as f64;
            area_h = p[1].max(0) as f64;
        }
        if p.len() >= 3 {
            focused = p[2] != 0;
        }
    }
    make_single(raw_x / img_w, raw_y / img_h, area_w / img_w, area_h / img_h, orientation, focused)
}

fn parse_canon(map: &serde_json::Map<String, Value>, orientation: i64) -> Option<FocusInfo> {
    if is_manual_mode(map) {
        return None;
    }
    let img_w = val_f64(map, "AFImageWidth").or_else(|| val_f64(map, "ExifImageWidth"))?;
    let img_h = val_f64(map, "AFImageHeight").or_else(|| val_f64(map, "ExifImageHeight"))?;
    if img_w <= 0.0 || img_h <= 0.0 {
        return None;
    }
    let xs = parse_ints(&val_str(map, "AFAreaXPositions")?);
    let ys = parse_ints(&val_str(map, "AFAreaYPositions")?);
    if xs.is_empty() || ys.is_empty() {
        return None;
    }
    let ws = val_str(map, "AFAreaWidths").map(|s| parse_ints(&s)).unwrap_or_default();
    let hs = val_str(map, "AFAreaHeights").map(|s| parse_ints(&s)).unwrap_or_default();

    let mut focus_indices: Vec<usize> = Vec::new();
    if let Some(af) = val_str(map, "AFPointsInFocus") {
        let t = af.trim();
        if t.contains(',') {
            for part in t.split(',') {
                if let Ok(i) = part.trim().parse::<usize>() {
                    focus_indices.push(i);
                }
            }
        } else {
            for (i, part) in t.split_whitespace().enumerate() {
                if part == "1" || part == "1.0" {
                    focus_indices.push(i);
                }
            }
        }
    }

    let model = val_str(map, "Model").unwrap_or_default().to_ascii_uppercase();
    let y_dir: f64 = if model.contains("POWERSHOT") || model.contains("IXUS") || model.contains("ELPH") {
        1.0
    } else {
        -1.0
    };

    let focused = !focus_indices.is_empty();
    let indices: Vec<usize> = if focused {
        focus_indices.into_iter().filter(|&i| i < xs.len() && i < ys.len()).take(16).collect()
    } else {
        vec![0]
    };
    if indices.is_empty() {
        return None;
    }

    let mut boxes = Vec::with_capacity(indices.len());
    for i in indices {
        let rx = img_w * 0.5 + xs[i] as f64;
        let ry = img_h * 0.5 + ys[i] as f64 * y_dir;
        let rw = ws.get(i).or_else(|| ws.first()).copied().unwrap_or(0).max(0) as f64;
        let rh = hs.get(i).or_else(|| hs.first()).copied().unwrap_or(0).max(0) as f64;
        let (nx, ny, nw, nh) = orient_box(rx / img_w, ry / img_h, rw / img_w, rh / img_h, orientation);
        boxes.push(FocusBox { x: nx, y: ny, w: nw, h: nh, kind: BoxKind::Focus, focused });
    }
    let first = &boxes[0];
    Some(FocusInfo { x: first.x, y: first.y, focused, boxes })
}

fn parse_olympus(map: &serde_json::Map<String, Value>, orientation: i64) -> Option<FocusInfo> {
    if is_manual_mode(map) {
        return None;
    }

    // Method 1: AFPointSelected ("x y" in 0..1 or "(50%,50%)").
    if let Some(sel) = val_str(map, "AFPointSelected") {
        let trimmed = sel.trim();
        if !trimmed.is_empty() && trimmed != "0 0" && !trimmed.contains("undef") {
            let nums = parse_f64s(&trimmed.replace(['(', ')', '%', ','], " "));
            if nums.len() >= 2 && (nums[0] > 0.0 || nums[1] > 0.0) {
                let (x, y) = if trimmed.contains('%') {
                    (nums[0] / 100.0, nums[1] / 100.0)
                } else {
                    (nums[0], nums[1])
                };
                if (0.0..=1.0).contains(&x) && (0.0..=1.0).contains(&y) {
                    return make_single(x, y, 0.0, 0.0, orientation, true);
                }
            }
        }
    }

    // Method 2: AFFocusArea ("x y w h") + AFFrameSize ("frameW frameH").
    if let (Some(area), Some(frame)) = (val_str(map, "AFFocusArea"), val_str(map, "AFFrameSize")) {
        let a = parse_ints(&area);
        let f = parse_ints(&frame);
        if a.len() >= 4 && f.len() >= 2 && f[0] > 0 && f[1] > 0 && (a[2] > 0 || a[3] > 0) {
            let fw = f[0] as f64;
            let fh = f[1] as f64;
            let cx = a[0] as f64 + a[2] as f64 * 0.5;
            let cy = a[1] as f64 + a[3] as f64 * 0.5;
            return make_single(cx / fw, cy / fh, a[2] as f64 / fw, a[3] as f64 / fh, orientation, true);
        }
    }
    None
}

fn parse_fujifilm(map: &serde_json::Map<String, Value>, orientation: i64) -> Option<FocusInfo> {
    if is_manual_mode(map) {
        return None;
    }
    let img_w = val_f64(map, "ExifImageWidth")?;
    let img_h = val_f64(map, "ExifImageHeight")?;
    if img_w <= 0.0 || img_h <= 0.0 {
        return None;
    }
    let fp = parse_ints(&val_str(map, "FocusPixel")?);
    if fp.len() < 2 {
        return None;
    }
    let (nx, ny, _, _) = orient_box(fp[0] as f64 / img_w, fp[1] as f64 / img_h, 0.0, 0.0, orientation);
    let mut boxes = vec![FocusBox { x: nx, y: ny, w: 0.0, h: 0.0, kind: BoxKind::Focus, focused: true }];

    // Optional AI subject/bird/eye boxes from FaceElementTypes + FaceElementPositions (4 ints per box: top left bottom right).
    if let (Some(types_s), Some(pos_s)) = (val_str(map, "FaceElementTypes"), val_str(map, "FaceElementPositions")) {
        let types = parse_ints(&types_s);
        let pos = parse_ints(&pos_s);
        for (i, &ty) in types.iter().enumerate() {
            if i * 4 + 3 >= pos.len() {
                break;
            }
            let (top, left, bottom, right) = (pos[i * 4] as f64, pos[i * 4 + 1] as f64, pos[i * 4 + 2] as f64, pos[i * 4 + 3] as f64);
            let w = (right - left).abs() / img_w;
            let h = (bottom - top).abs() / img_h;
            if w <= 0.0 || h <= 0.0 {
                continue;
            }
            let cx = (left + right) * 0.5 / img_w;
            let cy = (top + bottom) * 0.5 / img_h;
            let kind = match ty {
                2 | 3 | 21 | 22 => BoxKind::Eye,
                _ => BoxKind::Subject,
            };
            let (bx, by, bw, bh) = orient_box(cx, cy, w, h, orientation);
            boxes.push(FocusBox { x: bx, y: by, w: bw, h: bh, kind, focused: true });
        }
    }

    Some(FocusInfo { x: nx, y: ny, focused: true, boxes })
}

fn parse_panasonic(map: &serde_json::Map<String, Value>, orientation: i64) -> Option<FocusInfo> {
    if is_manual_mode(map) {
        return None;
    }
    let pos_s = val_str(map, "AFPointPosition")?;
    let pos = parse_f64s(&pos_s);
    // 坐标应在 0–1 之间；「没有对焦点」记为 4194303.999 或 16777216。
    // Coordinates are 0-1; "no point" is stored as 4194303.999 or 16777216.
    if pos.len() < 2 || !pos[..2].iter().all(|v| (0.0..=1.0).contains(v)) {
        return None;
    }
    let (mut w, mut h) = (0.0, 0.0);
    if let Some(sz) = val_str(map, "AFAreaSize") {
        let p = parse_f64s(&sz);
        if p.len() >= 2 {
            w = p[0].max(0.0);
            h = p[1].max(0.0);
        }
    }
    make_single(pos[0], pos[1], w, h, orientation, true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// A file name with newlines must not smuggle exiftool options into the
    /// `-stay_open` argument stream (which would let it rewrite a sibling original).
    // Windows 不允许文件名里有换行。/ Windows does not allow line breaks in file names.
    #[cfg(unix)]
    #[test]
    fn newline_in_file_name_cannot_inject_exiftool_options() {
        let store = FocusStore::new();
        if store.bin.is_none() {
            eprintln!("skip: exiftool not installed");
            return;
        }
        let dir = std::env::temp_dir().join(format!("bv-focus-inject-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let jpeg = bv_preview::thumb::encode_rgb_jpeg(&[128u8; 8 * 8 * 3], 8, 8, 80).unwrap();
        let victim = dir.join("victim.jpg");
        fs::write(&victim, &jpeg).unwrap();
        let evil = dir.join("victim.jpg\n-Comment=pwned\n-overwrite_original\nz");
        fs::write(&evil, &jpeg).unwrap();

        let _ = store.detect(&evil, None);

        assert_eq!(fs::read(&victim).unwrap(), jpeg, "sibling original was rewritten");
        let _ = fs::remove_dir_all(&dir);
    }

    /// A hung exiftool must not block forever: the request times out, the worker
    /// is killed, and the miss is cached so the file cannot stall us again.
    #[cfg(unix)]
    #[test]
    fn hung_exiftool_times_out_and_is_killed() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("bv-focus-hang-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let fake = dir.join("exiftool");
        fs::write(&fake, "#!/bin/sh\nexec sleep 30\n").unwrap();
        fs::set_permissions(&fake, fs::Permissions::from_mode(0o755)).unwrap();
        let photo = dir.join("a.jpg");
        fs::write(&photo, b"x").unwrap();
        let store = FocusStore {
            bin: Some(fake),
            proc: Mutex::new(None),
            cache: Mutex::new(LruCache::new(NonZeroUsize::new(CACHE_CAP).unwrap())),
        };

        let t = Instant::now();
        assert_eq!(store.detect(&photo, None), None);
        assert!(t.elapsed() < Duration::from_secs(5), "took {:?}", t.elapsed());
        assert!(store.proc.lock().unwrap().is_none(), "stuck worker was dropped");
        let t = Instant::now();
        assert_eq!(store.detect(&photo, None), None);
        assert!(t.elapsed() < Duration::from_millis(500), "second ask answered from cache");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn argfile_line_rejects_unsafe_paths() {
        // 绝对路径的写法随平台：Windows 上 `/a` 不是绝对路径。
        // What counts as absolute differs: on Windows `/a` is not absolute.
        #[cfg(unix)]
        let (card, cjk) = ("/Volumes/Card/DSC_0001.NEF", "/a/鸟 1.NEF");
        #[cfg(windows)]
        let (card, cjk) = (r"E:\DCIM\DSC_0001.NEF", r"C:\a\鸟 1.NEF");
        assert_eq!(argfile_line(Path::new(card)), Some(card));
        assert_eq!(argfile_line(Path::new(cjk)), Some(cjk));
        assert_eq!(argfile_line(Path::new("/a/x\n-Comment=x")), None);
        assert_eq!(argfile_line(Path::new("/a/x\r-Comment=x")), None);
        assert_eq!(argfile_line(Path::new("-Comment=x")), None);
        assert_eq!(argfile_line(Path::new("relative.NEF")), None);
        #[cfg(unix)]
        {
            use std::os::unix::ffi::OsStrExt;
            let bad = std::ffi::OsStr::from_bytes(b"/a/\xff.NEF");
            assert_eq!(argfile_line(Path::new(bad)), None, "lossy UTF-8 would name another file");
        }
    }

    #[test]
    fn orient_rotates_coords_and_swaps_box_dimensions() {
        let (x6, y6, w6, h6) = orient_box(0.2, 0.3, 0.1, 0.05, 6);
        assert!((x6 - 0.7).abs() < 1e-6);
        assert!((y6 - 0.2).abs() < 1e-6);
        assert!((w6 - 0.05).abs() < 1e-6);
        assert!((h6 - 0.1).abs() < 1e-6);

        let (x8, y8, w8, h8) = orient_box(0.2, 0.3, 0.1, 0.05, 8);
        assert!((x8 - 0.3).abs() < 1e-6);
        assert!((y8 - 0.8).abs() < 1e-6);
        assert!((w8 - 0.05).abs() < 1e-6);
        assert!((h8 - 0.1).abs() < 1e-6);

        let (x3, y3, w3, h3) = orient_box(0.2, 0.3, 0.1, 0.05, 3);
        assert!((x3 - 0.8).abs() < 1e-6);
        assert!((y3 - 0.7).abs() < 1e-6);
        assert!((w3 - 0.1).abs() < 1e-6);
        assert!((h3 - 0.05).abs() < 1e-6);
    }

    #[test]
    fn nikon_dx_crop_correction() {
        let v = json!({
            "Make": "NIKON CORPORATION",
            "FocusMode": "AF-C",
            "Orientation": 1,
            "AFAreaXPosition": 4140,
            "AFAreaYPosition": 2760,
            "AFAreaWidth": 200,
            "AFAreaHeight": 200,
            "AFImageWidth": 8280,
            "AFImageHeight": 5520,
            "FocusResult": 1,
            "CropHiSpeed": "2 8280 5520 5408 3608 1436 956"
        });
        let info = parse_focus(v.as_object().unwrap()).unwrap();
        // Center of full frame (4140, 2760) is also center of centered DX crop (2704/5408, 1804/3608).
        assert!((info.x - 0.5).abs() < 1e-3);
        assert!((info.y - 0.5).abs() < 1e-3);
        assert!(info.focused);
    }

    /// issue #180：`-n` 下对焦模式是数字，手动对焦不能画出假对焦点。
    /// With `-n` FocusMode is a number; manual focus must not show a made-up point.
    #[test]
    fn manual_focus_has_no_point() {
        // (EXIF, 手动取值, 自动取值) / (EXIF, manual value, autofocus value)
        let cases = [
            (json!({"Make": "Panasonic", "AFPointPosition": "0.5 0.5"}), json!(2), json!(1)),
            (
                json!({"Make": "Canon", "AFImageWidth": 6000, "AFImageHeight": 4000,
                       "AFAreaXPositions": "100", "AFAreaYPositions": "100", "AFPointsInFocus": 1}),
                json!(3),
                json!(1),
            ),
            (
                json!({"Make": "FUJIFILM", "FocusPixel": "2000 1000", "ExifImageWidth": 4416, "ExifImageHeight": 2944}),
                json!(1),
                json!(0),
            ),
            // 1 是老索尼机型的 AF-S / 1 is AF-S on older Sony bodies.
            (json!({"Make": "SONY", "FocusLocation": "8640 5760 4320 2880"}), json!(0), json!(1)),
            (json!({"Make": "OM Digital Solutions", "AFPointSelected": "0.5 0.5 0.5 0.5"}), json!("10 16"), json!("0 17")),
        ];
        for (exif, manual, auto) in cases {
            let mut m = exif.as_object().unwrap().clone();
            m.insert("FocusMode".into(), manual);
            assert!(parse_focus(&m).is_none(), "manual: {m:?}");
            m.insert("FocusMode".into(), auto);
            assert!(parse_focus(&m).is_some(), "auto: {m:?}");
        }
    }

    #[test]
    fn panasonic_empty_position_is_not_a_point() {
        for pos in ["4194303.999 4194303.999", "4.194e+06 4.194e+06", "16777216 16777216"] {
            let v = json!({"Make": "Panasonic", "FocusMode": 1, "AFPointPosition": pos});
            assert!(parse_focus(v.as_object().unwrap()).is_none(), "{pos}");
        }
    }

    #[test]
    fn real_samples_match_expected_brands() {
        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).parent().unwrap().join("samples/raw-pixls");
        if !root.is_dir() || find_exiftool().is_none() {
            return;
        }
        let store = FocusStore::new();

        // Nikon Z9
        let z9 = root.join("nikon-z9/Nikon_-_NIKON_Z_9_-_14bit_compressed_(Lossless).NEF");
        if z9.is_file() {
            let f = store.detect(&z9, None).unwrap();
            assert!(f.focused);
            assert!((f.x - 4905.0 / 8256.0).abs() < 1e-3);
            assert!((f.y - 2461.0 / 5504.0).abs() < 1e-3);
            assert!(f.boxes[0].w > 0.01 && f.boxes[0].h > 0.01);
        }

        // Sony A1
        let a1 = root.join("sony-a1/A1_full_compressed.ARW");
        if a1.is_file() {
            let f = store.detect(&a1, None).unwrap();
            assert!(f.focused);
            assert!((f.x - 0.5).abs() < 1e-3);
            assert!((f.y - 0.5).abs() < 1e-3);
        }

        // Canon R5
        let r5 = root.join("canon-r5/Canon_EOS_R5_CRAW_ISO_100_nocrop_nodual.CR3");
        if r5.is_file() {
            let f = store.detect(&r5, None).unwrap();
            assert!(f.focused);
            assert!((f.x - (4096.0 + 466.0) / 8192.0).abs() < 1e-3);
            assert!((f.y - (2732.0 - 500.0) / 5464.0).abs() < 1e-3);
        }

        // Fujifilm X-H2S
        let fuji = root.join("fuji-xh2s/IMG-20221005-0665.raf");
        if fuji.is_file() {
            let f = store.detect(&fuji, None).unwrap();
            assert!((f.x - 2207.0 / 4416.0).abs() < 1e-3);
            assert!((f.y - 1472.0 / 2944.0).abs() < 1e-3);
        }

        // OM-1 II (sample has 0 0 0 0 -> None)
        let om = root.join("om-1-ii/20mp-12bit.orf");
        if om.is_file() {
            assert!(store.detect(&om, None).is_none());
        }
    }
}
