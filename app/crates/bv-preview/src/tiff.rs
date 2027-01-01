//! TIFF-based RAW containers: NEF, ARW, ORF, DNG, PEF, RW2, …
//!
//! Walks the IFD chain, SubIFDs, the Exif IFD and the Nikon / Olympus maker
//! notes, collecting every byte range that *might* be a JPEG. The caller
//! validates candidates with [`crate::jpeg::probe`], so this module is free to
//! be generous.

use std::collections::HashSet;

use crate::source::Source;
use crate::{Candidate, Meta, Origin};

/// Upper bounds that keep a corrupt or hostile file from looping forever.
const MAX_IFDS: usize = 64;
const MAX_ENTRIES: u16 = 1024;
const MAX_ARRAY: u32 = 64;

const TAG_COMPRESSION: u16 = 0x0103;
const TAG_STRIP_OFFSETS: u16 = 0x0111;
const TAG_ORIENTATION: u16 = 0x0112;
const TAG_STRIP_BYTE_COUNTS: u16 = 0x0117;
const TAG_SUB_IFDS: u16 = 0x014A;
const TAG_JPEG_OFFSET: u16 = 0x0201;
const TAG_JPEG_LENGTH: u16 = 0x0202;
const TAG_EXIF_IFD: u16 = 0x8769;
const TAG_GPS_IFD: u16 = 0x8825;
const TAG_GPS_LAT_REF: u16 = 0x0001;
const TAG_GPS_LAT: u16 = 0x0002;
const TAG_GPS_LON_REF: u16 = 0x0003;
const TAG_GPS_LON: u16 = 0x0004;
const TAG_GPS_ALT_REF: u16 = 0x0005;
const TAG_GPS_ALT: u16 = 0x0006;
const TAG_GPS_STATUS: u16 = 0x0009;
const TAG_MAKER_NOTE: u16 = 0x927C;
/// 松下的预览图标签，只在 RW2 里是这个意思；新机型的第二张更大。
/// Panasonic's previews, with this meaning in RW2 only; newer bodies add the larger second one.
const TAG_PANASONIC_JPEG: u16 = 0x002E;
const TAG_PANASONIC_JPEG2: u16 = 0x0127;
const PANASONIC_MAGIC: u16 = 0x55;
const TAG_NIKON_PREVIEW_IFD: u16 = 0x0011;
const TAG_OLYMPUS_CAMERA_SETTINGS: u16 = 0x2020;
const TAG_OLYMPUS_PREVIEW_START: u16 = 0x0101;
const TAG_OLYMPUS_PREVIEW_LENGTH: u16 = 0x0102;
const TAG_MAKE: u16 = 0x010F;
const TAG_MODEL: u16 = 0x0110;
const TAG_EXPOSURE_TIME: u16 = 0x829A;
const TAG_F_NUMBER: u16 = 0x829D;
const TAG_EXPOSURE_PROGRAM: u16 = 0x8822;
const TAG_ISO: u16 = 0x8827;
const TAG_DATE_TIME_ORIGINAL: u16 = 0x9003;
const TAG_EXPOSURE_BIAS: u16 = 0x9204;
const TAG_SUBJECT_DISTANCE: u16 = 0x9206;
const TAG_METERING_MODE: u16 = 0x9207;
const TAG_FLASH: u16 = 0x9209;
const TAG_FOCAL_LENGTH: u16 = 0x920A;
const TAG_SUBSEC_TIME_ORIGINAL: u16 = 0x9291;
const TAG_COLOR_SPACE: u16 = 0xA001;
const TAG_INTEROP_IFD: u16 = 0xA005;
const TAG_INTEROP_INDEX: u16 = 0x0001;
const TAG_NIKON_COLOR_SPACE: u16 = 0x001E;
const TAG_DNG_PREVIEW_SPACE: u16 = 0xC71A;
const TAG_WHITE_BALANCE: u16 = 0xA403;
const TAG_FOCAL_35MM: u16 = 0xA405;
const TAG_BODY_SERIAL: u16 = 0xA431;
const TAG_LENS_MODEL: u16 = 0xA434;
/// Longest ASCII value we keep (camera and lens names are far shorter).
const MAX_ASCII: u32 = 128;

#[derive(Clone, Copy, PartialEq, Eq)]
enum Endian {
    Little,
    Big,
}

