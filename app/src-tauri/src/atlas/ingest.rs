//! Artwork ingest discovery: scan fixed export inbox or dropped files,
//! two-tier deduplication (`inbox_seen` fast-path + `xxh3` content fingerprint),
//! EXIF/XMP metadata extraction, offline GPS → region, and optional warm AI BirdID.

use std::collections::HashSet;
use std::fs::File;
use std::io::{Cursor, Read};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::UNIX_EPOCH;

use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;
use xxhash_rust::xxh3::Xxh3;

use crate::engine_worker::EngineWorker;
use crate::geo::Geo;
use crate::species_ref::{SpeciesInfo, class_id_for_name, match_from_labels, species};
use crate::superpicky_engine::{self, IdentifyCandidate, IdentifyOptions};
use crate::superpicky_run::SuperPickyConfig;

use super::db::{AtlasDb, load_config, normalize_exif_datetime};

const SUPPORTED_EXTS: &[&str] = &["jpg", "jpeg", "png", "webp", "tif", "tiff", "heic", "heif"];
/// 把引擎的识别结果对到 `species_ref` 的鸟种，只按名称。
/// 引擎返回的 `class_id` 是识鸟模型的下标（`model_class_id`），和这里的 `class_id`
/// （`BirdCountInfo.id`）是两套编号，直接用会得到完全不相干的鸟。
/// Matches an engine result to a `species_ref` species by name only: the engine's `class_id` is the
/// model's output index, a different numbering from ours.
fn candidate_class_id(conn: &Connection, cand: &IdentifyCandidate) -> Option<i64> {
    [&cand.scientific_name, &cand.en_name, &cand.cn_name]
        .into_iter()
        .flatten()
        .find_map(|name| class_id_for_name(conn, name))
}

/// 一次最多送进核对窗的张数；只限制「待处理」的，已处理过的不占名额。
/// Most photos one review takes on; only pending ones count, handled ones never do.
const MAX_SCAN_FILES: usize = 500;

/// How a candidate species was guessed during ingest preparation.
#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum GuessSource {
    Xmp,
    Ai,
    Filename,
    None,
}

/// Preview of what archiving this species will achieve in the Atlas.
#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum AchievementPreview {
    NewSpecies,
    UpgradeFromRecord,
    ExistingArtwork,
    Unknown,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct AiAlternative {
    pub class_id: i64,
    pub en: String,
    pub zh: Option<String>,
    pub confidence: f64,
}

#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum DuplicateKind {
    UpgradeExisting,
    SmallerThanExisting,
    SmallerInBatch,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DuplicateRelation {
    pub kind: DuplicateKind,
    pub existing_artwork_id: Option<i64>,
    /// 库里那件作品的鸟种；鸟种不同就不能替换它。
    /// The archived artwork's species; a different one must not replace it.
    pub existing_class_id: Option<i64>,
    pub peer_source_path: Option<String>,
    pub peer_filename: String,
    pub peer_width: Option<u32>,
    pub peer_height: Option<u32>,
    pub peer_file_size: u64,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct IngestCandidate {
    pub source_path: String,
    pub file_name: String,
    pub file_ext: String,
    pub file_size: u64,
    pub mtime_sec: i64,
    pub content_hash: String,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub shot_at: Option<String>,
    pub subsec_original: Option<String>,
    pub dhash: Option<String>,
    pub lat: Option<f64>,
    pub lon: Option<f64>,
    pub country: Option<String>,
    pub region: Option<String>,
    pub camera: Option<String>,
    pub lens: Option<String>,
    pub focal_mm: Option<f64>,
    pub aperture: Option<String>,
    pub shutter: Option<String>,
    pub iso: Option<u32>,
    pub xmp_title: Option<String>,
    pub xmp_keywords: Vec<String>,
    pub suggested_class_id: Option<i64>,
    pub suggested_species: Option<SpeciesInfo>,
    pub guess_source: GuessSource,
    pub ai_confidence: Option<f64>,
    pub alternatives: Vec<AiAlternative>,
    pub achievement: AchievementPreview,
    pub duplicate_relation: Option<DuplicateRelation>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct InboxSummary {
    pub inbox_dir: Option<String>,
    pub online: bool,
    pub pending_count: usize,
    pub pending_paths: Vec<String>,
    pub truncated: bool,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct IngestProgress {
    pub done: usize,
    pub total: usize,
    pub current: String,
}

pub fn is_supported_artwork(path: &Path) -> bool {
    path.is_file()
        && path
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| SUPPORTED_EXTS.contains(&e.to_ascii_lowercase().as_str()))
}

pub fn file_mtime_sec(meta: &std::fs::Metadata) -> i64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .and_then(|d| i64::try_from(d.as_secs()).ok())
        .unwrap_or(0)
}

/// Streaming xxh3_64 fingerprint encoded as 16-char lowercase hex.
pub fn hash_file(path: &Path) -> std::io::Result<String> {
    let mut f = File::open(path)?;
    let mut hasher = Xxh3::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = f.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(format!("{:016x}", hasher.digest()))
}

pub fn format_dhash_hex(hash: u64) -> String {
    format!("{hash:016x}")
}

pub fn parse_dhash_hex(hex: &str) -> Option<i64> {
    u64::from_str_radix(hex.trim(), 16).ok().map(|v| v as i64)
}

/// Computes a 64-bit orientation-normalized difference hash (9x8 grayscale gradient).
/// Resilient to scaling, JPEG recompression, and minor corner watermarks.
pub fn compute_dhash(path: &Path) -> Option<u64> {
    let thumb_jpeg = crate::thumbs::make_sized(path, 64, None)?;
    let mut dec = turbojpeg::Decompressor::new().ok()?;
    let hdr = dec.read_header(&thumb_jpeg).ok()?;
    if hdr.width == 0 || hdr.height == 0 {
        return None;
    }
    let mut pixels = vec![0u8; hdr.width * hdr.height];
    let img = turbojpeg::Image {
        pixels: pixels.as_mut_slice(),
        width: hdr.width,
        pitch: hdr.width,
        height: hdr.height,
        format: turbojpeg::PixelFormat::GRAY,
    };
    dec.decompress(&thumb_jpeg, img).ok()?;
    Some(dhash_from_gray(&pixels, hdr.width, hdr.height))
}

fn dhash_from_gray(gray: &[u8], w: usize, h: usize) -> u64 {
    let mut grid = [0u32; 9 * 8];
    for gy in 0..8 {
        let y0 = (gy * h) / 8;
        let y1 = (((gy + 1) * h) / 8).max(y0 + 1).min(h);
        for gx in 0..9 {
            let x0 = (gx * w) / 9;
            let x1 = (((gx + 1) * w) / 9).max(x0 + 1).min(w);
            let mut sum = 0u32;
            let mut cnt = 0u32;
            for y in y0..y1 {
                let row = y * w;
                for x in x0..x1 {
                    sum += u32::from(gray[row + x]);
                    cnt += 1;
                }
            }
            grid[gy * 9 + gx] = sum.checked_div(cnt).unwrap_or(0);
        }
    }
    let mut bits = 0u64;
    let mut bit = 0u32;
    for gy in 0..8 {
        for gx in 0..8 {
            if grid[gy * 9 + gx] < grid[gy * 9 + gx + 1] {
                bits |= 1u64 << bit;
            }
            bit += 1;
        }
    }
    bits
}

#[derive(Clone, Debug)]
pub struct PhotoIdentity<'a> {
    pub shot_at: Option<&'a str>,
    pub subsec_original: Option<&'a str>,
    pub camera: Option<&'a str>,
    pub focal_mm: Option<f64>,
    pub iso: Option<u32>,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub dhash: Option<u64>,
}

