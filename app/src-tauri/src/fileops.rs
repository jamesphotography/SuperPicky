//! File and folder management operations with atomic File Bundle (primary + paired + sidecars) handling.
//!
//! Pure filesystem logic with no Tauri dependency, unit-tested against temp dirs.

use std::collections::HashSet;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;

use serde::{Deserialize, Serialize};
use walkdir::WalkDir;

use crate::staging::{copy_file_atomic, list_batches, sidecars_of};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Bundle {
    pub primary: PathBuf,
    /// Paired JPG/ORI + `.xmp` + `.dop` (deduplicated, existing files only).
    pub companions: Vec<PathBuf>,
}

impl Bundle {
    pub fn all_paths(&self) -> Vec<PathBuf> {
        let mut out = Vec::with_capacity(1 + self.companions.len());
        out.push(self.primary.clone());
        out.extend(self.companions.iter().cloned());
        out
    }
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct OpReport {
    pub succeeded: Vec<String>,
    pub skipped: Vec<String>,
    pub failed: Vec<(String, String)>,
}

#[derive(Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ConflictPolicy {
    Rename,
    Skip,
}

/// Collects a photo's full file bundle: primary + paired extensions (any case) + `.xmp`/`.dop` via `staging::sidecars_of`.
pub fn collect_bundle(primary: &Path, paired_exts: &[String]) -> Bundle {
    let mut seen = HashSet::new();
    seen.insert(primary.to_path_buf());
    let mut companions = Vec::new();

    if !paired_exts.is_empty()
        && let (Some(dir), Some(stem)) = (primary.parent(), primary.file_stem().and_then(|s| s.to_str()))
        && let Ok(rd) = fs::read_dir(dir)
    {
        for entry in rd.flatten() {
            if !entry.file_type().is_ok_and(|t| t.is_file()) {
                continue;
            }
            let p = entry.path();
            if seen.contains(&p) {
                continue;
            }
            let same_stem = p
                .file_stem()
                .and_then(|s| s.to_str())
                .is_some_and(|s| s.eq_ignore_ascii_case(stem));
            let ext_match = p
                .extension()
                .and_then(|e| e.to_str())
                .is_some_and(|e| paired_exts.iter().any(|want| e.eq_ignore_ascii_case(want)));
            if same_stem && ext_match {
                seen.insert(p.clone());
                companions.push(p);
            }
        }
    }

    for sc in sidecars_of(primary) {
        if sc.is_file() && seen.insert(sc.clone()) {
            companions.push(sc);
        }
    }

    companions.sort();
    Bundle { primary: primary.to_path_buf(), companions }
}

/// Computes the renamed file name for a bundle member when applying suffix `-{k}` (k >= 2).
///
/// For `primary = DSC_1.NEF`:
/// - `DSC_1.NEF` -> `DSC_1-2.NEF`
/// - `DSC_1.JPG` -> `DSC_1-2.JPG`
/// - `DSC_1.xmp` -> `DSC_1-2.xmp`
/// - `DSC_1.NEF.dop` -> `DSC_1-2.NEF.dop`
fn renamed_member(primary_stem: &str, primary_name: &str, member: &Path, suffix: Option<u32>) -> Option<String> {
    let name = member.file_name()?.to_str()?;
    let Some(k) = suffix else {
        return Some(name.to_string());
    };
    // `.dop` follows the full primary file name: `<stem>.<ext>.dop` -> `<stem>-k.<ext>.dop`.
    if name.len() > primary_name.len()
        && name[..primary_name.len()].eq_ignore_ascii_case(primary_name)
        && name[primary_name.len()..].starts_with('.')
    {
        let tail = &name[primary_name.len()..]; // e.g. ".dop"
        let p_tail = &primary_name[primary_stem.len()..]; // e.g. ".NEF"
        return Some(format!("{primary_stem}-{k}{p_tail}{tail}"));
    }
    // Primary or same-stem companion (`<stem>.<ext>` -> `<stem>-k.<ext>`).
    if name.len() >= primary_stem.len() && name[..primary_stem.len()].eq_ignore_ascii_case(primary_stem) {
        let rest = &name[primary_stem.len()..];
        return Some(format!("{primary_stem}-{k}{rest}"));
    }
    let stem = member.file_stem().and_then(|s| s.to_str()).unwrap_or(name);
    match member.extension().and_then(|e| e.to_str()) {
        Some(ext) => Some(format!("{stem}-{k}.{ext}")),
        None => Some(format!("{stem}-{k}")),
    }
}

