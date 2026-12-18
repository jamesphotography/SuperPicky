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

struct BoxHdr {
    kind: [u8; 4],
    /// Absolute offset of the payload.
    body: u64,
    /// Absolute offset one past the end of the box.
    end: u64,
}

fn read_box(src: &Source, pos: u64, parent_end: u64) -> Option<BoxHdr> {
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

/// Embedded JPEG candidates and the `CMTx` metadata boxes.
pub fn walk(src: &Source) -> (Vec<Candidate>, Vec<Cmt>) {
    let mut w = Walk { src, boxes: 0, track_no: 0, out: Vec::new(), cmt: Vec::new() };
    w.children(0, src.len(), None);
    (w.out, w.cmt)
}

impl Walk<'_> {
    fn children(&mut self, mut pos: u64, end: u64, mut track: Option<&mut Track>) {
        while pos + 8 <= end && self.boxes < MAX_BOXES {
            self.boxes += 1;
            let Some(b) = read_box(self.src, pos, end) else { return };
            match &b.kind {
                b"moov" | b"mdia" | b"minf" | b"stbl" => {
                    self.children(b.body, b.end, track.as_deref_mut());
                }
                b"trak" => {
                    let mut t = Track::default();
                    self.children(b.body, b.end, Some(&mut t));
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
                    Some(0) => u32_at(12),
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
        let prvw_start = b.body + p as u64 - 4;
        let Some(prvw) = read_box(self.src, prvw_start, b.end) else { return };
        let Some(soi) = buf[p..].windows(3).position(|w| w == [0xFF, 0xD8, 0xFF]) else { return };
        let offset = b.body + (p + soi) as u64;
        if offset < prvw.end {
            self.out.push(Candidate { offset, length: prvw.end - offset, origin: Origin::Cr3Prvw });
        }
    }
}
