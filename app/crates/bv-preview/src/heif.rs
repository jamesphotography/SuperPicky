//! HEIF / HEIC: finds the EXIF item (`meta` → `iinf` names it, `iloc` locates it). Pixels are
//! decoded by the operating system.

use crate::cr3::read_box;
use crate::source::Source;

/// Largest item table we read; real ones are a few KB.
const MAX_TABLE: u64 = 1 << 20;
const MAX_BOXES: usize = 4096;

/// Finds the first child box of the given kind: `(payload start, end)`.
fn child(src: &Source, mut pos: u64, end: u64, kind: &[u8; 4]) -> Option<(u64, u64)> {
    for _ in 0..MAX_BOXES {
        let b = read_box(src, pos, end)?;
        if &b.kind == kind {
            return Some((b.body, b.end));
        }
        pos = b.end;
    }
    None
}

/// A forward reader over a table held in memory.
struct Reader<'a>(&'a [u8]);

impl Reader<'_> {
    /// A big-endian number of `n` bytes (0–8).
    fn num(&mut self, n: usize) -> Option<u64> {
        let (head, tail) = self.0.split_at_checked(n)?;
        self.0 = tail;
        Some(head.iter().fold(0, |v, b| (v << 8) | u64::from(*b)))
    }
}

fn table(src: &Source, (start, end): (u64, u64)) -> Option<Vec<u8>> {
    let len = end.checked_sub(start).filter(|l| *l <= MAX_TABLE)?;
    src.read_vec(start, len).ok()
}

/// The id of the item of type `Exif`.
fn exif_item(iinf: &[u8]) -> Option<u64> {
    let mut r = Reader(iinf);
    let version = r.num(4)? >> 24;
    let count = r.num(if version == 0 { 2 } else { 4 })?;
    for _ in 0..count.min(MAX_BOXES as u64) {
        let size = r.num(4)? as usize;
        let (entry, rest) = r.0.split_at_checked(size.checked_sub(4)?)?;
        r.0 = rest;
        let mut e = Reader(entry);
        if e.num(4)? != u64::from(u32::from_be_bytes(*b"infe")) {
            continue;
        }
        let id_len = match e.num(4)? >> 24 {
            2 => 2,
            3 => 4,
            _ => continue,
        };
        let id = e.num(id_len)?;
        e.num(2)?;
        if e.num(4)? == u64::from(u32::from_be_bytes(*b"Exif")) {
            return Some(id);
        }
    }
    None
}

/// File offset of the first extent of item `want`.
fn item_offset(iloc: &[u8], want: u64) -> Option<u64> {
    let mut r = Reader(iloc);
    let version = r.num(4)? >> 24;
    let sizes = r.num(2)? as usize;
    let nibble = |shift: usize| (sizes >> shift) & 15;
    let (offset_len, length_len, base_len) = (nibble(12), nibble(8), nibble(4));
    let index_len = if version > 0 { nibble(0) } else { 0 };
    if [offset_len, length_len, base_len, index_len].iter().any(|n| *n > 8) {
        return None;
    }
    let id_len = if version < 2 { 2 } else { 4 };
    let count = r.num(id_len)?;
    for _ in 0..count {
        let id = r.num(id_len)?;
        // Only items stored in the file itself (construction method 0).
        let in_file = version == 0 || r.num(2)? & 15 == 0;
        r.num(2)?;
        let base = r.num(base_len)?;
        // Only the first extent matters. The rest is skipped in one step: fields may be zero
        // bytes long, so looping over them could take billions of turns.
        let extents = r.num(2)? as usize;
        let table = extents * (index_len + offset_len + length_len);
        let (mut extent, rest) = r.0.split_at_checked(table).map(|(t, rest)| (Reader(t), rest))?;
        r.0 = rest;
        let mut first = None;
        if extents > 0 {
            extent.num(index_len)?;
            first = extent.num(offset_len);
        }
        if id == want {
            return first.filter(|_| in_file)?.checked_add(base);
        }
    }
    None
}

/// Absolute offset of the TIFF header of the picture's EXIF.
pub fn exif_tiff_offset(src: &Source) -> Option<u64> {
    let (start, end) = child(src, 0, src.len(), b"meta")?;
    let inner = start + 4; // version and flags
    let item = exif_item(&table(src, child(src, inner, end, b"iinf")?)?)?;
    let at = item_offset(&table(src, child(src, inner, end, b"iloc")?)?, item)?;
    // The payload opens with the distance to the TIFF header ("Exif\0\0" in between).
    let mut skip = [0u8; 4];
    src.read_at(at, &mut skip).ok()?;
    at.checked_add(4)?.checked_add(u64::from(u32::from_be_bytes(skip))).filter(|o| *o < src.len())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Zero-sized fields let a small table claim billions of extents.
    #[test]
    fn empty_extents_cost_nothing() {
        let mut iloc = vec![0, 0, 0, 0, 0, 0, 0xFF, 0xFF];
        for _ in 0..0xFFFF {
            iloc.extend([0, 2, 0, 0, 0xFF, 0xFF]);
        }
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || tx.send(item_offset(&iloc, 1)));
        assert_eq!(rx.recv_timeout(std::time::Duration::from_secs(1)), Ok(None));
    }

    #[test]
    fn first_extent_of_a_later_item() {
        // Offset and length 4 bytes; item 1 has two extents, item 2 one.
        let mut iloc = vec![0, 0, 0, 0, 0x44, 0, 0, 2];
        iloc.extend([0, 1, 0, 0, 0, 2, 0, 0, 0, 9, 0, 0, 0, 1, 0, 0, 0, 10, 0, 0, 0, 1]);
        iloc.extend([0, 2, 0, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 5]);
        assert_eq!((item_offset(&iloc, 1), item_offset(&iloc, 2)), (Some(9), Some(256)));
    }
}
