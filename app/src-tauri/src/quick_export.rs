//! Quick Export engine: extracts full-res embedded JPEG (or reads standalone JPEG),
//! applies orientation & SIMD downscaling, composites optional RGBA text watermark,
//! enforces GPS privacy policy, and writes JPEG atomically with progress & cancel.

use std::collections::{BTreeSet, HashMap};
use std::fs::{self, File};
use std::io::{self, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};

use base64::Engine as _;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, State};

use crate::marks::Store;
use crate::thumbs::Thumbs;

static EXPORT_CANCEL: AtomicBool = AtomicBool::new(false);
static EXPORT_TMP_SEQ: AtomicU64 = AtomicU64::new(1);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum WatermarkPosition {
    TopLeft,
    TopCenter,
    TopRight,
    MidLeft,
    Center,
    MidRight,
    BottomLeft,
    BottomCenter,
    BottomRight,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum MetadataMode {
    StripGps,
    #[default]
    KeepAll,
    StripAll,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ExportConflictMode {
    #[default]
    AutoSuffix,
    Overwrite,
    Skip,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WatermarkStamp {
    pub width: u32,
    pub height: u32,
    /// The photo long-edge (px) at which this stamp was pre-rendered.
    pub base_long_edge: u32,
    pub position: WatermarkPosition,
    pub margin_pct: f64,
    /// Tight-cropped straight-alpha RGBA bytes (`width * height * 4`), base64-encoded.
    pub rgba_base64: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuickExportRequest {
    pub generation: u64,
    pub indices: Vec<u32>,
    /// Destination directory; if empty, uses `<first_photo_dir>/Export`.
    pub output_dir: String,
    /// Max long edge in pixels; `None` or `0` keeps original resolution.
    pub max_long_edge: Option<u32>,
    /// JPEG quality 60–100 (clamped).
    pub quality: i32,
    #[serde(default)]
    pub metadata_mode: MetadataMode,
    #[serde(default)]
    pub conflict_mode: ExportConflictMode,
    /// Shared watermark stamp applied to all photos when `per_item_watermarks` has no entry.
    pub watermark: Option<WatermarkStamp>,
    /// Optional per-photo watermark stamps keyed by entry index (when template uses EXIF/species tokens).
    #[serde(default)]
    pub per_item_watermarks: HashMap<u32, WatermarkStamp>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuickExportProgress {
    pub done: usize,
    pub total: usize,
    pub current_file: String,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuickExportReport {
    pub exported: usize,
    pub skipped: usize,
    pub cancelled: bool,
    pub output_dir: String,
    pub failed: Vec<(String, String)>,
}

struct DecodedStamp {
    width: u32,
    height: u32,
    base_long_edge: u32,
    position: WatermarkPosition,
    margin_pct: f64,
    rgba: Vec<u8>,
}

impl DecodedStamp {
    fn from_req(s: &WatermarkStamp) -> Result<Self, String> {
        if s.width == 0 || s.height == 0 || s.width > 8192 || s.height > 8192 {
            return Err("invalid watermark dimensions".into());
        }
        let rgba = base64::engine::general_purpose::STANDARD
            .decode(&s.rgba_base64)
            .map_err(|e| format!("invalid watermark base64: {e}"))?;
        let expected = (s.width as usize)
            .checked_mul(s.height as usize)
            .and_then(|n| n.checked_mul(4))
            .ok_or("watermark size overflow")?;
        if rgba.len() != expected {
            return Err(format!("watermark byte length mismatch: {} != {}", rgba.len(), expected));
        }
        Ok(Self {
            width: s.width,
            height: s.height,
            base_long_edge: s.base_long_edge.max(1),
            position: s.position,
            margin_pct: s.margin_pct.clamp(0.0, 25.0),
            rgba,
        })
    }
}

/// Bilinear RGBA resize for adapting a pre-rendered watermark stamp to different photo resolutions.
fn resize_rgba(src: &[u8], sw: u32, sh: u32, dw: u32, dh: u32) -> Vec<u8> {
    if sw == dw && sh == dh {
        return src.to_vec();
    }
    let mut dst = vec![0u8; (dw as usize) * (dh as usize) * 4];
    let x_scale = (sw as f64) / (dw as f64);
    let y_scale = (sh as f64) / (dh as f64);
    for dy in 0..dh {
        let sy = ((dy as f64 + 0.5) * y_scale - 0.5).clamp(0.0, (sh - 1) as f64);
        let y0 = sy.floor() as u32;
        let y1 = (y0 + 1).min(sh - 1);
        let fy = sy - y0 as f64;
        for dx in 0..dw {
            let sx = ((dx as f64 + 0.5) * x_scale - 0.5).clamp(0.0, (sw - 1) as f64);
            let x0 = sx.floor() as u32;
            let x1 = (x0 + 1).min(sw - 1);
            let fx = sx - x0 as f64;

            let i00 = ((y0 * sw + x0) * 4) as usize;
            let i10 = ((y0 * sw + x1) * 4) as usize;
            let i01 = ((y1 * sw + x0) * 4) as usize;
            let i11 = ((y1 * sw + x1) * 4) as usize;
            let di = ((dy * dw + dx) * 4) as usize;

            let w00 = (1.0 - fx) * (1.0 - fy);
            let w10 = fx * (1.0 - fy);
            let w01 = (1.0 - fx) * fy;
            let w11 = fx * fy;

            for c in 0..4 {
                let v = src[i00 + c] as f64 * w00
                    + src[i10 + c] as f64 * w10
                    + src[i01 + c] as f64 * w01
                    + src[i11 + c] as f64 * w11;
                dst[di + c] = v.round().clamp(0.0, 255.0) as u8;
            }
        }
    }
    dst
}

/// Computes top-left `(x, y)` coordinates for placing a `(wm_w, wm_h)` stamp on `(img_w, img_h)`.
pub fn watermark_origin(
    img_w: u32,
    img_h: u32,
    wm_w: u32,
    wm_h: u32,
    pos: WatermarkPosition,
    margin_pct: f64,
) -> (u32, u32) {
    let margin = ((img_w.min(img_h) as f64) * (margin_pct / 100.0)).round() as u32;
    let max_x = img_w.saturating_sub(wm_w);
    let max_y = img_h.saturating_sub(wm_h);
    let x = match pos {
        WatermarkPosition::TopLeft | WatermarkPosition::MidLeft | WatermarkPosition::BottomLeft => {
            margin.min(max_x)
        }
        WatermarkPosition::TopCenter | WatermarkPosition::Center | WatermarkPosition::BottomCenter => {
            max_x / 2
        }
        WatermarkPosition::TopRight | WatermarkPosition::MidRight | WatermarkPosition::BottomRight => {
            max_x.saturating_sub(margin)
        }
    };
    let y = match pos {
        WatermarkPosition::TopLeft | WatermarkPosition::TopCenter | WatermarkPosition::TopRight => {
            margin.min(max_y)
        }
        WatermarkPosition::MidLeft | WatermarkPosition::Center | WatermarkPosition::MidRight => {
            max_y / 2
        }
        WatermarkPosition::BottomLeft | WatermarkPosition::BottomCenter | WatermarkPosition::BottomRight => {
            max_y.saturating_sub(margin)
        }
    };
    (x, y)
}

/// Alpha-composites a straight-alpha RGBA watermark onto an RGB image buffer in place.
pub fn composite_rgba_onto_rgb(
    rgb: &mut [u8],
    img_size: (u32, u32),
    rgba: &[u8],
    wm_size: (u32, u32),
    origin: (u32, u32),
) {
    let (img_w, img_h) = img_size;
    let (wm_w, wm_h) = wm_size;
    let (ox, oy) = origin;
    for wy in 0..wm_h {
        let iy = oy + wy;
        if iy >= img_h {
            break;
        }
        for wx in 0..wm_w {
            let ix = ox + wx;
            if ix >= img_w {
                break;
            }
            let si = ((wy * wm_w + wx) * 4) as usize;
            let a = rgba[si + 3] as u32;
            if a == 0 {
                continue;
            }
            let di = ((iy * img_w + ix) * 3) as usize;
            if a == 255 {
                rgb[di] = rgba[si];
                rgb[di + 1] = rgba[si + 1];
                rgb[di + 2] = rgba[si + 2];
            } else {
                let inv = 255 - a;
                rgb[di] = ((rgba[si] as u32 * a + rgb[di] as u32 * inv + 127) / 255) as u8;
                rgb[di + 1] = ((rgba[si + 1] as u32 * a + rgb[di + 1] as u32 * inv + 127) / 255) as u8;
                rgb[di + 2] = ((rgba[si + 2] as u32 * a + rgb[di + 2] as u32 * inv + 127) / 255) as u8;
            }
        }
    }
}

fn apply_watermark(rgb: &mut [u8], img_w: u32, img_h: u32, stamp: &DecodedStamp) {
    let long = img_w.max(img_h);
    let mut scale = (long as f64) / (stamp.base_long_edge as f64);
    let margin = ((img_w.min(img_h) as f64) * (stamp.margin_pct / 100.0)).round();
    let avail_w = ((img_w as f64) - margin * 2.0).max(16.0);
    let avail_h = ((img_h as f64) - margin * 2.0).max(16.0);
    if (stamp.width as f64) * scale > avail_w {
        scale = avail_w / (stamp.width as f64);
    }
    if (stamp.height as f64) * scale > avail_h {
        scale = avail_h / (stamp.height as f64);
    }

    let dw = ((stamp.width as f64) * scale).round().max(1.0) as u32;
    let dh = ((stamp.height as f64) * scale).round().max(1.0) as u32;

    let resized;
    let (wm_buf, wm_w, wm_h) = if (dw, dh) == (stamp.width, stamp.height) {
        (stamp.rgba.as_slice(), stamp.width, stamp.height)
    } else {
        resized = resize_rgba(&stamp.rgba, stamp.width, stamp.height, dw, dh);
        (resized.as_slice(), dw, dh)
    };
    let (ox, oy) = watermark_origin(img_w, img_h, wm_w, wm_h, stamp.position, stamp.margin_pct);
    composite_rgba_onto_rgb(rgb, (img_w, img_h), wm_buf, (wm_w, wm_h), (ox, oy));
}

fn is_jpeg(p: &Path) -> bool {
    p.extension().is_some_and(|e| e.eq_ignore_ascii_case("jpg") || e.eq_ignore_ascii_case("jpeg"))
}

fn read_source_xmp(path: &Path, known_xmp: Option<&Path>) -> Option<String> {
    if is_jpeg(path) {
        let mut r = BufReader::new(File::open(path).ok()?);
        if let Ok(Some(xml)) = bv_xmp::jpeg_xmp_packet(&mut r) {
            return Some(xml);
        }
    }
    let sc = known_xmp
        .filter(|p| p.exists())
        .map(Path::to_path_buf)
        .or_else(|| {
            ["xmp", "XMP"]
                .into_iter()
                .map(|e| path.with_extension(e))
                .find(|p| p.exists())
        })?;
    if fs::metadata(&sc).ok()?.len() > bv_xmp::MAX_PACKET as u64 {
        return None;
    }
    let mut s = String::new();
    File::open(&sc).ok()?.take(bv_xmp::MAX_PACKET as u64 + 1).read_to_string(&mut s).ok()?;
    Some(s)
}

/// Resolves output path respecting `conflict_mode`; returns `None` when skipping an existing file.
pub fn resolve_export_path(
    out_dir: &Path,
    stem: &str,
    conflict_mode: ExportConflictMode,
) -> Option<PathBuf> {
    let first = out_dir.join(format!("{stem}.jpg"));
    if !first.exists() || conflict_mode == ExportConflictMode::Overwrite {
        return Some(first);
    }
    if conflict_mode == ExportConflictMode::Skip {
        return None;
    }
    for n in 2..10_000 {
        let cand = out_dir.join(format!("{stem}_{n}.jpg"));
        if !cand.exists() {
            return Some(cand);
        }
    }
    None
}

fn write_atomic(dst: &Path, data: &[u8]) -> io::Result<()> {
    let parent = dst.parent().ok_or_else(|| io::Error::other("no parent dir"))?;
    let seq = EXPORT_TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp = parent.join(format!(".bv-exp-{}-{seq}.tmp", std::process::id()));
    let res = (|| {
        let mut f = File::create(&tmp)?;
        f.write_all(data)?;
        f.sync_all()?;
        drop(f);
        fs::rename(&tmp, dst)
    })();
    if res.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    res
}

struct ExportParams<'a> {
    out_dir: &'a Path,
    max_long_edge: u32,
    quality: i32,
    metadata_mode: MetadataMode,
    conflict_mode: ExportConflictMode,
    stamp: Option<&'a DecodedStamp>,
}

/// Extracts the raw `Exif\0\0...` APP1 payload from a JPEG, if present,
/// and normalizes IFD0 `Orientation` (tag 0x0112) to `1` since exported pixels are already upright.
fn extract_upright_exif_app1(jpeg: &[u8]) -> Option<Vec<u8>> {
    if jpeg.len() < 4 || jpeg[0] != 0xFF || jpeg[1] != 0xD8 {
        return None;
    }
    let mut i = 2usize;
    while i + 4 <= jpeg.len() {
        if jpeg[i] != 0xFF {
            break;
        }
        while i < jpeg.len() && jpeg[i] == 0xFF {
            i += 1;
        }
        if i >= jpeg.len() {
            break;
        }
        let marker = jpeg[i];
        i += 1;
        // Start of Scan or End of Image
        if marker == 0xDA || marker == 0xD9 {
            break;
        }
        // Standalone markers without length
        if (0xD0..=0xD8).contains(&marker) || marker == 0x01 {
            continue;
        }
        if i + 2 > jpeg.len() {
            break;
        }
        let seg_len = u16::from_be_bytes([jpeg[i], jpeg[i + 1]]) as usize;
        if seg_len < 2 || i + seg_len > jpeg.len() {
            break;
        }
        let payload = &jpeg[i + 2..i + seg_len];
        if marker == 0xE1 && payload.starts_with(b"Exif\0\0") {
            let mut out = payload.to_vec();
            normalize_exif_orientation_to_1(&mut out);
            return Some(out);
        }
        i += seg_len;
    }
    None
}

/// Resets IFD0 Orientation tag (0x0112) in an `Exif\0\0` payload to `1` (Normal).
fn normalize_exif_orientation_to_1(exif_payload: &mut [u8]) {
    let tiff = match exif_payload.get_mut(6..) {
        Some(t) if t.len() >= 14 => t,
        _ => return,
    };
    let le = match &tiff[0..2] {
        b"II" => true,
        b"MM" => false,
        _ => return,
    };
    let r16 = |b: &[u8]| if le { u16::from_le_bytes([b[0], b[1]]) } else { u16::from_be_bytes([b[0], b[1]]) };
    let r32 = |b: &[u8]| {
        if le {
            u32::from_le_bytes([b[0], b[1], b[2], b[3]])
        } else {
            u32::from_be_bytes([b[0], b[1], b[2], b[3]])
        }
    };
    let ifd0 = r32(&tiff[4..8]) as usize;
    if ifd0 + 2 > tiff.len() {
        return;
    }
    let count = r16(&tiff[ifd0..ifd0 + 2]) as usize;
    for idx in 0..count {
        let off = ifd0 + 2 + idx * 12;
        if off + 12 > tiff.len() {
            break;
        }
        let tag = r16(&tiff[off..off + 2]);
        let typ = r16(&tiff[off + 2..off + 4]);
        if tag == 0x0112 && typ == 3 {
            let one = if le { 1u16.to_le_bytes() } else { 1u16.to_be_bytes() };
            tiff[off + 8] = one[0];
            tiff[off + 9] = one[1];
            break;
        }
    }
}

/// Inserts an APP1 segment (`0xFF 0xE1 <len> <payload>`) right after JPEG SOI (`0xFF 0xD8`).
fn inject_app1_after_soi(jpeg: &[u8], payload: &[u8]) -> Option<Vec<u8>> {
    if jpeg.len() < 2 || jpeg[0] != 0xFF || jpeg[1] != 0xD8 {
        return None;
    }
    let seg_len = payload.len().checked_add(2)?;
    if seg_len > u16::MAX as usize {
        return None;
    }
    let mut out = Vec::with_capacity(jpeg.len() + 2 + seg_len);
    out.extend_from_slice(&jpeg[..2]);
    out.push(0xFF);
    out.push(0xE1);
    out.extend_from_slice(&(seg_len as u16).to_be_bytes());
    out.extend_from_slice(payload);
    out.extend_from_slice(&jpeg[2..]);
    Some(out)
}

fn export_one(
    src_path: &Path,
    known_xmp: Option<&Path>,
    xmp_orientation: Option<u16>,
    params: &ExportParams<'_>,
    override_stamp: Option<&DecodedStamp>,
) -> Result<bool, String> {
    let stem = src_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("photo");
    let Some(dst_path) = resolve_export_path(params.out_dir, stem, params.conflict_mode) else {
        return Ok(false); // skipped
    };

    let raw = bv_preview::RawFile::open(src_path).map_err(|e| format!("open failed: {e}"))?;
    let info = raw.info();
    let orientation = xmp_orientation.or(info.orientation).unwrap_or(1);
    let largest = info.largest().ok_or("no embedded JPEG preview found")?;
    let src_jpeg = raw.read(largest).map_err(|e| format!("read preview failed: {e}"))?;

    let (mut rgb, w, h) = bv_preview::thumb::decode_preview_oriented(&src_jpeg, params.max_long_edge, orientation)
        .map_err(|e| format!("decode/resize failed: {e}"))?;

    if let Some(st) = override_stamp.or(params.stamp) {
        apply_watermark(&mut rgb, w, h, st);
    }

    let mut out_jpeg = bv_preview::thumb::encode_rgb_jpeg(&rgb, w, h, params.quality)
        .map_err(|e| format!("encode JPEG failed: {e}"))?;

    if params.metadata_mode == MetadataMode::KeepAll
        && let Some(exif_payload) = extract_upright_exif_app1(&src_jpeg)
        && let Some(with_exif) = inject_app1_after_soi(&out_jpeg, &exif_payload)
    {
        out_jpeg = with_exif;
    }

    if params.metadata_mode != MetadataMode::StripAll
        && let Some(src_xml) = read_source_xmp(src_path, known_xmp)
    {
        let xmp_to_embed = match params.metadata_mode {
            MetadataMode::StripGps => bv_xmp::apply_editor_patch(
                Some(&src_xml),
                &bv_xmp::EditorPatch {
                    place: bv_xmp::PlacePatch::Clear,
                    ..Default::default()
                },
            )
            .ok(),
            MetadataMode::KeepAll => Some(src_xml),
            MetadataMode::StripAll => None,
        };
        if let Some(xml) = xmp_to_embed
            && let Ok(with_xmp) = bv_xmp::embed_in_jpeg(&out_jpeg, &xml)
        {
            out_jpeg = with_xmp;
        }
    }

    write_atomic(&dst_path, &out_jpeg).map_err(|e| format!("write failed: {e}"))?;
    Ok(true)
}

#[tauri::command]
pub fn quick_export_cancel() -> bool {
    EXPORT_CANCEL.store(true, Ordering::SeqCst);
    true
}

static SYSTEM_FONTS: OnceLock<Vec<String>> = OnceLock::new();

fn clean_font_stem(stem: &str) -> Option<String> {
    let s = stem.trim();
    if s.is_empty() || s.starts_with('.') || s.starts_with("LastResort") || s.starts_with("Apple Color Emoji") {
        return None;
    }
    // Strip common weight/style suffixes from font filenames (e.g. "Optima-Bold" -> "Optima")
    let base = s.split(['-', '_']).next().unwrap_or(s).trim();
    if base.len() < 2 {
        return None;
    }
    Some(base.to_string())
}

fn collect_system_fonts() -> Vec<String> {
    let mut set = BTreeSet::new();
    // Curated cross-platform Latin & CJK families (exact CSS family names)
    for name in [
        "Avenir",
        "Avenir Next",
        "Baskerville",
        "Bodoni 72",
        "Bradley Hand",
        "Brush Script MT",
        "Charter",
        "Cochin",
        "Copperplate",
        "Courier New",
        "Didot",
        "FangSong",
        "Futura",
        "Garamond",
        "Geneva",
        "Georgia",
        "Gill Sans",
        "Heiti SC",
        "Helvetica",
        "Helvetica Neue",
        "Hiragino Sans GB",
        "Hoefler Text",
        "Iowan Old Style",
        "KaiTi",
        "Kaiti SC",
        "Lucida Grande",
        "Menlo",
        "Microsoft JhengHei",
        "Microsoft YaHei",
        "Monaco",
        "Optima",
        "Palatino",
        "Papyrus",
        "PingFang SC",
        "PingFang TC",
        "Poppins",
        "SF Pro Display",
        "SF Pro Text",
        "SimHei",
        "SimSun",
        "Snell Roundhand",
        "Songti SC",
        "STFangsong",
        "STHeiti",
        "STKaiti",
        "STSong",
        "Times New Roman",
        "Trebuchet MS",
        "Verdana",
        "Yuanti SC",
        "Zapfino",
    ] {
        set.insert(name.to_string());
    }

    let mut dirs: Vec<PathBuf> = Vec::new();
    #[cfg(target_os = "macos")]
    {
        dirs.push(PathBuf::from("/System/Library/Fonts"));
        dirs.push(PathBuf::from("/System/Library/Fonts/Supplemental"));
        dirs.push(PathBuf::from("/Library/Fonts"));
        if let Some(home) = std::env::var_os("HOME") {
            dirs.push(PathBuf::from(home).join("Library").join("Fonts"));
        }
    }
    #[cfg(target_os = "windows")]
    {
        dirs.push(PathBuf::from(r"C:\Windows\Fonts"));
        if let Some(local) = std::env::var_os("LOCALAPPDATA") {
            dirs.push(PathBuf::from(local).join("Microsoft").join("Windows").join("Fonts"));
        }
    }

    for dir in dirs {
        let Ok(rd) = fs::read_dir(dir) else { continue };
        for ent in rd.flatten() {
            let p = ent.path();
            let is_font = p.extension().is_some_and(|e| {
                e.eq_ignore_ascii_case("ttf")
                    || e.eq_ignore_ascii_case("otf")
                    || e.eq_ignore_ascii_case("ttc")
                    || e.eq_ignore_ascii_case("dfont")
            });
            if !is_font {
                continue;
            }
            if let Some(stem) = p.file_stem().and_then(|s| s.to_str())
                && let Some(clean) = clean_font_stem(stem)
            {
                set.insert(clean);
            }
        }
    }

    set.into_iter().collect()
}

/// Returns a sorted list of installed system font family names (cached per session).
#[tauri::command]
pub async fn list_system_fonts() -> Vec<String> {
    tauri::async_runtime::spawn_blocking(|| {
        SYSTEM_FONTS.get_or_init(collect_system_fonts).clone()
    })
    .await
    .unwrap_or_default()
}

#[tauri::command]
pub async fn quick_export_start(
    req: QuickExportRequest,
    app: AppHandle,
    thumbs: State<'_, Arc<Thumbs>>,
    store: State<'_, Arc<Store>>,
) -> Result<QuickExportReport, String> {
    EXPORT_CANCEL.store(false, Ordering::SeqCst);
    let thumbs = Arc::clone(&thumbs);
    let store = Arc::clone(&store);

    tauri::async_runtime::spawn_blocking(move || {
        let snap = store.entries_snapshot(req.generation, &req.indices)?;
        if snap.is_empty() {
            return Ok(QuickExportReport::default());
        }

        let stamp = match req.watermark.as_ref() {
            Some(w) => Some(DecodedStamp::from_req(w)?),
            None => None,
        };
        let mut per_item_stamps: HashMap<u32, DecodedStamp> =
            HashMap::with_capacity(req.per_item_watermarks.len());
        for (k, v) in &req.per_item_watermarks {
            per_item_stamps.insert(*k, DecodedStamp::from_req(v)?);
        }

        let out_dir = if req.output_dir.trim().is_empty() {
            snap[0]
                .1
                .parent()
                .map(|p| p.join("Export"))
                .ok_or("cannot determine output directory")?
        } else {
            PathBuf::from(req.output_dir.trim())
        };
        fs::create_dir_all(&out_dir).map_err(|e| format!("{}: {e}", out_dir.display()))?;

        let max_long_edge = req.max_long_edge.filter(|&v| v > 0).unwrap_or(u32::MAX);
        let quality = req.quality.clamp(60, 100);
        let total = snap.len();

        let mut report = QuickExportReport {
            output_dir: out_dir.to_string_lossy().into_owned(),
            ..Default::default()
        };

        let params = ExportParams {
            out_dir: &out_dir,
            max_long_edge,
            quality,
            metadata_mode: req.metadata_mode,
            conflict_mode: req.conflict_mode,
            stamp: stamp.as_ref(),
        };

        for (i, (idx, path, known_xmp)) in snap.into_iter().enumerate() {
            if EXPORT_CANCEL.load(Ordering::SeqCst) {
                report.cancelled = true;
                break;
            }
            let file_name = path
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default();
            let _ = app.emit(
                "quick-export-progress",
                QuickExportProgress { done: i, total, current_file: file_name.clone() },
            );

            if crate::scanner::is_video_path(&path) {
                report.skipped += 1;
                continue;
            }

            let xmp_ori = thumbs.orientation(req.generation, idx as u32);
            let item_stamp = per_item_stamps.get(&(idx as u32));
            match export_one(&path, known_xmp.as_deref(), xmp_ori, &params, item_stamp) {
                Ok(true) => report.exported += 1,
                Ok(false) => report.skipped += 1,
                Err(msg) => report.failed.push((file_name, msg)),
            }
        }

        let _ = app.emit(
            "quick-export-progress",
            QuickExportProgress {
                done: if report.cancelled { report.exported + report.skipped + report.failed.len() } else { total },
                total,
                current_file: String::new(),
            },
        );

        Ok(report)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn watermark_origin_places_nine_grid_positions_with_margin() {
        // 1000x800 image, 100x40 watermark, 5% of short edge (800) = 40px margin
        assert_eq!(watermark_origin(1000, 800, 100, 40, WatermarkPosition::TopLeft, 5.0), (40, 40));
        assert_eq!(watermark_origin(1000, 800, 100, 40, WatermarkPosition::Center, 5.0), (450, 380));
        assert_eq!(watermark_origin(1000, 800, 100, 40, WatermarkPosition::BottomRight, 5.0), (860, 720));
    }

    #[test]
    fn alpha_composite_blends_semi_transparent_watermark_accurately() {
        // 2x1 black RGB image
        let mut rgb = vec![0, 0, 0, 100, 100, 100];
        // Pixel 0: pure white @ 50% alpha (~128); Pixel 1: fully transparent
        let rgba = vec![255, 255, 255, 128, 255, 0, 0, 0];
        composite_rgba_onto_rgb(&mut rgb, (2, 1), &rgba, (2, 1), (0, 0));
        assert_eq!(rgb[0], 128);
        assert_eq!(rgb[1], 128);
        assert_eq!(rgb[2], 128);
        // Pixel 1 untouched
        assert_eq!(&rgb[3..6], &[100, 100, 100]);
    }

    #[test]
    fn resolve_export_path_auto_suffixes_and_skips() {
        let dir = std::env::temp_dir().join(format!(
            "bv-quick-export-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("bird.jpg"), b"x").unwrap();

        assert_eq!(
            resolve_export_path(&dir, "bird", ExportConflictMode::AutoSuffix),
            Some(dir.join("bird_2.jpg"))
        );
        assert_eq!(resolve_export_path(&dir, "bird", ExportConflictMode::Skip), None);
        assert_eq!(
            resolve_export_path(&dir, "bird", ExportConflictMode::Overwrite),
            Some(dir.join("bird.jpg"))
        );
        let _ = fs::remove_dir_all(&dir);
    }
}
