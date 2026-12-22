//! Grid thumbnails: DCT-scaled JPEG decode → resize → re-encode.

use fast_image_resize as fr;
use turbojpeg::{Compressor, DecompressHeader, Decompressor, Image, PixelFormat, ScalingFactor, Subsamp};

#[derive(Debug, thiserror::Error)]
pub enum ThumbError {
    #[error("jpeg: {0}")]
    Jpeg(#[from] turbojpeg::Error),
    #[error("resize: {0}")]
    Resize(String),
    #[error("image too large: {0}×{1}")]
    TooLarge(usize, usize),
}

/// Largest baseline source we will decode. Real cameras top out around
/// 150 MP. Baseline JPEGs decode as a stream, so libjpeg-turbo's own memory
/// stays small; our buffer is bounded by `MAX_DECODE_BYTES`.
pub const MAX_SOURCE_PIXELS: usize = 200_000_000;

/// Progressive and non-interleaved JPEGs make libjpeg-turbo allocate a
/// coefficient buffer for the whole image (up to ~6 bytes/pixel) before it
/// reads any scan data, so a few-KB forged file could cost gigabytes. Camera
/// previews are interleaved baseline; buffered files are rare web exports,
/// so a tighter cap costs little. See `jpeg::buffers_whole_image`.
pub const MAX_BUFFERED_PIXELS: usize = 50_000_000;

/// A real JPEG needs at least this many compressed bytes per this many
/// pixels; anything denser is a forged header (checked for buffered files).
const MIN_BYTES_PER_PIXELS: usize = 512;

/// Ceiling on the RGB buffer we allocate for the scaled decode.
const MAX_DECODE_BYTES: usize = 64 << 20;

/// libjpeg-turbo's recommended guard against scan-count CPU bombs.
const SCAN_LIMIT: u32 = 100;

/// Buffered decodes run one at a time, so at most one whole-image
/// coefficient buffer (≤ ~300 MB) exists at once across all workers.
static BUFFERED: std::sync::Mutex<()> = std::sync::Mutex::new(());

pub struct Thumbnail {
    pub jpeg: Vec<u8>,
    pub width: u32,
    pub height: u32,
}

/// Picks the smallest DCT scaling factor whose output long edge is still at
/// least `target`. Decoding at 1/8 is many times faster than full size.
pub fn pick_scale(width: usize, height: usize, target: u32) -> ScalingFactor {
    let long = width.max(height);
    let mut best = ScalingFactor::ONE;
    for f in Decompressor::supported_scaling_factors() {
        if f.num() > f.denom() {
            continue;
        }
        let scaled = f.scale(long);
        if scaled >= target as usize && scaled < best.scale(long) {
            best = f;
        }
    }
    best
}

pub fn make_thumbnail(jpeg: &[u8], target: u32, quality: i32) -> Result<Thumbnail, ThumbError> {
    make_thumbnail_oriented(jpeg, target, quality, 1)
}

/// Like [`make_thumbnail`], then applies EXIF `orientation` (1–8) to the
/// pixels. The output JPEG carries no EXIF, so it must already be upright.
pub fn make_thumbnail_oriented(
    jpeg: &[u8],
    target: u32,
    quality: i32,
    orientation: u16,
) -> Result<Thumbnail, ThumbError> {
    scaled_oriented(jpeg, target, quality, orientation, MAX_DECODE_BYTES)
}

/// Ceiling on the RGB buffer for single-image previews: a 1/2-scale decode
/// of a 100 MP frame, or a full decode of a 45 MP one (8256×5504×3 ≈ 136 MB).
const MAX_PREVIEW_DECODE_BYTES: usize = 256 << 20;

/// Single-image view: like [`make_thumbnail_oriented`] with a larger decode
/// budget. `target = u32::MAX` decodes at full size.
pub fn make_preview_oriented(
    jpeg: &[u8],
    target: u32,
    quality: i32,
    orientation: u16,
) -> Result<Thumbnail, ThumbError> {
    scaled_oriented(jpeg, target, quality, orientation, MAX_PREVIEW_DECODE_BYTES)
}

/// Decodes, downscales (never upscales), and orients a JPEG into tightly packed sRGB pixels
/// (converted from the embedded profile, if any).
/// Pass `target = u32::MAX` to keep the full source resolution.
pub fn decode_preview_oriented(
    jpeg: &[u8],
    target: u32,
    orientation: u16,
) -> Result<(Vec<u8>, u32, u32), ThumbError> {
    let (px, w, h) = decode_scaled_oriented(jpeg, target, orientation, MAX_PREVIEW_DECODE_BYTES)?;
    let px = match crate::color::icc_profile(jpeg) {
        Some(icc) => crate::color::to_srgb(px, &icc),
        None => px,
    };
    Ok((px, w, h))
}

/// Encodes tightly packed RGB pixels into a JPEG at `quality` (1–100).
pub fn encode_rgb_jpeg(pixels: &[u8], width: u32, height: u32, quality: i32) -> Result<Vec<u8>, ThumbError> {
    let mut comp = Compressor::new()?;
    comp.set_quality(quality.clamp(1, 100))?;
    comp.set_subsamp(Subsamp::Sub2x2)?;
    let jpeg = comp.compress_to_vec(Image {
        pixels,
        width: width as usize,
        pitch: width as usize * 3,
        height: height as usize,
        format: PixelFormat::RGB,
    })?;
    Ok(jpeg)
}

/// Downscales tightly packed RGB pixels so the longer edge is at most `max_long_edge`
/// (never upscales). Uses SIMD Catmull-Rom filtering.
pub fn downscale_rgb(
    pixels: Vec<u8>,
    width: u32,
    height: u32,
    max_long_edge: u32,
) -> Result<(Vec<u8>, u32, u32), ThumbError> {
    let long = width.max(height);
    if max_long_edge == 0 || max_long_edge == u32::MAX || long <= max_long_edge {
        return Ok((pixels, width, height));
    }
    let scale = max_long_edge as f64 / long as f64;
    let dw = ((width as f64) * scale).round().max(1.0) as u32;
    let dh = ((height as f64) * scale).round().max(1.0) as u32;
    if (dw, dh) == (width, height) {
        return Ok((pixels, width, height));
    }
    let src = fr::images::Image::from_vec_u8(width, height, pixels, fr::PixelType::U8x3)
        .map_err(|e| ThumbError::Resize(e.to_string()))?;
    let mut dst = fr::images::Image::new(dw, dh, fr::PixelType::U8x3);
    let opts = fr::ResizeOptions::new()
        .resize_alg(fr::ResizeAlg::Convolution(fr::FilterType::CatmullRom));
    fr::Resizer::new()
        .resize(&src, &mut dst, &opts)
        .map_err(|e| ThumbError::Resize(e.to_string()))?;
    Ok((dst.into_vec(), dw, dh))
}

/// Applies the same size checks a decode would, without decoding: for
/// handing a JPEG straight to a WebView. Returns (width, height).
pub fn check_source(jpeg: &[u8]) -> Result<(u32, u32), ThumbError> {
    let mut dec = Decompressor::new()?;
    let (h, _) = checked_header(&mut dec, jpeg)?;
    Ok((h.width as u32, h.height as u32))
}

/// Reads the header and rejects decompression bombs (see the constants).
/// Also returns whether libjpeg will buffer the whole image.
fn checked_header(dec: &mut Decompressor, jpeg: &[u8]) -> Result<(DecompressHeader, bool), ThumbError> {
    let header = dec.read_header(jpeg)?;
    let area = header.width.saturating_mul(header.height);
    // Don't trust `is_progressive` alone: a non-interleaved baseline file
    // buffers just the same (libjpeg's rule, mirrored in `jpeg.rs`).
    let buffered = header.is_progressive || crate::jpeg::buffers_whole_image(jpeg);
    let too_large = header.width == 0
        || header.height == 0
        || area > MAX_SOURCE_PIXELS
        || (buffered && (area > MAX_BUFFERED_PIXELS || jpeg.len() < area / MIN_BYTES_PER_PIXELS));
    if too_large {
        return Err(ThumbError::TooLarge(header.width, header.height));
    }
    Ok((header, buffered))
}

fn decode_scaled_oriented(
    jpeg: &[u8],
    target: u32,
    orientation: u16,
    max_decode_bytes: usize,
) -> Result<(Vec<u8>, u32, u32), ThumbError> {
    let mut dec = Decompressor::new()?;
    let (header, buffered) = checked_header(&mut dec, jpeg)?;
    let _serial = if buffered {
        dec.set_scan_limit(SCAN_LIMIT)?;
        Some(BUFFERED.lock().unwrap_or_else(|e| e.into_inner()))
    } else {
        None
    };
    let scale = pick_scale(header.width, header.height, target);
    dec.set_scaling_factor(scale)?;
    let scaled = header.scaled(scale);
    let (sw, sh) = (scaled.width, scaled.height);
    let bytes = sw.checked_mul(sh).and_then(|n| n.checked_mul(3)).filter(|&n| n <= max_decode_bytes);
    let Some(bytes) = bytes else {
        return Err(ThumbError::TooLarge(header.width, header.height));
    };
    let mut pixels = vec![0u8; bytes];
    dec.decompress(
        jpeg,
        Image { pixels: pixels.as_mut_slice(), width: sw, pitch: sw * 3, height: sh, format: PixelFormat::RGB },
    )?;

    let long = sw.max(sh) as f64;
    let (dw, dh) = if long > target as f64 {
        let k = target as f64 / long;
        (((sw as f64) * k).round().max(1.0) as u32, ((sh as f64) * k).round().max(1.0) as u32)
    } else {
        (sw as u32, sh as u32)
    };

    let out_pixels = if (dw, dh) == (sw as u32, sh as u32) {
        pixels
    } else {
        let src = fr::images::Image::from_vec_u8(sw as u32, sh as u32, pixels, fr::PixelType::U8x3)
            .map_err(|e| ThumbError::Resize(e.to_string()))?;
        let mut dst = fr::images::Image::new(dw, dh, fr::PixelType::U8x3);
        let opts = fr::ResizeOptions::new()
            .resize_alg(fr::ResizeAlg::Convolution(fr::FilterType::CatmullRom));
        fr::Resizer::new()
            .resize(&src, &mut dst, &opts)
            .map_err(|e| ThumbError::Resize(e.to_string()))?;
        dst.into_vec()
    };

    let (out_pixels, dw, dh) = orient(out_pixels, dw as usize, dh as usize, orientation);
    Ok((out_pixels, dw as u32, dh as u32))
}

fn scaled_oriented(
    jpeg: &[u8],
    target: u32,
    quality: i32,
    orientation: u16,
    max_decode_bytes: usize,
) -> Result<Thumbnail, ThumbError> {
    let (out_pixels, dw, dh) = decode_scaled_oriented(jpeg, target, orientation, max_decode_bytes)?;
    let jpeg = crate::color::encode_like(jpeg, out_pixels, dw, dh, quality)?;
    Ok(Thumbnail { jpeg, width: dw, height: dh })
}

/// Maps a normalized rectangle `[x, y, w, h]` in the upright (oriented) frame to
/// the stored (unoriented) frame. Same transforms as [`orient`].
pub fn rect_to_stored(rect: [f64; 4], orientation: u16) -> [f64; 4] {
    let [x, y, w, h] = rect;
    let map = |u: f64, v: f64| -> (f64, f64) {
        match orientation {
            2 => (1.0 - u, v),
            3 => (1.0 - u, 1.0 - v),
            4 => (u, 1.0 - v),
            5 => (v, u),
            6 => (v, 1.0 - u),
            7 => (1.0 - v, 1.0 - u),
            8 => (1.0 - v, u),
            _ => (u, v),
        }
    };
    let (ax, ay) = map(x, y);
    let (bx, by) = map(x + w, y + h);
    [ax.min(bx), ay.min(by), (ax - bx).abs(), (ay - by).abs()]
}

/// Inverse of [`rect_to_stored`]: a rectangle in the stored frame → upright frame.
pub fn rect_to_upright(rect: [f64; 4], orientation: u16) -> [f64; 4] {
    let inverse = match orientation {
        6 => 8,
        8 => 6,
        o => o, // 1–5 and 7 are their own inverse
    };
    rect_to_stored(rect, inverse)
}

/// A crop of the image: `rect` is `[x, y, w, h]` normalized to the upright
/// frame (clamped to 0–1). Decodes at the smallest DCT scale that still gives
/// the crop a long edge of `target`, then resizes, orients and encodes.
pub fn make_crop_oriented(
    jpeg: &[u8],
    rect: [f64; 4],
    target: u32,
    quality: i32,
    orientation: u16,
) -> Result<Thumbnail, ThumbError> {
    let finite = rect.iter().all(|v| v.is_finite());
    let [x, y, w, h] = if finite { rect } else { [0.0, 0.0, 1.0, 1.0] };
    let x0 = x.clamp(0.0, 1.0);
    let y0 = y.clamp(0.0, 1.0);
    let x1 = (x + w).clamp(0.0, 1.0);
    let y1 = (y + h).clamp(0.0, 1.0);
    if x1 - x0 < 1e-3 || y1 - y0 < 1e-3 {
        return Err(ThumbError::Resize("empty crop".into()));
    }
    let [sx, sy, sw_n, sh_n] = rect_to_stored([x0, y0, x1 - x0, y1 - y0], orientation);

    let mut dec = Decompressor::new()?;
    let (header, buffered) = checked_header(&mut dec, jpeg)?;
    let _serial = if buffered {
        dec.set_scan_limit(SCAN_LIMIT)?;
        Some(BUFFERED.lock().unwrap_or_else(|e| e.into_inner()))
    } else {
        None
    };
    // Scale so the crop's long edge (in source pixels) still reaches `target`.
    let crop_long = (sw_n * header.width as f64).max(sh_n * header.height as f64).max(1.0);
    let want = (target as f64 * header.width.max(header.height) as f64 / crop_long).ceil();
    let want = want.min(u32::MAX as f64) as u32;
    let scale = pick_scale(header.width, header.height, want);
    dec.set_scaling_factor(scale)?;
    let scaled = header.scaled(scale);
    let (iw, ih) = (scaled.width, scaled.height);
    let bytes = iw.checked_mul(ih).and_then(|n| n.checked_mul(3)).filter(|&n| n <= MAX_PREVIEW_DECODE_BYTES);
    let Some(bytes) = bytes else {
        return Err(ThumbError::TooLarge(header.width, header.height));
    };
    let mut pixels = vec![0u8; bytes];
    dec.decompress(
        jpeg,
        Image { pixels: pixels.as_mut_slice(), width: iw, pitch: iw * 3, height: ih, format: PixelFormat::RGB },
    )?;

    let cx = ((sx * iw as f64).floor() as usize).min(iw - 1);
    let cy = ((sy * ih as f64).floor() as usize).min(ih - 1);
    let cw = ((sw_n * iw as f64).round() as usize).clamp(1, iw - cx);
    let ch = ((sh_n * ih as f64).round() as usize).clamp(1, ih - cy);
    let mut crop = Vec::with_capacity(cw * ch * 3);
    for row in cy..cy + ch {
        let s = (row * iw + cx) * 3;
        crop.extend_from_slice(&pixels[s..s + cw * 3]);
    }
    drop(pixels);

    let long = cw.max(ch) as f64;
    let (dw, dh) = if long > target as f64 {
        let k = target as f64 / long;
        (((cw as f64) * k).round().max(1.0) as u32, ((ch as f64) * k).round().max(1.0) as u32)
    } else {
        (cw as u32, ch as u32)
    };
    let out = if (dw, dh) == (cw as u32, ch as u32) {
        crop
    } else {
        let src = fr::images::Image::from_vec_u8(cw as u32, ch as u32, crop, fr::PixelType::U8x3)
            .map_err(|e| ThumbError::Resize(e.to_string()))?;
        let mut dst = fr::images::Image::new(dw, dh, fr::PixelType::U8x3);
        let opts = fr::ResizeOptions::new().resize_alg(fr::ResizeAlg::Convolution(fr::FilterType::CatmullRom));
        fr::Resizer::new().resize(&src, &mut dst, &opts).map_err(|e| ThumbError::Resize(e.to_string()))?;
        dst.into_vec()
    };
    let (out, ow, oh) = orient(out, dw as usize, dh as usize, orientation);
    let jpeg = crate::color::encode_like(jpeg, out, ow as u32, oh as u32, quality)?;
    Ok(Thumbnail { jpeg, width: ow as u32, height: oh as u32 })
}

/// Applies EXIF orientation to a packed RGB buffer. Unknown values are a no-op.
pub fn orient(px: Vec<u8>, w: usize, h: usize, orientation: u16) -> (Vec<u8>, usize, usize) {
    if !(2..=8).contains(&orientation) || px.len() != w * h * 3 {
        return (px, w, h);
    }
    let swap = orientation >= 5;
    let (ow, oh) = if swap { (h, w) } else { (w, h) };
    let mut out = vec![0u8; px.len()];
    for y in 0..h {
        for x in 0..w {
            let (dx, dy) = match orientation {
                2 => (w - 1 - x, y),
                3 => (w - 1 - x, h - 1 - y),
                4 => (x, h - 1 - y),
                5 => (y, x),
                6 => (h - 1 - y, x),
                7 => (h - 1 - y, w - 1 - x),
                _ => (y, w - 1 - x), // 8
            };
            let s = (y * w + x) * 3;
            let d = (dy * ow + dx) * 3;
            out[d..d + 3].copy_from_slice(&px[s..s + 3]);
        }
    }
    (out, ow, oh)
}

#[cfg(test)]
mod limit_tests {
    use super::{make_thumbnail, ThumbError};

