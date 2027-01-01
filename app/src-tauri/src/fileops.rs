//! File and folder management operations with atomic File Bundle (primary + paired + sidecars) handling.
//!
//! Pure filesystem logic with no Tauri dependency, unit-tested against temp dirs.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::Instant;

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

fn read_back_xxh3(path: &Path) -> io::Result<u64> {
    hash_file_xxh3(path, &AtomicBool::new(false), &mut |_| {}).map(|(_, h)| h)
}

/// 复制一个文件：先写到隐藏的临时名并落盘，再绕过缓存读回核对内容，一致才改成正式名。
/// 出错时不留下任何文件，也不覆盖已有文件。
/// Copies one file through a hidden sibling: synced, read back past the OS cache, and renamed into
/// place only if the content matches. Leaves nothing behind on error and never overwrites.
#[cfg(feature = "culling")]
pub(crate) fn copy_verified(src: &Path, dst: &Path) -> io::Result<()> {
    copy_verified_with(src, dst, &read_back_xxh3)
}

fn copy_verified_with(src: &Path, dst: &Path, read_back: &dyn Fn(&Path) -> io::Result<u64>) -> io::Result<()> {
    // Copy to a unique hidden sibling (create_new), verify it, then rename into
    // place: a crash never leaves a half-written file under the real name.
    let tmp = crate::ingest::temp_sibling_for(dst)?;
    let res = (|| -> io::Result<()> {
        let (_, src_hash) = copy_file_xxh3(src, &tmp, &AtomicBool::new(false), &mut |_| {})?;
        if read_back(&tmp)? != src_hash {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                format!("verify failed for {}: copy differs from the original", dst.display()),
            ));
        }
        // Planning checked the name was free; refuse one that appeared since.
        if fs::symlink_metadata(dst).is_ok() {
            return Err(io::Error::new(
                io::ErrorKind::AlreadyExists,
                format!("destination already exists: {}", dst.display()),
            ));
        }
        fs::rename(&tmp, dst)
    })();
    if res.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    res
}

/// Cross-device move: copy the entire bundle and read every copy back (uncached)
/// against the source's xxh3; only then remove the sources.
pub(crate) fn move_bundle_via_copy(pairs: &[(PathBuf, PathBuf)]) -> io::Result<()> {
    move_bundle_via_copy_with(pairs, &read_back_xxh3)
}

/// `move_bundle_via_copy` with the read-back hash supplied (tests inject a corrupt one).
fn move_bundle_via_copy_with(pairs: &[(PathBuf, PathBuf)], read_back: &dyn Fn(&Path) -> io::Result<u64>) -> io::Result<()> {
    let mut created: Vec<&Path> = Vec::with_capacity(pairs.len());
    for (src, dst) in pairs {
        if let Err(e) = copy_verified_with(src, dst, read_back) {
            for p in created {
                let _ = fs::remove_file(p);
            }
            return Err(e);
        }
        created.push(dst.as_path());
    }
    for (src, _) in pairs {
        fs::remove_file(src)?;
    }
    Ok(())
}

