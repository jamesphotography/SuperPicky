//! RAW/JPEG/TIFF -> 16-bit sRGB via Apple's Core Image (`CIRAWFilter`).

use std::path::Path;

use objc2::rc::Retained;
use objc2::msg_send;
use objc2_core_foundation::{CGAffineTransform, CGPoint, CGRect, CGSize};
use objc2_core_graphics::{kCGColorSpaceSRGB, CGColorSpace, CGDataProvider, CGImage};
use objc2_core_image::{kCIFormatRGBA16, CIContext, CIImage, CIRAWFilter};
use objc2_foundation::{NSString, NSURL};

use crate::pano::image16::Rgb16;

/// Longest side we accept from Core Image (sanity bound against absurd extents).
const MAX_SIDE: f64 = 65536.0;

/// Decode `path` (RAW via `CIRAWFilter`, otherwise any ImageIO-readable file) to
/// interleaved 16-bit sRGB-encoded RGB.
///
/// * `max_long`: downscale so the long side is at most this (never upscales).
/// * `boost`: `false` zeroes Apple's "boost" tone curve (`boostAmount` and
///   `boostShadowAmount`), giving a flatter, darker, stitch-friendly render;
///   `true` keeps Apple's defaults.
/// * `orientation`: final EXIF orientation 1..=8 (caller resolves XMP vs camera).
///   Core Image applies it; invalid values count as 1. Nothing is rotated in Rust.
///
/// Thread safety: every call creates its own `CIContext` and CF/ObjC objects
/// (released on drop via `Retained`), so concurrent calls share no state.
pub fn decode_raw_16(
    path: &Path,
    max_long: Option<u32>,
    boost: bool,
    orientation: u16,
) -> Result<Rgb16, String> {
    let orientation: u32 = if (1..=8).contains(&orientation) { orientation as u32 } else { 1 };
    let path_str = path.to_str().ok_or("non-UTF-8 path")?;
    if !path.is_file() {
        return Err(format!("not a file: {path_str}"));
    }
    // SAFETY: all calls below are plain Objective-C/CoreFoundation messages with
    // valid, retained receivers and arguments of the declared types; no pointer
    // outlives the object it came from.
    unsafe {
        let url = NSURL::fileURLWithPath(&NSString::from_str(path_str));

        let mut image: Option<Retained<CIImage>> = None;
        if let Some(raw) = CIRAWFilter::filterWithImageURL(&url) {
            raw.setDraftModeEnabled(false);
            if !boost {
                raw.setBoostAmount(0.0);
                raw.setBoostShadowAmount(0.0);
            }
            // CGImagePropertyOrientation is a u32 enum with EXIF numbering; the typed
            // setter needs objc2-image-io, so message it directly.
            let _: () = msg_send![&*raw, setOrientation: orientation];
            if let (Some(max), Some(base)) = (max_long, raw.outputImage()) {
                let e = base.extent();
                let longest = e.size.width.max(e.size.height);
                if longest.is_finite() && longest > max as f64 {
                    raw.setScaleFactor((max as f64 / longest) as f32);
                }
            }
            image = raw.outputImage();
        }
        let mut image = match image {
            Some(i) => i,
            None => {
                // Not a RAW: ImageIO route. Orientation property is NOT auto-applied,
                // so apply the caller's (already resolved) orientation explicitly.
                let img = CIImage::imageWithContentsOfURL(&url)
                    .ok_or_else(|| format!("cannot decode {path_str}"))?;
                let r: Option<Retained<CIImage>> =
                    msg_send![&*img, imageByApplyingOrientation: orientation as i32];
                r.ok_or("orientation failed")?
            }
        };

        // Scale (non-RAW, or RAW whose scaleFactor left it slightly over).
        if let Some(max) = max_long {
            let e = image.extent();
            let longest = e.size.width.max(e.size.height);
            if longest.is_finite() && longest > max as f64 {
                let k = max as f64 / longest;
                // Move to the origin first so the scaled extent stays predictable.
                let moved = image.imageByApplyingTransform(CGAffineTransform {
                    a: 1.0, b: 0.0, c: 0.0, d: 1.0, tx: -e.origin.x, ty: -e.origin.y,
                });
                image = moved.imageByApplyingTransform(CGAffineTransform {
                    a: k, b: 0.0, c: 0.0, d: k, tx: 0.0, ty: 0.0,
                });
            }
        }

        // extent.integral
        let e = image.extent();
        let (x0, y0) = (e.origin.x.floor(), e.origin.y.floor());
        let (x1, y1) = ((e.origin.x + e.size.width).ceil(), (e.origin.y + e.size.height).ceil());
        let (w, h) = (x1 - x0, y1 - y0);
        if !(w.is_finite() && h.is_finite()) || w < 16.0 || h < 16.0 || w > MAX_SIDE || h > MAX_SIDE {
            return Err(format!("unusable image extent {w}x{h}"));
        }
        let rect = CGRect::new(CGPoint::new(x0, y0), CGSize::new(w, h));

        let cs = CGColorSpace::with_name(Some(kCGColorSpaceSRGB)).ok_or("no sRGB color space")?;
        let ctx = CIContext::context();
        let cg = ctx
            .createCGImage_fromRect_format_colorSpace(&image, rect, kCIFormatRGBA16, Some(&cs))
            .ok_or("createCGImage failed")?;
        copy_rgb16(&cg)
    }
}

