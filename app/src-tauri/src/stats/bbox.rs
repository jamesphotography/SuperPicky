//! Where the bird is in a photo, for cropped thumbnails.
//!
//! Newer SuperPicky writes `photos.bird_bbox` ("x,y,w,h", normalized to the
//! upright frame). Older databases only have `.superpicky/cache/yolo_debug/<stem>.jpg`,
//! the frame with the box drawn in pure red: [`detect_red_box`] reads it back.

use turbojpeg::{Decompressor, Image, PixelFormat};

/// Normalized `[x, y, w, h]`.
pub type Rect = [f64; 4];

/// A bird box as SuperPicky found it: `rect` normalized to the image it detected on,
/// `frame` that image's pixel size when known. That image can be the embedded
/// preview before EXIF rotation; [`BirdBox::upright`] sorts that out.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct BirdBox {
    pub rect: Rect,
    pub frame: Option<(u32, u32)>,
}

/// `"x,y,w,h"` or `"x,y,w,h,W,H"` → box; `None` unless the four are finite numbers
/// forming a non-empty box inside 0–1 (and W,H positive integers when given).
pub fn parse_bbox(text: &str) -> Option<BirdBox> {
    let parts: Vec<&str> = text.split(',').map(str::trim).collect();
    if parts.len() != 4 && parts.len() != 6 {
        return None;
    }
    let v: Vec<f64> = parts[..4].iter().map(|s| s.parse::<f64>()).collect::<Result<_, _>>().ok()?;
    let [x, y, w, h] = <[f64; 4]>::try_from(v).ok()?;
    let ok = [x, y, w, h].iter().all(|n| n.is_finite())
        && x >= 0.0
        && y >= 0.0
        && w > 0.0
        && h > 0.0
        && x + w <= 1.0 + 1e-3
        && y + h <= 1.0 + 1e-3;
    if !ok {
        return None;
    }
    let frame = if parts.len() == 6 {
        let fw: u32 = parts[4].parse().ok().filter(|&n| n > 0)?;
        let fh: u32 = parts[5].parse().ok().filter(|&n| n > 0)?;
        Some((fw, fh))
    } else {
        None
    };
    Some(BirdBox { rect: [x, y, w, h], frame })
}

pub fn format_bbox(b: &BirdBox) -> String {
    let [x, y, w, h] = b.rect;
    match b.frame {
        Some((fw, fh)) => format!("{x:.4},{y:.4},{w:.4},{h:.4},{fw},{fh}"),
        None => format!("{x:.4},{y:.4},{w:.4},{h:.4}"),
    }
}

impl BirdBox {
    /// The box in the upright frame of a photo whose embedded preview is `stored`
    /// (w, h, before rotation) with EXIF `orientation`. SuperPicky detects on the
    /// embedded preview as stored, so the box is taken as stored-frame unless its
    /// frame's shape says it was already upright (a quarter turn swaps the shape).
    pub fn upright(&self, stored: (u32, u32), orientation: u16) -> Rect {
        if !(2..=8).contains(&orientation) {
            return self.rect;
        }
        let already_upright = (5..=8).contains(&orientation)
            && self.frame.is_some_and(|(fw, fh)| (fw >= fh) != (stored.0 >= stored.1));
        if already_upright {
            self.rect
        } else {
            bv_preview::thumb::rect_to_upright(self.rect, orientation)
        }
    }
}

/// Long edge the debug image is decoded at (it is 1024 px when SuperPicky writes it).
const DECODE_EDGE: u32 = 1024;
/// A box edge must be red along this share of its length.
const EDGE_COVERAGE: f64 = 0.7;
/// Smallest box side, in decoded pixels.
const MIN_SIDE: usize = 6;

fn is_red(p: &[u8]) -> bool {
    let (r, g, b) = (p[0] as i32, p[1] as i32, p[2] as i32);
    r >= 150 && g <= 100 && b <= 100 && r - g.max(b) >= 90
}