impl Endian {
    fn from_marker(b: &[u8]) -> Option<Self> {
        match b.get(..2)? {
            b"II" => Some(Self::Little),
            b"MM" => Some(Self::Big),
            _ => None,
        }
    }
    fn u16(self, b: &[u8]) -> u16 {
        let a = [b[0], b[1]];
        match self {
            Self::Little => u16::from_le_bytes(a),
            Self::Big => u16::from_be_bytes(a),
        }
    }
    fn u32(self, b: &[u8]) -> u32 {
        let a = [b[0], b[1], b[2], b[3]];
        match self {
            Self::Little => u32::from_le_bytes(a),
            Self::Big => u32::from_be_bytes(a),
        }
    }
}

/// One TIFF "space": offsets inside it are relative to `base`.
#[derive(Clone, Copy)]
struct Space {
    base: u64,
    endian: Endian,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Kind {
    /// IFD0, IFD1, … — the main chain.
    Main,
    Sub,
    Exif,
    Interop,
    Gps,
    NikonMaker,
    NikonPreview,
    OlympusMaker,
    OlympusCameraSettings,
}

/// The kind of the first IFD of a standalone TIFF, for [`Walker::run_ifd_at`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Ifd {
    Main,
    Exif,
    Gps,
}

struct Entry {
    tag: u16,
    typ: u16,
    count: u32,
    /// The 4-byte value/offset field, raw.
    raw: [u8; 4],
}

pub struct Walker<'a> {
    src: &'a Source,
    pub candidates: Vec<Candidate>,
    pub orientation: Option<u16>,
    pub meta: Meta,
    /// The file is a Panasonic RW2.
    panasonic: bool,
    visited: HashSet<u64>,
    main_index: u8,
    sub_index: u8,
}

/// Returns true when the header looks like a TIFF-family RAW we can walk.
pub fn sniff(head: &[u8]) -> bool {
    let Some(e) = Endian::from_marker(head) else { return false };
    if head.len() < 8 {
        return false;
    }
    // 42 = TIFF, 0x4F52 / 0x5352 = Olympus ORF ("IIRO" / "IIRS"), 0x55 = Panasonic RW2.
    matches!(e.u16(&head[2..]), 42 | 0x4F52 | 0x5352 | PANASONIC_MAGIC)
}

/// Is this a Panasonic RW2? Its shooting data is in the EXIF of the embedded JPEG.
pub fn is_panasonic(head: &[u8]) -> bool {
    head.len() >= 4 && Endian::from_marker(head).is_some_and(|e| e.u16(&head[2..]) == PANASONIC_MAGIC)
}

impl<'a> Walker<'a> {
    pub fn new(src: &'a Source) -> Self {
        Self {
            src,
            candidates: Vec::new(),
            orientation: None,
            meta: Meta::default(),
            panasonic: false,
            visited: HashSet::new(),
            main_index: 0,
            sub_index: 0,
        }
    }

    pub fn run(&mut self) {
        self.panasonic = is_panasonic(self.src.head());
        self.run_at(0);
    }

    /// Walks a TIFF structure whose header starts at `base` (0 for a RAW
    /// file; just past "Exif\0\0" for a JPEG's APP1 segment).
    pub fn run_at(&mut self, base: u64) {
        let mut hdr = [0u8; 8];
        if self.src.read_at(base, &mut hdr).is_err() {
            return;
        }
        let Some(endian) = Endian::from_marker(&hdr) else { return };
        let space = Space { base, endian };
        let first = endian.u32(&hdr[4..]) as u64;
        self.walk(space, first, Kind::Main);
    }

    /// Walks a standalone TIFF at `base` whose first IFD is of the given kind: Canon CR3 keeps
    /// IFD0, the Exif IFD and the GPS IFD as separate TIFFs (`CMT1`, `CMT2`, `CMT4`).
    pub fn run_ifd_at(&mut self, base: u64, ifd: Ifd) {
        let mut hdr = [0u8; 8];
        if self.src.read_at(base, &mut hdr).is_err() {
            return;
        }
        let Some(endian) = Endian::from_marker(&hdr) else { return };
        let kind = match ifd {
            Ifd::Main => Kind::Main,
            Ifd::Exif => Kind::Exif,
            Ifd::Gps => Kind::Gps,
        };
        self.walk(Space { base, endian }, endian.u32(&hdr[4..]) as u64, kind);
    }

