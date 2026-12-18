//! 16-bit image buffers, minimal TIFF IO and the black-corner-free crop used after `enblend`.
//!
//! The TIFF reader is deliberately narrow: it accepts what enblend/our writer produce
//! (chunky, uncompressed, 8 or 16 bit, RGB or RGBA, any byte order, any number of strips)
//! and treats the file as untrusted.

// Slice-based chunking is clearer here than as_chunks for runtime-sized buffers.
#![allow(clippy::chunks_exact_to_as_chunks)]

use std::fs::File;
use std::io::{self, BufWriter, Read, Seek, SeekFrom, Write};
use std::path::Path;

/// Interleaved RGB, 16 bits per channel, sRGB-encoded.
pub struct Rgb16 {
    pub width: u32,
    pub height: u32,
    pub data: Vec<u16>,
}

/// Interleaved RGBA, 16 bits per channel. Alpha 0 marks the black corners enblend leaves.
pub struct Rgba16 {
    pub width: u32,
    pub height: u32,
    pub data: Vec<u16>,
}

fn bad(msg: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, msg.to_string())
}

fn check_len(img: &Rgb16) -> io::Result<()> {
    let n = (img.width as u64) * (img.height as u64) * 3;
    if img.width == 0 || img.height == 0 || n != img.data.len() as u64 {
        return Err(bad("Rgb16 buffer size does not match its dimensions"));
    }
    Ok(())
}

// ---------------------------------------------------------------- writing

/// Uncompressed little-endian RGB16 TIFF with strips of at most ~64 KB.
pub fn write_tiff_rgb16(img: &Rgb16, path: &Path) -> io::Result<()> {
    check_len(img)?;
    let (w, h) = (img.width as u64, img.height as u64);
    let row_bytes = w * 6;
    let rps = (65536 / row_bytes).max(1).min(h);
    let n_strips = h.div_ceil(rps);
    if n_strips > u32::MAX as u64 || row_bytes * h > u32::MAX as u64 - 4096 - n_strips * 8 {
        return Err(bad("image too large for classic TIFF"));
    }

    const N_ENTRIES: u64 = 10;
    let ifd_off = 8u64;
    let ifd_len = 2 + N_ENTRIES * 12 + 4;
    let mut extra = ifd_off + ifd_len; // where out-of-line arrays start
    let bps_off = extra;
    extra += 6;
    let (offs_off, counts_off);
    if n_strips > 1 {
        offs_off = extra;
        extra += n_strips * 4;
        counts_off = extra;
        extra += n_strips * 4;
    } else {
        offs_off = 0;
        counts_off = 0;
    }
    let data_off = extra;

    let strip_len = |i: u64| -> u64 { rps.min(h - i * rps) * row_bytes };
    let mut f = BufWriter::new(File::create(path)?);
    f.write_all(b"II")?;
    f.write_all(&42u16.to_le_bytes())?;
    f.write_all(&(ifd_off as u32).to_le_bytes())?;
    f.write_all(&(N_ENTRIES as u16).to_le_bytes())?;
    let entry = |f: &mut BufWriter<File>, tag: u16, ty: u16, count: u32, val: u32| -> io::Result<()> {
        f.write_all(&tag.to_le_bytes())?;
        f.write_all(&ty.to_le_bytes())?;
        f.write_all(&count.to_le_bytes())?;
        f.write_all(&val.to_le_bytes())
    };
    const SHORT: u16 = 3;
    const LONG: u16 = 4;
    entry(&mut f, 256, LONG, 1, w as u32)?;
    entry(&mut f, 257, LONG, 1, h as u32)?;
    entry(&mut f, 258, SHORT, 3, bps_off as u32)?;
    entry(&mut f, 259, SHORT, 1, 1)?;
    entry(&mut f, 262, SHORT, 1, 2)?;
    entry(&mut f, 273, LONG, n_strips as u32, if n_strips > 1 { offs_off as u32 } else { data_off as u32 })?;
    entry(&mut f, 277, SHORT, 1, 3)?;
    entry(&mut f, 278, LONG, 1, rps as u32)?;
    entry(&mut f, 279, LONG, n_strips as u32, if n_strips > 1 { counts_off as u32 } else { strip_len(0) as u32 })?;
    entry(&mut f, 284, SHORT, 1, 1)?;
    f.write_all(&0u32.to_le_bytes())?; // no next IFD
    for _ in 0..3 {
        f.write_all(&16u16.to_le_bytes())?;
    }
    if n_strips > 1 {
        for i in 0..n_strips {
            f.write_all(&((data_off + i * rps * row_bytes) as u32).to_le_bytes())?;
        }
        for i in 0..n_strips {
            f.write_all(&(strip_len(i) as u32).to_le_bytes())?;
        }
    }
    let mut buf = Vec::with_capacity(65536 + 8);
    for chunk in img.data.chunks((rps * w * 3) as usize) {
        buf.clear();
        for v in chunk {
            buf.extend_from_slice(&v.to_le_bytes());
        }
        f.write_all(&buf)?;
    }
    f.flush()
}

