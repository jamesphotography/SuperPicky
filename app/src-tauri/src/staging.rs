//! Local staging batches for slow drives ("Send to Editor" + manual write-back).
//!
//! Pure filesystem logic with no Tauri dependency, unit-tested against temp dirs.

use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use walkdir::WalkDir;

pub const MANIFEST: &str = ".birdsville-batch.json";
const MAX_MANIFEST_BYTES: u64 = 16 << 20;
const MAX_WALK_DEPTH: usize = 8;
const MAX_WALK_ENTRIES: usize = 10_000;
const COPY_BUF_LEN: usize = 1 << 20; // 1 MiB

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Manifest {
    pub version: u32,
    pub source_root: PathBuf,
    pub editor: String,
    pub created_ms: u64,
    pub files: Vec<FileRec>,
    /// Relative paths (inside the batch) already written back.
    pub written: Vec<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct FileRec {
    /// Forward-slash relative path inside the batch.
    pub rel: String,
    /// Size and mtime of the staged copy in the batch.
    pub size: u64,
    pub mtime_ms: u64,
    /// Size and mtime of the source file at send time.
    pub src_size: u64,
    pub src_mtime_ms: u64,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct BatchInfo {
    pub path: String,
    pub name: String,
    pub source_root: Option<String>,
    pub editor: Option<String>,
    pub created_ms: u64,
    pub photos: usize,
    pub outputs: usize,
    pub bytes: u64,
    pub broken: bool,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64)
}

fn mtime_ms(meta: &fs::Metadata) -> u64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_millis() as u64)
}

fn is_sidecar_rel(rel: &str) -> bool {
    let p = Path::new(rel);
    p.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("xmp") || e.eq_ignore_ascii_case("dop"))
}

fn sanitize_label(label: &str) -> String {
    let cleaned: String = label
        .chars()
        .map(|c| match c {
            '/' | ':' | '\\' | '\0' => '-',
            c if c.is_control() => '-',
            _ => c,
        })
        .take(80)
        .collect();
    let trimmed = cleaned.trim().trim_matches('.');
    if trimmed.is_empty() {
        "batch".to_string()
    } else {
        trimmed.to_string()
    }
}

fn pick_batch_dir(workspace: &Path, base: &str) -> io::Result<PathBuf> {
    fs::create_dir_all(workspace)?;
    for n in 1u32..=999 {
        let name = if n == 1 {
            base.to_string()
        } else {
            format!("{base} {n}")
        };
        let candidate = workspace.join(&name);
        match fs::create_dir(&candidate) {
            Ok(()) => return Ok(candidate),
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e),
        }
    }
    Err(io::Error::new(io::ErrorKind::AlreadyExists, "too many batches with the same name"))
}

fn rel_under(path: &Path, root: &Path) -> io::Result<String> {
    let stripped = path
        .strip_prefix(root)
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "file is outside source root"))?;
    let mut parts = Vec::new();
    for comp in stripped.components() {
        match comp {
            Component::Normal(s) => {
                parts.push(
                    s.to_str()
                        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "non-UTF-8 path"))?,
                );
            }
            _ => return Err(io::Error::new(io::ErrorKind::InvalidInput, "invalid relative path")),
        }
    }
    if parts.is_empty() {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "empty relative path"));
    }
    Ok(parts.join("/"))
}

fn temp_sibling(dst: &Path) -> io::Result<PathBuf> {
    let name = dst
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "missing file name"))?;
    let parent = dst
        .parent()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "missing parent dir"))?;
    Ok(parent.join(format!(".bv-tmp-{name}")))
}

pub(crate) fn copy_file_atomic(
    src: &Path,
    dst: &Path,
    expected_size: u64,
    cancel: &AtomicBool,
    done: &mut u64,
    total: u64,
    progress: &mut dyn FnMut(u64, u64),
) -> io::Result<fs::Metadata> {
    if let Some(parent) = dst.parent() {
        fs::create_dir_all(parent)?;
    }
    let src_mtime = fs::metadata(src).ok().and_then(|m| m.modified().ok());
    let tmp = temp_sibling(dst)?;
    let res = (|| -> io::Result<()> {
        let mut reader = File::open(src)?;
        let mut writer = File::create(&tmp)?;
        let mut buf = vec![0u8; COPY_BUF_LEN];
        let mut written = 0u64;
        loop {
            if cancel.load(Ordering::Relaxed) {
                return Err(io::Error::new(io::ErrorKind::Interrupted, "cancelled"));
            }
            let n = reader.read(&mut buf)?;
            if n == 0 {
                break;
            }
            writer.write_all(&buf[..n])?;
            written += n as u64;
            *done += n as u64;
            progress(*done, total);
        }
        writer.flush()?;
        writer.sync_all()?;
        if let Some(t) = src_mtime {
            let _ = writer.set_modified(t);
        }
        drop(writer);
        let actual = fs::metadata(&tmp)?.len();
        if actual != expected_size || written != expected_size {
            return Err(io::Error::other(format!(
                "size mismatch copying {}: expected {expected_size}, got {actual}",
                src.display()
            )));
        }
        fs::rename(&tmp, dst)?;
        Ok(())
    })();
    if res.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    res?;
    fs::metadata(dst)
}