    fn walk(&mut self, space: Space, rel_off: u64, kind: Kind) {
        let mut next = Some(rel_off);
        while let Some(rel) = next.take() {
            let abs = space.base + rel;
            if rel == 0 || self.visited.len() >= MAX_IFDS || !self.visited.insert(abs) {
                return;
            }
            let Some((entries, next_rel)) = self.read_ifd(space, abs) else { return };
            self.visit(space, kind, &entries);
            if kind == Kind::Main && next_rel != 0 {
                self.main_index = self.main_index.saturating_add(1);
                next = Some(next_rel as u64);
            }
        }
    }

    fn read_ifd(&self, space: Space, abs: u64) -> Option<(Vec<Entry>, u32)> {
        let mut n = [0u8; 2];
        self.src.read_at(abs, &mut n).ok()?;
        let count = space.endian.u16(&n);
        if count == 0 || count > MAX_ENTRIES {
            return None;
        }
        let body = self.src.read_vec(abs + 2, count as u64 * 12 + 4).ok()?;
        let entries = body[..count as usize * 12]
            .as_chunks::<12>()
            .0
            .iter()
            .map(|e| Entry {
                tag: space.endian.u16(&e[0..]),
                typ: space.endian.u16(&e[2..]),
                count: space.endian.u32(&e[4..]),
                raw: [e[8], e[9], e[10], e[11]],
            })
            .collect();
        let next = space.endian.u32(&body[count as usize * 12..]);
        Some((entries, next))
    }

    /// Reads SHORT / LONG / IFD values (inline or out-of-line) as u64s.
    fn values(&self, space: Space, e: &Entry) -> Vec<u64> {
        let size = match e.typ {
            3 => 2,       // SHORT
            4 | 13 => 4,  // LONG, IFD
            _ => return Vec::new(),
        };
        let count = e.count.min(MAX_ARRAY);
        let total = size * count as usize;
        let buf;
        let bytes: &[u8] = if total <= 4 {
            &e.raw[..total]
        } else {
            let off = space.base + space.endian.u32(&e.raw) as u64;
            match self.src.read_vec(off, total as u64) {
                Ok(b) => {
                    buf = b;
                    &buf
                }
                Err(_) => return Vec::new(),
            }
        };
        bytes
            .chunks_exact(size)
            .map(|c| if size == 2 { space.endian.u16(c) as u64 } else { space.endian.u32(c) as u64 })
            .collect()
    }

    fn first(&self, space: Space, e: &Entry) -> Option<u64> {
        self.values(space, e).first().copied()
    }

    /// An ASCII value, trimmed of NULs and spaces; `None` if empty.
    fn ascii(&self, space: Space, e: &Entry) -> Option<String> {
        if e.typ != 2 || e.count == 0 || e.count > MAX_ASCII {
            return None;
        }
        let bytes = if e.count <= 4 {
            e.raw[..e.count as usize].to_vec()
        } else {
            let off = space.base + space.endian.u32(&e.raw) as u64;
            self.src.read_vec(off, e.count as u64).ok()?
        };
        let s = String::from_utf8_lossy(&bytes);
        let s = s.trim_matches(|c: char| c == '\0' || c.is_whitespace());
        (!s.is_empty()).then(|| s.to_string())
    }

    /// The first unsigned RATIONAL as (numerator, denominator).
    fn rational(&self, space: Space, e: &Entry) -> Option<(u32, u32)> {
        if e.typ != 5 || e.count == 0 {
            return None;
        }
        let off = space.base + space.endian.u32(&e.raw) as u64;
        let mut b = [0u8; 8];
        self.src.read_at(off, &mut b).ok()?;
        let (n, d) = (space.endian.u32(&b), space.endian.u32(&b[4..]));
        (d != 0).then_some((n, d))
    }

    /// The first signed SRATIONAL as (numerator, denominator).
    fn srational(&self, space: Space, e: &Entry) -> Option<(i32, i32)> {
        if e.typ != 10 || e.count == 0 {
            return None;
        }
        let off = space.base + space.endian.u32(&e.raw) as u64;
        let mut b = [0u8; 8];
        self.src.read_at(off, &mut b).ok()?;
        let (n, d) = (space.endian.u32(&b) as i32, space.endian.u32(&b[4..]) as i32);
        (d != 0).then_some((n, d))
    }

