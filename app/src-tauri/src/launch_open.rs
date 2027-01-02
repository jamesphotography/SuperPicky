//! 系统或别的程序（SuperPicky 4.x、Lightroom、访达、资源管理器）要求打开的文件夹和照片。
//! Folders and photos that the system or another program asks this app to open.
//!
//! Three ways a request arrives:
//! - **Launch arguments**: `superpicky /photos/2026-12-03` or `superpicky A.NEF B.NEF`.
//! - **macOS "open" event** (`RunEvent::Opened`): a double-click, `open -a`, or a drop on the
//!   Dock icon. One event carries every file.
//! - **Second launch** (single-instance plugin, all platforms): starting the program again
//!   hands that launch's arguments and working folder to the running instance, then the new
//!   process exits. Windows starts the program once per file, so several selected photos
//!   arrive as several requests; [`LaunchState::offer`] joins them into one batch.
//!   A launch without a path only brings the window forward.
//!
//! The front end may not be listening yet when a request arrives (the open event comes
//! before the web view has loaded). [`LaunchState`] keeps the request until the front end
//! asks for it at start-up ([`LaunchState::take_for_startup`]); after that every request
//! is sent at once as an event. One mutex covers both, so no request is lost or delivered
//! twice.

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

use serde::Serialize;

/// Event for a folder or photos to open while the app is running; carries an [`OpenRequest`].
pub const EVENT: &str = "open-folder-request";
/// Event for more photos of the batch opened just before; carries a [`FilesAdded`].
pub const FILES_ADDED_EVENT: &str = "open-files-added";

/// 相隔不超过这么久的同文件夹照片算同一次双击 / Photos this close together, in one folder, are one double-click.
const BATCH_GAP: Duration = Duration::from_millis(500);

/// A folder to open, as sent to the front end.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct OpenRequest {
    pub path: String,
    /// The folder (or an ancestor) holds SuperPicky results. SuperPicky sorts photos
    /// into star/species subfolders, so the front end then includes subfolders unless
    /// the user saved another choice for this folder. The viewer edition never checks.
    pub superpicky: bool,
    /// 要直接显示的照片（完整路径，都在 `path` 里），第一张先显示；空 = 只打开文件夹。
    /// Photos to show (full paths, all inside `path`), the first one first; empty = just the
    /// folder. A photo may no longer exist: the front end then says so.
    pub files: Vec<String>,
}

/// 同一批里后到的照片，只追加选中 / Later photos of the same batch, to be added to the selection.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct FilesAdded {
    pub path: String,
    pub files: Vec<String>,
}

/// What to send to the front end now.
#[derive(Debug, PartialEq, Eq)]
pub enum Outgoing {
    Open(OpenRequest),
    Added(FilesAdded),
}

impl OpenRequest {
    /// Builds a request for the folder `dir`.
    fn for_dir(dir: &Path) -> Self {
        Self {
            path: dir.to_string_lossy().into_owned(),
            superpicky: cfg!(feature = "culling") && crate::cull_folder::find_db(dir).is_some(),
            files: Vec::new(),
        }
    }
}

/// Canonical form: no `..`, symlinks resolved, same string the folder tree uses.
/// A folder that does not exist is returned unchanged.
fn canonical_dir(dir: &Path) -> PathBuf {
    let dir = std::fs::canonicalize(dir).unwrap_or_else(|_| dir.to_path_buf());
    strip_verbatim(dir)
}

/// Windows 的 `canonicalize` 返回 `\\?\C:\...`，其他地方都用 `C:\...`。
/// `canonicalize` on Windows returns `\\?\C:\...`; the rest of the app uses `C:\...`.
pub(crate) fn strip_verbatim(p: PathBuf) -> PathBuf {
    let s = p.to_string_lossy();
    if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
        PathBuf::from(format!(r"\\{rest}"))
    } else if let Some(rest) = s.strip_prefix(r"\\?\") {
        PathBuf::from(rest)
    } else {
        p
    }
}

