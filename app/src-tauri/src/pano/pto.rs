//! Hugin `.pto` project text: read and rewrite image poses, canvas size and
//! proxy→full-size swaps. Pure `&str` functions; the input comes from Hugin
//! tools but is still treated as untrusted (never panics).

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Pose {
    pub yaw: f64,
    pub pitch: f64,
    pub roll: f64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Layout {
    Horizontal,
    Vertical,
    MultiRow,
    Sphere360,
}

pub struct ProxySwap {
    pub path: String,
    pub full_w: u32,
    pub full_h: u32,
    pub proxy_w: u32,
}

// ── helpers ──────────────────────────────────────────────────────────────

fn tokenize(line: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let mut cur = String::new();
    let mut in_quotes = false;
    for ch in line.chars() {
        if ch == '"' {
            in_quotes = !in_quotes;
            cur.push(ch);
        } else if ch == ' ' && !in_quotes {
            tokens.push(std::mem::take(&mut cur));
        } else {
            cur.push(ch);
        }
    }
    tokens.push(cur);
    tokens
}

fn is_field(tok: &str, key: char) -> bool {
    tok.starts_with(key) && tok.len() > 1
}

fn parse_f64_after(tok: &str, key: char) -> Option<f64> {
    // `key` is ASCII, so byte 1 is a char boundary. Reject inf/NaN ("yinf").
    if is_field(tok, key) {
        tok[1..].parse::<f64>().ok().filter(|v| v.is_finite())
    } else {
        None
    }
}

fn parse_u32_after(tok: &str, key: char) -> Option<u32> {
    if is_field(tok, key) {
        tok[1..].parse::<u32>().ok()
    } else {
        None
    }
}

fn parse_i32_after(tok: &str, key: char) -> Option<i32> {
    if is_field(tok, key) {
        tok[1..].parse::<i32>().ok()
    } else {
        None
    }
}

fn wrap180(deg: f64) -> f64 {
    let mut d = deg % 360.0;
    if d > 180.0 {
        d -= 360.0;
    }
    if d < -180.0 {
        d += 360.0;
    }
    d
}

fn median(arr: &[f64]) -> f64 {
    if arr.is_empty() {
        return 0.0;
    }
    let mut s = arr.to_vec();
    s.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let n = s.len();
    if n % 2 == 1 {
        s[n / 2]
    } else {
        (s[n / 2 - 1] + s[n / 2]) / 2.0
    }
}

fn axis(yaw: f64, pitch: f64) -> [f64; 3] {
    let y = yaw.to_radians();
    let p = pitch.to_radians();
    [p.cos() * y.sin(), p.sin(), p.cos() * y.cos()]
}

fn axis_angle(a: &[f64; 3], b: &[f64; 3]) -> f64 {
    let dot = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    let d = dot.clamp(-1.0, 1.0);
    d.acos().to_degrees()
}

/// Rewrites the numeric `y`/`p`/`r` fields of an `i` line with `decimals` places.
fn set_pose(line: &str, yaw: f64, pitch: f64, roll: f64, decimals: usize) -> String {
    let mut tokens = tokenize(line);
    for tok in tokens.iter_mut() {
        if parse_f64_after(tok, 'y').is_some() {
            *tok = format!("y{yaw:.decimals$}");
        } else if parse_f64_after(tok, 'p').is_some() {
            *tok = format!("p{pitch:.decimals$}");
        } else if parse_f64_after(tok, 'r').is_some() {
            *tok = format!("r{roll:.decimals$}");
        }
    }
    tokens.join(" ")
}

// ── public API ───────────────────────────────────────────────────────────

pub fn has_control_points(pto: &str) -> bool {
    pto.lines().any(|l| l.starts_with("c "))
}

/// Mean viewing direction of the frames as (yaw, pitch) in degrees: circular mean
/// for yaw (so -179 and 179 average to 180, not 0), plain mean for pitch.
pub fn mean_direction(pto: &str) -> Option<(f64, f64)> {
    let poses: Vec<Pose> = image_poses(pto).into_iter().flatten().collect();
    if poses.is_empty() {
        return None;
    }
    let n = poses.len() as f64;
    let (s, c) = poses.iter().fold((0.0, 0.0), |(s, c), p| (s + p.yaw.to_radians().sin(), c + p.yaw.to_radians().cos()));
    let yaw = if s.abs() < 1e-9 && c.abs() < 1e-9 { 0.0 } else { s.atan2(c).to_degrees() };
    let pitch = poses.iter().map(|p| p.pitch).sum::<f64>() / n;
    Some((yaw, pitch))
}

pub fn image_poses(pto: &str) -> Vec<Option<Pose>> {
    let mut result = Vec::new();
    for line in pto.lines() {
        if !line.starts_with("i ") {
            continue;
        }
        let mut y: Option<f64> = None;
        let mut p: Option<f64> = None;
        let mut r: Option<f64> = None;
        for tok in tokenize(line) {
            if let Some(v) = parse_f64_after(&tok, 'y') {
                y = Some(v);
            } else if let Some(v) = parse_f64_after(&tok, 'p') {
                p = Some(v);
            } else if let Some(v) = parse_f64_after(&tok, 'r') {
                r = Some(v);
            }
        }
        match (y, p, r) {
            (Some(yv), Some(pv), Some(rv)) => result.push(Some(Pose {
                yaw: yv,
                pitch: pv,
                roll: rv,
            })),
            _ => result.push(None),
        }
    }
    result
}

pub fn detect_layout(pto: &str) -> (Layout, f64, f64) {
    let mut yaws: Vec<f64> = Vec::new();
    let mut pitches: Vec<f64> = Vec::new();
    for line in pto.lines() {
        if !line.starts_with("i ") {
            continue;
        }
        let mut y_val: Option<f64> = None;
        let mut p_val: Option<f64> = None;
        for tok in tokenize(line) {
            if let Some(v) = parse_f64_after(&tok, 'y') {
                y_val = Some(v);
            } else if let Some(v) = parse_f64_after(&tok, 'p') {
                p_val = Some(v);
            }
        }
        if let Some(y) = y_val {
            yaws.push(y);
        }
        if let Some(p) = p_val {
            pitches.push(p);
        }
    }
    if yaws.is_empty() || pitches.is_empty() {
        return (Layout::Horizontal, 0.0, 0.0);
    }
    let yaw_span = yaws.iter().cloned().fold(f64::MIN, f64::max)
        - yaws.iter().cloned().fold(f64::MAX, f64::min);
    let pitch_span = pitches.iter().cloned().fold(f64::MIN, f64::max)
        - pitches.iter().cloned().fold(f64::MAX, f64::min);
    if yaw_span >= 240.0 && pitch_span >= 80.0 {
        (Layout::Sphere360, yaw_span, pitch_span)
    } else if pitch_span > 10.0_f64.max(yaw_span * 1.4) {
        (Layout::Vertical, yaw_span, pitch_span)
    } else if yaw_span > 10.0_f64.max(pitch_span * 1.4) {
        (Layout::Horizontal, yaw_span, pitch_span)
    } else {
        (Layout::MultiRow, yaw_span, pitch_span)
    }
}

pub fn inject_poses(pto: &str, poses: &[Option<Pose>]) -> String {
    let mut lines: Vec<String> = pto.split('\n').map(String::from).collect();
    for (img_idx, line) in lines.iter_mut().filter(|l| l.starts_with("i ")).enumerate() {
        if let Some(Some(pose)) = poses.get(img_idx) {
            *line = set_pose(line, pose.yaw, pose.pitch, pose.roll, 2);
        }
    }
    lines.join("\n")
}

pub fn restore_unreliable_gimbal_frames(
    pto: &str,
    gimbal: &[Option<Pose>],
    max_axis_dev: f64,
    max_roll_dev: f64,
) -> (String, Vec<usize>) {
    let mut lines: Vec<String> = pto.split('\n').map(String::from).collect();

    // 1. Count control points per frame
    let mut cp_counts = vec![0usize; gimbal.len()];
    for line in &lines {
        if !line.starts_with("c ") {
            continue;
        }
        for tok in tokenize(line) {
            if let Some(v) = parse_i32_after(&tok, 'n')
                .or_else(|| parse_i32_after(&tok, 'N'))
                && v >= 0 && (v as usize) < cp_counts.len() {
                    cp_counts[v as usize] += 1;
                }
        }
    }

    // 2. Read optimised poses from i-lines
    #[derive(Clone)]
    struct Posed {
        line_idx: usize,
        img_idx: usize,
        y: f64,
        p: f64,
        r: f64,
    }
    let mut posed: Vec<Posed> = Vec::new();
    let mut img_idx = 0usize;
    for (idx, line) in lines.iter().enumerate() {
        if !line.starts_with("i ") {
            continue;
        }
        let mut oy: Option<f64> = None;
        let mut op: Option<f64> = None;
        let mut oroll: Option<f64> = None;
        for tok in tokenize(line) {
            if let Some(v) = parse_f64_after(&tok, 'y') {
                oy = Some(v);
            } else if let Some(v) = parse_f64_after(&tok, 'p') {
                op = Some(v);
            } else if let Some(v) = parse_f64_after(&tok, 'r') {
                oroll = Some(v);
            }
        }
        if img_idx < gimbal.len()
            && let (Some(_), Some(oyv), Some(opv), Some(rov)) =
                (gimbal[img_idx], oy, op, oroll)
            {
                posed.push(Posed {
                    line_idx: idx,
                    img_idx,
                    y: oyv,
                    p: opv,
                    r: rov,
                });
            }
        img_idx += 1;
    }

    // 3. Compute offsets (median deviation)
    fn offsets(items: &[Posed], gimbal: &[Option<Pose>]) -> (f64, f64, f64) {
        let mut dy: Vec<f64> = Vec::new();
        let mut dp: Vec<f64> = Vec::new();
        let mut dr: Vec<f64> = Vec::new();
        for it in items {
            let raw = match gimbal.get(it.img_idx).and_then(|g| *g) {
                Some(r) => r,
                None => continue,
            };
            if raw.pitch.abs() < 75.0 {
                dy.push(wrap180(it.y - raw.yaw));
            }
            dp.push(it.p - raw.pitch);
            dr.push(wrap180(it.r - raw.roll));
        }
        (median(&dy), median(&dp), median(&dr))
    }

    fn expected_pose(
        img: usize,
        off: (f64, f64, f64),
        gimbal: &[Option<Pose>],
    ) -> (f64, f64, f64) {
        let raw = gimbal
            .get(img)
            .and_then(|g| *g)
            .unwrap_or(Pose {
                yaw: 0.0,
                pitch: 0.0,
                roll: 0.0,
            });
        (
            wrap180(raw.yaw + off.0),
            (raw.pitch + off.1).clamp(-90.0, 90.0),
            wrap180(raw.roll + off.2),
        )
    }

    fn is_outlier(
        it: &Posed,
        off: (f64, f64, f64),
        gimbal: &[Option<Pose>],
        max_axis: f64,
        max_roll: f64,
    ) -> bool {
        let e = expected_pose(it.img_idx, off, gimbal);
        let a = axis(it.y, it.p);
        let b = axis(e.0, e.1);
        axis_angle(&a, &b) > max_axis || wrap180(it.r - e.2).abs() > max_roll
    }

    let connected_owned: Vec<Posed> = posed
        .iter()
        .filter(|it| cp_counts[it.img_idx] > 0)
        .cloned()
        .collect();
    let mut off = offsets(&connected_owned, gimbal);
    let inliers: Vec<Posed> = connected_owned
        .iter()
        .filter(|it| !is_outlier(it, off, gimbal, max_axis_dev, max_roll_dev))
        .cloned()
        .collect();
    if !inliers.is_empty() {
        off = offsets(&inliers, gimbal);
    }

    // 4. Restore frames with no control points or that are outliers
    let mut restored: Vec<usize> = Vec::new();
    for it in &posed {
        if cp_counts[it.img_idx] == 0 || is_outlier(it, off, gimbal, max_axis_dev, max_roll_dev) {
            let e = expected_pose(it.img_idx, off, gimbal);
            lines[it.line_idx] = set_pose(&lines[it.line_idx], e.0, e.1, e.2, 3);
            restored.push(it.img_idx);
        }
    }

    (lines.join("\n"), restored)
}

pub fn canvas_size(pto: &str) -> Option<(u32, u32)> {
    for line in pto.lines() {
        if !line.starts_with("p ") {
            continue;
        }
        let mut w = 0u32;
        let mut h = 0u32;
        for tok in tokenize(line) {
            if let Some(v) = parse_u32_after(&tok, 'w') {
                w = v;
            } else if let Some(v) = parse_u32_after(&tok, 'h') {
                h = v;
            }
        }
        if w >= 16 && h >= 16 {
            return Some((w, h));
        }
    }
    None
}

pub fn clamp_canvas(pto: &str, max_long: u32) -> Option<(String, u32, u32)> {
    let mut lines: Vec<String> = pto.split('\n').map(String::from).collect();
    // Only the first `p` line counts (there is one per project).
    let line = lines.iter_mut().find(|l| l.starts_with("p "))?;
    let mut tokens = tokenize(line);
    let mut w = None;
    let mut h = None;
    for (ti, tok) in tokens.iter().enumerate() {
        if let Some(v) = parse_u32_after(tok, 'w') {
            w = Some((ti, v));
        } else if let Some(v) = parse_u32_after(tok, 'h') {
            h = Some((ti, v));
        }
    }
    let ((wi, w_val), (hi, h_val)) = (w?, h?);
    let longest = w_val.max(h_val);
    if longest <= max_long || w_val == 0 || h_val == 0 {
        return None;
    }
    let scale = max_long as f64 / longest as f64;
    let scaled = |v: u32| (v as f64 * scale).round() as u32;
    let (new_w, new_h) = (scaled(w_val).max(64), scaled(h_val).max(64));
    tokens[wi] = format!("w{new_w}");
    tokens[hi] = format!("h{new_h}");
    // Crop `S<left>,<right>,<top>,<bottom>` is in canvas pixels: scale it too.
    if let Some(tok) = tokens.iter_mut().find(|t| t.starts_with('S') && t.len() > 1) {
        let vals: Option<Vec<u32>> = tok[1..].split(',').map(|v| v.parse().ok()).collect();
        if let Some([l, r, t, b]) = vals.as_deref() {
            *tok = format!("S{},{},{},{}", scaled(*l), scaled(*r), scaled(*t), scaled(*b));
        }
    }
    *line = tokens.join(" ");
    Some((lines.join("\n"), longest, new_w.max(new_h)))
}

pub fn upgrade_from_proxies(pto: &str, swaps: &[ProxySwap]) -> String {
    let mut lines: Vec<String> = pto.split('\n').map(String::from).collect();
    for (line, swap) in lines.iter_mut().filter(|l| l.starts_with("i ")).zip(swaps) {
        let scale = swap.full_w as f64 / swap.proxy_w.max(1) as f64;
        let mut tokens = tokenize(line);
        for tok in tokens.iter_mut() {
            if tok.starts_with("n\"") {
                *tok = format!("n\"{}\"", swap.path);
            } else if parse_u32_after(tok, 'w').is_some() {
                *tok = format!("w{}", swap.full_w);
            } else if parse_u32_after(tok, 'h').is_some() {
                *tok = format!("h{}", swap.full_h);
            } else if let Some(v) = parse_f64_after(tok, 'd') {
                *tok = format!("d{:.4}", v * scale);
            } else if let Some(v) = parse_f64_after(tok, 'e') {
                *tok = format!("e{:.4}", v * scale);
            }
        }
        *line = tokens.join(" ");
    }
    lines.join("\n")
}

// ── tests ────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;

    const PTO: &str = include_str!("testdata/three_frames.pto");

    const EPS: f64 = 1e-6;

    fn approx_eq(a: f64, b: f64) -> bool {
        (a - b).abs() < EPS
    }

    #[test]
    fn has_cp_true_on_fixture() {
        assert!(has_control_points(PTO));
    }

    #[test]
    fn has_cp_false_without_c_lines() {
        let stripped: String = PTO
            .lines()
            .filter(|l| !l.starts_with("c "))
            .map(|l| format!("{l}\n"))
            .collect();
        assert!(!has_control_points(&stripped));
    }

    #[test]
    fn poses_from_fixture() {
        let poses = image_poses(PTO);
        assert_eq!(poses.len(), 3);
        let p2 = poses[2].unwrap();
        assert!(approx_eq(p2.yaw, 12.3494891621497));
        let p0 = poses[0].unwrap();
        assert!(approx_eq(p0.pitch, -0.0561075712514793));
    }

    #[test]
    fn layout_horizontal_on_fixture() {
        let (layout, yaw_span, _pitch_span) = detect_layout(PTO);
        assert_eq!(layout, Layout::Horizontal);
        assert!((yaw_span - 23.349).abs() < 1e-3);
    }

    #[test]
    fn layout_rules() {
        // Sphere360: yaw {0,150,300}, pitch {-45,0,45}
        let sphere = "i y0 p-45 r0\ni y150 p0 r0\ni y300 p45 r0\n";
        let (l, _, _) = detect_layout(sphere);
        assert_eq!(l, Layout::Sphere360);

        // Vertical: yaw 0, pitch {-40,0,40}
        let vert = "i y0 p-40 r0\ni y0 p0 r0\ni y0 p40 r0\n";
        let (l, _, _) = detect_layout(vert);
        assert_eq!(l, Layout::Vertical);

        // Horizontal: yaw {0,30,60}, pitch 0
        let horiz = "i y0 p0 r0\ni y30 p0 r0\ni y60 p0 r0\n";
        let (l, _, _) = detect_layout(horiz);
        assert_eq!(l, Layout::Horizontal);

        // MultiRow: yaw {0,25,50}, pitch {-20,0,20}
        // yaw_span=50, pitch_span=40; 50 > max(10, 40*1.4=56)? No → MultiRow
        let multi = "i y0 p-20 r0\ni y25 p0 r0\ni y50 p20 r0\n";
        let (l, _, _) = detect_layout(multi);
        assert_eq!(l, Layout::MultiRow);
    }

    #[test]
    fn inject_then_read_roundtrip() {
        let poses = [
            Some(Pose {
                yaw: 10.0,
                pitch: -5.0,
                roll: 1.5,
            }),
            None,
            Some(Pose {
                yaw: 20.0,
                pitch: -3.0,
                roll: 0.5,
            }),
        ];
        let injected = inject_poses(PTO, &poses);

        // Frame 2 (index 1) should be unchanged
        let poses_after = image_poses(&injected);
        assert_eq!(poses_after[1], image_poses(PTO)[1]);

        // c-line count unchanged
        let c_before = PTO.lines().filter(|l| l.starts_with("c ")).count();
        let c_after = injected.lines().filter(|l| l.starts_with("c ")).count();
        assert_eq!(c_before, c_after);
    }

    #[test]
    fn backrefs_untouched() {
        let swaps = [ProxySwap {
            path: "/x/full 0.tif".to_string(),
            full_w: 2800,
            full_h: 4000,
            proxy_w: 700,
        }];
        let result = upgrade_from_proxies(PTO, &swaps);
        let i_lines: Vec<&str> = result.lines().filter(|l| l.starts_with("i ")).collect();

        // Lines 2 and 3 still contain back-references d=0 and v=0
        assert!(i_lines[1].contains("d=0"));
        assert!(i_lines[1].contains("v=0"));
        assert!(i_lines[2].contains("d=0"));
        assert!(i_lines[2].contains("v=0"));

        // Line 1: d0 → d0.0000 (0 × 4)
        assert!(i_lines[0].contains("d0.0000"));
    }

    #[test]
    fn upgrade_scales_and_renames() {
        let swaps = [ProxySwap {
            path: "/x/full 0.tif".to_string(),
            full_w: 2800,
            full_h: 4000,
            proxy_w: 700,
        }];
        let result = upgrade_from_proxies(PTO, &swaps);
        let i_lines: Vec<&str> = result.lines().filter(|l| l.starts_with("i ")).collect();

        assert!(i_lines[0].contains("w2800"));
        assert!(i_lines[0].contains("h4000"));
        assert!(i_lines[0].contains("n\"/x/full 0.tif\""));
    }

    #[test]
    fn paths_with_spaces_survive() {
        let pto_with_spaces = "i w700 h1000 f0 v40 y-11 p-0.056 r0.07 n\"/Volumes/NAS/My Photos/y12 p3.tif\"\n";
        let poses = [Some(Pose {
            yaw: 42.0,
            pitch: -1.0,
            roll: 0.5,
        })];
        let result = inject_poses(pto_with_spaces, &poses);
        let i_line = result.lines().find(|l| l.starts_with("i ")).unwrap();

        // Path preserved exactly
        assert!(i_line.contains("n\"/Volumes/NAS/My Photos/y12 p3.tif\""));
        // y field was changed to the injected value
        assert!(i_line.contains("y42.00"));
    }

    #[test]
    fn canvas_and_clamp() {
        assert_eq!(canvas_size(PTO), Some((1272, 1205)));

        let clamped = clamp_canvas(PTO, 636);
        assert!(clamped.is_some());
        let (new_text, orig_long, new_long) = clamped.unwrap();
        assert_eq!(orig_long, 1272);
        assert_eq!(new_long, 636);
        assert_eq!(canvas_size(&new_text), Some((636, 603)));

        assert!(clamp_canvas(PTO, 5000).is_none());
    }

    #[test]
    fn restore_puts_disconnected_frame_back() {
        // Remove all c-lines that mention n2 or N2
        let modified: String = PTO
            .lines()
            .filter(|l| {
                if l.starts_with("c ") {
                    let tokens = tokenize(l);
                    !tokens.iter().any(|t| {
                        parse_i32_after(t, 'n') == Some(2) || parse_i32_after(t, 'N') == Some(2)
                    })
                } else {
                    true
                }
            })
            .map(|l| format!("{l}\n"))
            .collect();

        let current_poses = image_poses(&modified);
        let mut gimbal: Vec<Option<Pose>> = current_poses.clone();

        // Modify frame 3 (index 2) gimbal yaw by −20
        if let Some(Some(p)) = gimbal.get_mut(2) {
            p.yaw -= 20.0;
        }

        let (restored_text, restored) =
            restore_unreliable_gimbal_frames(&modified, &gimbal, 3.0, 4.0);
        assert_eq!(restored, vec![2]);

        // The new yaw of frame 3 should be ≈ original − 20 (median offset ≈ 0)
        let new_poses = image_poses(&restored_text);
        let orig_yaw = current_poses[2].unwrap().yaw;
        let new_yaw = new_poses[2].unwrap().yaw;
        assert!((new_yaw - (orig_yaw - 20.0)).abs() < 1e-3, "{new_yaw} vs {}", orig_yaw - 20.0);
    }

    #[test]
    fn restore_keeps_connected_inliers() {
        let current_poses = image_poses(PTO);
        let (restored_text, restored) =
            restore_unreliable_gimbal_frames(PTO, &current_poses, 3.0, 4.0);
        assert!(restored.is_empty());
        assert_eq!(restored_text, PTO);
    }

    #[test]
    fn garbage_never_panics() {
        // Pseudo-random bytes (xorshift), lossily decoded: multibyte chars and quotes included.
        let mut x: u32 = 0x9e37_79b9;
        let bytes: Vec<u8> = (0..4096)
            .map(|_| {
                x ^= x << 13;
                x ^= x >> 17;
                x ^= x << 5;
                (x & 0xff) as u8
            })
            .collect();
        let random = String::from_utf8_lossy(&bytes).into_owned();
        let inputs: Vec<&str> = vec![
            "",
            "i ",
            "p w h",
            "i n\"unterminated",
            "c n999 N-1",
            "i yinf pnan r-inf w0 h0 dNaN",
            "p w4294967295 h1 S0,1,2,3",
            "i y1 p2 r3 n\"é ü y9\" d=0 e1e308",
            "c n0 N0\ni y1 p1 r1\ni y500 p-500 r9999",
            &random,
        ];
        let poses = [Some(Pose { yaw: 1.0, pitch: 2.0, roll: 3.0 }); 3];
        let swaps = [ProxySwap { path: "/a b/c.tif".into(), full_w: 8000, full_h: 6000, proxy_w: 0 }];
        for input in &inputs {
            let _ = has_control_points(input);
            let _ = image_poses(input);
            let _ = detect_layout(input);
            let _ = inject_poses(input, &poses);
            let _ = restore_unreliable_gimbal_frames(input, &poses, 3.0, 4.0);
            let _ = canvas_size(input);
            let _ = clamp_canvas(input, 1);
            let _ = upgrade_from_proxies(input, &swaps);
        }
    }

    #[test]
    fn clamp_scales_crop_without_inflating_it() {
        let pto = "p f2 w2000 h1000 v360 S0,2000,100,900 n\"TIFF_m\"\n";
        let (text, orig, new) = clamp_canvas(pto, 1000).unwrap();
        assert_eq!((orig, new), (2000, 1000));
        assert!(text.contains("w1000 h500"));
        assert!(text.contains("S0,1000,50,450"), "{text}");
    }

    #[test]
    fn mean_direction_wraps_yaw_and_averages_pitch() {
        let pto = "i w10 h10 f0 v50 r0 p-31.5 y-125.2 n\"a\"\ni w10 h10 f0 v=0 r0 p-60 y-125.2 n\"b\"\ni w10 h10 f0 v=0 r0 p-88.5 y-125.2 n\"c\"\n";
        let (y, p) = mean_direction(pto).unwrap();
        assert!((y + 125.2).abs() < 1e-6 && (p + 60.0).abs() < 1e-6);
        let wrap = "i w1 h1 f0 v50 r0 p0 y179 n\"a\"\ni w1 h1 f0 v50 r0 p0 y-179 n\"b\"\n";
        assert!((mean_direction(wrap).unwrap().0.abs() - 180.0).abs() < 1e-6);
        assert_eq!(mean_direction("p f0 w1 h1 v50\n"), None);
    }
}
