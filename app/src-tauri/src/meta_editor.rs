//! Interactive EXIF / XMP metadata editor backend (Phase 1: pure-Rust XMP core).
//!
//! Safety guarantees:
//! - RAW / HEIF originals are NEVER modified: edits go to `<stem>.xmp` sidecars.
//! - Standalone JPEGs embed XMP in APP1 atomically (validated before rename, mtime preserved).
//! - All writes serialize with `marks::Store::with_write_lock` so culling marks/orientation
//!   and unknown XMP tags are never clobbered.

use std::collections::HashSet;
use std::fs::{self, File};
use std::io::{self, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use bv_xmp::{EditorPatch, ReadMeta, apply_editor_patch, read_meta};
use serde::{Deserialize, Serialize};
use tauri::State;

use crate::marks::Store;

/// Standalone JPEGs larger than 512 MB are not rewritten.
const MAX_JPEG: u64 = 512 << 20;

fn is_jpeg(p: &Path) -> bool {
    p.extension().is_some_and(|e| e.eq_ignore_ascii_case("jpg") || e.eq_ignore_ascii_case("jpeg"))
}

fn err(e: impl std::fmt::Display) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, e.to_string())
}

fn find_existing_sidecar(primary: &Path, known: Option<&Path>) -> Option<PathBuf> {
    if let Some(p) = known
        && p.exists()
    {
        return Some(p.to_path_buf());
    }
    for ext in ["xmp", "XMP"] {
        let cand = primary.with_extension(ext);
        if cand.exists() {
            return Some(cand);
        }
    }
    None
}

