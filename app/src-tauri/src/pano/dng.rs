//! 16-bit Linear DNG (DNG 1.4 LinearRaw) writer, ported tag-for-tag from PhotoPicky's
//! `LinearDNGWriter.swift`. Input is sRGB-encoded 16-bit RGBA; output is linear-light
//! uncompressed RGB16 with a D65 sRGB ColorMatrix1, so DxO PhotoLab, Lightroom and ImageIO open it.

// Slice-based chunking is clearer here than as_chunks for runtime-sized buffers.
#![allow(clippy::chunks_exact_to_as_chunks)]

use super::image16::Rgba16;
use std::fs::File;
use std::io::{self, BufWriter, Write};
use std::path::Path;
use std::sync::OnceLock;

#[derive(Debug, Clone, Default)]
pub struct DngMeta {
    pub make: Option<String>,
    pub model: Option<String>,
    pub lens: Option<String>,
    pub exposure: Option<(u32, u32)>,
    pub f_number: Option<(u32, u32)>,
    pub focal_length: Option<(u32, u32)>,
    pub iso: Option<u32>,
    /// EXIF style "YYYY:MM:DD HH:MM:SS".
    pub taken: Option<String>,
    /// Signed decimal (lat, lon, altitude metres).
    pub gps: Option<(f64, f64, Option<f64>)>,
    pub software: String,
    pub description: String,
}

pub fn dng_meta_from(meta: &bv_preview::Meta, software: &str, description: &str) -> DngMeta {
    let gps = match (meta.gps_lat, meta.gps_lon) {
        (Some(la), Some(lo)) => Some((la, lo, meta.gps_alt)),
        _ => None,
    };
    DngMeta {
        make: meta.make.clone(),
        model: meta.model.clone(),
        lens: meta.lens.clone(),
        exposure: meta.exposure,
        f_number: meta.f_number,
        focal_length: meta.focal_length,
        iso: meta.iso,
        taken: meta.taken.clone(),
        gps,
        software: software.to_string(),
        description: description.to_string(),
    }
}

/// sRGB-encoded 16-bit -> linear 16-bit, 65 536 entries (same f32 maths and rounding as PhotoPicky).
fn lut() -> &'static [u16; 65536] {
    static LUT: OnceLock<Box<[u16; 65536]>> = OnceLock::new();
    LUT.get_or_init(|| {
        let mut t = Box::new([0u16; 65536]);
        for (i, e) in t.iter_mut().enumerate() {
            let x = i as f32 / 65535.0;
            let lin: f32 = if x <= 0.04045 { x / 12.92 } else { ((x + 0.055) / 1.055).powf(2.4) };
            *e = (lin * 65535.0).round().clamp(0.0, 65535.0) as u16;
        }
        t
    })
}

// ---------------------------------------------------------------- TIFF encoding

#[derive(Clone, Copy)]
enum Ty {
    Byte = 1,
    Ascii = 2,
    Short = 3,
    Long = 4,
    Rational = 5,
    SRational = 10,
}

struct Entry {
    tag: u16,
    ty: Ty,
    count: u32,
    payload: Vec<u8>,
}

fn byte_e(tag: u16, v: &[u8]) -> Entry {
    Entry { tag, ty: Ty::Byte, count: v.len() as u32, payload: v.to_vec() }
}
fn ascii_e(tag: u16, s: &str) -> Entry {
    let mut p: Vec<u8> = s.bytes().filter(|&b| b != 0).collect();
    p.push(0);
    Entry { tag, ty: Ty::Ascii, count: p.len() as u32, payload: p }
}
fn short_e(tag: u16, v: &[u16]) -> Entry {
    Entry { tag, ty: Ty::Short, count: v.len() as u32, payload: v.iter().flat_map(|x| x.to_le_bytes()).collect() }
}
fn long_e(tag: u16, v: &[u32]) -> Entry {
    Entry { tag, ty: Ty::Long, count: v.len() as u32, payload: v.iter().flat_map(|x| x.to_le_bytes()).collect() }
}
fn rat_e(tag: u16, v: &[(u32, u32)]) -> Entry {
    let payload = v.iter().flat_map(|(n, d)| n.to_le_bytes().into_iter().chain(d.to_le_bytes())).collect();
    Entry { tag, ty: Ty::Rational, count: v.len() as u32, payload }
}
fn srat_e(tag: u16, v: &[(i32, i32)]) -> Entry {
    let payload = v.iter().flat_map(|(n, d)| n.to_le_bytes().into_iter().chain(d.to_le_bytes())).collect();
    Entry { tag, ty: Ty::SRational, count: v.len() as u32, payload }
}

