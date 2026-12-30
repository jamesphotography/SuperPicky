//! Camera/drone memory card ingest: detection, 6-category classification,
//! dual-card/destination RAW+JPEG pairing, date-template planning with dedupe
//! & `-2` collision suffixes, single-read dual-backup copy with `xxh3`
//! read-back verification, mtime preservation, and safe eject.
//!
//! Pure filesystem logic with no Tauri dependency, unit-tested against temp dirs.

use crate::import_ledger::{Entry, Ledger};
use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Instant, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use walkdir::WalkDir;

use crate::folders::{self, Kind};
use crate::staging;

const MAX_WALK_DEPTH: usize = 8;
const MAX_IGNORED_SAMPLES: usize = 200;

const RAW_EXTS: &[&str] = &[
    "nef", "nrw", "cr3", "cr2", "arw", "raf", "orf", "dng", "pef", "rw2", "gpr",
];
const JPEG_EXTS: &[&str] = &["jpg", "jpeg"];
const HEIF_EXTS: &[&str] = &["hif", "heif", "heic"];
/// 认得出是照片或视频、但本软件不能导入的格式。它们不是「辅助文件」：卡上有，就不能说可以格式化。
/// Photos and videos we recognise but cannot import. Not helper files: with any of these on the
/// card, it is not safe to format.
const UNSUPPORTED_EXTS: &[&str] = &[
    // RAW
    "3fr", "fff", "x3f", "iiq", "rwl", "srw", "crw", "mrw", "sr2", "srf", "erf", "mef", "mos", "dcr", "kdc", "k25",
    "raw", // stills
    "tif", "tiff", // video
    "avi", "m2ts", "mxf", "mpg", "mpeg", "crm", "r3d", "braw", "3gp", "360",
];
const IGNORED_DIRS: &[&str] = &["misc", "avf_info", "system volume information"];

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct CardInfo {
    pub name: String,
    pub path: String,
    pub total_bytes: u64,
    pub free_bytes: u64,
    /// Detected markers, e.g. `["DCIM"]` or `["DCIM", "M4ROOT"]`.
    pub markers: Vec<String>,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum DateLayout {
    /// `<root>/<YYYY>/<YYYY-MM-DD>`
    YearDay,
    /// `<root>/<YYYY>/<MM>/<YYYY-MM-DD>`
    YearMonthDay,
    /// `<root>/<YYYY>/<MM>/<DD>`
    YearMonthDd,
    /// `<root>/<YYYY-MM-DD>`
    Day,
    /// `<root>`
    Flat,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum FileCategory {
    Raw,
    StandaloneJpeg,
    PairedJpeg,
    Video,
    MetaSidecar,
    Ignored,
}

#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum GpsState {
    Has,
    Missing,
    Unknown,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DaySummary {
    pub date: String,
    pub photos: usize,
    pub missing_gps: usize,
    pub unknown_gps: usize,
    /// Per-axis median of the day's photos that carry coordinates.
    pub suggested: Option<(f64, f64)>,
}

#[derive(Clone, Debug)]
pub struct RemoteFileRef {
    pub device_id: String,
    pub file_id: String,
    pub file_name: String,
    pub size: u64,
    pub mtime_ms: u64,
}

#[derive(Clone, Debug)]
pub enum SourceRef {
    Local(PathBuf),
    Remote(RemoteFileRef),
}

impl SourceRef {
    pub fn file_name(&self) -> String {
        match self {
            SourceRef::Local(p) => p
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default(),
            SourceRef::Remote(r) => r.file_name.clone(),
        }
    }
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ScannedFile {
    pub path: PathBuf,
    pub file_name: String,
    pub size: u64,
    pub mtime_ms: u64,
    /// `YYYY-MM-DD` from EXIF DateTimeOriginal when available, else local mtime date.
    pub date: String,
    pub category: FileCategory,
    /// Companion files that always travel with this primary (e.g. `.ori`, `.xmp`, `.dop`).
    pub companions: Vec<PathBuf>,
    /// Optional video metadata sidecars (e.g. DJI `.srt`, Sony `M01.xml`).
    pub video_meta: Vec<PathBuf>,
    pub gps: GpsState,
    #[serde(skip)]
    pub gps_coord: Option<(f64, f64)>,
    #[serde(skip)]
    pub remote: Option<RemoteFileRef>,
    #[serde(skip)]
    pub remote_video_meta: Vec<RemoteFileRef>,
}

#[derive(Serialize, Clone, Debug, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CategorySummary {
    pub count: usize,
    pub bytes: u64,
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct ScanResult {
    /// Monotonic id registered in `IngestThumbs` for `ingestthumb://` URLs.
    pub scan_id: u64,
    pub raw: CategorySummary,
    pub standalone_jpeg: CategorySummary,
    pub paired_jpeg: CategorySummary,
    pub video: CategorySummary,
    pub video_meta: CategorySummary,
    pub ignored_count: usize,
    /// Up to 200 sample ignored file names/rel paths for the collapsible detail list.
    pub ignored_samples: Vec<String>,
    /// Photos and videos that cannot be imported: unsupported format, or not readable.
    pub unsupported_count: usize,
    /// Up to 200 of their paths.
    pub unsupported_samples: Vec<String>,
    pub files: Vec<ScannedFile>,
    /// Per shooting day (ascending) photo counts and GPS gaps; Raw and standalone JPEG/HEIF only.
    pub days: Vec<DaySummary>,
}

/// Checks standard camera/drone card marker directories under `root`.
pub fn is_camera_card(root: &Path) -> Vec<String> {
    let mut markers = Vec::new();
    if root.join("DCIM").is_dir() {
        markers.push("DCIM".to_string());
    }
    if root.join("PRIVATE").join("M4ROOT").is_dir() {
        markers.push("M4ROOT".to_string());
    }
    if root.join("PRIVATE").join("AVCHD").is_dir() {
        markers.push("AVCHD".to_string());
    }
    markers
}

#[cfg(target_os = "macos")]
fn volume_space(path: &Path) -> (u64, u64) {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;

    let Ok(c) = CString::new(path.as_os_str().as_bytes()) else {
        return (0, 0);
    };
    let mut stat: libc::statvfs = unsafe { std::mem::zeroed() };
    let rc = unsafe { libc::statvfs(c.as_ptr(), &mut stat) };
    if rc != 0 {
        return (0, 0);
    }
    let frsize = stat.f_frsize as u64;
    let total = u64::from(stat.f_blocks).saturating_mul(frsize);
    let free = u64::from(stat.f_bavail).saturating_mul(frsize);
    (total, free)
}

#[cfg(target_os = "windows")]
fn volume_space(path: &Path) -> (u64, u64) {
    use std::os::windows::ffi::OsStrExt;

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetDiskFreeSpaceExW(
            lp_directory_name: *const u16,
            lp_free_bytes_available_to_caller: *mut u64,
            lp_total_number_of_bytes: *mut u64,
            lp_total_number_of_free_bytes: *mut u64,
        ) -> i32;
    }

    let wide: Vec<u16> = path.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
    let mut avail = 0u64;
    let mut total = 0u64;
    let mut total_free = 0u64;
    // SAFETY: `wide` is NUL-terminated UTF-16 and all out-pointers are valid aligned `u64`s.
    let ok = unsafe { GetDiskFreeSpaceExW(wide.as_ptr(), &mut avail, &mut total, &mut total_free) };
    if ok == 0 {
        return (0, 0);
    }
    (total, avail)
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn volume_space(_path: &Path) -> (u64, u64) {
    (0, 0)
}

/// Lists mounted removable/external volumes that look like camera or drone cards,
/// plus direct-connected MTP/PTP cameras (GoPro, Osmo Pocket, etc.).
pub fn detect_cards() -> Vec<CardInfo> {
    let mut out = Vec::new();
    for node in folders::roots(false) {
        if node.kind != Some(Kind::Volume) {
            continue;
        }
        let path = Path::new(&node.path);
        let markers = is_camera_card(path);
        if markers.is_empty() {
            continue;
        }
        let (total_bytes, free_bytes) = volume_space(path);
        out.push(CardInfo {
            name: node.name,
            path: node.path,
            total_bytes,
            free_bytes,
            markers,
        });
    }
    for dev in crate::camera_device::list_devices() {
        out.push(CardInfo {
            name: dev.name,
            path: dev.id,
            total_bytes: 0,
            free_bytes: 0,
            markers: vec![dev.transport],
        });
    }
    out
}

/// Computes the target directory for a file with `date` (`YYYY-MM-DD`).
pub fn target_dir_for(root: &Path, date: &str, layout: DateLayout, is_video: bool) -> PathBuf {
    let year = date.get(0..4).unwrap_or("0000");
    let month = date.get(5..7).unwrap_or("00");
    let base = match layout {
        DateLayout::YearDay => root.join(year).join(date),
        DateLayout::YearMonthDay => root.join(year).join(month).join(date),
        DateLayout::YearMonthDd => root.join(year).join(month).join(date.get(8..10).unwrap_or("00")),
        DateLayout::Day => root.join(date),
        DateLayout::Flat => root.to_path_buf(),
    };
    if is_video { base.join("Video") } else { base }
}

fn ext_is(p: &Path, ext: &str) -> bool {
    p.extension().is_some_and(|e| e.eq_ignore_ascii_case(ext))
}

fn is_raw_ext(ext: &str) -> bool {
    RAW_EXTS.contains(&ext)
}

fn mtime_ms(meta: &fs::Metadata) -> u64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_millis() as u64)
}

fn parse_exif_date(taken: &str) -> Option<String> {
    let bytes = taken.as_bytes();
    if bytes.len() < 10 {
        return None;
    }
    let sep_ok = (bytes[4] == b':' || bytes[4] == b'-') && (bytes[7] == b':' || bytes[7] == b'-');
    let digits_ok = bytes[0..4].iter().all(u8::is_ascii_digit)
        && bytes[5..7].iter().all(u8::is_ascii_digit)
        && bytes[8..10].iter().all(u8::is_ascii_digit);
    if !sep_ok || !digits_ok {
        return None;
    }
    let y = &taken[0..4];
    let m = &taken[5..7];
    let d = &taken[8..10];
    if y == "0000" || m == "00" || d == "00" {
        return None;
    }
    Some(format!("{y}-{m}-{d}"))
}

#[cfg(unix)]
fn date_from_unix_secs(secs: i64) -> String {
    let t = secs as libc::time_t;
    let mut tm: libc::tm = unsafe { std::mem::zeroed() };
    let res = unsafe { libc::localtime_r(&t, &mut tm) };
    if res.is_null() {
        return "1970-01-01".to_string();
    }
    format!(
        "{:04}-{:02}-{:02}",
        tm.tm_year + 1900,
        tm.tm_mon + 1,
        tm.tm_mday
    )
}

#[cfg(not(unix))]
fn date_from_unix_secs(secs: i64) -> String {
    let z = secs.div_euclid(86_400) + 719_468;
    let era = z.div_euclid(146_097);
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    format!("{y:04}-{m:02}-{d:02}")
}

fn extract_exif(path: &Path, ext: &str, mtime_ms: u64) -> (String, GpsState, Option<(f64, f64)>) {
    let mut date = None;
    let mut gps = GpsState::Unknown;
    let mut coord = None;
    if (is_raw_ext(ext) || JPEG_EXTS.contains(&ext))
        && let Ok(raw) = bv_preview::RawFile::open(path)
    {
        let info = raw.info();
        date = info.meta.taken.as_deref().and_then(parse_exif_date);
        if matches!(info.format, bv_preview::Format::Tiff | bv_preview::Format::Jpeg) {
            match (info.meta.gps_lat, info.meta.gps_lon) {
                (Some(lat), Some(lon)) => {
                    gps = GpsState::Has;
                    coord = Some((lat, lon));
                }
                _ => gps = GpsState::Missing,
            }
        }
    }
    let date = date.unwrap_or_else(|| date_from_unix_secs((mtime_ms / 1000) as i64));
    (date, gps, coord)
}

/// A card `.xmp` companion carrying GPS makes the photo count as geotagged.
fn companion_xmp_has_gps(companions: &[PathBuf]) -> bool {
    companions.iter().any(|p| {
        p.extension().is_some_and(|e| e.eq_ignore_ascii_case("xmp"))
            && fs::metadata(p).is_ok_and(|m| m.len() <= bv_xmp::MAX_PACKET as u64)
            && fs::read_to_string(p).is_ok_and(|x| bv_xmp::meta::has_gps(&x))
    })
}

fn median(v: &mut [f64]) -> f64 {
    v.sort_by(|a, b| a.total_cmp(b));
    let n = v.len();
    if n % 2 == 1 { v[n / 2] } else { (v[n / 2 - 1] + v[n / 2]) / 2.0 }
}

fn summarize_days(files: &[ScannedFile]) -> Vec<DaySummary> {
    let mut by_day: std::collections::BTreeMap<&str, (DaySummary, Vec<f64>, Vec<f64>)> =
        std::collections::BTreeMap::new();
    for f in files {
        if !matches!(f.category, FileCategory::Raw | FileCategory::StandaloneJpeg) {
            continue;
        }
        let e = by_day.entry(f.date.as_str()).or_insert_with(|| {
            (
                DaySummary {
                    date: f.date.clone(),
                    photos: 0,
                    missing_gps: 0,
                    unknown_gps: 0,
                    suggested: None,
                },
                Vec::new(),
                Vec::new(),
            )
        });
        e.0.photos += 1;
        match f.gps {
            GpsState::Missing => e.0.missing_gps += 1,
            GpsState::Unknown => e.0.unknown_gps += 1,
            GpsState::Has => {}
        }
        if f.gps == GpsState::Has
            && let Some((lat, lon)) = f.gps_coord
        {
            e.1.push(lat);
            e.2.push(lon);
        }
    }
    by_day
        .into_values()
        .map(|(mut d, mut lats, mut lons)| {
            if !lats.is_empty() {
                d.suggested = Some((median(&mut lats), median(&mut lons)));
            }
            d
        })
        .collect()
}

fn push_ignored(res: &mut ScanResult, label: String) {
    res.ignored_count += 1;
    if res.ignored_samples.len() < MAX_IGNORED_SAMPLES {
        res.ignored_samples.push(label);
    }
}

fn push_unsupported(res: &mut ScanResult, label: String) {
    res.unsupported_count += 1;
    if res.unsupported_samples.len() < MAX_IGNORED_SAMPLES {
        res.unsupported_samples.push(label);
    }
}

/// A file no category wants: a photo or video we cannot import, or a camera helper file.
fn push_other(res: &mut ScanResult, ext: &str, label: String) {
    if UNSUPPORTED_EXTS.contains(&ext) {
        push_unsupported(res, label);
    } else {
        push_ignored(res, label);
    }
}

fn file_size(path: &Path) -> u64 {
    fs::metadata(path).map_or(0, |m| m.len())
}

enum CandidateKind {
    Raw,
    Jpeg,
    Heif,
    Video,
}

struct Candidate {
    path: PathBuf,
    dir: PathBuf,
    file_name: String,
    stem_lower: String,
    ext: String,
    size: u64,
    mtime_ms: u64,
    date: String,
    gps: GpsState,
    gps_coord: Option<(f64, f64)>,
    kind: CandidateKind,
    remote: Option<RemoteFileRef>,
}

/// Scans one or more source roots (cards, folders, or direct camera devices) and
/// classifies all files into 6 categories, pairing companion JPEGs across all
/// sources and an optional destination directory.
#[cfg(test)]
pub fn scan_sources(
    sources: &[PathBuf],
    dest_root: Option<&Path>,
    date_layout: DateLayout,
) -> ScanResult {
    scan_sources_result(sources, dest_root, date_layout, false).unwrap_or_default()
}

/// Fallible version of `scan_sources` used by Tauri commands so direct camera
/// device errors (e.g. device busy or disconnected) surface cleanly to the UI.
pub fn scan_sources_result(
    sources: &[PathBuf],
    dest_root: Option<&Path>,
    date_layout: DateLayout,
    force_refresh: bool,
) -> Result<ScanResult, String> {
    let mut res = ScanResult::default();
    let mut candidates: Vec<Candidate> = Vec::new();
    let mut oris: HashMap<(PathBuf, String), PathBuf> = HashMap::new();
    let mut video_metas: HashMap<(PathBuf, String), Vec<PathBuf>> = HashMap::new();
    let mut remote_video_metas: HashMap<(String, String, String), Vec<RemoteFileRef>> =
        HashMap::new();

    for src in sources {
        let src_str = src.to_string_lossy();
        if crate::camera_device::is_device_source(&src_str) {
            let dev_files = crate::camera_device::scan_device(&src_str, force_refresh)?;
            for df in dev_files {
                let rel = if df.rel_dir.is_empty() {
                    df.file_name.clone()
                } else {
                    format!("{}/{}", df.rel_dir, df.file_name)
                };
                let in_ignored_dir = df.rel_dir.split('/').any(|seg| {
                    !seg.is_empty()
                        && (seg.starts_with('.')
                            || IGNORED_DIRS.contains(&seg.to_ascii_lowercase().as_str()))
                });
                if in_ignored_dir || df.file_name.starts_with('.') {
                    push_ignored(&mut res, rel);
                    continue;
                }
                let p = Path::new(&df.file_name);
                let ext = p
                    .extension()
                    .map(|e| e.to_string_lossy().to_ascii_lowercase())
                    .unwrap_or_default();
                let stem_lower = p
                    .file_stem()
                    .map(|s| s.to_string_lossy().to_ascii_lowercase())
                    .unwrap_or_default();

                let rref = RemoteFileRef {
                    device_id: df.device_id.clone(),
                    file_id: df.file_id,
                    file_name: df.file_name.clone(),
                    size: df.size,
                    mtime_ms: df.mtime_ms,
                };

                if ext == "srt" {
                    remote_video_metas
                        .entry((df.device_id, df.rel_dir, stem_lower))
                        .or_default()
                        .push(rref);
                    continue;
                }
                if ext == "xml" {
                    if let Some(clip_stem) = stem_lower.strip_suffix("m01")
                        && !clip_stem.is_empty()
                    {
                        remote_video_metas
                            .entry((df.device_id, df.rel_dir, clip_stem.to_string()))
                            .or_default()
                            .push(rref);
                        continue;
                    }
                    push_ignored(&mut res, rel);
                    continue;
                }

                let kind = if is_raw_ext(&ext) {
                    CandidateKind::Raw
                } else if JPEG_EXTS.contains(&ext.as_str()) {
                    CandidateKind::Jpeg
                } else if HEIF_EXTS.contains(&ext.as_str()) {
                    CandidateKind::Heif
                } else if crate::scanner::VIDEO_EXTENSIONS.contains(&ext.as_str()) {
                    CandidateKind::Video
                } else {
                    push_other(&mut res, &ext, rel);
                    continue;
                };

                let secs = if df.creation_secs > 0 {
                    df.creation_secs
                } else {
                    (df.mtime_ms / 1000) as i64
                };
                let date = date_from_unix_secs(secs);

                candidates.push(Candidate {
                    path: PathBuf::from(&rel),
                    dir: PathBuf::from(&df.rel_dir),
                    file_name: df.file_name,
                    stem_lower,
                    ext,
                    size: df.size,
                    mtime_ms: df.mtime_ms,
                    date,
                    gps: GpsState::Unknown,
                    gps_coord: None,
                    kind,
                    remote: Some(rref),
                });
            }
            continue;
        }
        if !src.is_dir() {
            push_unsupported(&mut res, src_str.into_owned());
            continue;
        }
        let mut it = WalkDir::new(src)
            .max_depth(MAX_WALK_DEPTH)
            .follow_links(false)
            .into_iter();
        while let Some(entry) = it.next() {
            let entry = match entry {
                Ok(entry) => entry,
                Err(e) => {
                    push_unsupported(&mut res, e.to_string());
                    continue;
                }
            };
            if entry.depth() == 0 {
                continue;
            }
            let name = entry.file_name().to_string_lossy();
            let name_lower = name.to_ascii_lowercase();

            if entry.file_type().is_dir() {
                if name.starts_with('.') || IGNORED_DIRS.contains(&name_lower.as_str()) {
                    let rel = entry
                        .path()
                        .strip_prefix(src)
                        .unwrap_or(entry.path())
                        .to_string_lossy()
                        .replace('\\', "/");
                    push_ignored(&mut res, format!("{rel}/"));
                    it.skip_current_dir();
                }
                continue;
            }
            if !entry.file_type().is_file() {
                continue;
            }

            let rel = entry
                .path()
                .strip_prefix(src)
                .unwrap_or(entry.path())
                .to_string_lossy()
                .replace('\\', "/");

            if name.starts_with('.') {
                push_ignored(&mut res, rel);
                continue;
            }

            let path = entry.path().to_path_buf();
            let dir = path.parent().unwrap_or(src).to_path_buf();
            let ext = path
                .extension()
                .map(|e| e.to_string_lossy().to_ascii_lowercase())
                .unwrap_or_default();

            // Sidecars `.xmp` and `.dop` are collected via `staging::sidecars_of` for each primary.
            if ext == "xmp" || ext == "dop" {
                continue;
            }

            let stem_lower = path
                .file_stem()
                .map(|s| s.to_string_lossy().to_ascii_lowercase())
                .unwrap_or_default();

            if ext == "ori" {
                oris.insert((dir, stem_lower), path);
                continue;
            }

            if ext == "srt" {
                video_metas.entry((dir, stem_lower)).or_default().push(path);
                continue;
            }

            if ext == "xml" {
                if let Some(clip_stem) = stem_lower.strip_suffix("m01")
                    && !clip_stem.is_empty() {
                        video_metas
                            .entry((dir, clip_stem.to_string()))
                            .or_default()
                            .push(path);
                        continue;
                    }
                push_ignored(&mut res, rel);
                continue;
            }

            let kind = if is_raw_ext(&ext) {
                CandidateKind::Raw
            } else if JPEG_EXTS.contains(&ext.as_str()) {
                CandidateKind::Jpeg
            } else if HEIF_EXTS.contains(&ext.as_str()) {
                CandidateKind::Heif
            } else if crate::scanner::VIDEO_EXTENSIONS.contains(&ext.as_str()) {
                CandidateKind::Video
            } else {
                push_other(&mut res, &ext, rel);
                continue;
            };

            let Ok(meta) = entry.metadata() else {
                push_unsupported(&mut res, rel);
                continue;
            };
            let size = meta.len();
            let mt = mtime_ms(&meta);
            let (date, gps, gps_coord) = extract_exif(&path, &ext, mt);

            candidates.push(Candidate {
                path,
                dir,
                file_name: name.into_owned(),
                stem_lower,
                ext,
                size,
                mtime_ms: mt,
                date,
                gps,
                gps_coord,
                kind,
                remote: None,
            });
        }
    }

    // Collect RAW (date, stem_lower) across all sources.
    let mut raw_keys: HashSet<(String, String)> = HashSet::new();
    for c in &candidates {
        if matches!(c.kind, CandidateKind::Raw) {
            raw_keys.insert((c.date.clone(), c.stem_lower.clone()));
        }
    }

    // Also check destination date directories for existing RAWs when pairing JPEGs.
    if let Some(dest) = dest_root {
        let jpeg_dates: HashSet<String> = candidates
            .iter()
            .filter(|c| matches!(c.kind, CandidateKind::Jpeg))
            .map(|c| c.date.clone())
            .collect();
        for date in jpeg_dates {
            let dir = target_dir_for(dest, &date, date_layout, false);
            if let Ok(rd) = fs::read_dir(&dir) {
                for entry in rd.flatten() {
                    if !entry.file_type().is_ok_and(|t| t.is_file()) {
                        continue;
                    }
                    let p = entry.path();
                    let ext = p
                        .extension()
                        .map(|e| e.to_string_lossy().to_ascii_lowercase())
                        .unwrap_or_default();
                    if is_raw_ext(&ext)
                        && let Some(stem) = p.file_stem() {
                            raw_keys.insert((
                                date.clone(),
                                stem.to_string_lossy().to_ascii_lowercase(),
                            ));
                        }
                }
            }
        }
    }

    // Attach companions & video_meta and classify every candidate.
    for c in candidates {
        let is_remote = c.remote.is_some();
        let mut companions = if is_remote {
            Vec::new()
        } else {
            staging::sidecars_of(&c.path)
        };
        if !is_remote
            && c.ext == "orf"
            && let Some(ori) = oris.remove(&(c.dir.clone(), c.stem_lower.clone()))
        {
            companions.push(ori);
        }
        companions.sort();

        let (vmeta, remote_vmeta) = if matches!(c.kind, CandidateKind::Video) {
            if let Some(ref rf) = c.remote {
                let rel_dir = c.dir.to_string_lossy().into_owned();
                let mut rv = remote_video_metas
                    .remove(&(rf.device_id.clone(), rel_dir, c.stem_lower.clone()))
                    .unwrap_or_default();
                rv.sort_by(|a, b| a.file_name.cmp(&b.file_name));
                let paths: Vec<PathBuf> = rv.iter().map(|r| PathBuf::from(&r.file_name)).collect();
                (paths, rv)
            } else {
                let mut v = video_metas
                    .remove(&(c.dir.clone(), c.stem_lower.clone()))
                    .unwrap_or_default();
                v.sort();
                (v, Vec::new())
            }
        } else {
            (Vec::new(), Vec::new())
        };

        let comp_bytes: u64 = companions.iter().map(|p| file_size(p)).sum();
        let total_primary = c.size.saturating_add(comp_bytes);

        let category = match c.kind {
            CandidateKind::Raw => {
                res.raw.count += 1;
                res.raw.bytes = res.raw.bytes.saturating_add(total_primary);
                FileCategory::Raw
            }
            CandidateKind::Heif => {
                res.standalone_jpeg.count += 1;
                res.standalone_jpeg.bytes = res.standalone_jpeg.bytes.saturating_add(total_primary);
                FileCategory::StandaloneJpeg
            }
            CandidateKind::Jpeg => {
                if raw_keys.contains(&(c.date.clone(), c.stem_lower.clone())) {
                    res.paired_jpeg.count += 1;
                    res.paired_jpeg.bytes = res.paired_jpeg.bytes.saturating_add(total_primary);
                    FileCategory::PairedJpeg
                } else {
                    res.standalone_jpeg.count += 1;
                    res.standalone_jpeg.bytes =
                        res.standalone_jpeg.bytes.saturating_add(total_primary);
                    FileCategory::StandaloneJpeg
                }
            }
            CandidateKind::Video => {
                res.video.count += 1;
                res.video.bytes = res.video.bytes.saturating_add(total_primary);
                if is_remote {
                    for rv in &remote_vmeta {
                        res.video_meta.count += 1;
                        res.video_meta.bytes = res.video_meta.bytes.saturating_add(rv.size);
                    }
                } else {
                    for vm in &vmeta {
                        res.video_meta.count += 1;
                        res.video_meta.bytes = res.video_meta.bytes.saturating_add(file_size(vm));
                    }
                }
                FileCategory::Video
            }
        };

        res.files.push(ScannedFile {
            path: c.path,
            file_name: c.file_name,
            size: c.size,
            mtime_ms: c.mtime_ms,
            date: c.date,
            category,
            gps: if c.gps != GpsState::Has && !is_remote && companion_xmp_has_gps(&companions) {
                GpsState::Has
            } else {
                c.gps
            },
            gps_coord: c.gps_coord,
            companions,
            video_meta: vmeta,
            remote: c.remote,
            remote_video_meta: remote_vmeta,
        });
    }

    // Any orphan `.ori` without an `.orf` is still a valid RAW file.
    for (_, ori_path) in oris {
        let Ok(meta) = fs::metadata(&ori_path) else {
            push_unsupported(&mut res, ori_path.to_string_lossy().into_owned());
            continue;
        };
        let size = meta.len();
        let mt = mtime_ms(&meta);
        let (date, gps, gps_coord) = extract_exif(&ori_path, "ori", mt);
        let companions = staging::sidecars_of(&ori_path);
        let comp_bytes: u64 = companions.iter().map(|p| file_size(p)).sum();
        res.raw.count += 1;
        res.raw.bytes = res.raw.bytes.saturating_add(size.saturating_add(comp_bytes));
        let file_name = ori_path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        res.files.push(ScannedFile {
            path: ori_path,
            file_name,
            size,
            mtime_ms: mt,
            date,
            category: FileCategory::Raw,
            gps: if gps != GpsState::Has && companion_xmp_has_gps(&companions) {
                GpsState::Has
            } else {
                gps
            },
            gps_coord,
            companions,
            video_meta: Vec::new(),
            remote: None,
            remote_video_meta: Vec::new(),
        });
    }

    // Orphan `.srt` / `M01.xml` with no matching video are counted as ignored.
    for (_, paths) in video_metas {
        for p in paths {
            let name = p
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default();
            push_ignored(&mut res, name);
        }
    }
    for (_, rrefs) in remote_video_metas {
        for r in rrefs {
            push_ignored(&mut res, r.file_name);
        }
    }

    res.files
        .sort_by(|a, b| a.date.cmp(&b.date).then(a.file_name.cmp(&b.file_name)).then(a.path.cmp(&b.path)));
    res.days = summarize_days(&res.files);
    Ok(res)
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct IngestOptions {
    pub dest_root: PathBuf,
    pub backup_root: Option<PathBuf>,
    pub date_layout: DateLayout,
    pub include_raw: bool,
    pub include_standalone_jpeg: bool,
    pub include_paired_jpeg: bool,
    pub include_video: bool,
    pub include_video_meta: bool,
    pub skip_existing: bool,
    pub verify_photos: bool,
    pub verify_videos: bool,
    /// 只核对，不复制：把「已存在」的文件在卡上和目标里的内容各读一遍再比较。
    /// Copies nothing: reads the files already at the destination, there and on the card, and
    /// compares their contents.
    #[serde(default)]
    pub check_only: bool,
    /// 之前导入后在本软件里删掉的，也重新导入。
    /// Import again what was imported before and then deleted in this app.
    #[serde(default)]
    pub reimport_discarded: bool,
    /// Creator/copyright/keywords preset written into every imported photo.
    #[serde(default)]
    pub meta: Option<bv_xmp::meta::MetaUpdate>,
    /// Per-day (`YYYY-MM-DD`) place, applied only to photos without GPS.
    #[serde(default)]
    pub places: HashMap<String, bv_xmp::meta::PlaceUpdate>,
    /// Optional allow-list of `ScannedFile.path` strings selected by the user.
    /// `None` imports every file matching the enabled category switches.
    #[serde(default)]
    pub selected_paths: Option<Vec<String>>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum UnitKind {
    Raw,
    Jpeg,
    Heif,
    Video,
}

#[derive(Clone, Debug)]
pub struct PlannedUnit {
    /// What the ledger keeps once the unit is copied.
    pub entry: Entry,
    pub is_video: bool,
    pub date: String,
    pub gps: GpsState,
    pub kind: UnitKind,
    /// `(src, primary_dst, optional_backup_dst)` for primary + all companions/video_meta.
    pub files: Vec<(SourceRef, PathBuf, Option<PathBuf>)>,
}

/// 因「已存在」而跳过的一个文件 / One file skipped because it is already there.
#[derive(Clone, Debug)]
pub struct SkippedFile {
    pub src: SourceRef,
    pub size: u64,
    pub primary: PathBuf,
    pub backup: Option<PathBuf>,
    /// The copy was changed since (its size differs, e.g. metadata written into it): contents
    /// that do not match are no error, they just prove nothing.
    pub modified: bool,
}

#[derive(Clone, Debug, Default)]
pub struct IngestPlan {
    pub units: Vec<PlannedUnit>,
    pub skipped_existing: usize,
    /// The files counted in `skipped_existing`, with where their copies should be.
    pub skipped: Vec<SkippedFile>,
    /// Imported before, then deleted in this app: not imported again.
    pub discarded: usize,
    /// Photos and videos of a switched-off category (paired JPEGs are counted apart).
    pub excluded: usize,
    /// From the scan: photos and videos that cannot be imported at all.
    pub unsupported: usize,
    /// JPEGs left on the card because their RAW is imported instead.
    pub excluded_paired: usize,
    /// Files matching enabled categories that the user manually unchecked.
    pub unselected: usize,
    pub total_bytes: u64,
}

/// Largest JPEG compared byte-for-byte when deciding "already imported".
const MAX_JPEG_COMPARE: u64 = 200 << 20;

/// Same JPEG apart from its XMP packet (metadata is embedded after the copy).
fn jpeg_same_ignoring_xmp(src: &Path, dst: &Path) -> bool {
    let small = |p: &Path| fs::metadata(p).is_ok_and(|m| m.len() <= MAX_JPEG_COMPARE);
    if !small(src) || !small(dst) {
        return false;
    }
    let (Ok(a), Ok(b)) = (fs::read(src), fs::read(dst)) else { return false };
    match (bv_xmp::without_xmp(&a), bv_xmp::without_xmp(&b)) {
        (Ok(a), Ok(b)) => a == b,
        _ => false,
    }
}

fn is_same_file(src: &SourceRef, src_size: u64, src_mtime_ms: u64, dst: &Path) -> bool {
    let Ok(meta) = fs::metadata(dst) else { return false };
    if !meta.is_file() || mtime_ms(&meta).abs_diff(src_mtime_ms) > 2_000 {
        return false;
    }
    if meta.len() == src_size {
        return true;
    }
    // JPEGs get metadata embedded after the copy, which changes their size:
    // equal once the XMP segment is ignored (local sources only).
    if let SourceRef::Local(local_src) = src {
        (ext_is(dst, "jpg") || ext_is(dst, "jpeg")) && jpeg_same_ignoring_xmp(local_src, dst)
    } else {
        false
    }
}

/// 整理后的照片离日期文件夹最多这么深（鸟种 / 星级 / 连拍组 / 文件）。
/// How deep culling puts a photo below its day folder (species / stars / burst / file).
const ORGANIZED_DEPTH: usize = 4;

/// 日期文件夹及其子文件夹里的文件，按小写文件名索引；每个文件夹只列一次。
/// The files in a day folder and below, by lower-case name; every folder is listed once.
#[derive(Default)]
struct DayFiles(HashMap<PathBuf, HashMap<String, Vec<PathBuf>>>);

impl DayFiles {
    fn of(&mut self, day: &Path) -> &HashMap<String, Vec<PathBuf>> {
        self.0.entry(day.to_path_buf()).or_insert_with(|| {
            let mut out: HashMap<String, Vec<PathBuf>> = HashMap::new();
            let walk = walkdir::WalkDir::new(day).max_depth(ORGANIZED_DEPTH).sort_by_file_name();
            // `.superpicky` holds previews of the same names, not photos.
            let visible = |e: &walkdir::DirEntry| e.depth() == 0 || !e.file_name().to_string_lossy().starts_with('.');
            for e in walk.into_iter().filter_entry(visible).flatten() {
                if e.file_type().is_file() {
                    out.entry(e.file_name().to_string_lossy().to_lowercase()).or_default().push(e.into_path());
                }
            }
            out
        })
    }

    fn named(&mut self, day: &Path, name: &str) -> &[PathBuf] {
        self.of(day).get(&name.to_lowercase()).map_or(&[], Vec::as_slice)
    }
}

/// 卡上的文件以前导入过没有 / What became of a card file that was imported before.
enum Before {
    /// 还在，现在的位置 / Still there, at this place.
    At(PathBuf),
    /// 用户在本软件里删掉了 / Deleted by the user in this app.
    Discarded,
}

/// 目标位置没有时再找一遍：先看日期文件夹里有没有被整理走的同一个文件，再问台账。
/// 台账说导入过、但哪里都找不到的，当作没导入过。
///
/// Looks further when the destination itself has no such file: first for the same file moved
/// within its day folder, then in the ledger. What the ledger knows but nobody can find counts
/// as not imported.
fn imported_before(
    f: &ScannedFile,
    src: &SourceRef,
    day: &Path,
    dest_root: &Path,
    files: &mut DayFiles,
    ledger: Option<&Ledger>,
) -> Option<Before> {
    let same = |p: &&PathBuf| is_same_file(src, f.size, f.mtime_ms, p);
    if let Some(p) = files.named(day, &f.file_name).iter().find(same) {
        return Some(Before::At(p.clone()));
    }
    // Sorting videos by species renames them, but leaves the file as it is.
    if f.category == FileCategory::Video {
        let ext = Path::new(&f.file_name).extension().unwrap_or_default();
        let hit = files.of(day).values().flatten().filter(|p| p.extension().is_some_and(|e| e.eq_ignore_ascii_case(ext))).find(same);
        if let Some(p) = hit {
            return Some(Before::At(p.clone()));
        }
    }
    let known = ledger?.find(dest_root, &f.file_name, f.size, f.mtime_ms);
    for k in &known {
        if let Some(p) = files.named(&k.day_dir, &k.stored).first() {
            return Some(Before::At(p.clone()));
        }
    }
    known.iter().any(|k| k.discarded).then_some(Before::Discarded)
}

fn suffixed_name(primary_name: &str, file_name: &str, suffix: Option<u32>) -> String {
    let Some(k) = suffix else {
        return file_name.to_string();
    };
    let p_stem = Path::new(primary_name)
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| primary_name.to_string());
    let p_ext = Path::new(primary_name)
        .extension()
        .map(|e| e.to_string_lossy().into_owned());

    // Primary itself
    if file_name.eq_ignore_ascii_case(primary_name) {
        return match p_ext {
            Some(e) => format!("{p_stem}-{k}.{e}"),
            None => format!("{p_stem}-{k}"),
        };
    }

    // DxO `.dop`: `<primary_name>.dop` -> `<p_stem>-<k>.<p_ext>.dop`
    if file_name.len() > primary_name.len()
        && file_name[..primary_name.len()].eq_ignore_ascii_case(primary_name)
    {
        let tail = &file_name[primary_name.len()..];
        let new_primary = match p_ext {
            Some(e) => format!("{p_stem}-{k}.{e}"),
            None => format!("{p_stem}-{k}"),
        };
        return format!("{new_primary}{tail}");
    }

    // Sony `M01.xml` or any `<p_stem><tail>` (e.g. `.xmp`, `.ori`, `.srt`, `M01.XML`)
    if file_name.len() >= p_stem.len()
        && file_name[..p_stem.len()].eq_ignore_ascii_case(&p_stem)
    {
        let tail = &file_name[p_stem.len()..];
        return format!("{p_stem}-{k}{tail}");
    }

    // Fallback: insert `-k` before extension
    match (
        Path::new(file_name).file_stem().map(|s| s.to_string_lossy()),
        Path::new(file_name).extension().map(|e| e.to_string_lossy()),
    ) {
        (Some(s), Some(e)) => format!("{s}-{k}.{e}"),
        _ => format!("{file_name}-{k}"),
    }
}

/// Plans all copy units for `scan` according to `opts`, applying date-template
/// routing, `<date>/Video/` splitting, size+mtime (±2s) deduplication, and
/// `-2` collision suffixes across both primary and backup destinations.
///
/// Paired RAW + JPEG shots sharing `(date, stem)` are planned as a single
/// collision group so both receive the same `-k` suffix when either collides.
pub fn plan_ingest(scan: &ScanResult, opts: &IngestOptions, ledger: Option<&Ledger>) -> IngestPlan {
    let mut plan = IngestPlan { unsupported: scan.unsupported_count, ..Default::default() };
    let mut reserved_primary: HashMap<PathBuf, (u64, u64)> = HashMap::new();
    let mut reserved_all: HashSet<PathBuf> = HashSet::new();
    let mut day_files = DayFiles::default();
    let allow: Option<HashSet<&str>> = opts
        .selected_paths
        .as_ref()
        .map(|paths| paths.iter().map(String::as_str).collect());

    // First filter included files and group Raw + PairedJpeg by (date, stem_lower)
    // while preserving original scan order.
    let mut groups: Vec<Vec<&ScannedFile>> = Vec::new();
    let mut pair_group_idx: HashMap<(String, String), usize> = HashMap::new();

    for f in &scan.files {
        let include = match f.category {
            FileCategory::Raw => opts.include_raw,
            FileCategory::StandaloneJpeg => opts.include_standalone_jpeg,
            FileCategory::PairedJpeg => opts.include_paired_jpeg,
            FileCategory::Video => opts.include_video,
            FileCategory::MetaSidecar | FileCategory::Ignored => false,
        };
        if !include {
            match f.category {
                FileCategory::Raw | FileCategory::StandaloneJpeg | FileCategory::Video => plan.excluded += 1,
                FileCategory::PairedJpeg => plan.excluded_paired += 1,
                FileCategory::MetaSidecar | FileCategory::Ignored => {}
            }
            continue;
        }
        if let Some(ref set) = allow
            && !set.contains(f.path.to_string_lossy().as_ref())
        {
            plan.unselected += 1;
            continue;
        }

        if matches!(f.category, FileCategory::Raw | FileCategory::PairedJpeg) {
            let stem_lower = Path::new(&f.file_name)
                .file_stem()
                .map(|s| s.to_string_lossy().to_ascii_lowercase())
                .unwrap_or_default();
            let key = (f.date.clone(), stem_lower);
            // Pair a RAW with its PairedJpeg into one collision group, but never merge
            // a duplicate filename (e.g. second card's backup slot copy) into the same
            // group so cross-card dedupe and collision numbering still see the first copy.
            let attach_to = pair_group_idx.get(&key).copied().filter(|&gidx| {
                !groups[gidx]
                    .iter()
                    .any(|existing| existing.file_name.eq_ignore_ascii_case(&f.file_name))
            });
            if let Some(gidx) = attach_to {
                groups[gidx].push(f);
            } else {
                let gidx = groups.len();
                pair_group_idx.insert(key, gidx);
                groups.push(vec![f]);
            }
        } else {
            groups.push(vec![f]);
        }
    }

    for group in groups {
        // Prepare active (non-skipped) members in this group.
        struct Member<'a> {
            f: &'a ScannedFile,
            is_video: bool,
            primary_dir: PathBuf,
            day_dir: PathBuf,
            backup_dir: Option<PathBuf>,
            src_list: Vec<(SourceRef, String, u64)>,
            sidecar_kind: bool,
        }

        let mut members: Vec<Member<'_>> = Vec::with_capacity(group.len());
        for f in group {
            let is_video = f.category == FileCategory::Video;
            let primary_dir = target_dir_for(&opts.dest_root, &f.date, opts.date_layout, is_video);
            let day_dir = target_dir_for(&opts.dest_root, &f.date, opts.date_layout, false);
            let backup_dir = opts
                .backup_root
                .as_ref()
                .map(|b| target_dir_for(b, &f.date, opts.date_layout, is_video));

            let base_dst = primary_dir.join(&f.file_name);

            let primary_src = match &f.remote {
                Some(rf) => SourceRef::Remote(rf.clone()),
                None => SourceRef::Local(f.path.clone()),
            };

            // Dedupe against the existing destination file, an identical file from another card
            // (backup slot), or a copy that was moved, changed or deleted since.
            let before = if !opts.skip_existing {
                None
            } else if is_same_file(&primary_src, f.size, f.mtime_ms, &base_dst)
                || reserved_primary.get(&base_dst).is_some_and(|&(prev_size, prev_mtime)| {
                    prev_size == f.size && prev_mtime.abs_diff(f.mtime_ms) <= 2_000
                })
            {
                Some(Before::At(base_dst))
            } else {
                imported_before(f, &primary_src, &day_dir, &opts.dest_root, &mut day_files, ledger)
            };
            match before {
                Some(Before::Discarded) if !opts.reimport_discarded => {
                    plan.discarded += 1;
                    continue;
                }
                Some(Before::At(copy)) => {
                    plan.skipped_existing += 1;
                    let copy_dir = copy.parent().unwrap_or(&primary_dir).to_path_buf();
                    // The high-resolution `.ori` beside an ORF is a photo of its own: check it too.
                    for ori in f.companions.iter().filter(|c| ext_is(c, "ori")) {
                        let name = ori.file_name().unwrap_or_default();
                        plan.skipped.push(SkippedFile {
                            src: SourceRef::Local(ori.clone()),
                            size: file_size(ori),
                            primary: copy_dir.join(name),
                            backup: backup_dir.as_ref().map(|b| b.join(name)),
                            modified: false,
                        });
                    }
                    plan.skipped.push(SkippedFile {
                        src: primary_src,
                        size: f.size,
                        // Stored as `-2` it has that name in the backup as well.
                        backup: backup_dir.map(|b| {
                            let stored = copy.file_name().map(|n| b.join(n)).filter(|p| p.is_file());
                            stored.unwrap_or_else(|| b.join(&f.file_name))
                        }),
                        modified: fs::metadata(&copy).is_ok_and(|m| m.len() != f.size),
                        primary: copy,
                    });
                    continue;
                }
                _ => {}
            }

            // Gather all source files in this unit: primary + companions + optional video_meta.
            let mut src_list: Vec<(SourceRef, String, u64)> = Vec::new();
            src_list.push((primary_src, f.file_name.clone(), f.size));
            for comp in &f.companions {
                if let Some(name) = comp.file_name() {
                    src_list.push((
                        SourceRef::Local(comp.clone()),
                        name.to_string_lossy().into_owned(),
                        file_size(comp),
                    ));
                }
            }
            if is_video && opts.include_video_meta {
                if f.remote.is_some() {
                    for rv in &f.remote_video_meta {
                        src_list.push((SourceRef::Remote(rv.clone()), rv.file_name.clone(), rv.size));
                    }
                } else {
                    for vm in &f.video_meta {
                        if let Some(name) = vm.file_name() {
                            src_list.push((
                                SourceRef::Local(vm.clone()),
                                name.to_string_lossy().into_owned(),
                                file_size(vm),
                            ));
                        }
                    }
                }
            }

            let sidecar_kind = !is_video
                && !ext_is(Path::new(&f.file_name), "jpg")
                && !ext_is(Path::new(&f.file_name), "jpeg");

            members.push(Member {
                f,
                is_video,
                primary_dir,
                day_dir,
                backup_dir,
                src_list,
                sidecar_kind,
            });
        }

        if members.is_empty() {
            continue;
        }

        // Choose None (original name) or smallest k >= 2 such that NO file across the entire
        // group (RAW + PairedJpeg + companions) collides.
        let mut collides = |suffix: Option<u32>, reserved: &HashSet<PathBuf>| -> bool {
            members.iter().any(|m| {
                // Another photo of that name was moved into a subfolder. Culling results are kept
                // by name, so taking it again would leave this photo without any.
                let stored = suffixed_name(&m.f.file_name, &m.f.file_name, suffix);
                if opts.skip_existing && !m.is_video && !day_files.named(&m.day_dir, &stored).is_empty() {
                    return true;
                }
                if m.sidecar_kind {
                    let target = suffixed_name(&m.f.file_name, &m.f.file_name, suffix);
                    let xmp_name = Path::new(&target).with_extension("xmp");
                    let own = m.src_list.iter().any(|(_, n, _)| {
                        suffixed_name(&m.f.file_name, n, suffix)
                            .eq_ignore_ascii_case(&xmp_name.to_string_lossy())
                    });
                    if !own
                        && (m.primary_dir.join(&xmp_name).exists()
                            || m.backup_dir.as_ref().is_some_and(|b| b.join(&xmp_name).exists()))
                    {
                        return true;
                    }
                }
                m.src_list.iter().any(|(_, fname, _)| {
                    let target_name = suffixed_name(&m.f.file_name, fname, suffix);
                    let p_dst = m.primary_dir.join(&target_name);
                    if p_dst.exists() || reserved.contains(&p_dst) {
                        return true;
                    }
                    if let Some(ref b_dir) = m.backup_dir {
                        let b_dst = b_dir.join(&target_name);
                        if b_dst.exists() || reserved.contains(&b_dst) {
                            return true;
                        }
                    }
                    false
                })
            })
        };

        let mut chosen: Option<u32> = None;
        if collides(None, &reserved_all) {
            let mut k = 2u32;
            while collides(Some(k), &reserved_all) && k < 10_000 {
                k += 1;
            }
            chosen = Some(k);
        }

        for m in members {
            let mut unit_files = Vec::with_capacity(m.src_list.len());
            let mut unit_bytes = 0u64;
            for (idx, (src, fname, sz)) in m.src_list.into_iter().enumerate() {
                let target_name = suffixed_name(&m.f.file_name, &fname, chosen);
                let p_dst = m.primary_dir.join(&target_name);
                let b_dst = m.backup_dir.as_ref().map(|b| b.join(&target_name));
                if idx == 0 {
                    reserved_primary.insert(p_dst.clone(), (m.f.size, m.f.mtime_ms));
                }
                reserved_all.insert(p_dst.clone());
                if let Some(ref bd) = b_dst {
                    reserved_all.insert(bd.clone());
                }
                unit_bytes = unit_bytes.saturating_add(sz);
                unit_files.push((src, p_dst, b_dst));
            }

            plan.total_bytes = plan.total_bytes.saturating_add(unit_bytes);
            let primary_ext = Path::new(&m.f.file_name)
                .extension()
                .map(|e| e.to_string_lossy().to_ascii_lowercase())
                .unwrap_or_default();
            let kind = if m.is_video {
                UnitKind::Video
            } else if HEIF_EXTS.contains(&primary_ext.as_str()) {
                UnitKind::Heif
            } else if JPEG_EXTS.contains(&primary_ext.as_str()) {
                UnitKind::Jpeg
            } else {
                UnitKind::Raw
            };
            plan.units.push(PlannedUnit {
                entry: Entry {
                    dest_root: opts.dest_root.clone(),
                    day_dir: m.day_dir,
                    name: m.f.file_name.clone(),
                    size: m.f.size,
                    mtime_ms: m.f.mtime_ms,
                    stored: suffixed_name(&m.f.file_name, &m.f.file_name, chosen),
                },
                is_video: m.is_video,
                date: m.f.date.clone(),
                gps: m.f.gps,
                kind,
                files: unit_files,
            });
        }
    }

    plan
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct IngestProgress {
    pub files_done: usize,
    pub files_total: usize,
    pub bytes_done: u64,
    pub bytes_total: u64,
    pub current_file: String,
    pub phase: String, // "copying" | "verifying"
    pub mbps: f64,
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct IngestReport {
    pub imported: usize,
    pub skipped_existing: usize,
    pub verified_files: usize,
    /// Files copied without a read-back check (e.g. videos with "verify videos" off).
    /// Any of these keeps `verified_safe_to_format` false.
    pub unverified_files: usize,
    /// Skipped files whose contents were not compared; keeps `verified_safe_to_format` false.
    pub skipped_unverified: usize,
    /// Imported before and then deleted by the user in this app. Their choice, so the card may
    /// still be formatted, but say so.
    pub discarded: usize,
    /// Photos and videos of a switched-off category, still only on the card; same effect.
    pub excluded: usize,
    /// Files the user unchecked one by one; same effect.
    pub unselected: usize,
    /// Photos and videos of an unsupported format, or not readable; same effect.
    pub unsupported: usize,
    /// Paired JPEGs not imported. Their RAW is, so the card may be formatted, but say so.
    pub excluded_paired: usize,
    pub failed: Vec<(String, String)>,
    pub cancelled: bool,
    pub verified_safe_to_format: bool,
    pub dest_root: String,
    /// 本次真正写入过照片的日期文件夹，不含 `Video` / Day folders that got a photo in this run.
    pub photo_dirs: Vec<String>,
    /// Photos whose primary-root metadata write succeeded.
    pub meta_written: usize,
    pub meta_failed: Vec<(String, String)>,
    pub gps_written: usize,
    /// Units with unknown GPS state for a day that has a place set.
    pub gps_unknown: usize,
}

const COPY_BUF_LEN: usize = 1 << 20; // 1 MiB
const SPACE_HEADROOM: u64 = 256 << 20; // 256 MiB
static TMP_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// Checks that primary (and optional backup) destination volumes have enough
/// free space for `plan.total_bytes + 256 MiB`.
pub fn check_space(plan: &IngestPlan, opts: &IngestOptions) -> Result<(), String> {
    let need = plan.total_bytes.saturating_add(SPACE_HEADROOM);
    if let Ok(avail) = staging::free_bytes(&opts.dest_root)
        && avail < need {
            return Err(format!("noSpace:primary:{need}:{avail}"));
        }
    if let Some(ref backup) = opts.backup_root
        && let Ok(avail) = staging::free_bytes(backup)
            && avail < need {
                return Err(format!("noSpace:backup:{need}:{avail}"));
            }
    Ok(())
}

pub(crate) fn temp_sibling_for(dst: &Path) -> io::Result<PathBuf> {
    let parent = dst
        .parent()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "destination has no parent"))?;
    fs::create_dir_all(parent)?;
    let name = dst
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "file".to_string());
    let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    Ok(parent.join(format!(".bv-tmp-{name}-{}-{seq}", std::process::id())))
}