fn aspect_ratio(w: Option<u32>, h: Option<u32>) -> Option<f64> {
    let (w, h) = (w?, h?);
    if w == 0 || h == 0 {
        return None;
    }
    Some(f64::from(w) / f64::from(h))
}

fn aspect_close(a: PhotoIdentity<'_>, b: PhotoIdentity<'_>, tol: f64) -> bool {
    match (aspect_ratio(a.width, a.height), aspect_ratio(b.width, b.height)) {
        (Some(ra), Some(rb)) => (ra - rb).abs() / ra.max(rb) <= tol,
        _ => true,
    }
}

/// Determines whether two files are different-resolution exports of the exact same finished photo.
/// Guards against 30fps burst frames (via `subsec_original` + dHash) and different-crop exports
/// (via aspect ratio + dHash).
pub fn is_same_photo_different_size(a: &PhotoIdentity<'_>, b: &PhotoIdentity<'_>) -> bool {
    if let (Some(ta), Some(tb)) = (a.shot_at, b.shot_at) {
        if ta != tb {
            return false;
        }
        // Burst guard: same second but different sub-second timestamp → different burst frames.
        if let (Some(sa), Some(sb)) = (a.subsec_original, b.subsec_original)
            && sa.trim() != sb.trim()
        {
            return false;
        }
        if let (Some(ca), Some(cb)) = (a.camera, b.camera)
            && !ca.eq_ignore_ascii_case(cb)
        {
            return false;
        }
        if let (Some(fa), Some(fb)) = (a.focal_mm, b.focal_mm)
            && (fa - fb).abs() > 0.5
        {
            return false;
        }
        if let (Some(ia), Some(ib)) = (a.iso, b.iso)
            && ia != ib
        {
            return false;
        }
        // Recrop guard: 3:2 full-frame vs 4:5 vertical crop should stay separate.
        if !aspect_close(a.clone(), b.clone(), 0.03) {
            return false;
        }
        // Visual framing guard: catches both same-ratio heavy recrops and burst frames without subsec.
        if let (Some(ha), Some(hb)) = (a.dhash, b.dhash) {
            let dist = (ha ^ hb).count_ones();
            let has_matching_subsec = a.subsec_original.is_some() && b.subsec_original.is_some();
            let max_dist = if has_matching_subsec { 12 } else { 6 };
            return dist <= max_dist;
        }
        return true;
    }

    // Fallback when EXIF shot_at was stripped on one side: require strict aspect + perceptual match.
    if let (Some(ha), Some(hb)) = (a.dhash, b.dhash)
        && aspect_ratio(a.width, a.height).is_some()
        && aspect_ratio(b.width, b.height).is_some()
        && aspect_close(a.clone(), b.clone(), 0.02)
    {
        return (ha ^ hb).count_ones() <= 4;
    }
    false
}

