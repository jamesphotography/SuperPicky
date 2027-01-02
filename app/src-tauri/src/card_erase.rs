//! 导入后清空存储卡。删除不可恢复，所以每一步宁可拒绝也不猜：
//! 只清空像相机卡的卷；里面有别的文件夹（移动硬盘）就拒绝；导入之后内容变过（换了卡、又拍了）也拒绝。
//!
//! Empties a camera card after an import. Nothing here can be undone, so when in doubt it refuses:
//! a volume holding anything besides camera folders may be a hard drive, and a card that changed
//! since the import may be another card mounted under the same name.

use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;
use std::{fs, io};

use serde::Serialize;
use walkdir::{DirEntry, WalkDir};

use crate::ingest;

/// What was on the card when the import read it.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Snapshot {
    pub files: usize,
    pub bytes: u64,
    hash: u64,
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct EraseReport {
    pub deleted: usize,
    pub failed: Vec<(String, String)>,
}

/// Folders cameras, drones and recorders create at the top of a card, lower case.
const CAMERA_DIRS: &[&str] =
    &["dcim", "private", "misc", "avf_info", "mp_root", "m4root", "xdroot", "contents", "crm", "xfvc", "ad_lumix", "nikon", "lost.dir"];
/// Camera index, settings and firmware files next to them.
const CAMERA_FILE_EXTS: &[&str] = &["dsc", "dat", "bin", "ctg", "ind", "url"];
/// Written by Windows; left alone, like every hidden folder.
const SYSTEM_NAMES: &[&str] = &["system volume information", "$recycle.bin", "desktop.ini", "thumbs.db"];

fn is_system(name: &str) -> bool {
    name.starts_with('.') || SYSTEM_NAMES.contains(&name.to_ascii_lowercase().as_str())
}

/// Only camera folders at the top? `notCard`, or `foreign:<names>` with up to five others.
pub fn check_layout(root: &Path) -> Result<(), String> {
    if ingest::is_camera_card(root).is_empty() {
        return Err("notCard".into());
    }
    let mut foreign = Vec::new();
    for e in fs::read_dir(root).map_err(|e| e.to_string())? {
        let e = e.map_err(|e| e.to_string())?;
        let name = e.file_name().to_string_lossy().into_owned();
        let lower = name.to_ascii_lowercase();
        let known = if e.file_type().map_err(|e| e.to_string())?.is_dir() {
            CAMERA_DIRS.contains(&lower.as_str())
        } else {
            lower.rsplit_once('.').is_some_and(|(_, ext)| CAMERA_FILE_EXTS.contains(&ext))
        };
        if !known && !is_system(&name) {
            foreign.push(name);
        }
    }
    foreign.sort();
    foreign.truncate(5);
    if foreign.is_empty() { Ok(()) } else { Err(format!("foreign:{}", foreign.join(", "))) }
}

/// Everything on the card except the system's own top-level entries, folders before their contents.
/// Links are not followed. (`contents_first` would list what `filter_entry` is meant to skip.)
fn walk(root: &Path) -> impl Iterator<Item = walkdir::Result<DirEntry>> {
    WalkDir::new(root)
        .min_depth(1)
        .follow_links(false)
        .sort_by_file_name()
        .into_iter()
        .filter_entry(|e| e.depth() != 1 || !is_system(&e.file_name().to_string_lossy()))
}

fn is_hidden(e: &DirEntry) -> bool {
    e.file_name().to_string_lossy().starts_with('.')
}

/// Name, size and time of every file, without reading any. Hidden files do not count: the
/// OS writes them by itself.
pub fn snapshot(root: &Path) -> io::Result<Snapshot> {
    let mut hasher = xxhash_rust::xxh3::Xxh3::new();
    let mut snap = Snapshot::default();
    for e in walk(root) {
        let e = e?;
        if e.file_type().is_dir() || is_hidden(&e) {
            continue;
        }
        let meta = e.metadata()?;
        let mtime = meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0, |d| d.as_secs());
        hasher.update(e.path().strip_prefix(root).unwrap_or(e.path()).to_string_lossy().as_bytes());
        hasher.update(&[0]);
        hasher.update(&meta.len().to_le_bytes());
        hasher.update(&mtime.to_le_bytes());
        snap.files += 1;
        snap.bytes += meta.len();
    }
    snap.hash = hasher.digest();
    Ok(snap)
}

