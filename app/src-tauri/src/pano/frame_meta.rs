use std::fs::File;
use std::io::Read;
use std::path::Path;

use crate::pano::pto::Pose;

/// Metadata extracted from a single panorama frame.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct FrameMeta {
    pub focal_35mm: Option<f64>,
    pub focal_mm: Option<f64>,
    pub make_model: String,
    pub gimbal: Option<Pose>,
}

/// Compute the horizontal field-of-view in degrees.
///
/// Uses the 35 mm-equivalent focal length when available (≥ 8 mm),
/// otherwise falls back to a heuristic based on actual focal length
/// and camera make/model (ported from PhotoPicky `estimatedHFOV`).
/// Result is clamped to [8, 145].
pub fn hfov_deg(m: &FrameMeta) -> f64 {
    if let Some(f35) = m.focal_35mm
        && f35 >= 8.0 && f35.is_finite() {
            let rad = 2.0 * (36.0 / (2.0 * f35)).atan();
            return clamp_hfov(rad.to_degrees());
        }

    let fl = match m.focal_mm {
        Some(f) if f > 1.0 && f.is_finite() => f,
        _ => return 55.0,
    };

    let model_upper = m.make_model.to_uppercase();

    let effective_fl = if fl < 12.0 && model_upper.contains("L3D") {
        28.0
    } else if fl < 12.0
        && (model_upper.contains("DJI")
            || model_upper.contains("FC")
            || model_upper.contains("L2D")
            || model_upper.contains("HASSELBLAD"))
    {
        24.0
    } else {
        fl
    };

    let rad = 2.0 * (36.0 / (2.0 * effective_fl)).atan();
    clamp_hfov(rad.to_degrees())
}

fn clamp_hfov(deg: f64) -> f64 {
    deg.clamp(8.0, 145.0)
}

/// Parse gimbal yaw/pitch/roll from an XMP metadata string.
///
/// Recognises both attribute form (`drone-dji:GimbalYawDegree="-12.3"`)
/// and element form (`<drone-dji:GimbalYawDegree>-12.3</drone-dji:GimbalYawDegree>`).
/// Returns `None` unless both yaw and pitch are present and finite.
pub fn parse_gimbal(xmp: &str) -> Option<Pose> {
    let yaw = find_gimbal_value(xmp, "GimbalYawDegree")?;
    let pitch = find_gimbal_value(xmp, "GimbalPitchDegree")?;
    let roll = find_gimbal_value(xmp, "GimbalRollDegree").unwrap_or(0.0);

    if !yaw.is_finite() || !pitch.is_finite() || !roll.is_finite() {
        return None;
    }

    Some(Pose {
        yaw,
        pitch,
        roll,
    })
}

