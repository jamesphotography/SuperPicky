//! 普通图片（TIFF / PNG / WebP / HEIC）：文件里没有内嵌 JPEG，读取时现解码、现编码成 JPEG，
//! 这样网格、大图、对比、导出都不用区分格式。
//!
//! Finished pictures: TIFF, PNG, WebP (decoded in Rust) and HEIF (by the OS, macOS only).
//! They hold no embedded JPEG, so [`crate::RawFile`] lists a few virtual sizes and renders the
//! one that is read. Everything downstream treats them like a camera preview.

use std::fs::File;
use std::io::BufReader;
use std::path::Path;
use std::sync::Mutex;

use image::{DynamicImage, ImageDecoder, ImageReader, Limits};

use crate::source::Source;
use crate::{EmbeddedJpeg, Format, Meta, Origin, PreviewInfo, color, thumb, tiff};

/// Packed RGB, width, height and the ICC profile describing them.
type Pixels = (Vec<u8>, u32, u32, Option<Vec<u8>>);

const QUALITY: i32 = 92;
/// Long edges offered below full size: the grid and the fitted single view.
const TIERS: [u32; 2] = [1024, 3072];
/// "Full size" stops here: larger pictures would not fit the single view's decode budget.
const MAX_PIXELS: f64 = 80e6;
/// Decoded size we accept (a 200 MP 16-bit panorama is 1.2 GB).
const MAX_DECODED: u64 = 1536 << 20;
/// Pixels we accept: a grey or 1-bit file is small but still becomes 3 bytes per pixel.
const MAX_SOURCE: u64 = 256_000_000;
/// Decodes above this run one at a time, so workers cannot add up to many GB.
const LARGE_DECODE: u64 = 192 << 20;
static LARGE: Mutex<()> = Mutex::new(());
/// Chunks looked at when searching a PNG or WebP for EXIF.
const MAX_CHUNKS: usize = 4096;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Kind {
    Tiff,
    Png,
    WebP,
    Heif,
}

/// TIFF goes by name: most RAW formats are TIFF files too.
pub(crate) fn sniff(head: &[u8], path: &Path) -> Option<Kind> {
    let named = |want: &[&str]| path.extension().is_some_and(|e| want.iter().any(|w| e.eq_ignore_ascii_case(w)));
    if head.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some(Kind::Png)
    } else if head.starts_with(b"RIFF") && head.get(8..12) == Some(b"WEBP") {
        Some(Kind::WebP)
    } else if head.get(4..8) == Some(b"ftyp") && !crate::cr3::sniff(head) {
        (cfg!(target_os = "macos") && named(&["heic", "heif", "hif"])).then_some(Kind::Heif)
    } else {
        (tiff::sniff(head) && named(&["tif", "tiff"])).then_some(Kind::Tiff)
    }
}

fn format(kind: Kind) -> image::ImageFormat {
    match kind {
        Kind::Png => image::ImageFormat::Png,
        Kind::WebP => image::ImageFormat::WebP,
        _ => image::ImageFormat::Tiff,
    }
}

fn decoder(path: &Path, kind: Kind) -> Option<impl ImageDecoder> {
    let mut reader = ImageReader::with_format(BufReader::new(File::open(path).ok()?), format(kind));
    let mut limits = Limits::default();
    limits.max_alloc = Some(MAX_DECODED);
    reader.limits(limits);
    reader.into_decoder().ok()
}