/// Returns true when candidate has meaningfully higher resolution (or notably larger file at same dimensions).
pub fn is_higher_resolution(
    cand_w: Option<u32>,
    cand_h: Option<u32>,
    cand_size: u64,
    peer_w: Option<u32>,
    peer_h: Option<u32>,
    peer_size: u64,
) -> bool {
    let cand_px = cand_w.zip(cand_h).map(|(w, h)| u64::from(w) * u64::from(h));
    let peer_px = peer_w.zip(peer_h).map(|(w, h)| u64::from(w) * u64::from(h));
    match (cand_px, peer_px) {
        (Some(cp), Some(pp)) => {
            if cp * 100 > pp * 105 {
                true
            } else if pp * 100 > cp * 105 {
                false
            } else {
                cand_size * 100 > peer_size * 120
            }
        }
        (Some(_), None) => true,
        (None, Some(_)) => false,
        (None, None) => cand_size * 100 > peer_size * 120,
    }
}

struct ExistingMatch {
    artwork_id: i64,
    class_id: i64,
    orig_filename: String,
    width: Option<u32>,
    height: Option<u32>,
    file_size: u64,
}

struct ExistingRow {
    info: ExistingMatch,
    shot_at: Option<String>,
    subsec: Option<String>,
    camera: Option<String>,
    focal: Option<f64>,
    iso: Option<u32>,
    dhash: Option<u64>,
}

fn find_existing_same_photo(conn: &Connection, cand: &PhotoIdentity<'_>) -> Option<ExistingMatch> {
    let mut rows: Vec<ExistingRow> = Vec::new();
    let map_row = |r: &rusqlite::Row<'_>| {
        Ok(ExistingRow {
            info: ExistingMatch {
                artwork_id: r.get(0)?,
                class_id: r.get(1)?,
                orig_filename: r.get(2)?,
                width: r.get::<_, Option<i64>>(3)?.and_then(|v| u32::try_from(v).ok()),
                height: r.get::<_, Option<i64>>(4)?.and_then(|v| u32::try_from(v).ok()),
                file_size: r.get::<_, i64>(5)?.max(0) as u64,
            },
            shot_at: r.get(6)?,
            subsec: r.get(7)?,
            camera: r.get(8)?,
            focal: r.get(9)?,
            iso: r.get::<_, Option<i64>>(10)?.and_then(|v| u32::try_from(v).ok()),
            dhash: r.get::<_, Option<i64>>(11)?.map(|v| v as u64),
        })
    };

    if let Some(shot_at) = cand.shot_at {
        if let Ok(mut stmt) = conn.prepare(
            "SELECT id, class_id, orig_filename, width, height, file_size, shot_at, subsec_original, camera, focal_mm, iso, dhash
             FROM artwork WHERE shot_at = ?1",
        ) && let Ok(iter) = stmt.query_map([shot_at], map_row)
        {
            rows.extend(iter.flatten());
        }
    } else if cand.dhash.is_some()
        && let Ok(mut stmt) = conn.prepare(
            "SELECT id, class_id, orig_filename, width, height, file_size, shot_at, subsec_original, camera, focal_mm, iso, dhash
             FROM artwork WHERE dhash IS NOT NULL",
        )
        && let Ok(iter) = stmt.query_map([], map_row)
    {
        rows.extend(iter.flatten());
    }

    // Prefer the highest-resolution matching existing artwork if multiple exist.
    let mut best: Option<ExistingMatch> = None;
    for row in rows {
        let peer = PhotoIdentity {
            shot_at: row.shot_at.as_deref(),
            subsec_original: row.subsec.as_deref(),
            camera: row.camera.as_deref(),
            focal_mm: row.focal,
            iso: row.iso,
            width: row.info.width,
            height: row.info.height,
            dhash: row.dhash,
        };
        if is_same_photo_different_size(cand, &peer) {
            let replace = match &best {
                None => true,
                Some(b) => is_higher_resolution(
                    row.info.width,
                    row.info.height,
                    row.info.file_size,
                    b.width,
                    b.height,
                    b.file_size,
                ),
            };
            if replace {
                best = Some(row.info);
            }
        }
    }
    best
}

