//! Minimal JPEG header probe: confirms a byte range is a displayable JPEG and
//! reads its dimensions without decoding anything.

use crate::source::Source;

/// Walks markers from `off` until a SOF segment and returns `(width, height)`.
///
/// Returns `None` for anything that is not a DCT-coded JPEG. In particular this
/// rejects lossless JPEG (SOF3), which DNG and some RAW formats use for the raw
/// sensor data itself and which must never be mistaken for a preview.
pub fn probe(src: &Source, off: u64, max_len: u64) -> Option<(u32, u32)> {
    let end = off.checked_add(max_len)?.min(src.len());
    if src.u16_be(off).ok()? != 0xFFD8 {
        return None;
    }
    let mut pos = off + 2;
    for _ in 0..256 {
        if pos + 4 > end {
            return None;
        }
        let mut hdr = [0u8; 4];
        src.read_at(pos, &mut hdr).ok()?;
        if hdr[0] != 0xFF {
            return None;
        }
        let marker = hdr[1];
        match marker {
            // Fill byte: skip one and retry.
            0xFF => {
                pos += 1;
                continue;
            }
            // Standalone markers carry no length.
            0x01 | 0xD0..=0xD7 => {
                pos += 2;
                continue;
            }
            0xD8..=0xDA => return None,
            _ => {}
        }
        let seg_len = u16::from_be_bytes([hdr[2], hdr[3]]) as u64;
        if seg_len < 2 {
            return None;
        }
        if is_sof(marker) {
            if !matches!(marker, 0xC0 | 0xC1 | 0xC2 | 0xC9 | 0xCA) {
                return None; // lossless or hierarchical
            }
            let mut sof = [0u8; 5];
            src.read_at(pos + 4, &mut sof).ok()?;
            let h = u16::from_be_bytes([sof[1], sof[2]]) as u32;
            let w = u16::from_be_bytes([sof[3], sof[4]]) as u32;
            return (w > 0 && h > 0).then_some((w, h));
        }
        pos += 2 + seg_len;
    }
    None
}

fn is_sof(m: u8) -> bool {
    matches!(m, 0xC0..=0xCF) && !matches!(m, 0xC4 | 0xC8 | 0xCC)
}