/// Reads headers only. `None`: damaged, or a variant we cannot decode.
pub(crate) fn inspect(src: &Source, path: &Path, kind: Kind) -> Option<PreviewInfo> {
    let exif = match kind {
        Kind::Tiff => Some(0),
        Kind::Png => png_exif(src),
        Kind::WebP => webp_exif(src),
        Kind::Heif => crate::heif::exif_tiff_offset(src),
    };
    let mut w = tiff::Walker::new(src);
    if let Some(base) = exif {
        w.run_at(base);
    }
    let (mut orientation, meta): (_, Meta) = (w.orientation, w.meta);
    let (width, height) = if kind == Kind::Heif {
        orientation = None; // the OS hands the picture over upright
        heif_size(path)?
    } else {
        decoder(path, kind)?.dimensions()
    };
    if width == 0 || height == 0 || pixels(width, height) > MAX_SOURCE {
        return None;
    }
    let long = width.max(height);
    let scale = (MAX_PIXELS / (f64::from(width) * f64::from(height))).sqrt().min(1.0);
    let full = if scale < 1.0 { (f64::from(long) * scale) as u32 } else { long };
    let mut images: Vec<EmbeddedJpeg> = TIERS
        .into_iter()
        .filter(|t| *t < full)
        .chain([full])
        .map(|edge| {
            let side = |v: u32| ((f64::from(v) * f64::from(edge) / f64::from(long)).round() as u32).max(1);
            EmbeddedJpeg { offset: 0, length: src.len(), width: side(width), height: side(height), origin: Origin::WholeFile }
        })
        .collect();
    images.reverse();
    Some(PreviewInfo { format: Format::Still, orientation, meta, images, full_size: Some((width, height)) })
}

fn pixels(w: u32, h: u32) -> u64 {
    u64::from(w) * u64::from(h)
}

/// Large pictures take turns. `bytes`: the biggest buffer the decode needs.
fn turn(bytes: u64) -> Option<std::sync::MutexGuard<'static, ()>> {
    (bytes > LARGE_DECODE).then(|| LARGE.lock().unwrap_or_else(|e| e.into_inner()))
}

/// The picture as a JPEG with the long edge of `img`, carrying its own colour profile.
pub(crate) fn render(path: &Path, kind: Kind, img: &EmbeddedJpeg, adobe: bool) -> Option<Vec<u8>> {
    let edge = img.long_edge();
    // Checked again here: the file may have changed since `inspect`. Held until the JPEG is made.
    let _turn;
    let (px, w, h, icc) = if kind == Kind::Heif {
        let (w, h) = heif_size(path)?;
        if pixels(w, h) > MAX_SOURCE {
            return None;
        }
        _turn = turn(pixels(w, h) * 4);
        heif_pixels(path, edge)?
    } else {
        let mut dec = decoder(path, kind)?;
        let (w, h) = dec.dimensions();
        let bytes = dec.total_bytes();
        if bytes > MAX_DECODED || pixels(w, h) > MAX_SOURCE {
            return None;
        }
        _turn = turn(bytes.max(pixels(w, h) * 3));
        let icc = dec.icc_profile().ok().flatten();
        let img = DynamicImage::from_decoder(dec).ok()?;
        let (w, h) = (img.width(), img.height());
        (opaque_rgb(img), w, h, icc)
    };
    let icc = icc.or_else(|| adobe.then(|| color::adobe_rgb_icc().to_vec()));
    let (px, w, h) = thumb::downscale_rgb(px, w, h, edge).ok()?;
    color::encode_tagged(px, w, h, QUALITY, icc.as_deref()).ok()
}

/// 8-bit RGB; transparent parts become white, as on paper.
fn opaque_rgb(img: DynamicImage) -> Vec<u8> {
    if !img.color().has_alpha() {
        return img.into_rgb8().into_raw();
    }
    img.into_rgba8()
        .as_raw()
        .as_chunks::<4>()
        .0
        .iter()
        .flat_map(|&[r, g, b, a]| {
            [r, g, b].map(|c| ((u32::from(c) * u32::from(a) + 255 * (255 - u32::from(a)) + 127) / 255) as u8)
        })
        .collect()
}

fn u32_at(src: &Source, off: u64, le: bool) -> Option<u32> {
    let mut b = [0u8; 4];
    src.read_at(off, &mut b).ok()?;
    Some(if le { u32::from_le_bytes(b) } else { u32::from_be_bytes(b) })
}

/// Offset of the TIFF header in a PNG's `eXIf` chunk.
fn png_exif(src: &Source) -> Option<u64> {
    let mut pos = 8u64;
    for _ in 0..MAX_CHUNKS {
        let len = u64::from(u32_at(src, pos, false)?);
        if u32_at(src, pos + 4, false)?.to_be_bytes() == *b"eXIf" {
            return Some(pos + 8);
        }
        pos += len + 12;
    }
    None
}