    /// Minimal one-component JPEG header with no real scan data: the size
    /// checks must reject it before any decode. `sof` is 0xC0 (baseline) or
    /// 0xC2 (progressive).
    fn forged(sof: u8, w: u16, h: u16) -> Vec<u8> {
        let mut j = vec![0xFF, 0xD8];
        j.extend([0xFF, 0xDB, 0x00, 0x43, 0x00]); // DQT, table 0
        j.extend([1u8; 64]);
        let [wh, wl] = w.to_be_bytes();
        let [hh, hl] = h.to_be_bytes();
        j.extend([0xFF, sof, 0x00, 0x0B, 0x08, hh, hl, wh, wl, 0x01, 0x01, 0x11, 0x00]);
        for class in [0x00, 0x10] {
            j.extend([0xFF, 0xC4, 0x00, 0x14, class, 1]); // DHT with one code
            j.extend([0u8; 15]);
            j.push(0);
        }
        let (ss, se) = if sof == 0xC2 { (0x00, 0x00) } else { (0x00, 0x3F) };
        j.extend([0xFF, 0xDA, 0x00, 0x08, 0x01, 0x01, 0x00, ss, se, 0x00]);
        j.extend([0x00, 0xFF, 0xD9]);
        j
    }

    fn assert_too_large(j: &[u8], w: usize, h: usize) {
        match make_thumbnail(j, 800, 80) {
            Err(ThumbError::TooLarge(a, b)) if (a, b) == (w, h) => {}
            Err(e) => panic!("expected TooLarge, got {e}"),
            Ok(_) => panic!("expected TooLarge, got Ok"),
        }
    }

