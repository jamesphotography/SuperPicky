//! Birdsville's own statistics database (`birdstats.sqlite`) and photo identity.
//!
//! SuperPicky suggestions (`sp_photo`) are rewritten by every scan. The user's
//! decisions are never written by a scan: `species_decision` (accepted/rejected per
//! SuperPicky species key), `photo_reassign` (「改为」, per `photo_key`, which survives
//! SuperPicky moving a photo into another species subfolder; the only table a scan
//! touches, to re-key it) and `record_override` (fixes per species/day/place).
//! The v3 `confirmation` table is dropped on upgrade (after a backup).

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use rusqlite::{Connection, OpenFlags};

const SCHEMA_VERSION: i64 = 4;

const SCHEMA_SQL: &str = "
CREATE TABLE IF NOT EXISTS root(
    id INTEGER PRIMARY KEY, path TEXT NOT NULL UNIQUE, added_at TEXT NOT NULL, last_scan_at TEXT);
CREATE TABLE IF NOT EXISTS source_db(
    id INTEGER PRIMARY KEY, volume_key TEXT NOT NULL, dir_rel TEXT NOT NULL,
    db_mtime INTEGER, db_size INTEGER, wal_size INTEGER, row_count INTEGER,
    status TEXT NOT NULL, last_import_at TEXT, UNIQUE(volume_key, dir_rel));
CREATE TABLE IF NOT EXISTS sp_photo(
    id INTEGER PRIMARY KEY, photo_key TEXT NOT NULL UNIQUE,
    source_db_id INTEGER NOT NULL REFERENCES source_db(id),
    volume_key TEXT NOT NULL, path_rel TEXT NOT NULL, stem TEXT NOT NULL, shot_at TEXT,
    sp_species_en TEXT, sp_species_cn TEXT, sp_class_id INTEGER, sp_conf REAL,
    alt_species_en TEXT, alt_conf REAL,
    has_bird INTEGER NOT NULL, rating INTEGER, picked INTEGER, is_flying INTEGER,
    head_sharp REAL, aesthetic REAL,
    lat REAL, lon REAL, country TEXT, region TEXT, camera TEXT, lens TEXT, focal_mm REAL,
    present INTEGER NOT NULL DEFAULT 1, UNIQUE(volume_key, path_rel));