/// Area-averaged 8-bit JPEG (quality 90) with the long side at most `max_long`.
/// Returns the written size.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn write_jpeg_proxy(img: &Rgb16, max_long: u32, path: &Path) -> io::Result<(u32, u32)> {
    check_len(img)?;
    let (sw, sh) = (img.width as u64, img.height as u64);
    let long = sw.max(sh);
    let (dw, dh) = if max_long == 0 || long <= max_long as u64 {
        (sw, sh)
    } else {
        (
            (sw * max_long as u64 / long).max(1),
            (sh * max_long as u64 / long).max(1),
        )
    };
    let mut px = vec![0u8; (dw * dh * 3) as usize];
    for dy in 0..dh {
        let (y0, y1) = (dy * sh / dh, ((dy + 1) * sh / dh).max(dy * sh / dh + 1).min(sh));
        for dx in 0..dw {
            let (x0, x1) = (dx * sw / dw, ((dx + 1) * sw / dw).max(dx * sw / dw + 1).min(sw));
            let mut sum = [0u64; 3];
            for y in y0..y1 {
                let row = ((y * sw + x0) * 3) as usize;
                for (i, v) in img.data[row..row + ((x1 - x0) * 3) as usize].iter().enumerate() {
                    sum[i % 3] += *v as u64;
                }
            }
            let n = (y1 - y0) * (x1 - x0);
            let o = ((dy * dw + dx) * 3) as usize;
            for c in 0..3 {
                // 16-bit average -> 8-bit, rounded (v / 257)
                px[o + c] = ((sum[c] / n + 128) / 257).min(255) as u8;
            }
        }
    }
    let to_io = |e: turbojpeg::Error| io::Error::other(e.to_string());
    let mut comp = turbojpeg::Compressor::new().map_err(to_io)?;
    comp.set_quality(90).map_err(to_io)?;
    comp.set_subsamp(turbojpeg::Subsamp::Sub2x2).map_err(to_io)?;
    let jpeg = comp
        .compress_to_vec(turbojpeg::Image {
            pixels: px.as_slice(),
            width: dw as usize,
            pitch: dw as usize * 3,
            height: dh as usize,
            format: turbojpeg::PixelFormat::RGB,
        })
        .map_err(to_io)?;
    std::fs::write(path, jpeg)?;
    Ok((dw as u32, dh as u32))
}

