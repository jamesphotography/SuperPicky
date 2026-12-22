//! Per-folder metadata filter index for the Lightroom-style 4-column Metadata Filter bar.
//!
//! Reads only container EXIF headers + XMP packets in parallel (cached per folder generation),
//! plus an optional batched ExifTool pass to populate MakerNotes focus distances on demand.

use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{BufReader, Read};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use serde::Serialize;
use serde_json::Value;
use tauri::State;

use crate::exiftool::{find_exiftool, run_on_files};
use crate::marks::Store;

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FilterMetaItem {
    pub camera: Option<String>,
    pub lens: Option<String>,
    pub focal_length: Option<u32>,
    pub f_number: Option<f64>,
    pub iso: Option<u32>,
    /// Focus / subject distance in meters (if reported by EXIF or ExifTool MakerNotes).
    pub focus_distance_m: Option<f64>,
    pub has_gps: bool,
    pub title: Option<String>,
    pub keywords: Vec<String>,
}

static INDEX_CACHE: Mutex<Option<(u64, Vec<FilterMetaItem>)>> = Mutex::new(None);

fn is_jpeg(p: &Path) -> bool {
    p.extension().is_some_and(|e| e.eq_ignore_ascii_case("jpg") || e.eq_ignore_ascii_case("jpeg"))
}

fn read_xmp_for_filter(path: &Path, known_xmp: Option<&Path>) -> Option<bv_xmp::ReadMeta> {
    let xml = if is_jpeg(path) {
        let mut r = BufReader::new(File::open(path).ok()?);
        bv_xmp::jpeg_xmp_packet(&mut r).ok().flatten()
    } else {
        let sc = known_xmp
            .filter(|p| p.exists())
            .map(Path::to_path_buf)
            .or_else(|| crate::scanner::existing_sidecar(path))?;
        if fs::metadata(&sc).ok()?.len() > bv_xmp::MAX_PACKET as u64 {
            return None;
        }
        let mut s = String::new();
        File::open(&sc).ok()?.take(bv_xmp::MAX_PACKET as u64 + 1).read_to_string(&mut s).ok()?;
        Some(s)
    }?;
    bv_xmp::read_meta(&xml).ok()
}

fn scan_one(path: &Path, known_xmp: Option<&Path>) -> FilterMetaItem {
    if crate::scanner::is_video_path(path) {
        return FilterMetaItem::default();
    }
    let mut item = FilterMetaItem::default();
    if let Ok(raw) = bv_preview::RawFile::open(path) {
        let m = &raw.info().meta;
        let camera = match (m.make.as_deref(), m.model.as_deref()) {
            (Some(mk), Some(md)) => {
                let first = mk.split_whitespace().next().unwrap_or(mk);
                if md.starts_with(first) {
                    Some(md.to_string())
                } else {
                    Some(format!("{first} {md}"))
                }
            }
            (_, Some(md)) => Some(md.to_string()),
            (Some(mk), None) => Some(mk.to_string()),
            (None, None) => None,
        };
        item.camera = camera;
        item.lens = m.lens.clone();
        item.focal_length = m
            .focal_length
            .filter(|&(_, d)| d != 0)
            .map(|(n, d)| (n as f64 / d as f64).round() as u32)
            .filter(|&v| v > 0);
        item.f_number = m
            .f_number
            .filter(|&(_, d)| d != 0)
            .map(|(n, d)| (n as f64 / d as f64 * 10.0).round() / 10.0)
            .filter(|v| v.is_finite() && *v > 0.0);
        item.iso = m.iso.filter(|&v| v > 0);
        item.focus_distance_m = m
            .subject_distance
            .filter(|&(n, d)| d != 0 && n != u32::MAX)
            .map(|(n, d)| n as f64 / d as f64)
            .filter(|v| v.is_finite() && *v > 0.0 && *v < 10000.0);
        item.has_gps = m.gps_lat.is_some() && m.gps_lon.is_some();
    }

    if let Some(xm) = read_xmp_for_filter(path, known_xmp) {
        item.has_gps |= xm.has_gps;
        item.title = xm.title;
        item.keywords = xm.keywords;
    }

    item
}