fn is_cross_device(e: &io::Error) -> bool {
    #[cfg(unix)]
    {
        e.raw_os_error() == Some(libc::EXDEV) || e.kind() == io::ErrorKind::CrossesDevices
    }
    #[cfg(windows)]
    {
        // ERROR_NOT_SAME_DEVICE = 17
        e.raw_os_error() == Some(17) || e.kind() == io::ErrorKind::CrossesDevices
    }
    #[cfg(not(any(unix, windows)))]
    {
        e.kind() == io::ErrorKind::CrossesDevices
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

/// 每处理一项之前调用：已处理数、总数、这一项的文件名。
/// Called before each item is handled: how many are done, the total, and this item's file name.
pub type ProgressFn<'a> = &'a mut dyn FnMut(usize, usize, &str);

pub fn copy_bundles(bundles: &[Bundle], dest_dir: &Path, policy: ConflictPolicy, on_progress: ProgressFn) -> OpReport {
    let mut report = OpReport::default();
    if let Err(e) = fs::create_dir_all(dest_dir) {
        for b in bundles {
            report.failed.push((label_of(&b.primary), e.to_string()));
        }
        return report;
    }
    for (i, b) in bundles.iter().enumerate() {
        let lbl = label_of(&b.primary);
        on_progress(i, bundles.len(), &lbl);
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

pub fn move_bundles(bundles: &[Bundle], dest_dir: &Path, policy: ConflictPolicy, on_progress: ProgressFn) -> OpReport {
    let mut report = OpReport::default();
    if let Err(e) = fs::create_dir_all(dest_dir) {
        for b in bundles {
            report.failed.push((label_of(&b.primary), e.to_string()));
        }
        return report;
    }
    for (i, b) in bundles.iter().enumerate() {
        let lbl = label_of(&b.primary);
        on_progress(i, bundles.len(), &lbl);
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

pub(crate) fn os_trash_paths(paths: &[PathBuf]) -> Result<(), String> {
    #[allow(unused_mut)]
    let mut ctx = trash::TrashContext::new();
    #[cfg(target_os = "macos")]
    {
        use trash::macos::{DeleteMethod, TrashContextExtMacos};
        ctx.set_delete_method(DeleteMethod::NsFileManager);
    }
    ctx.delete_all(paths).map_err(|e| e.to_string())
}

pub(crate) fn trash_bundles_with<F>(bundles: &[Bundle], on_progress: ProgressFn, mut trash_fn: F) -> TrashReport
where
    F: FnMut(&[PathBuf]) -> Result<(), String>,
{
    let mut report = TrashReport::default();
    for (i, b) in bundles.iter().enumerate() {
        let lbl = label_of(&b.primary);
        on_progress(i, bundles.len(), &lbl);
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

pub fn trash_bundles(bundles: &[Bundle], on_progress: ProgressFn) -> TrashReport {
    trash_bundles_with(bundles, on_progress, os_trash_paths)
}

pub fn delete_paths_permanently(paths: &[PathBuf], on_progress: ProgressFn) -> OpReport {
    let mut report = OpReport::default();
    for (i, p) in paths.iter().enumerate() {
        let lbl = label_of(p);
        on_progress(i, paths.len(), &lbl);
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

/// Every file in `folder` and below.
pub fn files_below(folder: &Path) -> Vec<PathBuf> {
    WalkDir::new(folder).into_iter().flatten().filter(|e| e.file_type().is_file()).map(|e| e.into_path()).collect()
}

pub fn trash_folder(folder: &Path) -> Result<(), String> {
    guard_deletable_folder(folder).map_err(|e| e.to_string())?;
    os_trash_paths(&[folder.to_path_buf()])
}

pub fn delete_folder_permanently(folder: &Path) -> io::Result<()> {
    guard_deletable_folder(folder)?;
    fs::remove_dir_all(folder)
}

/// Folders that are never trashed or deleted whatever the front end asks:
/// the system's own and the user's standard ones (the photo folders inside them are fine).
const PROTECTED_EXACT: &[&str] = &[
    "/", "/Users", "/Volumes", "/private", "/private/var", "/private/tmp", "/tmp", "/var", "/opt", "/cores", "/Network",
    "/home", "/mnt", "/media", "/root", "/srv",
];
/// System trees: refused together with everything inside them.
const PROTECTED_TREES: &[&str] =
    &["/System", "/Library", "/Applications", "/bin", "/sbin", "/usr", "/etc", "/private/etc", "/dev", "/boot", "/proc"];
/// The user's standard folders (direct children of home).
const HOME_STANDARD: &[&str] = &[
    "Desktop", "Documents", "Downloads", "Pictures", "Movies", "Music", "Library", "Applications", "Public", "Sites",
    // Windows 用户目录下的标准文件夹 / Windows standard folders of the home folder.
    "AppData", "Videos", "OneDrive",
];
/// Windows 系统目录（盘符根下的第一级，不分大小写）：连同其内部一律拒删。
/// Windows system folders (first level under a drive root, case-insensitive): refused with everything inside.
const WINDOWS_SYSTEM_TREES: &[&str] = &[
    "Windows",
    "Program Files",
    "Program Files (x86)",
    "ProgramData",
    "$Recycle.Bin",
    "System Volume Information",
    "Recovery",
    "Boot",
    "PerfLogs",
];
/// Windows 盘符根下只拒绝本身的目录（里面的用户目录由 home 规则处理）。
/// Windows folders refused only themselves (the home folders inside follow the home rules).
const WINDOWS_SYSTEM_EXACT: &[&[&str]] = &[&["Users"], &["Users", "Public"], &["Users", "Default"], &["Users", "All Users"]];

/// 按路径文字判断是不是 Windows 系统目录（`None`：不是）。接受 `C:\x`、`C:/x`、`\\?\C:\x` 写法，
/// 网络路径（`\\server\share`）和非盘符路径一律返回 `None`。只看文字，所以各平台都能测试。
///
/// 参数:
/// path (&str): 要判断的路径文字
///
/// 返回:
/// Option<&'static str>: 拒绝原因；`None` 表示不是系统目录
///
/// Whether `path` names a Windows system folder, judged on the text (`None`: it does not).
/// Accepts `C:\x`, `C:/x` and `\\?\C:\x`; network paths and paths without a drive return `None`.
/// Text only, so it is tested on every platform.
#[cfg_attr(not(windows), allow(dead_code))]
fn windows_system_folder_reason(path: &str) -> Option<&'static str> {
    let s = path.replace('/', "\\");
    let s = s.strip_prefix(r"\\?\").unwrap_or(&s);
    let b = s.as_bytes();
    if b.len() < 3 || !b[0].is_ascii_alphabetic() || b[1] != b':' || b[2] != b'\\' {
        return None;
    }
    let segs: Vec<&str> = s[3..].split('\\').filter(|x| !x.is_empty()).collect();
    let first = segs.first()?;
    if WINDOWS_SYSTEM_TREES.iter().any(|t| t.eq_ignore_ascii_case(first)) {
        return Some("a Windows system folder");
    }
    if WINDOWS_SYSTEM_EXACT
        .iter()
        .any(|e| e.len() == segs.len() && e.iter().zip(&segs).all(|(a, b)| a.eq_ignore_ascii_case(b)))
    {
        return Some("a Windows system folder");
    }
    None
}

/// Why `path` must not be deleted, judged on the path text alone (`None`: an ordinary folder).
fn protected_folder_reason(path: &Path, home: Option<&Path>) -> Option<&'static str> {
    use std::path::Component;
    if !path.is_absolute() {
        return Some("not an absolute path");
    }
    if path.components().any(|c| matches!(c, Component::ParentDir | Component::CurDir)) {
        return Some("path contains . or ..");
    }
    if path.parent().is_none() {
        return Some("a drive or volume root");
    }
    if PROTECTED_EXACT.iter().any(|p| path == Path::new(p)) || PROTECTED_TREES.iter().any(|p| path.starts_with(p)) {
        return Some("a system folder");
    }
    #[cfg(windows)]
    if let Some(why) = path.to_str().and_then(windows_system_folder_reason) {
        return Some(why);
    }
    if let Some(home) = home {
        if path == home || home.starts_with(path) {
            return Some("the home folder or one that contains it");
        }
        if path.parent() == Some(home)
            && path.file_name().and_then(|n| n.to_str()).is_some_and(|n| HOME_STANDARD.iter().any(|s| s.eq_ignore_ascii_case(n)))
        {
            return Some("a standard folder of the home folder");
        }
    }
    None
}

/// Checks a folder before trash / permanent delete. The front end confirms first;
/// this is the backstop if it ever passes a wrong path: no system or standard
/// folders (also through symlinked parents), no volume roots, no symlinks.
fn guard_deletable_folder(path: &Path) -> io::Result<()> {
    let refuse = |why: &str| io::Error::new(io::ErrorKind::PermissionDenied, format!("refusing to delete {}: {why}", path.display()));
    let home = crate::folders::home();
    let home_real = home.as_deref().and_then(|h| fs::canonicalize(h).ok());
    if let Some(why) = protected_folder_reason(path, home.as_deref()) {
        return Err(refuse(why));
    }
    let meta = fs::symlink_metadata(path)?;
    if meta.file_type().is_symlink() {
        return Err(refuse("it is a symbolic link"));
    }
    if !meta.is_dir() {
        return Err(refuse("not a folder"));
    }
    // The same rules on the real location (a symlinked or firmlinked parent).
    let parent = path.parent().ok_or_else(|| refuse("a drive or volume root"))?;
    let parent_real = fs::canonicalize(parent)?;
    let real = parent_real.join(path.file_name().ok_or_else(|| refuse("no folder name"))?);
    if let Some(why) = protected_folder_reason(&real, home_real.as_deref()) {
        return Err(refuse(why));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if fs::metadata(&parent_real)?.dev() != meta.dev() {
            return Err(refuse("the root of a volume"));
        }
    }
    Ok(())
}

#[derive(Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum FolderConflictStrategy {
    Error,
    Rename,
    Merge,
    Replace,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct FolderMovePreflight {
    pub src: String,
    pub dest: String,
    pub same_volume: bool,
    pub file_count: usize,
    pub dir_count: usize,
    pub total_bytes: u64,
    pub target_exists: bool,
    pub target_is_dir: bool,
    pub target_file_count: usize,
    pub suggested_rename_dest: Option<String>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct FolderMoveResult {
    pub dest: String,
    pub moved_files: usize,
    pub skipped_files: usize,
    pub source_removed: bool,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct FolderMoveProgress {
    pub phase: String, // "copying" | "verifying"
    pub files_done: usize,
    pub files_total: usize,
    pub bytes_done: u64,
    pub bytes_total: u64,
    pub current_file: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct VerifiedEntry {
    pub src_rel: String,
    pub len: u64,
    pub mtime_ms: Option<i64>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct FolderCopyVerifyReport {
    pub src: String,
    pub dest: String,
    pub verified_files: usize,
    pub skipped_files: usize,
    pub verified_dirs: usize,
    pub total_bytes: u64,
    pub verified: Vec<VerifiedEntry>,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RemoveVerifiedResult {
    pub removed: usize,
    pub changed: usize,
    pub source_removed: bool,
}

fn system_time_to_ms(t: std::time::SystemTime) -> Option<i64> {
    match t.duration_since(std::time::UNIX_EPOCH) {
        Ok(d) => i64::try_from(d.as_millis()).ok(),
        Err(e) => i64::try_from(e.duration().as_millis()).ok().map(|v| -v),
    }
}

/// Validates structural invariants of moving `src` into `dest_parent` (without rejecting an existing target).
fn validate_folder_move_paths(src: &Path, dest_parent: &Path) -> io::Result<PathBuf> {
    if !src.is_dir() {
        return Err(io::Error::new(io::ErrorKind::NotFound, "source folder does not exist"));
    }
    if !dest_parent.is_dir() {
        return Err(io::Error::new(io::ErrorKind::NotFound, "destination folder does not exist"));
    }
    let src_name = src
        .file_name()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "cannot move root folder"))?;
    if src.parent().is_none() {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "cannot move root folder"));
    }

    let canon_src = fs::canonicalize(src)?;
    let canon_dest = fs::canonicalize(dest_parent)?;
    if canon_src.parent() == Some(canon_dest.as_path()) {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "folder is already in destination"));
    }
    if canon_dest == canon_src || canon_dest.starts_with(&canon_src) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "cannot move folder into itself or its subfolder",
        ));
    }

    Ok(dest_parent.join(src_name))
}

fn find_renamed_folder_dest(dest_parent: &Path, src_name: &str) -> io::Result<PathBuf> {
    for k in 2u32..=999 {
        let cand = dest_parent.join(format!("{src_name} {k}"));
        if !cand.exists() {
            return Ok(cand);
        }
    }
    Err(io::Error::new(
        io::ErrorKind::AlreadyExists,
        "could not find an available folder name",
    ))
}

fn is_same_volume(a: &Path, b: &Path) -> io::Result<bool> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        Ok(fs::metadata(a)?.dev() == fs::metadata(b)?.dev())
    }
    #[cfg(windows)]
    {
        use std::path::Component;
        let ca = fs::canonicalize(a)?;
        let cb = fs::canonicalize(b)?;
        let pa = ca.components().next();
        let pb = cb.components().next();
        Ok(matches!((pa, pb), (Some(Component::Prefix(x)), Some(Component::Prefix(y))) if x == y))
    }
    #[cfg(not(any(unix, windows)))]
    {
        let _ = (a, b);
        Ok(false)
    }
}

/// Validates a folder move, checks whether `src` and `dest_parent` are on the same volume,
/// detects naming conflicts, and summarizes file/dir counts and total bytes.
pub fn preflight_folder_move(src: &Path, dest_parent: &Path) -> io::Result<FolderMovePreflight> {
    let dst = validate_folder_move_paths(src, dest_parent)?;
    let same_volume = is_same_volume(src, dest_parent)?;
    let mut file_count = 0usize;
    let mut dir_count = 0usize;
    let mut total_bytes = 0u64;

    for entry in WalkDir::new(src).follow_links(false).into_iter().flatten() {
        if entry.depth() == 0 {
            continue;
        }
        let ft = entry.file_type();
        if ft.is_dir() {
            dir_count += 1;
        } else if ft.is_file() {
            file_count += 1;
            if let Ok(m) = entry.metadata() {
                total_bytes = total_bytes.saturating_add(m.len());
            }
        }
    }

    let target_exists = dst.exists();
    let target_is_dir = target_exists && dst.is_dir();
    let target_file_count = if target_is_dir { count_files_in_folder(&dst) } else { 0 };
    let suggested_rename_dest = if target_exists {
        let name = src.file_name().and_then(|n| n.to_str()).unwrap_or("folder");
        find_renamed_folder_dest(dest_parent, name)
            .ok()
            .map(|p| p.to_string_lossy().into_owned())
    } else {
        None
    };

    Ok(FolderMovePreflight {
        src: src.to_string_lossy().into_owned(),
        dest: dst.to_string_lossy().into_owned(),
        same_volume,
        file_count,
        dir_count,
        total_bytes,
        target_exists,
        target_is_dir,
        target_file_count,
        suggested_rename_dest,
    })
}

/// Splits a double-extension sidecar (`1.NEF.dop`, `1.NEF.xmp`) into `(base, sidecar_ext)`
/// when stripping `.dop`/`.xmp` still leaves a filename with an extension.
fn split_double_sidecar(file_name: &str) -> Option<(&str, &str)> {
    let lower = file_name.to_ascii_lowercase();
    let ext_len = if lower.ends_with(".dop") || lower.ends_with(".xmp") {
        4
    } else {
        return None;
    };
    let base = &file_name[..file_name.len() - ext_len];
    if Path::new(base).extension().is_some() {
        Some((base, &file_name[file_name.len() - ext_len..]))
    } else {
        None
    }
}

/// Extracts the base photo stem so paired files (`A.NEF`, `A.JPG`, `A.xmp`, `A.NEF.xmp`, `A.NEF.dop`) group together.
fn merge_group_stem(file_name: &str) -> String {
    let lower = file_name.to_ascii_lowercase();
    let trimmed = if lower.ends_with(".dop") {
        &file_name[..file_name.len() - 4]
    } else {
        file_name
    };
    let trimmed = if let Some((base, _)) = split_double_sidecar(trimmed) {
        base
    } else {
        trimmed
    };
    Path::new(trimmed)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or(trimmed)
        .to_ascii_lowercase()
}

fn suffixed_file_name(file_name: &str, suffix: Option<u32>) -> String {
    let Some(k) = suffix else {
        return file_name.to_string();
    };
    if let Some((base, sidecar_ext)) = split_double_sidecar(file_name) {
        let p = Path::new(base);
        if let (Some(stem), Some(ext)) = (p.file_stem().and_then(|s| s.to_str()), p.extension().and_then(|e| e.to_str())) {
            return format!("{stem}-{k}.{ext}{sidecar_ext}");
        }
        return format!("{base}-{k}{sidecar_ext}");
    }
    let p = Path::new(file_name);
    match (p.file_stem().and_then(|s| s.to_str()), p.extension().and_then(|e| e.to_str())) {
        (Some(stem), Some(ext)) => format!("{stem}-{k}.{ext}"),
        _ => format!("{file_name}-{k}"),
    }
}

/// Plans `(src_rel, dst_rel)` pairs for merging files from `src` into existing `dst`.
/// Files sharing the same photo stem in the same subfolder are grouped together.
fn plan_merge_files(
    snap: &TreeSnapshot,
    dst_root: &Path,
    file_policy: ConflictPolicy,
) -> io::Result<(Vec<(PathBuf, PathBuf)>, usize)> {
    let mut planned: Vec<(PathBuf, PathBuf)> = Vec::new();
    let mut skipped = 0usize;

    // Group by (parent_rel_dir, base_stem_lower) so paired RAW+JPG+XMP+DOP stay together.
    let mut groups: BTreeMap<(PathBuf, String), Vec<PathBuf>> = BTreeMap::new();
    for rel in &snap.files {
        let parent = rel.parent().unwrap_or_else(|| Path::new("")).to_path_buf();
        let fname = rel.file_name().and_then(|n| n.to_str()).unwrap_or("");
        let key = (parent, merge_group_stem(fname));
        groups.entry(key).or_default().push(rel.clone());
    }

    fn dst_stems_of<'a>(
        cache: &'a mut HashMap<PathBuf, HashSet<String>>,
        dst_root: &Path,
        parent_rel: &Path,
    ) -> &'a HashSet<String> {
        cache.entry(parent_rel.to_path_buf()).or_insert_with(|| {
            let mut set = HashSet::new();
            let dir = dst_root.join(parent_rel);
            if let Ok(rd) = fs::read_dir(&dir) {
                for entry in rd.flatten() {
                    if let Some(name) = entry.file_name().to_str() {
                        set.insert(merge_group_stem(name));
                    }
                }
            }
            set
        })
    }

    let mut dir_stems_cache: HashMap<PathBuf, HashSet<String>> = HashMap::new();

    match file_policy {
        ConflictPolicy::Skip => {
            for ((parent_rel, stem_lower), members) in groups {
                let dst_stems = dst_stems_of(&mut dir_stems_cache, dst_root, &parent_rel);
                if dst_stems.contains(&stem_lower) || members.iter().any(|rel| dst_root.join(rel).exists()) {
                    skipped += members.len();
                } else {
                    for rel in members {
                        planned.push((rel.clone(), rel));
                    }
                }
            }
        }
        ConflictPolicy::Rename => {
            let mut reserved: HashSet<(PathBuf, String)> = HashSet::new();

            for ((parent_rel, stem_lower), members) in groups {
                let dst_stems = dst_stems_of(&mut dir_stems_cache, dst_root, &parent_rel);

                let try_suffix = |suffix: Option<u32>| -> Option<(String, Vec<(PathBuf, PathBuf)>)> {
                    let cand_stem = match suffix {
                        None => stem_lower.clone(),
                        Some(k) => format!("{stem_lower}-{k}"),
                    };
                    if dst_stems.contains(&cand_stem) || reserved.contains(&(parent_rel.clone(), cand_stem.clone())) {
                        return None;
                    }
                    let mut pairs = Vec::with_capacity(members.len());
                    for src_rel in &members {
                        let fname = src_rel.file_name()?.to_str()?;
                        let dst_rel = parent_rel.join(suffixed_file_name(fname, suffix));
                        if dst_root.join(&dst_rel).exists() {
                            return None;
                        }
                        pairs.push((src_rel.clone(), dst_rel));
                    }
                    Some((cand_stem, pairs))
                };

                let chosen = try_suffix(None).or_else(|| (2u32..=999).find_map(|k| try_suffix(Some(k))));
                let (cand_stem, pairs) = chosen.ok_or_else(|| {
                    io::Error::new(
                        io::ErrorKind::AlreadyExists,
                        "could not find a unique filename during merge",
                    )
                })?;
                reserved.insert((parent_rel, cand_stem));
                planned.extend(pairs);
            }
        }
    }

    Ok((planned, skipped))
}

fn remove_empty_dirs_bottom_up(root: &Path) -> bool {
    let mut dirs: Vec<PathBuf> = WalkDir::new(root)
        .follow_links(false)
        .into_iter()
        .flatten()
        .filter(|e| e.file_type().is_dir())
        .map(|e| e.into_path())
        .collect();
    dirs.sort_by_key(|p| std::cmp::Reverse(p.components().count()));
    let mut root_removed = false;
    for d in dirs {
        if fs::remove_dir(&d).is_ok() && d == root {
            root_removed = true;
        }
    }
    root_removed
}

/// Same-volume folder move supporting `Error`, `Rename`, `Merge` (`Skip`/`Rename`), and `Replace` (trash existing).
pub fn move_folder_same_volume(
    src: &Path,
    dest_parent: &Path,
    strategy: FolderConflictStrategy,
    file_policy: ConflictPolicy,
) -> io::Result<FolderMoveResult> {
    let base_dst = validate_folder_move_paths(src, dest_parent)?;
    let exists = base_dst.exists();

    if !exists {
        let snap = snapshot_tree(src)?;
        let moved_files = snap.files.len();
        fs::rename(src, &base_dst)?;
        return Ok(FolderMoveResult {
            dest: base_dst.to_string_lossy().into_owned(),
            moved_files,
            skipped_files: 0,
            source_removed: true,
        });
    }

    match strategy {
        FolderConflictStrategy::Error => Err(io::Error::new(
            io::ErrorKind::AlreadyExists,
            "target folder already exists",
        )),
        FolderConflictStrategy::Rename => {
            let name = src
                .file_name()
                .and_then(|n| n.to_str())
                .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "invalid folder name"))?;
            let actual_dst = find_renamed_folder_dest(dest_parent, name)?;
            let snap = snapshot_tree(src)?;
            let moved_files = snap.files.len();
            fs::rename(src, &actual_dst)?;
            Ok(FolderMoveResult {
                dest: actual_dst.to_string_lossy().into_owned(),
                moved_files,
                skipped_files: 0,
                source_removed: true,
            })
        }
        FolderConflictStrategy::Replace => {
            os_trash_paths(std::slice::from_ref(&base_dst)).map_err(io::Error::other)?;
            let snap = snapshot_tree(src)?;
            let moved_files = snap.files.len();
            fs::rename(src, &base_dst)?;
            Ok(FolderMoveResult {
                dest: base_dst.to_string_lossy().into_owned(),
                moved_files,
                skipped_files: 0,
                source_removed: true,
            })
        }
        FolderConflictStrategy::Merge => {
            if !base_dst.is_dir() {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidInput,
                    "cannot merge into a non-directory target",
                ));
            }
            let snap = snapshot_tree(src)?;
            let (file_pairs, skipped_files) = plan_merge_files(&snap, &base_dst, file_policy)?;

            for rel in &snap.dirs {
                fs::create_dir_all(base_dst.join(rel))?;
            }
            let total = file_pairs.len();
            for (moved, (src_rel, dst_rel)) in file_pairs.iter().enumerate() {
                let target = base_dst.join(dst_rel);
                if let Some(p) = target.parent() {
                    fs::create_dir_all(p).map_err(|e| {
                        io::Error::new(
                            e.kind(),
                            format!("moved {moved} of {total} files before error: {e}"),
                        )
                    })?;
                }
                fs::rename(src.join(src_rel), &target).map_err(|e| {
                    io::Error::new(
                        e.kind(),
                        format!("moved {moved} of {total} files before error: {e}"),
                    )
                })?;
            }
            for rel in &snap.symlinks {
                let target = base_dst.join(rel);
                if !target.exists() {
                    fs::rename(src.join(rel), &target)?;
                }
            }

            let source_removed = remove_empty_dirs_bottom_up(src);
            Ok(FolderMoveResult {
                dest: base_dst.to_string_lossy().into_owned(),
                moved_files: file_pairs.len(),
                skipped_files,
                source_removed,
            })
        }
    }
}