fn annotate_batch_duplicates(candidates: &mut [IngestCandidate]) {
    let n = candidates.len();
    if n < 2 {
        return;
    }
    let parsed_hashes: Vec<Option<u64>> = candidates
        .iter()
        .map(|c| c.dhash.as_deref().and_then(parse_dhash_hex).map(|v| v as u64))
        .collect();

    // For each candidate, check if there is a strictly larger sibling in the same batch.
    let mut batch_larger: Vec<Option<usize>> = vec![None; n];
    for i in 0..n {
        let id_i = PhotoIdentity {
            shot_at: candidates[i].shot_at.as_deref(),
            subsec_original: candidates[i].subsec_original.as_deref(),
            camera: candidates[i].camera.as_deref(),
            focal_mm: candidates[i].focal_mm,
            iso: candidates[i].iso,
            width: candidates[i].width,
            height: candidates[i].height,
            dhash: parsed_hashes[i],
        };
        for j in 0..n {
            if i == j {
                continue;
            }
            let id_j = PhotoIdentity {
                shot_at: candidates[j].shot_at.as_deref(),
                subsec_original: candidates[j].subsec_original.as_deref(),
                camera: candidates[j].camera.as_deref(),
                focal_mm: candidates[j].focal_mm,
                iso: candidates[j].iso,
                width: candidates[j].width,
                height: candidates[j].height,
                dhash: parsed_hashes[j],
            };
            if !is_same_photo_different_size(&id_i, &id_j) {
                continue;
            }
            let j_larger = is_higher_resolution(
                candidates[j].width,
                candidates[j].height,
                candidates[j].file_size,
                candidates[i].width,
                candidates[i].height,
                candidates[i].file_size,
            );
            let i_larger = is_higher_resolution(
                candidates[i].width,
                candidates[i].height,
                candidates[i].file_size,
                candidates[j].width,
                candidates[j].height,
                candidates[j].file_size,
            );
            // If strictly larger, or equal size and earlier index wins, mark i as smaller than j.
            if j_larger || (!i_larger && j < i) {
                let take = match batch_larger[i] {
                    None => true,
                    Some(prev) => is_higher_resolution(
                        candidates[j].width,
                        candidates[j].height,
                        candidates[j].file_size,
                        candidates[prev].width,
                        candidates[prev].height,
                        candidates[prev].file_size,
                    ),
                };
                if take {
                    batch_larger[i] = Some(j);
                }
            }
        }
    }

    for i in 0..n {
        if let Some(larger_idx) = batch_larger[i] {
            let larger = &candidates[larger_idx];
            candidates[i].duplicate_relation = Some(DuplicateRelation {
                kind: DuplicateKind::SmallerInBatch,
                existing_artwork_id: None,
                existing_class_id: None,
                peer_source_path: Some(larger.source_path.clone()),
                peer_filename: larger.file_name.clone(),
                peer_width: larger.width,
                peer_height: larger.height,
                peer_file_size: larger.file_size,
            });
        }
    }
}

/// Fast inbox check: lists unarchived files in `inbox_dir` without running AI.
/// Uses `inbox_seen(source_path, file_size, mtime_sec)` to skip already-processed files in O(1).
pub fn scan_inbox_summary(db: &AtlasDb) -> InboxSummary {
    let cfg = {
        let conn = db.lock();
        load_config(&conn)
    };
    let Some(inbox_str) = cfg.inbox_dir.clone() else {
        return InboxSummary { inbox_dir: None, online: false, pending_count: 0, pending_paths: vec![], truncated: false };
    };
    let inbox = PathBuf::from(&inbox_str);
    if !inbox.is_dir() {
        return InboxSummary {
            inbox_dir: Some(inbox_str),
            online: false,
            pending_count: 0,
            pending_paths: vec![],
            truncated: false,
        };
    }

    let inbox_canon = std::fs::canonicalize(&inbox).unwrap_or(inbox.clone());
    let archive_canon = cfg
        .archive_root
        .as_deref()
        .map(Path::new)
        .filter(|p| p.is_dir())
        .and_then(|p| std::fs::canonicalize(p).ok());
    let same_dir = archive_canon.as_ref().is_some_and(|a| a == &inbox_canon);

    let mut raw_files: Vec<PathBuf> = Vec::new();

    if same_dir {
        // In-place mode: only inspect top-level unorganized files so we never re-scan species subfolders.
        if let Ok(rd) = std::fs::read_dir(&inbox_canon) {
            for e in rd.flatten() {
                let p = e.path();
                if p.file_name().is_some_and(|n| n.to_string_lossy().starts_with('.')) {
                    continue;
                }
                if is_supported_artwork(&p) {
                    raw_files.push(p);
                }
            }
        }
    } else {
        let mut stack = vec![inbox_canon.clone()];
        while let Some(dir) = stack.pop() {
            let Ok(rd) = std::fs::read_dir(&dir) else { continue };
            for e in rd.flatten() {
                let p = e.path();
                if p.file_name().is_some_and(|n| n.to_string_lossy().starts_with('.')) {
                    continue;
                }
                if p.is_dir() {
                    // Never descend into archive_root if it sits inside inbox_dir.
                    if let Some(ar) = &archive_canon
                        && std::fs::canonicalize(&p).ok().as_ref() == Some(ar)
                    {
                        continue;
                    }
                    stack.push(p);
                } else if is_supported_artwork(&p) {
                    raw_files.push(p);
                }
            }
        }
    }
    raw_files.sort();

    let conn = db.lock();
    let mut pending = Vec::new();
    let mut truncated = false;
    for path in raw_files {
        let Ok(meta) = std::fs::metadata(&path) else { continue };
        let size = meta.len();
        let mtime = file_mtime_sec(&meta);
        let p_str = path.to_string_lossy().into_owned();
        if is_seen_fast(&conn, &p_str, size, mtime) {
            continue;
        }
        if pending.len() == MAX_SCAN_FILES {
            truncated = true;
            break;
        }
        pending.push(p_str);
    }

    InboxSummary {
        inbox_dir: Some(inbox_str),
        online: true,
        pending_count: pending.len(),
        pending_paths: pending,
        truncated,
    }
}

