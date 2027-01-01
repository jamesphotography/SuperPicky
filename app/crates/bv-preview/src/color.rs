//! 色彩空间：相机在 Adobe RGB 下拍的 JPEG（包括 RAW 里的内嵌预览）通常不带 ICC，
//! 不补标签的话系统会当 sRGB 显示，颜色发灰、偏色。
//!
//! Colour spaces. Cameras set to Adobe RGB write JPEGs (and RAW previews) without an ICC
//! profile, only a hint in the metadata; untagged pixels are shown as sRGB, i.e. dull and
//! shifted. [`crate::RawFile::read`] adds the missing profile, so WebViews show them right;
//! resized copies keep the tag, and exports are converted with [`to_srgb`].

use std::sync::LazyLock;

use moxcms::{ColorProfile, DataColorSpace, Layout, TransformOptions};
use rayon::prelude::*;

const ICC_TAG: &[u8] = b"ICC_PROFILE\0";
/// Largest profile we assemble (printer profiles reach a few MB).
const MAX_ICC: usize = 4 << 20;
/// Resized copies keep profiles up to this size; larger ones are converted to sRGB instead.
const MAX_CARRIED_ICC: usize = 8 << 10;
/// Profile bytes that fit in one APP2 segment (u16 length, tag, sequence and count).
const MAX_CHUNK: usize = 65_535 - 2 - 14;

/// An Adobe RGB (1998) compatible profile, about 0.5 KB.
pub fn adobe_rgb_icc() -> &'static [u8] {
    static ICC: LazyLock<Vec<u8>> = LazyLock::new(|| ColorProfile::new_adobe_rgb().encode().unwrap_or_default());
    &ICC
}

/// The header segments of a JPEG up to its first scan: `(marker, segment start, payload)`.
fn segments(jpeg: &[u8]) -> impl Iterator<Item = (u8, usize, &[u8])> {
    let mut pos = if jpeg.starts_with(&[0xFF, 0xD8]) { 2 } else { jpeg.len() };
    std::iter::from_fn(move || {
        loop {
            let &[0xFF, marker] = jpeg.get(pos..pos + 2)? else { return None };
            match marker {
                0xFF => pos += 1,
                0x01 | 0xD0..=0xD7 => pos += 2,
                0xD8..=0xDA => return None,
                _ => {
                    let len = u16::from_be_bytes([*jpeg.get(pos + 2)?, *jpeg.get(pos + 3)?]) as usize;
                    let payload = jpeg.get(pos + 4..pos + 2 + len.max(2))?;
                    let start = pos;
                    pos += 2 + len.max(2);
                    return Some((marker, start, payload));
                }
            }
        }
    })
}

/// The ICC profile embedded in a JPEG, reassembled from its APP2 chunks.
pub fn icc_profile(jpeg: &[u8]) -> Option<Vec<u8>> {
    let mut chunks: Vec<(u8, &[u8])> = segments(jpeg)
        .filter(|(m, _, _)| *m == 0xE2)
        .filter_map(|(_, _, p)| p.strip_prefix(ICC_TAG))
        .filter_map(|p| Some((*p.first()?, p.get(2..)?)))
        .collect();
    chunks.sort_by_key(|c| c.0);
    let total: usize = chunks.iter().map(|c| c.1.len()).sum();
    (total > 0 && total <= MAX_ICC).then(|| chunks.iter().flat_map(|c| c.1).copied().collect())
}

/// `jpeg` with `icc` embedded (after JFIF / EXIF). Unchanged when the profile does not fit one
/// segment or the data is not a JPEG.
pub fn with_icc(mut jpeg: Vec<u8>, icc: &[u8]) -> Vec<u8> {
    if icc.is_empty() || icc.len() > MAX_CHUNK || !jpeg.starts_with(&[0xFF, 0xD8]) {
        return jpeg;
    }
    // JFIF must directly follow the start marker, and readers expect EXIF next.
    let at = segments(&jpeg)
        .take_while(|(m, _, _)| matches!(m, 0xE0 | 0xE1))
        .last()
        .map_or(2, |(_, start, p)| start + 4 + p.len());
    let len = (icc.len() + ICC_TAG.len() + 4) as u16;
    let mut seg = Vec::with_capacity(icc.len() + 18);
    seg.extend([0xFF, 0xE2]);
    seg.extend(len.to_be_bytes());
    seg.extend(ICC_TAG);
    seg.extend([1, 1]);
    seg.extend(icc);
    jpeg.splice(at..at, seg);
    jpeg
}

/// Is this an RGB profile? (CMYK or grey ones do not describe the RGB pixels we decode.)
fn is_rgb(icc: &[u8]) -> bool {
    icc.get(16..20) == Some(b"RGB ")
}