/// Finds the single red rectangle SuperPicky draws on `yolo_debug` images.
/// `None` when there is no clean rectangle (other red things in the frame, no box).
pub fn detect_red_box(jpeg: &[u8]) -> Option<BirdBox> {
    bv_preview::thumb::check_source(jpeg).ok()?;
    let mut dec = Decompressor::new().ok()?;
    let header = dec.read_header(jpeg).ok()?;
    let scale = bv_preview::thumb::pick_scale(header.width, header.height, DECODE_EDGE);
    dec.set_scaling_factor(scale).ok()?;
    let s = header.scaled(scale);
    let (w, h) = (s.width, s.height);
    if w < MIN_SIDE || h < MIN_SIDE || w.checked_mul(h)? > 16_000_000 {
        return None;
    }
    let mut px = vec![0u8; w * h * 3];
    dec.decompress(jpeg, Image { pixels: px.as_mut_slice(), width: w, pitch: w * 3, height: h, format: PixelFormat::RGB })
        .ok()?;
    red_box(&px, w, h).map(|rect| BirdBox { rect, frame: Some((w as u32, h as u32)) })
}

/// Horizontal red runs at least this long (1 px gaps bridged) are edge candidates.
const MIN_RUN: usize = 8;
/// Edges of the same box start and end within this many pixels of each other.
const SLACK: usize = 3;
/// Candidate runs tried, longest first.
const MAX_TRIES: usize = 40;

/// Red runs `(y, x_start, x_end)` of every row.
fn red_runs(red: &dyn Fn(usize, usize) -> bool, w: usize, h: usize) -> Vec<(usize, usize, usize)> {
    let mut runs = Vec::new();
    for y in 0..h {
        let mut x = 0;
        while x < w {
            if !red(x, y) {
                x += 1;
                continue;
            }
            let a = x;
            let mut b = x;
            while x < w && (red(x, y) || (x + 1 < w && red(x + 1, y))) {
                if red(x, y) {
                    b = x;
                }
                x += 1;
            }
            if b + 1 - a >= MIN_RUN {
                runs.push((y, a, b));
            }
            if runs.len() > 100_000 {
                return runs;
            }
        }
    }
    runs
}

fn red_box(px: &[u8], w: usize, h: usize) -> Option<Rect> {
    let red = |x: usize, y: usize| is_red(&px[(y * w + x) * 3..(y * w + x) * 3 + 3]);
    let runs = red_runs(&red, w, h);
    let mut order: Vec<usize> = (0..runs.len()).collect();
    order.sort_by_key(|&i| std::cmp::Reverse(runs[i].2 - runs[i].1));
    let near = |a: usize, b: usize| a.abs_diff(b) <= SLACK;
    for &i in order.iter().take(MAX_TRIES) {
        let (_, a, b) = runs[i];
        // Rows with a run of the same extent: the top and bottom edges.
        let same: Vec<&(usize, usize, usize)> = runs.iter().filter(|r| near(r.1, a) && near(r.2, b)).collect();
        let (Some(y0), Some(y1)) = (same.iter().map(|r| r.0).min(), same.iter().map(|r| r.0).max()) else { continue };
        if y1 - y0 + 1 < MIN_SIDE {
            continue;
        }
        let (x0, x1) = (same.iter().map(|r| r.1).min()?, same.iter().map(|r| r.2).max()?);
        let col_ok = |x: usize| (y0..=y1).filter(|&y| red(x, y)).count() as f64 >= EDGE_COVERAGE * (y1 - y0 + 1) as f64;
        let left = (x0..=(x0 + SLACK).min(x1)).any(col_ok);
        let right = (x1.saturating_sub(SLACK).max(x0)..=x1).any(col_ok);
        if !(left && right) {
            continue;
        }
        // The 2 px line straddles the box: step 1 px inside.
        let (fw, fh) = (w as f64, h as f64);
        let (bx0, by0) = ((x0 + 1) as f64, (y0 + 1) as f64);
        let (bx1, by1) = (x1.saturating_sub(1).max(x0 + 1) as f64, y1.saturating_sub(1).max(y0 + 1) as f64);
        return Some([bx0 / fw, by0 / fh, (bx1 - bx0) / fw, (by1 - by0) / fh]);
    }
    None
}

