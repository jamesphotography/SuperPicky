//! 判断文件夹是否由 SuperPicky 选过片，两个版本都用；只看文件是否存在，不读内容。
//! Tells whether SuperPicky has culled a folder. Both editions use this; it only checks that the
//! file exists and never reads it.

use std::path::{Path, PathBuf};

const MAX_ANCESTOR_HOPS: usize = 5;

/// Walks up from `dir` (at most `MAX_ANCESTOR_HOPS` levels) looking for `.superpicky/report.db`.
pub fn find_db(dir: &Path) -> Option<PathBuf> {
    let mut cur = dir;
    for _ in 0..=MAX_ANCESTOR_HOPS {
        let candidate = cur.join(".superpicky").join("report.db");
        if candidate.is_file() {
            return Some(candidate);
        }
        match cur.parent() {
            Some(p) if p != cur => cur = p,
            _ => break,
        }
    }
    None
}

/// 这个文件夹本身选过片 / This very folder has been culled.
pub fn has_results(dir: &Path) -> bool {
    dir.join(".superpicky").join("report.db").is_file()
}

/// 选片、改星级、改鸟种会把照片搬进别的子文件夹。对 `paths` 里已不在原处的，在同一个选片文件夹里
/// 找同名文件，恰好找到一个才算；其余不返回，宁可显示「找不到」也不指到另一张照片。
///
/// Culling, ratings and species changes move photos between subfolders. For each of `paths` that is
/// gone, looks for its name in the same culled folder; only a single match counts, as "not found"
/// is better than pointing at another photo.
#[cfg(feature = "culling")]
pub fn relocate(paths: &[PathBuf]) -> Vec<(PathBuf, PathBuf)> {
    use std::collections::HashMap;
    let mut wanted: HashMap<PathBuf, Vec<&PathBuf>> = HashMap::new();
    for path in paths.iter().filter(|p| !p.exists()) {
        // The subfolder may be gone too, once its last photo was moved.
        let Some(near) = path.ancestors().skip(1).find(|d| d.is_dir()) else { continue };
        let Some(root) = find_db(near).and_then(|db| db.parent()?.parent().map(Path::to_path_buf)) else { continue };
        wanted.entry(root).or_default().push(path);
    }
    let mut moved = Vec::new();
    for (root, gone) in wanted {
        let mut found: HashMap<String, Vec<PathBuf>> =
            gone.iter().filter_map(|p| Some((p.file_name()?.to_string_lossy().to_lowercase(), Vec::new()))).collect();
        let walk = walkdir::WalkDir::new(&root)
            .into_iter()
            .filter_entry(|e| e.depth() == 0 || !e.file_name().to_string_lossy().starts_with('.'));
        for e in walk.flatten().filter(|e| e.file_type().is_file()) {
            if let Some(at) = found.get_mut(&e.file_name().to_string_lossy().to_lowercase()) {
                at.push(e.into_path());
            }
        }
        for old in gone {
            let name = old.file_name().map(|n| n.to_string_lossy().to_lowercase()).unwrap_or_default();
            if let Some([only]) = found.get(&name).map(Vec::as_slice) {
                moved.push((old.clone(), only.clone()));
            }
        }
    }
    moved
}

#[cfg(all(test, feature = "culling"))]
mod tests {
    use super::*;
    use crate::testutil::TempDir;

    #[test]
    fn finds_moved_photos_by_name_only_when_there_is_one() {
        let tmp = TempDir::new("relocate");
        let day = tmp.path().join("day");
        let put = |dir: PathBuf, name: &str| {
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::write(dir.join(name), b"x").unwrap();
            dir.join(name)
        };
        put(day.join(".superpicky"), "report.db");
        put(day.join(".superpicky").join("cache"), "C.NEF");
        let a = put(day.join("Robin"), "A.NEF");
        let stays = put(day.clone(), "S.NEF");
        put(day.join("Robin"), "TWICE.NEF");
        put(day.join("Wren"), "TWICE.NEF");
        // Not in a culled folder.
        put(tmp.path().join("plain").join("x"), "P.NEF");
        let gone = [
            day.join("Gone").join("A.NEF"),
            stays,
            day.join("TWICE.NEF"),
            day.join("C.NEF"),
            tmp.path().join("plain").join("P.NEF"),
            tmp.path().join("unplugged").join("day").join("A.NEF"),
        ];
        assert_eq!(relocate(&gone), [(gone[0].clone(), a)]);
    }
}