fn align4(n: usize) -> usize {
    (n + 3) & !3
}

fn extra_size(e: &[Entry]) -> usize {
    e.iter().filter(|x| x.payload.len() > 4).map(|x| align4(x.payload.len())).sum()
}

fn ifd_size(e: &[Entry]) -> usize {
    2 + e.len() * 12 + 4 + extra_size(e)
}

fn write_ifd(entries: &[Entry], base: usize, out: &mut Vec<u8>) {
    out.extend_from_slice(&(entries.len() as u16).to_le_bytes());
    let mut next = base + 2 + entries.len() * 12 + 4;
    let mut extra: Vec<u8> = Vec::new();
    for e in entries {
        out.extend_from_slice(&e.tag.to_le_bytes());
        out.extend_from_slice(&(e.ty as u16).to_le_bytes());
        out.extend_from_slice(&e.count.to_le_bytes());
        if e.payload.len() <= 4 {
            out.extend_from_slice(&e.payload);
            out.extend(std::iter::repeat_n(0u8, 4 - e.payload.len()));
        } else {
            out.extend_from_slice(&(next as u32).to_le_bytes());
            extra.extend_from_slice(&e.payload);
            let pad = align4(e.payload.len()) - e.payload.len();
            extra.extend(std::iter::repeat_n(0u8, pad));
            next += align4(e.payload.len());
        }
    }
    out.extend_from_slice(&0u32.to_le_bytes());
    out.extend_from_slice(&extra);
}

fn pad_to(out: &mut Vec<u8>, off: usize) {
    if out.len() < off {
        out.resize(off, 0);
    }
}

fn dms(deg: f64) -> [(u32, u32); 3] {
    let d = deg.floor();
    let m_full = (deg - d) * 60.0;
    let m = m_full.floor();
    let s = (m_full - m) * 60.0;
    [(d as u32, 1), (m as u32, 1), ((s * 10000.0).round() as u32, 10000)]
}

fn invalid(msg: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidInput, msg.to_string())
}

