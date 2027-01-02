//! 后台跟着选片结果更新总库：选片、重置、改星、改种、删除、改名之后叫它一声，它过一会儿再读，
//! 连着改几十张也只读一次。出错只记日志，下次打开这个文件夹时会再对一遍。
//!
//! Keeps the library in step in the background. It is told after a cull, reset, rating, species
//! change, deletion or rename, and reads a moment later, so a run of changes is read once. Errors
//! are logged only: the folder is checked again the next time it is opened.

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::mpsc::{Receiver, Sender, channel};
use std::time::Duration;

use super::{Library, Synced};

const QUIET: Duration = Duration::from_millis(1_500);

pub struct Keeper {
    pub library: Arc<Library>,
    queue: Sender<PathBuf>,
}

impl Keeper {
    /// `on_change`：总库变了 / Called when the library has changed.
    pub fn start(library: Arc<Library>, on_change: impl Fn() + Send + 'static) -> Keeper {
        Self::with_quiet(library, QUIET, on_change)
    }

    fn with_quiet(library: Arc<Library>, quiet: Duration, on_change: impl Fn() + Send + 'static) -> Keeper {
        let (queue, waiting) = channel();
        let lib = Arc::clone(&library);
        let spawned = std::thread::Builder::new()
            .name("bird-library".into())
            .spawn(move || keep(&lib, &waiting, quiet, &on_change));
        if let Err(e) = spawned {
            eprintln!("bird library: not kept up to date: {e}");
        }
        Keeper { library, queue }
    }

    /// 这些文件夹的结果可能变了；没选过片的也可以给 / The results of these folders may have changed.
    pub fn touch(&self, dirs: impl IntoIterator<Item = PathBuf>) {
        for dir in dirs {
            let _ = self.queue.send(dir);
        }
    }

    /// 做一件会改选片结果的事，做完更新涉及的文件夹。文件夹在做之前找：照片随后可能就不在原处了。
    /// Runs something that changes culling results, then has their folders read again. The folders
    /// are looked up first, as the photos may have moved afterwards.
    pub fn after<T>(&self, paths: &[PathBuf], change: impl FnOnce() -> T) -> T {
        let dirs: BTreeSet<&Path> = paths.iter().filter_map(|p| p.parent()).collect();
        let roots: BTreeSet<PathBuf> = dirs.into_iter().filter_map(culled_root).collect();
        let out = change();
        self.touch(roots);
        out
    }
}

/// `dir` 属于哪个选片文件夹 / The culled folder that `dir` belongs to.
pub fn culled_root(dir: &Path) -> Option<PathBuf> {
    Some(crate::cull_folder::find_db(dir)?.parent()?.parent()?.to_path_buf())
}

fn keep(library: &Library, waiting: &Receiver<PathBuf>, quiet: Duration, on_change: &dyn Fn()) {
    while let Ok(first) = waiting.recv() {
        let mut dirs = BTreeSet::from([first]);
        while let Ok(dir) = waiting.recv_timeout(quiet) {
            dirs.insert(dir);
        }
        let mut changed = false;
        for dir in dirs {
            match library.sync(&dir) {
                Ok(done) => changed |= matches!(done, Synced::Updated | Synced::Forgotten),
                Err(e) => eprintln!("bird library: {}: {e}", dir.display()),
            }
        }
        if changed {
            on_change();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testutil::TempDir;

    #[test]
    fn a_change_reaches_the_library_once() {
        let tmp = TempDir::new("keeper");
        let day = tmp.path().join("day");
        let sub = day.join("Robin");
        std::fs::create_dir_all(day.join(".superpicky")).unwrap();
        std::fs::create_dir_all(&sub).unwrap();
        let db = rusqlite::Connection::open(day.join(".superpicky").join("report.db")).unwrap();
        db.execute_batch("CREATE TABLE photos (filename TEXT, has_bird INTEGER, bird_species_en TEXT)").unwrap();

        let library = Arc::new(Library::open(Path::new(":memory:"), Path::new("")).unwrap());
        let (told, changes) = channel();
        let keeper = Keeper::with_quiet(library, Duration::from_millis(200), move || {
            let _ = told.send(());
        });
        // The photo is in a subfolder that is gone once the change is made.
        keeper.after(&[sub.join("A.NEF")], || {
            db.execute("INSERT INTO photos VALUES ('A', 1, 'Robin')", []).unwrap();
            std::fs::remove_dir(&sub).unwrap();
        });
        keeper.touch([day.clone(), tmp.path().join("not culled")]);
        changes.recv_timeout(Duration::from_secs(20)).unwrap();
        assert_eq!(keeper.library.species().unwrap()[0].key, "name:robin");
        assert!(changes.recv_timeout(Duration::from_millis(600)).is_err());
    }
}
