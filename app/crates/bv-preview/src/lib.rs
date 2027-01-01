//! Find and read the JPEG previews that cameras embed in RAW files.
//!
//! Nothing here decodes RAW sensor data. Opening a file reads its first
//! 128 KB, walks the container structure (TIFF IFDs, maker notes, ISO BMFF
//! boxes, RAF header) and validates each JPEG it finds by reading only the
//! JPEG's header. Pixel bytes are read later, on demand, for the one preview
//! that is actually needed.
//!
//! ```no_run
//! let raw = bv_preview::RawFile::open("DSC_0001.NEF".as_ref())?;
//! let full = raw.info().largest().unwrap();          // single-image view
//! let grid = raw.info().smallest_at_least(400);      // thumbnail source
//! let bytes = raw.read(full)?;
//! # Ok::<(), bv_preview::Error>(())
//! ```

pub mod color;
mod cr3;
mod heif;
mod jpeg;
mod raf;
pub mod raw_decode;
mod source;
mod still;
mod tiff;
pub mod thumb;

use std::fmt;
use std::path::{Path, PathBuf};

use source::Source;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error(transparent)]
    Io(#[from] std::io::Error),
    #[error("unsupported file format")]
    Unsupported,
}

pub type Result<T> = std::result::Result<T, Error>;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Format {
    /// TIFF-family RAW: NEF, ARW, ORF, DNG, PEF, RW2, …
    Tiff,
    Cr3,
    Raf,
    /// A plain JPEG file: the file itself is the only "embedded" image.
    Jpeg,
    /// A finished picture (TIFF, PNG, WebP, HEIF) rendered to JPEG when read.
    Still,
}

/// Where in the container an embedded image was found. Diagnostic only.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Origin {
    Ifd(u8),
    SubIfd(u8),
    ExifIfd,
    NikonPreviewIfd,
    OlympusCameraSettings,
    RafHeader,
    Cr3Track(u8),
    Cr3Prvw,
    WholeFile,
}

impl fmt::Display for Origin {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Ifd(i) => write!(f, "IFD{i}"),
            Self::SubIfd(i) => write!(f, "SubIFD{i}"),
            Self::ExifIfd => write!(f, "ExifIFD"),
            Self::NikonPreviewIfd => write!(f, "Nikon PreviewIFD"),
            Self::OlympusCameraSettings => write!(f, "Olympus CameraSettings"),
            Self::RafHeader => write!(f, "RAF header"),
            Self::Cr3Track(i) => write!(f, "CR3 track {i}"),
            Self::Cr3Prvw => write!(f, "CR3 PRVW"),
            Self::WholeFile => write!(f, "whole file"),
        }
    }
}

/// An unvalidated byte range that might hold a JPEG.
#[derive(Debug, Clone, Copy)]
struct Candidate {
    offset: u64,
    length: u64,
    origin: Origin,
}

/// A validated, DCT-coded JPEG inside the file.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct EmbeddedJpeg {
    pub offset: u64,
    pub length: u64,
    pub width: u32,
    pub height: u32,
    pub origin: Origin,
}

impl EmbeddedJpeg {
    pub fn long_edge(&self) -> u32 {
        self.width.max(self.height)
    }
    pub fn pixels(&self) -> u64 {
        self.width as u64 * self.height as u64
    }
}