/// In-memory JPEG of an `Rgba16` (alpha dropped, area-averaged down to `max_long` on the
/// long side, never upscaled). For preview images handed to the WebView.
pub fn rgba16_to_jpeg(img: &Rgba16, max_long: u32, quality: u8) -> io::Result<Vec<u8>> {
    let n = (img.width as u64) * (img.height as u64) * 4;
    if img.width == 0 || img.height == 0 || n != img.data.len() as u64 {
        return Err(bad("Rgba16 buffer size does not match its dimensions"));
    }
    let (sw, sh) = (img.width as u64, img.height as u64);
    let long = sw.max(sh);
    let (dw, dh) = if max_long == 0 || long <= max_long as u64 {
        (sw, sh)
    } else {
        ((sw * max_long as u64 / long).max(1), (sh * max_long as u64 / long).max(1))
    };
    let mut px = vec![0u8; (dw * dh * 3) as usize];
    for dy in 0..dh {
        let (y0, y1) = (dy * sh / dh, ((dy + 1) * sh / dh).max(dy * sh / dh + 1).min(sh));
        for dx in 0..dw {
            let (x0, x1) = (dx * sw / dw, ((dx + 1) * sw / dw).max(dx * sw / dw + 1).min(sw));
            let mut sum = [0u64; 3];
            for y in y0..y1 {
                for x in x0..x1 {
                    let i = ((y * sw + x) * 4) as usize;
                    sum[0] += img.data[i] as u64;
                    sum[1] += img.data[i + 1] as u64;
                    sum[2] += img.data[i + 2] as u64;
                }
            }
            let n = (y1 - y0) * (x1 - x0);
            let o = ((dy * dw + dx) * 3) as usize;
            for c in 0..3 {
                px[o + c] = ((sum[c] / n + 128) / 257).min(255) as u8;
            }
        }
    }
    let to_io = |e: turbojpeg::Error| io::Error::other(e.to_string());
    let mut comp = turbojpeg::Compressor::new().map_err(to_io)?;
    comp.set_quality(quality as i32).map_err(to_io)?;
    comp.set_subsamp(turbojpeg::Subsamp::Sub2x2).map_err(to_io)?;
    comp.compress_to_vec(turbojpeg::Image {
        pixels: px.as_slice(),
        width: dw as usize,
        pitch: dw as usize * 3,
        height: dh as usize,
        format: turbojpeg::PixelFormat::RGB,
    })
    .map_err(to_io)
}

// ---------------------------------------------------------------- reading

struct Rd<'a> {
    f: &'a mut File,
    len: u64,
    le: bool,
}

impl Rd<'_> {
    fn bytes(&mut self, off: u64, n: u64) -> io::Result<Vec<u8>> {
        if off.checked_add(n).is_none_or(|e| e > self.len) {
            return Err(bad("TIFF data past end of file"));
        }
        self.f.seek(SeekFrom::Start(off))?;
        let mut v = vec![0u8; n as usize];
        self.f.read_exact(&mut v)?;
        Ok(v)
    }
    fn u16(&self, b: &[u8]) -> u16 {
        let a = [b[0], b[1]];
        if self.le { u16::from_le_bytes(a) } else { u16::from_be_bytes(a) }
    }
    fn u32(&self, b: &[u8]) -> u32 {
        let a = [b[0], b[1], b[2], b[3]];
        if self.le { u32::from_le_bytes(a) } else { u32::from_be_bytes(a) }
    }
}

struct Entry {
    ty: u16,
    count: u32,
    raw: [u8; 4], // inline value or offset field
}

/// Reads SHORT/LONG values of an entry (at most `max` of them).
fn values(rd: &mut Rd, e: &Entry, max: u32) -> io::Result<Vec<u32>> {
    let size = match e.ty {
        3 => 2u64,
        4 => 4,
        _ => return Err(bad("unsupported TIFF field type")),
    };
    if e.count == 0 || e.count > max {
        return Err(bad("bad TIFF field count"));
    }
    let total = size * e.count as u64;
    let data = if total <= 4 {
        e.raw[..total as usize].to_vec()
    } else {
        let off = rd.u32(&e.raw) as u64;
        rd.bytes(off, total)?
    };
    Ok(data
        .chunks_exact(size as usize)
        .map(|c| if size == 2 { rd.u16(c) as u32 } else { rd.u32(c) })
        .collect())
}

