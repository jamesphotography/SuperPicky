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

/// Where the head is, from `photos.bird_head`: `"x,y"` or `"x,y,bx,by"` (eye, beak),
/// normalized to the same image as the bird box.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Head {
    pub at: (f64, f64),
    pub beak: Option<(f64, f64)>,
}

/// `None` unless the text is two or four numbers in 0–1.
pub fn parse_head(text: &str) -> Option<Head> {
    let v: Vec<f64> = text.split(',').map(|s| s.trim().parse::<f64>()).collect::<Result<_, _>>().ok()?;
    if !v.iter().all(|n| (0.0..=1.0).contains(n)) {
        return None;
    }
    match v[..] {
        [x, y] => Some(Head { at: (x, y), beak: None }),
        [x, y, bx, by] => Some(Head { at: (x, y), beak: Some((bx, by)) }),
        _ => None,
    }
}

/// A rectangle found on an image of size `frame` → the frame the photo is shown in.
/// `stored` is the embedded preview's size, `file` the file's EXIF orientation and
/// `shown` the one in effect (the user may have rotated the photo).
pub fn to_shown(rect: Rect, frame: Option<(u32, u32)>, stored: (u32, u32), file: u16, shown: u16) -> Rect {
    // Same rule as `BirdBox::upright`: a quarter turn swaps the frame's shape.
    let already_upright = (5..=8).contains(&file) && frame.is_some_and(|(fw, fh)| (fw >= fh) != (stored.0 >= stored.1));
    let in_stored = if already_upright { bv_preview::thumb::rect_to_stored(rect, file) } else { rect };
    bv_preview::thumb::rect_to_upright(in_stored, shown)
}

impl Head {
    pub fn to_shown(self, frame: Option<(u32, u32)>, stored: (u32, u32), file: u16, shown: u16) -> Head {
        let map = |(x, y): (f64, f64)| {
            let [x, y, ..] = to_shown([x, y, 0.0, 0.0], frame, stored, file, shown);
            (x, y)
        };
        Head { at: map(self.at), beak: self.beak.map(map) }
    }
}

/// Default margin around the bird as a share of the bird's longer side (matches grid thumbnails).
pub const DEFAULT_HEAD_ROOM: f64 = 0.35;

/// The grid's crop: the photo's own aspect, the whole bird always inside with room
/// around it, the head a third from the top and more space on the side it faces.
/// Without a head the bird is centred. `aspect` is the shown image's width / height.
pub fn head_frame(bird: Rect, head: Option<Head>, aspect: f64) -> Rect {
    head_frame_with(bird, head, aspect, None, DEFAULT_HEAD_ROOM)
}