    #[test]
    fn rejects_huge_baseline() {
        // 3.6 GP; libjpeg-turbo itself only stops at 65500 px per side.
        assert_too_large(&forged(0xC0, 60000, 60000), 60000, 60000);
    }

    #[test]
    fn rejects_large_progressive() {
        // 64 MP: under the baseline cap, over the progressive one.
        assert_too_large(&forged(0xC2, 8000, 8000), 8000, 8000);
    }

    #[test]
    fn rejects_large_non_interleaved_baseline() {
        // SOF0 with 3 components whose first scan has 1: is_progressive is
        // false but libjpeg still buffers the whole image.
        let mut j = vec![0xFF, 0xD8];
        j.extend([0xFF, 0xDB, 0x00, 0x43, 0x00]);
        j.extend([1u8; 64]);
        let [wh, wl] = 8000u16.to_be_bytes();
        j.extend([0xFF, 0xC0, 0x00, 0x11, 0x08, wh, wl, wh, wl, 0x03]);
        j.extend([1, 0x11, 0, 2, 0x11, 0, 3, 0x11, 0]);
        for class in [0x00, 0x10] {
            j.extend([0xFF, 0xC4, 0x00, 0x14, class, 1]);
            j.extend([0u8; 15]);
            j.push(0);
        }
        j.extend([0xFF, 0xDA, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3F, 0x00]);
        j.extend([0x00, 0xFF, 0xD9]);
        assert_too_large(&j, 8000, 8000);
    }