/// Finds `<stem>.xmp` (`<filename>.xmp` for finished pictures) and `<filename>.dop` (any ASCII case) next to `primary`.
pub fn sidecars_of(primary: &Path) -> Vec<PathBuf> {
    let Some(dir) = primary.parent() else { return Vec::new() };
    let Some(file_name) = primary.file_name().and_then(|n| n.to_str()) else { return Vec::new() };
    let sidecar = crate::scanner::sidecar_path(primary);
    let Some(want_xmp) = sidecar.file_name().and_then(|n| n.to_str()) else { return Vec::new() };
    let want_dop = format!("{file_name}.dop");
    let Ok(rd) = fs::read_dir(dir) else { return Vec::new() };
    let mut out = Vec::new();
    for entry in rd.flatten() {
        let Ok(name) = entry.file_name().into_string() else { continue };
        if (name.eq_ignore_ascii_case(want_xmp) || name.eq_ignore_ascii_case(&want_dop))
            && entry.file_type().is_ok_and(|t| t.is_file())
        {
            out.push(entry.path());
        }
    }
    out
}

pub fn create_batch(
    workspace: &Path,
    label: &str,
    source_root: &Path,
    editor: &str,
    files: &[PathBuf],
    cancel: &AtomicBool,
    progress: &mut dyn FnMut(u64, u64),
) -> io::Result<PathBuf> {
    // Validate and deduplicate inputs before creating the batch directory.
    let mut seen = HashSet::new();
    let mut plan: Vec<(&Path, String, u64, u64)> = Vec::with_capacity(files.len());
    let mut total = 0u64;
    for path in files {
        let rel = rel_under(path, source_root)?;
        if !seen.insert(rel.clone()) {
            continue;
        }
        let meta = fs::metadata(path)?;
        let size = meta.len();
        total = total.saturating_add(size);
        plan.push((path.as_path(), rel, size, mtime_ms(&meta)));
    }

    let base = sanitize_label(label);
    let batch = pick_batch_dir(workspace, &base)?;

    let res = (|| -> io::Result<()> {
        let mut done = 0u64;
        let mut recs = Vec::with_capacity(plan.len());
        for (src, rel, src_size, src_mtime_ms) in plan {
            if cancel.load(Ordering::Relaxed) {
                return Err(io::Error::new(io::ErrorKind::Interrupted, "cancelled"));
            }
            let dst = batch.join(&rel);
            let dst_meta = copy_file_atomic(src, &dst, src_size, cancel, &mut done, total, progress)?;
            recs.push(FileRec {
                rel,
                size: dst_meta.len(),
                mtime_ms: mtime_ms(&dst_meta),
                src_size,
                src_mtime_ms,
            });
        }
        let manifest = Manifest {
            version: 1,
            source_root: source_root.to_path_buf(),
            editor: editor.to_string(),
            created_ms: now_ms(),
            files: recs,
            written: Vec::new(),
        };
        save_manifest(&batch, &manifest)?;
        Ok(())
    })();

    if let Err(e) = res {
        let _ = fs::remove_dir_all(&batch);
        return Err(e);
    }
    Ok(batch)
}

pub fn read_manifest(batch: &Path) -> Option<Manifest> {
    let p = batch.join(MANIFEST);
    let meta = fs::metadata(&p).ok()?;
    if !meta.is_file() || meta.len() > MAX_MANIFEST_BYTES {
        return None;
    }
    let data = fs::read(&p).ok()?;
    let m: Manifest = serde_json::from_slice(&data).ok()?;
    if m.version != 1 {
        return None;
    }
    Some(m)
}

pub fn save_manifest(batch: &Path, m: &Manifest) -> io::Result<()> {
    let dst = batch.join(MANIFEST);
    let tmp = temp_sibling(&dst)?;
    let data = serde_json::to_vec_pretty(m).map_err(io::Error::other)?;
    let res = (|| -> io::Result<()> {
        let mut f = File::create(&tmp)?;
        f.write_all(&data)?;
        f.flush()?;
        drop(f);
        fs::rename(&tmp, &dst)?;
        Ok(())
    })();
    if res.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    res
}

fn dir_bytes(dir: &Path) -> u64 {
    let mut sum = 0u64;
    for entry in WalkDir::new(dir)
        .max_depth(MAX_WALK_DEPTH)
        .follow_links(false)
        .into_iter()
        .take(MAX_WALK_ENTRIES)
        .flatten()
    {
        if entry.file_type().is_file()
            && let Ok(m) = entry.metadata()
        {
            sum = sum.saturating_add(m.len());
        }
    }
    sum
}

/// 是不是我们建的批次：有清单，或名字是 `batchLabel`（src/sendto.ts）起的「2026-12-07 1530 …」
/// （复制中断时还没写清单）。工作区可能被选成照片目录甚至软件安装目录，里面别的文件夹不算批次。
///
/// Whether a folder is one of our batches: it has a manifest, or a name made by `batchLabel`
/// (src/sendto.ts), "2026-12-07 1530 …" (a copy cut short has no manifest yet). The workspace may
/// be a photo folder or even the program folder; other folders in there are not batches.
fn is_batch_dir(path: &Path, name: &str) -> bool {
    let stamp = name.as_bytes();
    let named_by_us = stamp.len() > 16
        && stamp[..16].iter().zip(b"0000-00-00 0000 ").all(|(c, want)| match want {
            b'0' => c.is_ascii_digit(),
            _ => c == want,
        });
    named_by_us || path.join(MANIFEST).is_file()
}