/// Read frame metadata (focal lengths, make/model, gimbal) from a file.
///
/// Reads at most the first 2 MiB for XMP gimbal data.
/// Uses `bv_preview::RawFile` for EXIF focal information.
/// Never panics — returns defaults on any failure.
pub fn read_frame_meta(path: &Path) -> FrameMeta {
    let mut meta = FrameMeta::default();

    // --- EXIF focal lengths via bv-preview ---
    if let Ok(raw) = bv_preview::RawFile::open(path) {
        let exif = raw.info().meta.clone();
        if let Some(f35) = exif.focal_35mm
            && f35 > 0
        {
            meta.focal_35mm = Some(f35 as f64);
        }
        if let Some((num, den)) = exif.focal_length
            && den > 0
        {
            meta.focal_mm = Some(num as f64 / den as f64);
        }
        let make = exif.make.unwrap_or_default();
        let model = exif.model.unwrap_or_default();
        meta.make_model = format!("{} {}", make, model).trim().to_string();
    }

    // --- XMP gimbal from first 2 MiB ---
    if let Ok(data) = read_xmp_prefix(path)
        && let Some(text) = extract_xmp_meta(&data)
    {
        meta.gimbal = parse_gimbal(&text);
    }

    meta
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/// Read at most the first 2 MiB of a file.
fn read_xmp_prefix(path: &Path) -> std::io::Result<Vec<u8>> {
    let file = File::open(path)?;
    let mut reader = file.take(2 * 1024 * 1024);
    let mut buf = Vec::new();
    reader.read_to_end(&mut buf)?;
    Ok(buf)
}

/// Extract the `<x:xmpmeta …>…</x:xmpmeta>` block as a lossy UTF-8 string.
///
/// Searches raw bytes so that binary files (JPEG/RAW) with non-UTF-8
/// surrounding data are handled correctly.
fn extract_xmp_meta(data: &[u8]) -> Option<String> {
    let start_pat = b"<x:xmpmeta";
    let end_pat = b"</x:xmpmeta>";

    let start = data.windows(start_pat.len()).position(|w| w == start_pat)?;
    let after_start = start + start_pat.len();
    let rest = data.get(after_start..)?;
    let end = rest.windows(end_pat.len()).position(|w| w == end_pat)?;

    let slice = &data[start..after_start + end + end_pat.len()];
    Some(String::from_utf8_lossy(slice).into_owned())
}

/// Find a gimbal degree value by key name (e.g. `"GimbalYawDegree"`).
///
/// Handles any namespace prefix (e.g. `drone-dji:`, `GPilot:`, or none)
/// in both attribute and element forms.
fn find_gimbal_value(xmp: &str, key: &str) -> Option<f64> {
    // Attribute form:  …:GimbalYawDegree="-12.30"
    if let Some(val) = find_attr_value(xmp, key) {
        return parse_degrees(&val);
    }

    // Element form:  <…:GimbalYawDegree>-12.30</…:GimbalYawDegree>
    if let Some(val) = find_element_value(xmp, key) {
        return parse_degrees(&val);
    }

    None
}

/// Search for `:key="value"` or ` key="value"` (attribute form).
fn find_attr_value(xmp: &str, key: &str) -> Option<String> {
    let mut search_from = 0usize;
    loop {
        let pos = xmp[search_from..].find(key)? + search_from;

        // Character before the key must be `:` or whitespace (namespace boundary).
        let boundary_ok = if pos == 0 {
            false
        } else {
            let ch = xmp.as_bytes()[pos - 1];
            ch == b':' || ch == b' ' || ch == b'\t' || ch == b'\n' || ch == b'\r'
        };

        if boundary_ok {
            let after = pos + key.len();
            let rest = &xmp[after..];
            if let Some(stripped) = rest.strip_prefix('=')
                && let Some(stripped) = stripped.strip_prefix('"')
                    && let Some(end) = stripped.find('"') {
                        return Some(stripped[..end].to_string());
                    }
        }

        search_from = pos + 1;
    }
}

/// Search for `<…:key>value</…:key>` (element form).
fn find_element_value(xmp: &str, key: &str) -> Option<String> {
    let mut search_from = 0usize;
    loop {
        let pos = xmp[search_from..].find(key)? + search_from;

        // Character right after the key must be '>' (start of element content).
        let after_key = pos + key.len();
        if xmp.as_bytes().get(after_key) != Some(&b'>') {
            search_from = pos + 1;
            continue;
        }

        // Walk backwards to find the opening '<'.
        let before = &xmp[..pos];
        let lt = before.rfind('<')?;
        let tag_name = &xmp[lt + 1..pos];

        // tag_name must be empty or end with ':' and contain no whitespace,
        // '/', '>' or '"' — i.e. it is a namespace prefix like "drone-dji:".
        let prefix_ok = tag_name.is_empty()
            || (tag_name.ends_with(':')
                && !tag_name
                    .chars()
                    .any(|c| c.is_whitespace() || c == '/' || c == '>' || c == '"'));

        if prefix_ok {
            let rest = &xmp[after_key..];
            if let Some(stripped) = rest.strip_prefix('>') {
                let close = format!("</{tag_name}{key}>");
                if let Some(end) = stripped.find(&close) {
                    return Some(stripped[..end].to_string());
                }
            }
        }

        search_from = pos + 1;
    }
}

/// Parse a degree value that may have a leading `+`.
///
/// Trims whitespace, strips an optional leading `+`, and returns `None`
/// for non-finite results.
fn parse_degrees(s: &str) -> Option<f64> {
    let trimmed = s.trim();
    let v: f64 = trimmed.strip_prefix('+').unwrap_or(trimmed).parse().ok()?;
    if v.is_finite() {
        Some(v)
    } else {
        None
    }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    // ---- hfov_deg tests ----

    #[test]
    fn hfov_28mm_is_65_5() {
        let m = FrameMeta {
            focal_35mm: Some(28.0),
            ..Default::default()
        };
        let deg = hfov_deg(&m);
        // 2 * atan(36 / (2 * 28)) in degrees ≈ 65.47°
        assert!(
            (deg - 65.47).abs() < 0.1,
            "expected ≈65.47, got {deg}"
        );
    }

    #[test]
    fn hfov_falls_back_to_55_without_focal() {
        let m = FrameMeta::default();
        assert!((hfov_deg(&m) - 55.0).abs() < 0.01);
    }

    #[test]
    fn hfov_dji_small_sensor_uses_24mm() {
        let m = FrameMeta {
            focal_mm: Some(6.7),
            make_model: "DJI FC3582".to_string(),
            ..Default::default()
        };
        let deg = hfov_deg(&m);
        // effective_fl = 24 → 2*atan(36/48) ≈ 73.74°
        assert!(
            (deg - 73.74).abs() < 0.1,
            "expected ≈73.74, got {deg}"
        );
    }

    // ---- parse_gimbal tests ----

    #[test]
    fn gimbal_attr_form() {
        let xmp = r#"
            <x:xmpmeta>
                <rdf:Description drone-dji:GimbalYawDegree="-12.30"
                                 drone-dji:GimbalPitchDegree="-45.60"
                                 drone-dji:GimbalRollDegree="1.20" />
            </x:xmpmeta>
        "#;
        let pose = parse_gimbal(xmp).expect("should parse attribute form");
        assert!((pose.yaw - (-12.30)).abs() < 0.01);
        assert!((pose.pitch - (-45.60)).abs() < 0.01);
        assert!((pose.roll - 1.20).abs() < 0.01);
    }

    #[test]
    fn gimbal_element_form() {
        let xmp = r#"
            <x:xmpmeta>
                <rdf:Description>
                    <drone-dji:GimbalYawDegree>-12.30</drone-dji:GimbalYawDegree>
                    <drone-dji:GimbalPitchDegree>-45.60</drone-dji:GimbalPitchDegree>
                    <drone-dji:GimbalRollDegree>1.20</drone-dji:GimbalRollDegree>
                </rdf:Description>
            </x:xmpmeta>
        "#;
        let pose = parse_gimbal(xmp).expect("should parse element form");
        assert!((pose.yaw - (-12.30)).abs() < 0.01);
        assert!((pose.pitch - (-45.60)).abs() < 0.01);
        assert!((pose.roll - 1.20).abs() < 0.01);
    }

    #[test]
    fn gimbal_missing_pitch_is_none() {
        let xmp = r#"
            <x:xmpmeta>
                <rdf:Description drone-dji:GimbalYawDegree="-12.30" />
            </x:xmpmeta>
        "#;
        assert!(parse_gimbal(xmp).is_none());
    }

    // ---- read_frame_meta tests ----

    #[test]
    fn read_frame_meta_finds_xmp_in_file() {
        let dir = std::env::temp_dir().join(format!(
            "birdsville-test-fm-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("test.jpg");

        // Build binary content with non-UTF-8 bytes before and after the XMP block.
        let mut content: Vec<u8> = vec![0xFF, 0xC3, 0x28, 0x00]; // non-UTF-8 junk prefix
        content.extend_from_slice(&vec![0xFFu8; 996]); // more binary junk
        let xmp_block = br#"<x:xmpmeta><rdf:Description drone-dji:GimbalYawDegree="-12.30" drone-dji:GimbalPitchDegree="-45.60" /></x:xmpmeta>"#;
        content.extend_from_slice(xmp_block);
        content.extend_from_slice(&[0xFF, 0xC3, 0x28, 0x00]); // non-UTF-8 junk suffix
        std::fs::write(&path, &content).unwrap();

        let meta = read_frame_meta(&path);
        let pose = meta.gimbal.expect("should find gimbal pose");
        assert!((pose.yaw - (-12.30)).abs() < 0.01);
        assert!((pose.pitch - (-45.60)).abs() < 0.01);
        assert!((pose.roll).abs() < 0.01); // defaults to 0

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn read_frame_meta_missing_file_is_default() {
        let meta = read_frame_meta(Path::new("/nonexistent/path/to/file.jpg"));
        assert_eq!(meta, FrameMeta::default());
    }
}
