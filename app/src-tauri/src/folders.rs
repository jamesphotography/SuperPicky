//! Folder tree for the left panel: roots (volumes) and lazily listed
//! subfolders. Only directory entries are read, never file contents.

use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::scanner::is_image_ext;

/// A folder with more entries than this is counted only up to it, so one
/// huge directory cannot stall the tree. The UI shows "5000+".
const MAX_COUNT: u32 = 5000;
/// At most this many subfolders are returned per folder.
const MAX_CHILDREN: usize = 2000;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderNode {
    pub name: String,
    pub path: String,
    pub has_children: bool,
    /// Images directly inside (RAW and JPEG counted separately), capped.
    pub image_count: u32,
    pub count_capped: bool,
}

/// Top-level places: mounted volumes, plus the user's Pictures folder.
pub fn roots() -> Vec<FolderNode> {
    let mut out = Vec::new();
    #[cfg(target_os = "macos")]
    if let Ok(rd) = std::fs::read_dir("/Volumes") {
        let mut vols: Vec<PathBuf> = rd
            .flatten()
            .filter(|e| !e.file_name().to_string_lossy().starts_with('.'))
            .map(|e| e.path())
            .filter(|p| p.is_dir())
            .collect();
        vols.sort();
        out.extend(vols.iter().filter_map(|p| node(p)));
    }
    #[cfg(target_os = "windows")]
    for letter in b'A'..=b'Z' {
        let p = PathBuf::from(format!("{}:\\", letter as char));
        if p.is_dir()
            && let Some(mut n) = node(&p)
        {
            n.name = format!("{}:", letter as char);
            out.push(n);
        }
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    if let Some(n) = node(Path::new("/")) {
        out.push(n);
    }
    if let Some(home) = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")) {
        let pictures = Path::new(&home).join("Pictures");
        if pictures.is_dir()
            && let Some(n) = node(&pictures)
        {
            out.push(n);
        }
    }
    out
}

/// Subfolders of `path`, sorted by name (case-insensitive).
pub fn children(path: &Path) -> std::io::Result<Vec<FolderNode>> {
    let mut dirs: Vec<PathBuf> = std::fs::read_dir(path)?
        .flatten()
        .filter(|e| !e.file_name().to_string_lossy().starts_with('.'))
        .map(|e| e.path())
        .filter(|p| p.is_dir())
        .take(MAX_CHILDREN)
        .collect();
    dirs.sort_by_key(|p| p.file_name().map(|n| n.to_string_lossy().to_lowercase()));
    Ok(dirs.iter().filter_map(|p| node(p)).collect())
}

fn node(path: &Path) -> Option<FolderNode> {
    let name = path.file_name().map_or_else(|| path.to_string_lossy().into_owned(), |n| n.to_string_lossy().into_owned());
    let mut has_children = false;
    let mut image_count = 0u32;
    let mut seen = 0u32;
    let mut count_capped = false;
    if let Ok(rd) = std::fs::read_dir(path) {
        for e in rd.flatten() {
            seen += 1;
            if seen > MAX_COUNT {
                count_capped = true;
                break;
            }
            let fname = e.file_name();
            let fname = fname.to_string_lossy();
            if fname.starts_with('.') {
                continue;
            }
            let Ok(ft) = e.file_type() else { continue };
            if ft.is_dir() || (ft.is_symlink() && e.path().is_dir()) {
                has_children = true;
            } else if let Some((_, ext)) = fname.rsplit_once('.')
                && is_image_ext(&ext.to_ascii_lowercase())
            {
                image_count += 1;
            }
        }
    }
    Some(FolderNode { name, path: path.to_string_lossy().into_owned(), has_children, image_count, count_capped })
}