const FOLDER_COPY_BUF: usize = 1024 * 1024; // 1 MiB

fn copy_file_xxh3(
    src: &Path,
    dst: &Path,
    cancel: &AtomicBool,
    on_chunk: &mut dyn FnMut(u64),
) -> io::Result<(u64, u64)> {
    let meta = fs::metadata(src)?;
    let expected = meta.len();
    let mtime = meta.modified().ok();

    let mut reader = File::open(src)?;
    let mut writer = fs::OpenOptions::new().write(true).create_new(true).open(dst)?;

    let res = (|| -> io::Result<(u64, u64)> {
        let mut buf = vec![0u8; FOLDER_COPY_BUF];
        let mut hasher = xxhash_rust::xxh3::Xxh3::new();
        let mut written = 0u64;

        loop {
            if cancel.load(Ordering::Relaxed) {
                return Err(io::Error::new(io::ErrorKind::Interrupted, "cancelled"));
            }
            let n = reader.read(&mut buf)?;
            if n == 0 {
                break;
            }
            let chunk = &buf[..n];
            hasher.update(chunk);
            writer.write_all(chunk)?;
            written = written.saturating_add(n as u64);
            on_chunk(n as u64);
        }

        if written != expected {
            return Err(io::Error::new(
                io::ErrorKind::UnexpectedEof,
                format!("short copy: expected {expected} bytes, wrote {written}"),
            ));
        }

        writer.flush()?;
        writer.sync_all()?;
        if let Some(mt) = mtime {
            let _ = writer.set_modified(mt);
        }
        Ok((written, hasher.digest()))
    })();

    drop(writer);
    if res.is_err() {
        let _ = fs::remove_file(dst);
    }
    res
}

