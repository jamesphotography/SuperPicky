//! The standard XMP packet of a JPEG: an APP1 segment whose payload starts
//! with the XMP namespace. Extended XMP (`xmp/extension`) is left alone.

use std::io::{Read, Seek, SeekFrom};

use crate::{Error, Result};

const SIG: &[u8] = b"http://ns.adobe.com/xap/1.0/\0";
/// Largest packet that fits one segment (65535 − length field − signature).
pub const MAX_JPEG_PACKET: usize = 65535 - 2 - SIG.len();
/// Real files have a dozen header segments; this bounds hostile ones.
const MAX_SEGMENTS: usize = 1024;

struct Segment {
    marker: u8,
    /// Offset of the 0xFF of the marker.
    start: u64,
    /// Offset just past the segment.
    end: u64,
    is_xmp: bool,
}

/// Walks the header segments up to (not including) SOS.
fn segments<R: Read + Seek>(r: &mut R) -> Result<Vec<Segment>> {
    let mut b = [0u8; 2];
    r.seek(SeekFrom::Start(0))?;
    r.read_exact(&mut b)?;
    if b != [0xFF, 0xD8] {
        return Err(Error::Jpeg("not a JPEG"));
    }
    let mut out = Vec::new();
    let mut pos = 2u64;
    for _ in 0..MAX_SEGMENTS {
        let mut h = [0u8; 4];
        r.seek(SeekFrom::Start(pos))?;
        r.read_exact(&mut h[..2])?;
        if h[0] != 0xFF {
            return Err(Error::Jpeg("bad marker"));
        }
        let marker = h[1];
        if marker == 0xFF {
            pos += 1; // fill byte
            continue;
        }
        if marker == 0xDA || marker == 0xD9 {
            return Ok(out); // start of scan / end of image
        }
        if (0xD0..=0xD7).contains(&marker) || marker == 0x01 {
            return Err(Error::Jpeg("unexpected marker before scan"));
        }
        r.read_exact(&mut h[2..])?;
        let len = u16::from_be_bytes([h[2], h[3]]) as u64;
        if len < 2 {
            return Err(Error::Jpeg("bad segment length"));
        }
        let mut is_xmp = false;
        if marker == 0xE1 && len as usize >= 2 + SIG.len() {
            let mut sig = [0u8; 29];
            r.read_exact(&mut sig)?;
            is_xmp = sig == SIG;
        }
        out.push(Segment { marker, start: pos, end: pos + 2 + len, is_xmp });
        pos += 2 + len;
    }
    Err(Error::Jpeg("too many segments"))
}

/// The JPEG's standard XMP packet, if any. Reads only header segments.
pub fn jpeg_xmp_packet<R: Read + Seek>(r: &mut R) -> Result<Option<String>> {
    let Some(s) = segments(r)?.into_iter().find(|s| s.is_xmp) else {
        return Ok(None);
    };
    let len = (s.end - s.start) as usize - 4 - SIG.len();
    let mut buf = vec![0u8; len];
    r.seek(SeekFrom::Start(s.start + 4 + SIG.len() as u64))?;
    r.read_exact(&mut buf)?;
    // Trailing padding (NULs, including mixed `\0   `) is allowed after the packet.
    // Only trim trailing whitespace when NUL padding is present so normal packets keep
    // their exact trailing newline; also strip any stray embedded NUL bytes (illegal in XML 1.0).
    if buf.contains(&0) {
        while buf.last().is_some_and(|&b| b == 0 || b.is_ascii_whitespace()) {
            buf.pop();
        }
        buf.retain(|&b| b != 0);
    }
    Ok(Some(String::from_utf8_lossy(&buf).into_owned()))
}

/// `jpeg` with its standard XMP segment replaced by `packet` (or inserted
/// after the leading APP0/APP1 segments). Image data is copied untouched.
pub fn embed_in_jpeg(jpeg: &[u8], packet: &str) -> Result<Vec<u8>> {
    if packet.len() > MAX_JPEG_PACKET {
        return Err(Error::TooLarge);
    }
    let segs = segments(&mut std::io::Cursor::new(jpeg))?;
    let (cut_start, cut_end) = match segs.iter().find(|s| s.is_xmp) {
        Some(s) => (s.start as usize, s.end as usize),
        None => {
            let at = segs
                .iter()
                .take_while(|s| s.marker == 0xE0 || s.marker == 0xE1)
                .last()
                .map_or(2, |s| s.end as usize);
            (at, at)
        }
    };
    if cut_end > jpeg.len() {
        return Err(Error::Jpeg("truncated"));
    }
    let len = (2 + SIG.len() + packet.len()) as u16;
    let mut out = Vec::with_capacity(jpeg.len() + packet.len() + 64);
    out.extend_from_slice(&jpeg[..cut_start]);
    out.extend_from_slice(&[0xFF, 0xE1]);
    out.extend_from_slice(&len.to_be_bytes());
    out.extend_from_slice(SIG);
    out.extend_from_slice(packet.as_bytes());
    out.extend_from_slice(&jpeg[cut_end..]);
    Ok(out)
}

/// `jpeg` without its standard XMP segment (unchanged if it has none).
pub fn without_xmp(jpeg: &[u8]) -> Result<Vec<u8>> {
    let segs = segments(&mut std::io::Cursor::new(jpeg))?;
    let Some(s) = segs.iter().find(|s| s.is_xmp) else {
        return Ok(jpeg.to_vec());
    };
    let (a, b) = (s.start as usize, s.end as usize);
    if b > jpeg.len() {
        return Err(Error::Jpeg("truncated"));
    }
    let mut out = Vec::with_capacity(jpeg.len() - (b - a));
    out.extend_from_slice(&jpeg[..a]);
    out.extend_from_slice(&jpeg[b..]);
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn jpeg_xmp_packet_strips_mixed_nul_and_whitespace_padding() {
        let packet = b"<?xpacket begin=\"\" id=\"W5M0MpCehiHzreSzNTczkc9d\"?><x:xmpmeta xmlns:x=\"adobe:ns:meta/\"><rdf:RDF xmlns:rdf=\"http://www.w3.org/1999/02/22-rdf-syntax-ns#\"><rdf:Description rdf:about=\"\" xmlns:xmp=\"http://ns.adobe.com/xap/1.0/\" xmp:Rating=\"4\"/></rdf:RDF></x:xmpmeta><?xpacket end=\"w\"?>\0   \n\0 ";
        let seg_len = (2 + SIG.len() + packet.len()) as u16;
        let mut jpeg = Vec::new();
        jpeg.extend_from_slice(&[0xFF, 0xD8, 0xFF, 0xE1]);
        jpeg.extend_from_slice(&seg_len.to_be_bytes());
        jpeg.extend_from_slice(SIG);
        jpeg.extend_from_slice(packet);
        jpeg.extend_from_slice(&[0xFF, 0xD9]);

        let extracted = jpeg_xmp_packet(&mut std::io::Cursor::new(&jpeg))
            .unwrap()
            .expect("xmp packet");
        assert!(!extracted.contains('\0'));
        assert_eq!(crate::read(&extracted).rating, Some(4));
    }

    #[test]
    fn embed_in_jpeg_rejects_oversized_packet_cleanly() {
        let jpeg = [0xFF, 0xD8, 0xFF, 0xD9];
        let oversized = "x".repeat(MAX_JPEG_PACKET + 1);
        let err = embed_in_jpeg(&jpeg, &oversized).unwrap_err();
        assert!(matches!(err, Error::TooLarge));
    }
}