pub fn list_batches(workspace: &Path) -> Vec<BatchInfo> {
    let Ok(rd) = fs::read_dir(workspace) else { return Vec::new() };
    let mut out = Vec::new();
    for entry in rd.flatten() {
        let Ok(ft) = entry.file_type() else { continue };
        if !ft.is_dir() {
            continue;
        }
        let Ok(name) = entry.file_name().into_string() else { continue };
        if name.starts_with('.') {
            continue;
        }
        let path = entry.path();
        if !is_batch_dir(&path, &name) {
            continue;
        }
        let bytes = dir_bytes(&path);
        match read_manifest(&path) {
            Some(m) => {
                let photos = m.files.iter().filter(|f| !is_sidecar_rel(&f.rel)).count();
                let outputs = classify(&path, &m).map_or(0, |v| v.len());
                out.push(BatchInfo {
                    path: path.to_string_lossy().into_owned(),
                    name,
                    source_root: Some(m.source_root.to_string_lossy().into_owned()),
                    editor: Some(m.editor),
                    created_ms: m.created_ms,
                    photos,
                    outputs,
                    bytes,
                    broken: false,
                });
            }
            None => {
                let created_ms = entry.metadata().map(|m| mtime_ms(&m)).unwrap_or(0);
                out.push(BatchInfo {
                    path: path.to_string_lossy().into_owned(),
                    name,
                    source_root: None,
                    editor: None,
                    created_ms,
                    photos: 0,
                    outputs: 0,
                    bytes,
                    broken: true,
                });
            }
        }
    }
    out.sort_by_key(|a| std::cmp::Reverse(a.created_ms));
    out
}

#[derive(Serialize, Clone, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
pub enum ItemKind {
    Output,
    Dop { conflict: bool },
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct WriteItem {
    pub rel: String,
    pub to: PathBuf,
    pub kind: ItemKind,
    pub size: u64,
    pub done: bool,
}

fn is_dop(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("dop"))
}

fn is_xmp(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("xmp"))
}

/// Scans `batch` for new outputs and new/modified `.dop` files to write back.
pub fn classify(batch: &Path, m: &Manifest) -> io::Result<Vec<(String, u64)>> {
    let manifest_map: HashMap<&str, &FileRec> = m.files.iter().map(|r| (r.rel.as_str(), r)).collect();
    let mut out = Vec::new();

    let iter = WalkDir::new(batch)
        .max_depth(MAX_WALK_DEPTH)
        .follow_links(false)
        .into_iter()
        .filter_entry(|e| {
            if e.depth() == 0 {
                return true;
            }
            e.file_name().to_str().is_some_and(|n| !n.starts_with('.'))
        });

    for entry in iter.take(MAX_WALK_ENTRIES) {
        let entry = match entry {
            Ok(e) => e,
            Err(_) => continue,
        };
        if !entry.file_type().is_file() {
            continue;
        }
        let Some(name) = entry.file_name().to_str() else { continue };
        if name.starts_with('.') || name.ends_with('~') {
            continue;
        }
        let p = entry.path();
        let Ok(rel) = rel_under(p, batch) else { continue };
        let Ok(meta) = entry.metadata() else { continue };
        let size = meta.len();

        if is_dop(p) || is_xmp(p) {
            let changed = match manifest_map.get(rel.as_str()) {
                None => true,
                Some(rec) => size != rec.size || mtime_ms(&meta) != rec.mtime_ms,
            };
            if changed {
                out.push((rel, size));
            }
        } else if !manifest_map.contains_key(rel.as_str()) {
            out.push((rel, size));
        }
    }

    out.sort_by(|a, b| a.0.cmp(&b.0));
    Ok(out)
}

/// Picks a non-existing `<stem>_bv[ -N ].<ext>` path in `dir` (never overwrites).
pub fn bv_name(dir: &Path, file_name: &str) -> PathBuf {
    let p = Path::new(file_name);
    let stem = p.file_stem().and_then(|s| s.to_str()).unwrap_or(file_name);
    let ext = p.extension().and_then(|e| e.to_str());
    let format_name = |n: u32| match (ext, n) {
        (Some(e), 1) => format!("{stem}_bv.{e}"),
        (Some(e), k) => format!("{stem}_bv-{k}.{e}"),
        (None, 1) => format!("{stem}_bv"),
        (None, k) => format!("{stem}_bv-{k}"),
    };
    let mut last = dir.join(format_name(1));
    for n in 1u32..=999 {
        let candidate = dir.join(format_name(n));
        if !candidate.exists() {
            return candidate;
        }
        last = candidate;
    }
    last
}