/// May this card be emptied? `keep`: the import's destinations, which must not be on it.
/// Errors are codes for the UI: `notCard`, `foreign:…`, `destOnCard`, `changed`.
pub fn check(root: &Path, at_import: &Snapshot, keep: &[PathBuf]) -> Result<(), String> {
    check_layout(root)?;
    let real = root.canonicalize().map_err(|e| e.to_string())?;
    for dest in keep {
        // A destination that cannot be resolved (its drive is gone) cannot be ruled out either.
        if dest.canonicalize().map_err(|e| format!("{}: {e}", dest.display()))?.starts_with(&real) {
            return Err("destOnCard".into());
        }
    }
    if snapshot(root).map_err(|e| e.to_string())? != *at_import {
        return Err("changed".into());
    }
    Ok(())
}

/// Deletes everything `walk` lists, for good, after checking once more. Files the card will not
/// give up (protected in the camera, write-locked card) are reported and left.
pub fn erase(root: &Path, at_import: &Snapshot, keep: &[PathBuf]) -> Result<EraseReport, String> {
    check(root, at_import, keep)?;
    let mut report = EraseReport::default();
    let mut entries = Vec::new();
    for e in walk(root) {
        match e {
            Ok(e) => entries.push(e),
            Err(e) => report.failed.push((root.display().to_string(), e.to_string())),
        }
    }
    // Backwards: contents before their folder.
    for e in entries.into_iter().rev() {
        if e.file_type().is_dir() {
            // Fails when a file inside could not be deleted, which is already in the report.
            if e.depth() > 1 || !e.file_name().eq_ignore_ascii_case("dcim") {
                let _ = fs::remove_dir(e.path());
            }
            continue;
        }
        // On Windows a link to a folder goes away like a folder.
        let res = fs::remove_file(e.path()).or_else(|err| {
            if e.path_is_symlink() { fs::remove_dir(e.path()) } else { Err(err) }
        });
        match res {
            Ok(()) => report.deleted += usize::from(!is_hidden(&e)),
            // macOS removes `._A.NEF` together with `A.NEF`.
            Err(err) if err.kind() == io::ErrorKind::NotFound => {}
            Err(err) => report.failed.push((e.file_name().to_string_lossy().into_owned(), err.to_string())),
        }
    }
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn card(name: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!("bv-erase-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        for (rel, bytes) in [
            ("DCIM/100NIKON/A.NEF", "raw-a"),
            ("DCIM/100NIKON/B.3FR", "raw-b"),
            ("PRIVATE/M4ROOT/CLIP/C.MP4", "video"),
            ("MISC/AUTPRINT.MRK", "x"),
            ("NIKON001.DSC", "x"),
            (".Spotlight-V100/store.db", "system"),
        ] {
            let p = root.join(rel);
            fs::create_dir_all(p.parent().unwrap()).unwrap();
            fs::write(p, bytes).unwrap();
        }
        root
    }

    #[test]
    fn erases_everything_but_keeps_an_empty_dcim() {
        let root = card("all");
        let snap = snapshot(&root).unwrap();
        assert_eq!((snap.files, snap.bytes), (5, 17));
        let r = erase(&root, &snap, &[]).unwrap();
        assert_eq!(r.deleted, 5);
        assert!(r.failed.is_empty(), "{:?}", r.failed);
        // An empty DCIM keeps the card recognisable, so it can still be ejected.
        assert_eq!(fs::read_dir(root.join("DCIM")).unwrap().count(), 0);
        assert!(!root.join("PRIVATE").exists() && !root.join("MISC").exists() && !root.join("NIKON001.DSC").exists());
        // The system's own folders are not ours to touch.
        assert!(root.join(".Spotlight-V100/store.db").exists());
        fs::remove_dir_all(&root).unwrap();
    }

    /// Z9 的 CFexpress 卡：`NIKON/<机身>` 是机身写的 FTP 发送列表，根目录可能还有固件。
    /// A card from a Z9: the body keeps its FTP send list in `NIKON/<body>`; a firmware file may
    /// lie at the top.
    #[test]
    fn erases_a_nikon_card_with_its_ftp_list_and_firmware() {
        let root = card("z9");
        fs::remove_dir_all(root.join("PRIVATE")).unwrap();
        fs::create_dir_all(root.join("NIKON/Z_9")).unwrap();
        fs::write(root.join("NIKON/Z_9/FTPSENDL.BIN"), b"list").unwrap();
        fs::write(root.join("Z_9_0532.bin"), b"firmware").unwrap();
        let snap = snapshot(&root).unwrap();
        assert!(erase(&root, &snap, &[]).unwrap().failed.is_empty());
        assert!(!root.join("NIKON").exists() && !root.join("Z_9_0532.bin").exists());
        fs::remove_dir_all(&root).unwrap();
    }

    /// 新款佳能机身在卡上建 DCIM、CRM、XFVC、MISC 四个目录（#219）。
    /// Recent Canon bodies create DCIM, CRM, XFVC and MISC on the card (#219).
    #[test]
    fn erases_a_canon_card_with_its_video_folders() {
        let root = card("canon");
        fs::create_dir_all(root.join("CRM/REEL_0001")).unwrap();
        fs::create_dir_all(root.join("XFVC/REEL_0001/XMLTAG")).unwrap();
        fs::write(root.join("XFVC/REEL_0001/A.MP4"), b"video").unwrap();
        let snap = snapshot(&root).unwrap();
        assert!(erase(&root, &snap, &[]).unwrap().failed.is_empty());
        assert!(!root.join("XFVC").exists() && !root.join("CRM").exists());
        fs::remove_dir_all(&root).unwrap();
    }

    /// 根目录有 DCIM 的移动硬盘 / A hard drive that happens to have a DCIM folder.
    #[test]
    fn refuses_a_drive_with_other_folders() {
        let root = card("drive");
        fs::create_dir_all(root.join("2026/2026-12-27")).unwrap();
        fs::write(root.join("2026/2026-12-27/Z.NEF"), b"keep").unwrap();
        let snap = snapshot(&root).unwrap();
        assert_eq!(erase(&root, &snap, &[]).unwrap_err(), "foreign:2026");
        assert!(root.join("DCIM/100NIKON/A.NEF").exists());
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn refuses_a_volume_without_camera_folders() {
        let root = card("plain");
        fs::remove_dir_all(root.join("DCIM")).unwrap();
        fs::remove_dir_all(root.join("PRIVATE")).unwrap();
        let snap = snapshot(&root).unwrap();
        assert_eq!(erase(&root, &snap, &[]).unwrap_err(), "notCard");
        assert!(root.join("NIKON001.DSC").exists());
        fs::remove_dir_all(&root).unwrap();
    }

    /// 导入后又多了一张：可能是新拍的，也可能是另一张同名的卡。
    /// One more photo since the import: newly taken, or another card with the same name.
    #[test]
    fn refuses_a_card_that_changed_since_the_import() {
        let root = card("changed");
        let snap = snapshot(&root).unwrap();
        fs::write(root.join("DCIM/100NIKON/NEW.NEF"), b"new").unwrap();
        assert_eq!(check(&root, &snap, &[]).unwrap_err(), "changed");
        assert_eq!(erase(&root, &snap, &[]).unwrap_err(), "changed");
        assert!(root.join("DCIM/100NIKON/A.NEF").exists());
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn same_names_with_other_sizes_count_as_changed() {
        let root = card("sizes");
        let snap = snapshot(&root).unwrap();
        fs::write(root.join("DCIM/100NIKON/A.NEF"), b"another photo").unwrap();
        assert_eq!(check(&root, &snap, &[]).unwrap_err(), "changed");
        fs::remove_dir_all(&root).unwrap();
    }

    /// 目标文件夹就在这张卡上时，清空会连副本一起删掉 / It would take the copies with it.
    #[test]
    fn refuses_when_the_destination_is_on_the_card() {
        let root = card("dest");
        let dest = root.join("DCIM/imported");
        fs::create_dir_all(&dest).unwrap();
        let snap = snapshot(&root).unwrap();
        assert_eq!(erase(&root, &snap, &[dest]).unwrap_err(), "destOnCard");
        assert!(root.join("DCIM/100NIKON/A.NEF").exists());
        fs::remove_dir_all(&root).unwrap();
    }

    /// 系统自己写的隐藏文件不算变化 / Hidden files the OS writes are not a change.
    #[test]
    fn hidden_system_files_are_not_a_change() {
        let root = card("hidden");
        let snap = snapshot(&root).unwrap();
        fs::write(root.join("DCIM/.DS_Store"), b"finder").unwrap();
        assert_eq!(check(&root, &snap, &[]), Ok(()));
        fs::remove_dir_all(&root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn links_are_removed_not_followed() {
        let root = card("link");
        let outside = root.with_extension("outside");
        fs::create_dir_all(&outside).unwrap();
        fs::write(outside.join("KEEP.NEF"), b"keep").unwrap();
        std::os::unix::fs::symlink(&outside, root.join("DCIM/link")).unwrap();
        let snap = snapshot(&root).unwrap();
        erase(&root, &snap, &[]).unwrap();
        assert!(outside.join("KEEP.NEF").exists());
        assert!(!root.join("DCIM/link").exists());
        fs::remove_dir_all(&root).unwrap();
        fs::remove_dir_all(&outside).unwrap();
    }
}