/// Converts packed RGB pixels described by `icc` to sRGB. Pixels stay as they are when the
/// profile is unusable: a damaged tag must not lose the picture.
pub fn to_srgb(px: Vec<u8>, icc: &[u8]) -> Vec<u8> {
    const PIXELS: usize = 1 << 16;
    let transform = is_rgb(icc)
        .then(|| ColorProfile::new_from_slice(icc).ok())
        .flatten()
        .filter(|p| p.color_space == DataColorSpace::Rgb)
        .and_then(|p| {
            p.create_transform_8bit(Layout::Rgb, &ColorProfile::new_srgb(), Layout::Rgb, TransformOptions::default()).ok()
        });
    let Some(transform) = transform else { return px };
    let mut out = vec![0u8; px.len()];
    let done = out
        .par_chunks_mut(PIXELS * 3)
        .zip(px.par_chunks(PIXELS * 3))
        .all(|(dst, src)| transform.transform(src, dst).is_ok());
    if done { out } else { px }
}

/// Encodes pixels decoded from `source` as a JPEG of the same colours: small profiles are
/// carried over (free, and keeps the full gamut), large ones converted to sRGB.
pub(crate) fn encode_like(
    source: &[u8],
    px: Vec<u8>,
    w: u32,
    h: u32,
    quality: i32,
) -> Result<Vec<u8>, crate::thumb::ThumbError> {
    encode_tagged(px, w, h, quality, icc_profile(source).as_deref())
}

/// Encodes pixels described by `icc` (`None`: sRGB).
pub(crate) fn encode_tagged(
    px: Vec<u8>,
    w: u32,
    h: u32,
    quality: i32,
    icc: Option<&[u8]>,
) -> Result<Vec<u8>, crate::thumb::ThumbError> {
    match icc.filter(|icc| is_rgb(icc)) {
        Some(icc) if icc.len() <= MAX_CARRIED_ICC => {
            Ok(with_icc(crate::thumb::encode_rgb_jpeg(&px, w, h, quality)?, icc))
        }
        Some(icc) => crate::thumb::encode_rgb_jpeg(&to_srgb(px, icc), w, h, quality),
        None => crate::thumb::encode_rgb_jpeg(&px, w, h, quality),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::thumb;

    fn solid(rgb: [u8; 3]) -> Vec<u8> {
        thumb::encode_rgb_jpeg(&rgb.repeat(64 * 64), 64, 64, 95).unwrap()
    }

    fn near(px: &[u8], want: [u8; 3]) {
        for (got, want) in px[..3].iter().zip(want) {
            assert!(got.abs_diff(want) <= 3, "{:?} vs {want:?}", &px[..3]);
        }
    }

    /// Reference values from macOS ColorSync (AdobeRGB1998.icc → sRGB).
    #[test]
    fn adobe_rgb_converts_to_srgb() {
        near(&to_srgb(vec![128, 128, 128], adobe_rgb_icc()), [128, 128, 128]);
        near(&to_srgb(vec![100, 150, 200], adobe_rgb_icc()), [66, 151, 203]);
    }

    #[test]
    fn tag_round_trips_and_survives_resizing_and_cropping() {
        let tagged = with_icc(solid([100, 150, 200]), adobe_rgb_icc());
        assert_eq!(icc_profile(&tagged).unwrap(), adobe_rgb_icc());
        let small = thumb::make_thumbnail(&tagged, 32, 90).unwrap().jpeg;
        assert_eq!(icc_profile(&small).unwrap(), adobe_rgb_icc());
        let crop = thumb::make_crop_oriented(&tagged, [0.0, 0.0, 0.5, 0.5], 32, 90, 6).unwrap().jpeg;
        assert_eq!(icc_profile(&crop).unwrap(), adobe_rgb_icc());
        // Exports are sRGB pixels; untagged sources are not touched.
        near(&thumb::decode_preview_oriented(&tagged, u32::MAX, 1).unwrap().0, [66, 151, 203]);
        near(&thumb::decode_preview_oriented(&solid([100, 150, 200]), u32::MAX, 1).unwrap().0, [100, 150, 200]);
        assert!(icc_profile(&thumb::make_thumbnail(&solid([9, 9, 9]), 32, 90).unwrap().jpeg).is_none());
    }

    #[test]
    fn bad_profiles_leave_the_picture_alone() {
        let mut fake = vec![7u8; 200];
        fake[16..20].copy_from_slice(b"RGB ");
        assert_eq!(to_srgb(vec![1, 2, 3], &fake), [1, 2, 3]);
        assert_eq!(to_srgb(vec![1, 2, 3], b"short"), [1, 2, 3]);
        assert!(icc_profile(&[0xFF, 0xD8, 0xFF, 0xE2, 0xFF, 0xFF]).is_none());
        assert!(icc_profile(b"").is_none());
        assert_eq!(with_icc(vec![1, 2], adobe_rgb_icc()), [1, 2]);
    }
}