CREATE TABLE IF NOT EXISTS thumb_cache(
    photo_key TEXT PRIMARY KEY, bytes INTEGER NOT NULL, last_used TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_sp_photo_source ON sp_photo(source_db_id);
CREATE INDEX IF NOT EXISTS idx_sp_photo_class ON sp_photo(sp_class_id);
CREATE INDEX IF NOT EXISTS idx_sp_photo_shot ON sp_photo(shot_at);
";

/// v1-only: dropped again in v4 (kept so old databases upgrade step by step).
const CONFIRMATION_V1_SQL: &str = "
CREATE TABLE IF NOT EXISTS confirmation(
    photo_key TEXT PRIMARY KEY, class_id INTEGER, source TEXT NOT NULL,
    sp_species_en_at_confirm TEXT, confirmed_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_confirmation_class ON confirmation(class_id);
";

const SCHEMA_V4_SQL: &str = "
CREATE TABLE species_decision(
    sp_key TEXT PRIMARY KEY, decision TEXT NOT NULL CHECK(decision IN ('accepted','rejected')),
    decided_at TEXT NOT NULL);
CREATE TABLE photo_reassign(
    photo_key TEXT PRIMARY KEY, sp_key TEXT NOT NULL, target_class_id INTEGER NOT NULL,
    decided_at TEXT NOT NULL);
CREATE INDEX idx_photo_reassign_target ON photo_reassign(target_class_id);
CREATE TABLE record_override(
    class_id INTEGER NOT NULL, day TEXT NOT NULL, place TEXT NOT NULL,
    action TEXT NOT NULL CHECK(action IN ('excluded','reassigned')),
    target_class_id INTEGER, decided_at TEXT NOT NULL,
    PRIMARY KEY(class_id, day, place));
DROP TABLE IF EXISTS confirmation;
";

/// The `species_ref.sqlite` tables (see Task 1 of the plan). Used to give an
/// empty in-memory `ref` when the bundled file is missing, and by test fixtures.
pub fn create_ref_schema(conn: &Connection, schema: &str) -> rusqlite::Result<()> {
    let s = schema;
    conn.execute_batch(&format!(
        "CREATE TABLE IF NOT EXISTS {s}.species(class_id INTEGER PRIMARY KEY, en TEXT NOT NULL, zh TEXT, zh_tw TEXT, sci TEXT, ebird_code TEXT, pinyin TEXT);
         CREATE TABLE IF NOT EXISTS {s}.species_alias(alias TEXT NOT NULL, class_id INTEGER NOT NULL, PRIMARY KEY(alias, class_id));
         CREATE TABLE IF NOT EXISTS {s}.taxon(class_id INTEGER PRIMARY KEY, order_sci TEXT, family_sci TEXT, family_en TEXT, family_zh TEXT, genus TEXT, genus_zh TEXT, ioc_sort INTEGER);
         CREATE TABLE IF NOT EXISTS {s}.rarity(class_id INTEGER PRIMARY KEY, iucn TEXT, gbif_rarity_100 REAL, china_protection TEXT);
         CREATE TABLE IF NOT EXISTS {s}.region(code TEXT PRIMARY KEY, parent TEXT, name_en TEXT NOT NULL, name_zh TEXT NOT NULL);
         CREATE TABLE IF NOT EXISTS {s}.boundary(region TEXT NOT NULL, level INTEGER NOT NULL, ring_id INTEGER NOT NULL, is_hole INTEGER NOT NULL,
             min_lat REAL, max_lat REAL, min_lon REAL, max_lon REAL, area REAL NOT NULL, coords BLOB NOT NULL);
         CREATE TABLE IF NOT EXISTS {s}.meta(key TEXT PRIMARY KEY, value TEXT);
         CREATE INDEX IF NOT EXISTS {s}.idx_species_en ON species(lower(en));"
    ))
}

pub struct Catalog {
    pub conn: Mutex<Connection>,
}

impl crate::diskcache::IndexDb for Catalog {
    fn conn(&self) -> &Mutex<Connection> {
        &self.conn
    }
}

impl Catalog {
    /// Opens (creating if needed) the statistics database and attaches the
    /// reference database read-only as `ref`. A missing or unreadable
    /// reference file gives an empty in-memory `ref`: names then match
    /// nothing, but nothing fails.
    pub fn open(db_path: &Path, ref_path: &Path) -> rusqlite::Result<Catalog> {
        if let Some(dir) = db_path.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let flags = OpenFlags::SQLITE_OPEN_READ_WRITE
            | OpenFlags::SQLITE_OPEN_CREATE
            | OpenFlags::SQLITE_OPEN_URI
            | OpenFlags::SQLITE_OPEN_NO_MUTEX;
        let conn = Connection::open_with_flags(db_path, flags)?;
        conn.busy_timeout(std::time::Duration::from_secs(5))?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        attach_ref(&conn, ref_path)?;
        migrate(&conn, Some(db_path))?;
        Ok(Catalog { conn: Mutex::new(conn) })
    }

    /// In-memory catalog with the reference fixture of `refdata::create_fixture`.
    #[cfg(test)]
    pub fn open_test() -> Catalog {
        let conn = Connection::open_in_memory().expect("memory db");
        conn.execute_batch("ATTACH DATABASE ':memory:' AS ref").expect("attach");
        create_ref_schema(&conn, "ref").expect("ref schema");
        super::refdata::create_fixture(&conn, "ref");
        migrate(&conn, None).expect("migrate");
        Catalog { conn: Mutex::new(conn) }
    }
}

fn attach_ref(conn: &Connection, ref_path: &Path) -> rusqlite::Result<()> {
    let attached = ref_path.is_file()
        && conn
            .execute("ATTACH DATABASE ?1 AS ref", [sqlite_uri(ref_path, "mode=ro")])
            .is_ok()
        && conn
            .query_row("SELECT count(*) FROM ref.species", [], |r| r.get::<_, i64>(0))
            .is_ok();
    if !attached {
        let _ = conn.execute_batch("DETACH DATABASE ref");
        conn.execute_batch("ATTACH DATABASE ':memory:' AS ref")?;
        create_ref_schema(conn, "ref")?;
    }
    Ok(())
}

fn migrate(conn: &Connection, db_path: Option<&Path>) -> rusqlite::Result<()> {
    conn.pragma_update(None, "foreign_keys", "ON")?;
    let version: i64 = conn.query_row("PRAGMA main.user_version", [], |r| r.get(0))?;
    if version > SCHEMA_VERSION {
        // Written by a newer Birdsville: refuse rather than misread it.
        return Err(rusqlite::Error::SqliteFailure(
            rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CANTOPEN),
            Some(format!("birdstats.sqlite schema {version} is newer than {SCHEMA_VERSION}")),
        ));
    }
    if version < 1 {
        conn.execute_batch(&format!("BEGIN; {SCHEMA_SQL} {CONFIRMATION_V1_SQL} PRAGMA main.user_version = 1; COMMIT;"))?;
    }
    if version < 2 {
        // The volume identity a root was last scanned under (`uuid:`/`net:`/`path:`).
        conn.execute_batch("BEGIN; ALTER TABLE root ADD COLUMN volume_key TEXT; PRAGMA main.user_version = 2; COMMIT;")?;
    }
    if version < 3 {
        // bbox: the bird's box ("x,y,w,h", upright frame) from SuperPicky's `bird_bbox`, or read
        // back from its yolo_debug image (`yolo_rel`, volume-relative). file_missing: the
        // original was gone at the last scan of its (online) volume; such photos are left out
        // everywhere. Clearing the fingerprints re-imports every database once to fill the
        // new columns; thumbnails become bird crops, so the old cache rows go.
        conn.execute_batch(
            "BEGIN;
             ALTER TABLE sp_photo ADD COLUMN bbox TEXT;
             ALTER TABLE sp_photo ADD COLUMN yolo_rel TEXT;
             ALTER TABLE sp_photo ADD COLUMN file_missing INTEGER NOT NULL DEFAULT 0;
             UPDATE source_db SET db_mtime = NULL;
             DELETE FROM thumb_cache;
             PRAGMA main.user_version = 3;
             COMMIT;",
        )?;
    }
    if version < 4 {
        // Species decisions replace per-photo confirmations. Upgrading an existing database
        // first keeps a copy of it (once per day), since `confirmation` is dropped.
        if let (true, Some(path)) = (version >= 1, db_path) {
            backup_v3(conn, path)?;
        }
        conn.execute_batch(&format!("BEGIN; {SCHEMA_V4_SQL} PRAGMA main.user_version = 4; COMMIT;"))?;
    }
    Ok(())
}

/// `VACUUM INTO` `backup-v3-<date>.sqlite` beside the database; skipped if it already exists.
fn backup_v3(conn: &Connection, db_path: &Path) -> rusqlite::Result<()> {
    let day: String = conn.query_row("SELECT date('now')", [], |r| r.get(0))?;
    let dir = db_path.parent().unwrap_or_else(|| Path::new("."));
    let target = dir.join(format!("backup-v3-{day}.sqlite"));
    if target.exists() {
        return Ok(());
    }
    conn.execute("VACUUM INTO ?1", [target.to_string_lossy().as_ref()])?;
    Ok(())
}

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
    // Windows drive-letter paths (e.g. "C:/...") need a leading slash in SQLite URIs.
    if stripped.as_bytes().get(1) == Some(&b':') {
        out.push('/');
    }
    // 网络路径（//nas/share/…）前要写一个空主机名，否则 SQLite 把 nas 当主机名而拒绝打开。
    // Network paths need an empty authority: SQLite refuses `file://nas/…` ("invalid uri authority").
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

/// Stable identity of a photo: `{volume_key}|{db_dir_rel}|{stem lowercase}|{shot_at or empty}`,
/// each part with `%` and `|` percent-escaped.
/// Uses the folder of the SuperPicky database, not the photo's current
/// subfolder, so SuperPicky re-sorting photos keeps the key.
pub fn photo_key(volume_key: &str, db_dir_rel: &str, stem: &str, shot_at: Option<&str>) -> String {
    let esc = |s: &str| s.replace('%', "%25").replace('|', "%7C");
    let dir = db_dir_rel.replace('\\', "/");
    let dir = dir.trim_matches('/');
    format!(
        "{}|{}|{}|{}",
        esc(volume_key),
        esc(dir),
        esc(&stem.trim().to_lowercase()),
        esc(shot_at.unwrap_or(""))
    )
}

#[derive(Clone, Debug, PartialEq)]
pub struct Volume {
    pub key: String,
    pub mount: PathBuf,
}

/// What identifies one mounting of a volume: a different disk mounted later at
/// the same path has a different `from` device or `fsid`.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
struct MountId {
    mount: PathBuf,
    from: String,
    fsid: [i32; 2],
}

fn volume_cache() -> &'static Mutex<HashMap<MountId, String>> {
    static CACHE: OnceLock<Mutex<HashMap<MountId, String>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

/// The volume `path` lives on. Keys: `uuid:<VolumeUUID>` for local disks,
/// `net:<server/share>` for network mounts, `path:<mount>` as a fallback.
/// Cached per mounting (mount point + device + fsid) for the life of the process.
pub fn volume_of(path: &Path) -> Option<Volume> {
    let (id, fstype) = mount_info(path)?;
    if let Some(key) = volume_cache().lock().ok()?.get(&id).cloned() {
        return Some(Volume { key, mount: id.mount });
    }
    let key = volume_key_for(&id.mount, &id.from, &fstype);
    if is_fallback_key(&key) {
        // diskutil failed or timed out: do not remember a second identity, retry next call.
        return Some(Volume { key, mount: id.mount });
    }
    if let Ok(mut c) = volume_cache().lock() {
        // A remount at the same path replaces the stale entry.
        c.retain(|old, _| old.mount != id.mount);
        c.insert(id.clone(), key.clone());
    }
    Some(Volume { key, mount: id.mount })
}

/// Current mount point of a volume seen earlier by [`volume_of`] in this
/// process, if that same mounting is still there.
pub fn mount_of_key(key: &str) -> Option<PathBuf> {
    if let Some(mount) = key.strip_prefix("path:") {
        // Fallback keys are never cached: the key itself names the mount.
        return Path::new(mount).is_dir().then(|| PathBuf::from(mount));
    }
    let candidates: Vec<MountId> = volume_cache()
        .lock()
        .ok()?
        .iter()
        .filter(|(_, k)| k.as_str() == key)
        .map(|(id, _)| id.clone())
        .collect();
    candidates
        .into_iter()
        .find(|id| mount_info(&id.mount).is_some_and(|(now, _)| now == *id))
        .map(|id| id.mount)
}

/// `path:` keys are the diskutil-failed fallback for local mounts.
pub fn is_fallback_key(key: &str) -> bool {
    key.starts_with("path:")
}

/// `mount.join(rel)`, but the Data volume of the internal disk (`/System/Volumes/Data`)
/// is shown as `/` when the path exists there (what Finder and the user's folders use).
pub fn join_mount(mount: &Path, rel: &str) -> PathBuf {
    join_mount_with(mount, rel, |p| p.exists())
}

fn join_mount_with(mount: &Path, rel: &str, exists: impl Fn(&Path) -> bool) -> PathBuf {
    if mount == Path::new("/System/Volumes/Data") {
        let alt = Path::new("/").join(rel);
        if exists(&alt) {
            return alt;
        }
    }
    mount.join(rel)
}

fn volume_key_for(mount: &Path, from: &str, fstype: &str) -> String {
    if matches!(fstype, "smbfs" | "nfs" | "afpfs" | "webdav") {
        // `//user@server/share` → `server/share`; only an `@` before the first `/` is a user.
        let s = from.trim_start_matches('/');
        let s = match (s.find('@'), s.find('/')) {
            (Some(at), Some(slash)) if at < slash => &s[at + 1..],
            (Some(at), None) => &s[at + 1..],
            _ => s,
        };
        // NFS exports are case-sensitive; SMB/AFP/WebDAV names are not.
        let s = if fstype == "nfs" { s.to_string() } else { s.to_lowercase() };
        return format!("net:{s}");
    }
    match disk_uuid(mount) {
        Some(uuid) => format!("uuid:{uuid}"),
        None => format!("path:{}", mount.to_string_lossy()),
    }
}

#[cfg(target_os = "macos")]
fn mount_info(path: &Path) -> Option<(MountId, String)> {
    use std::ffi::{CStr, CString};
    use std::os::unix::ffi::OsStrExt;
    let c = CString::new(path.as_os_str().as_bytes()).ok()?;
    // SAFETY: an all-zero `statfs` is a valid value of this plain C struct.
    let mut st: libc::statfs = unsafe { std::mem::zeroed() };
    // SAFETY: `c` is a valid NUL-terminated path and `st` a properly sized out-parameter.
    if unsafe { libc::statfs(c.as_ptr(), &mut st) } != 0 {
        return None;
    }
    let field = |a: &[libc::c_char]| {
        let bytes: Vec<u8> = a.iter().map(|&ch| ch as u8).collect();
        CStr::from_bytes_until_nul(&bytes)
            .map(|c| c.to_string_lossy().into_owned())
            .unwrap_or_default()
    };
    let id = MountId {
        mount: PathBuf::from(field(&st.f_mntonname)),
        from: field(&st.f_mntfromname),
        // SAFETY: `fsid_t` is `{ val: [i32; 2] }` (private field in libc); same size and layout.
        fsid: unsafe { std::mem::transmute::<libc::fsid_t, [i32; 2]>(st.f_fsid) },
    };
    Some((id, field(&st.f_fstypename)))
}

#[cfg(not(target_os = "macos"))]
fn mount_info(path: &Path) -> Option<(MountId, String)> {
    // Without statfs details, treat the filesystem root of `path` as its volume.
    let root = path.ancestors().last()?.to_path_buf();
    Some((MountId { mount: root, from: String::new(), fsid: [0, 0] }, String::new()))
}

#[cfg(target_os = "macos")]
fn disk_uuid(mount: &Path) -> Option<String> {
    use std::io::Read;
    use std::process::{Command, Stdio};
    use std::time::{Duration, Instant};
    // A sleeping or failing disk must not stall a scan: give diskutil 5 s.
    let mut child = Command::new("/usr/sbin/diskutil")
        .arg("info")
        .arg("-plist")
        .arg(mount)
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => break,
            Ok(Some(_)) | Err(_) => return None,
            Ok(None) if Instant::now() >= deadline => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(20)),
        }
    }
    let mut out = String::new();
    child.stdout.take()?.take(1 << 20).read_to_string(&mut out).ok()?;
    plist_string(&out, "VolumeUUID")
}

