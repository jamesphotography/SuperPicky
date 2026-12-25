//! Folders that another program (SuperPicky) or the system asks Birdsville to open.
//!
//! Two ways a folder arrives:
//! - **Launch arguments**: `birdsville /photos/2026-12-03` (Windows, Linux, or the macOS
//!   binary started directly / via `open -a Birdsville --args DIR`).
//! - **macOS "open" event** (`RunEvent::Opened`): `open -a Birdsville DIR`, or a folder
//!   dropped on the Dock icon. If Birdsville is already running, macOS sends the event to
//!   that instance instead of starting a second one.
//! - **Second launch** (single-instance plugin, all platforms): starting the binary again
//!   while Birdsville runs (Windows: SuperPicky runs `Birdsville.exe DIR`) hands that
//!   launch's arguments and working folder to the running instance, then the new process
//!   exits. A launch without a folder only brings the window forward.
//!
//! The front end may not be listening yet when a request arrives (the open event comes
//! before the web view has loaded). [`LaunchState`] keeps the request until the front end
//! asks for it at start-up ([`LaunchState::take_for_startup`]); after that every request
//! is sent at once as the [`EVENT`] event. One mutex covers both, so no request is lost
//! or delivered twice.

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::Serialize;

/// Event name the front end listens to for folders requested while it is running.
pub const EVENT: &str = "open-folder-request";

/// A folder to open, as sent to the front end.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct OpenRequest {
    pub path: String,
    /// The folder (or an ancestor) holds SuperPicky results. SuperPicky sorts photos
    /// into star/species subfolders, so the front end then includes subfolders unless
    /// the user saved another choice for this folder. The viewer edition never checks.
    pub superpicky: bool,
}

impl OpenRequest {
    /// Builds a request for `dir`, which must be an existing directory.
    pub fn for_dir(dir: &Path) -> Self {
        Self {
            path: dir.to_string_lossy().into_owned(),
            superpicky: cfg!(feature = "culling") && crate::cull_folder::find_db(dir).is_some(),
        }
    }
}

/// Turns a path given by the system or the command line into the folder to open:
/// a directory as is, a file as its parent directory. Relative paths are resolved
/// against `cwd`. Returns `None` for anything that does not exist.
pub fn folder_for(path: &Path, cwd: &Path) -> Option<PathBuf> {
    let abs = if path.is_absolute() { path.to_path_buf() } else { cwd.join(path) };
    let meta = std::fs::metadata(&abs).ok()?;
    let dir = if meta.is_dir() { abs } else { abs.parent()?.to_path_buf() };
    // Canonical form: no `..`, symlinks resolved, same string the folder tree uses.
    let dir = std::fs::canonicalize(&dir).unwrap_or(dir);
    #[cfg(windows)]
    let dir = strip_verbatim(dir);
    Some(dir)
}

/// `canonicalize` on Windows returns `\\?\C:\...`; the rest of the app uses `C:\...`.
#[cfg(windows)]
fn strip_verbatim(p: PathBuf) -> PathBuf {
    let s = p.to_string_lossy();
    if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
        PathBuf::from(format!(r"\\{rest}"))
    } else if let Some(rest) = s.strip_prefix(r"\\?\") {
        PathBuf::from(rest)
    } else {
        p
    }
}

/// First launch argument (after the program name) that names an existing file or
/// folder. Flags (`-x`, `--x`) and the old macOS `-psn_…` process argument are skipped.
pub fn folder_from_args<I>(args: I, cwd: &Path) -> Option<PathBuf>
where
    I: IntoIterator<Item = OsString>,
{
    args.into_iter()
        .skip(1)
        .filter(|a| !a.to_string_lossy().starts_with('-'))
        .find_map(|a| folder_for(Path::new(&a), cwd))
}

/// Folder from a URL in a macOS open event; only `file://` URLs are accepted.
#[cfg(target_os = "macos")]
pub fn folder_from_url(url: &tauri::Url) -> Option<PathBuf> {
    if url.scheme() != "file" {
        return None;
    }
    let path = url.to_file_path().ok()?;
    folder_for(&path, Path::new("/"))
}

#[derive(Default)]
struct Inner {
    /// Latest request that arrived before the front end was ready.
    pending: Option<OpenRequest>,
    /// The front end has asked for its start-up folder; later requests go out as events.
    ready: bool,
}

/// Holds requests until the front end is ready (see the module docs).
#[derive(Default)]
pub struct LaunchState(Mutex<Inner>);

