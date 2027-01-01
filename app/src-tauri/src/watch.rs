//! 监控打开的文件夹：外部新增、删除照片后通知前端刷新。
//!
//! Watches the open folder and reports photos that other programs added, removed or finished
//! writing. File-system events only say "something happened here"; what counts is decided by
//! listing again and comparing, so our own sidecar and rating writes never cause a refresh.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::mpsc::{Receiver, RecvTimeoutError, channel};
use std::time::{Duration, Instant};

use notify::{Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;

use crate::scanner;

/// Files are listed once nothing happened for this long (a copy keeps sending events)…
const QUIET: Duration = Duration::from_millis(1500);
/// …or, during a long copy, this long after the first event.
const MAX_WAIT: Duration = Duration::from_secs(10);
/// A JPEG changes by a few KB when a rating is written into it; a copy still running, by more.
const JPEG_SLACK: u64 = 256 << 10;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
pub struct Change {
    pub generation: u64,
    pub added: usize,
    pub removed: usize,
    /// Listed while still being copied: their thumbnails were made from a partial file.
    pub completed: usize,
}

/// What is on screen: size by relative path.
pub type Baseline = HashMap<String, u64>;

pub fn baseline(entries: &[scanner::Entry]) -> Baseline {
    entries.iter().map(|e| (e.rel.clone(), e.size)).collect()
}

fn diff(old: &Baseline, new: &[scanner::Entry], generation: u64) -> Option<Change> {
    let mut c = Change { generation, ..Change::default() };
    let mut kept = 0;
    for e in new {
        match old.get(&e.rel) {
            None => c.added += 1,
            Some(size) => {
                kept += 1;
                let slack = if matches!(e.ext.as_str(), "jpg" | "jpeg") { JPEG_SLACK } else { 0 };
                c.completed += usize::from(size.abs_diff(e.size) > slack);
            }
        }
    }
    c.removed = old.len() - kept;
    (c.added + c.removed + c.completed > 0).then_some(c)
}

/// Could this event change the listing? Folders have no extension we know: they count.
fn relevant(e: &Event) -> bool {
    !matches!(e.kind, EventKind::Access(_))
        && e.paths.iter().any(|p| match p.extension().and_then(|x| x.to_str()) {
            Some(ext) => {
                let ext = ext.to_ascii_lowercase();
                scanner::is_image_ext(&ext) || scanner::is_video_ext(&ext)
            }
            None => true,
        })
}

#[derive(Default)]
pub struct FolderWatch {
    /// The folder's generation and its watcher; dropping the watcher ends its thread.
    current: Mutex<(u64, Option<RecommendedWatcher>)>,
}

impl FolderWatch {
    /// Watches `root` instead of the previous folder. Where watching is not possible (some
    /// network shares) nothing is reported and "Reload" still works.
    #[allow(clippy::too_many_arguments)]
    pub fn start(
        &self,
        generation: u64,
        root: PathBuf,
        recursive: bool,
        show_hidden: bool,
        show_exports: bool,
        old: Baseline,
        on_change: impl Fn(Change) + Send + 'static,
    ) {
        let mut current = self.current.lock().unwrap();
        if generation <= current.0 {
            return;
        }
        *current = (generation, None);
        let (tx, rx) = channel();
        let watcher = notify::recommended_watcher(move |e: notify::Result<Event>| {
            if e.is_ok_and(|e| relevant(&e)) {
                let _ = tx.send(());
            }
        });
        let Ok(mut watcher) = watcher else { return };
        let mode = if recursive { RecursiveMode::Recursive } else { RecursiveMode::NonRecursive };
        if let Err(e) = watcher.watch(&root, mode) {
            eprintln!("folder watch: {}: {e}", root.display());
            return;
        }
        let spawned = std::thread::Builder::new()
            .name("folder-watch".into())
            .spawn(move || run(&rx, &root, recursive, show_hidden, show_exports, &old, generation, on_change));
        if spawned.is_ok() {
            current.1 = Some(watcher);
        }
    }

    /// Stops watching (a collection was opened).
    pub fn stop(&self, generation: u64) {
        let mut current = self.current.lock().unwrap();
        if generation > current.0 {
            *current = (generation, None);
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn run(
    rx: &Receiver<()>,
    root: &Path,
    recursive: bool,
    show_hidden: bool,
    show_exports: bool,
    old: &Baseline,
    generation: u64,
    on_change: impl Fn(Change),
) {
    while rx.recv().is_ok() {
        let first = Instant::now();
        while first.elapsed() < MAX_WAIT {
            match rx.recv_timeout(QUIET) {
                Ok(()) => {}
                Err(RecvTimeoutError::Timeout) => break,
                Err(RecvTimeoutError::Disconnected) => return,
            }
        }
        // An unmounted drive is not "every photo was deleted".
        if let Ok(now) = scanner::list(root, recursive, show_hidden, show_exports)
            && let Some(change) = diff(old, &now.entries, generation)
        {
            on_change(change);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn reports_new_photos_but_not_ratings() {
        let dir = std::env::temp_dir().join(format!("bv-watch-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let dir = dir.canonicalize().unwrap();
        fs::write(dir.join("a.jpg"), b"x").unwrap();
        let old = baseline(&scanner::list(&dir, false, false, false).unwrap().entries);
        let (tx, rx) = channel();
        let watch = FolderWatch::default();
        watch.start(7, dir.clone(), false, false, false, old, move |c| tx.send(c).unwrap());

        // A rating: the JPEG is rewritten a little larger, a sidecar appears.
        fs::write(dir.join("a.jpg"), b"xy").unwrap();
        fs::write(dir.join("b.xmp"), b"x").unwrap();
        assert!(rx.recv_timeout(Duration::from_secs(4)).is_err());

        fs::write(dir.join("b.nef"), b"x").unwrap();
        let c = rx.recv_timeout(Duration::from_secs(15)).expect("change");
        assert_eq!(c, Change { generation: 7, added: 1, removed: 0, completed: 0 });
        // An older folder cannot take over again.
        watch.start(3, dir.clone(), false, false, false, Baseline::new(), |_| {});
        assert_eq!(watch.current.lock().unwrap().0, 7);
        drop(watch);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_finished_copy_and_a_deletion_count() {
        let dir = std::env::temp_dir().join(format!("bv-watch-diff-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("a.nef"), b"whole file").unwrap();
        let now = scanner::list(&dir, false, false, false).unwrap().entries;
        let old = Baseline::from([("a.nef".into(), 3), ("gone.nef".into(), 1)]);
        assert_eq!(diff(&old, &now, 1), Some(Change { generation: 1, added: 0, removed: 1, completed: 1 }));
        assert_eq!(diff(&baseline(&now), &now, 1), None);
        let _ = fs::remove_dir_all(&dir);
    }
}
