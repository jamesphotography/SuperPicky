//! 快速导出时把相机对焦框画进照片（issue #190），画法与 `src/FocusOverlay.tsx` 一致。
//! Burns the camera's focus boxes into exported photos, mirroring `src/FocusOverlay.tsx`.

use crate::focus::{BoxKind, FocusBox};
use crate::quick_export::{CropSpec, inscribed_scale};

/// 把显示坐标系（整张照片，归一化）里的框换算到裁剪、拉直后的输出画面。
/// 拉直是 `crop_and_straighten_rgb` 采样公式的反向。
/// Maps a box from the whole photo (normalized) into the cropped and straightened output,
/// inverting the sampling in `crop_and_straighten_rgb`.
pub(crate) fn map_box(b: &FocusBox, sw: u32, sh: u32, crop: Option<CropSpec>) -> FocusBox {
    let Some(c) = crop else { return b.clone() };
    let x = c.x.clamp(0.0, 0.99);
    let y = c.y.clamp(0.0, 0.99);
    let cw = c.w.clamp(0.01, 1.0 - x);
    let ch = c.h.clamp(0.01, 1.0 - y);
    let angle = c.angle_deg.clamp(-15.0, 15.0);
    let (fw, fh) = (f64::from(sw), f64::from(sh));
    // 拉直时画面先收进内接矩形，裁剪比例相对它计算
    // Straightening first shrinks to the inscribed rectangle; crop fractions refer to it
    let (k, angle) = if angle.abs() < 0.05 { (1.0, 0.0) } else { (inscribed_scale(fw, fh, angle), angle) };
    let (safe_w, safe_h) = (fw * k, fh * k);
    let (sin, cos) = angle.to_radians().sin_cos();
    let (dx, dy) = ((b.x - 0.5) * fw, (b.y - 0.5) * fh);
    let (rx, ry) = (dx * cos - dy * sin, dx * sin + dy * cos);
    FocusBox {
        x: ((rx + safe_w * 0.5) / safe_w - x) / cw,
        y: ((ry + safe_h * 0.5) / safe_h - y) / ch,
        w: b.w * fw / (cw * safe_w),
        h: b.h * fh / (ch * safe_h),
        kind: b.kind.clone(),
        focused: b.focused,
    }
}

#[cfg(feature = "culling")]
/// 把显示坐标系（整张照片，归一化）里的对焦框线性映射到动图裁剪框 `rect = [x, y, w, h]`。
/// 允许 `x`/`y` 为负或 `x + w > 1`（裁剪框超出原图、框外填黑的场景），不做 clamp。
/// Linearly maps a whole-photo normalized focus box into an animation crop `rect = [x, y, w, h]`.
/// Does not clamp `x`/`y`, preserving exact alignment when the crop extends past the image (black border).
pub(crate) fn map_box_rect(b: &FocusBox, rect: [f64; 4]) -> FocusBox {
    let [rx, ry, rw, rh] = rect;
    let rw = rw.max(1e-6);
    let rh = rh.max(1e-6);
    FocusBox {
        x: (b.x - rx) / rw,
        y: (b.y - ry) / rh,
        w: b.w / rw,
        h: b.h / rh,
        kind: b.kind.clone(),
        focused: b.focused,
    }
}

const BLACK: [u8; 3] = [0, 0, 0];
const WHITE: [u8; 3] = [255, 255, 255];
/// 与 `src/styles.css` 的 success / warning / info 相同 / same as the theme colours
const SUCCESS: [u8; 3] = [0x4a, 0xde, 0x80];
const WARNING: [u8; 3] = [0xfc, 0xd3, 0x4d];
const INFO: [u8; 3] = [0x7d, 0xd3, 0xfc];

type Segment = (f64, f64, f64, f64);

/// 一层笔画：先记下每个像素被盖住的比例（抗锯齿），再一次性混色，转角处不会叠深
/// One layer of strokes: record per-pixel coverage (anti-aliasing), then blend once, so
/// overlapping segments never darken the corners.
struct Layer {
    x0: usize,
    y0: usize,
    w: usize,
    cover: Vec<f32>,
}

impl Layer {
    fn new((x0, y0, x1, y1): (usize, usize, usize, usize)) -> Self {
        let w = x1 - x0;
        Self { x0, y0, w, cover: vec![0.0; w * (y1 - y0)] }
    }

    fn rect(&mut self, ax: f64, ay: f64, bx: f64, by: f64) {
        let h = self.cover.len().checked_div(self.w).unwrap_or(0);
        let span = |a: f64, b: f64, origin: usize, len: usize| {
            let lo = (a.floor().max(origin as f64)) as usize;
            let hi = (b.ceil().min((origin + len) as f64)).max(0.0) as usize;
            lo..hi
        };
        let part = |a: f64, b: f64, p: usize| (b.min(p as f64 + 1.0) - a.max(p as f64)).max(0.0);
        for y in span(ay, by, self.y0, h) {
            for x in span(ax, bx, self.x0, self.w) {
                let c = (part(ax, bx, x) * part(ay, by, y)) as f32;
                let at = &mut self.cover[(y - self.y0) * self.w + (x - self.x0)];
                *at = at.max(c);
            }
        }
    }