/// Thumbnail framing around a bird box: the box grown by `PAD` on each side,
/// widened to a 4:3 (pixel) frame and shifted (or shrunk) to stay inside the
/// image. `aspect` is the upright image's width / height.
pub fn frame(bird: Rect, aspect: f64) -> Rect {
    const PAD: f64 = 0.35;
    const FRAME: f64 = 4.0 / 3.0;
    const MIN_SHARE: f64 = 0.12; // never zoom past 12% of the frame's width
    let aspect = if aspect.is_finite() && aspect > 0.0 { aspect } else { 1.5 };
    let [x, y, w, h] = bird;
    let (cx, cy) = (x + w / 2.0, y + h / 2.0);
    // Work in pixel units where the image is `aspect` × 1.
    let mut pw = (w * (1.0 + 2.0 * PAD) * aspect).max(MIN_SHARE * aspect);
    let mut ph = h * (1.0 + 2.0 * PAD);
    if pw / ph < FRAME {
        pw = ph * FRAME;
    } else {
        ph = pw / FRAME;
    }
    // Shrink (keeping 4:3) if bigger than the image.
    let k = (aspect / pw).min(1.0 / ph).min(1.0);
    pw *= k;
    ph *= k;
    let (nw, nh) = (pw / aspect, ph);
    let nx = (cx - nw / 2.0).clamp(0.0, 1.0 - nw);
    let ny = (cy - nh / 2.0).clamp(0.0, 1.0 - nh);
    [nx, ny, nw, nh]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_cases() {
        let b = |t: &str| parse_bbox(t).map(|b| b.rect);
        assert_eq!(b("0.1,0.2,0.3,0.4"), Some([0.1, 0.2, 0.3, 0.4]));
        assert_eq!(b(" 0.5 , 0.5, 0.5, 0.5"), Some([0.5, 0.5, 0.5, 0.5]));
        assert_eq!(parse_bbox("0.1,0.2,0.3,0.4,1024,682").and_then(|b| b.frame), Some((1024, 682)));
        assert_eq!(b("0.1,0.2,0.3"), None);
        assert_eq!(b("0.1,0.2,0.3,0.4,1024"), None);
        assert_eq!(b("0.1,0.2,0.3,0.4,0,682"), None);
        assert_eq!(b("0.1,0.2,0,0.4"), None);
        assert_eq!(b("0.9,0.2,0.3,0.4"), None);
        assert_eq!(b("NaN,0,0.1,0.1"), None);
        assert_eq!(b(""), None);
        for frame in [None, Some((1024, 682))] {
            let x = BirdBox { rect: [0.12345, 0.5, 0.25, 0.125], frame };
            let back = parse_bbox(&format_bbox(&x)).unwrap();
            assert_eq!((back.rect[1], back.rect[3], back.frame), (0.5, 0.125, frame));
        }
    }

    #[test]
    fn upright_by_frame_shape() {
        let stored_frame = BirdBox { rect: [0.1, 0.2, 0.3, 0.4], frame: Some((1024, 682)) };
        // Landscape preview, portrait photo (6): the box is in the stored frame → rotated.
        let r = stored_frame.upright((8256, 5504), 6);
        assert_eq!(r, bv_preview::thumb::rect_to_upright(stored_frame.rect, 6));
        // Frame already portrait: SuperPicky saw it upright.
        let upright_frame = BirdBox { frame: Some((682, 1024)), ..stored_frame };
        assert_eq!(upright_frame.upright((8256, 5504), 6), upright_frame.rect);
        // Orientation 1: untouched.
        assert_eq!(stored_frame.upright((8256, 5504), 1), stored_frame.rect);
    }

    fn canvas(w: usize, h: usize) -> Vec<u8> {
        vec![128u8; w * h * 3]
    }

    fn rect(px: &mut [u8], w: usize, (x0, y0, x1, y1): (usize, usize, usize, usize)) {
        let mut set = |x: usize, y: usize| px[(y * w + x) * 3..(y * w + x) * 3 + 3].copy_from_slice(&[255, 0, 0]);
        for t in 0..2 {
            for x in x0..=x1 {
                set(x, y0 + t);
                set(x, y1 - t);
            }
            for y in y0..=y1 {
                set(x0 + t, y);
                set(x1 - t, y);
            }
        }
    }

    #[test]
    fn finds_drawn_box() {
        let (w, h) = (200, 100);
        let mut px = canvas(w, h);
        rect(&mut px, w, (100, 20, 149, 59));
        let r = red_box(&px, w, h).unwrap();
        assert!((r[0] - 0.505).abs() < 0.01 && (r[1] - 0.21).abs() < 0.02, "{r:?}");
        assert!((r[2] - 0.24).abs() < 0.02 && (r[3] - 0.38).abs() < 0.03, "{r:?}");
    }

    #[test]
    fn red_inside_or_outside_box() {
        let (w, h) = (200, 100);
        let mut px = canvas(w, h);
        rect(&mut px, w, (100, 20, 149, 59));
        px[(40 * w + 120) * 3..(40 * w + 120) * 3 + 3].copy_from_slice(&[255, 0, 0]); // a red bird
        assert!(red_box(&px, w, h).is_some());
        for x in 5..30 {
            px[(90 * w + x) * 3..(90 * w + x) * 3 + 3].copy_from_slice(&[255, 0, 0]); // a red twig outside
        }
        let r = red_box(&px, w, h).unwrap();
        assert!((r[0] - 0.505).abs() < 0.01, "{r:?}");
        assert_eq!(red_box(&canvas(w, h), w, h), None);
        // Just a line is not a box.
        let mut line = canvas(w, h);
        for x in 5..100 {
            line[(50 * w + x) * 3..(50 * w + x) * 3 + 3].copy_from_slice(&[255, 0, 0]);
        }
        assert_eq!(red_box(&line, w, h), None);
    }

    #[test]
    fn not_a_jpeg_is_none() {
        assert_eq!(detect_red_box(b"nope"), None);
        assert_eq!(detect_red_box(&[]), None);
    }

    #[test]
    fn frame_is_4_3_and_inside() {
        for (bird, aspect) in [
            ([0.45, 0.45, 0.1, 0.1], 1.5),
            ([0.0, 0.0, 0.05, 0.3], 1.5),
            ([0.9, 0.8, 0.1, 0.2], 0.66),
            ([0.0, 0.0, 1.0, 1.0], 1.5),
        ] {
            let [x, y, w, h] = frame(bird, aspect);
            assert!(x >= -1e-9 && y >= -1e-9 && x + w <= 1.0 + 1e-9 && y + h <= 1.0 + 1e-9, "{bird:?}");
            assert!(((w * aspect) / h - 4.0 / 3.0).abs() < 1e-6, "{bird:?}");
            // The bird stays in the frame (unless the frame had to shrink below it).
            if bird[2] < 0.5 {
                assert!(x <= bird[0] + 1e-9 && x + w >= bird[0] + bird[2] - 1e-9, "{bird:?}");
            }
        }
    }
}

/// Read-only success rate on a real library: `BV_YOLO_DIR=/Volumes/…/2026 cargo test -p birdsville --lib
/// yolo_debug_real -- --ignored --nocapture`.
#[cfg(test)]
#[test]
#[ignore]
fn yolo_debug_real() {
    let Ok(root) = std::env::var("BV_YOLO_DIR") else { return };
    let (mut ok, mut fail) = (0usize, Vec::new());
    for e in walkdir::WalkDir::new(root).into_iter().flatten() {
        let p = e.path();
        if p.extension().is_some_and(|x| x == "jpg") && p.parent().is_some_and(|d| d.ends_with("cache/yolo_debug")) {
            match std::fs::read(p).ok().and_then(|b| detect_red_box(&b)) {
                Some(_) => ok += 1,
                None => fail.push(p.to_path_buf()),
            }
        }
    }
    println!("ok {ok} fail {}", fail.len());
    for f in fail.iter().take(20) {
        println!("  {}", f.display());
    }
}