pub fn plan_writeback(batch: &Path, m: &Manifest, source_root: &Path) -> io::Result<Vec<WriteItem>> {
    let items = classify(batch, m)?;
    let manifest_map: HashMap<&str, &FileRec> = m.files.iter().map(|r| (r.rel.as_str(), r)).collect();
    let written_set: HashSet<&str> = m.written.iter().map(String::as_str).collect();
    let mut plan = Vec::with_capacity(items.len());

    for (rel, size) in items {
        let rel_path = Path::new(&rel);
        let Some(file_name) = rel_path.file_name().and_then(|n| n.to_str()) else { continue };
        let dest_dir = match rel_path.parent() {
            Some(p) if !p.as_os_str().is_empty() => source_root.join(p),
            _ => source_root.to_path_buf(),
        };
        let (to, kind) = if is_dop(rel_path) || is_xmp(rel_path) {
            let to = dest_dir.join(file_name);
            let conflict = match fs::metadata(&to) {
                Ok(meta) => match manifest_map.get(rel.as_str()) {
                    None => true,
                    Some(rec) => meta.len() != rec.src_size || mtime_ms(&meta) != rec.src_mtime_ms,
                },
                Err(_) => false,
            };
            (to, ItemKind::Dop { conflict })
        } else {
            (bv_name(&dest_dir, file_name), ItemKind::Output)
        };
        let done = written_set.contains(rel.as_str());
        plan.push(WriteItem { rel, to, kind, size, done });
    }
    Ok(plan)
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct WriteReport {
    pub written: Vec<String>,
    pub failed: Vec<(String, String)>,
    pub skipped_conflicts: Vec<String>,
    pub removed: bool,
}

pub fn write_back(
    batch: &Path,
    source_root: &Path,
    overwrite: &HashSet<String>,
) -> io::Result<WriteReport> {
    let mut m = read_manifest(batch)
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "invalid or missing batch manifest"))?;
    let plan = plan_writeback(batch, &m, source_root)?;
    if plan.is_empty() {
        return Ok(WriteReport {
            written: Vec::new(),
            failed: Vec::new(),
            skipped_conflicts: Vec::new(),
            removed: false,
        });
    }

    let cancel = AtomicBool::new(false);
    let mut written = Vec::new();
    let mut failed = Vec::new();
    let mut skipped_conflicts = Vec::new();

    for item in &plan {
        if item.done {
            continue;
        }
        if matches!(item.kind, ItemKind::Dop { conflict: true }) && !overwrite.contains(&item.rel) {
            skipped_conflicts.push(item.rel.clone());
            continue;
        }

        let dst = match item.kind {
            ItemKind::Output if item.to.exists() => {
                let rel_path = Path::new(&item.rel);
                let file_name = rel_path.file_name().and_then(|n| n.to_str()).unwrap_or(&item.rel);
                let dir = item.to.parent().unwrap_or(source_root);
                bv_name(dir, file_name)
            }
            _ => item.to.clone(),
        };

        let src = batch.join(&item.rel);
        let mut done_bytes = 0u64;
        match copy_file_atomic(&src, &dst, item.size, &cancel, &mut done_bytes, item.size, &mut |_, _| {}) {
            Ok(_) => {
                written.push(item.rel.clone());
                if !m.written.iter().any(|w| w == &item.rel) {
                    m.written.push(item.rel.clone());
                }
                save_manifest(batch, &m)?;
            }
            Err(e) => {
                failed.push((item.rel.clone(), e.to_string()));
            }
        }
    }

    let removed = if failed.is_empty() && skipped_conflicts.is_empty() && !m.written.is_empty() {
        fs::remove_dir_all(batch)?;
        true
    } else {
        false
    };

    Ok(WriteReport { written, failed, skipped_conflicts, removed })
}

/// Removes a staging batch directory. Refuses directories without a valid manifest.
pub fn discard(batch: &Path) -> io::Result<()> {
    if read_manifest(batch).is_none() {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "not a valid staging batch"));
    }
    fs::remove_dir_all(batch)
}

#[cfg(target_os = "macos")]
pub fn free_bytes(path: &Path) -> io::Result<u64> {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;

    let mut cur = path;
    while !cur.exists() {
        match cur.parent() {
            Some(p) if p != cur => cur = p,
            _ => break,
        }
    }
    let c = CString::new(cur.as_os_str().as_bytes())
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "path contains NUL"))?;
    let mut stat: libc::statvfs = unsafe { std::mem::zeroed() };
    let rc = unsafe { libc::statvfs(c.as_ptr(), &mut stat) };
    if rc != 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(u64::from(stat.f_bavail).saturating_mul(stat.f_frsize as u64))
}

