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

use crate::focus::{FocusBox, FocusStore};
use crate::focus_draw::{draw_focus, map_box};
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

#[derive(Debug, Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CropSpec {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    #[serde(default)]
    pub angle_deg: f64,
}

impl CropSpec {
    fn is_identity(&self) -> bool {
        self.x.abs() < 1e-4
            && self.y.abs() < 1e-4
            && (self.w - 1.0).abs() < 1e-4
            && (self.h - 1.0).abs() < 1e-4
            && self.angle_deg.abs() < 0.05
    }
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
    /// Optional per-photo non-destructive crop & straighten specs keyed by entry index.
    #[serde(default)]
    pub per_item_crops: HashMap<u32, CropSpec>,
    /// 把相机对焦框画进照片 / Burn the camera's focus boxes into the photo.
    #[serde(default)]
    pub focus_box: bool,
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
    /// 勾了对焦框但相机没记录对焦数据、照常导出的张数
    /// Photos exported without a box because the camera recorded no focus data.
    pub no_focus: usize,
}

pub(crate) struct DecodedStamp {
    width: u32,
    height: u32,
    base_long_edge: u32,
    position: WatermarkPosition,
    margin_pct: f64,
    rgba: Vec<u8>,
}

impl DecodedStamp {
    pub(crate) fn from_req(s: &WatermarkStamp) -> Result<Self, String> {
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

/// 将 straight-alpha RGBA 水印叠到透明 RGBA 叠加层上（水印在对焦框之上）。
/// Composites a straight-alpha RGBA watermark onto a transparent RGBA overlay (watermark above focus boxes).
#[cfg(feature = "culling")]
pub(crate) fn composite_rgba_onto_rgba(
    dst: &mut [u8],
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
            let sa = f32::from(rgba[si + 3]) / 255.0;
            if sa <= 0.0 {
                continue;
            }
            let di = ((iy * img_w + ix) * 4) as usize;
            if rgba[si + 3] == 255 {
                dst[di..di + 4].copy_from_slice(&rgba[si..si + 4]);
            } else {
                let da = f32::from(dst[di + 3]) / 255.0;
                let out_a = sa + da * (1.0 - sa);
                if out_a <= 0.0 {
                    continue;
                }
                for c in 0..3 {
                    let premul = f32::from(rgba[si + c]) * sa + f32::from(dst[di + c]) * da * (1.0 - sa);
                    dst[di + c] = (premul / out_a).round().clamp(0.0, 255.0) as u8;
                }
                dst[di + 3] = (out_a * 255.0).round().clamp(0.0, 255.0) as u8;
            }
        }
    }
}

/// 按快速导出同一套缩放与定位规则，把预渲染水印画到透明 RGBA 画布上。
/// Renders a pre-rendered watermark stamp onto a transparent RGBA canvas using the same sizing/placement as Quick Export.
#[cfg(feature = "culling")]
pub(crate) fn apply_watermark_rgba(rgba: &mut [u8], img_w: u32, img_h: u32, stamp: &DecodedStamp) {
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
    composite_rgba_onto_rgba(rgba, (img_w, img_h), wm_buf, (wm_w, wm_h), (ox, oy));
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
        .or_else(|| crate::scanner::existing_sidecar(path))?;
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

pub(crate) fn write_atomic(dst: &Path, data: &[u8]) -> io::Result<()> {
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
/// rewritten to describe the exported pixels (upright, sRGB).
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
            describe_exported_pixels(&mut out);
            return Some(out);
        }
        i += seg_len;
    }
    None
}