    #[test]
    fn rejects_progressive_with_too_little_data() {
        // 16 MP progressive in a ~200-byte file.
        assert_too_large(&forged(0xC2, 4000, 4000), 4000, 4000);
    }
}

#[cfg(test)]
mod orient_tests {
    use super::orient;

    // 2×1 image: pixel A at (0,0), B at (1,0).
    const A: [u8; 3] = [1, 1, 1];
    const B: [u8; 3] = [2, 2, 2];

    fn img() -> Vec<u8> {
        [A, B].concat()
    }

    #[test]
    fn rotate_cw_90() {
        // Orientation 6: stored image must be rotated 90° clockwise → 1×2, A on top.
        let (p, w, h) = orient(img(), 2, 1, 6);
        assert_eq!((w, h), (1, 2));
        assert_eq!(p, [A, B].concat());
    }

    #[test]
    fn rotate_ccw_90() {
        let (p, w, h) = orient(img(), 2, 1, 8);
        assert_eq!((w, h), (1, 2));
        assert_eq!(p, [B, A].concat());
    }

    #[test]
    fn rotate_180_and_noop() {
        assert_eq!(orient(img(), 2, 1, 3).0, [B, A].concat());
        assert_eq!(orient(img(), 2, 1, 1).0, img());
        assert_eq!(orient(img(), 2, 1, 99).0, img());
    }
}

#[cfg(test)]
mod crop_tests {
    use super::*;