#[cfg(target_os = "windows")]
pub fn free_bytes(path: &Path) -> io::Result<u64> {
    use std::os::windows::ffi::OsStrExt;

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetDiskFreeSpaceExW(
            lp_directory_name: *const u16,
            lp_free_bytes_available_to_caller: *mut u64,
            lp_total_number_of_bytes: *mut u64,
            lp_total_number_of_free_bytes: *mut u64,
        ) -> i32;
    }

    let mut cur = path;
    while !cur.exists() {
        match cur.parent() {
            Some(p) if p != cur => cur = p,
            _ => break,
        }
    }
    let wide: Vec<u16> = cur.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
    let mut avail = 0u64;
    let mut total = 0u64;
    let mut total_free = 0u64;
    // SAFETY: `wide` is NUL-terminated UTF-16 and all out-pointers are valid aligned `u64`s.
    let ok = unsafe { GetDiskFreeSpaceExW(wide.as_ptr(), &mut avail, &mut total, &mut total_free) };
    if ok == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(avail)
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
pub fn free_bytes(_path: &Path) -> io::Result<u64> {
    Ok(u64::MAX)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("bv-staging-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn create_batch_keeps_subfolders() {
        let dir = tmp("subfolders");
        let src = dir.join("src");
        let ws = dir.join("ws");
        fs::create_dir_all(src.join("a/鸻 1")).unwrap();
        fs::create_dir_all(src.join("b")).unwrap();
        let f1 = src.join("a/鸻 1/DSC_1.NEF");
        let f2 = src.join("b/DSC_2.NEF");
        let x1 = src.join("a/鸻 1/DSC_1.xmp");
        let d1 = src.join("a/鸻 1/DSC_1.NEF.dop");
        fs::write(&f1, vec![1u8; 4096]).unwrap();
        fs::write(&f2, vec![2u8; 2048]).unwrap();
        fs::write(&x1, b"<xmp/>").unwrap();
        fs::write(&d1, b"dop-content").unwrap();

        let cancel = AtomicBool::new(false);
        let mut last = (0u64, 0u64);
        let batch = create_batch(
            &ws,
            "2026-12-07 1530 鸻鹬",
            &src,
            "DxO PhotoLab 10",
            &[f1.clone(), f2.clone(), x1.clone(), d1.clone()],
            &cancel,
            &mut |done, total| last = (done, total),
        )
        .unwrap();

        assert_eq!(fs::metadata(batch.join("a/鸻 1/DSC_1.NEF")).unwrap().len(), 4096);
        assert_eq!(fs::metadata(batch.join("b/DSC_2.NEF")).unwrap().len(), 2048);
        assert_eq!(fs::metadata(batch.join("a/鸻 1/DSC_1.xmp")).unwrap().len(), 6);
        assert_eq!(fs::metadata(batch.join("a/鸻 1/DSC_1.NEF.dop")).unwrap().len(), 11);
        assert_eq!(last.0, last.1);
        assert_eq!(last.1, 4096 + 2048 + 6 + 11);

        let m = read_manifest(&batch).unwrap();
        assert_eq!(m.version, 1);
        assert_eq!(m.files.len(), 4);
        let rec = m.files.iter().find(|r| r.rel == "a/鸻 1/DSC_1.NEF").unwrap();
        assert_eq!(rec.src_size, 4096);
        assert_eq!(rec.size, 4096);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn label_sanitised_and_deduped() {
        let dir = tmp("label");
        let src = dir.join("src");
        let ws = dir.join("ws");
        fs::create_dir_all(&src).unwrap();
        let f = src.join("A.NEF");
        fs::write(&f, b"raw").unwrap();
        let cancel = AtomicBool::new(false);

        let b1 = create_batch(&ws, "2026-12-07 1530 a/b", &src, "DxO", std::slice::from_ref(&f), &cancel, &mut |_, _| {}).unwrap();
        let b2 = create_batch(&ws, "2026-12-07 1530 a/b", &src, "DxO", &[f], &cancel, &mut |_, _| {}).unwrap();

        assert_eq!(b1.file_name().unwrap().to_str().unwrap(), "2026-12-07 1530 a-b");
        assert_eq!(b2.file_name().unwrap().to_str().unwrap(), "2026-12-07 1530 a-b 2");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn cancel_removes_batch() {
        let dir = tmp("cancel");
        let src = dir.join("src");
        let ws = dir.join("ws");
        fs::create_dir_all(&src).unwrap();
        let f = src.join("BIG.NEF");
        fs::write(&f, vec![7u8; 2 * 1024 * 1024]).unwrap();

        let cancel = AtomicBool::new(false);
        let res = create_batch(&ws, "cancelled", &src, "DxO", &[f], &cancel, &mut |_, _| {
            cancel.store(true, Ordering::Relaxed);
        });
        assert_eq!(res.unwrap_err().kind(), io::ErrorKind::Interrupted);
        assert!(!ws.join("cancelled").exists());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn sidecars_found_any_case() {
        let dir = tmp("sidecars");
        let primary = dir.join("DSC_1.NEF");
        let xmp = dir.join("DSC_1.XMP");
        let dop = dir.join("DSC_1.nef.DOP");
        let other = dir.join("DSC_2.xmp");
        fs::write(&primary, b"r").unwrap();
        fs::write(&xmp, b"x").unwrap();
        fs::write(&dop, b"d").unwrap();
        fs::write(&other, b"o").unwrap();

        let mut found = sidecars_of(&primary);
        found.sort();
        let mut expected = vec![xmp, dop];
        expected.sort();
        assert_eq!(found, expected);

        let _ = fs::remove_dir_all(&dir);
    }

    /// 工作区选成了软件安装目录：别的文件夹不是批次，不能报「损坏」。
    /// The workspace was set to the program folder: folders that are not ours are no broken batches.
    #[test]
    fn list_ignores_folders_that_are_not_batches() {
        let ws = tmp("foreign");
        for name in ["resources", "engine", "SuperBirdIDPlugin.lrplugin", "2026-12-03", "2026-12-03 湿地"] {
            fs::create_dir_all(ws.join(name)).unwrap();
        }
        assert!(list_batches(&ws).is_empty());
        // 复制到一半中断的批次没有清单，按名字仍认得出 / A copy cut short has no manifest; its name still tells.
        fs::create_dir_all(ws.join("2026-12-07 1530 鸻鹬")).unwrap();
        let batches = list_batches(&ws);
        assert_eq!(batches.len(), 1);
        assert!(batches[0].broken && batches[0].name == "2026-12-07 1530 鸻鹬");
        let _ = fs::remove_dir_all(ws);
    }

    #[test]
    fn list_marks_broken_batch() {
        let dir = tmp("broken");
        let ws = dir.join("ws");
        let bad = ws.join("bad-batch");
        fs::create_dir_all(&bad).unwrap();
        fs::write(bad.join(MANIFEST), b"{oops").unwrap();

        let batches = list_batches(&ws);
        assert_eq!(batches.len(), 1);
        assert_eq!(batches[0].name, "bad-batch");
        assert!(batches[0].broken);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn file_outside_root_rejected() {
        let dir = tmp("outside");
        let src = dir.join("src");
        let outside = dir.join("other");
        let ws = dir.join("ws");
        fs::create_dir_all(&src).unwrap();
        fs::create_dir_all(&outside).unwrap();
        let f = outside.join("A.NEF");
        fs::write(&f, b"r").unwrap();

        let cancel = AtomicBool::new(false);
        let err = create_batch(&ws, "out", &src, "DxO", &[f], &cancel, &mut |_, _| {}).unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::InvalidInput);
        assert!(!ws.join("out").exists());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn classify_finds_new_files() {
        let dir = tmp("classify");
        let src = dir.join("src");
        let ws = dir.join("ws");
        fs::create_dir_all(&src).unwrap();
        let raw = src.join("DSC_1.NEF");
        fs::write(&raw, b"raw").unwrap();
        let cancel = AtomicBool::new(false);
        let batch = create_batch(&ws, "b", &src, "DxO", &[raw], &cancel, &mut |_, _| {}).unwrap();
        let m = read_manifest(&batch).unwrap();

        fs::create_dir_all(batch.join("x")).unwrap();
        fs::write(batch.join("x/DSC_1_DxO.jpg"), b"jpg").unwrap();
        fs::write(batch.join("DSC_1.psd"), b"psddata").unwrap();
        fs::write(batch.join(".DS_Store"), b"mac").unwrap();
        fs::write(batch.join("DSC_1.xmp"), b"xmp").unwrap();
        fs::write(batch.join("tmp~"), b"tmp").unwrap();

        let items = classify(&batch, &m).unwrap();
        let rels: Vec<&str> = items.iter().map(|(r, _)| r.as_str()).collect();
        assert_eq!(rels, vec!["DSC_1.psd", "DSC_1.xmp", "x/DSC_1_DxO.jpg"]);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn xmp_new_and_modified_written_back_without_losing_edits() {
        let dir = tmp("xmp-wb");
        let src = dir.join("src");
        let ws = dir.join("ws");
        fs::create_dir_all(&src).unwrap();
        let raw1 = src.join("DSC_1.NEF");
        let raw2 = src.join("DSC_2.NEF");
        let xmp2 = src.join("DSC_2.xmp");
        fs::write(&raw1, b"raw1").unwrap();
        fs::write(&raw2, b"raw2").unwrap();
        fs::write(&xmp2, b"<xmp>v1</xmp>").unwrap();

        let cancel = AtomicBool::new(false);
        let batch = create_batch(
            &ws,
            "lr",
            &src,
            "Lightroom",
            &[raw1, raw2, xmp2.clone()],
            &cancel,
            &mut |_, _| {},
        )
        .unwrap();
        let m = read_manifest(&batch).unwrap();

        // Unchanged existing xmp2 is not included in classify().
        assert!(classify(&batch, &m).unwrap().is_empty());

        // External editor creates a new xmp for DSC_1 and modifies DSC_2.xmp.
        fs::write(batch.join("DSC_1.xmp"), b"<xmp>new-edit</xmp>").unwrap();
        fs::write(batch.join("DSC_2.xmp"), b"<xmp>v2-edited-longer</xmp>").unwrap();

        let items = classify(&batch, &m).unwrap();
        let rels: Vec<&str> = items.iter().map(|(r, _)| r.as_str()).collect();
        assert_eq!(rels, vec!["DSC_1.xmp", "DSC_2.xmp"]);

        let report = write_back(&batch, &src, &HashSet::new()).unwrap();
        assert_eq!(report.written, vec!["DSC_1.xmp", "DSC_2.xmp"]);
        assert!(report.failed.is_empty());
        assert!(report.removed);
        assert_eq!(fs::read(src.join("DSC_1.xmp")).unwrap(), b"<xmp>new-edit</xmp>");
        assert_eq!(fs::read(&xmp2).unwrap(), b"<xmp>v2-edited-longer</xmp>");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn dop_changed_is_written() {
        let dir = tmp("dop-changed");
        let src = dir.join("src");
        let ws = dir.join("ws");
        fs::create_dir_all(&src).unwrap();
        let raw = src.join("DSC_1.NEF");
        let dop = src.join("DSC_1.NEF.dop");
        fs::write(&raw, b"raw").unwrap();
        fs::write(&dop, b"v1").unwrap();
        let cancel = AtomicBool::new(false);
        let batch = create_batch(&ws, "b", &src, "DxO", &[raw, dop], &cancel, &mut |_, _| {}).unwrap();
        let m = read_manifest(&batch).unwrap();

        // Unchanged dop is not written back.
        assert!(classify(&batch, &m).unwrap().is_empty());

        // Modified dop (different size) is included.
        fs::write(batch.join("DSC_1.NEF.dop"), b"v2-longer").unwrap();
        let items = classify(&batch, &m).unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].0, "DSC_1.NEF.dop");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn bv_name_never_overwrites() {
        let dir = tmp("bv-name");
        assert_eq!(bv_name(&dir, "DSC_1_DxO.jpg"), dir.join("DSC_1_DxO_bv.jpg"));
        assert_eq!(bv_name(&dir, "noext"), dir.join("noext_bv"));
        fs::write(dir.join("a_bv.jpg"), b"old").unwrap();
        assert_eq!(bv_name(&dir, "a.jpg"), dir.join("a_bv-2.jpg"));
        fs::write(dir.join("a_bv-2.jpg"), b"old2").unwrap();
        assert_eq!(bv_name(&dir, "a.jpg"), dir.join("a_bv-3.jpg"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn plan_maps_subfolders() {
        let dir = tmp("plan-sub");
        let src = dir.join("src");
        let ws = dir.join("ws");
        fs::create_dir_all(src.join("鸻 1")).unwrap();
        let raw = src.join("鸻 1/DSC_1.NEF");
        fs::write(&raw, b"raw").unwrap();
        let cancel = AtomicBool::new(false);
        let batch = create_batch(&ws, "b", &src, "DxO", &[raw], &cancel, &mut |_, _| {}).unwrap();
        let m = read_manifest(&batch).unwrap();

        fs::create_dir_all(batch.join("鸻 1/DxO")).unwrap();
        fs::write(batch.join("鸻 1/DxO/a.jpg"), b"out").unwrap();

        let plan = plan_writeback(&batch, &m, &src).unwrap();
        assert_eq!(plan.len(), 1);
        assert_eq!(plan[0].rel, "鸻 1/DxO/a.jpg");
        assert_eq!(plan[0].to, src.join("鸻 1/DxO/a_bv.jpg"));
        assert_eq!(plan[0].kind, ItemKind::Output);
        assert!(!plan[0].done);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn dop_conflict_detected() {
        let dir = tmp("dop-conflict");
        let src = dir.join("src");
        let ws = dir.join("ws");
        fs::create_dir_all(&src).unwrap();
        let raw = src.join("DSC_1.NEF");
        let dop = src.join("DSC_1.NEF.dop");
        fs::write(&raw, b"raw").unwrap();
        fs::write(&dop, b"v1").unwrap();
        let cancel = AtomicBool::new(false);
        let batch = create_batch(&ws, "b", &src, "DxO", &[raw, dop.clone()], &cancel, &mut |_, _| {}).unwrap();
        let m = read_manifest(&batch).unwrap();

        fs::write(batch.join("DSC_1.NEF.dop"), b"edited-in-batch").unwrap();

        // Source dop unchanged -> no conflict.
        let plan1 = plan_writeback(&batch, &m, &src).unwrap();
        assert_eq!(plan1.len(), 1);
        assert_eq!(plan1[0].kind, ItemKind::Dop { conflict: false });
        assert_eq!(plan1[0].to, dop);

        // Source dop modified after send -> conflict.
        fs::write(&dop, b"modified-on-nas").unwrap();
        let plan2 = plan_writeback(&batch, &m, &src).unwrap();
        assert_eq!(plan2.len(), 1);
        assert_eq!(plan2[0].kind, ItemKind::Dop { conflict: true });

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn write_back_copies_and_removes() {
        let dir = tmp("wb-ok");
        let src = dir.join("src");
        let ws = dir.join("ws");
        fs::create_dir_all(&src).unwrap();
        let raw = src.join("DSC_1.NEF");
        fs::write(&raw, b"raw").unwrap();
        let cancel = AtomicBool::new(false);
        let batch = create_batch(&ws, "b", &src, "DxO", &[raw], &cancel, &mut |_, _| {}).unwrap();
        fs::write(batch.join("DSC_1_DxO.jpg"), b"edited").unwrap();

        let report = write_back(&batch, &src, &HashSet::new()).unwrap();
        assert_eq!(report.written, vec!["DSC_1_DxO.jpg"]);
        assert!(report.failed.is_empty());
        assert!(report.skipped_conflicts.is_empty());
        assert!(report.removed);
        assert!(!batch.exists());
        assert_eq!(fs::read(src.join("DSC_1_DxO_bv.jpg")).unwrap(), b"edited");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn written_persisted_per_file() {
        let dir = tmp("wb-persist");
        let src = dir.join("src");
        let ws = dir.join("ws");
        fs::create_dir_all(&src).unwrap();
        let raw = src.join("DSC_1.NEF");
        fs::write(&raw, b"raw").unwrap();
        let cancel = AtomicBool::new(false);
        let batch = create_batch(&ws, "b", &src, "DxO", &[raw], &cancel, &mut |_, _| {}).unwrap();

        fs::write(batch.join("a.jpg"), b"first").unwrap();
        fs::create_dir_all(batch.join("sub")).unwrap();
        fs::write(batch.join("sub/b.jpg"), b"second").unwrap();
        // Block the second item's target directory with a regular file.
        fs::write(src.join("sub"), b"blocker").unwrap();

        let report = write_back(&batch, &src, &HashSet::new()).unwrap();
        assert_eq!(report.written, vec!["a.jpg"]);
        assert_eq!(report.failed.len(), 1);
        assert_eq!(report.failed[0].0, "sub/b.jpg");
        assert!(!report.removed);
        assert!(batch.exists());
        let m = read_manifest(&batch).unwrap();
        assert_eq!(m.written, vec!["a.jpg"]);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn write_back_resumes_after_failure() {
        let dir = tmp("wb-resume");
        let src = dir.join("src");
        let ws = dir.join("ws");
        fs::create_dir_all(&src).unwrap();
        let raw = src.join("DSC_1.NEF");
        fs::write(&raw, b"raw").unwrap();
        let cancel = AtomicBool::new(false);
        let batch = create_batch(&ws, "b", &src, "DxO", &[raw], &cancel, &mut |_, _| {}).unwrap();

        fs::write(batch.join("a.jpg"), b"first").unwrap();
        fs::create_dir_all(batch.join("sub")).unwrap();
        fs::write(batch.join("sub/b.jpg"), b"second").unwrap();
        fs::write(src.join("sub"), b"blocker").unwrap();

        let r1 = write_back(&batch, &src, &HashSet::new()).unwrap();
        assert_eq!(r1.written, vec!["a.jpg"]);
        assert_eq!(r1.failed.len(), 1);
        assert!(!r1.removed);

        // Fix the blocker and retry.
        fs::remove_file(src.join("sub")).unwrap();
        let r2 = write_back(&batch, &src, &HashSet::new()).unwrap();
        assert_eq!(r2.written, vec!["sub/b.jpg"]);
        assert!(r2.failed.is_empty());
        assert!(r2.removed);
        assert!(!batch.exists());
        assert_eq!(fs::read(src.join("a_bv.jpg")).unwrap(), b"first");
        assert!(!src.join("a_bv-2.jpg").exists());
        assert_eq!(fs::read(src.join("sub/b_bv.jpg")).unwrap(), b"second");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn conflict_skipped_unless_overwrite() {
        let dir = tmp("wb-conflict");
        let src = dir.join("src");
        let ws = dir.join("ws");
        fs::create_dir_all(&src).unwrap();
        let raw = src.join("DSC_1.NEF");
        let dop = src.join("DSC_1.NEF.dop");
        fs::write(&raw, b"raw").unwrap();
        fs::write(&dop, b"v1").unwrap();
        let cancel = AtomicBool::new(false);
        let batch = create_batch(&ws, "b", &src, "DxO", &[raw, dop.clone()], &cancel, &mut |_, _| {}).unwrap();
        fs::write(batch.join("DSC_1.NEF.dop"), b"batch-v2").unwrap();
        fs::write(&dop, b"nas-v2-changed").unwrap();

        // Without overwrite: skipped, batch kept, NAS dop untouched.
        let r1 = write_back(&batch, &src, &HashSet::new()).unwrap();
        assert!(r1.written.is_empty());
        assert_eq!(r1.skipped_conflicts, vec!["DSC_1.NEF.dop"]);
        assert!(!r1.removed);
        assert!(batch.exists());
        assert_eq!(fs::read(&dop).unwrap(), b"nas-v2-changed");

        // With overwrite: written and batch removed.
        let mut ow = HashSet::new();
        ow.insert("DSC_1.NEF.dop".to_string());
        let r2 = write_back(&batch, &src, &ow).unwrap();
        assert_eq!(r2.written, vec!["DSC_1.NEF.dop"]);
        assert!(r2.skipped_conflicts.is_empty());
        assert!(r2.removed);
        assert!(!batch.exists());
        assert_eq!(fs::read(&dop).unwrap(), b"batch-v2");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn zero_outputs_keeps_batch() {
        let dir = tmp("wb-zero");
        let src = dir.join("src");
        let ws = dir.join("ws");
        fs::create_dir_all(&src).unwrap();
        let raw = src.join("DSC_1.NEF");
        fs::write(&raw, b"raw").unwrap();
        let cancel = AtomicBool::new(false);
        let batch = create_batch(&ws, "b", &src, "DxO", &[raw], &cancel, &mut |_, _| {}).unwrap();

        let r = write_back(&batch, &src, &HashSet::new()).unwrap();
        assert!(r.written.is_empty());
        assert!(r.failed.is_empty());
        assert!(!r.removed);
        assert!(batch.exists());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn discard_refuses_non_batch() {
        let dir = tmp("discard");
        let random = dir.join("not-a-batch");
        fs::create_dir_all(&random).unwrap();
        fs::write(random.join("keep.txt"), b"important").unwrap();

        let err = discard(&random).unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::InvalidInput);
        assert!(random.join("keep.txt").exists());

        let _ = fs::remove_dir_all(&dir);
    }
}