/// Everything before the pixel data (header, IFDs, padding) plus the pixel offset.
fn build_header(width: u32, height: u32, meta: &DngMeta) -> io::Result<(Vec<u8>, u64)> {
    let mut exif: Vec<Entry> = Vec::new();
    if let Some((n, d)) = meta.exposure.filter(|&(n, d)| n > 0 && d > 0) {
        exif.push(rat_e(0x829A, &[(n, d)]));
    }
    if let Some((n, d)) = meta.f_number.filter(|&(n, d)| n > 0 && d > 0) {
        exif.push(rat_e(0x829D, &[(n, d)]));
    }
    if let Some(iso) = meta.iso.filter(|&i| i > 0 && i <= 65535) {
        exif.push(short_e(0x8827, &[iso as u16]));
    }
    if let Some(dt) = meta.taken.as_deref().filter(|s| !s.is_empty()) {
        exif.push(ascii_e(0x9003, dt));
        exif.push(ascii_e(0x9004, dt));
    }
    if let Some((n, d)) = meta.focal_length.filter(|&(n, d)| n > 0 && d > 0) {
        exif.push(rat_e(0x920A, &[(n, d)]));
    }
    if let Some(l) = meta.lens.as_deref().filter(|s| !s.is_empty()) {
        exif.push(ascii_e(0xA434, l));
    }
    exif.sort_by_key(|e| e.tag);

    let mut gps: Vec<Entry> = Vec::new();
    if let Some((lat, lon, alt)) = meta.gps.filter(|(la, lo, _)| la.is_finite() && lo.is_finite()) {
        gps.push(ascii_e(1, if lat >= 0.0 { "N" } else { "S" }));
        gps.push(rat_e(2, &dms(lat.abs())));
        gps.push(ascii_e(3, if lon >= 0.0 { "E" } else { "W" }));
        gps.push(rat_e(4, &dms(lon.abs())));
        if let Some(a) = alt.filter(|a| a.is_finite()) {
            gps.push(byte_e(5, &[u8::from(a < 0.0)]));
            gps.push(rat_e(6, &[((a.abs() * 1000.0).round().min(u32::MAX as f64) as u32, 1000)]));
        }
    }
    gps.sort_by_key(|e| e.tag);

    let join = |a: &Option<String>, b: &Option<String>| -> String {
        [a, b].iter().filter_map(|s| s.as_deref()).filter(|s| !s.is_empty()).collect::<Vec<_>>().join(" ")
    };
    let joined = join(&meta.make, &meta.model);
    let unique_model = if joined.is_empty() { "Birdsville Linear DNG".to_string() } else { joined };

    let color_matrix: [(i32, i32); 9] = [
        (32405, 10000), (-15371, 10000), (-4985, 10000),
        (-9693, 10000), (18760, 10000), (416, 10000),
        (556, 10000), (-2040, 10000), (10572, 10000),
    ];

    let row_bytes = width as usize * 6;
    let rows_per_strip = (65_536 / row_bytes.max(1)).clamp(1, height as usize);
    let strip_count = (height as usize).div_ceil(rows_per_strip);
    let mut counts = Vec::with_capacity(strip_count);
    let mut remaining = height as usize;
    while remaining > 0 {
        let r = rows_per_strip.min(remaining);
        counts.push((r * row_bytes) as u32);
        remaining -= r;
    }

    let mut ifd0: Vec<Entry> = vec![
        long_e(254, &[0]),
        long_e(256, &[width]),
        long_e(257, &[height]),
        short_e(258, &[16, 16, 16]),
        short_e(259, &[1]),
        short_e(262, &[34892]),
        short_e(274, &[1]),
        short_e(277, &[3]),
        long_e(278, &[rows_per_strip as u32]),
        long_e(279, &counts),
        short_e(284, &[1]),
        ascii_e(305, &meta.software),
        short_e(339, &[1, 1, 1]),
        byte_e(50706, &[1, 4, 0, 0]),
        byte_e(50707, &[1, 4, 0, 0]),
        ascii_e(50708, &unique_model),
        long_e(50714, &[0, 0, 0]),
        long_e(50717, &[65535, 65535, 65535]),
        rat_e(50718, &[(1, 1), (1, 1)]),
        long_e(50719, &[0, 0]),
        long_e(50720, &[width, height]),
        srat_e(50721, &color_matrix),
        rat_e(50728, &[(1, 1), (1, 1), (1, 1)]),
        srat_e(50730, &[(0, 1)]),
        rat_e(50734, &[(1, 1)]),
        short_e(50778, &[21]),
        long_e(50829, &[0, 0, height, width]),
    ];
    if !meta.description.is_empty() {
        ifd0.push(ascii_e(270, &meta.description));
    }
    if let Some(m) = meta.make.as_deref().filter(|s| !s.is_empty()) {
        ifd0.push(ascii_e(271, m));
    }
    if let Some(m) = meta.model.as_deref().filter(|s| !s.is_empty()) {
        ifd0.push(ascii_e(272, m));
    }
    if let Some(dt) = meta.taken.as_deref().filter(|s| !s.is_empty()) {
        ifd0.push(ascii_e(306, dt));
    }
    ifd0.push(long_e(273, &vec![0; strip_count]));
    let (has_exif, has_gps) = (!exif.is_empty(), !gps.is_empty());
    if has_exif {
        ifd0.push(long_e(34665, &[0]));
    }
    if has_gps {
        ifd0.push(long_e(34853, &[0]));
    }
    ifd0.sort_by_key(|e| e.tag);

    let ifd0_off = 8usize;
    let exif_off = align4(ifd0_off + ifd_size(&ifd0));
    let gps_off = align4(exif_off + if has_exif { ifd_size(&exif) } else { 0 });
    let pixel_off = align4(gps_off + if has_gps { ifd_size(&gps) } else { 0 });

    let total = pixel_off as u64 + width as u64 * height as u64 * 6;
    if total > u32::MAX as u64 {
        return Err(invalid("image too large for a classic (32-bit offset) DNG"));
    }

    let mut cursor = pixel_off as u32;
    let offsets: Vec<u32> = counts
        .iter()
        .map(|c| {
            let o = cursor;
            cursor += c;
            o
        })
        .collect();
    for e in ifd0.iter_mut() {
        match e.tag {
            273 => *e = long_e(273, &offsets),
            34665 => *e = long_e(34665, &[exif_off as u32]),
            34853 => *e = long_e(34853, &[gps_off as u32]),
            _ => {}
        }
    }

    let mut out = Vec::with_capacity(pixel_off);
    out.extend_from_slice(b"II");
    out.extend_from_slice(&42u16.to_le_bytes());
    out.extend_from_slice(&(ifd0_off as u32).to_le_bytes());
    write_ifd(&ifd0, ifd0_off, &mut out);
    pad_to(&mut out, exif_off);
    if has_exif {
        write_ifd(&exif, exif_off, &mut out);
    }
    pad_to(&mut out, gps_off);
    if has_gps {
        write_ifd(&gps, gps_off, &mut out);
    }
    pad_to(&mut out, pixel_off);
    Ok((out, rows_per_strip as u64))
}

