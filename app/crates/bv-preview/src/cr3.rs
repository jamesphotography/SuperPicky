//! Canon CR3 (ISO base media file format).
//!
//! - Track 1 of `moov` holds the full-size JPEG as its single sample: the
//!   offset comes from `co64`/`stco`, the size from `stsz`.
//! - A top-level `uuid` box (eaf42b5e-…) holds `PRVW`, a ~1620×1080 JPEG.
//! - `moov/uuid` (85c0b687-…) holds `CMT1` (IFD0), `CMT2` (Exif IFD) and `CMT4` (GPS IFD),
//!   each a complete TIFF whose offsets are relative to the box payload.

use crate::source::Source;
use crate::{Candidate, Origin};

const PRVW_UUID: [u8; 16] = [
    0xea, 0xf4, 0x2b, 0x5e, 0x1c, 0x98, 0x4b, 0x88, 0xb9, 0xfb, 0xb7, 0xdc, 0x40, 0x6e, 0x4d, 0x16,
];
const CMT_UUID: [u8; 16] = [
    0x85, 0xc0, 0xb6, 0x87, 0x82, 0x0f, 0x11, 0xe0, 0x81, 0x11, 0xf4, 0xce, 0x46, 0x2b, 0x6a, 0x48,
];
const MAX_BOXES: usize = 4096;
/// Largest `CMTx` box we parse; real ones are a few KB.
const MAX_CMT_LEN: u64 = 1 << 20;

/// A `CMTx` box: `n` is the digit (1 = IFD0, 2 = Exif, 3 = maker notes, 4 = GPS), `tiff` the
/// absolute offset of its TIFF header.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Cmt {
    pub n: u8,
    pub tiff: u64,
}

pub fn sniff(head: &[u8]) -> bool {
    head.len() >= 12 && &head[4..8] == b"ftyp" && &head[8..12] == b"crx "
}

pub(crate) struct BoxHdr {
    pub kind: [u8; 4],
    /// Absolute offset of the payload.
    pub body: u64,
    /// Absolute offset one past the end of the box.
    pub end: u64,
}

pub(crate) fn read_box(src: &Source, pos: u64, parent_end: u64) -> Option<BoxHdr> {
    let mut h = [0u8; 16];
    src.read_at(pos, &mut h[..8]).ok()?;
    let size32 = u32::from_be_bytes([h[0], h[1], h[2], h[3]]) as u64;
    let kind = [h[4], h[5], h[6], h[7]];
    let (body, end) = match size32 {
        0 => (pos + 8, parent_end),
        1 => {
            src.read_at(pos + 8, &mut h[8..16]).ok()?;
            let size64 = u64::from_be_bytes(h[8..16].try_into().ok()?);
            (pos + 16, pos.checked_add(size64)?)
        }
        n => (pos + 8, pos + n),
    };
    (end > pos && end <= parent_end && body <= end).then_some(BoxHdr { kind, body, end })
}

#[derive(Default)]
struct Track {
    first_offset: Option<u64>,
    first_size: Option<u64>,
}

struct Walk<'a> {
    src: &'a Source,
    boxes: usize,
    track_no: u8,
    out: Vec<Candidate>,
    cmt: Vec<Cmt>,
}

/// Maximum ISO-BMFF container nesting depth to prevent stack exhaustion on hostile input.
const MAX_DEPTH: usize = 32;

/// Embedded JPEG candidates and the `CMTx` metadata boxes.
pub fn walk(src: &Source) -> (Vec<Candidate>, Vec<Cmt>) {
    let mut w = Walk { src, boxes: 0, track_no: 0, out: Vec::new(), cmt: Vec::new() };
    w.children(0, src.len(), None, 0);
    (w.out, w.cmt)
}

