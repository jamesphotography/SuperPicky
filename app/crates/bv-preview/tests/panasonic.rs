//! 松下 RW2：预览图放在它自己的标签里，5.0.2 之前没读，网格和看图都是空白。
//! 文件按 ExifTool `PanasonicRaw.pm` 的标签表造出来，不含照片数据。
//!
//! Panasonic RW2 keeps its previews in tags of its own; up to 5.0.2 they were not read and every
//! photo was blank. The files here are built after ExifTool's `PanasonicRaw.pm`.

use std::path::PathBuf;

use bv_preview::{Error, RawFile};

const SHORT: u16 = 3;
const LONG: u16 = 4;
const UNDEFINED: u16 = 7;

/// 一个小端 IFD（各项的值或偏移都已填好）/ A little-endian IFD with its values or offsets in place.
fn ifd(entries: &[(u16, u16, u32, u32)]) -> Vec<u8> {
    let mut v = (entries.len() as u16).to_le_bytes().to_vec();
    for (tag, typ, count, value) in entries {
        v.extend_from_slice(&tag.to_le_bytes());
        v.extend_from_slice(&typ.to_le_bytes());
        v.extend_from_slice(&count.to_le_bytes());
        v.extend_from_slice(&value.to_le_bytes());
    }
    v.extend_from_slice(&0u32.to_le_bytes());
    v
}

/// 只有头部的 JPEG，EXIF 里写着 ISO 800 / A header-only JPEG whose EXIF says ISO 800.
fn jpeg(width: u16, height: u16) -> Vec<u8> {
    let mut exif = b"Exif\0\0II*\0\x08\0\0\0".to_vec();
    exif.extend(ifd(&[(0x8769, LONG, 1, 26)]));
    exif.extend(ifd(&[(0x8827, SHORT, 1, 800)]));
    let mut v = vec![0xFF, 0xD8, 0xFF, 0xE1];
    v.extend_from_slice(&(exif.len() as u16 + 2).to_be_bytes());
    v.extend(exif);
    v.extend_from_slice(&[0xFF, 0xC0, 0, 11, 8]);
    v.extend_from_slice(&height.to_be_bytes());
    v.extend_from_slice(&width.to_be_bytes());
    v.extend_from_slice(&[1, 1, 0x11, 0, 0xFF, 0xD9]);
    v
}

/// `previews`: (标签, 数据) / (tag, data). 竖拍 / Portrait: orientation 6.
fn rw2(magic: u16, previews: &[(u16, Vec<u8>)]) -> Vec<u8> {
    let mut v = b"II".to_vec();
    v.extend_from_slice(&magic.to_le_bytes());
    v.extend_from_slice(&24u32.to_le_bytes());
    v.resize(24, 0);
    let mut at = 24 + 2 + (previews.len() as u32 + 1) * 12 + 4;
    let mut entries = vec![(0x0112, SHORT, 1, 6)];
    for (tag, data) in previews {
        entries.push((*tag, UNDEFINED, data.len() as u32, at));
        at += data.len() as u32;
    }
    v.extend(ifd(&entries));
    previews.iter().for_each(|(_, data)| v.extend(data));
    v
}

fn open(name: &str, bytes: &[u8]) -> Result<RawFile, Error> {
    let dir: PathBuf = std::env::temp_dir().join(format!("bv-rw2-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join(name);
    std::fs::write(&path, bytes).unwrap();
    RawFile::open(&path)
}

fn sizes(raw: &RawFile) -> Vec<(u32, u32)> {
    raw.info().images.iter().map(|i| (i.width, i.height)).collect()
}

#[test]
fn the_preview_is_found() {
    let preview = jpeg(1920, 1440);
    let raw = open("one.rw2", &rw2(0x55, &[(0x2E, preview.clone())])).unwrap();
    assert_eq!(sizes(&raw), [(1920, 1440)]);
    assert_eq!(raw.info().orientation, Some(6));
    assert_eq!(raw.read(raw.info().largest().unwrap()).unwrap(), preview);
}

/// 新机型另有一张更大的 / Newer bodies carry a second, larger one.
#[test]
fn the_larger_preview_of_newer_bodies_is_found() {
    let raw = open("two.rw2", &rw2(0x55, &[(0x2E, jpeg(1920, 1440)), (0x127, jpeg(5776, 4336))])).unwrap();
    assert_eq!(sizes(&raw), [(5776, 4336), (1920, 1440)]);
}

/// 拍摄参数在预览图的 EXIF 里 / The shooting data is in the preview's EXIF.
#[test]
fn shooting_data_comes_from_the_preview() {
    let raw = open("meta.rw2", &rw2(0x55, &[(0x2E, jpeg(1920, 1440))])).unwrap();
    assert_eq!(raw.info().meta.iso, Some(800));
}

/// 这些标签只在松下文件里是预览图 / The tags mean this in Panasonic files only.
#[test]
fn other_tiff_files_are_not_affected() {
    let raw = open("other.dng", &rw2(42, &[(0x2E, jpeg(1920, 1440))]));
    assert!(raw.map(|r| r.info().images.is_empty()).unwrap_or(true));
}

#[test]
fn a_broken_offset_is_ignored() {
    let mut bytes = rw2(0x55, &[(0x2E, jpeg(1920, 1440))]);
    bytes[24 + 2 + 12 + 8..24 + 2 + 12 + 12].copy_from_slice(&0xFFFF_FFF0u32.to_le_bytes());
    assert!(open("broken.rw2", &bytes).unwrap().info().images.is_empty());
}