/// 把系统给的路径变成一个请求：有文件夹就打开第一个文件夹；否则保留与第一张同文件夹的照片，
/// 顺序不变、不重复。相对路径按 `cwd` 解析。不存在的照片（有扩展名）照样保留，由前端提示；
/// 不存在的文件夹跳过。
///
/// Turns paths from the system or the command line into one request: the first folder if
/// there is one, otherwise the photos in the same folder as the first photo, in order and
/// without repeats. Relative paths are resolved against `cwd`. A missing photo (a path with
/// an extension) is kept so the front end can say so; a missing folder is skipped.
pub fn requests_from_paths(paths: &[PathBuf], cwd: &Path) -> Option<OpenRequest> {
    let mut chosen: Option<(PathBuf, Vec<String>)> = None;
    for path in paths {
        let abs = cwd.join(path); // an absolute `path` replaces `cwd`
        let meta = std::fs::metadata(&abs).ok();
        if meta.as_ref().is_some_and(|m| m.is_dir()) {
            return Some(OpenRequest::for_dir(&canonical_dir(&abs)));
        }
        if meta.is_none() && abs.extension().is_none() {
            continue;
        }
        let (Some(dir), Some(name)) = (abs.parent(), abs.file_name()) else { continue };
        let dir = canonical_dir(dir);
        let file = dir.join(name).to_string_lossy().into_owned();
        match &mut chosen {
            None => chosen = Some((dir, vec![file])),
            Some((first, files)) if *first == dir && !files.contains(&file) => files.push(file),
            Some(_) => {}
        }
    }
    let (dir, files) = chosen?;
    Some(OpenRequest { files, ..OpenRequest::for_dir(&dir) })
}

/// Paths among launch arguments: everything after the program name except flags (`-x`,
/// `--x`) and the old macOS `-psn_…` process argument.
pub fn paths_from_args<I>(args: I) -> Vec<PathBuf>
where
    I: IntoIterator<Item = OsString>,
{
    args.into_iter().skip(1).filter(|a| !a.to_string_lossy().starts_with('-')).map(PathBuf::from).collect()
}

/// Paths from the URLs of a macOS open event; only `file://` URLs are accepted.
#[cfg(target_os = "macos")]
pub fn paths_from_urls(urls: &[tauri::Url]) -> Vec<PathBuf> {
    urls.iter().filter(|u| u.scheme() == "file").filter_map(|u| u.to_file_path().ok()).collect()
}

/// 打开文件夹或照片的先后号：慢文件夹读完时如果已经打开了别的，就不再换过去。
/// Numbers every open of a folder, photo or collection, so a slow listing that finishes
/// after something newer was opened is dropped instead of taking the view back.
#[derive(Default)]
pub struct OpenTurns(AtomicU64);

/// Error of an open that was dropped this way; the front end stays silent about it.
pub const ERR_SUPERSEDED: &str = "openSuperseded";

impl OpenTurns {
    /// Starts an open, making every earlier one outdated.
    pub fn start(&self) -> u64 {
        self.0.fetch_add(1, Ordering::SeqCst) + 1
    }

    pub fn is_current(&self, turn: u64) -> bool {
        self.0.load(Ordering::SeqCst) == turn
    }

    /// `Err` once something newer has been opened.
    pub fn check(&self, turn: u64) -> Result<(), String> {
        if self.is_current(turn) { Ok(()) } else { Err(ERR_SUPERSEDED.into()) }
    }
}

/// Photos of the latest double-click, to recognise the ones that follow.
struct Batch {
    path: String,
    files: Vec<String>,
    last: Instant,
}

#[derive(Default)]
struct Inner {
    /// Latest request that arrived before the front end was ready.
    pending: Option<OpenRequest>,
    /// The front end has asked for its start-up folder; later requests go out as events.
    ready: bool,
    batch: Option<Batch>,
}