/// Copy a 16-bit-per-component 4-channel CGImage into packed RGB, honouring
/// row stride, alpha position and byte order.
fn copy_rgb16(cg: &CGImage) -> Result<Rgb16, String> {
    let (w, h) = (CGImage::width(Some(cg)), CGImage::height(Some(cg)));
    let (bpc, bpp, bpr) = (
        CGImage::bits_per_component(Some(cg)),
        CGImage::bits_per_pixel(Some(cg)),
        CGImage::bytes_per_row(Some(cg)),
    );
    if bpc != 16 || bpp != 64 || w == 0 || h == 0 {
        return Err(format!("unexpected pixel format {bpc}bpc/{bpp}bpp {w}x{h}"));
    }
    let info = CGImage::bitmap_info(Some(cg)).0;
    // kCGImageAlphaFirst(4)/PremultipliedFirst(2)/NoneSkipFirst(6): alpha leads.
    let alpha_first = matches!(info & 0x1F, 2 | 4 | 6);
    // 16Big = 0x3000; default (0) and 16Little (0x1000) are host order (little).
    let big_endian = info & 0x7000 == 0x3000;
    let provider = CGImage::data_provider(Some(cg)).ok_or("no data provider")?;
    let data = CGDataProvider::data(Some(&provider)).ok_or("no pixel data")?;
    let len = data.length().max(0) as usize;
    if bpr < w * 8 || len < bpr * (h - 1) + w * 8 {
        return Err("pixel buffer too small".into());
    }
    // SAFETY: byte_ptr points at `len` readable bytes owned by `data`, alive here.
    let bytes = unsafe { std::slice::from_raw_parts(data.byte_ptr(), len) };
    let off = if alpha_first { 1 } else { 0 };
    let mut out = Vec::with_capacity(w * h * 3);
    for y in 0..h {
        let row = &bytes[y * bpr..y * bpr + w * 8];
        for px in row.as_chunks::<8>().0 {
            for c in 0..3 {
                let b = [px[(off + c) * 2], px[(off + c) * 2 + 1]];
                out.push(if big_endian { u16::from_be_bytes(b) } else { u16::from_le_bytes(b) });
            }
        }
    }
    Ok(Rgb16 { width: w as u32, height: h as u32, data: out })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn root() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..")
    }

    fn first_with_ext(dir: &Path, exts: &[&str]) -> Option<PathBuf> {
        let mut v: Vec<PathBuf> = std::fs::read_dir(dir)
            .ok()?
            .filter_map(|e| e.ok().map(|e| e.path()))
            .filter(|p| {
                p.extension()
                    .and_then(|e| e.to_str())
                    .is_some_and(|e| exts.iter().any(|x| e.eq_ignore_ascii_case(x)))
            })
            .collect();
        v.sort();
        v.into_iter().next()
    }

    fn nef() -> Option<PathBuf> {
        let p = first_with_ext(&root().join("samples/raw-pixls/nikon-z8"), &["nef"]);
        if p.is_none() {
            eprintln!("skip: no Z8 NEF sample");
        }
        p
    }

    fn mean(img: &Rgb16) -> f64 {
        img.data.iter().map(|&v| v as f64).sum::<f64>() / img.data.len() as f64
    }

    #[test]
    fn decodes_nef_sample_16bit() {
        let Some(p) = nef() else { return };
        let img = decode_raw_16(&p, Some(1600), false, 1).unwrap();
        assert!(img.width.max(img.height) <= 1600 && img.width.max(img.height) >= 1500);
        assert_eq!(img.data.len(), img.width as usize * img.height as usize * 3);
        assert!(img.data.iter().any(|&v| v != 0));
        assert!(img.data.iter().any(|&v| v > 255), "must be real 16-bit data");
    }

    #[test]
    fn orientation_6_swaps_dims() {
        let Some(p) = nef() else { return };
        let a = decode_raw_16(&p, Some(1600), false, 1).unwrap();
        let b = decode_raw_16(&p, Some(1600), false, 6).unwrap();
        assert_eq!((b.width, b.height), (a.height, a.width));
        // invalid orientation behaves as 1
        let c = decode_raw_16(&p, Some(1600), false, 0).unwrap();
        assert_eq!((c.width, c.height), (a.width, a.height));
    }

    #[test]
    fn boost_off_is_darker() {
        let Some(p) = nef() else { return };
        let off = decode_raw_16(&p, Some(1600), false, 1).unwrap();
        let on = decode_raw_16(&p, Some(1600), true, 1).unwrap();
        let (m0, m1) = (mean(&off), mean(&on));
        eprintln!("mean off={m0:.0} on={m1:.0}");
        assert!(m0 < m1);
    }

    #[test]
    fn decodes_jpeg_fallback() {
        let p = root().join("samples/xmp-test/_Z9W2376.jpg");
        if !p.exists() {
            eprintln!("skip: no jpeg sample");
            return;
        }
        let img = decode_raw_16(&p, Some(1000), false, 1).unwrap();
        assert!(img.width >= 100 && img.height >= 100);
        assert!(img.width.max(img.height) <= 1000);
        assert_eq!(img.data.len(), img.width as usize * img.height as usize * 3);
        assert!(img.data.iter().any(|&v| v > 255));
    }

    #[test]
    fn bad_file_is_err() {
        assert!(decode_raw_16(Path::new("/nonexistent/x.nef"), None, false, 1).is_err());
        let t = std::env::temp_dir().join("bv_rawdecode_garbage.nef");
        std::fs::write(&t, b"not an image at all").unwrap();
        assert!(decode_raw_16(&t, None, false, 1).is_err());
        let _ = std::fs::remove_file(&t);
    }

    #[test]
    #[ignore]
    fn z8_nas_full_size() {
        let p = Path::new("/Volumes/Lightroom/2026/2026-04-18/Z8A_9642.NEF");
        if !p.exists() {
            eprintln!("skip: NAS not mounted");
            return;
        }
        let t0 = std::time::Instant::now();
        let img = decode_raw_16(p, None, false, 8).unwrap();
        eprintln!("full decode: {}x{} in {:?}", img.width, img.height, t0.elapsed());
        crate::pano::image16::write_tiff_rgb16(
            &img,
            Path::new("/private/tmp/claude-501/s/797226683291/scratchpad/z8-9642-full.tif"),
        )
        .unwrap();
    }
}