/// Reads an uncompressed chunky 8/16-bit RGB or RGBA TIFF (either byte order, any strip
/// layout). RGB gets alpha 65535, 8-bit values scale by 257. `max_pixels` is checked
/// before any pixel buffer is allocated.
pub fn read_tiff_rgba16(path: &Path, max_pixels: u64) -> io::Result<Rgba16> {
    let mut file = File::open(path)?;
    let len = file.metadata()?.len();
    let mut rd = Rd { f: &mut file, len, le: true };

    let head = rd.bytes(0, 8)?;
    rd.le = match &head[0..2] {
        b"II" => true,
        b"MM" => false,
        _ => return Err(bad("not a TIFF")),
    };
    if rd.u16(&head[2..4]) != 42 {
        return Err(bad("not a classic TIFF"));
    }
    let ifd = rd.u32(&head[4..8]) as u64;
    let nb = rd.bytes(ifd, 2)?;
    let n = rd.u16(&nb) as u64;
    if n == 0 || n > 512 {
        return Err(bad("bad TIFF entry count"));
    }
    let table = rd.bytes(ifd + 2, n * 12)?;

    let (mut width, mut height) = (0u32, 0u32);
    let mut bps: Vec<u32> = vec![];
    let mut compression = 1u32;
    let mut photometric = 0u32;
    let mut spp = 0u32;
    let mut rps: Option<u32> = None;
    let mut planar = 1u32;
    let (mut offsets, mut counts): (Vec<u32>, Vec<u32>) = (vec![], vec![]);
    const MAX_STRIPS: u32 = 1 << 24;
    for c in table.chunks_exact(12) {
        let tag = rd.u16(&c[0..2]);
        let e = Entry { ty: rd.u16(&c[2..4]), count: rd.u32(&c[4..8]), raw: [c[8], c[9], c[10], c[11]] };
        let one = |rd: &mut Rd, e: &Entry| -> io::Result<u32> { Ok(values(rd, e, 1)?[0]) };
        match tag {
            256 => width = one(&mut rd, &e)?,
            257 => height = one(&mut rd, &e)?,
            258 => bps = values(&mut rd, &e, 8)?,
            259 => compression = one(&mut rd, &e)?,
            262 => photometric = one(&mut rd, &e)?,
            273 => offsets = values(&mut rd, &e, MAX_STRIPS)?,
            277 => spp = one(&mut rd, &e)?,
            278 => rps = Some(one(&mut rd, &e)?),
            279 => counts = values(&mut rd, &e, MAX_STRIPS)?,
            284 => planar = one(&mut rd, &e)?,
            _ => {}
        }
    }
    if compression != 1 {
        return Err(bad("compressed TIFF not supported"));
    }
    if photometric != 2 {
        return Err(bad("only RGB TIFF supported"));
    }
    if planar != 1 {
        return Err(bad("planar TIFF not supported"));
    }
    if spp != 3 && spp != 4 {
        return Err(bad("need 3 or 4 samples per pixel"));
    }
    if bps.len() != spp as usize || !(bps.iter().all(|&b| b == 8) || bps.iter().all(|&b| b == 16)) {
        return Err(bad("need 8 or 16 bits per sample"));
    }
    if width == 0 || height == 0 {
        return Err(bad("empty TIFF"));
    }
    let pixels = width as u64 * height as u64;
    if pixels > max_pixels {
        return Err(bad("TIFF exceeds the pixel limit"));
    }
    let rps = rps.unwrap_or(height).clamp(1, height) as u64;
    let n_strips = (height as u64).div_ceil(rps);
    if offsets.len() as u64 != n_strips || counts.len() as u64 != n_strips {
        return Err(bad("strip table does not match image height"));
    }

    let wide = bps[0] == 16;
    let bytes_per_px = spp as u64 * if wide { 2 } else { 1 };
    // Validate all strips before allocating the output.
    for i in 0..n_strips {
        let rows = rps.min(height as u64 - i * rps);
        let need = rows * width as u64 * bytes_per_px;
        let (off, cnt) = (offsets[i as usize] as u64, counts[i as usize] as u64);
        if cnt < need || off + need > len {
            return Err(bad("TIFF strip out of range"));
        }
    }

    let mut data = vec![0u16; (pixels * 4) as usize];
    let mut out = 0usize;
    for i in 0..n_strips {
        let rows = rps.min(height as u64 - i * rps);
        let need = rows * width as u64 * bytes_per_px;
        let buf = rd.bytes(offsets[i as usize] as u64, need)?;
        let step = bytes_per_px as usize;
        for px in buf.chunks_exact(step) {
            for ch in 0..4usize {
                data[out + ch] = if ch >= spp as usize {
                    65535
                } else if wide {
                    rd.u16(&px[ch * 2..ch * 2 + 2])
                } else {
                    px[ch] as u16 * 257
                };
            }
            out += 4;
        }
    }
    Ok(Rgba16 { width, height, data })
}

