//! Batch rename engine with EXIF/XMP token extraction, atomic File Bundle
//! (RAW + JPG + XMP + DOP) companion renaming, two-phase collision-safe rename,
//! and one-click undo.

use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{BufReader, Read};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};

use crate::fileops::collect_bundle;
use crate::marks::Store;
use records::Records;

/// `(old, new)` for every renamed file.
type PathPairs = Vec<(PathBuf, PathBuf)>;

static RENAME_SEQ: AtomicU64 = AtomicU64::new(1);

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ExtCase {
    #[default]
    Keep,
    Lower,
    Upper,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RenameTokenItem {
    pub index: u32,
    pub dir: String,
    pub file_name: String,
    pub stem: String,
    pub ext: String,
    pub companions: Vec<String>,
    /// "YYYY-MM-DD HH:MM:SS" from EXIF DateTimeOriginal.
    pub taken: Option<String>,
    pub camera: Option<String>,
    pub lens: Option<String>,
    pub focal_length: Option<u32>,
    pub iso: Option<u32>,
    pub f_number: Option<f64>,
    pub exposure: Option<String>,
    pub xmp_title: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RenameTokensResponse {
    pub items: Vec<RenameTokenItem>,
    /// Lowercased filenames currently on disk in each directory, excluding all
    /// source files in the selected batch, for instant collision preview.
    pub existing_by_dir: HashMap<String, Vec<String>>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenameApplyItem {
    pub index: u32,
    #[serde(default)]
    pub paired_exts: Vec<String>,
    pub new_stem: String,
    #[serde(default)]
    pub ext_case: ExtCase,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RenameReport {
    pub renamed_entries: usize,
    pub renamed_files: usize,
    pub skipped: usize,
    pub failed: Vec<(String, String)>,
    /// `(old_path, new_path)` pairs for one-click undo.
    pub undo_pairs: Vec<(String, String)>,
    /// Set when the files were renamed but their culling results did not follow.
    pub records_error: Option<String>,
}

fn is_jpeg(p: &Path) -> bool {
    p.extension().is_some_and(|e| e.eq_ignore_ascii_case("jpg") || e.eq_ignore_ascii_case("jpeg"))
}

fn format_exposure(n: u32, d: u32) -> String {
    if n == 0 || d == 0 {
        return String::new();
    }
    if n < d {
        let denom = (d as f64 / n as f64).round() as u32;
        format!("1/{denom}")
    } else {
        let secs = n as f64 / d as f64;
        if (secs - secs.round()).abs() < 0.05 {
            format!("{}", secs.round() as u32)
        } else {
            format!("{secs:.1}")
        }
    }
}

fn read_xmp_title(path: &Path, known_xmp: Option<&Path>) -> Option<String> {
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
    bv_xmp::read_meta(&xml).ok()?.title
}

fn apply_ext_case(ext: &str, mode: ExtCase) -> String {
    match mode {
        ExtCase::Keep => ext.to_string(),
        ExtCase::Lower => ext.to_ascii_lowercase(),
        ExtCase::Upper => ext.to_ascii_uppercase(),
    }
}

/// Computes the new filename for a companion file (`DSC_0001.JPG`, `DSC_0001.xmp`, `DSC_0001.NEF.dop`).
pub fn companion_new_name(
    old_stem: &str,
    companion_name: &str,
    new_stem: &str,
    ext_case: ExtCase,
) -> Option<String> {
    if companion_name.len() <= old_stem.len() {
        return None;
    }
    let (prefix, suffix) = companion_name.split_at(old_stem.len());
    if !prefix.eq_ignore_ascii_case(old_stem) || !suffix.starts_with('.') {
        return None;
    }
    let rest = &suffix[1..];
    // Handle double extension like `NEF.dop` (DxO PhotoLab sidecars)
    if let Some((mid, last)) = rest.rsplit_once('.')
        && last.eq_ignore_ascii_case("dop")
    {
        return Some(format!("{new_stem}.{}.{last}", apply_ext_case(mid, ext_case)));
    }
    // Keep `.xmp` lowercase unless user explicitly asked for Upper? Better: follow ext_case for images, keep xmp lowercase on Keep/Lower.
    let new_ext = if rest.eq_ignore_ascii_case("xmp") && ext_case != ExtCase::Upper {
        rest.to_string()
    } else {
        apply_ext_case(rest, ext_case)
    };
    Some(format!("{new_stem}.{new_ext}"))
}

fn is_valid_stem(stem: &str) -> bool {
    let s = stem.trim();
    if s.is_empty() || s == "." || s == ".." {
        return false;
    }
    !s.chars().any(|c| matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') || c.is_control())
}

/// Renames `src` to `dst`, failing with `AlreadyExists` instead of replacing a file
/// at `dst` (`fs::rename` silently replaces it). Atomic where the OS offers it
/// (macOS `renamex_np(RENAME_EXCL)`, Linux `renameat2(RENAME_NOREPLACE)`); where the
/// file system does not support it (some network shares, Windows) it checks first.
fn rename_noreplace(src: &Path, dst: &Path) -> std::io::Result<()> {
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    {
        use std::ffi::CString;
        use std::os::unix::ffi::OsStrExt;
        let c = |p: &Path| CString::new(p.as_os_str().as_bytes()).map_err(std::io::Error::other);
        let (from, to) = (c(src)?, c(dst)?);
        // SAFETY: both are valid NUL-terminated paths that outlive the call.
        #[cfg(target_os = "macos")]
        let rc = unsafe { libc::renamex_np(from.as_ptr(), to.as_ptr(), libc::RENAME_EXCL) };
        #[cfg(target_os = "linux")]
        let rc = unsafe {
            libc::renameat2(libc::AT_FDCWD, from.as_ptr(), libc::AT_FDCWD, to.as_ptr(), libc::RENAME_NOREPLACE)
        };
        if rc == 0 {
            return Ok(());
        }
        let e = std::io::Error::last_os_error();
        match e.raw_os_error() {
            Some(libc::ENOTSUP) | Some(libc::EINVAL) | Some(libc::ENOSYS) => {} // not supported here: fall back
            _ => return Err(e),
        }
    }
    if fs::symlink_metadata(dst).is_ok() {
        return Err(std::io::Error::new(
            std::io::ErrorKind::AlreadyExists,
            format!("{} already exists", dst.display()),
        ));
    }
    fs::rename(src, dst)
}

/// Two-phase atomic rename of `(src, dst)` pairs so chained renames (`A→B, B→C`)
/// and case-only renames on case-insensitive filesystems (`img→IMG`) never collide.
pub fn apply_rename_pairs(pairs: &[(PathBuf, PathBuf)]) -> Result<PathPairs, String> {
    let active: Vec<&(PathBuf, PathBuf)> = pairs.iter().filter(|(s, d)| s != d).collect();
    if active.is_empty() {
        return Ok(Vec::new());
    }

    let pid = std::process::id();
    let seq = RENAME_SEQ.fetch_add(1, Ordering::Relaxed);

    // Phase 1: move every source to a unique sibling temporary path.
    let mut staged: Vec<(PathBuf, PathBuf, PathBuf)> = Vec::with_capacity(active.len());
    for (i, (src, dst)) in active.iter().enumerate() {
        let parent = src.parent().ok_or_else(|| format!("{}: no parent directory", src.display()))?;
        let tmp = parent.join(format!(".bv-ren-{pid}-{seq}-{i}"));
        if let Err(e) = fs::rename(src, &tmp) {
            // Roll back already-staged files
            for (orig, t, _) in staged.into_iter().rev() {
                let _ = fs::rename(&t, &orig);
            }
            return Err(format!("{}: {e}", src.display()));
        }
        staged.push((src.clone(), tmp, dst.clone()));
    }

    // Phase 2: move every temporary path to its final destination.
    let mut done: Vec<(PathBuf, PathBuf)> = Vec::with_capacity(staged.len());
    for idx in 0..staged.len() {
        let (_, ref tmp, ref dst) = staged[idx];
        if let Err(e) = rename_noreplace(tmp, dst) {
            // Two-phase rollback: first move all already-finalized files back to their
            // unique sibling `.bv-ren-*` temps so cyclic/chained renames (A→B, B→A or
            // A→B, B→C) never overwrite another file's final path during rollback,
            // then restore every temp path to its original source.
            // 两阶段回滚：先把已落位的目标文件退回各自唯一的临时路径，腾空全部原路径后再统一还原，
            // 防止链式/循环重命名在回滚时覆盖原片。
            for (orig_idx, (_, final_dst)) in done.into_iter().enumerate() {
                let (_, ref orig_tmp, _) = staged[orig_idx];
                let _ = fs::rename(&final_dst, orig_tmp);
            }
            for (orig, t, _) in staged.into_iter().rev() {
                let _ = fs::rename(&t, &orig);
            }
            return Err(format!("rename failed: {e}"));
        }
        done.push((staged[idx].0.clone(), dst.clone()));
    }

    Ok(done)
}

/// Renames on disk under the XMP write lock, then moves the culling results along. The
/// files are not renamed back when only the second step fails: the caller tells the user.
fn rename_with_records(
    store: &Store,
    records: &Records,
    pairs: &[(PathBuf, PathBuf)],
) -> Result<(PathPairs, Option<String>), String> {
    let sources: Vec<PathBuf> = pairs.iter().map(|(s, _)| s.clone()).collect();
    records::check(&sources)?;
    let done = store.rename_files(|| apply_rename_pairs(pairs))?;
    let error = records.follow(&done);
    Ok((done, error))
}

/// 选鸟版：选片结果跟着改名 / SuperPicky: the culling results follow a rename.
#[cfg(feature = "culling")]
mod records {
    use super::*;
    use crate::superpicky_run::{has_resume_checkpoint, resolve_config, SuperPickyConfig};
    use crate::superpicky_writeback::{group_by_batch, rename_photos, WritebackOutcome, WritebackState};

    /// The front end's engine settings.
    pub type Config = SuperPickyConfig;

    /// Error for a folder whose cull was stopped half-way (translated by the front end).
    pub const ERR_CULL_UNFINISHED: &str = "cullUnfinished";

    pub struct Records {
        pub state: Arc<WritebackState>,
        pub cfg: SuperPickyConfig,
        /// 鸟片总库也要跟着 / The bird library follows too.
        pub keeper: Option<Arc<crate::library::keeper::Keeper>>,
    }

    impl Records {
        pub fn new(app: &AppHandle, config: Option<Config>) -> Self {
            let keeper = app.try_state::<crate::library::commands::LibraryState>().map(|l| Arc::clone(&l.keeper));
            Self { state: Arc::clone(&app.state::<Arc<WritebackState>>()), cfg: resolve_config(config), keeper }
        }

        /// Tells the engine the new names; returns why the results did not (all) follow.
        pub fn follow(&self, done: &[(PathBuf, PathBuf)]) -> Option<String> {
            let paths: Vec<PathBuf> = done.iter().map(|(_, to)| to.clone()).collect();
            let rename = || rename_photos(&self.state, &self.cfg, done);
            error_of(&match &self.keeper {
                Some(keeper) => {
                    keeper.library.renamed(done);
                    keeper.after(&paths, rename)
                }
                None => rename(),
            })
        }
    }

    /// 选片停在一半的批次不能改名：断点按旧文件名记着剩下的照片，改名后续跑会找不到。
    /// A batch stopped half-way must not be renamed: its checkpoint lists the remaining photos
    /// by their old names, and resuming would not find them.
    pub fn check(sources: &[PathBuf]) -> Result<(), String> {
        let (groups, _) = group_by_batch(sources);
        if groups.iter().any(|(root, _)| has_resume_checkpoint(root)) {
            return Err(ERR_CULL_UNFINISHED.into());
        }
        Ok(())
    }

    /// Why the culling results did not (all) follow a rename; `None` when they did.
    fn error_of(out: &WritebackOutcome) -> Option<String> {
        if out.status == "ok" {
            return None;
        }
        let failed: Vec<String> = out
            .items
            .iter()
            .filter(|i| !i.ok)
            .take(3)
            .map(|i| format!("{}: {}", i.file, i.error.as_deref().unwrap_or("?")))
            .collect();
        Some(if failed.is_empty() { out.detail.clone().unwrap_or_else(|| out.status.clone()) } else { failed.join("; ") })
    }
}

/// 看图版：没有引擎去更新选片记录 / The viewer edition: there is no engine to update the results.
#[cfg(not(feature = "culling"))]
mod records {
    use super::*;

    /// Engine settings sent by the shared front end; not used here.
    pub type Config = serde::de::IgnoredAny;

    /// Error for photos in a folder SuperPicky has culled (translated by the front end).
    pub const ERR_MANAGED_BY_SUPERPICKY: &str = "managedBySuperpicky";

    pub struct Records;

    impl Records {
        pub fn new(_app: &AppHandle, _config: Option<Config>) -> Self {
            Self
        }

        pub fn follow(&self, _done: &[(PathBuf, PathBuf)]) -> Option<String> {
            None
        }
    }

    /// 选片记录按文件名保存，这里改了名就对不上，所以整批拒绝。
    /// The culling results are stored by file name and would no longer match, so the whole
    /// batch is refused.
    pub fn check(sources: &[PathBuf]) -> Result<(), String> {
        let dirs: HashSet<&Path> = sources.iter().filter_map(|p| p.parent()).collect();
        if dirs.into_iter().any(|d| crate::cull_folder::find_db(d).is_some()) {
            return Err(ERR_MANAGED_BY_SUPERPICKY.into());
        }
        Ok(())
    }
}

/// Reads EXIF + XMP title tokens and companion files for all selected indices.
#[tauri::command]
pub async fn rename_read_tokens(
    generation: u64,
    items: Vec<(u32, Vec<String>)>,
    store: State<'_, Arc<Store>>,
) -> Result<RenameTokensResponse, String> {
    let store = Arc::clone(&store);
    tauri::async_runtime::spawn_blocking(move || {
        let raw_indices: Vec<u32> = items.iter().map(|(i, _)| *i).collect();
        let snap = store.entries_snapshot(generation, &raw_indices)?;

        let work: Vec<(u32, PathBuf, Option<PathBuf>, Vec<String>)> = snap
            .into_iter()
            .zip(items)
            .map(|((idx, path, xmp), (_, paired))| (idx as u32, path, xmp, paired))
            .collect();

        let threads = std::thread::available_parallelism().map_or(4, |n| n.get()).clamp(1, 8);
        let chunk = work.len().div_ceil(threads).max(16);
        let mut results: Vec<(RenameTokenItem, Vec<PathBuf>)> = Vec::with_capacity(work.len());

        let per_chunk: Vec<Vec<(RenameTokenItem, Vec<PathBuf>)>> = std::thread::scope(|sc| {
            let mut handles = Vec::new();
            for slice in work.chunks(chunk) {
                handles.push(sc.spawn(move || {
                    let mut out = Vec::with_capacity(slice.len());
                    for (index, path, xmp, paired) in slice {
                        let bundle = collect_bundle(path, paired);
                        let dir = path
                            .parent()
                            .map(|p| p.to_string_lossy().into_owned())
                            .unwrap_or_default();
                        let file_name = path
                            .file_name()
                            .map(|n| n.to_string_lossy().into_owned())
                            .unwrap_or_default();
                        let stem = path
                            .file_stem()
                            .map(|s| s.to_string_lossy().into_owned())
                            .unwrap_or_default();
                        let ext = path
                            .extension()
                            .map(|e| e.to_string_lossy().into_owned())
                            .unwrap_or_default();
                        let companions: Vec<String> = bundle
                            .companions
                            .iter()
                            .filter_map(|c| c.file_name().map(|n| n.to_string_lossy().into_owned()))
                            .collect();

                        let mut taken = None;
                        let mut camera = None;
                        let mut lens = None;
                        let mut focal_length = None;
                        let mut iso = None;
                        let mut f_number = None;
                        let mut exposure = None;
                        let mut xmp_title = None;

                        if !crate::scanner::is_video_path(path) {
                            if let Ok(raw) = bv_preview::RawFile::open(path) {
                                let m = &raw.info().meta;
                                taken = m.taken.as_ref().map(|t| t.replacen(':', "-", 2));
                                camera = m.model.clone().or_else(|| m.make.clone());
                                lens = m.lens.clone();
                                focal_length = m
                                    .focal_length
                                    .filter(|&(_, d)| d != 0)
                                    .map(|(n, d)| (n as f64 / d as f64).round() as u32);
                                iso = m.iso;
                                f_number = m
                                    .f_number
                                    .filter(|&(_, d)| d != 0)
                                    .map(|(n, d)| n as f64 / d as f64);
                                exposure = m.exposure.map(|(n, d)| format_exposure(n, d)).filter(|s| !s.is_empty());
                            }
                            xmp_title = read_xmp_title(path, xmp.as_deref());
                        }

                        let all_paths = bundle.all_paths();
                        out.push((
                            RenameTokenItem {
                                index: *index,
                                dir,
                                file_name,
                                stem,
                                ext,
                                companions,
                                taken,
                                camera,
                                lens,
                                focal_length,
                                iso,
                                f_number,
                                exposure,
                                xmp_title,
                            },
                            all_paths,
                        ));
                    }
                    out
                }));
            }
            handles.into_iter().map(|h| h.join().unwrap_or_default()).collect()
        });

        let mut batch_files_lower: HashMap<String, HashSet<String>> = HashMap::new();
        for chunk_items in per_chunk {
            for (item, paths) in chunk_items {
                let entry = batch_files_lower.entry(item.dir.clone()).or_default();
                for p in &paths {
                    if let Some(n) = p.file_name().and_then(|s| s.to_str()) {
                        entry.insert(n.to_ascii_lowercase());
                    }
                }
                results.push((item, paths));
            }
        }

        // Scan each unique directory once for non-batch existing files.
        let mut existing_by_dir: HashMap<String, Vec<String>> = HashMap::new();
        for (dir, batch_set) in &batch_files_lower {
            let mut existing = Vec::new();
            if let Ok(rd) = fs::read_dir(dir) {
                for ent in rd.flatten() {
                    if let Some(name) = ent.file_name().to_str() {
                        let lower = name.to_ascii_lowercase();
                        if !batch_set.contains(&lower) {
                            existing.push(lower);
                        }
                    }
                }
            }
            existing_by_dir.insert(dir.clone(), existing);
        }

        let items = results.into_iter().map(|(item, _)| item).collect();
        Ok(RenameTokensResponse { items, existing_by_dir })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Applies batch rename across all selected file bundles atomically.
#[tauri::command]
pub async fn rename_apply(
    generation: u64,
    items: Vec<RenameApplyItem>,
    config: Option<records::Config>,
    app: AppHandle,
    store: State<'_, Arc<Store>>,
) -> Result<RenameReport, String> {
    let store = Arc::clone(&store);
    let records = Records::new(&app, config);
    // 改名后再插同一张卡，仍要认得出这些照片 / The same card must still be recognised afterwards.
    let ledger = Arc::clone(&app.state::<Arc<crate::import_ledger::Ledger>>());
    tauri::async_runtime::spawn_blocking(move || {
        let raw_indices: Vec<u32> = items.iter().map(|it| it.index).collect();
        let snap = store.entries_snapshot(generation, &raw_indices)?;

        // Plan bundles and validate collisions outside the global XMP write lock.
        let mut report = RenameReport::default();
        let mut all_pairs: Vec<(PathBuf, PathBuf)> = Vec::new();
        let mut all_sources_lower: HashSet<(PathBuf, String)> = HashSet::new();
        let mut planned_targets_lower: HashSet<(PathBuf, String)> = HashSet::new();

        // First pass: collect every bundle's source paths so we know what's inside the batch.
        let mut resolved = Vec::with_capacity(snap.len());
        for ((_idx, path, _xmp), req) in snap.into_iter().zip(items) {
            let bundle = collect_bundle(&path, &req.paired_exts);
            for p in bundle.all_paths() {
                if let (Some(dir), Some(name)) = (p.parent(), p.file_name().and_then(|n| n.to_str())) {
                    all_sources_lower.insert((dir.to_path_buf(), name.to_ascii_lowercase()));
                }
            }
            resolved.push((bundle, req));
        }

        // Second pass: build validated (src, dst) pairs per bundle.
        for (bundle, req) in resolved {
            let new_stem = req.new_stem.trim();
            if !is_valid_stem(new_stem) {
                report.failed.push((
                    bundle.primary.to_string_lossy().into_owned(),
                    format!("invalid filename: {new_stem}"),
                ));
                continue;
            }
            let Some(dir) = bundle.primary.parent() else {
                report.skipped += 1;
                continue;
            };
            let old_stem = bundle
                .primary
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or_default()
                .to_string();
            let old_ext = bundle
                .primary
                .extension()
                .and_then(|e| e.to_str())
                .unwrap_or_default();
            let new_primary_name = if old_ext.is_empty() {
                new_stem.to_string()
            } else {
                format!("{new_stem}.{}", apply_ext_case(old_ext, req.ext_case))
            };
            let new_primary = dir.join(&new_primary_name);

            let mut bundle_pairs = vec![(bundle.primary.clone(), new_primary)];
            for comp in &bundle.companions {
                if let Some(cname) = comp.file_name().and_then(|n| n.to_str())
                    && let Some(new_cname) = companion_new_name(&old_stem, cname, new_stem, req.ext_case)
                {
                    bundle_pairs.push((comp.clone(), dir.join(new_cname)));
                }
            }

            // Skip no-op bundles
            if bundle_pairs.iter().all(|(s, d)| s == d) {
                report.skipped += 1;
                continue;
            }

            // Check collisions against both batch targets and non-batch files on disk.
            let mut collision: Option<String> = None;
            for (_src, dst) in &bundle_pairs {
                let key = (
                    dir.to_path_buf(),
                    dst.file_name().and_then(|n| n.to_str()).unwrap_or_default().to_ascii_lowercase(),
                );
                if planned_targets_lower.contains(&key) {
                    collision = Some(format!("duplicate target: {}", dst.display()));
                    break;
                }
                if dst.exists() && !all_sources_lower.contains(&key) {
                    collision = Some(format!("target already exists: {}", dst.display()));
                    break;
                }
            }
            if let Some(msg) = collision {
                report.failed.push((bundle.primary.to_string_lossy().into_owned(), msg));
                continue;
            }

            for (src, dst) in bundle_pairs {
                let key = (
                    dir.to_path_buf(),
                    dst.file_name().and_then(|n| n.to_str()).unwrap_or_default().to_ascii_lowercase(),
                );
                planned_targets_lower.insert(key);
                all_pairs.push((src, dst));
            }
            report.renamed_entries += 1;
        }

        if !all_pairs.is_empty() {
            // 先查再改：不能改名的文件夹直接报错 / Checked first: a folder that must not be renamed is an error.
            records::check(&all_pairs.iter().map(|(s, _)| s.clone()).collect::<Vec<_>>())?;
            match rename_with_records(&store, &records, &all_pairs) {
                Ok((done, records_error)) => {
                    ledger.renamed(&done);
                    report.renamed_files = done.len();
                    report.records_error = records_error;
                    report.undo_pairs = done
                        .into_iter()
                        .map(|(s, d)| (s.to_string_lossy().into_owned(), d.to_string_lossy().into_owned()))
                        .collect();
                }
                Err(e) => {
                    report.renamed_entries = 0;
                    report.renamed_files = 0;
                    report.failed.push(("batch".to_string(), e));
                }
            }
        }

        Ok(report)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Reverts a previous batch rename using its recorded `(old_path, new_path)` pairs.
/// Returns why the culling results did not follow, or `None`.
#[tauri::command]
pub async fn rename_undo(
    pairs: Vec<(String, String)>,
    config: Option<records::Config>,
    app: AppHandle,
    store: State<'_, Arc<Store>>,
) -> Result<Option<String>, String> {
    let store = Arc::clone(&store);
    let records = Records::new(&app, config);
    // 改名后再插同一张卡，仍要认得出这些照片 / The same card must still be recognised afterwards.
    let ledger = Arc::clone(&app.state::<Arc<crate::import_ledger::Ledger>>());
    tauri::async_runtime::spawn_blocking(move || {
        let rev: Vec<(PathBuf, PathBuf)> = pairs
            .into_iter()
            .map(|(old_p, new_p)| (PathBuf::from(new_p), PathBuf::from(old_p)))
            .collect();
        rename_with_records(&store, &records, &rev).map(|(done, error)| {
            ledger.renamed(&done);
            error
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn companion_new_name_preserves_dxo_double_ext_and_xmp() {
        assert_eq!(
            companion_new_name("DSC_0001", "DSC_0001.JPG", "20260614_001", ExtCase::Lower).as_deref(),
            Some("20260614_001.jpg")
        );
        assert_eq!(
            companion_new_name("DSC_0001", "DSC_0001.xmp", "20260614_001", ExtCase::Keep).as_deref(),
            Some("20260614_001.xmp")
        );
        assert_eq!(
            companion_new_name("DSC_0001", "DSC_0001.NEF.dop", "20260614_001", ExtCase::Lower).as_deref(),
            Some("20260614_001.nef.dop")
        );
    }

    /// The last step never replaces a file: if a target exists (outside the batch,
    /// or appeared since planning) the whole batch rolls back and both files survive.
    #[test]
    fn two_phase_rename_never_overwrites_an_existing_target() {
        let dir = std::env::temp_dir().join(format!("bv-batch-rename-noclobber-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let a = dir.join("A.NEF");
        let b = dir.join("B.NEF");
        let c = dir.join("C.NEF");
        fs::write(&a, b"content-A").unwrap();
        fs::write(&b, b"content-B").unwrap();
        fs::write(&c, b"content-C").unwrap();

        // C -> D is fine, A -> B would clobber B (not part of the batch).
        let pairs = vec![(c.clone(), dir.join("D.NEF")), (a.clone(), b.clone())];
        assert!(apply_rename_pairs(&pairs).is_err());
        assert_eq!(fs::read(&a).unwrap(), b"content-A");
        assert_eq!(fs::read(&b).unwrap(), b"content-B");
        assert_eq!(fs::read(&c).unwrap(), b"content-C", "earlier renames rolled back");
        assert!(!dir.join("D.NEF").exists());
        let names: Vec<_> = fs::read_dir(&dir).unwrap().flatten().map(|e| e.file_name()).collect();
        assert_eq!(names.len(), 3, "no staged temp files left: {names:?}");

        // Case-only rename (img -> IMG) still works on case-insensitive volumes.
        let lower = dir.join("img.nef");
        fs::write(&lower, b"x").unwrap();
        apply_rename_pairs(&[(lower.clone(), dir.join("IMG.nef"))]).unwrap();
        assert!(fs::read_dir(&dir).unwrap().flatten().any(|e| e.file_name() == "IMG.nef"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(feature = "culling")]
    #[test]
    fn a_folder_with_an_unfinished_cull_is_refused() {
        let dir = std::env::temp_dir().join(format!("bv-rename-unfinished-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join(".superpicky")).unwrap();
        fs::create_dir_all(dir.join("3star")).unwrap();
        let photo = dir.join("3star").join("A.NEF");
        fs::write(&photo, b"x").unwrap();
        fs::write(dir.join(".superpicky/report.db"), b"").unwrap();
        assert!(records::check(std::slice::from_ref(&photo)).is_ok());
        fs::write(
            dir.join(".superpicky/resume_state.json"),
            r#"{"version":1,"status":"running","pending_prefixes":["A"]}"#,
        )
        .unwrap();
        assert_eq!(records::check(&[photo]), Err(records::ERR_CULL_UNFINISHED.to_string()));
        let _ = fs::remove_dir_all(&dir);
    }

    /// The engine gets every renamed file of the batch; what it cannot do is reported, and
    /// the files keep their new names.
    #[cfg(all(unix, feature = "culling"))]
    #[test]
    fn culling_results_are_told_about_the_new_names() {
        let dir = crate::superpicky_run::tests::tmp("rename-records");
        let batch = dir.join("批次");
        fs::create_dir_all(batch.join(".superpicky")).unwrap();
        fs::write(batch.join(".superpicky/report.db"), b"").unwrap();
        fs::write(batch.join("A.NEF"), b"raw").unwrap();
        let script = |reply: &str| {
            crate::superpicky_run::tests::write_script(
                &dir,
                "engine.sh",
                &format!(
                    "#!/bin/sh\nif [ \"$1\" = version ]; then echo '{{\"version\":\"5\",\"api\":1,\"capabilities\":[\"rename-photos\"]}}'; exit 0; fi\necho \"$1 $2 $3 $5\" > '{0}/args'\ncp \"$4\" '{0}/map.json'\n{reply}\n",
                    dir.display()
                ),
            )
        };
        let ok = script(r#"echo '{"event":"done","status":"ok"}'"#);
        let cfg = records::Config { program: ok.to_string_lossy().into_owned(), prefix_args: vec![], lang: None };
        let store = Store::default();
        let records = Records { state: Arc::new(crate::superpicky_writeback::WritebackState::new()), cfg, keeper: None };
        let pair = (batch.join("A.NEF"), batch.join("山雀.NEF"));
        let (done, error) = rename_with_records(&store, &records, std::slice::from_ref(&pair)).unwrap();
        assert_eq!((done, error), (vec![pair.clone()], None));
        assert_eq!(
            fs::read_to_string(dir.join("args")).unwrap().trim(),
            format!("rename-photos {} --map --jsonl", batch.display())
        );
        let map: serde_json::Value = serde_json::from_str(&fs::read_to_string(dir.join("map.json")).unwrap()).unwrap();
        assert_eq!(map[0]["to"], pair.1.to_string_lossy().as_ref());

        script(r#"echo '{"event":"result","file":"山雀","ok":false,"error":"name_taken"}'; echo '{"event":"done","status":"partial"}'"#);
        let back = (pair.1.clone(), pair.0.clone());
        let (_, error) = rename_with_records(&store, &records, &[back]).unwrap();
        assert_eq!(error.as_deref(), Some("山雀: name_taken"));
        assert!(pair.0.exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn two_phase_rename_handles_chained_swap_and_undo() {
        let dir = std::env::temp_dir().join(format!(
            "bv-batch-rename-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        let a = dir.join("A.NEF");
        let b = dir.join("B.NEF");
        let c = dir.join("C.NEF");
        fs::write(&a, b"content-A").unwrap();
        fs::write(&b, b"content-B").unwrap();

        // Chained rename: A -> B, B -> C (would clobber without two-phase!)
        let pairs = vec![(a.clone(), b.clone()), (b.clone(), c.clone())];
        let undo = apply_rename_pairs(&pairs).unwrap();
        assert_eq!(undo.len(), 2);
        assert!(!a.exists());
        assert_eq!(fs::read(&b).unwrap(), b"content-A");
        assert_eq!(fs::read(&c).unwrap(), b"content-B");

        // Undo restores exact original files
        let rev: Vec<(PathBuf, PathBuf)> = undo.into_iter().map(|(old_p, new_p)| (new_p, old_p)).collect();
        apply_rename_pairs(&rev).unwrap();
        assert_eq!(fs::read(&a).unwrap(), b"content-A");
        assert_eq!(fs::read(&b).unwrap(), b"content-B");
        assert!(!c.exists());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn phase2_rollback_preserves_cyclic_and_chained_files() {
        let base = std::env::temp_dir().join(format!(
            "bv-batch-rename-rollback-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));

        // Case 1: cyclic swap A->B, B->A plus 3rd step C->EXISTING that fails in Phase 2.
        let dir1 = base.join("cycle");
        fs::create_dir_all(&dir1).unwrap();
        let a = dir1.join("A.NEF");
        let b = dir1.join("B.NEF");
        let c = dir1.join("C.NEF");
        let existing = dir1.join("EXISTING.NEF");
        fs::write(&a, b"orig-A-bytes").unwrap();
        fs::write(&b, b"orig-B-bytes").unwrap();
        fs::write(&c, b"orig-C-bytes").unwrap();
        fs::write(&existing, b"orig-EXISTING-bytes").unwrap();

        let pairs = vec![
            (a.clone(), b.clone()),
            (b.clone(), a.clone()),
            (c.clone(), existing.clone()),
        ];
        assert!(apply_rename_pairs(&pairs).is_err());
        assert_eq!(fs::read(&a).unwrap(), b"orig-A-bytes");
        assert_eq!(fs::read(&b).unwrap(), b"orig-B-bytes");
        assert_eq!(fs::read(&c).unwrap(), b"orig-C-bytes");
        assert_eq!(fs::read(&existing).unwrap(), b"orig-EXISTING-bytes");
        let left1: Vec<_> = fs::read_dir(&dir1).unwrap().flatten().collect();
        assert_eq!(left1.len(), 4, "no leftover temp files in cyclic rollback");

        // Case 2: chained rename A->B, B->C plus 3rd step C->EXISTING that fails in Phase 2.
        let dir2 = base.join("chain");
        fs::create_dir_all(&dir2).unwrap();
        let a2 = dir2.join("A.NEF");
        let b2 = dir2.join("B.NEF");
        let c2 = dir2.join("C.NEF");
        let ex2 = dir2.join("EXISTING.NEF");
        fs::write(&a2, b"chain-A").unwrap();
        fs::write(&b2, b"chain-B").unwrap();
        fs::write(&c2, b"chain-C").unwrap();
        fs::write(&ex2, b"chain-EXISTING").unwrap();

        let pairs2 = vec![
            (a2.clone(), b2.clone()),
            (b2.clone(), c2.clone()),
            (c2.clone(), ex2.clone()),
        ];
        assert!(apply_rename_pairs(&pairs2).is_err());
        assert_eq!(fs::read(&a2).unwrap(), b"chain-A");
        assert_eq!(fs::read(&b2).unwrap(), b"chain-B");
        assert_eq!(fs::read(&c2).unwrap(), b"chain-C");
        assert_eq!(fs::read(&ex2).unwrap(), b"chain-EXISTING");
        let left2: Vec<_> = fs::read_dir(&dir2).unwrap().flatten().collect();
        assert_eq!(left2.len(), 4, "no leftover temp files in chained rollback");

        let _ = fs::remove_dir_all(&base);
    }

    /// 看图版：SuperPicky 选过片的照片一个字节都不动。
    /// The viewer edition leaves photos culled by SuperPicky exactly as they are.
    #[cfg(not(feature = "culling"))]
    #[test]
    fn rename_refuses_superpicky_folder() {
        let tmp = crate::testutil::TempDir::new("rename-managed");
        let root = tmp.path().join("批次");
        let sub = root.join("3star");
        fs::create_dir_all(root.join(".superpicky")).unwrap();
        fs::create_dir_all(&sub).unwrap();
        fs::write(root.join(".superpicky/report.db"), b"").unwrap();
        for dir in [&root, &sub] {
            let files = [dir.join("A.NEF"), dir.join("A.xmp")];
            for f in &files {
                fs::write(f, f.to_string_lossy().as_bytes()).unwrap();
            }
            let state = |f: &PathBuf| (fs::read(f).unwrap(), fs::metadata(f).unwrap().modified().unwrap());
            let before: Vec<_> = files.iter().map(state).collect();
            let pairs = [(files[0].clone(), dir.join("B.NEF")), (files[1].clone(), dir.join("B.xmp"))];
            assert_eq!(
                rename_with_records(&Store::default(), &Records, &pairs).unwrap_err(),
                records::ERR_MANAGED_BY_SUPERPICKY
            );
            assert_eq!(files.iter().map(state).collect::<Vec<_>>(), before);
            assert!(!dir.join("B.NEF").exists() && !dir.join("B.xmp").exists());
        }
    }

    #[cfg(not(feature = "culling"))]
    #[test]
    fn rename_works_in_ordinary_folder() {
        let tmp = crate::testutil::TempDir::new("rename-plain");
        let pair = (tmp.path().join("A.NEF"), tmp.path().join("雪山.NEF"));
        fs::write(&pair.0, b"raw").unwrap();
        let (done, error) = rename_with_records(&Store::default(), &Records, std::slice::from_ref(&pair)).unwrap();
        assert_eq!((done, error), (vec![pair.clone()], None));
        assert_eq!(fs::read(&pair.1).unwrap(), b"raw");
        assert!(!pair.0.exists());
    }
}