fn is_seen_fast(conn: &Connection, source_path: &str, file_size: u64, mtime_sec: i64) -> bool {
    conn.query_row(
        "SELECT 1 FROM inbox_seen WHERE source_path = ?1 AND file_size = ?2 AND mtime_sec = ?3",
        params![source_path, file_size as i64, mtime_sec],
        |_| Ok(()),
    )
    .optional()
    .ok()
    .flatten()
    .is_some()
}

pub fn content_hash_exists(conn: &Connection, hash: &str) -> bool {
    conn.query_row("SELECT 1 FROM artwork WHERE content_hash = ?1", [hash], |_| Ok(()))
        .optional()
        .ok()
        .flatten()
        .is_some()
}

pub fn achievement_for_class(conn: &Connection, class_id: Option<i64>) -> AchievementPreview {
    let Some(cid) = class_id else {
        return AchievementPreview::Unknown;
    };
    let has_art: bool = conn
        .query_row("SELECT EXISTS(SELECT 1 FROM artwork WHERE class_id = ?1)", [cid], |r| r.get::<_, i64>(0))
        .unwrap_or(0)
        != 0;
    if has_art {
        return AchievementPreview::ExistingArtwork;
    }
    let has_rec: bool = conn
        .query_row("SELECT EXISTS(SELECT 1 FROM field_record WHERE class_id = ?1)", [cid], |r| r.get::<_, i64>(0))
        .unwrap_or(0)
        != 0;
    if has_rec { AchievementPreview::UpgradeFromRecord } else { AchievementPreview::NewSpecies }
}

fn format_aperture(f: Option<(u32, u32)>) -> Option<String> {
    let (n, d) = f?;
    if d == 0 || n == 0 {
        return None;
    }
    let val = f64::from(n) / f64::from(d);
    if (val - val.round()).abs() < 0.05 {
        Some(format!("f/{:.0}", val.round()))
    } else {
        Some(format!("f/{val:.1}"))
    }
}

fn format_shutter(exp: Option<(u32, u32)>) -> Option<String> {
    let (n, d) = exp?;
    if d == 0 || n == 0 {
        return None;
    }
    if n < d {
        let denom = (f64::from(d) / f64::from(n)).round() as u32;
        Some(format!("1/{denom}s"))
    } else {
        let secs = f64::from(n) / f64::from(d);
        if (secs - secs.round()).abs() < 0.05 {
            Some(format!("{:.0}s", secs.round()))
        } else {
            Some(format!("{secs:.1}s"))
        }
    }
}

fn format_focal(fl: Option<(u32, u32)>) -> Option<f64> {
    let (n, d) = fl?;
    if d == 0 || n == 0 {
        return None;
    }
    Some((f64::from(n) / f64::from(d) * 10.0).round() / 10.0)
}

fn read_xmp_for_file(path: &Path) -> Option<bv_xmp::ReadMeta> {
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    if ext == "jpg" || ext == "jpeg" {
        let bytes = std::fs::read(path).ok()?;
        let packet = bv_xmp::jpeg_xmp_packet(&mut Cursor::new(&bytes)).ok()??;
        bv_xmp::read_meta(&packet).ok()
    } else {
        let sidecar = path.with_extension("xmp");
        if sidecar.is_file() {
            let xml = std::fs::read_to_string(&sidecar).ok()?;
            bv_xmp::read_meta(&xml).ok()
        } else {
            None
        }
    }
}