    /// 画水平或垂直线段（框的每条边都是），`dash` 为（实段, 空段）
    /// Strokes axis-aligned segments (every edge here is one); `dash` is (on, off)
    fn stroke(&mut self, segs: &[Segment], width: f64, dash: Option<(f64, f64)>) {
        let r = width * 0.5;
        // 只走画面里的那一段，框在画面外很远时也不空转 / bounded even for far-off boxes
        let max_len = ((self.x0 + self.w) as f64 + (self.y0 + self.cover.len()) as f64) * 2.0;
        for &(ax, ay, bx, by) in segs {
            let len = (bx - ax).abs() + (by - ay).abs();
            if len <= 0.0 {
                continue;
            }
            let (ux, uy) = ((bx - ax) / len, (by - ay) / len);
            let (on, off) = dash.unwrap_or((len, 0.0));
            let mut at = 0.0;
            while at < len.min(max_len) {
                let to = (at + on).min(len);
                let (px, py, qx, qy) = (ax + ux * at, ay + uy * at, ax + ux * to, ay + uy * to);
                self.rect(px.min(qx) - r, py.min(qy) - r, px.max(qx) + r, py.max(qy) + r);
                at += on + off;
            }
        }
    }

    fn blend(&self, rgb: &mut [u8], img_w: usize, color: [u8; 3], alpha: f32) {
        for (i, &c) in self.cover.iter().enumerate() {
            if c <= 0.0 {
                continue;
            }
            let at = ((self.y0 + i / self.w) * img_w + self.x0 + i % self.w) * 3;
            let a = c * alpha;
            for (px, col) in rgb[at..at + 3].iter_mut().zip(color) {
                *px = (f32::from(*px) * (1.0 - a) + f32::from(col) * a).round() as u8;
            }
        }
    }

    #[cfg(feature = "culling")]
    /// 按 Porter-Duff source-over 将笔画混入透明 RGBA 缓冲区（straight alpha）。
    /// Blends the stroke layer onto a straight-alpha RGBA buffer using Porter-Duff source-over.
    fn blend_rgba(&self, rgba: &mut [u8], img_w: usize, color: [u8; 3], alpha: f32) {
        for (i, &c) in self.cover.iter().enumerate() {
            if c <= 0.0 {
                continue;
            }
            let sa = (c * alpha).clamp(0.0, 1.0);
            if sa <= 0.0 {
                continue;
            }
            let at = ((self.y0 + i / self.w) * img_w + self.x0 + i % self.w) * 4;
            let da = f32::from(rgba[at + 3]) / 255.0;
            let out_a = sa + da * (1.0 - sa);
            if out_a <= 0.0 {
                continue;
            }
            for (px, col) in rgba[at..at + 3].iter_mut().zip(color) {
                let premul = f32::from(col) * sa + f32::from(*px) * da * (1.0 - sa);
                *px = (premul / out_a).round().clamp(0.0, 255.0) as u8;
            }
            rgba[at + 3] = (out_a * 255.0).round().clamp(0.0, 255.0) as u8;
        }
    }
}