/// Reads `src` once (from local filesystem or direct camera device), writing
/// simultaneously to `primary_dst` and optional `backup_dst` via `.bv-tmp-*`
/// siblings while computing a streaming `xxh3` hash. Flushes, `sync_all`s,
/// restores `mtime`, checks byte count, and atomically renames into place.
fn copy_source_dual_write(
    src: &SourceRef,
    primary_dst: &Path,
    backup_dst: Option<&Path>,
    cancel: &AtomicBool,
    on_chunk: &mut dyn FnMut(u64),
) -> io::Result<u64> {
    let (expected_size, src_mtime) = match src {
        SourceRef::Local(p) => {
            let meta = fs::metadata(p)?;
            (meta.len(), meta.modified().ok())
        }
        SourceRef::Remote(rf) => {
            let mt = if rf.mtime_ms > 0 {
                Some(UNIX_EPOCH + std::time::Duration::from_millis(rf.mtime_ms))
            } else {
                None
            };
            (rf.size, mt)
        }
    };

    let primary_tmp = temp_sibling_for(primary_dst)?;
    let backup_tmp = match backup_dst {
        Some(bd) => Some(temp_sibling_for(bd)?),
        None => None,
    };

    let res = (|| -> io::Result<u64> {
        let mut hasher = xxhash_rust::xxh3::Xxh3::new();
        let mut written = 0u64;

        match src {
            SourceRef::Local(local_path) => {
                let mut reader = File::open(local_path)?;
                let mut primary_file = File::create(&primary_tmp)?;
                let mut backup_file = match backup_tmp.as_ref() {
                    Some(bt) => Some(File::create(bt)?),
                    None => None,
                };

                let mut buf = vec![0u8; COPY_BUF_LEN];
                loop {
                    if cancel.load(Ordering::Relaxed) {
                        return Err(io::Error::new(io::ErrorKind::Interrupted, "cancelled"));
                    }
                    let n = reader.read(&mut buf)?;
                    if n == 0 {
                        break;
                    }
                    let chunk = &buf[..n];
                    hasher.update(chunk);
                    primary_file.write_all(chunk)?;
                    if let Some(bf) = backup_file.as_mut() {
                        bf.write_all(chunk)?;
                    }
                    written = written.saturating_add(n as u64);
                    on_chunk(n as u64);
                }

                if written != expected_size {
                    return Err(io::Error::new(
                        io::ErrorKind::UnexpectedEof,
                        format!("short copy: expected {expected_size} bytes, wrote {written}"),
                    ));
                }

                primary_file.flush()?;
                primary_file.sync_all()?;
                if let Some(mt) = src_mtime {
                    let _ = primary_file.set_modified(mt);
                }
                drop(primary_file);

                if let Some(mut bf) = backup_file {
                    bf.flush()?;
                    bf.sync_all()?;
                    if let Some(mt) = src_mtime {
                        let _ = bf.set_modified(mt);
                    }
                    drop(bf);
                }
            }
            SourceRef::Remote(rf) => {
                let mut primary_file = File::create(&primary_tmp)?;
                let mut backup_file = match backup_tmp.as_ref() {
                    Some(bt) => Some(File::create(bt)?),
                    None => None,
                };

                let stream_res = crate::camera_device::read_file_stream(
                    &rf.device_id,
                    &rf.file_id,
                    expected_size,
                    cancel,
                    &mut |chunk| {
                        hasher.update(chunk);
                        primary_file.write_all(chunk)?;
                        if let Some(bf) = backup_file.as_mut() {
                            bf.write_all(chunk)?;
                        }
                        written = written.saturating_add(chunk.len() as u64);
                        on_chunk(chunk.len() as u64);
                        Ok(())
                    },
                );

                match stream_res {
                    Ok(()) => {
                        if written != expected_size {
                            return Err(io::Error::new(
                                io::ErrorKind::UnexpectedEof,
                                format!(
                                    "short copy: expected {expected_size} bytes, wrote {written}"
                                ),
                            ));
                        }
                        primary_file.flush()?;
                        primary_file.sync_all()?;
                        if let Some(mt) = src_mtime {
                            let _ = primary_file.set_modified(mt);
                        }
                        drop(primary_file);

                        if let Some(mut bf) = backup_file {
                            bf.flush()?;
                            bf.sync_all()?;
                            if let Some(mt) = src_mtime {
                                let _ = bf.set_modified(mt);
                            }
                            drop(bf);
                        }
                    }
                    Err(e) if e.kind() == io::ErrorKind::Unsupported && written == 0 => {
                        // Firmware does not support partial reads; fall back to full
                        // download directly into the destination temp sibling.
                        drop(primary_file);
                        let _ = fs::remove_file(&primary_tmp);

                        let tmp_dir = primary_tmp.parent().ok_or_else(|| {
                            io::Error::new(io::ErrorKind::InvalidInput, "temp path has no parent")
                        })?;
                        let tmp_name = primary_tmp
                            .file_name()
                            .map(|n| n.to_string_lossy().into_owned())
                            .unwrap_or_else(|| rf.file_name.clone());

                        crate::camera_device::download_file_to(
                            &rf.device_id,
                            &rf.file_id,
                            tmp_dir,
                            &tmp_name,
                            cancel,
                        )?;

                        // Hash the downloaded file and mirror to backup_tmp in a single pass.
                        let mut reader = File::open(&primary_tmp)?;
                        let mut buf = vec![0u8; COPY_BUF_LEN];
                        loop {
                            if cancel.load(Ordering::Relaxed) {
                                return Err(io::Error::new(
                                    io::ErrorKind::Interrupted,
                                    "cancelled",
                                ));
                            }
                            let n = reader.read(&mut buf)?;
                            if n == 0 {
                                break;
                            }
                            let chunk = &buf[..n];
                            hasher.update(chunk);
                            if let Some(bf) = backup_file.as_mut() {
                                bf.write_all(chunk)?;
                            }
                            written = written.saturating_add(n as u64);
                            on_chunk(n as u64);
                        }
                        if expected_size > 0 && written != expected_size {
                            return Err(io::Error::new(
                                io::ErrorKind::UnexpectedEof,
                                format!(
                                    "short download: expected {expected_size} bytes, got {written}"
                                ),
                            ));
                        }
                        if let Some(mt) = src_mtime {
                            let _ = reader.set_modified(mt);
                        }
                        let _ = reader.sync_all();
                        drop(reader);

                        if let Some(mut bf) = backup_file {
                            bf.flush()?;
                            bf.sync_all()?;
                            if let Some(mt) = src_mtime {
                                let _ = bf.set_modified(mt);
                            }
                            drop(bf);
                        }
                    }
                    Err(e) => return Err(e),
                }
            }
        }

        if primary_dst.exists() {
            return Err(io::Error::new(
                io::ErrorKind::AlreadyExists,
                format!("destination already exists: {}", primary_dst.display()),
            ));
        }
        fs::rename(&primary_tmp, primary_dst)?;
        if let (Some(bt), Some(bd)) = (backup_tmp.as_ref(), backup_dst) {
            if bd.exists() {
                let _ = fs::remove_file(primary_dst);
                return Err(io::Error::new(
                    io::ErrorKind::AlreadyExists,
                    format!("backup destination already exists: {}", bd.display()),
                ));
            }
            if let Err(e) = fs::rename(bt, bd) {
                let _ = fs::remove_file(primary_dst);
                return Err(e);
            }
        }
        Ok(hasher.digest())
    })();

    if res.is_err() {
        let _ = fs::remove_file(&primary_tmp);
        if let Some(ref bt) = backup_tmp {
            let _ = fs::remove_file(bt);
        }
    }
    res
}