/// Plans `(src, dst)` pairs for every file in `bundle`, resolving collisions consistently for the whole bundle.
pub fn plan_bundle_targets(bundle: &Bundle, dest_dir: &Path, policy: ConflictPolicy) -> Option<Vec<(PathBuf, PathBuf)>> {
    let primary_name = bundle.primary.file_name()?.to_str()?;
    let primary_stem = bundle.primary.file_stem().and_then(|s| s.to_str()).unwrap_or(primary_name);
    let all = bundle.all_paths();

    let build = |suffix: Option<u32>| -> Option<Vec<(PathBuf, PathBuf)>> {
        let mut pairs = Vec::with_capacity(all.len());
        for src in &all {
            let new_name = renamed_member(primary_stem, primary_name, src, suffix)?;
            pairs.push((src.clone(), dest_dir.join(new_name)));
        }
        Some(pairs)
    };

    let base = build(None)?;
    if base.iter().all(|(_, dst)| !dst.exists()) {
        return Some(base);
    }
    if policy == ConflictPolicy::Skip {
        return None;
    }
    for k in 2u32..=999 {
        let cand = build(Some(k))?;
        if cand.iter().all(|(_, dst)| !dst.exists()) {
            return Some(cand);
        }
    }
    None
}

fn copy_one(src: &Path, dst: &Path) -> io::Result<()> {
    let size = fs::metadata(src)?.len();
    let cancel = AtomicBool::new(false);
    let mut done = 0u64;
    copy_file_atomic(src, dst, size, &cancel, &mut done, size, &mut |_, _| {})?;
    Ok(())
}

/// Copies a whole bundle to `pairs`; if any file fails, removes any already-copied targets.
fn copy_bundle_pairs(pairs: &[(PathBuf, PathBuf)]) -> io::Result<()> {
    let mut created: Vec<&Path> = Vec::with_capacity(pairs.len());
    for (src, dst) in pairs {
        if let Err(e) = copy_one(src, dst) {
            for p in created {
                let _ = fs::remove_file(p);
            }
            return Err(e);
        }
        created.push(dst.as_path());
    }
    Ok(())
}

/// Cross-device move: copy & verify the entire bundle first; only remove sources once every file succeeded.
pub(crate) fn move_bundle_via_copy(pairs: &[(PathBuf, PathBuf)]) -> io::Result<()> {
    copy_bundle_pairs(pairs)?;
    for (src, _) in pairs {
        fs::remove_file(src)?;
    }
    Ok(())
}

fn is_cross_device(e: &io::Error) -> bool {
    #[cfg(unix)]
    {
        e.raw_os_error() == Some(libc::EXDEV)
    }
    #[cfg(not(unix))]
    {
        let _ = e;
        false
    }
}

fn move_bundle_pairs(pairs: &[(PathBuf, PathBuf)]) -> io::Result<()> {
    let mut moved: Vec<(&Path, &Path)> = Vec::with_capacity(pairs.len());
    for (src, dst) in pairs {
        if let Some(parent) = dst.parent() {
            fs::create_dir_all(parent)?;
        }
        match fs::rename(src, dst) {
            Ok(()) => moved.push((src.as_path(), dst.as_path())),
            Err(e) if moved.is_empty() && is_cross_device(&e) => {
                return move_bundle_via_copy(pairs);
            }
            Err(e) => {
                // Roll back any already-renamed companions on the same volume.
                for (orig, new_p) in moved.into_iter().rev() {
                    let _ = fs::rename(new_p, orig);
                }
                return Err(e);
            }
        }
    }
    Ok(())
}

