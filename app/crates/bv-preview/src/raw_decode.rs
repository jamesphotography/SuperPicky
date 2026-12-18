//! On-demand full-resolution RAW decoding via pure-Rust `rawler`.
//!
//! Used only as a fallback when a RAW file has no embedded JPEG preview or its
//! largest embedded preview is too small for 1:1 inspection (e.g. DJI drone DNGs
//! that embed 960×720 previews, or some Fujifilm/OM previews).

use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::Path;

use rawler::imgop::develop::RawDevelop;
use turbojpeg::{Compressor, Image, PixelFormat, Subsamp};

use crate::thumb::{orient, ThumbError};

#[derive(Debug, thiserror::Error)]
pub enum DecodeError {
    #[error("raw decode: {0}")]
    Raw(String),
    #[error("jpeg encode: {0}")]
    Jpeg(#[from] turbojpeg::Error),
    #[error("thumb: {0}")]
    Thumb(#[from] ThumbError),
}

/// Decodes `path` from sensor RAW data into an upright sRGB JPEG.
///
/// `orientation_override` overrides the file's EXIF orientation when the user
/// has explicitly rotated the photo inside Birdsville.
pub fn decode_raw_to_jpeg(
    path: &Path,
    quality: i32,
    orientation_override: Option<u16>,
) -> Result<Vec<u8>, DecodeError> {
    let (px, ow, oh) = catch_unwind(AssertUnwindSafe(|| -> Result<(Vec<u8>, usize, usize), DecodeError> {
        let raw_image = rawler::decode_file(path).map_err(|e| DecodeError::Raw(e.to_string()))?;
        let orientation = orientation_override.unwrap_or_else(|| raw_image.orientation.to_u16());

        let dev = RawDevelop::default();
        let intermediate = dev
            .develop_intermediate(&raw_image)
            .map_err(|e| DecodeError::Raw(e.to_string()))?;

        let dyn_img = intermediate
            .to_dynamic_image()
            .ok_or_else(|| DecodeError::Raw("unsupported intermediate pixel format".into()))?;
        let rgb = dyn_img.to_rgb8();
        let w = rgb.width() as usize;
        let h = rgb.height() as usize;
        Ok(orient(rgb.into_raw(), w, h, orientation))
    }))
    .map_err(|_| DecodeError::Raw("rawler panicked".into()))??;

    let mut comp = Compressor::new()?;
    comp.set_quality(quality)?;
    comp.set_subsamp(Subsamp::Sub2x2)?;
    let jpeg = comp.compress_to_vec(Image {
        pixels: px.as_slice(),
        width: ow,
        pitch: ow * 3,
        height: oh,
        format: PixelFormat::RGB,
    })?;
    Ok(jpeg)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn malformed_dng_returns_err_without_panic() {
        let dir = std::env::temp_dir().join(format!("bv-raw-decode-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("corrupt.dng");
        let mut data = vec![0xA5u8; 4096];
        data[..4].copy_from_slice(b"II*\0");
        fs::write(&path, &data).unwrap();

        let res = decode_raw_to_jpeg(&path, 90, None);
        assert!(res.is_err());

        let _ = fs::remove_dir_all(&dir);
    }
}