/// Streaming `xxh3` of a local file, read past the OS cache where possible.
fn hash_file(path: &Path, cancel: &AtomicBool, on_chunk: &mut dyn FnMut(u64)) -> io::Result<u64> {
    let mut reader = crate::uncached::open_uncached(path)?;
    let mut buf = vec![0u8; COPY_BUF_LEN];
    let mut hasher = xxhash_rust::xxh3::Xxh3::new();
    loop {
        if cancel.load(Ordering::Relaxed) {
            return Err(io::Error::new(io::ErrorKind::Interrupted, "cancelled"));
        }
        let n = reader.read(&mut buf)?;
        if n == 0 {
            return Ok(hasher.digest());
        }
        hasher.update(&buf[..n]);
        on_chunk(n as u64);
    }
}

/// Reads back `path` and verifies its streaming `xxh3` 64-bit digest equals `expected_hash`.
pub fn verify_file_xxh3(path: &Path, expected_hash: u64, cancel: &AtomicBool) -> io::Result<()> {
    let got = hash_file(path, cancel, &mut |_| {})?;
    if got != expected_hash {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!("xxh3 mismatch: expected {expected_hash:#018x}, got {got:#018x}"),
        ));
    }
    Ok(())
}

/// 核对一个跳过的文件：读卡上的内容，与主目标、备份逐一比较；只读，不改也不删。
/// JPEG 导入时会写入署名等元数据，所以比较时不计 XMP。
///
/// Compares a skipped file on the card with its copies. Read-only: a bad copy was there before
/// this import and is only reported. JPEGs are equal apart from the XMP embedded on import.
fn verify_skipped_file(f: &SkippedFile, cancel: &AtomicBool, on_chunk: &mut dyn FnMut(u64)) -> io::Result<()> {
    let hash = match &f.src {
        SourceRef::Local(p) => hash_file(p, cancel, on_chunk)?,
        SourceRef::Remote(rf) => {
            let mut hasher = xxhash_rust::xxh3::Xxh3::new();
            let mut read = 0u64;
            crate::camera_device::read_file_stream(&rf.device_id, &rf.file_id, rf.size, cancel, &mut |chunk| {
                hasher.update(chunk);
                read += chunk.len() as u64;
                on_chunk(chunk.len() as u64);
                Ok(())
            })?;
            if read != rf.size {
                return Err(io::Error::new(
                    io::ErrorKind::UnexpectedEof,
                    format!("short read: expected {} bytes, got {read}", rf.size),
                ));
            }
            hasher.digest()
        }
    };
    for dst in std::iter::once(&f.primary).chain(&f.backup) {
        let res = verify_file_xxh3(dst, hash, cancel);
        if let Err(e) = res {
            let same_jpeg = e.kind() == io::ErrorKind::InvalidData
                && (ext_is(dst, "jpg") || ext_is(dst, "jpeg"))
                && matches!(&f.src, SourceRef::Local(src) if jpeg_same_ignoring_xmp(src, dst));
            if !same_jpeg {
                return Err(io::Error::new(e.kind(), format!("{}: {e}", dst.display())));
            }
        }
    }
    Ok(())
}