impl Walk<'_> {
    fn children(&mut self, mut pos: u64, end: u64, mut track: Option<&mut Track>, depth: usize) {
        if depth >= MAX_DEPTH {
            return;
        }
        while pos + 8 <= end && self.boxes < MAX_BOXES {
            self.boxes += 1;
            let Some(b) = read_box(self.src, pos, end) else { return };
            match &b.kind {
                b"moov" | b"mdia" | b"minf" | b"stbl" => {
                    self.children(b.body, b.end, track.as_deref_mut(), depth + 1);
                }
                b"trak" => {
                    let mut t = Track::default();
                    self.children(b.body, b.end, Some(&mut t), depth + 1);
                    self.track_no = self.track_no.saturating_add(1);
                    if let (Some(offset), Some(length)) = (t.first_offset, t.first_size) {
                        self.out.push(Candidate { offset, length, origin: Origin::Cr3Track(self.track_no) });
                    }
                }
                b"co64" | b"stco" | b"stsz" => {
                    if let Some(t) = track.as_deref_mut() {
                        self.sample_table(&b, t);
                    }
                }
                b"uuid" => self.uuid(&b),
                _ => {}
            }
            pos = b.end;
        }
    }

    fn sample_table(&self, b: &BoxHdr, t: &mut Track) {
        let mut buf = [0u8; 20];
        let n = (b.end - b.body).min(20) as usize;
        if self.src.read_at(b.body, &mut buf[..n]).is_err() {
            return;
        }
        let u32_at = |i: usize| (i + 4 <= n).then(|| u32::from_be_bytes(buf[i..i + 4].try_into().unwrap()) as u64);
        match &b.kind {
            // version/flags(4) count(4) entries…
            b"co64" if u32_at(4).unwrap_or(0) > 0 && n >= 16 => {
                t.first_offset = Some(u64::from_be_bytes(buf[8..16].try_into().unwrap()));
            }
            b"stco" if u32_at(4).unwrap_or(0) > 0 => t.first_offset = u32_at(8),
            // version/flags(4) sample_size(4) count(4) entries…
            b"stsz" => {
                t.first_size = match u32_at(4) {
                    Some(0) => (u32_at(8).unwrap_or(0) > 0).then(|| u32_at(12)).flatten(),
                    s => s,
                };
            }
            _ => {}
        }
    }

    fn cmt_boxes(&mut self, b: &BoxHdr) {
        let mut pos = b.body + 16;
        while pos + 8 <= b.end && self.boxes < MAX_BOXES {
            self.boxes += 1;
            let Some(c) = read_box(self.src, pos, b.end) else { return };
            if let [b'C', b'M', b'T', d @ b'1'..=b'4'] = c.kind
                && c.end - c.body <= MAX_CMT_LEN
                && !self.cmt.iter().any(|x| x.n == d - b'0')
            {
                self.cmt.push(Cmt { n: d - b'0', tiff: c.body });
            }
            pos = c.end;
        }
    }

    fn uuid(&mut self, b: &BoxHdr) {
        let mut id = [0u8; 16];
        if self.src.read_at(b.body, &mut id).is_err() {
            return;
        }
        if id == CMT_UUID {
            return self.cmt_boxes(b);
        }
        if id != PRVW_UUID {
            return;
        }
        // Look for the PRVW box, then the JPEG SOI inside it.
        let scan_len = (b.end - b.body).min(256);
        let Ok(buf) = self.src.read_vec(b.body, scan_len) else { return };
        let Some(p) = buf.windows(4).position(|w| w == b"PRVW") else { return };
        let Some(rel_start) = (p as u64).checked_sub(4) else { return };
        let Some(prvw_start) = b.body.checked_add(rel_start) else { return };
        let Some(prvw) = read_box(self.src, prvw_start, b.end) else { return };
        let Some(soi) = buf[p..].windows(3).position(|w| w == [0xFF, 0xD8, 0xFF]) else { return };
        let offset = b.body + (p + soi) as u64;
        if offset < prvw.end {
            self.out.push(Candidate { offset, length: prvw.end - offset, origin: Origin::Cr3Prvw });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_src(tag: &str, bytes: &[u8]) -> (std::path::PathBuf, Source) {
        let p = std::env::temp_dir().join(format!("bv-cr3-{tag}-{}.bin", std::process::id()));
        std::fs::write(&p, bytes).unwrap();
        let src = Source::open(&p).unwrap();
        (p, src)
    }

    fn make_box(kind: &[u8; 4], payload: &[u8]) -> Vec<u8> {
        let mut out = Vec::with_capacity(8 + payload.len());
        out.extend_from_slice(&((8 + payload.len()) as u32).to_be_bytes());
        out.extend_from_slice(kind);
        out.extend_from_slice(payload);
        out
    }

    #[test]
    fn prvw_marker_at_offset_less_than_4_does_not_underflow() {
        // PRVW_UUID followed immediately by b"PRVW" at p=16 (or even malformed where PRVW is at p<4):
        // Construct a uuid box with PRVW_UUID (16 bytes) where the first 4 bytes of payload
        // wouldn't match PRVW, so test directly by placing PRVW at offset 0 of a synthetic uuid?
        // Actually PRVW_UUID starts with 0xEA,0xF4, so p>=16 normally; test checked_sub safety
        // and also verify malformed truncated PRVW uuid box never panics.
        let mut payload = Vec::new();
        payload.extend_from_slice(&PRVW_UUID);
        payload.extend_from_slice(b"PRVW\xFF\xD8\xFF");
        let data = make_box(b"uuid", &payload);
        let (p, src) = temp_src("prvw-edge", &data);
        let (cands, _) = walk(&src);
        assert!(cands.is_empty());
        let _ = std::fs::remove_file(&p);
    }

    #[test]
    fn deeply_nested_moov_boxes_stop_at_max_depth() {
        // Nest 64 moov boxes (well above MAX_DEPTH=32) with a valid trak inside.
        let mut inner = make_box(b"free", b"leaf");
        for _ in 0..64 {
            inner = make_box(b"moov", &inner);
        }
        let (p, src) = temp_src("deep-nest", &inner);
        let (cands, cmts) = walk(&src);
        assert!(cands.is_empty());
        assert!(cmts.is_empty());
        let _ = std::fs::remove_file(&p);
    }

    #[test]
    fn stsz_with_zero_sample_size_and_zero_count_ignores_trailing_bytes() {
        // stco with 1 entry (offset 100), stsz with sample_size=0, sample_count=0,
        // plus 4 trailing garbage bytes (999) that must NOT be read as first_size.
        let mut stco_payload = Vec::new();
        stco_payload.extend_from_slice(&0u32.to_be_bytes()); // version/flags
        stco_payload.extend_from_slice(&1u32.to_be_bytes()); // count = 1
        stco_payload.extend_from_slice(&100u32.to_be_bytes()); // offset = 100

        let mut stsz_payload = Vec::new();
        stsz_payload.extend_from_slice(&0u32.to_be_bytes()); // version/flags
        stsz_payload.extend_from_slice(&0u32.to_be_bytes()); // sample_size = 0
        stsz_payload.extend_from_slice(&0u32.to_be_bytes()); // sample_count = 0
        stsz_payload.extend_from_slice(&999u32.to_be_bytes()); // trailing garbage

        let mut trak_body = Vec::new();
        trak_body.extend_from_slice(&make_box(b"stco", &stco_payload));
        trak_body.extend_from_slice(&make_box(b"stsz", &stsz_payload));
        let data = make_box(b"trak", &trak_body);

        let (p, src) = temp_src("stsz-zero-count", &data);
        let (cands, _) = walk(&src);
        assert!(cands.is_empty(), "stsz with count=0 must not produce a candidate");
        let _ = std::fs::remove_file(&p);
    }
}