fn hash_file_xxh3(
    path: &Path,
    cancel: &AtomicBool,
    on_chunk: &mut dyn FnMut(u64),
) -> io::Result<(u64, u64)> {
    let mut reader = crate::uncached::open_uncached(path)?;
    let mut buf = vec![0u8; FOLDER_COPY_BUF];
    let mut hasher = xxhash_rust::xxh3::Xxh3::new();
    let mut read_total = 0u64;
    loop {
        if cancel.load(Ordering::Relaxed) {
            return Err(io::Error::new(io::ErrorKind::Interrupted, "cancelled"));
        }
        let n = reader.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
        read_total = read_total.saturating_add(n as u64);
        on_chunk(n as u64);
    }
    Ok((read_total, hasher.digest()))
}

#[derive(Default)]
struct TreeSnapshot {
    dirs: BTreeSet<PathBuf>,
    files: BTreeSet<PathBuf>,
    symlinks: BTreeSet<PathBuf>,
}

fn snapshot_tree(root: &Path) -> io::Result<TreeSnapshot> {
    let mut snap = TreeSnapshot::default();
    for entry in WalkDir::new(root).follow_links(false) {
        let entry = entry.map_err(|e| io::Error::other(e.to_string()))?;
        if entry.depth() == 0 {
            continue;
        }
        let rel = entry
            .path()
            .strip_prefix(root)
            .map_err(|e| io::Error::other(e.to_string()))?
            .to_path_buf();
        let ft = entry.file_type();
        if ft.is_symlink() {
            snap.symlinks.insert(rel);
        } else if ft.is_dir() {
            snap.dirs.insert(rel);
        } else if ft.is_file() {
            snap.files.insert(rel);
        } else {
            return Err(io::Error::new(
                io::ErrorKind::Unsupported,
                format!("unsupported entry type: {}", rel.display()),
            ));
        }
    }
    Ok(snap)
}

#[cfg(unix)]
fn copy_symlink(src: &Path, dst: &Path) -> io::Result<()> {
    let target = fs::read_link(src)?;
    std::os::unix::fs::symlink(&target, dst)
}

#[cfg(windows)]
fn copy_symlink(src: &Path, dst: &Path) -> io::Result<()> {
    let target = fs::read_link(src)?;
    if fs::metadata(src).is_ok_and(|m| m.is_dir()) {
        std::os::windows::fs::symlink_dir(&target, dst)
    } else {
        std::os::windows::fs::symlink_file(&target, dst)
    }
}

static TMP_DIR_SEQ: AtomicU64 = AtomicU64::new(1);

fn temp_sibling_dir(dest_parent: &Path) -> PathBuf {
    let seq = TMP_DIR_SEQ.fetch_add(1, Ordering::Relaxed);
    dest_parent.join(format!(".bv-move-tmp-{}-{seq}", std::process::id()))
}

/// Copies `src` into a fresh (non-existing) `target_dir` and independently verifies that both trees
/// match 100% (directory structure, file list, symlinks, file sizes, and `xxh3` 64-bit hashes).
/// On any error or cancellation, removes `target_dir`.
fn copy_and_verify_into_fresh(
    src: &Path,
    target_dir: &Path,
    cancel: &AtomicBool,
    on_progress: &mut dyn FnMut(&FolderMoveProgress),
) -> io::Result<FolderCopyVerifyReport> {
    let snap = snapshot_tree(src)?;

    let mut files_meta: Vec<(PathBuf, u64)> = Vec::with_capacity(snap.files.len());
    let mut total_bytes = 0u64;
    for rel in &snap.files {
        let len = fs::metadata(src.join(rel))?.len();
        total_bytes = total_bytes.saturating_add(len);
        files_meta.push((rel.clone(), len));
    }

    let files_total = files_meta.len();
    fs::create_dir(target_dir)?;

    let run = (|| -> io::Result<FolderCopyVerifyReport> {
        let mut last_emit = Instant::now();
        let mut emit = |phase: &str, files_done: usize, bytes_done: u64, current_file: &str, force: bool| {
            if force || last_emit.elapsed().as_millis() >= 60 {
                last_emit = Instant::now();
                on_progress(&FolderMoveProgress {
                    phase: phase.to_string(),
                    files_done,
                    files_total,
                    bytes_done,
                    bytes_total: total_bytes,
                    current_file: current_file.to_string(),
                });
            }
        };

        // Phase 1: create directory structure, copy files with streaming xxh3, and copy symlinks.
        emit("copying", 0, 0, "", true);
        for rel in &snap.dirs {
            if cancel.load(Ordering::Relaxed) {
                return Err(io::Error::new(io::ErrorKind::Interrupted, "cancelled"));
            }
            fs::create_dir_all(target_dir.join(rel))?;
        }

        let mut recorded: Vec<(PathBuf, u64, u64)> = Vec::with_capacity(files_total);
        let mut copy_bytes_done = 0u64;
        for (idx, (rel, _expected_len)) in files_meta.iter().enumerate() {
            let label = rel.to_string_lossy().into_owned();
            emit("copying", idx, copy_bytes_done, &label, idx == 0);
            let (written, hash) = copy_file_xxh3(&src.join(rel), &target_dir.join(rel), cancel, &mut |n| {
                copy_bytes_done = copy_bytes_done.saturating_add(n);
                emit("copying", idx, copy_bytes_done, &label, false);
            })?;
            recorded.push((rel.clone(), written, hash));
            emit("copying", idx + 1, copy_bytes_done, &label, false);
        }
        emit("copying", files_total, copy_bytes_done, "", true);

        for rel in &snap.symlinks {
            if cancel.load(Ordering::Relaxed) {
                return Err(io::Error::new(io::ErrorKind::Interrupted, "cancelled"));
            }
            copy_symlink(&src.join(rel), &target_dir.join(rel))?;
        }

        // Phase 2: independently verify that source and destination trees match 100%.
        emit("verifying", 0, 0, "", true);
        let src_after = snapshot_tree(src)?;
        let dst_after = snapshot_tree(target_dir)?;
        if src_after.dirs != dst_after.dirs {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "verification failed: directory tree mismatch",
            ));
        }
        if src_after.files != dst_after.files || src_after.files.len() != recorded.len() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "verification failed: file list mismatch",
            ));
        }
        if src_after.symlinks != dst_after.symlinks {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "verification failed: symlink list mismatch",
            ));
        }
        for rel in &src_after.symlinks {
            if fs::read_link(src.join(rel))? != fs::read_link(target_dir.join(rel))? {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    format!("verification failed: symlink target mismatch ({})", rel.display()),
                ));
            }
        }

        let mut verify_bytes_done = 0u64;
        let mut verified = Vec::with_capacity(recorded.len());
        for (idx, (rel, expected_len, expected_hash)) in recorded.iter().enumerate() {
            let label = rel.to_string_lossy().into_owned();
            emit("verifying", idx, verify_bytes_done, &label, idx == 0);
            let src_path = src.join(rel);
            let dst_path = target_dir.join(rel);

            let src_meta = fs::metadata(&src_path)?;
            let src_len = src_meta.len();
            let dst_len = fs::metadata(&dst_path)?.len();
            if src_len != *expected_len || dst_len != *expected_len {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    format!(
                        "verification failed: size mismatch for {} (src={src_len}, dst={dst_len}, expected={expected_len})",
                        rel.display()
                    ),
                ));
            }

            let (dst_read, dst_hash) = hash_file_xxh3(&dst_path, cancel, &mut |n| {
                verify_bytes_done = verify_bytes_done.saturating_add(n);
                emit("verifying", idx, verify_bytes_done, &label, false);
            })?;
            if dst_read != *expected_len || dst_hash != *expected_hash {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    format!(
                        "verification failed: content hash mismatch for {}",
                        rel.display()
                    ),
                ));
            }
            verified.push(VerifiedEntry {
                src_rel: rel.to_string_lossy().into_owned(),
                len: *expected_len,
                mtime_ms: src_meta.modified().ok().and_then(system_time_to_ms),
            });
            emit("verifying", idx + 1, verify_bytes_done, &label, false);
        }
        emit("verifying", files_total, verify_bytes_done, "", true);

        Ok(FolderCopyVerifyReport {
            src: src.to_string_lossy().into_owned(),
            dest: target_dir.to_string_lossy().into_owned(),
            verified_files: recorded.len(),
            skipped_files: 0,
            verified_dirs: dst_after.dirs.len(),
            total_bytes,
            verified,
        })
    })();

    if run.is_err() {
        let _ = fs::remove_dir_all(target_dir);
    }
    run
}