/// 内部共用画法，RGB 与 RGBA 叠加层共用同一套几何、颜色与阴影参数。
/// Shared core renderer so RGB exports and RGBA overlays share identical geometry, colours and shadows.
fn draw_focus_with<F>(w: u32, h: u32, boxes: &[FocusBox], mut blend: F)
where
    F: FnMut(&Layer, [u8; 3], f32),
{
    let long = f64::from(w.max(h));
    let line = (long / 1600.0).max(1.0);
    for b in boxes {
        let bw = if b.w > 0.0 { (b.w * f64::from(w)).max(long * 0.012) } else { long * 0.03 };
        let bh = if b.h > 0.0 { (b.h * f64::from(h)).max(long * 0.012) } else { long * 0.03 };
        // 中心线落在像素中央，直线才清晰 / centre lines on pixel centres keep straight edges crisp
        let snap = |v: f64| v.floor() + 0.5;
        let (cx, cy) = (b.x * f64::from(w), b.y * f64::from(h));
        let (x0, y0) = (snap(cx - bw / 2.0), snap(cy - bh / 2.0));
        let (x1, y1) = (snap(cx + bw / 2.0), snap(cy + bh / 2.0));
        let (cx, cy) = (snap(cx), snap(cy));

        let pad = line * 3.0;
        let clip = |v: f64, max: u32| v.clamp(0.0, f64::from(max)) as usize;
        let bounds = (
            clip((x0.min(cx - line * 6.0) - pad).floor(), w),
            clip((y0.min(cy - line * 6.0) - pad).floor(), h),
            clip((x1.max(cx + line * 6.0) + pad).ceil(), w),
            clip((y1.max(cy + line * 6.0) + pad).ceil(), h),
        );
        if bounds.0 >= bounds.2 || bounds.1 >= bounds.3 {
            continue;
        }

        let eye = b.kind == BoxKind::Eye;
        let subject = b.kind == BoxKind::Subject;
        let color = match () {
            () if subject => WHITE,
            () if eye => INFO,
            () if b.focused => SUCCESS,
            () => WARNING,
        };
        let dash = (subject || (!eye && !b.focused)).then_some((line * 4.0, line * 3.0));

        let segs: Vec<Segment> = if subject {
            vec![(x0, y0, x1, y0), (x1, y0, x1, y1), (x1, y1, x0, y1), (x0, y1, x0, y0)]
        } else {
            let ax = (bw * 0.2).max(line * 4.0);
            let ay = (bh * 0.2).max(line * 4.0);
            vec![
                (x0, y0, x0, y0 + ay), (x0, y0, x0 + ax, y0),
                (x1, y0, x1 - ax, y0), (x1, y0, x1, y0 + ay),
                (x1, y1, x1, y1 - ay), (x1, y1, x1 - ax, y1),
                (x0, y1, x0 + ax, y1), (x0, y1, x0, y1 - ay),
            ]
        };
        let cross: Vec<Segment> = if eye || subject {
            Vec::new()
        } else {
            let (gap, tick) = (line * 2.5, line * 5.0);
            vec![
                (cx - tick, cy, cx - gap, cy), (cx + gap, cy, cx + tick, cy),
                (cx, cy - tick, cx, cy - gap), (cx, cy + gap, cx, cy + tick),
            ]
        };

        // 两层半透明黑叠成柔和的阴影，再画彩色细线
        // Two translucent black layers make a soft shadow, then the thin coloured line
        for (width, paint, alpha) in [(3.2, BLACK, 0.10), (2.0, BLACK, 0.22), (1.0, color, 1.0)] {
            let mut layer = Layer::new(bounds);
            layer.stroke(&segs, line * width, dash);
            layer.stroke(&cross, line * width, None);
            blend(&layer, paint, alpha);
        }
    }
}

/// 在 RGB 缓冲区上画出所有对焦框：细线、短角、淡阴影，观感同看图界面缩小后的框。
/// 线宽为长边的 1/1600（至少 1px）。对话框预览 `ExportFocusOverlay.tsx` 用同一套数值。
/// Draws every box with thin lines, short corners and a faint shadow, the look of the
/// scaled-down viewer overlay. Lines are 1/1600 of the long edge (1px at least). The dialog
/// preview `ExportFocusOverlay.tsx` uses the same numbers.
pub(crate) fn draw_focus(rgb: &mut [u8], w: u32, h: u32, boxes: &[FocusBox]) {
    if w == 0 || h == 0 || rgb.len() < w as usize * h as usize * 3 {
        return;
    }
    draw_focus_with(w, h, boxes, |layer, paint, alpha| layer.blend(rgb, w as usize, paint, alpha));
}

/// 在透明 RGBA 缓冲区上画出所有对焦框（用于动图透明叠加层），画法与 `draw_focus` 完全一致。
/// Draws every focus box onto a transparent RGBA buffer (for animation overlays) with the exact same style as `draw_focus`.
#[cfg(feature = "culling")]
pub(crate) fn draw_focus_rgba(rgba: &mut [u8], w: u32, h: u32, boxes: &[FocusBox]) {
    if w == 0 || h == 0 || rgba.len() < w as usize * h as usize * 4 {
        return;
    }
    draw_focus_with(w, h, boxes, |layer, paint, alpha| layer.blend_rgba(rgba, w as usize, paint, alpha));
}

#[cfg(test)]
mod tests {
    use super::*;

    fn focus(x: f64, y: f64, w: f64, h: f64, focused: bool) -> FocusBox {
        FocusBox { x, y, w, h, kind: BoxKind::Focus, focused }
    }

    fn crop(x: f64, y: f64, w: f64, h: f64, angle_deg: f64) -> Option<CropSpec> {
        Some(CropSpec { x, y, w, h, angle_deg })
    }

    fn near(a: f64, b: f64) {
        assert!((a - b).abs() < 1e-6, "{a} != {b}");
    }

    fn pixel(rgb: &[u8], w: u32, x: u32, y: u32) -> [u8; 3] {
        let i = ((y * w + x) * 3) as usize;
        [rgb[i], rgb[i + 1], rgb[i + 2]]
    }

