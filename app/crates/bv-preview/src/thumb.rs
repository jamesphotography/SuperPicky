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

fn scaled_oriented(
    jpeg: &[u8],
    target: u32,
    quality: i32,
    orientation: u16,
    max_decode_bytes: usize,
) -> Result<Thumbnail, ThumbError> {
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
    let (dw, dh) = (dw as u32, dh as u32);

    let mut comp = Compressor::new()?;
    comp.set_quality(quality)?;
    comp.set_subsamp(Subsamp::Sub2x2)?;
    let jpeg = comp.compress_to_vec(Image {
        pixels: out_pixels.as_slice(),
        width: dw as usize,
        pitch: dw as usize * 3,
        height: dh as usize,
        format: PixelFormat::RGB,
    })?;
    Ok(Thumbnail { jpeg, width: dw, height: dh })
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
