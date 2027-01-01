//! Runs against the CC0 samples from raw.pixls.us in `samples/raw-pixls/`
//! (not committed). Expected sizes were cross-checked with exiftool.
//! Tests are skipped, not failed, when a sample is missing.

use std::path::PathBuf;

use bv_preview::{Format, RawFile};

fn sample(rel: &str) -> Option<PathBuf> {
    let p = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../samples/raw-pixls").join(rel);
    if p.exists() {
        Some(p)
    } else {
        eprintln!("skipping: sample not found: {}", p.display());
        None
    }
}

/// Asserts the file's embedded JPEGs are exactly `expected` (w, h), largest first.
fn check(rel: &str, format: Format, expected: &[(u32, u32)]) {
    let Some(path) = sample(rel) else { return };
    let raw = RawFile::open(&path).unwrap_or_else(|e| panic!("{rel}: {e}"));
    let info = raw.info();
    assert_eq!(info.format, format, "{rel}");
    let got: Vec<_> = info.images.iter().map(|i| (i.width, i.height)).collect();
    assert_eq!(got, expected, "{rel}: {:#?}", info.images);

    // The largest preview's bytes must be a complete JPEG.
    let largest = info.largest().unwrap();
    let bytes = raw.read(largest).unwrap();
    assert_eq!(&bytes[..2], &[0xFF, 0xD8], "{rel}: SOI");
    assert!(bytes.windows(2).rev().take(4096).any(|w| w == [0xFF, 0xD9]), "{rel}: EOI near end");
}

const NIKON_Z: &[(u32, u32)] = &[(8256, 5504), (1620, 1080), (640, 424), (160, 120)];
/// OM/Olympus also carry a 160×120 thumbnail in an opaque maker-note blob;
/// it is too small to be useful, so we don't look for it.
const OM: &[(u32, u32)] = &[(3200, 2400)];

#[test]
fn nikon_z9_lossless() {
    check("nikon-z9/Nikon_-_NIKON_Z_9_-_14bit_compressed_(Lossless).NEF", Format::Tiff, NIKON_Z);
}

#[test]
fn nikon_z9_high_efficiency() {
    check("nikon-z9/Nikon_-_NIKON_Z_9_-_14bit_compressed_(Lossy_High_Efficiency).NEF", Format::Tiff, NIKON_Z);
}

#[test]
fn nikon_z9_high_efficiency_star() {
    check(
        "nikon-z9/Nikon_-_NIKON_Z_9_-_14bit_compressed_(Lossy_High_Efficiency_Star).NEF",
        Format::Tiff,
        NIKON_Z,
    );
}

#[test]
fn nikon_z8_all_compressions() {
    for f in [
        "Nikon_Z8_raw_14_bit_lossless_compression.NEF",
        "Nikon_Z8_high_efficiency_low.NEF",
        "Nikon_Z8_raw_high_efficiency_hight.NEF",
    ] {
        check(&format!("nikon-z8/{f}"), Format::Tiff, NIKON_Z);
    }
}

#[test]
fn canon_r5_cr3() {
    check(
        "canon-r5/Canon_EOS_R5_CRAW_ISO_100_nocrop_nodual.CR3",
        Format::Cr3,
        &[(8192, 5464), (1620, 1080)],
    );
}

#[test]
fn sony_a1_arw() {
    check("sony-a1/A1_full_compressed.ARW", Format::Tiff, &[(8640, 5760), (1616, 1080), (160, 120)]);
}

#[test]
fn fuji_xh2s_raf() {
    check("fuji-xh2s/IMG-20221005-0665.raf", Format::Raf, &[(4416, 2944)]);
}

#[test]
fn om_system_orf() {
    for f in [
        "om-1/OM_Systems_OM1_RAW_Image_20mpx_P1010025.ORF",
        "om-1-ii/20mp-12bit.orf",
        "om-1-ii/50mp-14bit-handheld.orf",
        "om-1-ii/50mp-14bit-handheld.ori",
        "om-3/P5048182.ORF",
        "olympus-em1x/P3240916.ORF",
    ] {
        check(f, Format::Tiff, OM);
    }
}

#[test]
fn thumbnail_source_prefers_mid_size_preview() {
    let Some(path) = sample("nikon-z9/Nikon_-_NIKON_Z_9_-_14bit_compressed_(Lossless).NEF") else { return };
    let raw = RawFile::open(&path).unwrap();
    let src = raw.info().smallest_at_least(400).unwrap();
    assert_eq!((src.width, src.height), (640, 424));
    let src = raw.info().smallest_at_least(1000).unwrap();
    assert_eq!((src.width, src.height), (1620, 1080));
    let src = raw.info().smallest_at_least(20000).unwrap();
    assert_eq!((src.width, src.height), (8256, 5504), "falls back to largest");
}