    #[test]
    fn rect_mapping_round_trips_corners() {
        // A point marked in a 4×2 image, oriented, must land where rect_to_stored says.
        let (w, h) = (4usize, 2usize);
        for o in 1..=8u16 {
            let mut px = vec![0u8; w * h * 3];
            px[(w + 3) * 3] = 255; // stored pixel (3, 1)
            let (out, ow, oh) = orient(px, w, h, o);
            let i = out.chunks(3).position(|c| c[0] == 255).unwrap();
            let (u, v) = ((i % ow) as f64, (i / ow) as f64);
            let r = rect_to_stored([u / ow as f64, v / oh as f64, 1.0 / ow as f64, 1.0 / oh as f64], o);
            assert_eq!(((r[0] * w as f64).round(), (r[1] * h as f64).round()), (3.0, 1.0), "orientation {o}");
        }
    }

    #[test]
    fn upright_is_inverse_of_stored() {
        let r = [0.1, 0.2, 0.3, 0.15];
        for o in 1..=8u16 {
            let back = rect_to_upright(rect_to_stored(r, o), o);
            for i in 0..4 {
                assert!((back[i] - r[i]).abs() < 1e-12, "orientation {o}: {back:?}");
            }
        }
    }

    fn solid_jpeg(w: usize, h: usize) -> Vec<u8> {
        let mut px = vec![0u8; w * h * 3];
        for y in 0..h {
            for x in 0..w {
                let i = (y * w + x) * 3;
                px[i] = if x < w / 2 { 255 } else { 0 }; // left half red
                px[i + 2] = if x < w / 2 { 0 } else { 255 }; // right half blue
            }
        }
        let mut c = Compressor::new().unwrap();
        c.set_quality(90).unwrap();
        c.compress_to_vec(Image { pixels: px.as_slice(), width: w, pitch: w * 3, height: h, format: PixelFormat::RGB }).unwrap()
    }