/// Writes the metadata preset / day place into the destination copies of one
/// fully copied and verified unit. Failures are recorded, never fatal.
fn write_unit_meta(unit: &PlannedUnit, opts: &IngestOptions, report: &mut IngestReport) {
    if unit.kind == UnitKind::Video || unit.files.is_empty() {
        return;
    }
    let day_place = opts.places.get(&unit.date);
    let place = if unit.gps == GpsState::Missing { day_place } else { None };
    let meta = opts.meta.as_ref().map(|m| m.with_year(unit.date.get(..4).unwrap_or("")));
    if unit.gps == GpsState::Unknown && day_place.is_some() {
        report.gps_unknown += 1;
    }
    if meta.is_none() && place.is_none() {
        return;
    }
    for (i, (_, primary_dst, backup_dst)) in unit.files.iter().enumerate() {
        let is_jpeg = ext_is(primary_dst, "jpg") || ext_is(primary_dst, "jpeg");
        let use_embed = if i == 0 { unit.kind == UnitKind::Jpeg } else { is_jpeg };
        let use_sidecar = i == 0 && matches!(unit.kind, UnitKind::Raw | UnitKind::Heif);
        if !use_embed && !use_sidecar {
            continue;
        }
        for (is_backup, dst) in std::iter::once((false, primary_dst))
            .chain(backup_dst.iter().map(|b| (true, b)))
        {
            let res = if use_embed {
                crate::ingest_meta::embed_jpeg(dst, meta.as_ref(), place)
            } else {
                crate::ingest_meta::write_sidecar(dst, meta.as_ref(), place)
            };
            match res {
                Ok(gps) => {
                    // Count photos, not files: only the unit's own primary-root write.
                    if i == 0 && !is_backup {
                        report.meta_written += 1;
                        if gps {
                            report.gps_written += 1;
                        }
                    }
                }
                Err(e) => {
                    let name = dst.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
                    report.meta_failed.push((name, e.to_string()));
                }
            }
        }
    }
}

/// Executes `plan`, emitting progress updates and returning an `IngestReport`.
pub fn run_ingest(
    plan: &IngestPlan,
    opts: &IngestOptions,
    ledger: Option<&Ledger>,
    cancel: &AtomicBool,
    progress: &mut dyn FnMut(IngestProgress),
) -> IngestReport {
    let to_copy: usize = plan.units.iter().map(|u| u.files.len()).sum();
    let (units, files_total, bytes_total) = if opts.check_only {
        (&[][..], plan.skipped.len(), plan.skipped.iter().map(|f| f.size).sum())
    } else {
        (&plan.units[..], to_copy, plan.total_bytes)
    };
    let started = Instant::now();

    let mut report = IngestReport {
        skipped_existing: plan.skipped_existing,
        skipped_unverified: plan.skipped.len(),
        discarded: plan.discarded,
        excluded: plan.excluded,
        unselected: plan.unselected,
        unsupported: plan.unsupported,
        excluded_paired: plan.excluded_paired,
        dest_root: opts.dest_root.to_string_lossy().into_owned(),
        ..Default::default()
    };

    let mut files_done = 0usize;
    let mut bytes_done = 0u64;
    let mut all_required_verified = true;
    let mut photo_dirs = std::collections::BTreeSet::new();

    let calc_mbps = |done: u64| -> f64 {
        let secs = started.elapsed().as_secs_f64();
        if secs > 0.001 {
            (done as f64 / (1024.0 * 1024.0)) / secs
        } else {
            0.0
        }
    };

    'units: for unit in units {
        if cancel.load(Ordering::Relaxed) {
            report.cancelled = true;
            break;
        }
        let should_verify =
            (!unit.is_video && opts.verify_photos) || (unit.is_video && opts.verify_videos);
        let mut unit_ok = true;
        let mut got_file = false;

        for (src, primary_dst, backup_dst) in &unit.files {
            if cancel.load(Ordering::Relaxed) {
                report.cancelled = true;
                break 'units;
            }
            let current_file = src.file_name();

            progress(IngestProgress {
                files_done,
                files_total,
                bytes_done,
                bytes_total,
                current_file: current_file.clone(),
                phase: "copying".to_string(),
                mbps: calc_mbps(bytes_done),
            });

            let copy_res = copy_source_dual_write(
                src,
                primary_dst,
                backup_dst.as_deref(),
                cancel,
                &mut |delta| {
                    bytes_done = bytes_done.saturating_add(delta);
                    progress(IngestProgress {
                        files_done,
                        files_total,
                        bytes_done,
                        bytes_total,
                        current_file: current_file.clone(),
                        phase: "copying".to_string(),
                        mbps: calc_mbps(bytes_done),
                    });
                },
            );

            let src_hash = match copy_res {
                Ok(h) => h,
                Err(e) if e.kind() == io::ErrorKind::Interrupted => {
                    report.cancelled = true;
                    break 'units;
                }
                Err(e) => {
                    report.failed.push((current_file, e.to_string()));
                    unit_ok = false;
                    continue;
                }
            };

            if should_verify {
                progress(IngestProgress {
                    files_done,
                    files_total,
                    bytes_done,
                    bytes_total,
                    current_file: current_file.clone(),
                    phase: "verifying".to_string(),
                    mbps: calc_mbps(bytes_done),
                });

                let mut verify_res = verify_file_xxh3(primary_dst, src_hash, cancel);
                if verify_res.is_ok()
                    && let Some(bd) = backup_dst {
                        verify_res = verify_file_xxh3(bd, src_hash, cancel);
                    }

                match verify_res {
                    Ok(()) => {
                        report.verified_files += 1;
                    }
                    Err(e) if e.kind() == io::ErrorKind::Interrupted => {
                        report.cancelled = true;
                        break 'units;
                    }
                    Err(e) => {
                        let _ = fs::remove_file(primary_dst);
                        if let Some(bd) = backup_dst {
                            let _ = fs::remove_file(bd);
                        }
                        all_required_verified = false;
                        report.failed.push((current_file, e.to_string()));
                        unit_ok = false;
                        continue;
                    }
                }
            } else {
                report.unverified_files += 1;
            }
            got_file = true;

            files_done += 1;
        }
        if got_file && !unit.is_video {
            photo_dirs.insert(&unit.entry.day_dir);
        }

        if unit_ok {
            report.imported += 1;
            write_unit_meta(unit, opts, &mut report);
            if let Some(l) = ledger {
                l.record(&unit.entry);
            }
        }
    }

    report.photo_dirs = photo_dirs.into_iter().map(|d| d.to_string_lossy().into_owned()).collect();

    if opts.check_only {
        // Not found under their own name at the destination: nothing to compare them with.
        report.unverified_files = to_copy;
        for f in &plan.skipped {
            if report.cancelled || cancel.load(Ordering::Relaxed) {
                report.cancelled = true;
                break;
            }
            let current_file = f.src.file_name();
            let res = verify_skipped_file(f, cancel, &mut |delta| {
                bytes_done = bytes_done.saturating_add(delta);
                progress(IngestProgress {
                    files_done,
                    files_total,
                    bytes_done,
                    bytes_total,
                    current_file: current_file.clone(),
                    phase: "verifying".to_string(),
                    mbps: calc_mbps(bytes_done),
                });
            });
            match res {
                Ok(()) => {
                    report.verified_files += 1;
                    report.skipped_unverified -= 1;
                }
                Err(e) if e.kind() == io::ErrorKind::Interrupted => report.cancelled = true,
                // This camera cannot be read in parts: the file stays unchecked.
                Err(e) if e.kind() == io::ErrorKind::Unsupported => {}
                // Metadata was written into the copy: it cannot match, which is no error.
                Err(e) if f.modified && e.kind() == io::ErrorKind::InvalidData => {}
                Err(e) => {
                    report.failed.push((current_file, e.to_string()));
                    report.skipped_unverified -= 1;
                }
            }
            files_done += 1;
        }
    }

    report.verified_safe_to_format = !report.cancelled
        && report.failed.is_empty()
        && plan.unselected == 0
        && plan.excluded == 0
        && plan.unsupported == 0
        && report.skipped_unverified == 0
        && all_required_verified
        // Every copied file was read back: one verified file must not vouch for others.
        && report.unverified_files == 0;
    report
}

