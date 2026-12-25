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
