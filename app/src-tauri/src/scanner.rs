//! Folder listing: names, sizes and times only. Never opens a file, so a
//! folder of thousands of RAWs lists in milliseconds and the grid can render
//! placeholders before any thumbnail exists (Design.md §6.2).

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::Serialize;
use walkdir::WalkDir;

/// Extensions we can show, lower case. `ori` is listed so it can be paired
/// with its `orf` and dropped (PROGRESS.md decision 5).
const EXTENSIONS: &[&str] = &[
    "nef", "nrw", "cr3", "cr2", "arw", "raf", "orf", "ori", "dng", "pef", "rw2", "jpg", "jpeg",
];

/// Deeper trees than this are almost certainly not a photo folder.
const MAX_DEPTH: usize = 8;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    /// Path relative to the opened folder, `/`-separated.
    pub rel: String,
    pub size: u64,
    /// Modification time, milliseconds since the Unix epoch (0 if unknown).
    pub mtime: u64,
    /// Lower-case extension, for the format badge.
    pub ext: String,
}

pub struct Listing {
    pub entries: Vec<Entry>,
    pub paths: Vec<PathBuf>,
}

pub fn list(root: &Path, recursive: bool) -> std::io::Result<Listing> {
    if !root.is_dir() {
        return Err(std::io::Error::new(std::io::ErrorKind::NotFound, "not a folder"));
    }
    let depth = if recursive { MAX_DEPTH } else { 1 };
    let mut found: Vec<(String, PathBuf, String, u64, u64)> = Vec::new();
    for e in WalkDir::new(root).max_depth(depth).follow_links(false) {
        let Ok(e) = e else { continue };
        if !e.file_type().is_file() {
            continue;
        }
        let name = e.file_name().to_string_lossy();
        if name.starts_with("._") || name.starts_with('.') {
            continue; // macOS AppleDouble files on exFAT cards, dotfiles
        }
        let Some(ext) = e.path().extension().map(|x| x.to_string_lossy().to_ascii_lowercase()) else {
            continue;
        };
        if !EXTENSIONS.contains(&ext.as_str()) {
            continue;
        }
        let Ok(meta) = e.metadata() else { continue };
        let mtime = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map_or(0, |d| d.as_millis() as u64);
        let rel = e
            .path()
            .strip_prefix(root)
            .unwrap_or(e.path())
            .components()
            .map(|c| c.as_os_str().to_string_lossy())
            .collect::<Vec<_>>()
            .join("/");
        found.push((rel, e.into_path(), ext, meta.len(), mtime));
    }

    // Drop .ori files that have an .orf sibling with the same stem.
    let orf_stems: HashSet<String> = found
        .iter()
        .filter(|f| f.2 == "orf")
        .map(|f| stem(&f.0).to_ascii_lowercase())
        .collect();
    found.retain(|f| !(f.2 == "ori" && orf_stems.contains(&stem(&f.0).to_ascii_lowercase())));

    found.sort_by(|a, b| a.0.cmp(&b.0));
    let mut entries = Vec::with_capacity(found.len());
    let mut paths = Vec::with_capacity(found.len());
    for (rel, path, ext, size, mtime) in found {
        entries.push(Entry { rel, size, mtime, ext });
        paths.push(path);
    }
    Ok(Listing { entries, paths })
}

fn stem(rel: &str) -> &str {
    rel.rsplit_once('.').map_or(rel, |(s, _)| s)
}
