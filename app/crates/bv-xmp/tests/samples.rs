//! Real files from `samples/xmp-test/` (copies, gitignored). Outputs go to
//! the target dir for inspection with ExifTool; skipped without samples.

use std::path::{Path, PathBuf};

use bv_xmp::*;

fn sample(name: &str) -> Option<PathBuf> {
    let p = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../samples/xmp-test").join(name);
    p.exists().then_some(p)
}

fn out(name: &str) -> PathBuf {
    Path::new(env!("CARGO_TARGET_TMPDIR")).join(name)
}

#[test]
fn superpicky_sidecar() {
    let Some(p) = sample("_Z9W2376.xmp") else { return };
    let xml = std::fs::read_to_string(p).unwrap();
    let before = read(&xml);
    let merged = merge(Some(&xml), &Update { rating: Some(4), pick: 1, label: Some("Red".into()), orientation: None }).unwrap();
    assert_eq!(read(&merged), Marks { rating: Some(4), pick: Some(1), label: Some("Red".into()), orientation: None });
    assert!(merged.contains("黑头鸻") && merged.contains("头部锐度"), "SuperPicky text kept");
    std::fs::write(out("superpicky.xmp"), &merged).unwrap();
    eprintln!("before {before:?}");
}

#[test]
fn nikon_jpeg_embedded() {
    let Some(p) = sample("lightroom/_Z9W1451.JPG") else { return };
    let data = std::fs::read(&p).unwrap();
    let packet = jpeg_xmp_packet(&mut std::io::Cursor::new(&data)).unwrap();
    let before = packet.as_deref().map(read);
    eprintln!("camera packet {} bytes, {before:?}", packet.as_ref().map_or(0, |s| s.len()));
    let merged = merge(packet.as_deref(), &Update { rating: Some(3), pick: -1, label: Some("Green".into()), orientation: None }).unwrap();
    let new = embed_in_jpeg(&data, &merged).unwrap();
    let again = jpeg_xmp_packet(&mut std::io::Cursor::new(&new)).unwrap().unwrap();
    assert_eq!(read(&again), Marks { rating: Some(3), pick: Some(-1), label: Some("Green".into()), orientation: None });
    std::fs::write(out("nikon.jpg"), &new).unwrap();
}