#[test]
fn makes_a_400px_thumbnail() {
    let Some(path) = sample("om-1/OM_Systems_OM1_RAW_Image_20mpx_P1010025.ORF") else { return };
    let raw = RawFile::open(&path).unwrap();
    let src = raw.info().smallest_at_least(400).unwrap();
    let t = bv_preview::thumb::make_thumbnail(&raw.read(src).unwrap(), 400, 80).unwrap();
    assert_eq!((t.width, t.height), (400, 300));
    assert_eq!(&t.jpeg[..2], &[0xFF, 0xD8]);
}

#[test]
fn nikon_z9_exif_meta() {
    let Some(path) = sample("nikon-z9/Nikon_-_NIKON_Z_9_-_14bit_compressed_(Lossless).NEF") else { return };
    let raw = RawFile::open(&path).unwrap();
    let m = &raw.info().meta;
    assert_eq!(m.make.as_deref(), Some("NIKON CORPORATION"));
    assert_eq!(m.model.as_deref(), Some("NIKON Z 9"));
    assert!(m.exposure.is_some() && m.f_number.is_some() && m.iso.is_some(), "{m:?}");
    assert!(m.taken.as_deref().is_some_and(|t| t.len() == 19), "{m:?}");
}

/// exiftool: Canon / Canon EOS R5 / 50mm F1.4 DG HSM | Art 014 / 0.3 s / f/5.6 / 50.0 mm / ISO 100 /
/// 2021:05:15 13:04:45 / Horizontal (normal), no GPS.
#[test]
fn canon_r5_exif_meta() {
    let Some(path) = sample("canon-r5/Canon_EOS_R5_CRAW_ISO_100_nocrop_nodual.CR3") else { return };
    let raw = RawFile::open(&path).unwrap();
    let info = raw.info();
    let m = &info.meta;
    assert_eq!(m.make.as_deref(), Some("Canon"));
    assert_eq!(m.model.as_deref(), Some("Canon EOS R5"));
    assert_eq!(m.lens.as_deref(), Some("50mm F1.4 DG HSM | Art 014"));
    assert_eq!(m.exposure.map(|(n, d)| n as f64 / d as f64), Some(0.3));
    assert_eq!(m.f_number.map(|(n, d)| n as f64 / d as f64), Some(5.6));
    assert_eq!(m.focal_length.map(|(n, d)| n as f64 / d as f64), Some(50.0));
    assert_eq!(m.iso, Some(100));
    assert_eq!(m.taken.as_deref(), Some("2021:05:15 13:04:45"));
    assert_eq!(m.gps_lat, None);
    assert_eq!(info.orientation, Some(1));
}

/// exiftool: FUJIFILM / X-H2S / XF16-80mmF4 R OIS WR / 1/750 / f/4.0 / 27.5 mm (41 mm in 35mm) /
/// ISO 320 / 2022:10:05 15:43:44 / Horizontal (normal).
#[test]
fn fuji_xh2s_exif_meta() {
    let Some(path) = sample("fuji-xh2s/IMG-20221005-0665.raf") else { return };
    let raw = RawFile::open(&path).unwrap();
    let info = raw.info();
    let m = &info.meta;
    assert_eq!(m.make.as_deref(), Some("FUJIFILM"));
    assert_eq!(m.model.as_deref(), Some("X-H2S"));
    assert_eq!(m.lens.as_deref(), Some("XF16-80mmF4 R OIS WR"));
    assert_eq!(m.exposure.map(|(n, d)| d as f64 / n as f64), Some(750.0));
    assert_eq!(m.f_number.map(|(n, d)| n as f64 / d as f64), Some(4.0));
    assert_eq!(m.focal_length.map(|(n, d)| n as f64 / d as f64), Some(27.5));
    assert_eq!(m.focal_35mm, Some(41));
    assert_eq!(m.iso, Some(320));
    assert_eq!(m.taken.as_deref(), Some("2022:10:05 15:43:44"));
    assert_eq!(info.orientation, Some(1));
}

/// Cameras set to Adobe RGB leave their JPEGs untagged; `read` adds the profile. A NEF says so
/// only in the maker note, a JPEG or RAF through EXIF interoperability.
#[test]
fn adobe_rgb_previews_are_tagged_and_srgb_ones_are_not() {
    for (rel, adobe) in [
        ("../xmp-test/dxo/_Z9W1451.NEF", true),
        ("../xmp-test/dxo/_Z9W1453.JPG", true),
        ("nikon-z8/Nikon_Z8_high_efficiency_low.NEF", false),
    ] {
        let Some(path) = sample(rel) else { continue };
        let raw = RawFile::open(&path).unwrap();
        assert_eq!(raw.info().is_adobe_rgb(), adobe, "{rel}: {:?}", raw.info().meta);
        for img in &raw.info().images {
            let icc = bv_preview::color::icc_profile(&raw.read(img).unwrap());
            assert_eq!(icc.as_deref(), adobe.then(bv_preview::color::adobe_rgb_icc), "{rel}");
        }
    }
}

#[test]
fn panasonic_rw2() {
    check("panasonic-g9/P1000951.RW2", Format::Tiff, &[(1920, 1440)]);
    // Newer bodies also embed a full-size preview.
    check("panasonic-g9m2/P1000019.RW2", Format::Tiff, &[(5776, 4336), (1920, 1440)]);
}