/// Safely ejects a mounted card volume (macOS: `diskutil eject`) or closes
/// the session of a direct-connected MTP/PTP camera device.
pub fn eject_card(path: &Path) -> Result<(), String> {
    let s = path.to_string_lossy();
    if crate::camera_device::is_device_source(&s) {
        return crate::camera_device::close_session(&s);
    }
    #[cfg(target_os = "macos")]
    {
        let out = std::process::Command::new("diskutil")
            .arg("eject")
            .arg(path)
            .output()
            .map_err(|e| format!("failed to run diskutil: {e}"))?;
        if out.status.success() {
            Ok(())
        } else {
            let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
            let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
            let msg = if !stderr.is_empty() { stderr } else { stdout };
            Err(if msg.is_empty() { "diskutil eject failed".to_string() } else { msg })
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = path;
        Err("eject is not supported on this platform".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("bv-ingest-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn gps_state_from_exif() {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../samples/raw-pixls");
        let has = root.join("nikon-z9/Nikon_-_NIKON_Z_9_-_14bit_compressed_(Lossless).NEF");
        let missing = root.join("nikon-z8/Nikon_Z8_high_efficiency_low.NEF");
        if has.exists() {
            let (d, g, c) = extract_exif(&has, "nef", 0);
            assert_eq!(d, "2022-02-05");
            assert_eq!(g, GpsState::Has);
            let (lat, lon) = c.unwrap();
            assert!((lat - 38.98463).abs() < 1e-4 && (lon + 77.09497).abs() < 1e-4);
        }
        if missing.exists() {
            let (_, g, c) = extract_exif(&missing, "nef", 0);
            assert_eq!(g, GpsState::Missing);
            assert!(c.is_none());
        }
        let dir = tmp("gps-unknown");
        let hif = dir.join("A.HIF");
        let cr3 = dir.join("B.CR3");
        fs::write(&hif, b"garbage garbage garbage").unwrap();
        fs::write(&cr3, b"garbage garbage garbage").unwrap();
        assert_eq!(extract_exif(&hif, "hif", 0).1, GpsState::Unknown);
        assert_eq!(extract_exif(&cr3, "cr3", 0).1, GpsState::Unknown);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn card_xmp_with_gps_counts_as_has() {
        let dir = tmp("xmp-gps");
        let dcim = dir.join("DCIM/100NCZ_9");
        fs::create_dir_all(&dcim).unwrap();
        fs::write(dcim.join("DSC_0001.NEF"), b"not a real nef at all").unwrap();
        fs::write(dcim.join("DSC_0002.NEF"), b"not a real nef at all").unwrap();
        fs::write(
            dcim.join("DSC_0001.xmp"),
            r#"<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:exif="http://ns.adobe.com/exif/1.0/" exif:GPSLatitude="38,59.0N" exif:GPSLongitude="77,5.0W"/></rdf:RDF></x:xmpmeta>"#,
        )
        .unwrap();
        let res = scan_sources(std::slice::from_ref(&dir), None, DateLayout::Flat);
        let f1 = res.files.iter().find(|f| f.file_name == "DSC_0001.NEF").unwrap();
        let f2 = res.files.iter().find(|f| f.file_name == "DSC_0002.NEF").unwrap();
        assert_eq!(f1.gps, GpsState::Has);
        assert!(f1.gps_coord.is_none());
        assert_eq!(f2.gps, GpsState::Unknown);
        assert_eq!(res.days.len(), 1);
        assert_eq!(res.days[0].photos, 2);
        assert_eq!(res.days[0].unknown_gps, 1);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn day_summary() {
        fn f(date: &str, gps: GpsState, c: Option<(f64, f64)>) -> ScannedFile {
            ScannedFile {
                path: PathBuf::from("x"),
                file_name: "x".into(),
                size: 0,
                mtime_ms: 0,
                date: date.into(),
                category: FileCategory::Raw,
                companions: vec![],
                video_meta: vec![],
                gps,
                gps_coord: c,
                remote: None,
                remote_video_meta: vec![],
            }
        }
        let files = vec![
            f("2026-12-09", GpsState::Unknown, None),
            f("2026-12-08", GpsState::Has, Some((1.0, 2.0))),
            f("2026-12-08", GpsState::Has, Some((3.0, 4.0))),
            f("2026-12-08", GpsState::Missing, None),
        ];
        assert_eq!(
            summarize_days(&files),
            vec![
                DaySummary { date: "2026-12-08".into(), photos: 3, missing_gps: 1, unknown_gps: 0, suggested: Some((2.0, 3.0)) },
                DaySummary { date: "2026-12-09".into(), photos: 1, missing_gps: 0, unknown_gps: 1, suggested: None },
            ]
        );
    }

    #[test]
    fn is_camera_card_detects_dcim_and_m4root() {
        let dir = tmp("card-detect");
        assert!(is_camera_card(&dir).is_empty());

        fs::create_dir_all(dir.join("DCIM")).unwrap();
        assert_eq!(is_camera_card(&dir), vec!["DCIM"]);

        fs::create_dir_all(dir.join("PRIVATE/M4ROOT")).unwrap();
        assert_eq!(is_camera_card(&dir), vec!["DCIM", "M4ROOT"]);

        fs::create_dir_all(dir.join("PRIVATE/AVCHD")).unwrap();
        assert_eq!(is_camera_card(&dir), vec!["DCIM", "M4ROOT", "AVCHD"]);

        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn scan_classifies_six_categories_and_ignores_junk() {
        let dir = tmp("six-cats");
        let dcim = dir.join("DCIM/100NIKON");
        fs::create_dir_all(&dcim).unwrap();
        fs::create_dir_all(dir.join("MISC")).unwrap();
        fs::write(dir.join("MISC/AUTPRINT.MRK"), b"mrk").unwrap();

        // RAW + paired JPG + XMP + DOP
        fs::write(dcim.join("DSC_0001.NEF"), b"nef-data").unwrap();
        fs::write(dcim.join("DSC_0001.JPG"), b"paired-jpg").unwrap();
        fs::write(dcim.join("DSC_0001.xmp"), b"xmp").unwrap();
        fs::write(dcim.join("DSC_0001.NEF.dop"), b"dop").unwrap();

        // ORF + ORI
        fs::write(dcim.join("P1000001.ORF"), b"orf-data").unwrap();
        fs::write(dcim.join("P1000001.ORI"), b"ori-data").unwrap();

        // Standalone JPG & HEIF
        fs::write(dcim.join("ALONE.JPG"), b"alone-jpg").unwrap();
        fs::write(dcim.join("SHOT.HIF"), b"heif-data").unwrap();

        // Drone video + SRT + LRF + Sony video + M01.XML
        fs::write(dcim.join("DJI_0001.MP4"), b"video-data").unwrap();
        fs::write(dcim.join("DJI_0001.SRT"), b"srt-sub").unwrap();
        fs::write(dcim.join("DJI_0001.LRF"), b"lrf-proxy").unwrap();
        fs::write(dcim.join("C0001.MP4"), b"sony-vid").unwrap();
        fs::write(dcim.join("C0001M01.XML"), b"sony-meta").unwrap();

        // Junk files
        fs::write(dcim.join("DSC_0001.THM"), b"thm").unwrap();
        fs::write(dcim.join("NIKON.CTG"), b"ctg").unwrap();
        fs::write(dcim.join("._DSC_0001.NEF"), b"appledouble").unwrap();

        let res = scan_sources(std::slice::from_ref(&dir), None, DateLayout::YearDay);
        fs::remove_dir_all(&dir).unwrap();

        assert_eq!(res.raw.count, 2, "NEF + ORF");
        assert_eq!(res.standalone_jpeg.count, 2, "ALONE.JPG + SHOT.HIF");
        assert_eq!(res.paired_jpeg.count, 1, "DSC_0001.JPG");
        assert_eq!(res.video.count, 2, "DJI_0001.MP4 + C0001.MP4");
        assert_eq!(res.video_meta.count, 2, "DJI_0001.SRT + C0001M01.XML");
        assert!(res.ignored_count >= 5, "MISC + LRF + THM + CTG + ._*");

        let nef = res.files.iter().find(|f| f.file_name == "DSC_0001.NEF").unwrap();
        assert_eq!(nef.category, FileCategory::Raw);
        assert_eq!(nef.companions.len(), 2, "xmp + dop");

        let orf = res.files.iter().find(|f| f.file_name == "P1000001.ORF").unwrap();
        assert_eq!(orf.companions.len(), 1, "ori");

        let dji = res.files.iter().find(|f| f.file_name == "DJI_0001.MP4").unwrap();
        assert_eq!(dji.video_meta.len(), 1, "srt");

        let sony = res.files.iter().find(|f| f.file_name == "C0001.MP4").unwrap();
        assert_eq!(sony.video_meta.len(), 1, "M01.XML");
    }

    #[test]
    fn scan_pairs_jpg_across_dual_cards_and_dest() {
        let dir = tmp("dual-pair");
        let card1 = dir.join("card1/DCIM/100NIKON");
        let card2 = dir.join("card2/DCIM/100NIKON");
        let dest = dir.join("dest");
        fs::create_dir_all(&card1).unwrap();
        fs::create_dir_all(&card2).unwrap();

        // Card 1 has RAW, Card 2 has matching JPG (same mtime/date)
        fs::write(card1.join("DSC_001.NEF"), b"raw1").unwrap();
        fs::write(card2.join("DSC_001.JPG"), b"jpg1").unwrap();

        // Card 2 has JPG whose RAW already exists in dest/<date>/
        fs::write(card2.join("DSC_002.JPG"), b"jpg2").unwrap();
        // Card 2 also has a truly standalone JPG
        fs::write(card2.join("DSC_003.JPG"), b"jpg3").unwrap();

        // Determine today's date string from card2/DSC_002.JPG by scanning once without dest
        let probe = scan_sources(&[dir.join("card2")], None, DateLayout::Day);
        let date = probe.files[0].date.clone();
        let dest_day = dest.join(&date);
        fs::create_dir_all(&dest_day).unwrap();
        fs::write(dest_day.join("DSC_002.NEF"), b"existing-raw2").unwrap();

        let res = scan_sources(&[dir.join("card1"), dir.join("card2")], Some(&dest), DateLayout::Day);
        fs::remove_dir_all(&dir).unwrap();

        assert_eq!(res.raw.count, 1);
        assert_eq!(res.paired_jpeg.count, 2, "DSC_001.JPG (card1) + DSC_002.JPG (dest)");
        assert_eq!(res.standalone_jpeg.count, 1, "DSC_003.JPG");
    }

    #[test]
    fn target_dir_respects_layout_and_video_split() {
        let root = Path::new("/tmp/photos");
        assert_eq!(
            target_dir_for(root, "2026-12-08", DateLayout::YearDay, false),
            PathBuf::from("/tmp/photos/2026/2026-12-08")
        );
        assert_eq!(
            target_dir_for(root, "2026-12-08", DateLayout::YearDay, true),
            PathBuf::from("/tmp/photos/2026/2026-12-08/Video")
        );
        assert_eq!(
            target_dir_for(root, "2026-12-08", DateLayout::Day, false),
            PathBuf::from("/tmp/photos/2026-12-08")
        );
        assert_eq!(
            target_dir_for(root, "2026-12-08", DateLayout::Day, true),
            PathBuf::from("/tmp/photos/2026-12-08/Video")
        );
        assert_eq!(
            target_dir_for(root, "2026-12-08", DateLayout::Flat, false),
            PathBuf::from("/tmp/photos")
        );
        assert_eq!(
            target_dir_for(root, "2026-12-08", DateLayout::Flat, true),
            PathBuf::from("/tmp/photos/Video")
        );
        assert_eq!(
            target_dir_for(root, "2026-12-08", DateLayout::YearMonthDd, false),
            PathBuf::from("/tmp/photos/2026/12/08")
        );
        assert_eq!(
            target_dir_for(root, "2026-12-08", DateLayout::YearMonthDd, true),
            PathBuf::from("/tmp/photos/2026/12/08/Video")
        );
        assert_eq!(
            target_dir_for(root, "2026-12-08", DateLayout::YearMonthDay, false),
            PathBuf::from("/tmp/photos/2026/12/2026-12-08")
        );
        // The names the front end sends.
        let named: Vec<DateLayout> = serde_json::from_str(r#"["yearMonthDd","yearMonthDay"]"#).unwrap();
        assert_eq!(named, [DateLayout::YearMonthDd, DateLayout::YearMonthDay]);
    }

    #[test]
    fn plan_dedupes_identical_and_renames_collision() {
        let dir = tmp("plan-dedupe");
        let card1 = dir.join("card1/DCIM/100NIKON");
        let card2 = dir.join("card2/DCIM/100NIKON");
        let dest = dir.join("dest");
        fs::create_dir_all(&card1).unwrap();
        fs::create_dir_all(&card2).unwrap();

        // Identical file already in dest -> skip
        let src_dup = card1.join("DSC_0001.NEF");
        fs::write(&src_dup, b"same-content").unwrap();
        // Different-size collision with dest -> -2 (including .xmp)
        let src_col = card1.join("DSC_0002.NEF");
        fs::write(&src_col, b"new-longer-content").unwrap();
        fs::write(card1.join("DSC_0002.xmp"), b"xmp-new").unwrap();
        // Same-batch collision across two cards (different sizes) -> second gets -2
        fs::write(card1.join("DSC_0003.NEF"), b"body-a").unwrap();
        fs::write(card2.join("DSC_0003.NEF"), b"body-b-longer").unwrap();

        let probe = scan_sources(&[dir.join("card1")], None, DateLayout::Day);
        let date = probe.files[0].date.clone();
        let dest_day = dest.join(&date);
        fs::create_dir_all(&dest_day).unwrap();

        // Copy DSC_0001.NEF with identical content & mtime
        fs::write(dest_day.join("DSC_0001.NEF"), b"same-content").unwrap();
        let mtime = fs::metadata(&src_dup).unwrap().modified().unwrap();
        fs::File::options().write(true).open(dest_day.join("DSC_0001.NEF")).unwrap().set_modified(mtime).unwrap();
        // Existing DSC_0002.NEF with different size
        fs::write(dest_day.join("DSC_0002.NEF"), b"old").unwrap();

        let scan = scan_sources(&[dir.join("card1"), dir.join("card2")], Some(&dest), DateLayout::Day);
        let opts = IngestOptions {
            dest_root: dest.clone(),
            backup_root: None,
            date_layout: DateLayout::Day,
            include_raw: true,
            include_standalone_jpeg: true,
            include_paired_jpeg: false,
            include_video: true,
            include_video_meta: false,
            skip_existing: true,
            verify_photos: true,
            verify_videos: false,
            check_only: false,
            reimport_discarded: false,
            meta: None,
            places: HashMap::new(),
            selected_paths: None,
        };
        let plan = plan_ingest(&scan, &opts, None);
        fs::remove_dir_all(&dir).unwrap();

        assert_eq!(plan.skipped_existing, 1, "DSC_0001.NEF skipped");
        assert_eq!(plan.units.len(), 3, "DSC_0002-2 + card1 DSC_0003 + card2 DSC_0003-2");

        let dsts: Vec<String> = plan
            .units
            .iter()
            .flat_map(|u| u.files.iter().map(|(_, d, _)| d.file_name().unwrap().to_string_lossy().into_owned()))
            .collect();
        assert!(dsts.contains(&"DSC_0002-2.NEF".to_string()), "got {dsts:?}");
        assert!(dsts.contains(&"DSC_0002-2.xmp".to_string()), "got {dsts:?}");
        assert!(dsts.contains(&"DSC_0003.NEF".to_string()), "got {dsts:?}");
        assert!(dsts.contains(&"DSC_0003-2.NEF".to_string()), "got {dsts:?}");
    }

    #[test]
    fn ingest_dual_backup_verifies_xxh3_and_preserves_mtime() {
        let dir = tmp("dual-backup");
        let card = dir.join("card/DCIM/100NIKON");
        let main_dest = dir.join("main");
        let backup_dest = dir.join("backup");
        fs::create_dir_all(&card).unwrap();
        fs::create_dir_all(&main_dest).unwrap();
        fs::create_dir_all(&backup_dest).unwrap();

        let src = card.join("DSC_0100.NEF");
        let payload = vec![0xABu8; 256 * 1024];
        fs::write(&src, &payload).unwrap();
        // Set a distinct historical mtime (2025-06-15 12:00:00 UTC)
        let past = UNIX_EPOCH + std::time::Duration::from_secs(1_749_988_800);
        File::options().write(true).open(&src).unwrap().set_modified(past).unwrap();

        let scan = scan_sources(&[dir.join("card")], None, DateLayout::Day);
        let opts = IngestOptions {
            dest_root: main_dest.clone(),
            backup_root: Some(backup_dest.clone()),
            date_layout: DateLayout::Day,
            include_raw: true,
            include_standalone_jpeg: true,
            include_paired_jpeg: false,
            include_video: true,
            include_video_meta: false,
            skip_existing: true,
            verify_photos: true,
            verify_videos: false,
            check_only: false,
            reimport_discarded: false,
            meta: None,
            places: HashMap::new(),
            selected_paths: None,
        };
        let plan = plan_ingest(&scan, &opts, None);
        let cancel = AtomicBool::new(false);
        let mut phases = Vec::new();
        let report = run_ingest(&plan, &opts, None, &cancel, &mut |p| phases.push(p.phase));

        assert_eq!(report.imported, 1);
        assert_eq!(report.verified_files, 1);
        assert!(report.failed.is_empty(), "failed: {:?}", report.failed);
        assert!(!report.cancelled);
        assert!(report.verified_safe_to_format);

        let date = &scan.files[0].date;
        let main_file = main_dest.join(date).join("DSC_0100.NEF");
        let back_file = backup_dest.join(date).join("DSC_0100.NEF");
        assert_eq!(fs::read(&main_file).unwrap(), payload);
        assert_eq!(fs::read(&back_file).unwrap(), payload);

        let main_mt = mtime_ms(&fs::metadata(&main_file).unwrap());
        let back_mt = mtime_ms(&fs::metadata(&back_file).unwrap());
        let expected_mt = 1_749_988_800_000u64;
        assert!(main_mt.abs_diff(expected_mt) <= 2_000, "main mtime {main_mt} != {expected_mt}");
        assert!(back_mt.abs_diff(expected_mt) <= 2_000, "backup mtime {back_mt} != {expected_mt}");

        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn verify_detects_corrupted_target() {
        let dir = tmp("corrupt");
        let p = dir.join("shot.nef");
        let data = b"hello birdsville xxh3 check";
        fs::write(&p, data).unwrap();
        let hash = xxhash_rust::xxh3::xxh3_64(data);
        let cancel = AtomicBool::new(false);
        assert!(verify_file_xxh3(&p, hash, &cancel).is_ok());

        // Flip 1 byte
        let mut bad = data.to_vec();
        bad[5] ^= 0xFF;
        fs::write(&p, &bad).unwrap();
        assert!(verify_file_xxh3(&p, hash, &cancel).is_err());

        fs::remove_dir_all(&dir).unwrap();
    }

    /// A card with verified photos and unverified videos is not "safe to format":
    /// one verified photo must not vouch for videos that were never read back.
    #[test]
    fn mixed_card_with_unverified_videos_is_not_safe_to_format() {
        let dir = tmp("mixed-unverified");
        let card = dir.join("card/DCIM/100NIKON");
        fs::create_dir_all(&card).unwrap();
        fs::write(card.join("DSC_0001.NEF"), b"nef-1-data").unwrap();
        fs::write(card.join("DSC_0002.MOV"), vec![0x42u8; 32 * 1024]).unwrap();

        let scan = scan_sources(&[dir.join("card")], None, DateLayout::Day);
        let opts = IngestOptions {
            dest_root: dir.join("dest"),
            backup_root: None,
            date_layout: DateLayout::Day,
            include_raw: true,
            include_standalone_jpeg: true,
            include_paired_jpeg: false,
            include_video: true,
            include_video_meta: false,
            skip_existing: true,
            verify_photos: true,
            verify_videos: false,
            check_only: false,
            reimport_discarded: false,
            meta: None,
            places: HashMap::new(),
            selected_paths: None,
        };
        let plan = plan_ingest(&scan, &opts, None);
        let r = run_ingest(&plan, &opts, None, &AtomicBool::new(false), &mut |_| {});
        assert_eq!(r.imported, 2);
        assert_eq!(r.verified_files, 1);
        assert_eq!(r.unverified_files, 1);
        assert!(r.failed.is_empty());
        assert!(!r.verified_safe_to_format);

        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn video_verify_respects_flag_and_cancel_cleans_tmp() {
        let dir = tmp("video-cancel");
        let card = dir.join("card/DCIM/100DJI");
        let dest1 = dir.join("dest1");
        let dest2 = dir.join("dest2");
        let dest3 = dir.join("dest3");
        fs::create_dir_all(&card).unwrap();
        fs::write(card.join("DJI_0001.MP4"), vec![0x55u8; 64 * 1024]).unwrap();

        let scan = scan_sources(&[dir.join("card")], None, DateLayout::Day);
        let mk_opts = |dest: PathBuf, verify_videos: bool| IngestOptions {
            dest_root: dest,
            backup_root: None,
            date_layout: DateLayout::Day,
            include_raw: true,
            include_standalone_jpeg: true,
            include_paired_jpeg: false,
            include_video: true,
            include_video_meta: false,
            skip_existing: true,
            verify_photos: true,
            verify_videos,
            check_only: false,
            reimport_discarded: false,
            meta: None,
            places: HashMap::new(),
            selected_paths: None,
        };

        // 1. verify_videos = false -> video not verified
        let opts1 = mk_opts(dest1.clone(), false);
        let plan1 = plan_ingest(&scan, &opts1, None);
        let r1 = run_ingest(&plan1, &opts1, None, &AtomicBool::new(false), &mut |_| {});
        assert_eq!(r1.imported, 1);
        assert_eq!(r1.verified_files, 0);
        assert_eq!(r1.unverified_files, 1);
        assert!(!r1.verified_safe_to_format, "an unverified video must not be reported safe to format");

        // 2. verify_videos = true -> video verified
        let opts2 = mk_opts(dest2.clone(), true);
        let plan2 = plan_ingest(&scan, &opts2, None);
        let r2 = run_ingest(&plan2, &opts2, None, &AtomicBool::new(false), &mut |_| {});
        assert_eq!(r2.imported, 1);
        assert_eq!(r2.verified_files, 1);
        assert_eq!(r2.unverified_files, 0);
        assert!(r2.verified_safe_to_format);

        // 3. cancelled before start -> no .bv-tmp-* left behind, verified_safe_to_format == false
        let opts3 = mk_opts(dest3.clone(), true);
        let plan3 = plan_ingest(&scan, &opts3, None);
        let cancel = AtomicBool::new(true);
        let r3 = run_ingest(&plan3, &opts3, None, &cancel, &mut |_| {});
        assert!(r3.cancelled);
        assert!(!r3.verified_safe_to_format);
        let has_tmp = WalkDir::new(&dest3)
            .into_iter()
            .flatten()
            .any(|e| e.file_name().to_string_lossy().starts_with(".bv-tmp-"));
        assert!(!has_tmp, "no leftover .bv-tmp-* after cancel");

        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn e2e_dual_card_drone_dedupe_and_collision() {
        let dir = tmp("e2e-task7");
        let card1 = dir.join("card1/DCIM/100NIKON");
        let card2 = dir.join("card2/DCIM/100NIKON");
        let dest_main = dir.join("dest-main");
        let dest_backup = dir.join("dest-backup");
        fs::create_dir_all(&card1).unwrap();
        fs::create_dir_all(&card2).unwrap();
        fs::create_dir_all(&dest_main).unwrap();
        fs::create_dir_all(&dest_backup).unwrap();

        // Card 1: 3 NEF + 1 standalone JPG + 1 xmp + 1 THM + 1 ._*
        fs::write(card1.join("DSC_0001.NEF"), b"nef-1-data").unwrap();
        fs::write(card1.join("DSC_0002.NEF"), b"nef-2-data").unwrap();
        fs::write(card1.join("DSC_0003.NEF"), b"nef-3-data").unwrap();
        fs::write(card1.join("ALONE.JPG"), b"alone-jpg").unwrap();
        fs::write(card1.join("DSC_0001.xmp"), b"<xmp/>").unwrap();
        fs::write(card1.join("DSC_0001.THM"), b"thm").unwrap();
        fs::write(card1.join("._DSC_0001.NEF"), b"appledouble").unwrap();

        // Card 2: 2 paired JPG matching card1 + DJI video + LRF + SRT
        fs::write(card2.join("DSC_0001.JPG"), b"paired-1").unwrap();
        fs::write(card2.join("DSC_0002.JPG"), b"paired-2").unwrap();
        fs::write(card2.join("DJI_001.MP4"), b"drone-video-payload").unwrap();
        fs::write(card2.join("DJI_001.LRF"), b"drone-proxy").unwrap();
        fs::write(card2.join("DJI_001.SRT"), b"drone-srt").unwrap();

        let srcs = vec![dir.join("card1"), dir.join("card2")];
        let opts = IngestOptions {
            dest_root: dest_main.clone(),
            backup_root: Some(dest_backup.clone()),
            date_layout: DateLayout::YearDay,
            include_raw: true,
            include_standalone_jpeg: true,
            include_paired_jpeg: false,
            include_video: true,
            include_video_meta: false,
            skip_existing: true,
            verify_photos: true,
            verify_videos: false,
            check_only: false,
            reimport_discarded: false,
            meta: None,
            places: HashMap::new(),
            selected_paths: None,
        };

        // 1. Scan classification check
        let scan1 = scan_sources(&srcs, Some(&dest_main), opts.date_layout);
        assert_eq!(scan1.raw.count, 3);
        assert_eq!(scan1.standalone_jpeg.count, 1);
        assert_eq!(scan1.paired_jpeg.count, 2);
        assert_eq!(scan1.video.count, 1);
        assert_eq!(scan1.video_meta.count, 1);
        assert_eq!(scan1.ignored_count, 3, "LRF + THM + ._*");

        // 2. First ingest with dual backup
        let plan1 = plan_ingest(&scan1, &opts, None);
        let r1 = run_ingest(&plan1, &opts, None, &AtomicBool::new(false), &mut |_| {});
        assert_eq!(r1.imported, 5, "3 NEF + 1 standalone JPG + 1 MP4");
        assert_eq!(r1.skipped_existing, 0);
        assert!(r1.failed.is_empty());
        assert_eq!(r1.unverified_files, 1, "the MP4 is copied without read-back (verify_videos off)");
        assert!(!r1.verified_safe_to_format, "unverified video: not safe to format");

        let date = &scan1.files[0].date;
        let year = &date[0..4];
        for root in [&dest_main, &dest_backup] {
            let photo_dir = root.join(year).join(date);
            let video_dir = photo_dir.join("Video");
            assert!(photo_dir.join("DSC_0001.NEF").is_file());
            assert!(photo_dir.join("DSC_0001.xmp").is_file());
            assert!(photo_dir.join("ALONE.JPG").is_file());
            assert!(!photo_dir.join("DSC_0001.JPG").exists(), "paired JPG skipped");
            assert!(!photo_dir.join("DSC_0001.THM").exists(), "THM ignored");
            assert!(video_dir.join("DJI_001.MP4").is_file());
            assert!(!video_dir.join("DJI_001.LRF").exists(), "LRF ignored");
            assert!(!video_dir.join("DJI_001.SRT").exists(), "SRT skipped by default");
        }

        // 3. Re-ingest immediately -> dedupe skips all 5
        let scan2 = scan_sources(&srcs, Some(&dest_main), opts.date_layout);
        let plan2 = plan_ingest(&scan2, &opts, None);
        let r2 = run_ingest(&plan2, &opts, None, &AtomicBool::new(false), &mut |_| {});
        assert_eq!(r2.imported, 0);
        assert_eq!(r2.skipped_existing, 5);
        assert!(!r2.verified_safe_to_format, "skipped by name, size and time only");
        assert_eq!((r2.skipped_unverified, r2.excluded_paired), (5, 2));

        // 3b. The same again, comparing contents in both folders -> safe
        let check = IngestOptions { check_only: true, ..opts.clone() };
        let r2b = run_ingest(&plan2, &check, None, &AtomicBool::new(false), &mut |_| {});
        assert_eq!((r2b.verified_files, r2b.skipped_unverified), (5, 0));
        assert!(r2b.verified_safe_to_format, "{:?}", r2b.failed);

        // 4. Modify size of DSC_0003.NEF on card1 -> collision gets -2, never overwrites
        fs::write(card1.join("DSC_0003.NEF"), b"nef-3-counter-reset-new-shot").unwrap();
        let scan3 = scan_sources(&srcs, Some(&dest_main), opts.date_layout);
        let plan3 = plan_ingest(&scan3, &opts, None);
        let r3 = run_ingest(&plan3, &opts, None, &AtomicBool::new(false), &mut |_| {});
        assert_eq!(r3.imported, 1);
        assert_eq!(r3.skipped_existing, 4);
        let photo_dir = dest_main.join(year).join(date);
        assert_eq!(fs::read(photo_dir.join("DSC_0003.NEF")).unwrap(), b"nef-3-data");
        assert_eq!(
            fs::read(photo_dir.join("DSC_0003-2.NEF")).unwrap(),
            b"nef-3-counter-reset-new-shot"
        );

        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn gopro_gpr_raw_and_lrv_ignored() {
        let dir = tmp("gopro");
        let dcim = dir.join("DCIM").join("100GOPRO");
        fs::create_dir_all(&dcim).unwrap();
        fs::write(dcim.join("GX010001.MP4"), b"video").unwrap();
        fs::write(dcim.join("GL010001.LRV"), b"low-res-proxy").unwrap();
        fs::write(dcim.join("GX010001.THM"), b"thumb").unwrap();
        fs::write(dcim.join("GOPR0002.GPR"), b"gopro-raw").unwrap();

        let res = scan_sources(std::slice::from_ref(&dir), None, DateLayout::YearDay);
        assert_eq!(res.video.count, 1);
        assert_eq!(res.raw.count, 1);
        assert_eq!(res.ignored_count, 2, "LRV + THM");

        fs::remove_dir_all(&dir).unwrap();
    }

    // ---- metadata presets ----

    fn samples_dir() -> PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../samples")
    }
    const Z9_NEF: &str = "raw-pixls/nikon-z9/Nikon_-_NIKON_Z_9_-_14bit_compressed_(Lossless).NEF";
    const Z8_NEF: &str = "raw-pixls/nikon-z8/Nikon_Z8_high_efficiency_low.NEF";

    fn meta_preset() -> bv_xmp::meta::MetaUpdate {
        bv_xmp::meta::MetaUpdate {
            creator: Some("Tester".into()),
            credit: Some("Credit Line".into()),
            rights: Some("(c) {year} Tester".into()),
            ..Default::default()
        }
    }

    fn place() -> bv_xmp::meta::PlaceUpdate {
        bv_xmp::meta::PlaceUpdate {
            lat: -25.9,
            lon: 139.35,
            alt: None,
            location: None,
            city: Some("Birdsville".into()),
            state: None,
            country: None,
            country_code: None,
        }
    }

    fn meta_opts(dest: &Path, backup: Option<&Path>, paired: bool) -> IngestOptions {
        IngestOptions {
            dest_root: dest.to_path_buf(),
            backup_root: backup.map(Path::to_path_buf),
            date_layout: DateLayout::Flat,
            include_raw: true,
            include_standalone_jpeg: true,
            include_paired_jpeg: paired,
            include_video: true,
            include_video_meta: false,
            skip_existing: true,
            verify_photos: true,
            verify_videos: false,
            check_only: false,
            reimport_discarded: false,
            meta: Some(meta_preset()),
            places: HashMap::new(),
            selected_paths: None,
        }
    }

    fn run_meta(card: &Path, opts: &mut IngestOptions, with_place: bool) -> IngestReport {
        let scan = scan_sources(&[card.to_path_buf()], Some(&opts.dest_root), opts.date_layout);
        if with_place {
            for f in &scan.files {
                opts.places.insert(f.date.clone(), place());
            }
        }
        let plan = plan_ingest(&scan, opts, None);
        run_ingest(&plan, opts, None, &AtomicBool::new(false), &mut |_| {})
    }

    /// 一张卡、一个目标、一份台账 / A card, a destination and a ledger.
    struct Shoot {
        dir: crate::testutil::TempDir,
        ledger: Ledger,
        opts: IngestOptions,
    }

    impl Shoot {
        fn new(tag: &str) -> Self {
            let dir = crate::testutil::TempDir::new(tag);
            let ledger = Ledger::open(&dir.path().join("workflow.sqlite")).unwrap();
            let mut opts = meta_opts(&dir.path().join("dest"), None, false);
            opts.date_layout = DateLayout::Day;
            opts.meta = None;
            Self { dir, ledger, opts }
        }
        fn shoot(&self, card: &str, name: &str, bytes: &[u8]) {
            let d = self.dir.path().join(card).join("DCIM/100TEST");
            fs::create_dir_all(&d).unwrap();
            fs::write(d.join(name), bytes).unwrap();
            // One day for all, away from midnight.
            let t = UNIX_EPOCH + std::time::Duration::from_secs(1_749_988_800);
            File::options().write(true).open(d.join(name)).unwrap().set_modified(t).unwrap();
        }
        fn import(&self, cards: &[&str]) -> IngestReport {
            let cards: Vec<PathBuf> = cards.iter().map(|c| self.dir.path().join(c)).collect();
            let scan = scan_sources(&cards, Some(&self.opts.dest_root), self.opts.date_layout);
            let plan = plan_ingest(&scan, &self.opts, Some(&self.ledger));
            run_ingest(&plan, &self.opts, Some(&self.ledger), &AtomicBool::new(false), &mut |_| {})
        }
        fn check(&mut self, cards: &[&str]) -> IngestReport {
            self.opts.check_only = true;
            let r = self.import(cards);
            self.opts.check_only = false;
            r
        }
        /// Every file below the destination by name.
        fn find(&self, name: &str) -> PathBuf {
            let hits: Vec<PathBuf> = walkdir::WalkDir::new(&self.opts.dest_root)
                .into_iter()
                .flatten()
                .filter(|e| e.file_name() == name)
                .map(|e| e.into_path())
                .collect();
            assert_eq!(hits.len(), 1, "{name}: {hits:?}");
            hits.into_iter().next().unwrap()
        }
        /// Moves a photo the way culling does: into a species / star folder.
        fn organize(&self, name: &str) -> PathBuf {
            let from = self.find(name);
            let to = from.parent().unwrap().join("Robin/3star").join(name);
            fs::create_dir_all(to.parent().unwrap()).unwrap();
            fs::rename(from, &to).unwrap();
            to
        }
        fn files(&self) -> usize {
            walkdir::WalkDir::new(&self.opts.dest_root).into_iter().flatten().filter(|e| e.file_type().is_file()).count()
        }
    }

    #[test]
    fn organized_photos_are_not_imported_again() {
        let mut s = Shoot::new("again-moved");
        s.shoot("card", "A.NEF", b"photo a");
        s.shoot("card", "B.NEF", b"photo b");
        assert_eq!(s.import(&["card"]).imported, 2);
        s.organize("A.NEF");
        s.organize("B.NEF");
        s.shoot("card", "C.NEF", b"new since");
        let r = s.import(&["card"]);
        assert_eq!((r.imported, r.skipped_existing, s.files()), (1, 2, 3));
        let r = s.check(&["card"]);
        assert!(r.verified_safe_to_format, "compared with the photo where it is now: {:?}", r.failed);
    }

    /// 导入后自动选鸟只处理这些文件夹 / The folders culled automatically after an import.
    #[test]
    fn report_lists_the_day_folders_that_got_new_photos() {
        let s = Shoot::new("photo-dirs");
        let two_days_later = UNIX_EPOCH + std::time::Duration::from_secs(1_749_988_800 + 2 * 86_400);
        s.shoot("card", "A.NEF", b"photo a");
        s.shoot("card", "B.NEF", b"photo b");
        File::options()
            .write(true)
            .open(s.dir.path().join("card/DCIM/100TEST/B.NEF"))
            .unwrap()
            .set_modified(two_days_later)
            .unwrap();
        s.shoot("card", "C.MP4", b"video");
        let day = |name: &str| s.find(name).parent().unwrap().to_string_lossy().into_owned();

        let first = s.import(&["card"]);
        assert_eq!(first.photo_dirs, [day("A.NEF"), day("B.NEF")], "two days, no Video folder");
        assert!(s.import(&["card"]).photo_dirs.is_empty(), "nothing new");
        s.shoot("card", "D.NEF", b"photo d");
        s.shoot("card", "E.MP4", b"video e");
        assert_eq!(s.import(&["card"]).photo_dirs, [day("D.NEF")]);
    }

    #[test]
    fn photos_imported_before_there_was_a_ledger_are_found_too() {
        let mut s = Shoot::new("again-old");
        s.shoot("card", "A.NEF", b"photo a");
        s.import(&["card"]);
        s.organize("A.NEF");
        s.ledger = Ledger::open(&s.dir.path().join("new.sqlite")).unwrap();
        let r = s.import(&["card"]);
        assert_eq!((r.imported, r.skipped_existing), (0, 1));
    }

    #[test]
    fn photos_with_metadata_written_into_them_are_not_imported_again() {
        let mut s = Shoot::new("again-meta");
        s.shoot("card", "A.NEF", b"photo a");
        s.import(&["card"]);
        fs::write(s.organize("A.NEF"), b"photo a plus metadata").unwrap(); // new size and time
        let r = s.import(&["card"]);
        assert_eq!((r.imported, r.skipped_existing, s.files()), (0, 1, 1));
        let r = s.check(&["card"]);
        assert!(r.failed.is_empty(), "{:?}", r.failed);
        assert_eq!(r.skipped_unverified, 1);
        assert!(!r.verified_safe_to_format);
    }

    #[test]
    fn deleted_photos_stay_deleted_unless_asked_for() {
        let mut s = Shoot::new("again-deleted");
        s.shoot("card", "A.NEF", b"photo a");
        s.shoot("card", "B.NEF", b"photo b");
        s.import(&["card"]);
        let a = s.organize("A.NEF");
        fs::remove_file(&a).unwrap();
        s.ledger.discard_gone(&[a]);
        let r = s.import(&["card"]);
        assert_eq!((r.imported, r.skipped_existing, r.discarded), (0, 1, 1));
        assert!(s.check(&["card"]).verified_safe_to_format, "deleting it was the user's choice");
        s.opts.reimport_discarded = true;
        let r = s.import(&["card"]);
        assert_eq!((r.imported, r.discarded, s.files()), (1, 0, 2));
    }

    #[test]
    fn a_photo_put_back_from_the_trash_counts_as_there() {
        let s = Shoot::new("again-restored");
        s.shoot("card", "A.NEF", b"photo a");
        s.import(&["card"]);
        let a = s.organize("A.NEF");
        s.ledger.discard(&[a]);
        let r = s.import(&["card"]);
        assert_eq!((r.imported, r.skipped_existing, r.discarded), (0, 1, 0));
    }

    #[test]
    fn photos_that_vanished_otherwise_are_imported_again() {
        let s = Shoot::new("again-vanished");
        s.shoot("card", "A.NEF", b"photo a");
        s.import(&["card"]);
        fs::remove_file(s.organize("A.NEF")).unwrap();
        assert_eq!(s.import(&["card"]).imported, 1);
    }

    #[test]
    fn two_cameras_with_the_same_file_name() {
        let mut s = Shoot::new("again-two");
        s.opts.backup_root = Some(s.dir.path().join("backup"));
        s.shoot("one", "A.NEF", b"first camera");
        s.shoot("two", "A.NEF", b"the second camera");
        assert_eq!(s.import(&["one", "two"]).imported, 2);
        s.organize("A.NEF");
        s.organize("A-2.NEF");
        let r = s.import(&["one", "two"]);
        assert_eq!((r.imported, r.skipped_existing, s.files()), (0, 2, 2));
        let r = s.check(&["one", "two"]);
        assert!(r.verified_safe_to_format, "each compared with its own backup: {:?}", r.failed);
        // A third one must not reuse the name: the culling results are kept by name.
        s.shoot("three", "A.NEF", b"and yet another camera");
        assert_eq!(s.import(&["three"]).imported, 1);
        s.find("A-3.NEF");
    }

    #[test]
    fn organized_videos_are_recognised_under_their_new_name() {
        let mut s = Shoot::new("again-video");
        s.shoot("card", "C0001.MP4", b"a video");
        s.import(&["card"]);
        let v = s.organize("C0001.MP4");
        fs::rename(&v, v.with_file_name("Robin_20250615_C0001.MP4")).unwrap();
        let r = s.import(&["card"]);
        assert_eq!((r.imported, r.skipped_existing), (0, 1));
        assert!(s.check(&["card"]).verified_safe_to_format);
    }

    #[test]
    fn everything_is_copied_when_skipping_is_off() {
        let mut s = Shoot::new("again-off");
        s.shoot("card", "A.NEF", b"photo a");
        s.import(&["card"]);
        s.organize("A.NEF");
        s.opts.skip_existing = false;
        assert_eq!(s.import(&["card"]).imported, 1);
    }

    fn no_tmp(dir: &Path) -> bool {
        !fs::read_dir(dir)
            .unwrap()
            .any(|e| e.unwrap().file_name().to_string_lossy().starts_with(".bv-tmp-"))
    }

    fn card_with(dir: &Path, name: &str, bytes: &[u8]) -> PathBuf {
        let c = dir.join("card/DCIM/100TEST");
        fs::create_dir_all(&c).unwrap();
        fs::write(c.join(name), bytes).unwrap();
        dir.join("card")
    }

    #[test]
    fn writes_sidecar_primary_and_backup() {
        let src = samples_dir().join(Z8_NEF);
        if !src.exists() {
            return;
        }
        let dir = tmp("meta-both");
        let card = card_with(&dir, "DSC.NEF", &fs::read(&src).unwrap());
        let (d, b) = (dir.join("d"), dir.join("b"));
        let mut opts = meta_opts(&d, Some(&b), false);
        let r = run_meta(&card, &mut opts, true);
        assert!(r.failed.is_empty(), "{:?}", r.failed);
        assert_eq!(r.meta_written, 1, "{:?}", r.meta_failed);
        assert_eq!(r.gps_written, 1);
        for root in [&d, &b] {
            let x = fs::read_to_string(root.join("DSC.xmp")).unwrap();
            assert!(x.contains("dc:creator"), "{x}");
            assert!(x.contains("exif:GPSLatitude"), "{x}");
            assert!(x.contains("Tester"));
            assert!(no_tmp(root));
        }
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn has_gps_gets_no_place() {
        let src = samples_dir().join(Z9_NEF);
        if !src.exists() {
            return;
        }
        let dir = tmp("meta-has");
        let card = card_with(&dir, "DSC.NEF", &fs::read(&src).unwrap());
        let d = dir.join("d");
        let mut opts = meta_opts(&d, None, false);
        let r = run_meta(&card, &mut opts, true);
        assert_eq!(r.meta_written, 1, "{:?}", r.meta_failed);
        assert_eq!(r.gps_written, 0);
        let x = fs::read_to_string(d.join("DSC.xmp")).unwrap();
        assert!(x.contains("dc:creator"));
        assert!(!x.contains("exif:GPSLatitude"));
        assert!(!x.contains("photoshop:City"));
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn unknown_gets_meta_not_place() {
        let dir = tmp("meta-unknown");
        let card = card_with(&dir, "IMG_1.CR3", b"garbage garbage garbage");
        let d = dir.join("d");
        let mut opts = meta_opts(&d, None, false);
        let r = run_meta(&card, &mut opts, true);
        assert_eq!(r.meta_written, 1, "{:?}", r.meta_failed);
        assert_eq!(r.gps_unknown, 1);
        assert_eq!(r.gps_written, 0);
        let x = fs::read_to_string(d.join("IMG_1.xmp")).unwrap();
        assert!(x.contains("dc:creator"));
        assert!(!x.contains("exif:GPSLatitude"));
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn card_xmp_merged_not_replaced() {
        let dir = tmp("meta-cardxmp");
        let card = card_with(&dir, "X.NEF", b"not a real nef at all");
        let card_xmp = dir.join("card/DCIM/100TEST/X.xmp");
        let orig = r#"<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmp:Rating="4"><dc:creator><rdf:Seq><rdf:li>Other</rdf:li></rdf:Seq></dc:creator></rdf:Description></rdf:RDF></x:xmpmeta>"#;
        fs::write(&card_xmp, orig).unwrap();
        let d = dir.join("d");
        let mut opts = meta_opts(&d, None, false);
        let r = run_meta(&card, &mut opts, false);
        assert!(r.failed.is_empty() && r.meta_failed.is_empty(), "{:?} {:?}", r.failed, r.meta_failed);
        let x = fs::read_to_string(d.join("X.xmp")).unwrap();
        assert!(x.contains("Rating=\"4\"") || x.contains(">4<"), "{x}");
        assert!(x.contains("Other"), "{x}");
        assert!(x.contains("Credit Line"), "{x}");
        assert_eq!(fs::read_to_string(&card_xmp).unwrap(), orig);
        assert_eq!(fs::read(dir.join("card/DCIM/100TEST/X.NEF")).unwrap(), b"not a real nef at all");
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn collision_suffix_sidecar() {
        let dir = tmp("meta-collide");
        let card = card_with(&dir, "DSC_0002.NEF", b"new shot bytes, longer");
        let d = dir.join("d");
        fs::create_dir_all(&d).unwrap();
        fs::write(d.join("DSC_0002.NEF"), b"old").unwrap();
        fs::write(d.join("DSC_0002.xmp"), b"<old/>").unwrap();
        let mut opts = meta_opts(&d, None, false);
        let r = run_meta(&card, &mut opts, false);
        assert_eq!(r.meta_written, 1, "{:?}", r.meta_failed);
        assert!(fs::read_to_string(d.join("DSC_0002-2.xmp")).unwrap().contains("dc:creator"));
        assert_eq!(fs::read(d.join("DSC_0002.xmp")).unwrap(), b"<old/>");
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn paired_jpeg_embedded() {
        let jpg = samples_dir().join("xmp-test/_Z9W2376.jpg");
        if !jpg.exists() {
            return;
        }
        let dir = tmp("meta-paired");
        let card = card_with(&dir, "P_1.NEF", b"not a real nef at all");
        let jbytes = fs::read(&jpg).unwrap();
        fs::write(dir.join("card/DCIM/100TEST/P_1.JPG"), &jbytes).unwrap();
        let d = dir.join("d");
        let mut opts = meta_opts(&d, None, true);
        let r = run_meta(&card, &mut opts, false);
        assert!(r.failed.is_empty() && r.meta_failed.is_empty(), "{:?} {:?}", r.failed, r.meta_failed);
        assert_eq!(r.meta_written, 2, "RAW and its JPG are two photos/units");
        assert!(fs::read_to_string(d.join("P_1.xmp")).unwrap().contains("dc:creator"));
        let mut f = File::open(d.join("P_1.JPG")).unwrap();
        let pkt = bv_xmp::jpeg_xmp_packet(&mut f).unwrap().unwrap();
        assert!(pkt.contains("dc:creator"));
        assert_eq!(fs::read(dir.join("card/DCIM/100TEST/P_1.JPG")).unwrap(), jbytes);
        assert!(no_tmp(&d));
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn skipped_existing_untouched() {
        let dir = tmp("meta-skip");
        let card = card_with(&dir, "S_1.NEF", b"same bytes");
        let d = dir.join("d");
        let mut opts = meta_opts(&d, None, false);
        let r1 = run_meta(&card, &mut opts, false);
        assert_eq!(r1.meta_written, 1);
        fs::write(d.join("S_1.xmp"), b"<custom/>").unwrap();
        let r2 = run_meta(&card, &mut opts, false);
        assert_eq!(r2.skipped_existing, 1);
        assert_eq!(r2.imported, 0);
        assert_eq!(r2.meta_written, 0);
        assert_eq!(fs::read(d.join("S_1.xmp")).unwrap(), b"<custom/>");
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn meta_failure_does_not_fail_import() {
        let dir = tmp("meta-fail");
        let card = card_with(&dir, "F_1.NEF", b"not a real nef at all");
        fs::write(dir.join("card/DCIM/100TEST/F_1.xmp"), vec![b'x'; 2 << 20]).unwrap();
        let d = dir.join("d");
        let mut opts = meta_opts(&d, None, false);
        let r = run_meta(&card, &mut opts, false);
        assert!(r.failed.is_empty(), "{:?}", r.failed);
        assert_eq!(r.imported, 1);
        assert_eq!(r.meta_failed.len(), 1);
        assert!(r.verified_safe_to_format);
        assert!(no_tmp(&d));
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn no_meta_no_writes() {
        let dir = tmp("meta-none");
        let card = card_with(&dir, "N_1.NEF", b"not a real nef at all");
        let d = dir.join("d");
        let mut opts = meta_opts(&d, None, false);
        opts.meta = None;
        let r = run_meta(&card, &mut opts, false);
        assert_eq!(r.imported, 1);
        assert_eq!(r.meta_written, 0);
        assert!(!d.join("N_1.xmp").exists());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn reimport_after_embed_no_duplicate() {
        let jpg = samples_dir().join("xmp-test/_Z9W2376.jpg");
        if !jpg.exists() {
            return;
        }
        let jbytes = fs::read(&jpg).unwrap();
        // Standalone JPG.
        let dir = tmp("meta-reimport");
        let card = card_with(&dir, "J_1.JPG", &jbytes);
        let d = dir.join("d");
        let mut opts = meta_opts(&d, None, false);
        let r1 = run_meta(&card, &mut opts, false);
        assert_eq!(r1.imported, 1);
        assert_eq!(r1.meta_written, 1, "{:?}", r1.meta_failed);
        let r2 = run_meta(&card, &mut opts, false);
        assert_eq!(r2.skipped_existing, 1);
        assert_eq!(r2.imported, 0);
        assert!(!d.join("J_1-2.JPG").exists());
        fs::remove_dir_all(&dir).unwrap();

        // RAW+JPG.
        let dir = tmp("meta-reimport-pair");
        let card = card_with(&dir, "K_1.NEF", b"not a real nef at all");
        fs::write(dir.join("card/DCIM/100TEST/K_1.JPG"), &jbytes).unwrap();
        let d = dir.join("d");
        let mut opts = meta_opts(&d, None, true);
        let r1 = run_meta(&card, &mut opts, false);
        assert_eq!(r1.imported, 2);
        let r2 = run_meta(&card, &mut opts, false);
        assert_eq!(r2.skipped_existing, 2, "{:?}", r2.failed);
        assert_eq!(r2.imported, 0);
        assert!(!d.join("K_1-2.NEF").exists() && !d.join("K_1-2.JPG").exists());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn unknown_counted_without_meta() {
        let dir = tmp("meta-unk-nometa");
        let card = card_with(&dir, "IMG_1.CR3", b"garbage garbage garbage");
        let d = dir.join("d");
        let mut opts = meta_opts(&d, None, false);
        opts.meta = None;
        let r = run_meta(&card, &mut opts, true);
        assert_eq!(r.imported, 1);
        assert_eq!(r.gps_unknown, 1);
        assert_eq!(r.meta_written, 0);
        assert!(!d.join("IMG_1.xmp").exists());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn foreign_dest_xmp_forces_suffix() {
        let dir = tmp("meta-foreign");
        let card = card_with(&dir, "DSC_0002.NEF", b"new nef bytes");
        let d = dir.join("d");
        fs::create_dir_all(&d).unwrap();
        fs::write(d.join("DSC_0002.xmp"), b"<foreign/>").unwrap();
        let mut opts = meta_opts(&d, None, false);
        let r = run_meta(&card, &mut opts, false);
        assert_eq!(r.imported, 1, "{:?}", r.failed);
        assert!(d.join("DSC_0002-2.NEF").exists());
        assert!(!d.join("DSC_0002.NEF").exists());
        assert!(fs::read_to_string(d.join("DSC_0002-2.xmp")).unwrap().contains("dc:creator"));
        assert_eq!(fs::read(d.join("DSC_0002.xmp")).unwrap(), b"<foreign/>");
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn different_jpg_same_name_mtime_is_imported() {
        let a = samples_dir().join("xmp-test/_Z9W2376.jpg");
        let b = samples_dir().join("xmp-test/dxo/_Z9W1453.JPG");
        if !a.exists() || !b.exists() {
            return;
        }
        let dir = tmp("meta-diffjpg");
        let card = card_with(&dir, "J_1.JPG", &fs::read(&a).unwrap());
        let d = dir.join("d");
        let mut opts = meta_opts(&d, None, false);
        assert_eq!(run_meta(&card, &mut opts, false).imported, 1);
        // Another photo with the same name and mtime, different image data.
        let src = dir.join("card/DCIM/100TEST/J_1.JPG");
        let mtime = fs::metadata(d.join("J_1.JPG")).unwrap().modified().unwrap();
        fs::write(&src, fs::read(&b).unwrap()).unwrap();
        File::options().write(true).open(&src).unwrap().set_modified(mtime).unwrap();
        let r2 = run_meta(&card, &mut opts, false);
        assert_eq!(r2.skipped_existing, 0);
        assert_eq!(r2.imported, 1);
        assert!(d.join("J_1-2.JPG").exists());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn selected_paths_filters_plan_and_disables_safe_to_format() {
        let dir = tmp("selected-paths");
        let dcim = dir.join("card/DCIM/100TEST");
        fs::create_dir_all(&dcim).unwrap();
        let a = dcim.join("A.NEF");
        let b = dcim.join("B.NEF");
        fs::write(&a, b"raw-a-payload").unwrap();
        fs::write(&b, b"raw-b-payload").unwrap();

        let dest = dir.join("dest");
        let scan = scan_sources(std::slice::from_ref(&dir.join("card")), None, DateLayout::Flat);
        assert_eq!(scan.files.len(), 2);

        let picked_a = scan
            .files
            .iter()
            .find(|f| f.file_name.eq_ignore_ascii_case("A.NEF"))
            .expect("A.NEF scanned")
            .path
            .to_string_lossy()
            .into_owned();
        let mut opts = meta_opts(&dest, None, false);
        opts.selected_paths = Some(vec![picked_a]);
        let plan = plan_ingest(&scan, &opts, None);
        assert_eq!(plan.units.len(), 1);
        assert_eq!(plan.unselected, 1);

        let cancel = AtomicBool::new(false);
        let rep = run_ingest(&plan, &opts, None, &cancel, &mut |_| {});
        assert_eq!(rep.imported, 1);
        assert!(dest.join("A.NEF").is_file());
        assert!(!dest.join("B.NEF").exists());
        assert!(
            !rep.verified_safe_to_format,
            "partial import must never report safe-to-format"
        );

        fs::remove_dir_all(&dir).unwrap();
    }

    /// 没勾选的类别还留在卡上，不能说「可以格式化」。
    /// A category that was switched off is still only on the card: never "safe to format".
    #[test]
    fn switched_off_category_is_not_safe_to_format() {
        let dir = tmp("safe-category-off");
        let card = card_with(&dir, "A.NEF", b"raw-a");
        fs::write(card.join("DCIM/100TEST/B.MOV"), b"video-b").unwrap();
        let mut opts = meta_opts(&dir.join("d"), None, false);
        opts.include_video = false;
        let r = run_meta(&card, &mut opts, false);
        assert_eq!((r.imported, r.verified_files), (1, 1));
        assert!(!r.verified_safe_to_format, "B.MOV was never copied");
        fs::remove_dir_all(&dir).unwrap();
    }

    /// 只比对过文件名、大小、时间的「已存在」文件，内容可能不同。
    /// "Already there" by name, size and time only: the content may still differ.
    #[test]
    fn skipped_file_with_other_content_is_not_safe_to_format() {
        let dir = tmp("safe-skip-content");
        let card = card_with(&dir, "A.NEF", b"good-bytes");
        let d = dir.join("d");
        let mut opts = meta_opts(&d, None, false);
        assert_eq!(run_meta(&card, &mut opts, false).imported, 1);
        overwrite_keeping_mtime(&d.join("A.NEF"), b"rot!-bytes");
        let r = run_meta(&card, &mut opts, false);
        assert_eq!(r.skipped_existing, 1);
        assert!(!r.verified_safe_to_format, "the copy differs from the card");
        fs::remove_dir_all(&dir).unwrap();
    }

    /// 主目标已有、备份盘没有：跳过后不能说「可以格式化」。
    /// Present in the main folder but missing from the backup: not safe.
    #[test]
    fn skipped_file_missing_from_backup_is_not_safe_to_format() {
        let dir = tmp("safe-skip-backup");
        let card = card_with(&dir, "A.NEF", b"raw-a");
        let (d, b) = (dir.join("d"), dir.join("b"));
        assert_eq!(run_meta(&card, &mut meta_opts(&d, None, false), false).imported, 1);
        let r = run_meta(&card, &mut meta_opts(&d, Some(&b), false), false);
        assert_eq!(r.skipped_existing, 1);
        assert!(!b.join("A.NEF").exists());
        assert!(!r.verified_safe_to_format, "the backup has no copy");
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn checking_skipped_files_reports_the_bad_copy_and_keeps_it() {
        let dir = tmp("check-skip-bad");
        let card = card_with(&dir, "A.NEF", b"good-bytes");
        let d = dir.join("d");
        let mut opts = meta_opts(&d, None, false);
        run_meta(&card, &mut opts, false);
        overwrite_keeping_mtime(&d.join("A.NEF"), b"rot!-bytes");
        opts.check_only = true;
        let r = run_meta(&card, &mut opts, false);
        assert_eq!(r.failed.len(), 1);
        assert!(!r.verified_safe_to_format);
        // It was there before this import: never delete it.
        assert_eq!(fs::read(d.join("A.NEF")).unwrap(), b"rot!-bytes");
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn checking_skipped_files_finds_a_missing_backup() {
        let dir = tmp("check-skip-backup");
        let card = card_with(&dir, "A.NEF", b"raw-a");
        let (d, b) = (dir.join("d"), dir.join("b"));
        run_meta(&card, &mut meta_opts(&d, None, false), false);
        let mut opts = meta_opts(&d, Some(&b), false);
        opts.check_only = true;
        let r = run_meta(&card, &mut opts, false);
        assert_eq!(r.failed.len(), 1);
        assert!(!r.verified_safe_to_format);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn checking_never_copies_anything() {
        let dir = tmp("check-no-copy");
        let card = card_with(&dir, "A.NEF", b"raw-a");
        let d = dir.join("d");
        let mut opts = meta_opts(&d, None, false);
        opts.check_only = true;
        let r = run_meta(&card, &mut opts, false);
        assert!(!d.join("A.NEF").exists());
        assert_eq!((r.imported, r.unverified_files), (0, 1));
        assert!(!r.verified_safe_to_format);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn checking_skipped_files_includes_the_ori_companion() {
        let dir = tmp("check-skip-ori");
        let card = card_with(&dir, "P.ORF", b"orf");
        fs::write(card.join("DCIM/100TEST/P.ORI"), b"ori").unwrap();
        let d = dir.join("d");
        let mut opts = meta_opts(&d, None, false);
        run_meta(&card, &mut opts, false);
        opts.check_only = true;
        assert!(run_meta(&card, &mut opts, false).verified_safe_to_format);
        fs::remove_file(d.join("P.ORI")).unwrap();
        assert!(!run_meta(&card, &mut opts, false).verified_safe_to_format);
        fs::remove_dir_all(&dir).unwrap();
    }

    /// 导入时写进 JPEG 的署名不算内容不同 / Metadata embedded on import is not a difference.
    #[test]
    fn checking_skipped_jpeg_ignores_embedded_metadata() {
        let jpg = samples_dir().join("xmp-test/_Z9W2376.jpg");
        if !jpg.exists() {
            return;
        }
        let dir = tmp("check-skip-jpeg");
        let card = card_with(&dir, "J.JPG", &fs::read(&jpg).unwrap());
        let mut opts = meta_opts(&dir.join("d"), None, false);
        assert_eq!(run_meta(&card, &mut opts, false).meta_written, 1);
        opts.check_only = true;
        let r = run_meta(&card, &mut opts, false);
        assert_eq!(r.skipped_existing, 1);
        assert!(r.verified_safe_to_format, "{:?}", r.failed);
        fs::remove_dir_all(&dir).unwrap();
    }

    /// 导不进来的 RAW 仍只在卡上 / A RAW we cannot import is still only on the card.
    #[test]
    fn unsupported_raw_is_not_safe_to_format() {
        let dir = tmp("safe-unsupported");
        let card = card_with(&dir, "A.NEF", b"raw-a");
        fs::write(card.join("DCIM/100TEST/B.3FR"), b"hasselblad").unwrap();
        let r = run_meta(&card, &mut meta_opts(&dir.join("d"), None, false), false);
        assert_eq!(r.verified_files, 1);
        assert!(!r.verified_safe_to_format, "B.3FR was never copied");
        fs::remove_dir_all(&dir).unwrap();
    }

    /// 导入开始前卡被拔掉：什么都没读到，不等于安全 / A card pulled out early is not a safe card.
    #[test]
    fn missing_card_is_not_safe_to_format() {
        let dir = tmp("safe-no-card");
        let r = run_meta(&dir.join("gone"), &mut meta_opts(&dir.join("d"), None, false), false);
        assert!(!r.verified_safe_to_format);
        fs::remove_dir_all(&dir).unwrap();
    }

    /// 相机的辅助文件不影响结论 / Camera helper files do not matter.
    #[test]
    fn helper_files_stay_safe_to_format() {
        let dir = tmp("safe-helpers");
        let card = card_with(&dir, "A.NEF", b"raw-a");
        fs::write(card.join("DCIM/100TEST/A.THM"), b"thm").unwrap();
        fs::write(card.join("DCIM/100TEST/INDEX.BDM"), b"bdm").unwrap();
        assert!(run_meta(&card, &mut meta_opts(&dir.join("d"), None, false), false).verified_safe_to_format);
        fs::remove_dir_all(&dir).unwrap();
    }

    fn overwrite_keeping_mtime(p: &Path, bytes: &[u8]) {
        let mt = fs::metadata(p).unwrap().modified().unwrap();
        fs::write(p, bytes).unwrap();
        File::options().write(true).open(p).unwrap().set_modified(mt).unwrap();
    }

    #[test]
    fn paired_raw_and_jpeg_share_collision_suffix() {
        // Case 1: destination only has colliding RAW -> both RAW and PairedJpeg get -2.
        let dir1 = tmp("pair-collision-raw");
        let dcim1 = dir1.join("card/DCIM/100TEST");
        let dest1 = dir1.join("dest");
        fs::create_dir_all(&dcim1).unwrap();
        fs::create_dir_all(&dest1).unwrap();
        fs::write(dcim1.join("DSC_0001.NEF"), b"new-raw-bytes-123").unwrap();
        fs::write(dcim1.join("DSC_0001.JPG"), b"new-jpg-bytes-123").unwrap();
        fs::write(dest1.join("DSC_0001.NEF"), b"old-raw-diff").unwrap();

        let scan1 = scan_sources(std::slice::from_ref(&dir1.join("card")), None, DateLayout::Flat);
        let mut opts1 = meta_opts(&dest1, None, false);
        opts1.include_paired_jpeg = true;
        let plan1 = plan_ingest(&scan1, &opts1, None);
        let names1: Vec<String> = plan1
            .units
            .iter()
            .flat_map(|u| u.files.iter().map(|(_, p, _)| p.file_name().unwrap().to_string_lossy().into_owned()))
            .collect();
        assert!(names1.contains(&"DSC_0001-2.NEF".to_string()), "{names1:?}");
        assert!(names1.contains(&"DSC_0001-2.JPG".to_string()), "{names1:?}");
        let _ = fs::remove_dir_all(&dir1);

        // Case 2: destination only has colliding JPG -> both RAW and PairedJpeg get -2.
        let dir2 = tmp("pair-collision-jpg");
        let dcim2 = dir2.join("card/DCIM/100TEST");
        let dest2 = dir2.join("dest");
        fs::create_dir_all(&dcim2).unwrap();
        fs::create_dir_all(&dest2).unwrap();
        fs::write(dcim2.join("DSC_0001.NEF"), b"new-raw-bytes-123").unwrap();
        fs::write(dcim2.join("DSC_0001.JPG"), b"new-jpg-bytes-123").unwrap();
        fs::write(dest2.join("DSC_0001.JPG"), b"old-jpg-diff").unwrap();

        let scan2 = scan_sources(std::slice::from_ref(&dir2.join("card")), None, DateLayout::Flat);
        let mut opts2 = meta_opts(&dest2, None, false);
        opts2.include_paired_jpeg = true;
        let plan2 = plan_ingest(&scan2, &opts2, None);
        let names2: Vec<String> = plan2
            .units
            .iter()
            .flat_map(|u| u.files.iter().map(|(_, p, _)| p.file_name().unwrap().to_string_lossy().into_owned()))
            .collect();
        assert!(names2.contains(&"DSC_0001-2.NEF".to_string()), "{names2:?}");
        assert!(names2.contains(&"DSC_0001-2.JPG".to_string()), "{names2:?}");
        let _ = fs::remove_dir_all(&dir2);
    }
}