impl LaunchState {
    /// State seeded with the folder from the launch arguments, if any.
    pub fn from_args<I>(args: I, cwd: &Path) -> Self
    where
        I: IntoIterator<Item = OsString>,
    {
        let state = Self::default();
        if let Some(dir) = folder_from_args(args, cwd) {
            state.lock().pending = Some(OpenRequest::for_dir(&dir));
        }
        state
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Inner> {
        // A panic while holding this lock cannot leave `Inner` half-written.
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Records a request. Returns it if the front end is ready and it should be
    /// sent as an event now; returns `None` if it was kept for start-up.
    pub fn offer(&self, req: OpenRequest) -> Option<OpenRequest> {
        let mut inner = self.lock();
        if inner.ready {
            Some(req)
        } else {
            inner.pending = Some(req);
            None
        }
    }

    /// Called once by the front end at start-up: marks it ready and hands over the
    /// request that arrived before, if any.
    pub fn take_for_startup(&self) -> Option<OpenRequest> {
        let mut inner = self.lock();
        inner.ready = true;
        inner.pending.take()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp() -> PathBuf {
        let d = std::env::temp_dir().join(format!("bv-launch-{}-{}", std::process::id(), rand_suffix()));
        std::fs::create_dir_all(&d).unwrap();
        // 与被测代码一样去掉 Windows 的 `\\?\` 前缀 / Strip `\\?\` like the code under test.
        let d = std::fs::canonicalize(&d).unwrap();
        #[cfg(windows)]
        let d = strip_verbatim(d);
        d
    }

    /// Unique per test in this process: tests run in parallel, and a clock
    /// reading can repeat, letting one test delete another's folder.
    fn rand_suffix() -> usize {
        static NEXT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
    }

    fn args(list: &[&str]) -> Vec<OsString> {
        list.iter().map(OsString::from).collect()
    }

    #[test]
    fn directory_argument_is_opened() {
        let d = tmp();
        let got = folder_from_args(args(&["birdsville", d.to_str().unwrap()]), Path::new("/"));
        assert_eq!(got, Some(d.clone()));
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn file_argument_opens_its_folder() {
        let d = tmp();
        let f = d.join("a.NEF");
        std::fs::write(&f, b"x").unwrap();
        assert_eq!(folder_from_args(args(&["bv", f.to_str().unwrap()]), Path::new("/")), Some(d.clone()));
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn relative_argument_uses_cwd() {
        let d = tmp();
        std::fs::create_dir(d.join("sub")).unwrap();
        assert_eq!(folder_from_args(args(&["bv", "sub"]), &d), Some(d.join("sub")));
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn flags_missing_paths_and_program_name_are_skipped() {
        let d = tmp();
        let got = folder_from_args(
            args(&[d.to_str().unwrap(), "-psn_0_12345", "--flag", "/no/such/dir", d.to_str().unwrap()]),
            Path::new("/"),
        );
        // The first item is the program name even if it is a folder.
        assert_eq!(got, Some(d.clone()));
        assert_eq!(folder_from_args(args(&["bv", "/no/such/dir"]), Path::new("/")), None);
        assert_eq!(folder_from_args(args(&["bv"]), Path::new("/")), None);
        std::fs::remove_dir_all(d).unwrap();
    }

    #[cfg(feature = "culling")]
    #[test]
    fn superpicky_flag_follows_report_db() {
        let d = tmp();
        assert!(!OpenRequest::for_dir(&d).superpicky);
        std::fs::create_dir_all(d.join(".superpicky")).unwrap();
        std::fs::write(d.join(".superpicky/report.db"), b"").unwrap();
        assert!(OpenRequest::for_dir(&d).superpicky);
        // A star subfolder finds the ancestor database too.
        std::fs::create_dir(d.join("3star")).unwrap();
        assert!(OpenRequest::for_dir(&d.join("3star")).superpicky);
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn request_before_ready_is_kept_once_then_events_flow() {
        let s = LaunchState::default();
        let a = OpenRequest { path: "/a".into(), superpicky: false };
        let b = OpenRequest { path: "/b".into(), superpicky: true };
        assert_eq!(s.offer(a), None);
        assert_eq!(s.offer(b.clone()), None, "latest request wins before start-up");
        assert_eq!(s.take_for_startup(), Some(b));
        assert_eq!(s.take_for_startup(), None, "handed over only once");
        let c = OpenRequest { path: "/c".into(), superpicky: false };
        assert_eq!(s.offer(c.clone()), Some(c), "after start-up requests are sent at once");
    }

    #[test]
    fn launch_args_seed_the_startup_request() {
        let d = tmp();
        let s = LaunchState::from_args(args(&["bv", d.to_str().unwrap()]), Path::new("/"));
        assert_eq!(s.take_for_startup().map(|r| r.path), Some(d.to_string_lossy().into_owned()));
        std::fs::remove_dir_all(d).unwrap();
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn only_file_urls_are_accepted() {
        let d = tmp();
        let url = tauri::Url::from_file_path(&d).unwrap();
        assert_eq!(folder_from_url(&url), Some(d.clone()));
        assert_eq!(folder_from_url(&tauri::Url::parse("https://example.com/x").unwrap()), None);
        std::fs::remove_dir_all(d).unwrap();
    }
}
