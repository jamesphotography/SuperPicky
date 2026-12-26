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

/// Offset of the TIFF header inside a JPEG's EXIF APP1 segment, searching
/// only the markers before the first scan within `head`.
pub fn exif_tiff_offset(head: &[u8]) -> Option<u64> {
    if head.get(..2)? != [0xFF, 0xD8] {
        return None;
    }
    let mut pos = 2usize;
    for _ in 0..64 {
        let &[ff, marker] = head.get(pos..pos + 2)? else { return None };
        if ff != 0xFF {
            return None;
        }
        if marker == 0xFF {
            pos += 1;
            continue;
        }
        if marker == 0xDA || marker == 0xD9 {
            return None;
        }
        if marker == 0x01 || (0xD0..=0xD7).contains(&marker) {
            pos += 2;
            continue;
        }
        let &[hi, lo] = head.get(pos + 2..pos + 4)? else { return None };
        let seg_len = u16::from_be_bytes([hi, lo]) as usize;
        if seg_len < 2 {
            return None;
        }
        if marker == 0xE1 && head.get(pos + 4..pos + 10) == Some(b"Exif\0\0") {
            return Some((pos + 10) as u64);
        }
        pos += 2 + seg_len;
    }
    None
}

/// How much of an embedded JPEG is searched for its EXIF (APP1) segment.
const EXIF_SCAN: u64 = 64 * 1024;

/// Absolute offset of the TIFF header in the EXIF segment of a JPEG embedded at `off`.
pub fn embedded_exif_offset(src: &Source, off: u64, len: u64) -> Option<u64> {
    let len = len.min(EXIF_SCAN).min(src.len().saturating_sub(off));
    let buf = src.read_vec(off, len).ok()?;
    exif_tiff_offset(&buf).map(|rel| off + rel)
}

/// Will libjpeg buffer the whole image's DCT coefficients before output?
///
/// Mirrors libjpeg's own rule (`jdinput.c`: `has_multiple_scans`): it does
/// for progressive frames and for any frame whose first scan carries fewer
/// components than the frame (a non-interleaved "baseline" file). Such files
/// cost memory proportional to the *declared* size before any scan data is
/// read, so callers must bound them. Unparseable input answers `true`.
pub fn buffers_whole_image(jpeg: &[u8]) -> bool {
    let mut components = None;
    let mut pos = 2;
    if jpeg.get(..2) != Some(&[0xFF, 0xD8]) {
        return true;
    }
    for _ in 0..256 {
        let Some(&[ff, marker]) = jpeg.get(pos..pos + 2) else { return true };
        if ff != 0xFF {
            return true;
        }
        match marker {
            0xFF => {
                pos += 1;
                continue;
            }
            0x01 | 0xD0..=0xD7 => {
                pos += 2;
                continue;
            }
            _ => {}
        }
        let Some(&[hi, lo]) = jpeg.get(pos + 2..pos + 4) else { return true };
        let seg_len = u16::from_be_bytes([hi, lo]) as usize;
        if seg_len < 2 {
            return true;
        }
        if is_sof(marker) {
            if matches!(marker, 0xC2 | 0xCA) {
                return true; // progressive (Huffman or arithmetic)
            }
            // SOF payload: P, Y(2), X(2), Nf
            components = jpeg.get(pos + 9).copied();
        } else if marker == 0xDA {
            let scan = jpeg.get(pos + 4).copied();
            return match (components, scan) {
                (Some(nf), Some(ns)) => ns < nf,
                _ => true,
            };
        }
        pos += 2 + seg_len;
    }
    true
}

#[cfg(test)]
mod tests {
    use super::{buffers_whole_image, exif_tiff_offset};

    fn jpeg(sof: u8, nf: u8, ns: u8) -> Vec<u8> {
        let mut j = vec![0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x04, 0, 0]; // APP0 stub
        j.extend([0xFF, sof, 0x00, 8 + 3 * nf, 8, 0, 16, 0, 16, nf]);
        for c in 0..nf {
            j.extend([c + 1, 0x11, 0]);
        }
        j.extend([0xFF, 0xDA, 0x00, 6 + 2 * ns, ns]);
        for c in 0..ns {
            j.extend([c + 1, 0]);
        }
        j.extend([0, 63, 0, 0xFF, 0xD9]);
        j
    }

    #[test]
    fn interleaved_baseline_streams() {
        assert!(!buffers_whole_image(&jpeg(0xC0, 3, 3)));
        assert!(!buffers_whole_image(&jpeg(0xC0, 1, 1)));
    }

    #[test]
    fn non_interleaved_or_progressive_buffers() {
        assert!(buffers_whole_image(&jpeg(0xC0, 3, 1)));
        assert!(buffers_whole_image(&jpeg(0xC2, 3, 3)));
        assert!(buffers_whole_image(&jpeg(0xCA, 1, 1)));
    }

    #[test]
    fn garbage_is_treated_as_buffered() {
        assert!(buffers_whole_image(&[]));
        assert!(buffers_whole_image(&[0xFF, 0xD8, 0xFF]));
        assert!(buffers_whole_image(&[0xFF, 0xD8, 0x00, 0x00]));
    }

    #[test]
    fn exif_tiff_offset_skips_standalone_markers() {
        // SOI + TEM(0x01) + RST0(0xD0) + APP1("Exif\0\0" + TIFF header)
        let mut buf = vec![0xFF, 0xD8, 0xFF, 0x01, 0xFF, 0xD0, 0xFF, 0xE1, 0x00, 0x10];
        buf.extend_from_slice(b"Exif\0\0II*\0\x08\0\0\0");
        assert_eq!(exif_tiff_offset(&buf), Some(16));
    }
}