    #[test]
    fn box_follows_crop() {
        let b = map_box(&focus(0.5, 0.5, 0.1, 0.2, true), 6000, 4000, crop(0.25, 0.25, 0.5, 0.5, 0.0));
        near(b.x, 0.5);
        near(b.y, 0.5);
        near(b.w, 0.2);
        near(b.h, 0.4);
    }

    #[test]
    fn straighten_keeps_centre_and_turns_clockwise() {
        let whole = |a| crop(0.0, 0.0, 1.0, 1.0, a);
        let c = map_box(&focus(0.5, 0.5, 0.0, 0.0, true), 6000, 4000, whole(10.0));
        near(c.x, 0.5);
        near(c.y, 0.5);
        // 顺时针旋转后，中心右侧的点往下走 / a point right of centre moves down
        let r = map_box(&focus(0.7, 0.5, 0.0, 0.0, true), 6000, 4000, whole(10.0));
        assert!(r.y > 0.5 && r.x > 0.7, "{r:?}");
    }

    #[test]
    fn focused_is_green_and_missed_is_yellow() {
        for (focused, want) in [(true, [0x4a, 0xde, 0x80]), (false, [0xfc, 0xd3, 0x4d])] {
            let mut rgb = vec![128u8; 400 * 300 * 3];
            draw_focus(&mut rgb, 400, 300, &[focus(0.5, 0.5, 0.5, 0.5, focused)]);
            // 左上角括号的拐点在 (100, 75) / the top-left bracket corner
            assert_eq!(pixel(&rgb, 400, 100, 75), want);
            // 中心留空，焦点像素不被遮住 / the focus pixel itself stays visible
            assert_eq!(pixel(&rgb, 400, 200, 150), [128; 3]);
        }
    }

    #[test]
    fn boxes_outside_the_picture_are_clipped_not_fatal() {
        let mut rgb = vec![128u8; 40 * 30 * 3];
        draw_focus(&mut rgb, 40, 30, &[focus(3.0, -2.0, 0.2, 0.2, true)]);
        assert!(rgb.iter().all(|&v| v == 128));
        draw_focus(&mut rgb, 40, 30, &[focus(0.0, 0.0, 0.0, 0.0, true)]);
        assert!(rgb.iter().any(|&v| v != 128));
    }

    /// 细线、淡阴影、抗锯齿：照看图界面缩小后的观感
    /// Thin lines, faint shadow, anti-aliased: the look of the scaled-down viewer overlay
    #[test]
    fn lines_are_thin_soft_and_anti_aliased() {
        let (w, h, bg) = (2048u32, 1365u32, 128u8);
        let mut rgb = vec![bg; (w * h * 3) as usize];
        draw_focus(&mut rgb, w, h, &[focus(0.5, 0.5, 0.1, 0.1, true)]);
        // 横穿左上角的竖边 / a cut across the top-left vertical arm (x = 921.6)
        let cut: Vec<[u8; 3]> = (912..932).map(|x| pixel(&rgb, w, x, 620)).collect();
        let solid = cut.iter().filter(|p| p[1] > 200).count();
        assert!((1..=2).contains(&solid), "{cut:?}");
        assert!(cut.iter().any(|p| *p != [bg; 3] && p[1] <= 200), "no soft edge: {cut:?}");
        assert!(rgb.iter().all(|&v| v >= 60), "shadow too dark");
        // 角很短：上边中段是空的 / short corners: the middle of an edge is empty
        assert_eq!(pixel(&rgb, w, 970, 614), [bg; 3]);
        assert_eq!(pixel(&rgb, w, 1077, 614), [bg; 3]);
    }

    #[cfg(feature = "culling")]
    #[test]
    fn map_box_rect_allows_negative_crop_origin_for_black_borders() {
        let b = map_box_rect(&focus(0.15, 0.45, 0.1, 0.05, true), [-0.1, 0.2, 0.5, 0.5]);
        near(b.x, 0.5);
        near(b.y, 0.5);
        near(b.w, 0.2);
        near(b.h, 0.1);
    }

    #[cfg(feature = "culling")]
    #[test]
    fn draw_focus_rgba_keeps_background_transparent_and_draws_solid_green() {
        let mut rgba = vec![0u8; 400 * 300 * 4];
        draw_focus_rgba(&mut rgba, 400, 300, &[focus(0.5, 0.5, 0.5, 0.5, true)]);
        let at = |x: u32, y: u32| {
            let i = ((y * 400 + x) * 4) as usize;
            [rgba[i], rgba[i + 1], rgba[i + 2], rgba[i + 3]]
        };
        assert_eq!(at(100, 75), [0x4a, 0xde, 0x80, 255]);
        assert_eq!(at(200, 150), [0, 0, 0, 0]);
        assert_eq!(at(0, 0), [0, 0, 0, 0]);
    }
}
