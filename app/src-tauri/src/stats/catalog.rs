//! Birdsville's own statistics database (`birdstats.sqlite`) and photo identity.
//!
//! SuperPicky suggestions (`sp_photo`) are rewritten by every scan; the
//! user's decisions (`confirmation`) are keyed by `photo_key`, which survives
//! SuperPicky moving a photo into another species subfolder, and are never
//! written by a scan.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use rusqlite::{Connection, OpenFlags};

const SCHEMA_VERSION: i64 = 1;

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
CREATE TABLE IF NOT EXISTS confirmation(
    photo_key TEXT PRIMARY KEY, class_id INTEGER, source TEXT NOT NULL,
    sp_species_en_at_confirm TEXT, confirmed_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS thumb_cache(
    photo_key TEXT PRIMARY KEY, bytes INTEGER NOT NULL, last_used TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_sp_photo_source ON sp_photo(source_db_id);
CREATE INDEX IF NOT EXISTS idx_sp_photo_class ON sp_photo(sp_class_id);
CREATE INDEX IF NOT EXISTS idx_sp_photo_shot ON sp_photo(shot_at);
CREATE INDEX IF NOT EXISTS idx_confirmation_class ON confirmation(class_id);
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
        migrate(&conn)?;
        Ok(Catalog { conn: Mutex::new(conn) })
    }

    /// In-memory catalog with the reference fixture of `refdata::create_fixture`.
    #[cfg(test)]
    pub fn open_test() -> Catalog {
        let conn = Connection::open_in_memory().expect("memory db");
        conn.execute_batch("ATTACH DATABASE ':memory:' AS ref").expect("attach");
        create_ref_schema(&conn, "ref").expect("ref schema");
        super::refdata::create_fixture(&conn, "ref");
        migrate(&conn).expect("migrate");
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

fn migrate(conn: &Connection) -> rusqlite::Result<()> {
    conn.pragma_update(None, "foreign_keys", "ON")?;
    let version: i64 = conn.query_row("PRAGMA main.user_version", [], |r| r.get(0))?;
    if version < SCHEMA_VERSION {
        conn.execute_batch(SCHEMA_SQL)?;
        conn.pragma_update(Some(rusqlite::DatabaseName::Main), "user_version", SCHEMA_VERSION)?;
    }
    Ok(())
}

/// `file:` URI for `path` with the given query (e.g. `mode=ro&immutable=1`).
pub fn sqlite_uri(path: &Path, query: &str) -> String {
    let raw = path.to_string_lossy().replace('\\', "/");
    let mut out = String::with_capacity(raw.len() + 16 + query.len());
    out.push_str("file:");
    for c in raw.chars() {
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

/// Stable identity of a photo: `{volume_key}|{db_dir_rel}|{stem lowercase}|{shot_at or empty}`.
/// Uses the folder of the SuperPicky database, not the photo's current
/// subfolder, so SuperPicky re-sorting photos keeps the key.
pub fn photo_key(volume_key: &str, db_dir_rel: &str, stem: &str, shot_at: Option<&str>) -> String {
    let dir = db_dir_rel.replace('\\', "/");
    let dir = dir.trim_matches('/');
    format!(
        "{volume_key}|{dir}|{}|{}",
        stem.trim().to_lowercase(),
        shot_at.unwrap_or("")
    )
}

#[derive(Clone, Debug, PartialEq)]
pub struct Volume {
    pub key: String,
    pub mount: PathBuf,
}

fn volume_cache() -> &'static Mutex<HashMap<PathBuf, String>> {
    static CACHE: OnceLock<Mutex<HashMap<PathBuf, String>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

/// The volume `path` lives on. Keys: `uuid:<VolumeUUID>` for local disks,
/// `net:<server/share>` for network mounts, `path:<mount>` as a fallback.
/// Cached per mount point for the life of the process.
pub fn volume_of(path: &Path) -> Option<Volume> {
    let (mount, from, fstype) = mount_info(path)?;
    if let Some(key) = volume_cache().lock().ok()?.get(&mount).cloned() {
        return Some(Volume { key, mount });
    }
    let key = volume_key_for(&mount, &from, &fstype);
    if let Ok(mut c) = volume_cache().lock() {
        c.insert(mount.clone(), key.clone());
    }
    Some(Volume { key, mount })
}

/// Current mount point of a volume seen earlier by [`volume_of`] in this
/// process, if it is still mounted.
pub fn mount_of_key(key: &str) -> Option<PathBuf> {
    let cache = volume_cache().lock().ok()?;
    cache
        .iter()
        .find(|(mount, k)| k.as_str() == key && mount.is_dir())
        .map(|(mount, _)| mount.clone())
}

fn volume_key_for(mount: &Path, from: &str, fstype: &str) -> String {
    if matches!(fstype, "smbfs" | "nfs" | "afpfs" | "webdav") {
        // `//user@server/share` → `//server/share`
        let s = from.trim_start_matches('/');
        let s = s.split_once('@').map(|(_, rest)| rest).unwrap_or(s);
        return format!("net:{fstype}://{}", s.to_lowercase());
    }
    match disk_uuid(mount) {
        Some(uuid) => format!("uuid:{uuid}"),
        None => format!("path:{}", mount.to_string_lossy()),
    }
}

#[cfg(target_os = "macos")]
fn mount_info(path: &Path) -> Option<(PathBuf, String, String)> {
    use std::ffi::{CStr, CString};
    use std::os::unix::ffi::OsStrExt;
    let c = CString::new(path.as_os_str().as_bytes()).ok()?;
    let mut st: libc::statfs = unsafe { std::mem::zeroed() };
    // SAFETY: `c` is a valid NUL-terminated path and `st` a properly sized out-parameter.
    if unsafe { libc::statfs(c.as_ptr(), &mut st) } != 0 {
        return None;
    }
    // SAFETY: statfs fills these fixed-size arrays with NUL-terminated strings.
    let field = |a: &[libc::c_char]| unsafe { CStr::from_ptr(a.as_ptr()) }.to_string_lossy().into_owned();
    Some((
        PathBuf::from(field(&st.f_mntonname)),
        field(&st.f_mntfromname),
        field(&st.f_fstypename),
    ))
}

#[cfg(not(target_os = "macos"))]
fn mount_info(path: &Path) -> Option<(PathBuf, String, String)> {
    // Without statfs details, treat the filesystem root of `path` as its volume.
    let root = path.ancestors().last()?.to_path_buf();
    Some((root, String::new(), String::new()))
}

#[cfg(target_os = "macos")]
fn disk_uuid(mount: &Path) -> Option<String> {
    let out = std::process::Command::new("/usr/sbin/diskutil")
        .arg("info")
        .arg("-plist")
        .arg(mount)
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    plist_string(&String::from_utf8_lossy(&out.stdout), "VolumeUUID")
}

#[cfg(not(target_os = "macos"))]
fn disk_uuid(_mount: &Path) -> Option<String> {
    None
}

/// `<key>K</key>` followed by `<string>V</string>` in an XML plist.
fn plist_string(xml: &str, key: &str) -> Option<String> {
    let after = &xml[xml.find(&format!("<key>{key}</key>"))?..];
    let start = after.find("<string>")? + "<string>".len();
    let end = after[start..].find("</string>")?;
    let v = after[start..start + end].trim();
    (!v.is_empty()).then(|| v.to_string())
}

/// `path` relative to `mount`, `/`-separated, no leading `/`.
pub fn rel_to_mount(path: &Path, mount: &Path) -> Option<String> {
    let rel = path.strip_prefix(mount).ok()?;
    let parts: Vec<String> = rel
        .components()
        .filter_map(|c| match c {
            std::path::Component::Normal(s) => Some(s.to_string_lossy().into_owned()),
            _ => None,
        })
        .collect();
    Some(parts.join("/"))
}

/// EXIF `YYYY:MM:DD HH:MM:SS` (also `-` date separators, trailing subseconds
/// or zone ignored) → `YYYY-MM-DDTHH:MM:SS`. Zero or out-of-range dates → None.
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
    if !(1900..=2200).contains(&y) || !(1..=12).contains(&mo) || !(1..=31).contains(&d) || h > 23 || mi > 59 || se > 60 {
        return None;
    }
    Some(format!("{y:04}-{mo:02}-{d:02}T{h:02}:{mi:02}:{se:02}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::stats::testutil::TempDir;

    #[test]
    fn migrate_is_idempotent() {
        let tmp = TempDir::new("migrate");
        let db = tmp.path().join("birdstats.sqlite");
        let missing_ref = tmp.path().join("nope.sqlite");
        for _ in 0..2 {
            let cat = Catalog::open(&db, &missing_ref).unwrap();
            let conn = cat.conn.lock().unwrap();
            let v: i64 = conn.query_row("PRAGMA main.user_version", [], |r| r.get(0)).unwrap();
            assert_eq!(v, 1);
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
        let dir = tmp.path().join("a#b?c%d");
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
    fn photo_key_ignores_subfolder() {
        // The key is built from the database folder, not the photo's current path,
        // so two scans with different `current_path` give the same key.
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
    }

    #[test]
    fn rel_to_mount_cases() {
        assert_eq!(
            rel_to_mount(Path::new("/Volumes/X/2026/a.NEF"), Path::new("/Volumes/X")).as_deref(),
            Some("2026/a.NEF")
        );
        assert_eq!(rel_to_mount(Path::new("/a/b"), Path::new("/")).as_deref(), Some("a/b"));
        assert_eq!(rel_to_mount(Path::new("/Volumes/Y/a"), Path::new("/Volumes/X")), None);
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
            "net:smbfs://nas._smb._tcp.local/lightroom"
        );
    }

    #[test]
    fn plist_lookup() {
        let xml = "<dict><key>VolumeName</key><string>X</string><key>VolumeUUID</key>\n\t<string>ABC-123</string></dict>";
        assert_eq!(plist_string(xml, "VolumeUUID").as_deref(), Some("ABC-123"));
        assert_eq!(plist_string(xml, "Missing"), None);
    }
}