/// Makes an `Exif\0\0` payload describe the exported pixels: Orientation 1 (already upright),
/// ColorSpace 1 (sRGB) and, when present, InteroperabilityIndex `R98` (sRGB).
fn describe_exported_pixels(exif_payload: &mut [u8]) {
    /// Offsets of the 12-byte entries of the IFD at `at`.
    fn entries(tiff: &[u8], at: usize, r16: impl Fn(&[u8]) -> u16) -> Vec<(u16, usize)> {
        let Some(count) = at.checked_add(2).and_then(|end| tiff.get(at..end)).map(&r16) else { return Vec::new() };
        (0..usize::from(count))
            .map(|i| at + 2 + i * 12)
            .take_while(|off| off + 12 <= tiff.len())
            .map(|off| (r16(&tiff[off..off + 2]), off))
            .collect()
    }
    let Some(tiff) = exif_payload.get_mut(6..).filter(|t| t.len() >= 14) else { return };
    let le = match &tiff[0..2] {
        b"II" => true,
        b"MM" => false,
        _ => return,
    };
    let r16 = |b: &[u8]| if le { u16::from_le_bytes([b[0], b[1]]) } else { u16::from_be_bytes([b[0], b[1]]) };
    let r32 = |b: &[u8]| {
        let b = [b[0], b[1], b[2], b[3]];
        if le { u32::from_le_bytes(b) as usize } else { u32::from_be_bytes(b) as usize }
    };
    let one = if le { 1u16.to_le_bytes() } else { 1u16.to_be_bytes() };
    const SHORT: u16 = 3;
    let mut exif_ifd = None;
    for (tag, off) in entries(tiff, r32(&tiff[4..8]), r16) {
        match tag {
            0x0112 if r16(&tiff[off + 2..off + 4]) == SHORT => tiff[off + 8..off + 10].copy_from_slice(&one),
            0x8769 => exif_ifd = Some(r32(&tiff[off + 8..off + 12])),
            _ => {}
        }
    }
    let mut interop_ifd = None;
    for (tag, off) in exif_ifd.map(|at| entries(tiff, at, r16)).unwrap_or_default() {
        match tag {
            0xA001 if r16(&tiff[off + 2..off + 4]) == SHORT => tiff[off + 8..off + 10].copy_from_slice(&one),
            0xA005 => interop_ifd = Some(r32(&tiff[off + 8..off + 12])),
            _ => {}
        }
    }
    for (tag, off) in interop_ifd.map(|at| entries(tiff, at, r16)).unwrap_or_default() {
        if tag == 0x0001 && &tiff[off + 8..off + 11] == b"R03" {
            tiff[off + 8..off + 11].copy_from_slice(b"R98");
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

/// Exact inscribed scale `k` (0 < k <= 1) of the largest concentric rectangle with the
/// same aspect ratio as `(w, h)` fitting inside the photo rotated by `angle_deg`.
/// Mirrors `inscribedScale` in `src/export/cropMath.ts`.
pub(crate) fn inscribed_scale(w: f64, h: f64, angle_deg: f64) -> f64 {
    let a = angle_deg.abs().to_radians();
    if a < 1e-6 || w <= 0.0 || h <= 0.0 {
        return 1.0;
    }
    let (sin, cos) = a.sin_cos();
    let kw = w / (w * cos + h * sin);
    let kh = h / (w * sin + h * cos);
    kw.min(kh).clamp(0.05, 1.0)
}

/// Applies non-destructive crop and optional clockwise straighten rotation (`-15..+15°`)
/// in a single pass with zero black corners.
fn crop_and_straighten_rgb(src: &[u8], sw: u32, sh: u32, crop: CropSpec) -> (Vec<u8>, u32, u32) {
    let x = crop.x.clamp(0.0, 0.99);
    let y = crop.y.clamp(0.0, 0.99);
    let cw_frac = crop.w.clamp(0.01, 1.0 - x);
    let ch_frac = crop.h.clamp(0.01, 1.0 - y);
    let angle = crop.angle_deg.clamp(-15.0, 15.0);

    if angle.abs() < 0.05 {
        let sx = ((x * sw as f64).round() as u32).min(sw.saturating_sub(1));
        let sy = ((y * sh as f64).round() as u32).min(sh.saturating_sub(1));
        let out_w = ((cw_frac * sw as f64).round() as u32).clamp(1, sw - sx);
        let out_h = ((ch_frac * sh as f64).round() as u32).clamp(1, sh - sy);
        let mut out = vec![0u8; (out_w as usize) * (out_h as usize) * 3];
        let src_stride = (sw as usize) * 3;
        let dst_stride = (out_w as usize) * 3;
        let sx_bytes = (sx as usize) * 3;
        for row in 0..out_h as usize {
            let s_off = (sy as usize + row) * src_stride + sx_bytes;
            let d_off = row * dst_stride;
            out[d_off..d_off + dst_stride].copy_from_slice(&src[s_off..s_off + dst_stride]);
        }
        return (out, out_w, out_h);
    }

    let fw = sw as f64;
    let fh = sh as f64;
    let k = inscribed_scale(fw, fh, angle);
    let safe_w = fw * k;
    let safe_h = fh * k;
    let out_w = (safe_w * cw_frac).round().max(1.0) as u32;
    let out_h = (safe_h * ch_frac).round().max(1.0) as u32;

    let cx = fw * 0.5;
    let cy = fh * 0.5;
    let safe_left = cx - safe_w * 0.5;
    let safe_top = cy - safe_h * 0.5;
    let crop_left = safe_left + x * safe_w;
    let crop_top = safe_top + y * safe_h;
    let step_x = (cw_frac * safe_w) / (out_w as f64);
    let step_y = (ch_frac * safe_h) / (out_h as f64);

    // Clockwise rotation in screen coords (+Y down): inverse maps (dx, dy) -> (dx*cos + dy*sin, -dx*sin + dy*cos).
    let (sin_t, cos_t) = angle.to_radians().sin_cos();
    let max_x = (sw - 1) as f64;
    let max_y = (sh - 1) as f64;
    let src_w_usize = sw as usize;

    let mut out = vec![0u8; (out_w as usize) * (out_h as usize) * 3];
    for oy in 0..out_h {
        let dy = (crop_top + (oy as f64 + 0.5) * step_y) - cy;
        let row_off = (oy as usize) * (out_w as usize) * 3;
        for ox in 0..out_w {
            let dx = (crop_left + (ox as f64 + 0.5) * step_x) - cx;
            let sx_f = (cx + dx * cos_t + dy * sin_t - 0.5).clamp(0.0, max_x);
            let sy_f = (cy - dx * sin_t + dy * cos_t - 0.5).clamp(0.0, max_y);
            let x0 = sx_f.floor() as usize;
            let y0 = sy_f.floor() as usize;
            let x1 = (x0 + 1).min(src_w_usize - 1);
            let y1 = (y0 + 1).min(sh as usize - 1);
            let fx = sx_f - x0 as f64;
            let fy = sy_f - y0 as f64;
            let w00 = (1.0 - fx) * (1.0 - fy);
            let w10 = fx * (1.0 - fy);
            let w01 = (1.0 - fx) * fy;
            let w11 = fx * fy;

            let i00 = (y0 * src_w_usize + x0) * 3;
            let i10 = (y0 * src_w_usize + x1) * 3;
            let i01 = (y1 * src_w_usize + x0) * 3;
            let i11 = (y1 * src_w_usize + x1) * 3;
            let di = row_off + (ox as usize) * 3;
            for c in 0..3 {
                let v = src[i00 + c] as f64 * w00
                    + src[i10 + c] as f64 * w10
                    + src[i01 + c] as f64 * w01
                    + src[i11 + c] as f64 * w11;
                out[di + c] = v.round().clamp(0.0, 255.0) as u8;
            }
        }
    }
    (out, out_w, out_h)
}

fn export_one(
    src_path: &Path,
    known_xmp: Option<&Path>,
    xmp_orientation: Option<u16>,
    params: &ExportParams<'_>,
    override_stamp: Option<&DecodedStamp>,
    crop: Option<CropSpec>,
    focus_boxes: &[FocusBox],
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

    let (mut rgb, w, h) = if let Some(c) = crop.filter(|c| !c.is_identity()) {
        let (full_rgb, fw, fh) = bv_preview::thumb::decode_preview_oriented(&src_jpeg, u32::MAX, orientation)
            .map_err(|e| format!("decode failed: {e}"))?;
        let (cropped_rgb, cw, ch) = crop_and_straighten_rgb(&full_rgb, fw, fh, c);
        bv_preview::thumb::downscale_rgb(cropped_rgb, cw, ch, params.max_long_edge)
            .map_err(|e| format!("resize failed: {e}"))?
    } else {
        bv_preview::thumb::decode_preview_oriented(&src_jpeg, params.max_long_edge, orientation)
            .map_err(|e| format!("decode/resize failed: {e}"))?
    };

    // 对焦框在水印之下；框是整张照片的坐标，先换算到裁剪后的画面
    // Boxes go under the watermark; they are whole-photo coordinates, mapped into the crop first
    if !focus_boxes.is_empty() {
        let c = crop.filter(|c| !c.is_identity());
        // 拉直的内接矩形只取决于原图宽高比；竖拍时预览的宽高要对调
        // The inscribed rectangle depends only on the aspect ratio; portrait swaps the preview's sides
        let (sw, sh) = if (5..=8).contains(&orientation) {
            (largest.height, largest.width)
        } else {
            (largest.width, largest.height)
        };
        let mapped: Vec<FocusBox> = focus_boxes.iter().map(|b| map_box(b, sw, sh, c)).collect();
        draw_focus(&mut rgb, w, h, &mapped);
    }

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

/// 每张照片的保头裁剪（默认与网格显示相同，可选自定义目标裁切比例 `aspect` 与留白比例 `room`），
/// 顺序同 `indices`；没有鸟框的为 `null`。
/// The head-keeping bird crop for each photo, optionally overriding target aspect ratio and padding.
#[cfg(feature = "culling")]
#[tauri::command]
pub async fn quick_export_bird_crops(
    generation: u64,
    indices: Vec<u32>,
    aspect: Option<f64>,
    room: Option<f64>,
    thumbs: State<'_, Arc<Thumbs>>,
    store: State<'_, Arc<Store>>,
) -> Result<Vec<Option<CropSpec>>, String> {
    let (thumbs, store) = (Arc::clone(&thumbs), Arc::clone(&store));
    tauri::async_runtime::spawn_blocking(move || {
        let snap = store.entries_snapshot(generation, &indices)?;
        Ok(snap
            .iter()
            .map(|(idx, path, _)| {
                let [x, y, w, h] = thumbs.bird_crop_with(generation, *idx as u32, path, aspect, room)?;
                Some(CropSpec { x, y, w, h, angle_deg: 0.0 })
            })
            .collect())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn quick_export_start(
    req: QuickExportRequest,
    app: AppHandle,
    thumbs: State<'_, Arc<Thumbs>>,
    store: State<'_, Arc<Store>>,
    focus: State<'_, Arc<FocusStore>>,
) -> Result<QuickExportReport, String> {
    EXPORT_CANCEL.store(false, Ordering::SeqCst);
    let thumbs = Arc::clone(&thumbs);
    let store = Arc::clone(&store);
    let focus = Arc::clone(&focus);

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
            let item_crop = req.per_item_crops.get(&(idx as u32)).copied();
            let boxes = if req.focus_box {
                focus.detect(&path, xmp_ori).map(|i| i.boxes).unwrap_or_default()
            } else {
                Vec::new()
            };
            match export_one(&path, known_xmp.as_deref(), xmp_ori, &params, item_stamp, item_crop, &boxes) {
                Ok(true) => {
                    report.exported += 1;
                    if req.focus_box && boxes.is_empty() {
                        report.no_focus += 1;
                    }
                }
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

    /// Adobe RGB photos export as sRGB pixels, and the kept EXIF says so.
    #[test]
    fn adobe_rgb_exports_as_srgb() {
        let samples = Path::new(env!("CARGO_MANIFEST_DIR")).join("../samples/xmp-test/dxo");
        let out = std::env::temp_dir().join(format!("bv-export-srgb-{}", std::process::id()));
        fs::create_dir_all(&out).unwrap();
        for name in ["_Z9W1453.JPG", "_Z9W1451.NEF"] {
            let src = samples.join(name);
            if !src.is_file() {
                eprintln!("skipped: {} missing", src.display());
                continue;
            }
            let params = ExportParams {
                out_dir: &out,
                max_long_edge: 1600,
                quality: 95,
                metadata_mode: MetadataMode::KeepAll,
                conflict_mode: ExportConflictMode::Overwrite,
                stamp: None,
            };
            assert!(export_one(&src, None, None, &params, None, None, &[]).unwrap());
            let done = bv_preview::RawFile::open(&out.join(src.with_extension("jpg").file_name().unwrap())).unwrap();
            assert!(!done.info().is_adobe_rgb(), "{name}");
            let jpeg = done.read(done.info().largest().unwrap()).unwrap();
            assert!(bv_preview::color::icc_profile(&jpeg).is_none(), "{name}");
            if name.ends_with("JPG") {
                assert_eq!((done.info().meta.color_space, done.info().meta.interop_adobe), (Some(1), false));
            }
        }
        if std::env::var_os("BV_KEEP_EXPORT").is_none() {
            let _ = fs::remove_dir_all(&out);
        }
    }

    /// 真实样张：框画进了导出的照片。`BV_KEEP_EXPORT=1` 保留结果供目视核对。
    /// Real sample: the box ends up in the exported photo; keep it with `BV_KEEP_EXPORT=1`.
    #[test]
    fn focus_box_is_burned_into_a_real_export() {
        let samples = Path::new(env!("CARGO_MANIFEST_DIR")).join("../samples");
        let focus = FocusStore::new();
        let out = std::env::temp_dir().join(format!("bv-export-focus-{}", std::process::id()));
        fs::create_dir_all(&out).unwrap();
        let src = samples.join("xmp-test/dxo/_Z9W1451.NEF");
        let Some(info) = src.is_file().then(|| focus.detect(&src, None)).flatten() else {
            eprintln!("skipped: no sample or focus data");
            return;
        };
        let crop = Some(CropSpec { x: 0.1, y: 0.1, w: 0.8, h: 0.8, angle_deg: 5.0 });
        for (name, crop) in [("whole", None), ("cropped", crop)] {
            let dirs = [out.join(format!("{name}-plain")), out.join(format!("{name}-box"))];
            let mut files = Vec::new();
            for (dir, boxes) in dirs.iter().zip([&[][..], &info.boxes[..]]) {
                fs::create_dir_all(dir).unwrap();
                let params = ExportParams {
                    out_dir: dir,
                    max_long_edge: 1600,
                    quality: 95,
                    metadata_mode: MetadataMode::StripAll,
                    conflict_mode: ExportConflictMode::Overwrite,
                    stamp: None,
                };
                assert!(export_one(&src, None, None, &params, None, crop, boxes).unwrap());
                files.push(fs::read(dir.join("_Z9W1451.jpg")).unwrap());
            }
            assert_ne!(files[0], files[1], "{name}");
        }
        if std::env::var_os("BV_KEEP_EXPORT").is_some() {
            eprintln!("kept: {}", out.display());
        } else {
            let _ = fs::remove_dir_all(&out);
        }
    }

    #[test]
    fn crop_and_straighten_dimensions_and_pixels() {
        // 100x60 uniform RGB image (200, 100, 50)
        let mut src = vec![0u8; 100 * 60 * 3];
        for px in src.as_chunks_mut::<3>().0 {
            px[0] = 200;
            px[1] = 100;
            px[2] = 50;
        }
        // Pure crop (0°): center 50% x 50% -> 50x30
        let (out, w, h) = crop_and_straighten_rgb(
            &src,
            100,
            60,
            CropSpec { x: 0.25, y: 0.25, w: 0.5, h: 0.5, angle_deg: 0.0 },
        );
        assert_eq!((w, h), (50, 30));
        assert_eq!(&out[0..3], &[200, 100, 50]);

        // Straighten 5°: inscribed with zero black corners, all pixels stay (200, 100, 50)
        let (rot, rw, rh) = crop_and_straighten_rgb(
            &src,
            100,
            60,
            CropSpec { x: 0.0, y: 0.0, w: 1.0, h: 1.0, angle_deg: 5.0 },
        );
        assert!(rw > 70 && rw < 100);
        assert!(rh > 40 && rh < 60);
        assert!(rot.as_chunks::<3>().0.iter().all(|p| *p == [200, 100, 50]));
    }
}