/// Shooting data from EXIF, for the info panel. Every field is optional.
/// CR3 reads it from the `CMT1`/`CMT2`/`CMT4` boxes, RAF from the embedded JPEG's EXIF.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Meta {
    pub make: Option<String>,
    pub model: Option<String>,
    pub lens: Option<String>,
    /// Seconds, as (numerator, denominator).
    pub exposure: Option<(u32, u32)>,
    pub f_number: Option<(u32, u32)>,
    pub focal_length: Option<(u32, u32)>,
    /// EXIF FocalLengthIn35mmFilm, in mm (0 = unknown is dropped).
    pub focal_35mm: Option<u16>,
    pub iso: Option<u32>,
    /// EXIF ExposureBiasValue (EV), signed rational (numerator, denominator).
    pub exposure_bias: Option<(i32, i32)>,
    /// EXIF ExposureProgram (1=M, 2=P, 3=A/Av, 4=S/Tv, …).
    pub exposure_program: Option<u16>,
    /// EXIF MeteringMode (1=Avg, 2=Center, 3=Spot, 5=Matrix/Pattern, 6=Partial).
    pub metering_mode: Option<u16>,
    /// EXIF WhiteBalance (0=Auto, 1=Manual).
    pub white_balance: Option<u16>,
    /// EXIF Flash bitfield (bit 0 = flash fired).
    pub flash: Option<u16>,
    /// EXIF ColorSpace (1=sRGB, 65535=Uncalibrated/Adobe RGB).
    pub color_space: Option<u16>,
    /// EXIF InteroperabilityIndex is `R03`: the DCF option file, i.e. Adobe RGB.
    pub interop_adobe: bool,
    /// Nikon maker note ColorSpace (1=sRGB, 2=Adobe RGB). A NEF records it nowhere else.
    pub nikon_color_space: Option<u16>,
    /// DNG PreviewColorSpace (2=sRGB, 3=Adobe RGB): what the previews are in, whatever EXIF says.
    pub dng_preview_space: Option<u16>,
    /// EXIF SubjectDistance (0x9206), in meters as (numerator, denominator).
    pub subject_distance: Option<(u32, u32)>,
    /// EXIF DateTimeOriginal, "YYYY:MM:DD HH:MM:SS".
    pub taken: Option<String>,
    /// EXIF SubSecTimeOriginal (digits after decimal point, e.g. "42").
    pub subsec_original: Option<String>,
    /// EXIF BodySerialNumber.
    pub body_serial: Option<String>,
    /// Signed decimal latitude (WGS-84; negative = South).
    pub gps_lat: Option<f64>,
    /// Signed decimal longitude (WGS-84; negative = West).
    pub gps_lon: Option<f64>,
    /// Altitude in meters (negative = below sea level).
    pub gps_alt: Option<f64>,
}

#[derive(Debug, Clone)]
pub struct PreviewInfo {
    pub format: Format,
    /// EXIF orientation (1–8) from the container, when it records one.
    pub orientation: Option<u16>,
    pub meta: Meta,
    /// Largest first. May be empty: the file has no usable embedded JPEG.
    pub images: Vec<EmbeddedJpeg>,
    /// The picture's real size, for [`Format::Still`] (its largest rendering can be smaller).
    pub full_size: Option<(u32, u32)>,
}

impl PreviewInfo {
    /// Are the camera's JPEGs in Adobe RGB? They carry no ICC profile, only these hints.
    pub fn is_adobe_rgb(&self) -> bool {
        let m = &self.meta;
        match (m.dng_preview_space, m.color_space) {
            (Some(space), _) => space == 3,
            (None, Some(2)) => true,
            (None, None | Some(0xFFFF)) => m.interop_adobe || m.nikon_color_space == Some(2),
            _ => false,
        }
    }

    pub fn largest(&self) -> Option<&EmbeddedJpeg> {
        self.images.first()
    }

    /// The cheapest image that still covers `long_edge` pixels, or the largest
    /// one if none does. Use it to pick a thumbnail source.
    pub fn smallest_at_least(&self, long_edge: u32) -> Option<&EmbeddedJpeg> {
        self.images
            .iter()
            .rev()
            .find(|i| i.long_edge() >= long_edge)
            .or_else(|| self.largest())
    }
}

pub struct RawFile {
    src: Source,
    info: PreviewInfo,
    still: Option<(PathBuf, still::Kind)>,
}

impl RawFile {
    pub fn open(path: &Path) -> Result<Self> {
        let src = Source::open(path)?;
        if let Some(kind) = still::sniff(src.head(), path) {
            let info = still::inspect(&src, path, kind).ok_or(Error::Unsupported)?;
            return Ok(Self { src, info, still: Some((path.to_path_buf(), kind)) });
        }
        let info = inspect(&src)?;
        Ok(Self { src, info, still: None })
    }