fn label_of(p: &Path) -> String {
    p.file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| p.to_string_lossy().into_owned())
}

pub fn copy_bundles(bundles: &[Bundle], dest_dir: &Path, policy: ConflictPolicy) -> OpReport {
    let mut report = OpReport::default();
    if let Err(e) = fs::create_dir_all(dest_dir) {
        for b in bundles {
            report.failed.push((label_of(&b.primary), e.to_string()));
        }
        return report;
    }
    for b in bundles {
        let lbl = label_of(&b.primary);
        let Some(pairs) = plan_bundle_targets(b, dest_dir, policy) else {
            report.skipped.push(lbl);
            continue;
        };
        match copy_bundle_pairs(&pairs) {
            Ok(()) => report.succeeded.push(lbl),
            Err(e) => report.failed.push((lbl, e.to_string())),
        }
    }
    report
}

pub fn move_bundles(bundles: &[Bundle], dest_dir: &Path, policy: ConflictPolicy) -> OpReport {
    let mut report = OpReport::default();
    if let Err(e) = fs::create_dir_all(dest_dir) {
        for b in bundles {
            report.failed.push((label_of(&b.primary), e.to_string()));
        }
        return report;
    }
    for b in bundles {
        let lbl = label_of(&b.primary);
        if b.primary.parent() == Some(dest_dir) {
            report.skipped.push(lbl);
            continue;
        }
        let Some(pairs) = plan_bundle_targets(b, dest_dir, policy) else {
            report.skipped.push(lbl);
            continue;
        };
        match move_bundle_pairs(&pairs) {
            Ok(()) => report.succeeded.push(lbl),
            Err(e) => report.failed.push((lbl, e.to_string())),
        }
    }
    report
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PartialTrashFailure {
    pub label: String,
    /// Files still remaining on disk that failed to move to trash.
    pub remaining: Vec<String>,
    /// How many files in this bundle were already moved to trash before failure.
    pub partial_trashed: usize,
    pub error: String,
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct TrashReport {
    pub trashed: Vec<String>,
    /// Bundles whose OS trash failed — never auto-deleted.
    pub need_permanent: Vec<PartialTrashFailure>,
}

fn validate_folder_name(name: &str) -> io::Result<&str> {
    let trimmed = name.trim();
    if trimmed.is_empty()
        || trimmed == "."
        || trimmed == ".."
        || trimmed.chars().any(|c| matches!(c, '/' | '\\' | ':' | '\0') || c.is_control())
    {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "invalid folder name"));
    }
    Ok(trimmed)
}

pub fn create_folder(parent: &Path, name: &str) -> io::Result<PathBuf> {
    let valid = validate_folder_name(name)?;
    let dst = parent.join(valid);
    fs::create_dir(&dst)?;
    Ok(dst)
}

pub fn rename_folder(folder: &Path, new_name: &str) -> io::Result<PathBuf> {
    let valid = validate_folder_name(new_name)?;
    let parent = folder
        .parent()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "cannot rename root folder"))?;
    let dst = parent.join(valid);
    if dst.exists() {
        return Err(io::Error::new(io::ErrorKind::AlreadyExists, "target folder already exists"));
    }
    fs::rename(folder, &dst)?;
    Ok(dst)
}

/// Counts regular files inside `folder` (bounded) for permanent-delete confirmation dialogs.
pub fn count_files_in_folder(folder: &Path) -> usize {
    WalkDir::new(folder)
        .max_depth(8)
        .follow_links(false)
        .into_iter()
        .take(50_000)
        .flatten()
        .filter(|e| e.file_type().is_file())
        .count()
}