#[cfg(not(target_os = "macos"))]
fn disk_uuid(_mount: &Path) -> Option<String> {
    None
}

/// `<key>K</key>` followed by `<string>V</string>` in an XML plist.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn plist_string(xml: &str, key: &str) -> Option<String> {
    let after = &xml[xml.find(&format!("<key>{key}</key>"))?..];
    let start = after.find("<string>")? + "<string>".len();
    let end = after[start..].find("</string>")?;
    let v = after[start..start + end].trim();
    (!v.is_empty()).then(|| v.to_string())
}

/// `path` relative to `mount`, `/`-separated, no leading `/`. Paths with
/// `.` or `..` components are rejected (callers pass real, normalized paths).
pub fn rel_to_mount(path: &Path, mount: &Path) -> Option<String> {
    let rel = path.strip_prefix(mount).ok()?;
    let parts: Vec<String> = rel
        .components()
        .map(|c| match c {
            std::path::Component::Normal(s) => Some(s.to_string_lossy().into_owned()),
            _ => None,
        })
        .collect::<Option<_>>()?;
    Some(parts.join("/"))
}

/// EXIF `YYYY:MM:DD HH:MM:SS` (also `-` date separators, trailing subseconds
/// or zone ignored) → `YYYY-MM-DDTHH:MM:SS`. Zero, impossible (Feb 30) or
/// out-of-range values and other trailing text → None.
pub fn parse_exif_datetime(s: &str) -> Option<String> {
    let b = s.trim().as_bytes();
    if b.len() < 19 {
        return None;
    }
    let num = |r: std::ops::Range<usize>| -> Option<u32> {
        let part = &b[r];
        if !part.iter().all(u8::is_ascii_digit) {
            return None;
        }
        std::str::from_utf8(part).ok()?.parse().ok()
    };
    let date_sep = |c: u8| c == b':' || c == b'-';
    if !date_sep(b[4]) || !date_sep(b[7]) || !(b[10] == b' ' || b[10] == b'T') || b[13] != b':' || b[16] != b':' {
        return None;
    }
    let (y, mo, d) = (num(0..4)?, num(5..7)?, num(8..10)?);
    let (h, mi, se) = (num(11..13)?, num(14..16)?, num(17..19)?);
    let leap = (y % 4 == 0 && y % 100 != 0) || y % 400 == 0;
    let days_in_month = match mo {
        2 if leap => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        _ => 31,
    };
    if !(1900..=2200).contains(&y) || !(1..=12).contains(&mo) || d < 1 || d > days_in_month || h > 23 || mi > 59 || se > 59 {
        return None;
    }
    // Allowed tails: subseconds, a zone, or nothing.
    if let Some(&c) = b.get(19)
        && !matches!(c, b'.' | b'+' | b'-' | b'Z' | b' ')
    {
        return None;
    }
    Some(format!("{y:04}-{mo:02}-{d:02}T{h:02}:{mi:02}:{se:02}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testutil::TempDir;

    #[test]
    fn migrate_is_idempotent() {
        let tmp = TempDir::new("migrate");
        let db = tmp.path().join("birdstats.sqlite");
        let missing_ref = tmp.path().join("nope.sqlite");
        for _ in 0..2 {
            let cat = Catalog::open(&db, &missing_ref).unwrap();
            let conn = cat.conn.lock().unwrap();
            let v: i64 = conn.query_row("PRAGMA main.user_version", [], |r| r.get(0)).unwrap();
            assert_eq!(v, SCHEMA_VERSION);
            // Missing reference file → empty but queryable `ref`.
            let n: i64 = conn.query_row("SELECT count(*) FROM ref.species", [], |r| r.get(0)).unwrap();
            assert_eq!(n, 0);
        }
    }

    #[test]
    fn open_test_has_fixture() {
        let cat = Catalog::open_test();
        let conn = cat.conn.lock().unwrap();
        let n: i64 = conn.query_row("SELECT count(*) FROM ref.species", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 5);
    }

    #[test]
    fn ref_is_attached_readonly() {
        let tmp = TempDir::new("refro");
        let ref_path = tmp.path().join("species_ref.sqlite");
        {
            let c = Connection::open(&ref_path).unwrap();
            create_ref_schema(&c, "main").unwrap();
            super::super::refdata::create_fixture(&c, "main");
        }
        let cat = Catalog::open(&tmp.path().join("cat.sqlite"), &ref_path).unwrap();
        let conn = cat.conn.lock().unwrap();
        let n: i64 = conn.query_row("SELECT count(*) FROM ref.species", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 5);
        assert!(conn.execute("INSERT INTO ref.species(class_id, en) VALUES (999, 'X')", []).is_err());
    }

    #[test]
    fn ref_path_with_uri_chars() {
        let tmp = TempDir::new("refuri");
        // NTFS forbids `?` in filenames; test `#` and `%` on Windows and all three on Unix.
        let name = if cfg!(windows) { "a#b%c" } else { "a#b?c%d" };
        let dir = tmp.path().join(name);
        std::fs::create_dir_all(&dir).unwrap();
        let ref_path = dir.join("species_ref.sqlite");
        {
            let c = Connection::open(&ref_path).unwrap();
            create_ref_schema(&c, "main").unwrap();
            super::super::refdata::create_fixture(&c, "main");
        }
        let cat = Catalog::open(&tmp.path().join("cat.sqlite"), &ref_path).unwrap();
        let n: i64 = cat.conn.lock().unwrap().query_row("SELECT count(*) FROM ref.species", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 5);
    }

    #[test]
    fn photo_key_normalizes_db_dir() {
        let a = photo_key("uuid:X", "2026/2026-10-26", "_Z9W1451", Some("2026-10-26T08:11:53"));
        let b = photo_key("uuid:X", "2026/2026-10-26/", "_Z9W1451", Some("2026-10-26T08:11:53"));
        assert_eq!(a, b);
        assert_eq!(a, "uuid:X|2026/2026-10-26|_z9w1451|2026-10-26T08:11:53");
    }

    #[test]
    fn photo_key_case_insensitive_stem() {
        assert_eq!(
            photo_key("uuid:X", "d", "_Z9W1451", Some("t")),
            photo_key("uuid:X", "d", "_z9w1451 ", Some("t"))
        );
    }

    #[test]
    fn photo_key_without_time() {
        assert_eq!(photo_key("path:/", "d", "a", None), "path:/|d|a|");
        assert_ne!(photo_key("v", "d", "a", None), photo_key("v", "d", "a", Some("2026-01-01T00:00:00")));
    }

    #[test]
    fn parse_exif_datetime_cases() {
        assert_eq!(parse_exif_datetime("2026:10:26 08:11:53").as_deref(), Some("2026-10-26T08:11:53"));
        assert_eq!(parse_exif_datetime("2026-10-26 08:11:53.123+10:00").as_deref(), Some("2026-10-26T08:11:53"));
        assert_eq!(parse_exif_datetime("0000:00:00 00:00:00"), None);
        assert_eq!(parse_exif_datetime(""), None);
        assert_eq!(parse_exif_datetime("garbage garbage garbage"), None);
        assert_eq!(parse_exif_datetime("2026:13:01 00:00:00"), None);
        assert_eq!(parse_exif_datetime("２０２６:10:26 08:11:53"), None);
        assert_eq!(parse_exif_datetime("2026:02:30 00:00:00"), None);
        assert_eq!(parse_exif_datetime("2024:02:29 00:00:00").as_deref(), Some("2024-02-29T00:00:00"));
        assert_eq!(parse_exif_datetime("2026:01:01 00:00:60"), None);
        assert_eq!(parse_exif_datetime("2026:01:01 00:00:00junk"), None);
    }

    #[test]
    fn rel_to_mount_cases() {
        assert_eq!(
            rel_to_mount(Path::new("/Volumes/X/2026/a.NEF"), Path::new("/Volumes/X")).as_deref(),
            Some("2026/a.NEF")
        );
        assert_eq!(rel_to_mount(Path::new("/a/b"), Path::new("/")).as_deref(), Some("a/b"));
        assert_eq!(rel_to_mount(Path::new("/Volumes/Y/a"), Path::new("/Volumes/X")), None);
        assert_eq!(rel_to_mount(Path::new("/Volumes/X/a/../b"), Path::new("/Volumes/X")), None);
    }

    #[test]
    fn volume_of_root_is_stable() {
        let a = volume_of(Path::new("/")).unwrap();
        let b = volume_of(Path::new("/")).unwrap();
        assert_eq!(a, b);
        assert!(a.key.starts_with("uuid:") || a.key.starts_with("path:"), "{}", a.key);
        assert_eq!(mount_of_key(&a.key), Some(a.mount.clone()));
    }

    #[test]
    fn network_key_drops_user() {
        assert_eq!(
            volume_key_for(Path::new("/Volumes/Lightroom"), "//James@NAS._smb._tcp.local/Lightroom", "smbfs"),
            "net:nas._smb._tcp.local/lightroom"
        );
        // An `@` inside the share name is not a user separator.
        assert_eq!(volume_key_for(Path::new("/V"), "//server/a@b", "smbfs"), "net:server/a@b");
        // Same NAS over AFP gives the same key; NFS keeps case.
        assert_eq!(volume_key_for(Path::new("/V"), "//u@Server/Share", "afpfs"), "net:server/share");
        assert_eq!(volume_key_for(Path::new("/V"), "Server:/Export", "nfs"), "net:Server:/Export");
    }

    #[test]
    fn photo_key_escapes_separator() {
        assert_ne!(photo_key("v", "a|b", "c", None), photo_key("v", "a", "b|c", None));
        assert_eq!(photo_key("v", "a|b", "c%", None), "v|a%7Cb|c%25|");
    }

    #[test]
    fn newer_schema_is_refused() {
        let tmp = TempDir::new("newer");
        let db = tmp.path().join("birdstats.sqlite");
        Connection::open(&db).unwrap().pragma_update(None, "user_version", 99).unwrap();
        assert!(Catalog::open(&db, &tmp.path().join("nope.sqlite")).is_err());
    }

    #[test]
    fn fresh_db_is_current() {
        let cat = Catalog::open_test();
        let conn = cat.conn.lock().unwrap();
        assert_eq!(conn.query_row("PRAGMA main.user_version", [], |r| r.get::<_, i64>(0)).unwrap(), 4);
        conn.execute("INSERT INTO root(path, added_at, volume_key) VALUES ('/a','x','uuid:1')", []).unwrap();
        conn.query_row("SELECT bbox, yolo_rel, file_missing FROM sp_photo", [], |_| Ok(())).ok();
    }

    #[test]
    fn migrates_v1_to_current_keeping_data() {
        let tmp = TempDir::new("mig");
        let db = tmp.path().join("birdstats.sqlite");
        {
            let c = Connection::open(&db).unwrap();
            c.execute_batch(&format!("{SCHEMA_SQL} {CONFIRMATION_V1_SQL} PRAGMA main.user_version = 1;")).unwrap();
            c.execute("INSERT INTO root(path, added_at) VALUES ('/old','2026-01-01')", []).unwrap();
            c.execute(
                "INSERT INTO source_db(volume_key, dir_rel, db_mtime, status) VALUES ('uuid:1', 'a', 123, 'ok')",
                [],
            )
            .unwrap();
            c.execute("INSERT INTO thumb_cache(photo_key, bytes, last_used) VALUES ('k', 10, 'x')", []).unwrap();
        }
        let cat = Catalog::open(&db, &tmp.path().join("nope.sqlite")).unwrap();
        let conn = cat.conn.lock().unwrap();
        assert_eq!(conn.query_row("PRAGMA main.user_version", [], |r| r.get::<_, i64>(0)).unwrap(), 4);
        let (p, k): (String, Option<String>) =
            conn.query_row("SELECT path, volume_key FROM root", [], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        assert_eq!((p.as_str(), k), ("/old", None));
        // v3: every database is re-imported once; whole-frame thumbnails are dropped.
        let m: Option<i64> = conn.query_row("SELECT db_mtime FROM source_db", [], |r| r.get(0)).unwrap();
        assert_eq!(m, None);
        assert_eq!(conn.query_row("SELECT count(*) FROM thumb_cache", [], |r| r.get::<_, i64>(0)).unwrap(), 0);
    }

    fn table_exists(conn: &Connection, name: &str) -> bool {
        conn.query_row("SELECT count(*) FROM sqlite_master WHERE type='table' AND name=?1", [name], |r| r.get::<_, i64>(0))
            .unwrap()
            > 0
    }

    #[test]
    fn fresh_db_is_v4() {
        let tmp = TempDir::new("fresh4");
        let db = tmp.path().join("birdstats.sqlite");
        let cat = Catalog::open(&db, &tmp.path().join("nope.sqlite")).unwrap();
        let conn = cat.conn.lock().unwrap();
        assert_eq!(conn.query_row("PRAGMA main.user_version", [], |r| r.get::<_, i64>(0)).unwrap(), 4);
        for t in ["species_decision", "photo_reassign", "record_override"] {
            assert!(table_exists(&conn, t), "{t}");
        }
        assert!(!table_exists(&conn, "confirmation"));
        let backups = std::fs::read_dir(tmp.path()).unwrap().filter(|e| e.as_ref().unwrap().file_name().to_string_lossy().starts_with("backup-v3-")).count();
        assert_eq!(backups, 0);
    }

    #[test]
    fn v3_upgrade_backs_up_once() {
        let tmp = TempDir::new("v3up");
        let db = tmp.path().join("birdstats.sqlite");
        {
            let c = Connection::open(&db).unwrap();
            c.execute_batch(&format!(
                "{SCHEMA_SQL} {CONFIRMATION_V1_SQL}
                 ALTER TABLE root ADD COLUMN volume_key TEXT;
                 ALTER TABLE sp_photo ADD COLUMN bbox TEXT;
                 ALTER TABLE sp_photo ADD COLUMN yolo_rel TEXT;
                 ALTER TABLE sp_photo ADD COLUMN file_missing INTEGER NOT NULL DEFAULT 0;
                 PRAGMA main.user_version = 3;"
            ))
            .unwrap();
            c.execute("INSERT INTO source_db(id, volume_key, dir_rel, status) VALUES (1,'uuid:1','a','ok')", []).unwrap();
            c.execute(
                "INSERT INTO sp_photo(photo_key, source_db_id, volume_key, path_rel, stem, has_bird) VALUES ('pk',1,'uuid:1','a/x.nef','x',1)",
                [],
            )
            .unwrap();
            c.execute("INSERT INTO confirmation(photo_key, class_id, source, confirmed_at) VALUES ('pk',5,'user','2026-01-01')", []).unwrap();
        }
        let backups = |dir: &Path| -> Vec<PathBuf> {
            std::fs::read_dir(dir)
                .unwrap()
                .map(|e| e.unwrap().path())
                .filter(|p| p.file_name().unwrap().to_string_lossy().starts_with("backup-v3-") && p.extension().is_some_and(|e| e == "sqlite"))
                .collect()
        };
        for _ in 0..2 {
            let cat = Catalog::open(&db, &tmp.path().join("nope.sqlite")).unwrap();
            let conn = cat.conn.lock().unwrap();
            assert_eq!(conn.query_row("SELECT count(*) FROM sp_photo", [], |r| r.get::<_, i64>(0)).unwrap(), 1);
            assert!(!table_exists(&conn, "confirmation"));
            assert!(table_exists(&conn, "record_override"));
            assert_eq!(backups(tmp.path()).len(), 1);
        }
        let b = Connection::open(&backups(tmp.path())[0]).unwrap();
        assert_eq!(b.query_row("SELECT count(*) FROM confirmation", [], |r| r.get::<_, i64>(0)).unwrap(), 1);
    }

    #[test]
    fn data_volume_maps_to_root() {
        let data = Path::new("/System/Volumes/Data");
        assert_eq!(join_mount_with(data, "Users/x", |_| true), PathBuf::from("/Users/x"));
        assert_eq!(join_mount_with(data, "Users/x", |_| false), PathBuf::from("/System/Volumes/Data/Users/x"));
        assert_eq!(join_mount_with(Path::new("/Volumes/A"), "x", |_| true), PathBuf::from("/Volumes/A/x"));
    }

    #[test]
    fn fallback_key_detection() {
        assert!(is_fallback_key("path:/Volumes/X"));
        assert!(!is_fallback_key("uuid:A") && !is_fallback_key("net:srv/share"));
        assert_eq!(mount_of_key("path:/definitely/not/here"), None);
    }

    #[test]
    fn remount_at_same_path_gets_fresh_key() {
        let a = MountId { mount: PathBuf::from("/Volumes/Backup"), from: "/dev/disk4s1".into(), fsid: [1, 2] };
        let b = MountId { mount: PathBuf::from("/Volumes/Backup"), from: "/dev/disk5s1".into(), fsid: [3, 4] };
        assert_ne!(a, b);
        {
            let mut c = volume_cache().lock().unwrap();
            c.insert(a.clone(), "uuid:A".into());
        }
        // The cache lookup is by full MountId, so disk B never sees A's key.
        assert!(volume_cache().lock().unwrap().get(&b).is_none());
        // A's mounting is not live (no such device), so its key resolves to nothing.
        assert_eq!(mount_of_key("uuid:A"), None);
        volume_cache().lock().unwrap().remove(&a);
    }

    #[test]
    fn plist_lookup() {
        let xml = "<dict><key>VolumeName</key><string>X</string><key>VolumeUUID</key>\n\t<string>ABC-123</string></dict>";
        assert_eq!(plist_string(xml, "VolumeUUID").as_deref(), Some("ABC-123"));
        assert_eq!(plist_string(xml, "Missing"), None);
    }

    #[test]
    fn sqlite_uri_handles_windows_verbatim_and_special_chars() {
        assert_eq!(
            sqlite_uri(Path::new(r"\\?\C:\Users\a#1\b?.db"), "mode=ro"),
            "file:/C:/Users/a%231/b%3F.db?mode=ro"
        );
        assert_eq!(
            sqlite_uri(Path::new(r"\\?\UNC\nas\share\a.db"), "mode=ro"),
            "file:////nas/share/a.db?mode=ro"
        );
        assert_eq!(
            sqlite_uri(Path::new(r"\\nas\share\a.db"), "mode=ro"),
            "file:////nas/share/a.db?mode=ro"
        );
        assert_eq!(
            sqlite_uri(Path::new("/tmp/a%20b.db"), "mode=ro"),
            "file:/tmp/a%2520b.db?mode=ro"
        );
    }

    /// 回归：NAS 上的 report.db 全部「无法读取」。`file://nas/…` 里的 `nas` 会被 SQLite 当成主机名而拒绝。
    ///
    /// Regression: every report.db on a NAS was "unreadable", because SQLite takes the server in
    /// `file://nas/…` for a URI authority and refuses it.
    #[test]
    fn network_style_paths_open() {
        let t = TempDir::new("uri-net");
        let db = t.path().join("a#1.db");
        Connection::open(&db).unwrap().execute_batch("CREATE TABLE t(x)").unwrap();
        // The same file, reached through a path that starts with two separators.
        #[cfg(not(windows))]
        let net = vec![format!("/{}", db.display())];
        // This PC's own administrative share, plain and as `canonicalize` returns it.
        #[cfg(windows)]
        let net: Vec<String> = {
            let real = db.canonicalize().unwrap().to_string_lossy().replace(r"\\?\", "").replacen(':', "$", 1);
            if !Path::new(&format!(r"\\localhost\{real}")).exists() {
                assert!(std::env::var_os("CI").is_none(), "no administrative share on CI");
                eprintln!("skipped: no administrative share");
                return;
            }
            vec![format!(r"\\localhost\{real}"), format!(r"\\?\UNC\localhost\{real}")]
        };
        for path in net {
            let conn = crate::stats::scan::open_immutable(Path::new(&path)).unwrap_or_else(|e| panic!("{path}: {e}"));
            let n: i64 = conn.query_row("SELECT count(*) FROM t", [], |r| r.get(0)).unwrap_or_else(|e| panic!("{path}: {e}"));
            assert_eq!(n, 0);
        }
    }
}