fn read_sidecar_string(sidecar: &Path) -> io::Result<Option<String>> {
    match fs::metadata(sidecar) {
        Ok(m) => {
            if m.len() > bv_xmp::MAX_PACKET as u64 {
                return Err(err("existing XMP sidecar too large"));
            }
            let mut s = String::new();
            File::open(sidecar)?.take(bv_xmp::MAX_PACKET as u64 + 1).read_to_string(&mut s)?;
            Ok(Some(s))
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

fn read_xmp_string(path: &Path, known_xmp: Option<&Path>) -> io::Result<Option<String>> {
    if is_jpeg(path) {
        let mut r = BufReader::new(File::open(path)?);
        let embedded = bv_xmp::jpeg_xmp_packet(&mut r).map_err(err)?;
        if embedded.is_some() {
            return Ok(embedded);
        }
        // Fallback to stray sidecar if JPEG has no embedded XMP yet.
        if let Some(sc) = find_existing_sidecar(path, known_xmp) {
            return read_sidecar_string(&sc);
        }
        return Ok(None);
    }
    match find_existing_sidecar(path, known_xmp) {
        Some(sc) => read_sidecar_string(&sc),
        None => Ok(None),
    }
}

fn write_tmp_then<F: FnOnce(&Path) -> io::Result<()>>(dst: &Path, data: &[u8], check: F) -> io::Result<()> {
    let tmp = crate::ingest::temp_sibling_for(dst)?;
    let res = (|| {
        let mut f = File::create(&tmp)?;
        f.write_all(data)?;
        f.sync_all()?;
        drop(f);
        check(&tmp)?;
        fs::rename(&tmp, dst)
    })();
    if res.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    res
}

/// Applies `patch` to a single file on disk.
/// Returns `Ok(Some(sidecar_path))` for sidecar writes, or `Ok(None)` for embedded JPEG writes.
pub fn write_patch_to_disk(
    path: &Path,
    known_xmp: Option<&Path>,
    patch: &EditorPatch,
) -> io::Result<Option<PathBuf>> {
    if is_jpeg(path) {
        let meta = fs::metadata(path)?;
        if meta.len() > MAX_JPEG {
            return Err(err("JPEG exceeds 512 MB limit"));
        }
        let mtime = meta.modified().ok();
        let bytes = fs::read(path)?;
        let existing = bv_xmp::jpeg_xmp_packet(&mut io::Cursor::new(&bytes)).map_err(err)?;
        let merged = apply_editor_patch(existing.as_deref(), patch).map_err(err)?;
        let out = bv_xmp::embed_in_jpeg(&bytes, &merged).map_err(err)?;
        write_tmp_then(path, &out, |tmp| {
            match bv_preview::RawFile::open(tmp) {
                Ok(r) if r.info().format == bv_preview::Format::Jpeg => {}
                Ok(_) => return Err(err("rewritten file is not a JPEG")),
                Err(e) => return Err(err(format!("rewritten JPEG failed to parse: {e}"))),
            }
            if let Some(t) = mtime {
                let _ = File::options().write(true).open(tmp).and_then(|f| f.set_modified(t));
            }
            Ok(())
        })?;
        return Ok(None);
    }

    let sidecar = find_existing_sidecar(path, known_xmp).unwrap_or_else(|| path.with_extension("xmp"));
    let existing = read_sidecar_string(&sidecar)?;
    let merged = apply_editor_patch(existing.as_deref(), patch).map_err(err)?;
    write_tmp_then(&sidecar, merged.as_bytes(), |_| Ok(()))?;
    Ok(Some(sidecar))
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchMetaSummary {
    pub total: usize,
    pub editable: usize,
    pub title: Option<String>,
    pub title_mixed: bool,
    pub description: Option<String>,
    pub description_mixed: bool,
    pub keywords_common: Vec<String>,
    pub keywords_any: Vec<String>,
    pub creator: Option<String>,
    pub creator_mixed: bool,
    pub credit: Option<String>,
    pub credit_mixed: bool,
    pub rights: Option<String>,
    pub rights_mixed: bool,
    pub location: Option<String>,
    pub city: Option<String>,
    pub state: Option<String>,
    pub country: Option<String>,
    pub has_gps_count: usize,
}

fn merge_opt_field(items: &[ReadMeta], get: impl Fn(&ReadMeta) -> Option<&str>) -> (Option<String>, bool) {
    let Some(first) = items.first() else {
        return (None, false);
    };
    let first_val = get(first);
    for m in &items[1..] {
        if get(m) != first_val {
            return (None, true);
        }
    }
    (first_val.map(str::to_string), false)
}

pub fn summarize_batch(total: usize, items: &[ReadMeta]) -> BatchMetaSummary {
    let editable = items.len();
    if items.is_empty() {
        return BatchMetaSummary { total, editable: 0, ..Default::default() };
    }

    let (title, title_mixed) = merge_opt_field(items, |m| m.title.as_deref());
    let (description, description_mixed) = merge_opt_field(items, |m| m.description.as_deref());
    let (creator, creator_mixed) = merge_opt_field(items, |m| m.creator.as_deref());
    let (credit, credit_mixed) = merge_opt_field(items, |m| m.credit.as_deref());
    let (rights, rights_mixed) = merge_opt_field(items, |m| m.rights.as_deref());
    let (location, _) = merge_opt_field(items, |m| m.location.as_deref());
    let (city, _) = merge_opt_field(items, |m| m.city.as_deref());
    let (state, _) = merge_opt_field(items, |m| m.state.as_deref());
    let (country, _) = merge_opt_field(items, |m| m.country.as_deref());

    let mut keywords_any: Vec<String> = Vec::new();
    let mut seen_any: HashSet<String> = HashSet::new();
    for m in items {
        for kw in &m.keywords {
            if seen_any.insert(kw.clone()) {
                keywords_any.push(kw.clone());
            }
        }
    }

    let sets: Vec<HashSet<&str>> =
        items.iter().map(|m| m.keywords.iter().map(String::as_str).collect()).collect();
    let keywords_common: Vec<String> = items[0]
        .keywords
        .iter()
        .filter(|kw| sets[1..].iter().all(|s| s.contains(kw.as_str())))
        .cloned()
        .collect();

    let has_gps_count = items.iter().filter(|m| m.has_gps).count();

    BatchMetaSummary {
        total,
        editable,
        title,
        title_mixed,
        description,
        description_mixed,
        keywords_common,
        keywords_any,
        creator,
        creator_mixed,
        credit,
        credit_mixed,
        rights,
        rights_mixed,
        location,
        city,
        state,
        country,
        has_gps_count,
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MetaPatchItem {
    pub index: u32,
    pub patch: EditorPatch,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MetaApplyRequest {
    pub generation: u64,
    #[serde(default)]
    pub indices: Vec<u32>,
    pub patch: Option<EditorPatch>,
    #[serde(default)]
    pub per_item: Vec<MetaPatchItem>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MetaApplyError {
    pub index: u32,
    pub path: String,
    pub message: String,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MetaApplyResult {
    pub written: usize,
    pub skipped: usize,
    pub failed: Vec<MetaApplyError>,
}

/// Reads and summarizes XMP metadata for a batch of selected indices.
#[tauri::command]
pub async fn meta_read_batch(
    generation: u64,
    indices: Vec<u32>,
    store: State<'_, Arc<Store>>,
) -> Result<BatchMetaSummary, String> {
    let store = Arc::clone(&store);
    tauri::async_runtime::spawn_blocking(move || {
        let total = indices.len();
        let snap = store.entries_snapshot(generation, &indices)?;
        let mut metas = Vec::with_capacity(snap.len());
        for (_idx, path, xmp) in snap {
            if crate::scanner::is_video_path(&path) {
                continue;
            }
            let m = match read_xmp_string(&path, xmp.as_deref()) {
                Ok(Some(xml)) => read_meta(&xml).unwrap_or_default(),
                _ => ReadMeta::default(),
            };
            metas.push(m);
        }
        Ok(summarize_batch(total, &metas))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Applies XMP metadata edits to selected photos (shared patch and/or per-item patches).
#[tauri::command]
pub async fn meta_apply_xmp(
    req: MetaApplyRequest,
    store: State<'_, Arc<Store>>,
) -> Result<MetaApplyResult, String> {
    let store = Arc::clone(&store);
    tauri::async_runtime::spawn_blocking(move || {
        let mut tasks: Vec<(u32, EditorPatch)> = Vec::new();
        if !req.per_item.is_empty() {
            for item in req.per_item {
                tasks.push((item.index, item.patch));
            }
        } else if let Some(patch) = req.patch {
            for idx in req.indices {
                tasks.push((idx, patch.clone()));
            }
        } else {
            return Ok(MetaApplyResult::default());
        }

        let raw_indices: Vec<u32> = tasks.iter().map(|(i, _)| *i).collect();
        let snap = store.entries_snapshot(req.generation, &raw_indices)?;
        let mut result = MetaApplyResult::default();

        store.with_write_lock(|| {
            for ((idx, path, known_xmp), (_, patch)) in snap.into_iter().zip(tasks) {
                if crate::scanner::is_video_path(&path) {
                    result.skipped += 1;
                    continue;
                }
                match write_patch_to_disk(&path, known_xmp.as_deref(), &patch) {
                    Ok(sidecar) => {
                        let stamp_path = sidecar.clone().unwrap_or_else(|| path.clone());
                        store.record_xmp_write(req.generation, idx, sidecar, &stamp_path);
                        result.written += 1;
                    }
                    Err(e) => {
                        result.failed.push(MetaApplyError {
                            index: idx as u32,
                            path: path.to_string_lossy().into_owned(),
                            message: e.to_string(),
                        });
                    }
                }
            }
        });

        Ok(result)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use bv_xmp::{KeywordsPatch, PlacePatch, PlaceUpdate};

    #[test]
    fn summarize_batch_detects_common_and_mixed_fields() {
        let a = ReadMeta {
            title: Some("Kingfisher".into()),
            description: Some("Morning".into()),
            keywords: vec!["Bird".into(), "Flight".into()],
            has_gps: true,
            ..Default::default()
        };
        let b = ReadMeta {
            title: Some("Kingfisher".into()),
            description: Some("Evening".into()),
            keywords: vec!["Bird".into(), "Perch".into()],
            has_gps: false,
            ..Default::default()
        };
        let s = summarize_batch(3, &[a, b]);
        assert_eq!(s.total, 3);
        assert_eq!(s.editable, 2);
        assert_eq!(s.title.as_deref(), Some("Kingfisher"));
        assert!(!s.title_mixed);
        assert_eq!(s.description, None);
        assert!(s.description_mixed);
        assert_eq!(s.keywords_common, vec!["Bird"]);
        assert_eq!(s.keywords_any, vec!["Bird", "Flight", "Perch"]);
        assert_eq!(s.has_gps_count, 1);
    }

    #[test]
    fn sidecar_write_preserves_marks_and_applies_patch() {
        let dir = std::env::temp_dir().join(format!(
            "bv-meta-editor-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        let raw = dir.join("DSC_0001.NEF");
        fs::write(&raw, b"dummy raw bytes").unwrap();

        // Seed an existing sidecar with culling marks.
        let sidecar = dir.join("DSC_0001.xmp");
        let seeded = bv_xmp::merge(
            None,
            &bv_xmp::Update { rating: 5, pick: 1, label: Some("Green".into()), orientation: Some(6) },
        )
        .unwrap();
        fs::write(&sidecar, seeded).unwrap();

        let patch = EditorPatch {
            title: Some("翠鸟".into()),
            description: Some("湿地清晨".into()),
            keywords: Some(KeywordsPatch::Append(vec!["翠鸟".into(), "Alcedo atthis".into()])),
            place: PlacePatch::Set {
                place: PlaceUpdate {
                    lat: -33.8688,
                    lon: 151.2093,
                    alt: None,
                    location: Some("Sydney".into()),
                    city: Some("Sydney".into()),
                    state: Some("NSW".into()),
                    country: Some("Australia".into()),
                    country_code: Some("AU".into()),
                },
                overwrite: true,
            },
            ..Default::default()
        };

        let out_sc = write_patch_to_disk(&raw, Some(&sidecar), &patch).unwrap();
        assert_eq!(out_sc.as_deref(), Some(sidecar.as_path()));
        // RAW untouched
        assert_eq!(fs::read(&raw).unwrap(), b"dummy raw bytes");

        let xml = fs::read_to_string(&sidecar).unwrap();
        let marks = bv_xmp::read(&xml);
        assert_eq!(marks.rating, Some(5));
        assert_eq!(marks.pick, Some(1));
        assert_eq!(marks.orientation, Some(6));

        let rm = read_meta(&xml).unwrap();
        assert_eq!(rm.title.as_deref(), Some("翠鸟"));
        assert_eq!(rm.description.as_deref(), Some("湿地清晨"));
        assert_eq!(rm.keywords, vec!["翠鸟", "Alcedo atthis"]);
        assert!(rm.has_gps);

        let _ = fs::remove_dir_all(&dir);
    }
}