    /// Reads 3 unsigned RATIONALs (degrees, minutes, seconds) and converts to decimal degrees.
    fn gps_dms(&self, space: Space, e: &Entry) -> Option<f64> {
        if e.typ != 5 || e.count < 3 {
            return None;
        }
        let off = space.base + space.endian.u32(&e.raw) as u64;
        let mut b = [0u8; 24];
        self.src.read_at(off, &mut b).ok()?;
        let mut vals = [0.0f64; 3];
        for i in 0..3 {
            let n = space.endian.u32(&b[i * 8..]);
            let d = space.endian.u32(&b[i * 8 + 4..]);
            if d == 0 {
                return None;
            }
            vals[i] = n as f64 / d as f64;
        }
        let deg = vals[0] + vals[1] / 60.0 + vals[2] / 3600.0;
        deg.is_finite().then_some(deg)
    }

    fn visit_gps(&mut self, space: Space, entries: &[Entry]) {
        let mut lat_ref: Option<String> = None;
        let mut lat: Option<f64> = None;
        let mut lon_ref: Option<String> = None;
        let mut lon: Option<f64> = None;
        let mut alt_ref: u8 = 0;
        let mut alt: Option<f64> = None;
        let mut status: Option<String> = None;

        for e in entries {
            match e.tag {
                TAG_GPS_LAT_REF => lat_ref = self.ascii(space, e),
                TAG_GPS_LAT => lat = self.gps_dms(space, e),
                TAG_GPS_LON_REF => lon_ref = self.ascii(space, e),
                TAG_GPS_LON => lon = self.gps_dms(space, e),
                TAG_GPS_ALT_REF if e.typ == 1 && e.count >= 1 => alt_ref = e.raw[0],
                TAG_GPS_ALT => {
                    alt = self.rational(space, e).map(|(n, d)| n as f64 / d as f64);
                }
                TAG_GPS_STATUS => status = self.ascii(space, e),
                _ => {}
            }
        }

        if let (Some(la), Some(lo)) = (lat, lon) {
            let signed_lat = if lat_ref.as_deref().is_some_and(|r| r.eq_ignore_ascii_case("S")) {
                -la
            } else {
                la
            };
            let signed_lon = if lon_ref.as_deref().is_some_and(|r| r.eq_ignore_ascii_case("W")) {
                -lo
            } else {
                lo
            };
            if gps_valid(signed_lat, signed_lon, status.as_deref()) {
                self.meta.gps_lat = Some(signed_lat);
                self.meta.gps_lon = Some(signed_lon);
                if let Some(a) = alt
                    && a.is_finite()
                {
                    self.meta.gps_alt = Some(if alt_ref == 1 { -a } else { a });
                }
            }
        }
    }

