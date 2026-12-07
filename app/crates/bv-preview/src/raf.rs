//! Fujifilm RAF: a fixed header that points straight at the embedded JPEG.

use crate::source::Source;
use crate::{Candidate, Origin};

pub const MAGIC: &[u8] = b"FUJIFILMCCD-RAW ";

pub fn candidates(src: &Source) -> Vec<Candidate> {
    let h = src.head();
    if h.len() < 92 {
        return Vec::new();
    }
    let offset = u32::from_be_bytes([h[84], h[85], h[86], h[87]]) as u64;
    let length = u32::from_be_bytes([h[88], h[89], h[90], h[91]]) as u64;
    vec![Candidate { offset, length, origin: Origin::RafHeader }]
}
