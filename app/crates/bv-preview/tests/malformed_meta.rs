//! CR3 / RAF metadata parsing on broken files: no panic, empty `Meta`.

use std::path::PathBuf;

use bv_preview::{Meta, RawFile};

fn write_tmp(name: &str, bytes: &[u8]) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("bv-malformed-meta-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let p = dir.join(name);
    std::fs::write(&p, bytes).unwrap();
    p
}

/// An ISO-BMFF box with a 32-bit size.
fn bmff(kind: &[u8; 4], body: &[u8]) -> Vec<u8> {
    let mut v = ((body.len() + 8) as u32).to_be_bytes().to_vec();
    v.extend_from_slice(kind);
    v.extend_from_slice(body);
    v
}

const CMT_UUID: [u8; 16] = [
    0x85, 0xc0, 0xb6, 0x87, 0x82, 0x0f, 0x11, 0xe0, 0x81, 0x11, 0xf4, 0xce, 0x46, 0x2b, 0x6a, 0x48,
];

/// A CR3 with no images whose `moov/uuid` holds the given CMT boxes (already encoded).
fn cr3_with(cmt_boxes: &[u8]) -> Vec<u8> {
    let mut ftyp_body = b"crx ".to_vec();
    ftyp_body.extend_from_slice(&[0, 0, 0, 1]);
    ftyp_body.extend_from_slice(b"crx isom");
    let mut uuid_body = CMT_UUID.to_vec();
    uuid_body.extend_from_slice(cmt_boxes);
    let mut out = bmff(b"ftyp", &ftyp_body);
    out.extend(bmff(b"moov", &bmff(b"uuid", &uuid_body)));
    out
}

fn meta_of(name: &str, bytes: &[u8]) -> Meta {
    let path = write_tmp(name, bytes);
    // An error (no usable data) is fine too; only a panic would fail the test.
    RawFile::open(&path).map(|r| r.info().meta.clone()).unwrap_or_default()
}

#[test]
fn cr3_truncated_cmt_box() {
    // CMT1 claims 4096 bytes but the file ends after 8.
    let mut cmt = 4096u32.to_be_bytes().to_vec();
    cmt.extend_from_slice(b"CMT1II*\0");
    assert_eq!(meta_of("trunc.cr3", &cr3_with(&cmt)), Meta::default());
}

#[test]
fn cr3_cmt_with_garbage_tiff() {
    // Valid header, first IFD offset far past the end; then a box that is not a TIFF at all.
    let mut tiff = b"II*\0".to_vec();
    tiff.extend_from_slice(&0x7fff_fff0u32.to_le_bytes());
    let mut boxes = bmff(b"CMT1", &tiff);
    boxes.extend(bmff(b"CMT2", &[0xAB; 40]));
    boxes.extend(bmff(b"CMT4", &[]));
    assert_eq!(meta_of("garbage.cr3", &cr3_with(&boxes)), Meta::default());
}

#[test]
fn cr3_cmt_ifd_with_out_of_range_values() {
    // IFD0 with one Make entry whose ASCII value points past the end of the file.
    let mut tiff = b"II*\0".to_vec();
    tiff.extend_from_slice(&8u32.to_le_bytes());
    tiff.extend_from_slice(&1u16.to_le_bytes());
    tiff.extend_from_slice(&0x010Fu16.to_le_bytes()); // Make
    tiff.extend_from_slice(&2u16.to_le_bytes()); // ASCII
    tiff.extend_from_slice(&64u32.to_le_bytes());
    tiff.extend_from_slice(&0xFFFF_0000u32.to_le_bytes());
    tiff.extend_from_slice(&0u32.to_le_bytes());
    assert_eq!(meta_of("range.cr3", &cr3_with(&bmff(b"CMT1", &tiff))), Meta::default());
}

/// A RAF header pointing at `jpeg_off`/`jpeg_len`, followed by `tail`.
fn raf_with(jpeg_off: u32, jpeg_len: u32, tail: &[u8]) -> Vec<u8> {
    let mut v = b"FUJIFILMCCD-RAW 0201FF383501".to_vec();
    v.resize(84, 0);
    v.extend_from_slice(&jpeg_off.to_be_bytes());
    v.extend_from_slice(&jpeg_len.to_be_bytes());
    v.resize(100, 0);
    v.extend_from_slice(tail);
    v
}

#[test]
fn raf_jpeg_offset_past_end() {
    assert_eq!(meta_of("past.raf", &raf_with(0x7fff_0000, 1000, &[])), Meta::default());
}

#[test]
fn raf_jpeg_without_exif() {
    // SOI then an APP1 whose declared length runs past the end of the data.
    let tail = [0xFF, 0xD8, 0xFF, 0xE1, 0xFF, 0xF0, b'E', b'x', b'i', b'f', 0, 0, b'I', b'I'];
    assert_eq!(meta_of("noexif.raf", &raf_with(100, 5000, &tail)), Meta::default());
}

#[test]
fn cr3_synthetic_cmt1_is_read() {
    // Control for the cases above: a well-formed CMT1 with Make = "Canon".
    let mut tiff = b"II*\0".to_vec();
    tiff.extend_from_slice(&8u32.to_le_bytes());
    tiff.extend_from_slice(&1u16.to_le_bytes());
    tiff.extend_from_slice(&0x010Fu16.to_le_bytes());
    tiff.extend_from_slice(&2u16.to_le_bytes());
    tiff.extend_from_slice(&6u32.to_le_bytes());
    tiff.extend_from_slice(&26u32.to_le_bytes()); // value right after the IFD
    tiff.extend_from_slice(&0u32.to_le_bytes());
    tiff.extend_from_slice(b"Canon\0");
    assert_eq!(meta_of("ok.cr3", &cr3_with(&bmff(b"CMT1", &tiff))).make.as_deref(), Some("Canon"));
}