/// Holds requests until the front end is ready (see the module docs).
#[derive(Default)]
pub struct LaunchState(Mutex<Inner>);

impl LaunchState {
    /// State seeded with the folder or photos from the launch arguments, if any.
    pub fn from_args<I>(args: I, cwd: &Path) -> Self
    where
        I: IntoIterator<Item = OsString>,
    {
        let state = Self::default();
        if let Some(req) = requests_from_paths(&paths_from_args(args), cwd) {
            state.offer(req, Instant::now());
        }
        state
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Inner> {
        // A panic while holding this lock cannot leave `Inner` half-written.
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// 记下 `now` 时收到的请求，返回现在要发给前端的内容；前端没准备好时先存着，返回 `None`。
    /// 第一张立刻发出，不等后面的；同一文件夹紧接着到的只补发新的几张。启动期间不看间隔，
    /// 因为启动慢时同一批的后几张会晚到。
    ///
    /// Records a request received at `now`. Returns what to send to the front end now, or
    /// `None` when it is kept for start-up or holds nothing new. The first photo goes out at
    /// once; those that follow closely from the same folder go out as additions. While the
    /// app is starting the gap is ignored, since the rest of a batch can then arrive late.
    pub fn offer(&self, req: OpenRequest, now: Instant) -> Option<Outgoing> {
        let mut guard = self.lock();
        let inner = &mut *guard;
        if !req.files.is_empty()
            && let Some(batch) = &mut inner.batch
            && batch.path == req.path
            && (!inner.ready || now.saturating_duration_since(batch.last) <= BATCH_GAP)
        {
            batch.last = now;
            let fresh: Vec<String> = req.files.into_iter().filter(|f| !batch.files.contains(f)).collect();
            batch.files.extend_from_slice(&fresh);
            if let Some(pending) = &mut inner.pending {
                pending.files.extend(fresh);
                return None;
            }
            return (!fresh.is_empty()).then_some(Outgoing::Added(FilesAdded { path: req.path, files: fresh }));
        }
        inner.batch =
            (!req.files.is_empty()).then(|| Batch { path: req.path.clone(), files: req.files.clone(), last: now });
        if inner.ready {
            return Some(Outgoing::Open(req));
        }
        inner.pending = Some(req);
        None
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

    /// 在 `d` 里建几个空文件，返回完整路径 / Creates empty files in `d`; returns their full paths.
    fn touch(d: &Path, names: &[&str]) -> Vec<PathBuf> {
        names
            .iter()
            .map(|n| {
                std::fs::write(d.join(n), b"x").unwrap();
                d.join(n)
            })
            .collect()
    }

    fn strings(paths: &[PathBuf]) -> Vec<String> {
        paths.iter().map(|p| p.to_string_lossy().into_owned()).collect()
    }

    /// 测试用请求，不碰磁盘 / A request made up for the tests; nothing on disk.
    fn req(path: &str, files: &[&str]) -> OpenRequest {
        OpenRequest { path: path.into(), superpicky: false, files: files.iter().map(|f| f.to_string()).collect() }
    }

    fn added(path: &str, files: &[&str]) -> Option<Outgoing> {
        Some(Outgoing::Added(FilesAdded { path: path.into(), files: files.iter().map(|f| f.to_string()).collect() }))
    }

    fn from_args(list: &[&str], cwd: &Path) -> Option<OpenRequest> {
        requests_from_paths(&paths_from_args(args(list)), cwd)
    }

    #[test]
    fn directory_argument_is_opened() {
        let d = tmp();
        let got = from_args(&["birdsville", d.to_str().unwrap()], Path::new("/")).unwrap();
        assert_eq!(got.path, d.to_string_lossy());
        assert!(got.files.is_empty(), "a folder request names no photo");
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn a_folder_wins_over_photos() {
        let d = tmp();
        std::fs::create_dir(d.join("sub")).unwrap();
        let mut paths = touch(&d, &["A.NEF"]);
        paths.push(d.join("sub"));
        let got = requests_from_paths(&paths, Path::new("/")).unwrap();
        assert_eq!((got.path, got.files.len()), (d.join("sub").to_string_lossy().into_owned(), 0));
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn one_photo_and_several_in_the_same_folder() {
        let d = tmp();
        let files = touch(&d, &["C 3.NEF", "鸟 1.NEF", "B.JPG"]);
        let one = requests_from_paths(&files[..1], Path::new("/")).unwrap();
        assert_eq!((one.path.as_str(), one.files), (&*d.to_string_lossy(), strings(&files[..1])));
        let three = requests_from_paths(&files, Path::new("/")).unwrap();
        assert_eq!(three.files, strings(&files), "in the order given");
        // 同一张给两次只算一张 / The same photo twice counts once.
        let twice = requests_from_paths(&[files[0].clone(), files[0].clone()], Path::new("/")).unwrap();
        assert_eq!(twice.files.len(), 1);
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn photos_elsewhere_are_left_out() {
        let d = tmp();
        std::fs::create_dir(d.join("other")).unwrap();
        let files = touch(&d, &["A.NEF", "other/X.NEF", "B.NEF"]);
        let got = requests_from_paths(&files, Path::new("/")).unwrap();
        assert_eq!(got.path, d.to_string_lossy());
        assert_eq!(got.files, strings(&[files[0].clone(), files[2].clone()]));
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn relative_photo_uses_cwd() {
        let d = tmp();
        std::fs::create_dir(d.join("sub")).unwrap();
        touch(&d, &["sub/A.NEF"]);
        let got = from_args(&["bv", "sub/../sub/A.NEF"], &d).unwrap();
        // 逐级 join，Windows 上才是反斜杠 / Joined level by level, so Windows gets backslashes.
        let photo = d.join("sub").join("A.NEF");
        assert_eq!((got.path, got.files), (d.join("sub").to_string_lossy().into_owned(), strings(&[photo])));
        std::fs::remove_dir_all(d).unwrap();
    }

    /// 找不到的照片也要送到前端去提示 / A missing photo still reaches the front end, which says so.
    #[test]
    fn a_missing_photo_is_reported_not_dropped() {
        let d = tmp();
        let gone = d.join("gone.NEF");
        let got = requests_from_paths(std::slice::from_ref(&gone), Path::new("/")).unwrap();
        assert_eq!((got.path, got.files), (d.to_string_lossy().into_owned(), strings(&[gone])));
        // 文件夹也没了 / Its folder is gone too.
        let folder = d.join("no").join("such");
        let lost = folder.join("A.NEF");
        let got = requests_from_paths(std::slice::from_ref(&lost), Path::new("/")).unwrap();
        assert_eq!((got.path, got.files), (folder.to_string_lossy().into_owned(), strings(&[lost])));
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn photos_arriving_one_by_one_make_one_batch() {
        let s = LaunchState::default();
        s.take_for_startup();
        let t = Instant::now();
        let ms = |n| t + Duration::from_millis(n);
        assert_eq!(s.offer(req("/p", &["/p/2"]), t), Some(Outgoing::Open(req("/p", &["/p/2"]))), "the first goes out at once");
        assert_eq!(s.offer(req("/p", &["/p/1"]), ms(200)), added("/p", &["/p/1"]));
        assert_eq!(s.offer(req("/p", &["/p/1", "/p/3"]), ms(600)), added("/p", &["/p/3"]), "only what is new");
        assert_eq!(s.offer(req("/p", &["/p/3"]), ms(700)), None, "nothing new");
        // 隔久了就是新的一次双击 / After a pause it is a new double-click.
        assert_eq!(s.offer(req("/p", &["/p/1"]), ms(1300)), Some(Outgoing::Open(req("/p", &["/p/1"]))));
        // 换了文件夹，后到的为准 / Another folder: the later one counts.
        assert_eq!(s.offer(req("/q", &["/q/1"]), ms(1400)), Some(Outgoing::Open(req("/q", &["/q/1"]))));
        // 文件夹请求不并入 / A folder request is never merged.
        assert_eq!(s.offer(req("/q", &[]), ms(1450)), Some(Outgoing::Open(req("/q", &[]))));
        assert_eq!(s.offer(req("/q", &["/q/2"]), ms(1500)), Some(Outgoing::Open(req("/q", &["/q/2"]))));
    }

    #[test]
    fn photos_arriving_before_the_window_is_ready_are_joined() {
        let s = LaunchState::default();
        let t = Instant::now();
        let ms = |n| t + Duration::from_millis(n);
        assert_eq!(s.offer(req("/p", &["/p/1"]), t), None);
        // 启动慢时后几张可能晚到 / While starting up the rest can arrive late.
        assert_eq!(s.offer(req("/p", &["/p/2"]), ms(1200)), None);
        assert_eq!(s.take_for_startup(), Some(req("/p", &["/p/1", "/p/2"])));
        assert_eq!(s.offer(req("/p", &["/p/3"]), ms(1300)), added("/p", &["/p/3"]));

        let s = LaunchState::default();
        s.offer(req("/p", &["/p/1"]), t);
        s.offer(req("/q", &["/q/1"]), ms(10));
        assert_eq!(s.take_for_startup(), Some(req("/q", &["/q/1"])), "another folder replaces it");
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
    fn relative_folder_uses_cwd() {
        let d = tmp();
        std::fs::create_dir(d.join("sub")).unwrap();
        assert_eq!(from_args(&["bv", "sub"], &d).unwrap().path, d.join("sub").to_string_lossy());
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn flags_missing_folders_and_program_name_are_skipped() {
        let d = tmp();
        let dir = d.to_str().unwrap();
        // The first item is the program name even if it is a folder.
        let got = from_args(&[dir, "-psn_0_12345", "--flag", "/no/such/dir", dir], Path::new("/"));
        assert_eq!(got.map(|r| r.path), Some(dir.to_string()));
        assert_eq!(from_args(&["bv", "/no/such/dir"], Path::new("/")), None);
        assert_eq!(from_args(&["bv"], Path::new("/")), None);
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn request_before_ready_is_kept_once_then_events_flow() {
        let s = LaunchState::default();
        let t = Instant::now();
        assert_eq!(s.offer(req("/a", &[]), t), None);
        assert_eq!(s.offer(req("/b", &[]), t), None, "latest request wins before start-up");
        assert_eq!(s.take_for_startup(), Some(req("/b", &[])));
        assert_eq!(s.take_for_startup(), None, "handed over only once");
        assert_eq!(s.offer(req("/c", &[]), t), Some(Outgoing::Open(req("/c", &[]))), "after start-up requests are sent at once");
    }

    #[test]
    fn launch_args_seed_the_startup_request() {
        let d = tmp();
        let files = touch(&d, &["A.NEF"]);
        let s = LaunchState::from_args(args(&["bv", files[0].to_str().unwrap()]), Path::new("/"));
        let got = s.take_for_startup().unwrap();
        assert_eq!((got.path, got.files), (d.to_string_lossy().into_owned(), strings(&files)));
        std::fs::remove_dir_all(d).unwrap();
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn every_file_url_is_taken_and_decoded() {
        let urls = ["file:///p/%E9%B8%9F%20%23%201%25.NEF", "https://example.com/x.NEF", "file:///p/B.NEF"]
            .map(|u| tauri::Url::parse(u).unwrap());
        assert_eq!(paths_from_urls(&urls), [PathBuf::from("/p/鸟 # 1%.NEF"), PathBuf::from("/p/B.NEF")]);
    }

    #[test]
    fn only_the_newest_open_is_current() {
        let turns = OpenTurns::default();
        let slow = turns.start();
        assert!(turns.is_current(slow));
        let newer = turns.start();
        assert!(!turns.is_current(slow));
        assert!(turns.is_current(newer));
    }
}