    pub fn info(&self) -> &PreviewInfo {
        &self.info
    }

    /// Reads the bytes of one embedded JPEG. One in Adobe RGB without a profile gets the
    /// profile, so everything downstream shows, resizes and exports the right colours.
    pub fn read(&self, img: &EmbeddedJpeg) -> Result<Vec<u8>> {
        if let Some((path, kind)) = &self.still {
            return still::render(path, *kind, img, self.info.is_adobe_rgb()).ok_or(Error::Unsupported);
        }
        let bytes = self.src.read_vec(img.offset, img.length)?;
        if self.info.is_adobe_rgb() && color::icc_profile(&bytes).is_none() {
            return Ok(color::with_icc(bytes, color::adobe_rgb_icc()));
        }
        Ok(bytes)
    }
}

fn inspect(src: &Source) -> Result<PreviewInfo> {
    let head = src.head();
    let mut orientation = None;
    let mut meta = Meta::default();
    let (format, candidates) = if head.starts_with(raf::MAGIC) {
        // Shooting data lives in the embedded JPEG's EXIF; its candidates are ignored.
        if let Some(base) = raf::exif_tiff_offset(src) {
            let mut w = tiff::Walker::new(src);
            w.run_at(base);
            orientation = w.orientation;
            meta = w.meta;
        }
        (Format::Raf, raf::candidates(src))
    } else if cr3::sniff(head) {
        let (candidates, cmt) = cr3::walk(src);
        let mut w = tiff::Walker::new(src);
        for c in cmt {
            let ifd = match c.n {
                1 => tiff::Ifd::Main,
                2 => tiff::Ifd::Exif,
                4 => tiff::Ifd::Gps,
                _ => continue,
            };
            w.run_ifd_at(c.tiff, ifd);
        }
        orientation = w.orientation;
        meta = w.meta;
        (Format::Cr3, candidates)
    } else if tiff::sniff(head) {
        let mut w = tiff::Walker::new(src);
        w.run();
        if tiff::is_panasonic(head)
            && let Some(base) =
                w.candidates.iter().find_map(|c| jpeg::embedded_exif_offset(src, c.offset, c.length))
        {
            // The JPEG's EXIF is the complete one; what the RW2 itself records goes on top.
            let mut exif = tiff::Walker::new(src);
            exif.run_at(base);
            w = tiff::Walker::new(src);
            w.orientation = exif.orientation;
            w.meta = exif.meta;
            w.run();
        }
        orientation = w.orientation;
        meta = w.meta;
        (Format::Tiff, w.candidates)
    } else if head.starts_with(&[0xFF, 0xD8, 0xFF]) {
        // The JPEG's own EXIF: orientation and shooting data. Its candidates
        // (the 160 px EXIF thumbnail) are ignored; the file itself is the image.
        if let Some(base) = jpeg::exif_tiff_offset(head) {
            let mut w = tiff::Walker::new(src);
            w.run_at(base);
            orientation = w.orientation;
            meta = w.meta;
        }
        let whole = Candidate { offset: 0, length: src.len(), origin: Origin::WholeFile };
        (Format::Jpeg, vec![whole])
    } else {
        return Err(Error::Unsupported);
    };

    let mut images: Vec<EmbeddedJpeg> = Vec::with_capacity(candidates.len());
    for c in candidates {
        if images.iter().any(|i| i.offset == c.offset) {
            continue;
        }
        let length = c.length.min(src.len().saturating_sub(c.offset));
        if let Some((width, height)) = jpeg::probe(src, c.offset, length) {
            images.push(EmbeddedJpeg { offset: c.offset, length, width, height, origin: c.origin });
        }
    }
    images.sort_by_key(|i| std::cmp::Reverse(i.pixels()));
    Ok(PreviewInfo { format, orientation, meta, images, full_size: None })
}