/// Cross-volume merge into an existing `dst` directory: copies planned files, verifies every copied file
/// with `xxh3`, and on error/cancellation rolls back ONLY newly created files/dirs without touching
/// pre-existing files in `dst`.
fn copy_and_verify_merge(
    src: &Path,
    dst: &Path,
    file_policy: ConflictPolicy,
    cancel: &AtomicBool,
    on_progress: &mut dyn FnMut(&FolderMoveProgress),
) -> io::Result<FolderCopyVerifyReport> {
    if !dst.is_dir() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "cannot merge into a non-directory target",
        ));
    }
    let snap = snapshot_tree(src)?;
    let (file_pairs, skipped_files) = plan_merge_files(&snap, dst, file_policy)?;

    let mut files_meta: Vec<(PathBuf, PathBuf, u64)> = Vec::with_capacity(file_pairs.len());
    let mut total_bytes = 0u64;
    for (src_rel, dst_rel) in file_pairs {
        let len = fs::metadata(src.join(&src_rel))?.len();
        total_bytes = total_bytes.saturating_add(len);
        files_meta.push((src_rel, dst_rel, len));
    }
    let files_total = files_meta.len();

    let mut created_dirs: Vec<PathBuf> = Vec::new();
    let mut created_files: Vec<PathBuf> = Vec::new();

    let run = (|| -> io::Result<FolderCopyVerifyReport> {
        let mut last_emit = Instant::now();
        let mut emit = |phase: &str, files_done: usize, bytes_done: u64, current_file: &str, force: bool| {
            if force || last_emit.elapsed().as_millis() >= 60 {
                last_emit = Instant::now();
                on_progress(&FolderMoveProgress {
                    phase: phase.to_string(),
                    files_done,
                    files_total,
                    bytes_done,
                    bytes_total: total_bytes,
                    current_file: current_file.to_string(),
                });
            }
        };

        emit("copying", 0, 0, "", true);
        for rel in &snap.dirs {
            if cancel.load(Ordering::Relaxed) {
                return Err(io::Error::new(io::ErrorKind::Interrupted, "cancelled"));
            }
            let target_dir = dst.join(rel);
            if !target_dir.exists() {
                fs::create_dir_all(&target_dir)?;
                created_dirs.push(target_dir);
            }
        }

        let mut recorded: Vec<(PathBuf, PathBuf, u64, u64)> = Vec::with_capacity(files_total);
        let mut copy_bytes_done = 0u64;
        for (idx, (src_rel, dst_rel, _expected_len)) in files_meta.iter().enumerate() {
            let label = dst_rel.to_string_lossy().into_owned();
            emit("copying", idx, copy_bytes_done, &label, idx == 0);
            let dst_path = dst.join(dst_rel);
            if let Some(p) = dst_path.parent()
                && !p.exists()
            {
                fs::create_dir_all(p)?;
                created_dirs.push(p.to_path_buf());
            }
            let (written, hash) = copy_file_xxh3(&src.join(src_rel), &dst_path, cancel, &mut |n| {
                copy_bytes_done = copy_bytes_done.saturating_add(n);
                emit("copying", idx, copy_bytes_done, &label, false);
            })?;
            created_files.push(dst_path);
            recorded.push((src_rel.clone(), dst_rel.clone(), written, hash));
            emit("copying", idx + 1, copy_bytes_done, &label, false);
        }
        emit("copying", files_total, copy_bytes_done, "", true);

        for rel in &snap.symlinks {
            if cancel.load(Ordering::Relaxed) {
                return Err(io::Error::new(io::ErrorKind::Interrupted, "cancelled"));
            }
            let target = dst.join(rel);
            if !target.exists() {
                copy_symlink(&src.join(rel), &target)?;
                created_files.push(target);
            }
        }

        // Phase 2: independently verify every newly copied file in `dst`.
        emit("verifying", 0, 0, "", true);
        let mut verify_bytes_done = 0u64;
        let mut verified = Vec::with_capacity(recorded.len());
        for (idx, (src_rel, dst_rel, expected_len, expected_hash)) in recorded.iter().enumerate() {
            let label = dst_rel.to_string_lossy().into_owned();
            emit("verifying", idx, verify_bytes_done, &label, idx == 0);
            let src_path = src.join(src_rel);
            let dst_path = dst.join(dst_rel);

            let src_meta = fs::metadata(&src_path)?;
            let src_len = src_meta.len();
            let dst_len = fs::metadata(&dst_path)?.len();
            if src_len != *expected_len || dst_len != *expected_len {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    format!("verification failed: size mismatch for {}", dst_rel.display()),
                ));
            }
            let (dst_read, dst_hash) = hash_file_xxh3(&dst_path, cancel, &mut |n| {
                verify_bytes_done = verify_bytes_done.saturating_add(n);
                emit("verifying", idx, verify_bytes_done, &label, false);
            })?;
            if dst_read != *expected_len || dst_hash != *expected_hash {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    format!("verification failed: content hash mismatch for {}", dst_rel.display()),
                ));
            }
            verified.push(VerifiedEntry {
                src_rel: src_rel.to_string_lossy().into_owned(),
                len: *expected_len,
                mtime_ms: src_meta.modified().ok().and_then(system_time_to_ms),
            });
            emit("verifying", idx + 1, verify_bytes_done, &label, false);
        }
        emit("verifying", files_total, verify_bytes_done, "", true);

        Ok(FolderCopyVerifyReport {
            src: src.to_string_lossy().into_owned(),
            dest: dst.to_string_lossy().into_owned(),
            verified_files: recorded.len(),
            skipped_files,
            verified_dirs: snap.dirs.len(),
            total_bytes,
            verified,
        })
    })();

    if run.is_err() {
        for f in created_files.iter().rev() {
            let _ = fs::remove_file(f);
        }
        created_dirs.sort_by_key(|p| std::cmp::Reverse(p.components().count()));
        for d in &created_dirs {
            let _ = fs::remove_dir(d);
        }
    }
    run
}

/// Copies `src` into `dest_parent` according to `strategy` and `file_policy`, then independently
/// verifies copied files with `xxh3`. Never deletes `src`.
pub fn copy_and_verify_folder(
    src: &Path,
    dest_parent: &Path,
    strategy: FolderConflictStrategy,
    file_policy: ConflictPolicy,
    cancel: &AtomicBool,
    on_progress: &mut dyn FnMut(&FolderMoveProgress),
) -> io::Result<FolderCopyVerifyReport> {
    let base_dst = validate_folder_move_paths(src, dest_parent)?;
    if !base_dst.exists() {
        return copy_and_verify_into_fresh(src, &base_dst, cancel, on_progress);
    }

    match strategy {
        FolderConflictStrategy::Error => Err(io::Error::new(
            io::ErrorKind::AlreadyExists,
            "target folder already exists",
        )),
        FolderConflictStrategy::Rename => {
            let name = src
                .file_name()
                .and_then(|n| n.to_str())
                .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "invalid folder name"))?;
            let actual_dst = find_renamed_folder_dest(dest_parent, name)?;
            copy_and_verify_into_fresh(src, &actual_dst, cancel, on_progress)
        }
        FolderConflictStrategy::Merge => {
            copy_and_verify_merge(src, &base_dst, file_policy, cancel, on_progress)
        }
        FolderConflictStrategy::Replace => {
            // Copy & verify into a temp sibling first so existing destination is untouched until verified!
            let tmp_dst = temp_sibling_dir(dest_parent);
            let mut report = copy_and_verify_into_fresh(src, &tmp_dst, cancel, on_progress)?;
            if let Err(e) = os_trash_paths(std::slice::from_ref(&base_dst)) {
                let _ = fs::remove_dir_all(&tmp_dst);
                return Err(io::Error::other(e));
            }
            if let Err(e) = fs::rename(&tmp_dst, &base_dst) {
                let _ = fs::remove_dir_all(&tmp_dst);
                return Err(e);
            }
            report.dest = base_dst.to_string_lossy().into_owned();
            Ok(report)
        }
    }
}

/// `src` 里的文件是否正好就是 `verified` 这些；读不全时算「不是」。
/// Whether `src` holds exactly the `verified` files; an unreadable tree counts as "no".
fn holds_only(src: &Path, verified: &[VerifiedEntry]) -> bool {
    let listed: BTreeSet<PathBuf> = verified.iter().map(|e| PathBuf::from(&e.src_rel)).collect();
    snapshot_tree(src).is_ok_and(|snap| snap.files == listed)
}

