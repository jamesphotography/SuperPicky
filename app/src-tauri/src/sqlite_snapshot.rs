//! Safe read-only opening of external SQLite databases (`report.db`, `species_ref.sqlite`).
//!
//! Never creates or modifies `-shm`/`-wal` sidecar files next to the user's data.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use rusqlite::{Connection, OpenFlags};

/// A non-empty `-wal` modified within this window may still be written by SuperPicky.
const BUSY_WAL_WINDOW: Duration = Duration::from_secs(10 * 60);
/// Largest db + wal copied to read a stale WAL.
const MAX_WAL_COPY_BYTES: u64 = 512 * 1024 * 1024;

/// `file:` URI for `path` with the given query (e.g. `mode=ro&immutable=1`).
///
/// Strips Windows verbatim prefixes (`\\?\` and `\\?\UNC\`) before building
/// the URI so `fs::canonicalize` paths on Windows open cleanly in SQLite.
pub fn sqlite_uri(path: &Path, query: &str) -> String {
    let raw = path.to_string_lossy();
    let stripped = if let Some(rest) = raw.strip_prefix(r"\\?\UNC\") {
        format!("//{}", rest.replace('\\', "/"))
    } else if let Some(rest) = raw.strip_prefix(r"\\?\") {
        rest.replace('\\', "/")
    } else {
        raw.replace('\\', "/")
    };
    let mut out = String::with_capacity(stripped.len() + 16 + query.len());
    out.push_str("file:");
    if stripped.as_bytes().get(1) == Some(&b':') {
        out.push('/');
    }
    if stripped.starts_with("//") {
        out.push_str("//");
    }
    for c in stripped.chars() {
        match c {
            '?' => out.push_str("%3F"),
            '#' => out.push_str("%23"),
            '%' => out.push_str("%25"),
            _ => out.push(c),
        }
    }
    out.push('?');
    out.push_str(query);
    out
}

/// Opens a SQLite database read-only and immutable: never creates `-shm`/`-wal`.
pub fn open_immutable(db: &Path) -> rusqlite::Result<Connection> {
    let flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_URI | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    Connection::open_with_flags(sqlite_uri(db, "mode=ro&immutable=1"), flags)
}

fn mtime_ms(meta: &std::fs::Metadata) -> Option<i64> {
    let d = meta.modified().ok()?.duration_since(UNIX_EPOCH).ok()?;
    i64::try_from(d.as_millis()).ok()
}

#[derive(PartialEq, Debug)]
struct Stat {
    mtime: Option<i64>,
    size: i64,
    wal_size: i64,
    wal_mtime: Option<SystemTime>,
    journal_size: i64,
}

impl Stat {
    fn is_busy(&self, now: SystemTime) -> bool {
        self.journal_size > 0
            || (self.wal_size > 0
                && match self.wal_mtime {
                    Some(t) => now.duration_since(t).map(|age| age < BUSY_WAL_WINDOW).unwrap_or(true),
                    None => true,
                })
    }
}

fn sibling(db: &Path, suffix: &str) -> PathBuf {
    let mut p = db.as_os_str().to_owned();
    p.push(suffix);
    PathBuf::from(p)
}

fn wal_path(db: &Path) -> PathBuf {
    sibling(db, "-wal")
}

struct ScratchDir(PathBuf);

impl ScratchDir {
    fn new() -> std::io::Result<ScratchDir> {
        static N: AtomicU64 = AtomicU64::new(0);
        let base = std::env::temp_dir();
        let mut last = std::io::Error::other("no scratch dir");
        for _ in 0..8 {
            let dir = base.join(format!("bv-snap-{}-{}", std::process::id(), N.fetch_add(1, Ordering::Relaxed)));
            #[allow(unused_mut)]
            let mut b = std::fs::DirBuilder::new();
            #[cfg(unix)]
            std::os::unix::fs::DirBuilderExt::mode(&mut b, 0o700);
            match b.create(&dir) {
                Ok(()) => return Ok(ScratchDir(dir)),
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => last = e,
                Err(e) => return Err(e),
            }
        }
        Err(last)
    }
}

impl Drop for ScratchDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn copy_new(src: &Path, dst: &Path) -> std::io::Result<()> {
    let mut input = std::fs::File::open(src)?;
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut opts, 0o600);
    let mut out = opts.open(dst)?;
    std::io::copy(&mut input, &mut out)?;
    Ok(())
}

/// An open read-only SQLite snapshot. Owns its temp copy (if WAL replay was needed).
pub struct Snapshot {
    pub conn: Connection,
    _scratch: Option<ScratchDir>,
}