/// Prepares dropped or inbox files for the 5-second review modal.
/// Automatically skips files whose `content_hash` is already archived, and optionally
/// runs warm BirdID on files that have no species in XMP.
pub fn prepare_files(
    db: &AtlasDb,
    geo: &Geo,
    paths: &[PathBuf],
    run_ai: bool,
    sp_cfg: Option<&SuperPickyConfig>,
    worker: Option<&Arc<EngineWorker>>,
    mut on_progress: impl FnMut(IngestProgress),
) -> (Vec<IngestCandidate>, usize) {
    // Expand directories if user dropped a folder.
    let mut files: Vec<PathBuf> = Vec::new();
    let mut seen_paths = HashSet::new();
    for p in paths {
        if p.is_dir() {
            for entry in walkdir::WalkDir::new(p).max_depth(4).into_iter().flatten() {
                let ep = entry.path().to_path_buf();
                if !ep.file_name().is_some_and(|n| n.to_string_lossy().starts_with('.'))
                    && is_supported_artwork(&ep)
                    && seen_paths.insert(ep.clone())
                {
                    files.push(ep);
                }
            }
        } else if is_supported_artwork(p) && seen_paths.insert(p.clone()) {
            files.push(p.clone());
        }
    }
    files.sort();

    let total = files.len();
    let mut candidates = Vec::new();
    let mut skipped_duplicates = 0usize;

    for (idx, path) in files.iter().enumerate() {
        // 名额按候选数算：放在去重之后，已归档的文件不会把新文件挤出去。
        // The limit counts candidates, after de-duplication, so archived files never crowd out new ones.
        if candidates.len() == MAX_SCAN_FILES {
            break;
        }
        let file_name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        on_progress(IngestProgress { done: idx, total, current: file_name.clone() });

        let Ok(meta) = std::fs::metadata(path) else { continue };
        let file_size = meta.len();
        let mtime_sec = file_mtime_sec(&meta);
        let Ok(content_hash) = hash_file(path) else { continue };
        let source_path = path.to_string_lossy().into_owned();

        // Tier 2 deduplication: content hash already in `artwork`.
        {
            let conn = db.lock();
            if content_hash_exists(&conn, &content_hash) {
                let _ = conn.execute(
                    "INSERT INTO inbox_seen(source_path, file_size, mtime_sec, content_hash, status, seen_at)
                     VALUES (?1, ?2, ?3, ?4, 'archived', strftime('%Y-%m-%dT%H:%M:%SZ','now'))
                     ON CONFLICT(source_path) DO UPDATE SET file_size=excluded.file_size, mtime_sec=excluded.mtime_sec, content_hash=excluded.content_hash, status='archived'",
                    params![source_path, file_size as i64, mtime_sec, content_hash],
                );
                skipped_duplicates += 1;
                continue;
            }
        }

        let file_ext = path
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.to_ascii_lowercase())
            .unwrap_or_else(|| "jpg".into());

        // EXIF extraction via bv-preview
        let (width, height, shot_at, subsec_original, lat, lon, camera, lens, focal_mm, aperture, shutter, iso) =
            match bv_preview::RawFile::open(path) {
                Ok(raw) => {
                    let info = raw.info();
                    let dims = info.full_size.or_else(|| info.largest().map(|j| (j.width, j.height)));
                    let m = &info.meta;
                    (
                        dims.map(|d| d.0),
                        dims.map(|d| d.1),
                        m.taken.as_deref().and_then(normalize_exif_datetime),
                        m.subsec_original.clone().filter(|s| !s.trim().is_empty()),
                        m.gps_lat.filter(|v| v.is_finite()),
                        m.gps_lon.filter(|v| v.is_finite()),
                        m.model.clone().or_else(|| m.make.clone()),
                        m.lens.clone(),
                        format_focal(m.focal_length),
                        format_aperture(m.f_number),
                        format_shutter(m.exposure),
                        m.iso,
                    )
                }
                Err(_) => (None, None, None, None, None, None, None, None, None, None, None, None),
            };

        let dhash_u64 = compute_dhash(path);
        let dhash = dhash_u64.map(format_dhash_hex);

        let (country, region) = match (lat, lon) {
            (Some(la), Some(lo)) => {
                let loc = geo.locate(la, lo);
                (loc.country, loc.region)
            }
            _ => (None, None),
        };

        // XMP extraction via bv-xmp
        let xmp = read_xmp_for_file(path);
        let xmp_title = xmp.as_ref().and_then(|x| x.title.clone());
        let xmp_keywords = xmp.as_ref().map(|x| x.keywords.clone()).unwrap_or_default();

        let mut labels = Vec::new();
        if let Some(t) = &xmp_title {
            labels.push(t.clone());
        }
        labels.extend(xmp_keywords.iter().cloned());

        let (mut suggested_class_id, mut guess_source) = {
            let conn = db.lock();
            if let Some(cid) = match_from_labels(&conn, &labels) {
                (Some(cid), GuessSource::Xmp)
            } else {
                // Fallback: try filename stem or parent folder name
                let stem = path.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
                let parent = path
                    .parent()
                    .and_then(|p| p.file_name())
                    .map(|s| s.to_string_lossy().into_owned())
                    .unwrap_or_default();
                if let Some(cid) = match_from_labels(&conn, &[stem, parent]) {
                    (Some(cid), GuessSource::Filename)
                } else {
                    (None, GuessSource::None)
                }
            }
        };

        let mut ai_confidence = None;
        let mut alternatives = Vec::new();

        // Run warm AI BirdID when XMP/filename did not yield a species
        if suggested_class_id.is_none()
            && run_ai
            && let Some(cfg) = sp_cfg
            && !cfg.program.trim().is_empty()
        {
            let opts = IdentifyOptions {
                top: Some(5),
                use_yolo: true,
                use_gps: true,
                use_ebird: true,
                country: country.clone(),
                region: region.clone(),
            };
            let id_res = match worker.and_then(|w| w.identify(cfg, path, &opts).ok().flatten()) {
                Some(r) => Ok(r),
                None => superpicky_engine::identify(cfg, path, &opts),
            };
            if let Ok(res) = id_res {
                let conn = db.lock();
                for cand in res.results {
                    let Some(cid) = candidate_class_id(&conn, &cand) else { continue };
                    let conf = if cand.confidence > 1.0 {
                        (cand.confidence / 100.0).min(1.0)
                    } else {
                        cand.confidence.clamp(0.0, 1.0)
                    };
                    if suggested_class_id.is_none() {
                        suggested_class_id = Some(cid);
                        ai_confidence = Some(conf);
                        guess_source = GuessSource::Ai;
                    } else if !alternatives.iter().any(|a: &AiAlternative| a.class_id == cid)
                        && Some(cid) != suggested_class_id
                        && alternatives.len() < 4
                        && let Some(sp) = species(&conn, cid)
                    {
                        alternatives.push(AiAlternative {
                            class_id: cid,
                            en: sp.en,
                            zh: sp.zh,
                            confidence: conf,
                        });
                    }
                }
            }
        }

        // Check against already-archived artworks for same-photo different-resolution match.
        let duplicate_relation = {
            let conn = db.lock();
            let ident = PhotoIdentity {
                shot_at: shot_at.as_deref(),
                subsec_original: subsec_original.as_deref(),
                camera: camera.as_deref(),
                focal_mm,
                iso,
                width,
                height,
                dhash: dhash_u64,
            };
            find_existing_same_photo(&conn, &ident).map(|m| {
                if suggested_class_id.is_none() {
                    suggested_class_id = Some(m.class_id);
                }
                let kind = if is_higher_resolution(width, height, file_size, m.width, m.height, m.file_size) {
                    DuplicateKind::UpgradeExisting
                } else {
                    DuplicateKind::SmallerThanExisting
                };
                DuplicateRelation {
                    kind,
                    existing_artwork_id: Some(m.artwork_id),
                    existing_class_id: Some(m.class_id),
                    peer_source_path: None,
                    peer_filename: m.orig_filename,
                    peer_width: m.width,
                    peer_height: m.height,
                    peer_file_size: m.file_size,
                }
            })
        };

        let (suggested_species, achievement) = {
            let conn = db.lock();
            (
                suggested_class_id.and_then(|cid| species(&conn, cid)),
                achievement_for_class(&conn, suggested_class_id),
            )
        };

        candidates.push(IngestCandidate {
            source_path,
            file_name,
            file_ext,
            file_size,
            mtime_sec,
            content_hash,
            width,
            height,
            shot_at,
            subsec_original,
            dhash,
            lat,
            lon,
            country,
            region,
            camera,
            lens,
            focal_mm,
            aperture,
            shutter,
            iso,
            xmp_title,
            xmp_keywords,
            suggested_class_id,
            suggested_species,
            guess_source,
            ai_confidence,
            alternatives,
            achievement,
            duplicate_relation,
        });
    }

    annotate_batch_duplicates(&mut candidates);
    on_progress(IngestProgress { done: total, total, current: String::new() });
    (candidates, skipped_duplicates)
}