/// Returns names of non-broken staging batches whose `source_root` is `folder` or inside it.
pub fn affected_batches(workspace: &Path, folder: &Path) -> Vec<String> {
    list_batches(workspace)
        .into_iter()
        .filter(|b| !b.broken)
        .filter(|b| {
            b.source_root
                .as_deref()
                .is_some_and(|sr| Path::new(sr).starts_with(folder))
        })
        .map(|b| b.name)
        .collect()
}

fn os_trash_paths(paths: &[PathBuf]) -> Result<(), String> {
    let mut ctx = trash::TrashContext::new();
    #[cfg(target_os = "macos")]
    {
        use trash::macos::{DeleteMethod, TrashContextExtMacos};
        ctx.set_delete_method(DeleteMethod::NsFileManager);
    }
    ctx.delete_all(paths).map_err(|e| e.to_string())
}

fn trash_bundles_with<F>(bundles: &[Bundle], mut trash_fn: F) -> TrashReport
where
    F: FnMut(&[PathBuf]) -> Result<(), String>,
{
    let mut report = TrashReport::default();
    for b in bundles {
        let lbl = label_of(&b.primary);
        let all = b.all_paths();
        match trash_fn(&all) {
            Ok(()) => report.trashed.push(lbl),
            Err(error) => {
                // Only list files that still exist on disk; count any that already went to trash.
                let mut remaining = Vec::new();
                let mut partial_trashed = 0usize;
                for p in &all {
                    if p.exists() {
                        remaining.push(p.to_string_lossy().into_owned());
                    } else {
                        partial_trashed += 1;
                    }
                }
                if remaining.is_empty() {
                    report.trashed.push(lbl);
                } else {
                    report.need_permanent.push(PartialTrashFailure {
                        label: lbl,
                        remaining,
                        partial_trashed,
                        error,
                    });
                }
            }
        }
    }
    report
}

pub fn trash_bundles(bundles: &[Bundle]) -> TrashReport {
    trash_bundles_with(bundles, os_trash_paths)
}

pub fn delete_paths_permanently(paths: &[PathBuf]) -> OpReport {
    let mut report = OpReport::default();
    for p in paths {
        let lbl = label_of(p);
        if !p.exists() {
            report.skipped.push(lbl);
            continue;
        }
        match fs::remove_file(p) {
            Ok(()) => report.succeeded.push(lbl),
            Err(e) => report.failed.push((lbl, e.to_string())),
        }
    }
    report
}

pub fn trash_folder(folder: &Path) -> Result<(), String> {
    os_trash_paths(&[folder.to_path_buf()])
}