/// Write `img` (sRGB-encoded RGBA16, alpha dropped) as a 16-bit Linear DNG.
pub fn write_linear_dng(img: &Rgba16, meta: &DngMeta, path: &Path) -> io::Result<()> {
    let (w, h) = (img.width as usize, img.height as usize);
    if w == 0 || h == 0 {
        return Err(invalid("empty image"));
    }
    if (w as u64) * (h as u64) * 4 != img.data.len() as u64 {
        return Err(invalid("pixel buffer size does not match dimensions"));
    }
    let (header, rows_per_strip) = build_header(img.width, img.height, meta)?;
    let rows_per_strip = rows_per_strip as usize;

    let lut = lut();
    let mut tmp_name = path.as_os_str().to_owned();
    tmp_name.push(".tmp");
    let tmp = std::path::PathBuf::from(tmp_name);
    let result = (|| -> io::Result<()> {
        let mut out = BufWriter::with_capacity(1 << 20, File::create(&tmp)?);
        out.write_all(&header)?;
        let mut buf: Vec<u8> = Vec::with_capacity(rows_per_strip * w * 6);
        let mut y = 0;
        while y < h {
            let rows = rows_per_strip.min(h - y);
            buf.clear();
            for px in img.data[y * w * 4..(y + rows) * w * 4].chunks_exact(4) {
                for &c in &px[..3] {
                    buf.extend_from_slice(&lut[c as usize].to_le_bytes());
                }
            }
            out.write_all(&buf)?;
            y += rows;
        }
        out.flush()?;
        out.into_inner().map_err(|e| e.into_error())?.sync_all()?;
        std::fs::rename(&tmp, path)
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    fn gradient(w: u32, h: u32) -> Rgba16 {
        let mut data = Vec::new();
        for y in 0..h {
            for x in 0..w {
                data.extend_from_slice(&[(x * 1000) as u16, (y * 1000) as u16, 40000, 65535]);
            }
        }
        Rgba16 { width: w, height: h, data }
    }

    fn tmp(name: &str) -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("bv-dng-test-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        d.join(name)
    }

    fn u16at(b: &[u8], o: usize) -> u16 {
        u16::from_le_bytes([b[o], b[o + 1]])
    }
    fn u32at(b: &[u8], o: usize) -> u32 {
        u32::from_le_bytes([b[o], b[o + 1], b[o + 2], b[o + 3]])
    }
    /// (tag -> (type, count, value-or-offset field offset)) for the IFD at `off`.
    fn ifd(b: &[u8], off: usize) -> std::collections::HashMap<u16, (u16, u32, usize)> {
        let n = u16at(b, off) as usize;
        (0..n)
            .map(|i| {
                let e = off + 2 + i * 12;
                (u16at(b, e), (u16at(b, e + 2), u32at(b, e + 4), e + 8))
            })
            .collect()
    }

    fn meta() -> DngMeta {
        DngMeta {
            make: Some("NIKON CORPORATION".into()),
            model: Some("NIKON Z 8".into()),
            lens: Some("NIKKOR Z 100-400mm".into()),
            exposure: Some((1, 2000)),
            f_number: Some((56, 10)),
            focal_length: Some((400, 1)),
            iso: Some(100),
            taken: Some("2026:04:18 07:30:00".into()),
            gps: Some((-33.5, 151.25, Some(12.5))),
            software: "Birdsville".into(),
            description: "Panorama".into(),
        }
    }

    #[test]
    fn dng_is_valid_tiff_with_dng_tags() {
        let p = tmp("a.dng");
        write_linear_dng(&gradient(64, 48), &meta(), &p).unwrap();
        let b = std::fs::read(&p).unwrap();
        assert_eq!(&b[..4], b"II\x2a\x00");
        let t = ifd(&b, u32at(&b, 4) as usize);
        assert_eq!(b[t[&50706].2..t[&50706].2 + 4], [1, 4, 0, 0]);
        assert_eq!(u32at(&b, t[&256].2), 64);
        assert_eq!(u32at(&b, t[&257].2), 48);
        assert_eq!(u16at(&b, t[&262].2), 34892);
        assert_eq!(u16at(&b, t[&50778].2), 21);
        assert!(t.contains_key(&34665) && t.contains_key(&34853));
        let ex = ifd(&b, u32at(&b, t[&34665].2) as usize);
        assert!(ex.contains_key(&0x829A) && ex.contains_key(&0xA434));
        let g = ifd(&b, u32at(&b, t[&34853].2) as usize);
        assert!(g.contains_key(&6));
        // Pixel data: first strip offset + total size.
        let so = u32at(&b, t[&273].2) as usize;
        let strips = t[&273].1 as usize;
        assert_eq!(strips, 1);
        assert_eq!(b.len(), so + 64 * 48 * 6);
        // First pixel is (0, 0, 40000) sRGB -> linear.
        assert_eq!(u16at(&b, so), 0);
        assert_eq!(u16at(&b, so + 4), lut()[40000]);
    }

    #[test]
    fn no_meta_omits_sub_ifds() {
        let p = tmp("b.dng");
        write_linear_dng(&gradient(8, 8), &DngMeta::default(), &p).unwrap();
        let b = std::fs::read(&p).unwrap();
        let t = ifd(&b, 8);
        assert!(!t.contains_key(&34665) && !t.contains_key(&34853) && !t.contains_key(&271));
    }

    #[test]
    fn wide_image_uses_many_strips() {
        let p = tmp("c.dng");
        write_linear_dng(&gradient(40000 / 6 * 2, 3), &DngMeta::default(), &p).unwrap();
        let b = std::fs::read(&p).unwrap();
        let t = ifd(&b, 8);
        assert_eq!(t[&273].1, 3);
    }

    #[test]
    fn rejects_bad_buffer() {
        let mut g = gradient(4, 4);
        g.data.pop();
        let e = write_linear_dng(&g, &DngMeta::default(), &tmp("d.dng")).unwrap_err();
        assert_eq!(e.kind(), io::ErrorKind::InvalidInput);
    }

    #[test]
    fn srgb_to_linear_lut_endpoints() {
        let l = lut();
        assert_eq!(l[0], 0);
        assert_eq!(l[65535], 65535);
        let mid = l[32768] as f32 / 65535.0;
        assert!((mid - 0.214).abs() < 0.002, "{mid}");
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn dng_opens_in_imageio() {
        // ImageIO refuses tiny linear DNGs (64x48 reports nil); 640x480 is fine.
        let p = tmp("e.dng");
        write_linear_dng(&gradient(640, 480), &meta(), &p).unwrap();
        let o = std::process::Command::new("sips")
            .args(["-g", "pixelWidth", "-g", "pixelHeight"])
            .arg(&p)
            .output()
            .unwrap();
        let s = String::from_utf8_lossy(&o.stdout);
        assert!(s.contains("pixelWidth: 640") && s.contains("pixelHeight: 480"), "{s}");
    }

    #[test]
    #[ignore]
    fn real_pano_dng() {
        let dir = "/private/tmp/claude-501/s/797226683291/scratchpad";
        let tif = std::path::PathBuf::from(format!("{dir}/z8-9642-full.tif"));
        if !tif.exists() {
            return;
        }
        let img = crate::pano::image16::read_tiff_rgba16(&tif, 200_000_000).unwrap();
        let m = bv_preview::RawFile::open(Path::new("/Volumes/Lightroom/2026/2026-04-18/Z8A_9642.NEF"))
            .map(|r| dng_meta_from(&r.info().meta, "Birdsville", "Panorama"))
            .unwrap_or_default();
        let out = std::path::PathBuf::from(format!("{dir}/z8-9642-full.dng"));
        let t = std::time::Instant::now();
        write_linear_dng(&img, &m, &out).unwrap();
        let dt = t.elapsed();
        let size = std::fs::metadata(&out).unwrap().len();
        eprintln!("DNG {}x{} {} bytes in {:?}", img.width, img.height, size, dt);
        let jpg = format!("{dir}/z8-9642-dng-check.jpg");
        let st = std::process::Command::new("sips")
            .args(["-s", "format", "jpeg", "-Z", "1200"])
            .arg(&out)
            .args(["--out", &jpg])
            .status()
            .unwrap();
        assert!(st.success());
    }
}