/// Offset of the TIFF header in a WebP's `EXIF` chunk (some writers keep the `Exif\0\0` prefix).
fn webp_exif(src: &Source) -> Option<u64> {
    let mut pos = 12u64;
    for _ in 0..MAX_CHUNKS {
        let len = u64::from(u32_at(src, pos + 4, true)?);
        if u32_at(src, pos, false)?.to_be_bytes() == *b"EXIF" {
            let prefixed = u32_at(src, pos + 8, false)?.to_be_bytes() == *b"Exif";
            return Some(pos + 8 + if prefixed { 6 } else { 0 });
        }
        pos += 8 + len + (len & 1);
    }
    None
}

#[cfg(not(target_os = "macos"))]
fn heif_size(_: &Path) -> Option<(u32, u32)> {
    None
}

#[cfg(not(target_os = "macos"))]
fn heif_pixels(_: &Path, _: u32) -> Option<Pixels> {
    None
}

#[cfg(target_os = "macos")]
use mac::{heif_pixels, heif_size};

#[cfg(target_os = "macos")]
mod mac {
    use std::path::Path;

    use super::Pixels;
    use objc2_core_foundation::{CFBoolean, CFDictionary, CFNumber, CFRetained, CFString, CFType, CFURL, CGPoint, CGRect, CGSize};
    use objc2_core_graphics::{CGBitmapContextCreate, CGColorSpace, CGContext, CGImage, CGImageAlphaInfo, kCGColorSpaceDisplayP3};
    use objc2_image_io::{
        CGImageSource, kCGImagePropertyOrientation, kCGImagePropertyPixelHeight, kCGImagePropertyPixelWidth,
        kCGImageSourceCreateThumbnailFromImageAlways, kCGImageSourceCreateThumbnailWithTransform,
        kCGImageSourceThumbnailMaxPixelSize,
    };

    fn open(path: &Path) -> Option<CFRetained<CGImageSource>> {
        let url = CFURL::from_file_path(path)?;
        // SAFETY: a valid URL and no options.
        unsafe { CGImageSource::with_url(&url, None) }
    }

    /// Size as shown (rotation applied).
    pub fn heif_size(path: &Path) -> Option<(u32, u32)> {
        let source = open(path)?;
        // SAFETY: ImageIO documents this dictionary as CFString keys with CF values; each value
        // is checked to be a number before use.
        let props = unsafe { source.properties_at_index(0, None)? };
        let props = unsafe { props.cast_unchecked::<CFString, CFType>() };
        let number = |key: &CFString| props.get(key)?.downcast_ref::<CFNumber>()?.as_i64();
        // SAFETY: constant strings exported by ImageIO.
        let (w, h, o) = unsafe {
            (number(kCGImagePropertyPixelWidth)?, number(kCGImagePropertyPixelHeight)?, number(kCGImagePropertyOrientation))
        };
        let (w, h) = (u32::try_from(w).ok()?, u32::try_from(h).ok()?);
        Some(if matches!(o, Some(5..=8)) { (h, w) } else { (w, h) })
    }

    fn upright(path: &Path, edge: u32) -> Option<CFRetained<CGImage>> {
        let source = open(path)?;
        let edge = CFNumber::new_i32(i32::try_from(edge).ok()?);
        let yes: &CFType = CFBoolean::new(true);
        // SAFETY: constant keys with the value types ImageIO documents for them.
        unsafe {
            let options = CFDictionary::<CFString, CFType>::from_slices(
                &[
                    kCGImageSourceCreateThumbnailFromImageAlways,
                    kCGImageSourceCreateThumbnailWithTransform,
                    kCGImageSourceThumbnailMaxPixelSize,
                ],
                &[yes, yes, &edge],
            );
            source.thumbnail_at_index(0, Some(options.as_opaque()))
        }
    }