// ---------------------------------------------------------------- crop

/// Largest axis-aligned rectangle with no transparent pixels, as (x, y, w, h).
/// Port of PhotoPicky's `computeSuggestedInscribedCrop`: a validity mask on a grid of at
/// most 256 cells on the long side (a cell is valid only if every pixel in it has
/// alpha > 240/255), then the histogram maximal-rectangle algorithm in O(cells). Falls
/// back to the whole image if the best rectangle covers 10% of the grid or less.
pub fn inscribed_crop(img: &Rgba16) -> (u32, u32, u32, u32) {
    let (iw, ih) = (img.width as u64, img.height as u64);
    let full = (0, 0, img.width, img.height);
    if iw == 0 || ih == 0 || img.data.len() as u64 != iw * ih * 4 {
        return full;
    }
    const MAX_DIM: u64 = 256;
    const ALPHA_MIN: u16 = 240 * 257; // 8-bit alpha > 240 in 16-bit terms
    let long = iw.max(ih);
    let (mw, mh) = if long > MAX_DIM {
        ((iw * MAX_DIM / long).max(1), (ih * MAX_DIM / long).max(1))
    } else {
        (iw, ih)
    };
    // Cell i covers source [i*size/m, (i+1)*size/m).
    let col_cell: Vec<usize> = (0..iw).map(|x| (x * mw / iw) as usize).collect();
    let mut valid = vec![true; (mw * mh) as usize];
    for y in 0..ih {
        let base = (y * mh / ih * mw) as usize;
        let row = &img.data[(y * iw * 4) as usize..((y + 1) * iw * 4) as usize];
        for (x, px) in row.chunks_exact(4).enumerate() {
            if px[3] <= ALPHA_MIN {
                valid[base + col_cell[x]] = false;
            }
        }
    }

    let (w, h) = (mw as usize, mh as usize);
    let mut heights = vec![0usize; w];
    let mut best_area = 0usize;
    let mut best = (0usize, 0usize, w, h); // x0, y0, x1, y1
    let mut stack: Vec<usize> = Vec::with_capacity(w + 1);
    for y in 0..h {
        for x in 0..w {
            heights[x] = if valid[y * w + x] { heights[x] + 1 } else { 0 };
        }
        stack.clear();
        for x in 0..=w {
            let cur = if x < w { heights[x] } else { 0 };
            while let Some(&top) = stack.last() {
                if heights[top] <= cur {
                    break;
                }
                stack.pop();
                let rect_h = heights[top];
                let left = stack.last().map_or(0, |&s| s + 1);
                let area = (x - left) * rect_h;
                if area > best_area {
                    best_area = area;
                    best = (left, y + 1 - rect_h, x, y + 1);
                }
            }
            stack.push(x);
        }
    }
    if best_area <= (w * h) / 10 {
        return full;
    }
    // Cell boundaries back to pixels, rounding inward so the rectangle stays inside the
    // validated cells.
    let to_px = |c: usize, m: u64, size: u64| -> u64 { (c as u64 * size).div_ceil(m) };
    let x0 = to_px(best.0, mw, iw);
    let y0 = to_px(best.1, mh, ih);
    let x1 = to_px(best.2, mw, iw);
    let y1 = to_px(best.3, mh, ih);
    if x1 <= x0 || y1 <= y0 {
        return full;
    }
    (x0 as u32, y0 as u32, (x1 - x0) as u32, (y1 - y0) as u32)
}