#[derive(Debug)]
#[allow(dead_code)]
pub enum OpenError {
    Busy,
    Failed(rusqlite::Error),
}

impl Snapshot {
    pub fn immutable(db: &Path) -> rusqlite::Result<Snapshot> {
        Ok(Snapshot { conn: open_immutable(db)?, _scratch: None })
    }
}

/// Opens the best consistent view of `db` without writing next to it.
pub fn open_snapshot(db: &Path, now: SystemTime) -> Result<Snapshot, OpenError> {
    let stat = stat_db(db).ok_or_else(|| OpenError::Failed(rusqlite::Error::InvalidPath(db.to_path_buf())))?;
    if stat.is_busy(now) {
        return Err(OpenError::Busy);
    }
    open_view(db, &stat)
}

/// 连刚写完的也读，不等 WAL 放凉：调用方读完要再比一次 [`fingerprint`]，变了就重读。
/// Reads results written just now too. The caller must compare [`fingerprint`] before and after,
/// and read again when it changed.
pub fn open_settled(db: &Path) -> Result<Snapshot, String> {
    let stat = stat_db(db).ok_or("report.db cannot be read")?;
    if stat.journal_size > 0 {
        return Err("report.db is being written".into());
    }
    open_view(db, &stat).map_err(|e| match e {
        OpenError::Busy => "report.db is being written".into(),
        OpenError::Failed(e) => e.to_string(),
    })
}

/// 数据库文件与 WAL 的时间和大小，内容变了它就变 / Times and sizes of the database and its WAL.
pub struct Fingerprint {
    pub text: String,
    /// 两个文件里较晚的修改时间，毫秒 / The later modification time of the two, in ms.
    pub changed_ms: i64,
}

pub fn fingerprint(db: &Path) -> Option<Fingerprint> {
    let s = stat_db(db)?;
    let wal = s.wal_mtime.filter(|_| s.wal_size > 0).and_then(|t| t.duration_since(UNIX_EPOCH).ok());
    let wal = wal.map_or(0, |d| d.as_millis() as i64);
    let db = s.mtime.unwrap_or(0);
    Some(Fingerprint { text: format!("{db}:{}:{wal}:{}", s.size, s.wal_size), changed_ms: db.max(wal) })
}

fn open_view(db: &Path, stat: &Stat) -> Result<Snapshot, OpenError> {
    if stat.wal_size == 0 {
        return Snapshot::immutable(db).map_err(OpenError::Failed);
    }
    let io_err = |e: std::io::Error| OpenError::Failed(rusqlite::Error::ToSqlConversionFailure(Box::new(e)));
    if (stat.size as u64).saturating_add(stat.wal_size as u64) > MAX_WAL_COPY_BYTES {
        return Err(io_err(std::io::Error::other("database + wal too large to copy")));
    }
    let scratch = ScratchDir::new().map_err(io_err)?;
    let copy = scratch.0.join("report.db");
    copy_new(db, &copy).map_err(io_err)?;
    copy_new(&wal_path(db), &wal_path(&copy)).map_err(io_err)?;
    let conn = Connection::open_with_flags(&copy, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX)
        .map_err(OpenError::Failed)?;
    Ok(Snapshot { conn, _scratch: Some(scratch) })
}

fn stat_db(db: &Path) -> Option<Stat> {
    let meta = std::fs::metadata(db).ok()?;
    let wal_meta = std::fs::metadata(wal_path(db)).ok();
    Some(Stat {
        mtime: mtime_ms(&meta),
        size: meta.len() as i64,
        wal_size: wal_meta.as_ref().map(|m| m.len() as i64).unwrap_or(0),
        wal_mtime: wal_meta.and_then(|m| m.modified().ok()),
        journal_size: std::fs::metadata(sibling(db, "-journal")).map(|m| m.len() as i64).unwrap_or(0),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn uri_escapes_and_handles_windows_paths() {
        assert_eq!(sqlite_uri(Path::new("/tmp/a?b#c%20.db"), "mode=ro"), "file:/tmp/a%3Fb%23c%2520.db?mode=ro");
        assert_eq!(sqlite_uri(Path::new(r"\\?\C:\foo\bar.db"), "mode=ro"), "file:/C:/foo/bar.db?mode=ro");
        assert_eq!(sqlite_uri(Path::new(r"\\?\UNC\nas\share\a.db"), "mode=ro"), "file:////nas/share/a.db?mode=ro");
    }
}