/// Head-keeping crop around `bird` with an optional target pixel aspect ratio (`crop_aspect`,
/// `None` = keep the photo's own `aspect`) and configurable margin share (`room_share`,
/// default `DEFAULT_HEAD_ROOM = 0.35`).
///
/// 网格与批量快速导出共用的保头构图算法：支持自定义目标裁切比例（None 表示原图比例）与
/// 四周留白比例（紧凑 / 标准 / 宽松），始终保证裁切框落在图像内部、头部优先位于上方 1/3、
/// 视线前方多留空间，且在大鸟宽/高于目标比例框时以头/鸟体为中心而非贴边截断。
pub fn head_frame_with(
    bird: Rect,
    head: Option<Head>,
    aspect: f64,
    crop_aspect: Option<f64>,
    room_share: f64,
) -> Rect {
    /// Never zoom past this share of the frame height.
    const MIN_SHARE: f64 = 0.12;
    /// Eye and beak closer than this (share of the bird) side to side: facing the camera.
    const FACING: f64 = 0.03;
    let aspect = if aspect.is_finite() && aspect > 0.0 { aspect } else { 1.5 };
    let target = crop_aspect
        .filter(|a| a.is_finite() && *a > 0.0)
        .map(|a| a.clamp(0.25, 4.0))
        .unwrap_or(aspect);
    let room_share = if room_share.is_finite() { room_share.clamp(0.05, 1.0) } else { DEFAULT_HEAD_ROOM };
    // Pixel-like units where the image is `aspect` × 1.
    let [x, y, w, h] = bird;
    let (x0, w) = (x * aspect, w * aspect);
    let long = w.max(h);
    let room = long * room_share;
    let max_ch = (aspect / target).min(1.0);
    let min_ch = MIN_SHARE.min(max_ch);
    let ch = ((w + 2.0 * room) / target).max(h + 2.0 * room).clamp(min_ch, max_ch);
    let cw = ch * target;
    let (mut cx, mut cy) = (x0 + w / 2.0, y + h / 2.0);
    if let Some(head) = head {
        let hx = head.at.0 * aspect;
        cy = head.at.1 + ch / 6.0;
        if let Some((bx, _)) = head.beak {
            let look = bx * aspect - hx;
            if look.abs() >= FACING * long {
                cx = hx + look.signum() * cw / 6.0;
            }
        }
    }
    // Keep the bird and its room inside when it fits; if the bird exceeds the target aspect box
    // on an axis, fall back to keeping the whole bird or centering on the head/body rather than
    // pinning to one edge.
    let place = |centre: f64, size: f64, lo: f64, len: f64, limit: f64| {
        let max_left = (limit - size).max(0.0);
        let ideal = centre - size / 2.0;
        // 框宽是先除后乘算出来的，可能比「鸟 + 留白」小一个舍入误差。
        // The box width is divided then multiplied back, so it can fall short by a rounding error.
        const EPS: f64 = 1e-9;
        let placed = if len + 2.0 * room <= size + EPS {
            ideal.min(lo - room).max(lo + len + room - size)
        } else if len <= size + EPS {
            ideal.min(lo).max(lo + len - size)
        } else {
            ideal
        };
        placed.min(max_left).max(0.0)
    };
    [place(cx, cw, x0, w, aspect) / aspect, place(cy, ch, y, h, 1.0), cw / aspect, ch]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn head_text() {
        assert_eq!(parse_head("0.1,0.2"), Some(Head { at: (0.1, 0.2), beak: None }));
        assert_eq!(parse_head("0.1, 0.2,0.3,0.4"), Some(Head { at: (0.1, 0.2), beak: Some((0.3, 0.4)) }));
        for bad in ["", "0.1", "0.1,0.2,0.3", "NaN,0.1", "1.2,0.1", "a,b"] {
            assert_eq!(parse_head(bad), None, "{bad}");
        }
    }

    fn contains(outer: Rect, inner: Rect) -> bool {
        const E: f64 = 1e-9;
        outer[0] <= inner[0] + E
            && outer[1] <= inner[1] + E
            && outer[0] + outer[2] >= inner[0] + inner[2] - E
            && outer[1] + outer[3] >= inner[1] + inner[3] - E
    }

    /// Whatever the bird, the head and the photo's shape: the whole bird is kept, the
    /// crop stays inside the photo and has the photo's aspect.
    #[test]
    fn head_frame_never_cuts_the_bird() {
        for aspect in [1.5, 0.667, 1.0, 16.0 / 9.0] {
            for x in [0.0, 0.2, 0.5, 0.8] {
                for y in [0.0, 0.3, 0.7] {
                    for (w, h) in [(0.01, 0.01), (0.2, 0.1), (0.05, 0.3), (0.2, 0.3)] {
                        for (hx, hy, dir) in [(0.05, 0.05, -0.02), (0.95, 0.1, 0.02), (0.5, 0.95, 0.0)] {
                            let bird = [x, y, w, h];
                            let at = (x + w * hx, y + h * hy);
                            let head = Head { at, beak: Some((at.0 + dir, at.1)) };
                            for head in [None, Some(head)] {
                                let c = head_frame(bird, head, aspect);
                                assert!(contains([0.0, 0.0, 1.0, 1.0], c), "outside: {bird:?} {c:?}");
                                assert!(contains(c, bird), "cut: {bird:?} {c:?}");
                                assert!((c[2] - c[3]).abs() < 1e-9, "aspect");
                            }
                        }
                    }
                }
            }
        }
        // A bird filling the photo: the whole photo.
        assert_eq!(head_frame([0.0, 0.0, 1.0, 1.0], None, 1.5), [0.0, 0.0, 1.0, 1.0]);
    }

    #[test]
    fn head_frame_leaves_space_where_the_bird_looks() {
        // An upright bird in a landscape photo: free to move sideways.
        let bird = [0.48, 0.4, 0.04, 0.2];
        let look = |dx: f64| head_frame(bird, Some(Head { at: (0.5, 0.42), beak: Some((0.5 + dx, 0.42)) }), 1.5);
        let (right, left, front) = (look(0.02), look(-0.02), look(0.001));
        let share = |c: Rect| (0.5 - c[0]) / c[2];
        assert!((share(right) - 1.0 / 3.0).abs() < 0.02, "{}", share(right));
        assert!((share(left) - 2.0 / 3.0).abs() < 0.02, "{}", share(left));
        assert!((share(front) - 0.5).abs() < 0.02, "{}", share(front));
        assert_eq!(front, head_frame(bird, Some(Head { at: (0.5, 0.42), beak: None }), 1.5));
    }

    /// 鸟连同留白放得下时，舍入误差不能让一侧的留白丢掉。
    /// When the bird and its room fit, rounding must not cost either side its room.
    #[test]
    fn head_frame_keeps_room_despite_rounding() {
        for aspect in [1.5, 2.0 / 3.0, 4.0 / 3.0, 0.75] {
            for i in 1..400 {
                let w = 0.10 + i as f64 * 0.0007;
                let bird = [0.30, 0.45, w, 0.03];
                // 头靠左、朝左，把框往左推 / Head on the left facing left pushes the crop left.
                let head = Some(Head { at: (0.31, 0.46), beak: Some((0.30, 0.46)) });
                let c = head_frame(bird, head, aspect);
                let room = (w * aspect).max(0.03) * DEFAULT_HEAD_ROOM / aspect;
                if w + 2.0 * room <= c[2] + 1e-9 && bird[0] - room >= 0.0 && bird[0] + w + room <= 1.0 {
                    assert!(c[0] <= bird[0] - room + 1e-9, "left room lost: aspect={aspect} w={w} {c:?}");
                    assert!(c[0] + c[2] >= bird[0] + w + room - 1e-9, "right room lost: aspect={aspect} w={w} {c:?}");
                }
            }
        }
    }

    #[test]
    fn head_frame_with_respects_custom_aspect_and_room() {
        let bird = [0.40, 0.35, 0.16, 0.22];
        let head = Some(Head { at: (0.48, 0.38), beak: Some((0.52, 0.38)) });
        for img_aspect in [1.5, 0.667, 1.0, 16.0 / 9.0] {
            for target in [1.0, 4.0 / 5.0, 3.0 / 4.0, 9.0 / 16.0, 16.0 / 9.0, 1.5] {
                let c = head_frame_with(bird, head, img_aspect, Some(target), DEFAULT_HEAD_ROOM);
                assert!(contains([0.0, 0.0, 1.0, 1.0], c), "outside: img={img_aspect} target={target} {c:?}");
                let actual_aspect = (c[2] * img_aspect) / c[3];
                assert!(
                    (actual_aspect - target).abs() < 1e-6,
                    "img={img_aspect} target={target} actual={actual_aspect} crop={c:?}"
                );
            }
        }

        // Tighter room yields a smaller crop box than standard, which is smaller than loose.
        let tight = head_frame_with(bird, head, 1.5, Some(1.0), 0.20);
        let std = head_frame_with(bird, head, 1.5, Some(1.0), 0.35);
        let loose = head_frame_with(bird, head, 1.5, Some(1.0), 0.55);
        assert!(tight[3] < std[3] && std[3] < loose[3], "{tight:?} {std:?} {loose:?}");

        // Wide bird cropped to narrow portrait (9:16): stays centered near head rather than pinning to right edge.
        let wide_bird = [0.05, 0.10, 0.90, 0.70];
        let centered_head = Some(Head { at: (0.50, 0.30), beak: None });
        let portrait = head_frame_with(wide_bird, centered_head, 1.5, Some(9.0 / 16.0), DEFAULT_HEAD_ROOM);
        assert!(contains([0.0, 0.0, 1.0, 1.0], portrait));
        let crop_center_x = portrait[0] + portrait[2] / 2.0;
        assert!((crop_center_x - 0.50).abs() < 0.05, "expected centered near 0.50, got {crop_center_x}");
    }

    /// The same spot of the scene, whichever frame the engine saw and however the user turned it.
    #[test]
    fn shown_frame_mapping() {
        let stored = (8256, 5504);
        let r = [0.1, 0.2, 0.3, 0.4];
        // Detected on the stored frame, file says 6.
        let up = to_shown(r, Some((1024, 682)), stored, 6, 6);
        assert_eq!(up, BirdBox { rect: r, frame: Some((1024, 682)) }.upright(stored, 6));
        let close = |a: Rect, b: Rect| a.iter().zip(b).all(|(a, b)| (a - b).abs() < 1e-9);
        // Detected on the upright frame: unchanged as shown, back to stored when turned to 1.
        assert!(close(to_shown(up, Some((682, 1024)), stored, 6, 6), up));
        assert!(close(to_shown(up, Some((682, 1024)), stored, 6, 1), r));
        let h = Head { at: (0.1, 0.2), beak: Some((0.4, 0.2)) }.to_shown(Some((1024, 682)), stored, 1, 6);
        assert!((h.at.0 - 0.8).abs() < 1e-9 && (h.at.1 - 0.1).abs() < 1e-9, "{h:?}");
    }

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