pub fn delete_folder_permanently(folder: &Path) -> io::Result<()> {
    fs::remove_dir_all(folder)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, SystemTime};

    fn tmp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("bv-fileops-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn collect_bundle_gathers_paired_and_sidecars() {
        let dir = tmp("collect");
        let nef = dir.join("A.NEF");
        let jpg = dir.join("A.JPG");
        let xmp = dir.join("A.XMP");
        let dop = dir.join("A.nef.DOP");
        let other = dir.join("B.NEF");
        for f in [&nef, &jpg, &xmp, &dop, &other] {
            fs::write(f, b"x").unwrap();
        }

        let b = collect_bundle(&nef, &["jpg".into()]);
        assert_eq!(b.primary, nef);
        assert_eq!(b.companions.len(), 3);
        assert!(b.companions.contains(&jpg));
        assert!(b.companions.contains(&xmp));
        assert!(b.companions.contains(&dop));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn copy_preserves_mtime_and_bundle_renames_together() {
        let dir = tmp("copy-rename");
        let src = dir.join("src");
        let dst = dir.join("dst");
        fs::create_dir_all(&src).unwrap();
        fs::create_dir_all(&dst).unwrap();

        let nef = src.join("DSC_1.NEF");
        let jpg = src.join("DSC_1.JPG");
        let xmp = src.join("DSC_1.xmp");
        let dop = src.join("DSC_1.NEF.dop");
        fs::write(&nef, b"raw-data").unwrap();
        fs::write(&jpg, b"jpg-data").unwrap();
        fs::write(&xmp, b"<xmp/>").unwrap();
        fs::write(&dop, b"dop-data").unwrap();

        // Set a distinct historical mtime on the primary file.
        let past = SystemTime::UNIX_EPOCH + Duration::from_secs(1_700_000_000);
        fs::OpenOptions::new().write(true).open(&nef).unwrap().set_modified(past).unwrap();

        // Pre-populate a collision in dest.
        fs::write(dst.join("DSC_1.NEF"), b"existing").unwrap();

        let b = collect_bundle(&nef, &["jpg".into()]);
        let rep = copy_bundles(&[b], &dst, ConflictPolicy::Rename);
        assert_eq!(rep.succeeded, vec!["DSC_1.NEF"]);
        assert!(rep.failed.is_empty());

        let copied_nef = dst.join("DSC_1-2.NEF");
        assert!(copied_nef.is_file());
        assert!(dst.join("DSC_1-2.JPG").is_file());
        assert!(dst.join("DSC_1-2.xmp").is_file());
        assert!(dst.join("DSC_1-2.NEF.dop").is_file());
        assert_eq!(fs::read(dst.join("DSC_1.NEF")).unwrap(), b"existing");

        let copied_mtime = fs::metadata(&copied_nef).unwrap().modified().unwrap();
        let diff = copied_mtime.duration_since(past).or_else(|_| past.duration_since(copied_mtime)).unwrap();
        assert!(diff < Duration::from_secs(2), "mtime not preserved: diff={diff:?}");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn move_bundle_same_volume_moves_all_companions() {
        let dir = tmp("move-same");
        let src = dir.join("src");
        let dst = dir.join("dst");
        fs::create_dir_all(&src).unwrap();
        fs::create_dir_all(&dst).unwrap();

        let nef = src.join("A.NEF");
        let xmp = src.join("A.xmp");
        let dop = src.join("A.NEF.dop");
        fs::write(&nef, b"raw").unwrap();
        fs::write(&xmp, b"xmp").unwrap();
        fs::write(&dop, b"dop").unwrap();

        let b = collect_bundle(&nef, &[]);
        let rep = move_bundles(&[b], &dst, ConflictPolicy::Rename);
        assert_eq!(rep.succeeded, vec!["A.NEF"]);
        assert!(rep.failed.is_empty());
        assert!(!nef.exists() && !xmp.exists() && !dop.exists());
        assert!(dst.join("A.NEF").is_file() && dst.join("A.xmp").is_file() && dst.join("A.NEF.dop").is_file());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn move_bundle_cross_device_rolls_back_on_error() {
        let dir = tmp("move-xdev");
        let src = dir.join("src");
        let dst = dir.join("dst");
        fs::create_dir_all(&src).unwrap();
        fs::create_dir_all(&dst).unwrap();

        let nef = src.join("A.NEF");
        let xmp = src.join("A.xmp");
        fs::write(&nef, b"raw").unwrap();
        fs::write(&xmp, b"xmp").unwrap();

        // Force the second file copy to fail by pointing its destination inside a regular file.
        let blocker = dst.join("blocker");
        fs::write(&blocker, b"not-a-dir").unwrap();
        let pairs = vec![
            (nef.clone(), dst.join("A.NEF")),
            (xmp.clone(), blocker.join("A.xmp")),
        ];

        assert!(move_bundle_via_copy(&pairs).is_err());
        // Already-copied target must be cleaned up, and all source files must stay intact.
        assert!(!dst.join("A.NEF").exists());
        assert!(nef.is_file() && xmp.is_file());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn skip_policy_skips_existing() {
        let dir = tmp("skip");
        let src = dir.join("src");
        let dst = dir.join("dst");
        fs::create_dir_all(&src).unwrap();
        fs::create_dir_all(&dst).unwrap();

        let nef = src.join("A.NEF");
        fs::write(&nef, b"new").unwrap();
        fs::write(dst.join("A.NEF"), b"old").unwrap();

        let b = collect_bundle(&nef, &[]);
        let rep = copy_bundles(&[b], &dst, ConflictPolicy::Skip);
        assert_eq!(rep.skipped, vec!["A.NEF"]);
        assert!(rep.succeeded.is_empty());
        assert_eq!(fs::read(dst.join("A.NEF")).unwrap(), b"old");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn create_and_rename_folder_validates_names() {
        let dir = tmp("folder-ops");
        assert!(create_folder(&dir, "").is_err());
        assert!(create_folder(&dir, "..").is_err());
        assert!(create_folder(&dir, "a/b").is_err());
        assert!(create_folder(&dir, "a:b").is_err());

        let created = create_folder(&dir, "鸻鹬").unwrap();
        assert!(created.is_dir());
        assert!(create_folder(&dir, "鸻鹬").is_err());

        let renamed = rename_folder(&created, "鸻鹬 2").unwrap();
        assert!(!created.exists() && renamed.is_dir());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn affected_batches_matches_folder_and_descendants() {
        let dir = tmp("affected");
        let ws = dir.join("ws");
        let root_a = dir.join("photos/a");
        let sub_a = root_a.join("child");
        let sibling_ab = dir.join("photos/ab");
        fs::create_dir_all(&sub_a).unwrap();
        fs::create_dir_all(&sibling_ab).unwrap();
        let f1 = sub_a.join("1.NEF");
        let f2 = sibling_ab.join("2.NEF");
        fs::write(&f1, b"x").unwrap();
        fs::write(&f2, b"x").unwrap();

        let cancel = AtomicBool::new(false);
        crate::staging::create_batch(&ws, "b-sub", &sub_a, "DxO", &[f1], &cancel, &mut |_, _| {}).unwrap();
        crate::staging::create_batch(&ws, "b-sib", &sibling_ab, "DxO", &[f2], &cancel, &mut |_, _| {}).unwrap();

        let hit = affected_batches(&ws, &root_a);
        assert_eq!(hit, vec!["b-sub".to_string()]);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn trash_failure_never_deletes_permanently() {
        let dir = tmp("trash-fail");
        let nef = dir.join("A.NEF");
        let xmp = dir.join("A.xmp");
        fs::write(&nef, b"raw").unwrap();
        fs::write(&xmp, b"xmp").unwrap();
        let b = collect_bundle(&nef, &[]);

        // Full failure: both files stay on disk, reported in need_permanent.
        let rep = trash_bundles_with(std::slice::from_ref(&b), |_| Err("no trash on volume".into()));
        assert!(rep.trashed.is_empty());
        assert_eq!(rep.need_permanent.len(), 1);
        assert_eq!(rep.need_permanent[0].partial_trashed, 0);
        assert_eq!(rep.need_permanent[0].remaining.len(), 2);
        assert!(nef.is_file() && xmp.is_file());

        // Partial failure: simulate primary moved to trash, sidecar failed.
        let rep2 = trash_bundles_with(std::slice::from_ref(&b), |paths| {
            fs::remove_file(&paths[0]).unwrap();
            Err("partial failure".into())
        });
        assert_eq!(rep2.need_permanent.len(), 1);
        assert_eq!(rep2.need_permanent[0].partial_trashed, 1);
        assert_eq!(rep2.need_permanent[0].remaining, vec![xmp.to_string_lossy().into_owned()]);
        assert!(xmp.is_file());

        // Explicit permanent delete removes the remaining file.
        let del = delete_paths_permanently(std::slice::from_ref(&xmp));
        assert_eq!(del.succeeded, vec!["A.xmp"]);
        assert!(!xmp.exists());

        let _ = fs::remove_dir_all(&dir);
    }
}