    fn visit(&mut self, space: Space, kind: Kind, entries: &[Entry]) {
        if kind == Kind::Gps {
            self.visit_gps(space, entries);
            return;
        }

        let origin = match kind {
            Kind::Main => Origin::Ifd(self.main_index),
            Kind::Sub => Origin::SubIfd(self.sub_index),
            Kind::Exif | Kind::Interop | Kind::Gps => Origin::ExifIfd,
            Kind::NikonPreview | Kind::NikonMaker => Origin::NikonPreviewIfd,
            Kind::OlympusMaker | Kind::OlympusCameraSettings => Origin::OlympusCameraSettings,
        };

        if kind == Kind::OlympusCameraSettings {
            let get = |tag| entries.iter().find(|e| e.tag == tag).and_then(|e| self.first(space, e));
            if let (Some(start), Some(len)) =
                (get(TAG_OLYMPUS_PREVIEW_START), get(TAG_OLYMPUS_PREVIEW_LENGTH))
            {
                self.push(space.base + start, len, origin);
            }
            return;
        }

        let mut jpeg_off = None;
        let mut jpeg_len = None;
        let mut compression = None;
        let mut strips = Vec::new();
        let mut strip_counts = Vec::new();
        let mut children: Vec<(u64, Kind)> = Vec::new();
        let mut maker_note = None;

        for e in entries {
            match (kind, e.tag) {
                (Kind::NikonMaker, TAG_NIKON_PREVIEW_IFD) => {
                    if let Some(v) = self.first(space, e) {
                        children.push((v, Kind::NikonPreview));
                    }
                }
                (Kind::NikonMaker, TAG_NIKON_COLOR_SPACE) => {
                    self.meta.nikon_color_space = self.first(space, e).and_then(|v| u16::try_from(v).ok());
                }
                (Kind::NikonMaker, _) => {}
                (Kind::Interop, TAG_INTEROP_INDEX) => {
                    self.meta.interop_adobe = self.ascii(space, e).is_some_and(|s| s == "R03");
                }
                (Kind::Interop, _) => {}
                (Kind::OlympusMaker, TAG_OLYMPUS_CAMERA_SETTINGS) => {
                    // Stored as type IFD (13), or as UNDEFINED with an offset.
                    let v = if e.typ == 13 || e.typ == 4 {
                        self.first(space, e)
                    } else {
                        Some(space.endian.u32(&e.raw) as u64)
                    };
                    if let Some(v) = v {
                        children.push((v, Kind::OlympusCameraSettings));
                    }
                }
                (Kind::OlympusMaker, _) => {}
                (Kind::Main, TAG_PANASONIC_JPEG | TAG_PANASONIC_JPEG2) if self.panasonic && e.count > 4 => {
                    self.push(space.base + space.endian.u32(&e.raw) as u64, e.count as u64, origin);
                }
                (_, TAG_JPEG_OFFSET) => jpeg_off = self.first(space, e),
                (_, TAG_JPEG_LENGTH) => jpeg_len = self.first(space, e),
                (_, TAG_COMPRESSION) => compression = self.first(space, e),
                (_, TAG_STRIP_OFFSETS) => strips = self.values(space, e),
                (_, TAG_STRIP_BYTE_COUNTS) => strip_counts = self.values(space, e),
                (Kind::Main, TAG_ORIENTATION) if self.main_index == 0 => {
                    self.orientation = self.first(space, e).map(|v| v as u16);
                }
                (Kind::Main, TAG_MAKE) if self.main_index == 0 => self.meta.make = self.ascii(space, e),
                (Kind::Main, TAG_MODEL) if self.main_index == 0 => self.meta.model = self.ascii(space, e),
                (Kind::Exif, TAG_EXPOSURE_TIME) => self.meta.exposure = self.rational(space, e),
                (Kind::Exif, TAG_F_NUMBER) => self.meta.f_number = self.rational(space, e),
                (Kind::Exif, TAG_EXPOSURE_PROGRAM) => {
                    self.meta.exposure_program = self.first(space, e).and_then(|v| u16::try_from(v).ok());
                }
                (Kind::Exif, TAG_EXPOSURE_BIAS) => self.meta.exposure_bias = self.srational(space, e),
                (Kind::Exif, TAG_SUBJECT_DISTANCE) => {
                    self.meta.subject_distance = self.rational(space, e);
                }
                (Kind::Exif, TAG_METERING_MODE) => {
                    self.meta.metering_mode = self.first(space, e).and_then(|v| u16::try_from(v).ok());
                }
                (Kind::Exif, TAG_FLASH) => {
                    self.meta.flash = self.first(space, e).and_then(|v| u16::try_from(v).ok());
                }
                (Kind::Exif, TAG_FOCAL_LENGTH) => self.meta.focal_length = self.rational(space, e),
                (Kind::Exif, TAG_FOCAL_35MM) => {
                    self.meta.focal_35mm = self.first(space, e).and_then(|v| u16::try_from(v).ok()).filter(|&v| v > 0);
                }
                (Kind::Exif, TAG_ISO) => self.meta.iso = self.first(space, e).map(|v| v as u32),
                (Kind::Exif, TAG_DATE_TIME_ORIGINAL) => self.meta.taken = self.ascii(space, e),
                (Kind::Exif, TAG_SUBSEC_TIME_ORIGINAL) => {
                    self.meta.subsec_original = self.ascii(space, e);
                }
                (Kind::Exif, TAG_COLOR_SPACE) => {
                    self.meta.color_space = self.first(space, e).and_then(|v| u16::try_from(v).ok());
                }
                (Kind::Exif, TAG_WHITE_BALANCE) => {
                    self.meta.white_balance = self.first(space, e).and_then(|v| u16::try_from(v).ok());
                }
                (Kind::Exif, TAG_BODY_SERIAL) => self.meta.body_serial = self.ascii(space, e),
                (Kind::Exif, TAG_LENS_MODEL) => self.meta.lens = self.ascii(space, e),
                (Kind::Main | Kind::Sub, TAG_SUB_IFDS) => {
                    children.extend(self.values(space, e).into_iter().map(|v| (v, Kind::Sub)));
                }
                (Kind::Main, TAG_EXIF_IFD) => {
                    if let Some(v) = self.first(space, e) {
                        children.push((v, Kind::Exif));
                    }
                }
                (Kind::Exif, TAG_INTEROP_IFD) => {
                    if let Some(v) = self.first(space, e) {
                        children.push((v, Kind::Interop));
                    }
                }
                (Kind::Main | Kind::Sub, TAG_DNG_PREVIEW_SPACE) => {
                    self.meta.dng_preview_space = self.first(space, e).and_then(|v| u16::try_from(v).ok());
                }
                (Kind::Main, TAG_GPS_IFD) => {
                    if let Some(v) = self.first(space, e) {
                        children.push((v, Kind::Gps));
                    }
                }
                (Kind::Exif, TAG_MAKER_NOTE) => {
                    maker_note = Some(space.base + space.endian.u32(&e.raw) as u64);
                }
                _ => {}
            }
        }

        if let (Some(off), Some(len)) = (jpeg_off, jpeg_len) {
            self.push(space.base + off, len, origin);
        }
        // A single-strip, JPEG-compressed image (6 = old JPEG, 7 = JPEG). 7 is
        // also used for lossless raw data; the JPEG probe rejects that.
        if matches!(compression, Some(6 | 7)) && strips.len() == 1 && strip_counts.len() == 1 {
            self.push(space.base + strips[0], strip_counts[0], origin);
        }

        for (rel, child) in children {
            self.walk(space, rel, child);
            if child == Kind::Sub {
                self.sub_index = self.sub_index.saturating_add(1);
            }
        }
        if let Some(mn) = maker_note {
            self.maker_note(mn);
        }
    }

