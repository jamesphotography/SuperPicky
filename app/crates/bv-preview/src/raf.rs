//! Fujifilm RAF: a fixed header that points straight at the embedded JPEG.

use crate::source::Source;
use crate::{Candidate, Origin};

pub const MAGIC: &[u8] = b"FUJIFILMCCD-RAW ";

/// How much of the embedded JPEG is searched for its EXIF (APP1) segment.
const EXIF_SCAN: u64 = 64 * 1024;

pub fn candidates(src: &Source) -> Vec<Candidate> {
    let h = src.head();
    if h.len() < 92 {
        return Vec::new();
    }
    let offset = u32::from_be_bytes([h[84], h[85], h[86], h[87]]) as u64;
    let length = u32::from_be_bytes([h[88], h[89], h[90], h[91]]) as u64;
    vec![Candidate { offset, length, origin: Origin::RafHeader }]
}

/// Absolute offset of the TIFF header in the embedded JPEG's EXIF segment, where Fujifilm keeps
/// the shooting data.
pub fn exif_tiff_offset(src: &Source) -> Option<u64> {
    let c = candidates(src).into_iter().next()?;
    let len = c.length.min(EXIF_SCAN).min(src.len().saturating_sub(c.offset));
    let buf = src.read_vec(c.offset, len).ok()?;
    crate::jpeg::exif_tiff_offset(&buf).map(|rel| c.offset + rel)
}