/// Deletes only the verified source files whose current length and mtime still match the
/// verification record, leaving skipped or modified files untouched.
pub fn remove_verified_sources(
    src: &Path,
    verified: &[VerifiedEntry],
    permanent: bool,
) -> io::Result<RemoveVerifiedResult> {
    if !src.is_dir() {
        return Err(io::Error::new(io::ErrorKind::NotFound, "source folder does not exist"));
    }

    // Validate every relative path before touching anything on disk.
    for entry in verified {
        if entry.src_rel.is_empty() {
            return Err(io::Error::new(io::ErrorKind::InvalidInput, "empty relative path"));
        }
        for c in Path::new(&entry.src_rel).components() {
            if matches!(
                c,
                std::path::Component::ParentDir
                    | std::path::Component::RootDir
                    | std::path::Component::Prefix(_)
            ) {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidInput,
                    format!("invalid relative path: {}", entry.src_rel),
                ));
            }
        }
    }

    let mut to_remove = Vec::with_capacity(verified.len());
    let mut changed = 0usize;
    for entry in verified {
        let full = src.join(&entry.src_rel);
        let Ok(meta) = fs::symlink_metadata(&full) else {
            changed += 1;
            continue;
        };
        if !meta.is_file() {
            changed += 1;
            continue;
        }
        let cur_mtime = meta.modified().ok().and_then(system_time_to_ms);
        if meta.len() != entry.len || cur_mtime != entry.mtime_ms {
            changed += 1;
            continue;
        }
        to_remove.push(full);
    }

    // 与校验记录完全一致：整个文件夹一起移走，废纸篓里保持原来的结构，便于放回原处。
    // Exactly what was verified: trash the folder as a whole, so it can be put back in one piece.
    if !permanent && changed == 0 && holds_only(src, verified) {
        trash_folder(src).map_err(io::Error::other)?;
        return Ok(RemoveVerifiedResult { removed: to_remove.len(), changed: 0, source_removed: true });
    }

    if !to_remove.is_empty() {
        if permanent {
            for p in &to_remove {
                fs::remove_file(p)?;
            }
        } else {
            os_trash_paths(&to_remove).map_err(io::Error::other)?;
        }
    }

    let source_removed = remove_empty_dirs_bottom_up(src);
    Ok(RemoveVerifiedResult {
        removed: to_remove.len(),
        changed,
        source_removed,
    })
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
        let rep = copy_bundles(&[b], &dst, ConflictPolicy::Rename, &mut |_, _, _| {});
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
        let rep = move_bundles(&[b], &dst, ConflictPolicy::Rename, &mut |_, _, _| {});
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

    /// A cross-device move deletes the originals only after every copy reads back
    /// with the source's xxh3: a corrupted copy of the same size keeps the sources.
    #[test]
    fn move_via_copy_keeps_sources_when_read_back_mismatches() {
        let dir = tmp("move-readback");
        let src = dir.join("src");
        let dst = dir.join("dst");
        fs::create_dir_all(&src).unwrap();
        fs::create_dir_all(&dst).unwrap();
        let nef = src.join("A.NEF");
        let xmp = src.join("A.xmp");
        fs::write(&nef, b"raw-data").unwrap();
        fs::write(&xmp, b"xmp").unwrap();
        let pairs = vec![(nef.clone(), dst.join("A.NEF")), (xmp.clone(), dst.join("A.xmp"))];

        // Simulate the destination returning different bytes for the NEF on read-back.
        let corrupt_nef = |p: &Path| -> io::Result<u64> {
            let mut bytes = fs::read(p)?;
            if p.file_name().is_some_and(|n| n.to_string_lossy().contains("A.NEF")) {
                bytes[0] ^= 0xFF;
            }
            Ok(xxhash_rust::xxh3::xxh3_64(&bytes))
        };
        let err = move_bundle_via_copy_with(&pairs, &corrupt_nef).unwrap_err();
        assert!(err.to_string().contains("verify"), "{err}");
        assert!(nef.is_file() && xmp.is_file(), "sources kept");
        assert!(!dst.join("A.NEF").exists() && !dst.join("A.xmp").exists(), "copies removed");
        assert_eq!(fs::read_dir(&dst).unwrap().count(), 0, "no temp files left behind");

        // Honest read-back: the move completes and the bytes match.
        move_bundle_via_copy(&pairs).unwrap();
        assert!(!nef.exists() && !xmp.exists());
        assert_eq!(fs::read(dst.join("A.NEF")).unwrap(), b"raw-data");
        assert_eq!(fs::read(dst.join("A.xmp")).unwrap(), b"xmp");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    #[cfg(unix)]
    fn folder_delete_refuses_protected_folders() {
        let home = Path::new("/Users/someone");
        for p in [
            "/",
            "/Users",
            "/Users/someone",
            "/Users/someone/Pictures",
            "/Users/someone/Desktop",
            "/Users/someone/Library",
            "/System",
            "/Applications",
            "/Volumes",
            "/usr/local",
            "/private/var",
            "relative/dir",
            "/Users/someone/Pictures/../Pictures",
        ] {
            assert!(protected_folder_reason(Path::new(p), Some(home)).is_some(), "{p} must be refused");
        }
        for p in ["/Users/someone/Pictures/2026-12", "/Users/someone/Photos", "/Volumes/990PRO4TB/Birds/2026"] {
            assert_eq!(protected_folder_reason(Path::new(p), Some(home)), None, "{p} is an ordinary folder");
        }
    }

    /// Windows 系统目录（任意盘符、大小写、`/` 或 `\\?\` 写法）连同其内部一律拒删；照片目录放行。
    /// 按路径文字判断，Mac 上也能跑。
    /// Windows system folders (any drive, any case, `/` or `\\?\` forms) and everything inside
    /// them are refused; photo folders pass. Judged on the text, so it runs on every platform.
    #[test]
    fn windows_system_folders_are_recognised() {
        for p in [
            r"C:\Windows",
            r"c:\windows\System32",
            r"C:/Program Files/Adobe",
            r"C:\Program Files (x86)",
            r"C:\ProgramData\Microsoft",
            r"\\?\C:\Windows\WinSxS",
            r"D:\$Recycle.Bin",
            r"E:\System Volume Information",
            r"C:\Users",
            r"C:\Users\Public",
            r"C:\Users\Default",
            r"C:\Recovery",
        ] {
            assert!(windows_system_folder_reason(p).is_some(), "{p} must be refused");
        }
        for p in [
            r"C:\Users\someone\Pictures\2026-12",
            r"D:\Birds\Windows",
            r"D:\Program Files Backup",
            r"C:\WindowsPhotos",
            r"\\server\share\Windows",
            "/Users/someone/Pictures",
        ] {
            assert_eq!(windows_system_folder_reason(p), None, "{p} is an ordinary folder");
        }
    }

    /// Windows 路径：盘符根、用户目录及其标准子目录、相对路径都拒绝；普通照片目录放行。
    /// Windows paths: drive roots, the home folder and its standard folders, and relative paths are refused.
    #[test]
    #[cfg(windows)]
    fn folder_delete_refuses_protected_folders_windows() {
        let home = Path::new(r"C:\Users\someone");
        for p in [r"C:\", r"D:\", r"C:\Users", r"C:\Users\someone", r"C:\Users\someone\Pictures", r"C:\Users\someone\desktop", r"relative\dir", r"C:\Users\someone\Pictures\..\Pictures"] {
            assert!(protected_folder_reason(Path::new(p), Some(home)).is_some(), "{p} must be refused");
        }
        for p in [r"C:\Windows\System32", r"C:\Program Files\SuperPicky", r"C:\Users\someone\AppData"] {
            assert!(protected_folder_reason(Path::new(p), Some(home)).is_some(), "{p} must be refused");
        }
        for p in [r"C:\Users\someone\Pictures\2026-12", r"D:\Birds\2026"] {
            assert_eq!(protected_folder_reason(Path::new(p), Some(home)), None, "{p} is an ordinary folder");
        }
    }

    #[cfg(unix)]
    #[test]
    fn folder_delete_refuses_volume_roots_and_symlinks() {
        // The root of the boot volume is a mount point on every Unix.
        assert!(guard_deletable_folder(Path::new("/")).is_err());
        let dir = tmp("guard");
        let real = dir.join("real");
        fs::create_dir_all(real.join("sub")).unwrap();
        fs::write(real.join("sub/keep.NEF"), b"raw").unwrap();
        let link = dir.join("link");
        std::os::unix::fs::symlink(&real, &link).unwrap();

        assert!(delete_folder_permanently(&link).is_err(), "a symlink is not a folder to delete");
        assert!(trash_folder(&link).is_err());
        assert!(real.join("sub/keep.NEF").is_file());

        delete_folder_permanently(&real).unwrap();
        assert!(!real.exists());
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
        let rep = copy_bundles(&[b], &dst, ConflictPolicy::Skip, &mut |_, _, _| {});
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
    fn every_operation_names_each_photo_before_handling_it() {
        let dir = tmp("delete-progress");
        let photos: Vec<PathBuf> = ["鸟1.NEF", "鸟2.NEF", "鸟3.NEF"].iter().map(|n| dir.join(n)).collect();
        for p in &photos {
            fs::write(p, b"raw").unwrap();
        }
        let expected = vec![(0, 3, "鸟1.NEF".to_string()), (1, 3, "鸟2.NEF".into()), (2, 3, "鸟3.NEF".into())];

        let bundles: Vec<Bundle> = photos.iter().map(|p| collect_bundle(p, &[])).collect();
        type Op = fn(&[Bundle], &Path, ConflictPolicy, ProgressFn) -> OpReport;
        // Both moves skip every photo (name taken, already there): skipped ones count too.
        for (op, dest) in [(copy_bundles as Op, "copied"), (move_bundles, "copied"), (move_bundles, "")] {
            let mut seen = Vec::new();
            op(&bundles, &dir.join(dest), ConflictPolicy::Skip, &mut |i, n, name| seen.push((i, n, name.to_string())));
            assert_eq!(seen, expected, "{dest}");
        }

        let mut seen = Vec::new();
        // A photo that cannot go to the trash still counts.
        trash_bundles_with(&bundles, &mut |i, n, name| seen.push((i, n, name.to_string())), |_| Err("no trash".into()));
        assert_eq!(seen, expected);

        let mut seen = Vec::new();
        let rep = delete_paths_permanently(&photos, &mut |i, n, name| seen.push((i, n, name.to_string())));
        assert_eq!(seen, expected);
        assert_eq!(rep.succeeded.len(), 3);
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
        let rep = trash_bundles_with(std::slice::from_ref(&b), &mut |_, _, _| {}, |_| Err("no trash on volume".into()));
        assert!(rep.trashed.is_empty());
        assert_eq!(rep.need_permanent.len(), 1);
        assert_eq!(rep.need_permanent[0].partial_trashed, 0);
        assert_eq!(rep.need_permanent[0].remaining.len(), 2);
        assert!(nef.is_file() && xmp.is_file());

        // Partial failure: simulate primary moved to trash, sidecar failed.
        let rep2 = trash_bundles_with(std::slice::from_ref(&b), &mut |_, _, _| {}, |paths| {
            fs::remove_file(&paths[0]).unwrap();
            Err("partial failure".into())
        });
        assert_eq!(rep2.need_permanent.len(), 1);
        assert_eq!(rep2.need_permanent[0].partial_trashed, 1);
        assert_eq!(rep2.need_permanent[0].remaining, vec![xmp.to_string_lossy().into_owned()]);
        assert!(xmp.is_file());

        // Explicit permanent delete removes the remaining file.
        let del = delete_paths_permanently(std::slice::from_ref(&xmp), &mut |_, _, _| {});
        assert_eq!(del.succeeded, vec!["A.xmp"]);
        assert!(!xmp.exists());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn folder_move_preflight_validates_guards() {
        let dir = tmp("folder-move-guards");
        let a = dir.join("A");
        let a_child = a.join("sub");
        let b = dir.join("B");
        let b_existing = b.join("A");
        fs::create_dir_all(&a_child).unwrap();
        fs::create_dir_all(&b).unwrap();
        fs::write(a_child.join("1.NEF"), b"12345").unwrap();

        // Moving into same parent (no-op) fails.
        assert!(preflight_folder_move(&a, &dir).is_err());
        // Moving into itself or descendant fails.
        assert!(preflight_folder_move(&a, &a).is_err());
        assert!(preflight_folder_move(&a, &a_child).is_err());

        // Valid move reports accurate counts.
        let pf = preflight_folder_move(&a, &b).unwrap();
        assert!(pf.same_volume);
        assert!(!pf.target_exists);
        assert_eq!(pf.file_count, 1);
        assert_eq!(pf.dir_count, 1);
        assert_eq!(pf.total_bytes, 5);
        assert_eq!(PathBuf::from(&pf.dest), b_existing);

        // Collision is reported in preflight (with suggested rename), not rejected outright.
        fs::create_dir_all(&b_existing).unwrap();
        fs::write(b_existing.join("existing.jpg"), b"old").unwrap();
        let pf2 = preflight_folder_move(&a, &b).unwrap();
        assert!(pf2.target_exists);
        assert!(pf2.target_is_dir);
        assert_eq!(pf2.target_file_count, 1);
        assert_eq!(pf2.suggested_rename_dest.as_deref(), Some(b.join("A 2").to_string_lossy().as_ref()));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn folder_move_same_volume_moves_tree() {
        let dir = tmp("folder-move-same");
        let a = dir.join("A");
        let b = dir.join("B");
        fs::create_dir_all(a.join("nested")).unwrap();
        fs::create_dir_all(&b).unwrap();
        fs::write(a.join("nested/photo.NEF"), b"raw-bytes").unwrap();

        let res = move_folder_same_volume(&a, &b, FolderConflictStrategy::Error, ConflictPolicy::Rename).unwrap();
        let moved = PathBuf::from(&res.dest);
        assert_eq!(moved, b.join("A"));
        assert!(res.source_removed);
        assert_eq!(res.moved_files, 1);
        assert_eq!(res.skipped_files, 0);
        assert!(!a.exists());
        assert_eq!(fs::read(moved.join("nested/photo.NEF")).unwrap(), b"raw-bytes");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn folder_move_same_volume_merge_and_rename_strategies() {
        let dir = tmp("folder-move-conflict");
        // 1. Rename target folder (`A 2`)
        let a = dir.join("A");
        let b = dir.join("B");
        fs::create_dir_all(&a).unwrap();
        fs::create_dir_all(b.join("A")).unwrap();
        fs::write(a.join("1.NEF"), b"new").unwrap();
        fs::write(b.join("A/1.NEF"), b"old").unwrap();

        let res = move_folder_same_volume(&a, &b, FolderConflictStrategy::Rename, ConflictPolicy::Rename).unwrap();
        assert_eq!(PathBuf::from(&res.dest), b.join("A 2"));
        assert!(!a.exists());
        assert_eq!(fs::read(b.join("A 2/1.NEF")).unwrap(), b"new");
        assert_eq!(fs::read(b.join("A/1.NEF")).unwrap(), b"old");

        // 2. Merge with Rename keeps RAW+XMP+DOP group aligned (`1-2.*`)
        let a2 = dir.join("src2/A");
        fs::create_dir_all(&a2).unwrap();
        fs::write(a2.join("1.NEF"), b"raw2").unwrap();
        fs::write(a2.join("1.xmp"), b"xmp2").unwrap();
        fs::write(a2.join("1.NEF.dop"), b"dop2").unwrap();
        fs::write(a2.join("2.NEF"), b"unique").unwrap();

        let res2 = move_folder_same_volume(&a2, &b, FolderConflictStrategy::Merge, ConflictPolicy::Rename).unwrap();
        assert!(res2.source_removed);
        assert_eq!(res2.moved_files, 4);
        assert_eq!(res2.skipped_files, 0);
        assert_eq!(fs::read(b.join("A/1.NEF")).unwrap(), b"old");
        assert_eq!(fs::read(b.join("A/1-2.NEF")).unwrap(), b"raw2");
        assert_eq!(fs::read(b.join("A/1-2.xmp")).unwrap(), b"xmp2");
        assert_eq!(fs::read(b.join("A/1-2.NEF.dop")).unwrap(), b"dop2");
        assert_eq!(fs::read(b.join("A/2.NEF")).unwrap(), b"unique");

        // 3. Merge with Skip leaves colliding source file intact in `src`
        let a3 = dir.join("src3/A");
        fs::create_dir_all(&a3).unwrap();
        fs::write(a3.join("1.NEF"), b"should-skip").unwrap();
        fs::write(a3.join("3.NEF"), b"should-move").unwrap();

        let res3 = move_folder_same_volume(&a3, &b, FolderConflictStrategy::Merge, ConflictPolicy::Skip).unwrap();
        assert!(!res3.source_removed);
        assert_eq!(res3.moved_files, 1);
        assert_eq!(res3.skipped_files, 1);
        assert_eq!(fs::read(b.join("A/1.NEF")).unwrap(), b"old");
        assert_eq!(fs::read(b.join("A/3.NEF")).unwrap(), b"should-move");
        assert_eq!(fs::read(a3.join("1.NEF")).unwrap(), b"should-skip");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn folder_copy_and_verify_preserves_tree_and_keeps_source() {
        let dir = tmp("folder-copy-verify");
        let a = dir.join("A");
        let b = dir.join("B");
        fs::create_dir_all(a.join("empty_sub")).unwrap();
        fs::create_dir_all(a.join("nested")).unwrap();
        fs::create_dir_all(&b).unwrap();
        let f1 = a.join("root.jpg");
        let f2 = a.join("nested/shot.NEF");
        fs::write(&f1, b"hello-jpg").unwrap();
        fs::write(&f2, b"hello-raw-payload").unwrap();

        let cancel = AtomicBool::new(false);
        let mut phases = Vec::new();
        let rep = copy_and_verify_folder(
            &a,
            &b,
            FolderConflictStrategy::Error,
            ConflictPolicy::Rename,
            &cancel,
            &mut |p| {
                if phases.last().map(String::as_str) != Some(p.phase.as_str()) {
                    phases.push(p.phase.clone());
                }
            },
        )
        .unwrap();

        assert_eq!(rep.verified_files, 2);
        assert_eq!(rep.skipped_files, 0);
        assert_eq!(rep.verified_dirs, 2);
        assert_eq!(rep.total_bytes, (b"hello-jpg".len() + b"hello-raw-payload".len()) as u64);
        assert_eq!(phases, vec!["copying", "verifying"]);
        // Source must stay intact until second confirmation!
        assert!(a.is_dir() && f1.is_file() && f2.is_file());
        // Destination matches completely.
        let dst = b.join("A");
        assert!(dst.join("empty_sub").is_dir());
        assert_eq!(fs::read(dst.join("root.jpg")).unwrap(), b"hello-jpg");
        assert_eq!(fs::read(dst.join("nested/shot.NEF")).unwrap(), b"hello-raw-payload");

        // Cross-volume merge (Skip) verifies only newly copied files and keeps pre-existing target files.
        fs::write(a.join("extra.NEF"), b"extra-raw").unwrap();
        let rep_merge = copy_and_verify_folder(
            &a,
            &b,
            FolderConflictStrategy::Merge,
            ConflictPolicy::Skip,
            &cancel,
            &mut |_| {},
        )
        .unwrap();
        assert_eq!(rep_merge.verified_files, 1);
        assert_eq!(rep_merge.skipped_files, 2);
        assert_eq!(fs::read(dst.join("extra.NEF")).unwrap(), b"extra-raw");

        // Cancelling a merge rolls back ONLY newly copied items and keeps existing destination intact.
        fs::write(a.join("rollback_me.NEF"), b"temp").unwrap();
        let cancelled = AtomicBool::new(true);
        assert!(
            copy_and_verify_folder(
                &a,
                &b,
                FolderConflictStrategy::Merge,
                ConflictPolicy::Skip,
                &cancelled,
                &mut |_| {},
            )
            .is_err()
        );
        assert!(!dst.join("rollback_me.NEF").exists());
        assert!(dst.join("root.jpg").is_file());

        // Cancelling a fresh copy cleans up partial destination and leaves source intact.
        let c = dir.join("C");
        fs::create_dir_all(&c).unwrap();
        assert!(
            copy_and_verify_folder(
                &a,
                &c,
                FolderConflictStrategy::Error,
                ConflictPolicy::Rename,
                &cancelled,
                &mut |_| {},
            )
            .is_err()
        );
        assert!(!c.join("A").exists());
        assert!(a.is_dir());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn merge_cancel_mid_file_leaves_no_partial() {
        let dir = tmp("merge-cancel-mid");
        let a = dir.join("A");
        let b = dir.join("B");
        let dst = b.join("A");
        fs::create_dir_all(&a).unwrap();
        fs::create_dir_all(&dst).unwrap();

        let big_src = a.join("big.NEF");
        fs::write(&big_src, vec![0x5Au8; 3 * 1024 * 1024]).unwrap();
        fs::write(dst.join("keep.jpg"), b"keep-me").unwrap();

        let cancel = AtomicBool::new(false);
        let mut saw_mid = false;
        let res = copy_and_verify_folder(
            &a,
            &b,
            FolderConflictStrategy::Merge,
            ConflictPolicy::Skip,
            &cancel,
            &mut |p| {
                if p.phase == "copying" && p.bytes_done == 0 && !p.current_file.is_empty() {
                    std::thread::sleep(Duration::from_millis(65));
                } else if p.phase == "copying" && p.bytes_done > 0 {
                    saw_mid = true;
                    cancel.store(true, Ordering::Relaxed);
                }
            },
        );
        assert!(saw_mid, "expected mid-file progress callback");
        assert!(res.is_err());
        assert!(!dst.join("big.NEF").exists());
        assert_eq!(fs::read(dst.join("keep.jpg")).unwrap(), b"keep-me");
        assert!(big_src.is_file());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn copy_file_xxh3_refuses_existing_target() {
        let dir = tmp("xxh3-existing");
        let src = dir.join("src.bin");
        let dst = dir.join("dst.bin");
        fs::write(&src, b"source-data").unwrap();
        fs::write(&dst, b"user").unwrap();

        let cancel = AtomicBool::new(false);
        let err = copy_file_xxh3(&src, &dst, &cancel, &mut |_| {}).unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::AlreadyExists);
        assert_eq!(fs::read(&dst).unwrap(), b"user");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn holds_only_notices_files_that_were_never_verified() {
        let dir = tmp("holds-only");
        fs::create_dir_all(dir.join("sub")).unwrap();
        fs::write(dir.join("a.NEF"), b"a").unwrap();
        fs::write(dir.join("sub").join("b.NEF"), b"b").unwrap();
        let entry = |rel: PathBuf| VerifiedEntry { src_rel: rel.to_string_lossy().into_owned(), len: 1, mtime_ms: None };
        let all = [entry("a.NEF".into()), entry(Path::new("sub").join("b.NEF"))];
        assert!(holds_only(&dir, &all));
        assert!(!holds_only(&dir, &all[..1]), "an extra file must keep the folder from being trashed whole");
        fs::remove_file(dir.join("a.NEF")).unwrap();
        assert!(!holds_only(&dir, &all));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn remove_verified_sources_skips_changed_and_rejects_escape() {
        let dir = tmp("remove-verified");
        let src = dir.join("src");
        fs::create_dir_all(&src).unwrap();
        let a = src.join("a.NEF");
        let b = src.join("b.NEF");
        let skip = src.join("skip.NEF");
        fs::write(&a, b"aaa").unwrap();
        fs::write(&b, b"bbb").unwrap();
        fs::write(&skip, b"skip-me").unwrap();

        let entry_of = |name: &str| {
            let m = fs::metadata(src.join(name)).unwrap();
            VerifiedEntry {
                src_rel: name.to_string(),
                len: m.len(),
                mtime_ms: m.modified().ok().and_then(system_time_to_ms),
            }
        };
        let ea = entry_of("a.NEF");
        let eb = entry_of("b.NEF");

        // Escape path must fail before deleting anything.
        let escape = VerifiedEntry {
            src_rel: "../x".to_string(),
            len: 1,
            mtime_ms: None,
        };
        let err = remove_verified_sources(&src, &[ea.clone(), escape], true).unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::InvalidInput);
        assert!(a.is_file() && b.is_file() && skip.is_file());

        // Modify b.NEF before deletion so its length changes.
        fs::write(&b, b"bbbbbb-modified").unwrap();

        let res = remove_verified_sources(&src, &[ea, eb], true).unwrap();
        assert_eq!(res.removed, 1);
        assert_eq!(res.changed, 1);
        assert!(!res.source_removed);
        assert!(!a.exists());
        assert_eq!(fs::read(&b).unwrap(), b"bbbbbb-modified");
        assert_eq!(fs::read(&skip).unwrap(), b"skip-me");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn merge_rename_avoids_foreign_sidecar() {
        let dir = tmp("merge-foreign-sidecar");
        let a = dir.join("src/A");
        let b = dir.join("dst");
        let dst_a = b.join("A");
        fs::create_dir_all(&a).unwrap();
        fs::create_dir_all(&dst_a).unwrap();

        fs::write(dst_a.join("1.JPG"), b"old-jpg").unwrap();
        fs::write(dst_a.join("1.xmp"), b"old-xmp").unwrap();
        fs::write(a.join("1.NEF"), b"new-raw").unwrap();

        let res = move_folder_same_volume(&a, &b, FolderConflictStrategy::Merge, ConflictPolicy::Rename).unwrap();
        assert!(res.source_removed);
        assert_eq!(res.moved_files, 1);
        assert_eq!(fs::read(dst_a.join("1-2.NEF")).unwrap(), b"new-raw");
        assert_eq!(fs::read(dst_a.join("1.JPG")).unwrap(), b"old-jpg");
        assert_eq!(fs::read(dst_a.join("1.xmp")).unwrap(), b"old-xmp");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn merge_rename_keeps_darktable_sidecar() {
        let dir = tmp("merge-darktable-xmp");
        let a = dir.join("src/A");
        let b = dir.join("dst");
        let dst_a = b.join("A");
        fs::create_dir_all(&a).unwrap();
        fs::create_dir_all(&dst_a).unwrap();

        fs::write(dst_a.join("1.NEF"), b"old-raw").unwrap();
        fs::write(a.join("1.NEF"), b"new-raw").unwrap();
        fs::write(a.join("1.NEF.xmp"), b"new-dt-xmp").unwrap();

        let res = move_folder_same_volume(&a, &b, FolderConflictStrategy::Merge, ConflictPolicy::Rename).unwrap();
        assert!(res.source_removed);
        assert_eq!(res.moved_files, 2);
        assert_eq!(fs::read(dst_a.join("1.NEF")).unwrap(), b"old-raw");
        assert_eq!(fs::read(dst_a.join("1-2.NEF")).unwrap(), b"new-raw");
        assert_eq!(fs::read(dst_a.join("1-2.NEF.xmp")).unwrap(), b"new-dt-xmp");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn merge_skip_skips_whole_group() {
        let dir = tmp("merge-skip-group");
        let a = dir.join("src/A");
        let b = dir.join("dst");
        let dst_a = b.join("A");
        fs::create_dir_all(&a).unwrap();
        fs::create_dir_all(&dst_a).unwrap();

        fs::write(dst_a.join("1.NEF"), b"old-raw").unwrap();
        fs::write(a.join("1.NEF"), b"new-raw").unwrap();
        fs::write(a.join("1.xmp"), b"new-xmp").unwrap();

        let res = move_folder_same_volume(&a, &b, FolderConflictStrategy::Merge, ConflictPolicy::Skip).unwrap();
        assert!(!res.source_removed);
        assert_eq!(res.moved_files, 0);
        assert_eq!(res.skipped_files, 2);
        assert!(!dst_a.join("1.xmp").exists());
        assert!(a.join("1.NEF").is_file() && a.join("1.xmp").is_file());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn merge_skip_avoids_foreign_sidecar() {
        let dir = tmp("merge-skip-foreign-sidecar");
        let a = dir.join("src/A");
        let b = dir.join("dst");
        let dst_a = b.join("A");
        fs::create_dir_all(&a).unwrap();
        fs::create_dir_all(&dst_a).unwrap();

        fs::write(dst_a.join("1.JPG"), b"old-jpg").unwrap();
        fs::write(dst_a.join("1.xmp"), b"old-xmp").unwrap();
        fs::write(a.join("1.NEF"), b"new-raw").unwrap();

        let res = move_folder_same_volume(&a, &b, FolderConflictStrategy::Merge, ConflictPolicy::Skip).unwrap();
        assert!(!res.source_removed);
        assert_eq!(res.moved_files, 0);
        assert_eq!(res.skipped_files, 1);
        assert!(!dst_a.join("1.NEF").exists());
        assert_eq!(fs::read(a.join("1.NEF")).unwrap(), b"new-raw");

        let _ = fs::remove_dir_all(&dir);
    }

    /// 读回来对不上就不留副本，原片不动 / A copy that reads back differently is dropped; the source stays.
    #[test]
    fn a_copy_that_reads_back_wrong_is_not_kept() {
        let dir = crate::testutil::TempDir::new("copy-verified");
        let (src, dst) = (dir.path().join("a.jpg"), dir.path().join("b.jpg"));
        std::fs::write(&src, b"photo").unwrap();
        assert!(copy_verified_with(&src, &dst, &|_| Ok(0)).is_err());
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
        copy_verified_with(&src, &dst, &read_back_xxh3).unwrap();
        assert_eq!(std::fs::read(&dst).unwrap(), b"photo");
        assert!(copy_verified_with(&src, &dst, &read_back_xxh3).is_err(), "an existing file is never overwritten");
    }
}