/// Copies `rect` (x, y, w, h) out of `img`, clamped to the image bounds.
pub fn crop(img: &Rgba16, rect: (u32, u32, u32, u32)) -> Rgba16 {
    let x = rect.0.min(img.width);
    let y = rect.1.min(img.height);
    let w = rect.2.min(img.width - x);
    let h = rect.3.min(img.height - y);
    let mut data = Vec::with_capacity(w as usize * h as usize * 4);
    for row in y..y + h {
        let start = (row as usize * img.width as usize + x as usize) * 4;
        data.extend_from_slice(&img.data[start..start + w as usize * 4]);
    }
    Rgba16 { width: w, height: h, data }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(name: &str) -> std::path::PathBuf {
        let d = std::env::temp_dir().join("bv-image16-tests");
        std::fs::create_dir_all(&d).unwrap();
        d.join(format!("{}-{name}", std::process::id()))
    }

    fn gradient(w: u32, h: u32) -> Rgb16 {
        let mut data = Vec::new();
        for y in 0..h {
            for x in 0..w {
                data.extend_from_slice(&[(x * 997) as u16, (y * 1013) as u16, ((x + y) * 311) as u16]);
            }
        }
        Rgb16 { width: w, height: h, data }
    }

    /// Hand-built TIFF: `bits` 8 or 16, `spp` 3 or 4, byte order, `rps` rows per strip.
    fn build_tiff(w: u32, h: u32, bits: u16, spp: u16, be: bool, rps: u32, pix: &[u16]) -> Vec<u8> {
        let p16 = |v: u16| if be { v.to_be_bytes() } else { v.to_le_bytes() };
        let p32 = |v: u32| if be { v.to_be_bytes() } else { v.to_le_bytes() };
        let n_strips = h.div_ceil(rps);
        let bpp = spp as u32 * (bits as u32 / 8);
        let n_entries = 10u32;
        let ifd_end = 8 + 2 + n_entries * 12 + 4;
        let bps_off = ifd_end;
        let offs_off = bps_off + 8;
        let counts_off = offs_off + n_strips * 4;
        let data_off = counts_off + n_strips * 4;
        let mut out = vec![];
        out.extend_from_slice(if be { b"MM" } else { b"II" });
        out.extend_from_slice(&p16(42));
        out.extend_from_slice(&p32(8));
        out.extend_from_slice(&p16(n_entries as u16));
        let mut ent = |tag: u16, ty: u16, count: u32, val: u32| {
            out.extend_from_slice(&p16(tag));
            out.extend_from_slice(&p16(ty));
            out.extend_from_slice(&p32(count));
            if ty == 3 && count == 1 {
                out.extend_from_slice(&p16(val as u16));
                out.extend_from_slice(&[0, 0]);
            } else {
                out.extend_from_slice(&p32(val));
            }
        };
        ent(256, 4, 1, w);
        ent(257, 4, 1, h);
        ent(258, 3, spp as u32, bps_off);
        ent(259, 3, 1, 1);
        ent(262, 3, 1, 2);
        ent(273, 4, n_strips, if n_strips == 1 { data_off } else { offs_off });
        ent(277, 3, 1, spp as u32);
        ent(278, 4, 1, rps);
        ent(279, 4, n_strips, if n_strips == 1 { h * w * bpp } else { counts_off });
        ent(284, 3, 1, 1);
        out.extend_from_slice(&p32(0));
        for i in 0..4 {
            out.extend_from_slice(&p16(if i < spp { bits } else { 0 }));
        }
        for i in 0..n_strips {
            out.extend_from_slice(&p32(data_off + i * rps * w * bpp));
        }
        for i in 0..n_strips {
            out.extend_from_slice(&p32(rps.min(h - i * rps) * w * bpp));
        }
        for v in pix {
            if bits == 16 {
                out.extend_from_slice(&p16(*v));
            } else {
                out.push(*v as u8);
            }
        }
        out
    }

    #[test]
    fn tiff_roundtrip() {
        let img = gradient(300, 200); // multi-strip
        let p = tmp("rt.tif");
        write_tiff_rgb16(&img, &p).unwrap();
        let back = read_tiff_rgba16(&p, 1 << 30).unwrap();
        assert_eq!((back.width, back.height), (300, 200));
        for i in 0..300 * 200 {
            assert_eq!(&back.data[i * 4..i * 4 + 3], &img.data[i * 3..i * 3 + 3]);
            assert_eq!(back.data[i * 4 + 3], 65535);
        }
        // tiny single-strip image too
        let small = gradient(3, 2);
        write_tiff_rgb16(&small, &p).unwrap();
        assert_eq!(read_tiff_rgba16(&p, 100).unwrap().data.len(), 24);
        let _ = std::fs::remove_file(p);
    }

    #[test]
    fn reads_8bit_rgba_big_endian_and_16bit_rgb() {
        let (w, h) = (5u32, 7u32);
        let rgba: Vec<u16> = (0..w * h * 4).map(|i| (i % 256) as u16).collect();
        let p = tmp("be8.tif");
        std::fs::write(&p, build_tiff(w, h, 8, 4, true, 3, &rgba)).unwrap();
        let r = read_tiff_rgba16(&p, 1000).unwrap();
        assert_eq!(r.data.len(), rgba.len());
        for (a, b) in r.data.iter().zip(&rgba) {
            assert_eq!(*a, b * 257);
        }
        let rgb: Vec<u16> = (0..w * h * 3).map(|i| (i * 701) as u16).collect();
        std::fs::write(&p, build_tiff(w, h, 16, 3, true, 7, &rgb)).unwrap();
        let r = read_tiff_rgba16(&p, 1000).unwrap();
        assert_eq!(&r.data[0..4], &[rgb[0], rgb[1], rgb[2], 65535]);
        std::fs::write(&p, build_tiff(w, h, 16, 4, false, 2, &rgba)).unwrap();
        assert_eq!(read_tiff_rgba16(&p, 1000).unwrap().data, rgba);
        let _ = std::fs::remove_file(p);
    }

    #[test]
    fn read_rejects_too_large() {
        let p = tmp("big.tif");
        write_tiff_rgb16(&gradient(100, 100), &p).unwrap();
        assert!(read_tiff_rgba16(&p, 9999).is_err());
        assert!(read_tiff_rgba16(&p, 10000).is_ok());
        let _ = std::fs::remove_file(p);
    }

    #[test]
    fn read_garbage_errs() {
        let p = tmp("garbage.tif");
        for bytes in [
            &b""[..],
            b"II",
            b"II*\0\x08\0\0\0",
            b"MM\0*\xff\xff\xff\xff",
            &[0xAB; 4096],
        ] {
            std::fs::write(&p, bytes).unwrap();
            assert!(read_tiff_rgba16(&p, 1 << 30).is_err());
        }
        // truncated pixel data and a huge claimed size must not panic or allocate
        let full = build_tiff(4, 4, 16, 3, false, 4, &[1u16; 48]);
        std::fs::write(&p, &full[..full.len() - 10]).unwrap();
        assert!(read_tiff_rgba16(&p, 1 << 30).is_err());
        let mut huge = full.clone();
        huge[18..22].copy_from_slice(&u32::MAX.to_le_bytes()); // width of first entry
        std::fs::write(&p, &huge).unwrap();
        assert!(read_tiff_rgba16(&p, 1 << 30).is_err());
        let _ = std::fs::remove_file(p);
    }

    fn opaque(w: u32, h: u32) -> Rgba16 {
        Rgba16 { width: w, height: h, data: vec![65535; (w * h * 4) as usize] }
    }

    fn clear(img: &mut Rgba16, x: u32, y: u32) {
        img.data[((y * img.width + x) * 4 + 3) as usize] = 0;
    }

    #[test]
    fn inscribed_crop_trims_black_corners() {
        // Small image (1:1 grid): triangular corners cut off.
        let mut img = opaque(100, 60);
        for y in 0..60u32 {
            for x in 0..100u32 {
                let d = x.min(99 - x) + y.min(59 - y);
                if d < 12 {
                    clear(&mut img, x, y);
                }
            }
        }
        let (x, y, w, h) = inscribed_crop(&img);
        for yy in y..y + h {
            for xx in x..x + w {
                assert!(img.data[((yy * 100 + xx) * 4 + 3) as usize] > 0, "transparent pixel inside crop");
            }
        }
        // best rectangle for this shape is strictly smaller than the image but large
        assert!(w * h > 100 * 60 * 6 / 10 && w * h < 100 * 60);
        assert_eq!(inscribed_crop(&opaque(40, 30)), (0, 0, 40, 30));
    }

    #[test]
    fn inscribed_crop_downscaled_grid_stays_inside() {
        let (w, h) = (1000u32, 500u32);
        let mut img = opaque(w, h);
        for y in 0..h {
            for x in 0..w {
                if x < 37 + y / 10 || x >= w - 23 || y < 9 {
                    clear(&mut img, x, y);
                }
            }
        }
        let (x, y, cw, ch) = inscribed_crop(&img);
        assert!(cw > 800 && ch > 400);
        for yy in y..y + ch {
            for xx in x..x + cw {
                assert!(img.data[((yy * w + xx) * 4 + 3) as usize] > 0);
            }
        }
    }

    #[test]
    fn inscribed_crop_large_is_fast() {
        let img = opaque(16000, 8000);
        let t = std::time::Instant::now();
        assert_eq!(inscribed_crop(&img), (0, 0, 16000, 8000));
        assert!(t.elapsed().as_secs() < 20);
    }

    #[test]
    fn crop_copies_rect() {
        let mut img = opaque(4, 4);
        img.data[(2 * 4 + 1) * 4] = 7;
        let c = crop(&img, (1, 2, 2, 1));
        assert_eq!((c.width, c.height, c.data.len()), (2, 1, 8));
        assert_eq!(c.data[0], 7);
        assert_eq!(crop(&img, (3, 3, 10, 10)).width, 1);
    }

    #[test]
    fn jpeg_proxy_downsizes() {
        let img = gradient(400, 200);
        let p = tmp("proxy.jpg");
        assert_eq!(write_jpeg_proxy(&img, 100, &p).unwrap(), (100, 50));
        let b = std::fs::read(&p).unwrap();
        assert_eq!(&b[0..2], &[0xFF, 0xD8]);
        assert_eq!(write_jpeg_proxy(&img, 1000, &p).unwrap(), (400, 200));
        let _ = std::fs::remove_file(p);
    }

    #[test]
    #[ignore]
    fn real_enblend_output() {
        let p = Path::new("/private/tmp/claude-501/s/797226683291/scratchpad/pto/st.tif");
        if !p.exists() {
            return;
        }
        let img = read_tiff_rgba16(p, 1 << 28).unwrap();
        assert_eq!((img.width, img.height), (1251, 1198));
        assert!(img.data.chunks_exact(4).any(|px| px[3] == 0));
        let r = inscribed_crop(&img);
        eprintln!("inscribed crop: {r:?}");
        assert!(r.2 < 1251 || r.3 < 1198);
    }

    #[test]
    #[ignore]
    fn tiffinfo_reads_our_tiff() {
        let tool = Path::new("/opt/homebrew/bin/tiffinfo");
        if !tool.exists() {
            return;
        }
        let p = tmp("info.tif");
        write_tiff_rgb16(&gradient(321, 123), &p).unwrap();
        let out = std::process::Command::new(tool).arg(&p).output().unwrap();
        let text = String::from_utf8_lossy(&out.stdout).to_string() + &String::from_utf8_lossy(&out.stderr);
        eprintln!("{text}");
        assert!(out.status.success());
        assert!(text.contains("Image Width: 321 Image Length: 123"));
        let _ = std::fs::remove_file(p);
    }
}