/// Builds (or returns cached) metadata filter index for all entries in `generation`.
#[tauri::command]
pub async fn folder_filter_index(
    generation: u64,
    count: u32,
    store: State<'_, Arc<Store>>,
) -> Result<Vec<FilterMetaItem>, String> {
    {
        let guard = INDEX_CACHE.lock().unwrap_or_else(|e| e.into_inner());
        if let Some((g, ref items)) = *guard
            && g == generation
            && items.len() == count as usize
        {
            return Ok(items.clone());
        }
    }

    let store = Arc::clone(&store);
    tauri::async_runtime::spawn_blocking(move || {
        let raw_indices: Vec<u32> = (0..count).collect();
        let snap = store.entries_snapshot(generation, &raw_indices)?;
        let threads = std::thread::available_parallelism().map_or(4, |n| n.get()).clamp(1, 8);
        let chunk = snap.len().div_ceil(threads).max(32);

        let per_chunk: Vec<Vec<FilterMetaItem>> = std::thread::scope(|sc| {
            let mut handles = Vec::new();
            for slice in snap.chunks(chunk) {
                handles.push(sc.spawn(move || {
                    slice
                        .iter()
                        .map(|(_idx, path, xmp)| scan_one(path, xmp.as_deref()))
                        .collect()
                }));
            }
            handles.into_iter().map(|h| h.join().unwrap_or_default()).collect()
        });

        let mut all = Vec::with_capacity(snap.len());
        for c in per_chunk {
            all.extend(c);
        }

        let mut guard = INDEX_CACHE.lock().unwrap_or_else(|e| e.into_inner());
        *guard = Some((generation, all.clone()));
        Ok(all)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn extract_distance_m(obj: &serde_json::Map<String, Value>) -> Option<f64> {
    for key in [
        "FocusDistance",
        "ApproximateFocusDistance",
        "FocusDistance2",
        "FocusDistanceLower",
        "SubjectDistance",
    ] {
        let Some(v) = obj.get(key) else { continue };
        let parsed = match v {
            Value::Number(n) => n.as_f64(),
            Value::String(s) => s.split_whitespace().next().and_then(|t| t.parse::<f64>().ok()),
            _ => None,
        };
        if let Some(m) = parsed
            && m.is_finite()
            && m > 0.0
            && m < 10000.0
        {
            return Some((m * 10.0).round() / 10.0);
        }
    }
    None
}

/// One exiftool run over `paths`: `(SourceFile, metres)` for each file with a focus distance.
/// exiftool exits 1 when *any* file fails (missing, unreadable, unsupported) yet still
/// prints JSON for the rest, so the exit status is not used: whatever parses counts.
fn focus_distances_chunk(bin: &Path, paths: &[PathBuf]) -> Result<Vec<(PathBuf, f64)>, String> {
    let options = [
        "-json",
        "-n",
        "-FocusDistance",
        "-ApproximateFocusDistance",
        "-FocusDistance2",
        "-FocusDistanceLower",
        "-SubjectDistance",
    ];
    let res = run_on_files(bin, &options, paths).map_err(|e| format!("failed to run exiftool: {e}"))?;
    let mut found = Vec::new();
    if let Ok(Value::Array(arr)) = serde_json::from_slice::<Value>(&res.stdout) {
        for row in arr {
            let Some(obj) = row.as_object() else { continue };
            let Some(src) = obj.get("SourceFile").and_then(|v| v.as_str()) else { continue };
            if let Some(dist) = extract_distance_m(obj) {
                found.push((PathBuf::from(src), dist));
            }
        }
    }
    Ok(found)
}

/// Optional batched ExifTool pass to populate MakerNotes focus distances (in meters)
/// for cameras that do not write standard EXIF SubjectDistance.
#[tauri::command]
pub async fn folder_fill_focus_distances(
    generation: u64,
    count: u32,
    store: State<'_, Arc<Store>>,
) -> Result<Vec<Option<f64>>, String> {
    let store = Arc::clone(&store);
    tauri::async_runtime::spawn_blocking(move || {
        let bin = find_exiftool(None).ok_or("exiftool_not_found")?;
        let raw_indices: Vec<u32> = (0..count).collect();
        let snap = store.entries_snapshot(generation, &raw_indices)?;

        let mut out: Vec<Option<f64>> = vec![None; snap.len()];
        let mut by_path: HashMap<PathBuf, usize> = HashMap::with_capacity(snap.len());
        let mut photo_paths: Vec<PathBuf> = Vec::with_capacity(snap.len());
        for (idx, path, _) in &snap {
            if !crate::scanner::is_video_path(path) {
                by_path.insert(path.clone(), *idx);
                photo_paths.push(path.clone());
            }
        }

        // Batch in chunks of 150 paths per exiftool invocation (safe on Windows & macOS).
        for chunk in photo_paths.chunks(150) {
            for (src, dist) in focus_distances_chunk(&bin, chunk)? {
                if let Some(&idx) = by_path.get(&src) {
                    out[idx] = Some(dist);
                }
            }
        }

        // Merge into INDEX_CACHE if still on the same generation.
        let mut guard = INDEX_CACHE.lock().unwrap_or_else(|e| e.into_inner());
        if let Some((g, ref mut items)) = *guard
            && g == generation
            && items.len() == out.len()
        {
            for (item, dist) in items.iter_mut().zip(&out) {
                if dist.is_some() {
                    item.focus_distance_m = *dist;
                }
            }
        }

        Ok(out)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    /// One unreadable file in a batch must not throw away the others' distances.
    #[test]
    fn one_bad_file_does_not_drop_the_batch() {
        let Some(bin) = find_exiftool(None) else {
            eprintln!("skip: exiftool not installed");
            return;
        };
        let nef = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../samples/raw-pixls/nikon-z8/Nikon_Z8_raw_high_efficiency_hight.NEF");
        if !nef.is_file() {
            eprintln!("skip: samples missing");
            return;
        }
        let missing = std::env::temp_dir().join("bv-no-such-file.NEF");
        let got = focus_distances_chunk(&bin, &[nef.clone(), missing]).unwrap();
        assert_eq!(got.len(), 1, "{got:?}");
        assert_eq!(got[0].0, nef);
        assert!((got[0].1 - 11.9).abs() < 0.01, "{got:?}");
    }

    /// Runs on the Windows CI too, where a Chinese path on the command line would be garbled.
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    #[test]
    fn reads_distances_from_a_chinese_folder() {
        let bin = crate::exiftool::own_exiftool().expect("the repository copy");
        let dir = std::env::temp_dir().join(format!("sp-distance-{}", std::process::id()));
        let cjk = dir.join("照片 鸟");
        std::fs::create_dir_all(&cjk).unwrap();
        let plain = dir.join("a.png");
        std::fs::copy(Path::new(env!("CARGO_MANIFEST_DIR")).join("icons/32x32.png"), &plain).unwrap();
        let wrote = std::process::Command::new(&bin)
            .args(["-overwrite_original", "-EXIF:SubjectDistance=12.5"])
            .arg(&plain)
            .output()
            .unwrap();
        assert!(wrote.status.success(), "{}", String::from_utf8_lossy(&wrote.stderr));
        let photo = cjk.join("翠鸟 1.png");
        std::fs::rename(&plain, &photo).unwrap();
        let found = focus_distances_chunk(&bin, &[photo.clone(), cjk.join("没有.png")]);
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(found.unwrap(), vec![(photo, 12.5)]);
    }

    #[test]
    fn extracts_focus_distance_from_numeric_or_string_tags() {
        let obj: serde_json::Map<String, Value> =
            serde_json::from_str(r#"{"FocusDistance": 14.23}"#).unwrap();
        assert_eq!(extract_distance_m(&obj), Some(14.2));

        let obj2: serde_json::Map<String, Value> =
            serde_json::from_str(r#"{"ApproximateFocusDistance": "8.5 m"}"#).unwrap();
        assert_eq!(extract_distance_m(&obj2), Some(8.5));

        let inf: serde_json::Map<String, Value> =
            serde_json::from_str(r#"{"FocusDistance": "inf"}"#).unwrap();
        assert_eq!(extract_distance_m(&inf), None);
    }
}