/// Marks a source file in the inbox as ignored so it won't prompt again.
pub fn ignore_inbox_file(db: &AtlasDb, source_path: &str) -> Result<(), String> {
    let p = Path::new(source_path);
    let (file_size, mtime_sec, hash) = match std::fs::metadata(p) {
        Ok(m) => (m.len(), file_mtime_sec(&m), hash_file(p).unwrap_or_default()),
        Err(_) => (0, 0, String::new()),
    };
    let conn = db.lock();
    conn.execute(
        "INSERT INTO inbox_seen(source_path, file_size, mtime_sec, content_hash, status, seen_at)
         VALUES (?1, ?2, ?3, ?4, 'ignored', strftime('%Y-%m-%dT%H:%M:%SZ','now'))
         ON CONFLICT(source_path) DO UPDATE SET file_size=excluded.file_size, mtime_sec=excluded.mtime_sec, status='ignored', seen_at=excluded.seen_at",
        params![source_path, file_size as i64, mtime_sec, hash],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testutil::TempDir;

    #[test]
    fn fast_inbox_dedup_skips_archived_copy_mode() {
        let dir = TempDir::new("atlas-inbox");
        let inbox = dir.path().join("inbox");
        let archive = dir.path().join("archive");
        std::fs::create_dir_all(&inbox).unwrap();
        std::fs::create_dir_all(&archive).unwrap();

        let jpg = inbox.join("笑翠鸟_001.jpg");
        std::fs::write(&jpg, b"\xFF\xD8\xFF\xD9test-jpeg-bytes").unwrap();

        let db = AtlasDb::open_test(dir.path().join("rec"));
        {
            let conn = db.lock();
            let mut cfg = load_config(&conn);
            cfg.inbox_dir = Some(inbox.to_string_lossy().into_owned());
            cfg.archive_root = Some(archive.to_string_lossy().into_owned());
            super::super::db::save_config(&conn, &cfg).unwrap();
        }

        let summary1 = scan_inbox_summary(&db);
        assert_eq!(summary1.pending_count, 1);

        let (cands, dupes) = prepare_files(&db, &Geo::empty(), std::slice::from_ref(&jpg), false, None, None, |_| {});
        assert_eq!(dupes, 0);
        assert_eq!(cands.len(), 1);
        assert_eq!(cands[0].suggested_class_id, Some(102));
        assert_eq!(cands[0].guess_source, GuessSource::Filename);
        assert_eq!(cands[0].achievement, AchievementPreview::NewSpecies);

        // Ignore it → inbox summary skips it immediately.
        ignore_inbox_file(&db, &summary1.pending_paths[0]).unwrap();
        let summary2 = scan_inbox_summary(&db);
        assert_eq!(summary2.pending_count, 0);
    }

    #[test]
    fn ai_candidate_is_matched_by_name_not_by_the_engines_class_id() {
        let dir = TempDir::new("atlas-ai-id");
        let db = AtlasDb::open_test(dir.path().join("rec"));
        let conn = db.lock();
        // 引擎的 101 是模型下标，这里的 101 是另一种鸟 / The engine's 101 is a model index, not our 101.
        let mut cand: IdentifyCandidate = serde_json::from_value(serde_json::json!({
            "en_name": "Sacred Kingfisher", "cn_name": "白眉翡翠",
            "scientific_name": "Todiramphus sanctus", "confidence": 98.7, "class_id": 101
        }))
        .unwrap();
        assert_eq!(candidate_class_id(&conn, &cand), Some(103));
        cand.en_name = None;
        cand.scientific_name = None;
        assert_eq!(candidate_class_id(&conn, &cand), Some(103));
        cand.cn_name = None;
        assert_eq!(candidate_class_id(&conn, &cand), None);
    }

    fn inbox_db(dir: &TempDir) -> (AtlasDb, PathBuf) {
        let inbox = dir.path().join("inbox");
        std::fs::create_dir_all(&inbox).unwrap();
        let inbox = std::fs::canonicalize(&inbox).unwrap();
        let db = AtlasDb::open_test(dir.path().join("rec"));
        {
            let conn = db.lock();
            let mut cfg = load_config(&conn);
            cfg.inbox_dir = Some(inbox.to_string_lossy().into_owned());
            super::super::db::save_config(&conn, &cfg).unwrap();
        }
        (db, inbox)
    }

    #[test]
    fn scan_finds_new_files_behind_many_handled_ones() {
        let dir = TempDir::new("atlas-cap-scan");
        let (db, inbox) = inbox_db(&dir);
        for i in 0..MAX_SCAN_FILES * 4 {
            let p = inbox.join(format!("{i:05}.jpg"));
            std::fs::write(&p, format!("old{i}")).unwrap();
            ignore_inbox_file(&db, &p.to_string_lossy()).unwrap();
        }
        for i in 0..20 {
            std::fs::write(inbox.join(format!("new{i:02}.jpg")), format!("new{i}")).unwrap();
        }
        let s = scan_inbox_summary(&db);
        assert_eq!(s.pending_count, 20);
        assert!(!s.truncated);
    }

    #[test]
    fn scan_limits_the_pending_list_and_says_so() {
        let dir = TempDir::new("atlas-cap-pending");
        let (db, inbox) = inbox_db(&dir);
        for i in 0..MAX_SCAN_FILES + 3 {
            std::fs::write(inbox.join(format!("{i:05}.jpg")), format!("new{i}")).unwrap();
        }
        let s = scan_inbox_summary(&db);
        assert_eq!(s.pending_count, MAX_SCAN_FILES);
        assert_eq!(s.pending_paths.len(), MAX_SCAN_FILES);
        assert!(s.truncated);
    }

    #[test]
    fn folder_import_reaches_new_files_behind_archived_ones() {
        let dir = TempDir::new("atlas-cap-folder");
        let (db, inbox) = inbox_db(&dir);
        for i in 0..MAX_SCAN_FILES {
            let p = inbox.join(format!("{i:05}.jpg"));
            std::fs::write(&p, format!("old{i}")).unwrap();
            db.lock()
                .execute(
                    "INSERT INTO artwork(content_hash, file_rel, orig_filename, file_ext, file_size, class_id, archived_at)
                     VALUES (?1, ?2, ?2, 'jpg', 1, 101, '2026-01-01')",
                    params![hash_file(&p).unwrap(), format!("{i}.jpg")],
                )
                .unwrap();
        }
        std::fs::write(inbox.join("zzz_new.jpg"), b"brand new").unwrap();
        let (cands, dupes) = prepare_files(&db, &Geo::empty(), std::slice::from_ref(&inbox), false, None, None, |_| {});
        assert_eq!(dupes, MAX_SCAN_FILES);
        assert_eq!(cands.len(), 1);
        assert_eq!(cands[0].file_name, "zzz_new.jpg");
    }

    #[test]
    fn same_photo_detection_distinguishes_resizes_from_bursts_and_recrops() {
        let base = PhotoIdentity {
            shot_at: Some("2026-05-01T07:12:04"),
            subsec_original: Some("38"),
            camera: Some("SONY ILCE-1"),
            focal_mm: Some(600.0),
            iso: Some(800),
            width: Some(6000),
            height: Some(4000),
            dhash: Some(0x0123_4567_89ab_cdef),
        };
        // Same photo resized to 2048px web export (minor 2-bit dHash drift)
        let web_resize = PhotoIdentity {
            width: Some(2048),
            height: Some(1365),
            dhash: Some(0x0123_4567_89ab_cdec),
            ..base.clone()
        };
        assert!(is_same_photo_different_size(&base, &web_resize));
        assert!(is_higher_resolution(Some(6000), Some(4000), 12_000_000, Some(2048), Some(1365), 600_000));
        assert!(!is_higher_resolution(Some(2048), Some(1365), 600_000, Some(6000), Some(4000), 12_000_000));

        // 30fps burst shot in the same second with different subsec → NOT same photo
        let burst_next = PhotoIdentity { subsec_original: Some("41"), ..web_resize.clone() };
        assert!(!is_same_photo_different_size(&base, &burst_next));

        // 4:5 vertical recrop of the same RAW → NOT same photo
        let vertical_crop = PhotoIdentity { width: Some(2400), height: Some(3000), ..base.clone() };
        assert!(!is_same_photo_different_size(&base, &vertical_crop));

        // Stripped EXIF web copy with matching aspect ratio + very close dHash → matches
        let stripped = PhotoIdentity {
            shot_at: None,
            subsec_original: None,
            camera: None,
            focal_mm: None,
            iso: None,
            width: Some(2048),
            height: Some(1365),
            dhash: Some(0x0123_4567_89ab_cdee),
        };
        assert!(is_same_photo_different_size(&base, &stripped));
    }
}