    /// Pixels in Display P3 (what iPhones and recent cameras use), long edge at most `edge`.
    pub fn heif_pixels(path: &Path, edge: u32) -> Option<Pixels> {
        let image = upright(path, edge)?;
        let (w, h) = (CGImage::width(Some(&image)), CGImage::height(Some(&image)));
        if w == 0 || h == 0 || w.max(h) > edge as usize {
            return None;
        }
        // SAFETY: constant string exported by Core Graphics.
        let space = CGColorSpace::with_name(Some(unsafe { kCGColorSpaceDisplayP3 }))?;
        let icc = CGColorSpace::icc_data(Some(&space))?.to_vec();
        let mut rgbx = vec![0u8; w * h * 4];
        // SAFETY: the buffer is w*h*4 bytes and outlives the context, dropped in this block.
        unsafe {
            let ctx = CGBitmapContextCreate(
                rgbx.as_mut_ptr().cast(),
                w,
                h,
                8,
                w * 4,
                Some(&space),
                CGImageAlphaInfo::NoneSkipLast.0,
            )?;
            let frame = CGRect { origin: CGPoint { x: 0.0, y: 0.0 }, size: CGSize { width: w as f64, height: h as f64 } };
            CGContext::draw_image(Some(&ctx), frame, Some(&image));
        }
        let rgb = rgbx.as_chunks::<4>().0.iter().flat_map(|p| [p[0], p[1], p[2]]).collect();
        Some((rgb, w as u32, h as u32, Some(icc)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::RawFile;
    use image::{ExtendedColorType, ImageEncoder, codecs};

    fn dir(name: &str) -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("bv-still-{name}-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    /// Left half red, right half blue, tagged Adobe RGB.
    fn halves(w: u32, h: u32) -> Vec<u8> {
        (0..w * h).flat_map(|i| if i % w < w / 2 { [200, 20, 20] } else { [20, 20, 200] }).collect()
    }

    fn check(path: &Path) {
        let raw = RawFile::open(path).unwrap();
        let info = raw.info();
        assert_eq!((info.format, info.full_size), (Format::Still, Some((1500, 1000))), "{path:?}");
        assert_eq!(info.images.iter().map(|i| i.long_edge()).collect::<Vec<_>>(), [1500, 1024]);
        let jpeg = raw.read(info.smallest_at_least(400).unwrap()).unwrap();
        assert_eq!(thumb::check_source(&jpeg).unwrap(), (1024, 683));
        assert_eq!(color::icc_profile(&jpeg).as_deref(), Some(color::adobe_rgb_icc()), "{path:?}");
        // Converted to sRGB for an export: Adobe red is redder than sRGB's.
        let (px, w, _) = thumb::decode_preview_oriented(&jpeg, u32::MAX, 1).unwrap();
        let at = |x: u32| &px[(300 * w + x) as usize * 3..][..3];
        assert!(at(100)[0] > 210 && at(100)[2] < 40, "{:?}", at(100));
        assert!(at(900)[2] > 190 && at(900)[0] < 40, "{:?}", at(900));
    }

    #[test]
    fn png_webp_and_tiff_open_like_a_preview() {
        let d = dir("formats");
        let px = halves(1500, 1000);
        let icc = || color::adobe_rgb_icc().to_vec();
        let file = |n: &str| File::create(d.join(n)).unwrap();
        let mut e = codecs::png::PngEncoder::new(file("a.png"));
        e.set_icc_profile(icc()).unwrap();
        e.write_image(&px, 1500, 1000, ExtendedColorType::Rgb8).unwrap();
        let mut e = codecs::webp::WebPEncoder::new_lossless(file("a.webp"));
        e.set_icc_profile(icc()).unwrap();
        e.write_image(&px, 1500, 1000, ExtendedColorType::Rgb8).unwrap();
        let mut e = codecs::tiff::TiffEncoder::new(file("a.tif"));
        e.set_icc_profile(icc()).unwrap();
        // 16 bits per channel, like our own panoramas.
        let deep: Vec<u8> = px.iter().flat_map(|v| (u16::from(*v) * 257).to_ne_bytes()).collect();
        e.write_image(&deep, 1500, 1000, ExtendedColorType::Rgb16).unwrap();
        for n in ["a.png", "a.webp", "a.tif"] {
            check(&d.join(n));
        }
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn transparency_is_white_and_damage_is_an_error() {
        let d = dir("odd");
        let clear = d.join("clear.png");
        image::RgbaImage::from_pixel(8, 8, image::Rgba([0, 0, 0, 0])).save(&clear).unwrap();
        let raw = RawFile::open(&clear).unwrap();
        let jpeg = raw.read(raw.info().largest().unwrap()).unwrap();
        assert!(thumb::decode_preview_oriented(&jpeg, u32::MAX, 1).unwrap().0.iter().all(|v| *v > 250));

        let whole = std::fs::read(&clear).unwrap();
        for (name, bytes) in [
            ("cut.png", &whole[..20]),
            ("cut.webp", b"RIFF\xff\xff\xff\xffWEBPVP8L".as_slice()),
            ("cut.tif", b"II*\0\x08\0\0\0\xff\xff".as_slice()),
            ("cut.heic", b"\0\0\0\x18ftypheic\0\0\0\0".as_slice()),
        ] {
            std::fs::write(d.join(name), bytes).unwrap();
            assert!(RawFile::open(&d.join(name)).is_err(), "{name}");
        }
        let _ = std::fs::remove_dir_all(&d);
    }

    /// 1-bit and grey pictures are small in the file and in the decoder, but grow threefold as RGB.
    #[test]
    fn too_many_pixels_are_refused_from_the_header() {
        let d = dir("huge");
        let p = d.join("huge.png");
        image::GrayImage::new(8, 8).save(&p).unwrap();
        let mut b = std::fs::read(&p).unwrap();
        // IHDR: width and height, then its CRC.
        b[16..20].copy_from_slice(&30_000u32.to_be_bytes());
        b[20..24].copy_from_slice(&30_000u32.to_be_bytes());
        let crc = !b[12..29].iter().fold(!0u32, |c, v| {
            (0..8).fold(c ^ u32::from(*v), |c, _| if c & 1 == 1 { (c >> 1) ^ 0xEDB8_8320 } else { c >> 1 })
        });
        b[29..33].copy_from_slice(&crc.to_be_bytes());
        std::fs::write(&p, &b).unwrap();
        assert!(decoder(&p, Kind::Png).is_some(), "the header itself is valid");
        assert!(RawFile::open(&p).is_err());
        let _ = std::fs::remove_dir_all(&d);
    }

    /// The OS turns the picture upright; its EXIF must not turn it again.
    #[cfg(target_os = "macos")]
    #[test]
    fn heic_is_upright_with_shooting_data() {
        let src = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../samples/xmp-test/dxo/_Z9W1453.JPG");
        if !src.is_file() {
            eprintln!("skipped: {} missing", src.display());
            return;
        }
        let d = dir("heic");
        let out = d.join("a.heic");
        let ok = std::process::Command::new("/usr/bin/sips")
            .args(["-s", "format", "heic", "-Z", "1500"])
            .arg(&src)
            .arg("--out")
            .arg(&out)
            .output()
            .unwrap();
        assert!(ok.status.success());
        let raw = RawFile::open(&out).unwrap();
        let info = raw.info();
        assert_eq!((info.full_size, info.orientation), (Some((1500, 1000)), None));
        assert_eq!(info.meta.model.as_deref(), Some("NIKON Z 9"));
        assert!(info.meta.taken.is_some());
        let jpeg = raw.read(info.largest().unwrap()).unwrap();
        assert_eq!(thumb::check_source(&jpeg).unwrap(), (1500, 1000));
        // Same colours as the Adobe RGB original.
        let original = RawFile::open(&src).unwrap();
        let original = original.read(original.info().largest().unwrap()).unwrap();
        let small = |j: &[u8]| thumb::decode_preview_oriented(j, 300, 1).unwrap().0;
        let (a, b) = (small(&jpeg), small(&original));
        let diff: u64 = a.iter().zip(&b).map(|(x, y)| u64::from(x.abs_diff(*y))).sum();
        assert!(diff / (a.len() as u64) < 4, "mean difference {}", diff / a.len() as u64);
        let _ = std::fs::remove_dir_all(&d);
    }
}