    fn maker_note(&mut self, abs: u64) {
        let mut h = [0u8; 18];
        if self.src.read_at(abs, &mut h).is_err() {
            return;
        }
        if h.starts_with(b"Nikon\0") && h[6] == 2 {
            // An embedded TIFF header at +10; offsets are relative to it.
            let base = abs + 10;
            let Some(endian) = Endian::from_marker(&h[10..]) else { return };
            let first = endian.u32(&h[14..]) as u64;
            self.walk(Space { base, endian }, first, Kind::NikonMaker);
        } else if h.starts_with(b"OLYMPUS\0") {
            // "OLYMPUS\0" + "II" + version; IFD at +12; offsets relative to the note.
            let Some(endian) = Endian::from_marker(&h[8..]) else { return };
            self.walk(Space { base: abs, endian }, 12, Kind::OlympusMaker);
        } else if h.starts_with(b"OM SYSTEM\0\0\0") {
            // "OM SYSTEM\0\0\0" + "II" + version; IFD at +16.
            let Some(endian) = Endian::from_marker(&h[12..]) else { return };
            self.walk(Space { base: abs, endian }, 16, Kind::OlympusMaker);
        }
    }

    fn push(&mut self, offset: u64, length: u64, origin: Origin) {
        if length > 0 && offset < self.src.len() {
            self.candidates.push(Candidate { offset, length, origin });
        }
    }
}

fn gps_valid(lat: f64, lon: f64, status: Option<&str>) -> bool {
    if status.is_some_and(|s| s.eq_ignore_ascii_case("V")) {
        return false;
    }
    if !lat.is_finite() || !lon.is_finite() || lat.abs() > 90.0 || lon.abs() > 180.0 {
        return false;
    }
    !(lat.abs() < 1e-6 && lon.abs() < 1e-6)
}

#[cfg(test)]
mod tests {
    use super::gps_valid;

    #[test]
    fn rejects_null_island_and_void_status() {
        assert!(!gps_valid(0.0, 0.0, None));
        assert!(gps_valid(-27.47, 153.02, None));
        assert!(!gps_valid(-27.47, 153.02, Some("V")));
        assert!(gps_valid(-27.47, 153.02, Some("A")));
    }
}