    #[test]
    fn crop_takes_the_right_region() {
        let j = solid_jpeg(800, 400);
        let t = make_crop_oriented(&j, [0.6, 0.25, 0.3, 0.5], 100, 90, 1).unwrap();
        assert_eq!((t.width, t.height), (100, 83));
        let mut d = Decompressor::new().unwrap();
        let hd = d.read_header(&t.jpeg).unwrap();
        let mut px = vec![0u8; hd.width * hd.height * 3];
        d.decompress(&t.jpeg, Image { pixels: px.as_mut_slice(), width: hd.width, pitch: hd.width * 3, height: hd.height, format: PixelFormat::RGB }).unwrap();
        let mid = (hd.height / 2 * hd.width + hd.width / 2) * 3;
        assert!(px[mid + 2] > 200 && px[mid] < 60, "crop of the right half is blue");
        // Rotated 90° CW: output is portrait.
        let t = make_crop_oriented(&j, [0.0, 0.0, 0.5, 1.0], 100, 90, 6).unwrap(); // upright 400×800 → 200×800
        assert!(t.height > t.width);
    }

    #[test]
    fn bad_rects_never_panic() {
        let j = solid_jpeg(64, 64);
        assert!(make_crop_oriented(&j, [f64::NAN, 0.0, 1.0, 1.0], 32, 80, 1).is_ok());
        assert!(make_crop_oriented(&j, [0.5, 0.5, 0.0, 0.0], 32, 80, 1).is_err());
        assert!(make_crop_oriented(&j, [2.0, 2.0, 1.0, 1.0], 32, 80, 1).is_err());
        assert!(make_crop_oriented(&j, [0.99, 0.99, 5.0, 5.0], 32, 80, 3).is_ok());
    }
}
