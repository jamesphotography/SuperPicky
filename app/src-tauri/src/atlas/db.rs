//! SQLite storage for Bird Portfolio & Atlas (`birdatlas.sqlite`).
//!
//! Completely decoupled from SuperPicky's `.superpicky/report.db`: archived artworks
//! and right-clicked field records freeze their confirmed `class_id` permanently so
//! re-culling RAW folders never drifts species assignments.

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use rusqlite::{Connection, OpenFlags, OptionalExtension, params};
use serde::{Deserialize, Serialize};

use crate::species_ref::create_ref_schema;
use crate::sqlite_snapshot::sqlite_uri;

const SCHEMA_VERSION: i64 = 2;

const SCHEMA_SQL: &str = "
CREATE TABLE IF NOT EXISTS atlas_config(
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS artwork(
    id INTEGER PRIMARY KEY,
    content_hash TEXT NOT NULL UNIQUE,
    file_rel TEXT NOT NULL UNIQUE,
    orig_filename TEXT NOT NULL,
    file_ext TEXT NOT NULL,
    file_size INTEGER NOT NULL,
    width INTEGER,
    height INTEGER,
    class_id INTEGER NOT NULL,
    shot_at TEXT,
    subsec_original TEXT,
    dhash INTEGER,
    archived_at TEXT NOT NULL,
    lat REAL,
    lon REAL,
    country TEXT,
    region TEXT,
    place_note TEXT,
    camera TEXT,
    lens TEXT,
    focal_mm REAL,
    aperture TEXT,
    shutter TEXT,
    iso INTEGER,
    is_flying INTEGER NOT NULL DEFAULT 0,
    rating INTEGER NOT NULL DEFAULT 0,
    caption TEXT,
    trip_id INTEGER,
    source TEXT NOT NULL DEFAULT 'local',
    external_id TEXT
);

CREATE TABLE IF NOT EXISTS field_record(
    id INTEGER PRIMARY KEY,
    record_key TEXT NOT NULL UNIQUE,
    class_id INTEGER NOT NULL,
    shot_at TEXT,
    recorded_at TEXT NOT NULL,
    lat REAL,
    lon REAL,
    country TEXT,
    region TEXT,
    place_note TEXT,
    source_folder TEXT,
    source_filename TEXT,
    thumb_rel TEXT NOT NULL,
    camera TEXT,
    lens TEXT,
    focal_mm REAL,
    is_flying INTEGER NOT NULL DEFAULT 0,
    source TEXT NOT NULL DEFAULT 'culling_right_click',
    external_id TEXT,
    rating INTEGER
);

CREATE TABLE IF NOT EXISTS inbox_seen(
    source_path TEXT PRIMARY KEY,
    file_size INTEGER NOT NULL,
    mtime_sec INTEGER NOT NULL,
    content_hash TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('archived', 'ignored')),
    seen_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS species_cover(
    class_id INTEGER PRIMARY KEY,
    artwork_id INTEGER REFERENCES artwork(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS artwork_tag(
    artwork_id INTEGER NOT NULL REFERENCES artwork(id) ON DELETE CASCADE,
    tag TEXT NOT NULL,
    PRIMARY KEY(artwork_id, tag)
);

CREATE TABLE IF NOT EXISTS atlas_thumb_cache(
    cache_key TEXT PRIMARY KEY,
    bytes INTEGER NOT NULL,
    last_used TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_artwork_class ON artwork(class_id);
CREATE INDEX IF NOT EXISTS idx_artwork_shot ON artwork(shot_at);
CREATE INDEX IF NOT EXISTS idx_artwork_shot_cam ON artwork(shot_at, camera);
CREATE INDEX IF NOT EXISTS idx_artwork_region ON artwork(country, region);
CREATE INDEX IF NOT EXISTS idx_record_class ON field_record(class_id);
CREATE INDEX IF NOT EXISTS idx_record_region ON field_record(country, region);
";

/// Archive folder naming template.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub enum FolderTemplate {
    /// Plan 1A (default): `<archive_root>/<species>/`
    #[default]
    Species,
    /// Plan 1B: `<archive_root>/<family>/<species>/`
    FamilySpecies,
    /// Plan 1C: `<archive_root>/<year>/<species>/`
    YearSpecies,
}

impl FolderTemplate {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Species => "species",
            Self::FamilySpecies => "family_species",
            Self::YearSpecies => "year_species",
        }
    }

    pub fn parse(s: &str) -> Self {
        match s {
            "family_species" => Self::FamilySpecies,
            "year_species" => Self::YearSpecies,
            _ => Self::Species,
        }
    }
}

/// How source files from the fixed export folder are archived.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub enum IngestMode {
    /// Default: copy into archive root and leave originals untouched.
    #[default]
    Copy,
    /// Move into archive root (original moved to OS trash after verification).
    Move,
}

impl IngestMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Copy => "copy",
            Self::Move => "move",
        }
    }

    pub fn parse(s: &str) -> Self {
        match s {
            "move" => Self::Move,
            _ => Self::Copy,
        }
    }
}

/// User-facing Atlas configuration persisted in `atlas_config`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AtlasConfig {
    pub archive_root: Option<String>,
    pub inbox_dir: Option<String>,
    pub folder_template: FolderTemplate,
    pub ingest_mode: IngestMode,
    pub write_xmp: bool,
    pub last_region: Option<String>,
}

impl Default for AtlasConfig {
    fn default() -> Self {
        Self {
            archive_root: None,
            inbox_dir: None,
            folder_template: FolderTemplate::Species,
            ingest_mode: IngestMode::Copy,
            write_xmp: true,
            last_region: None,
        }
    }
}

pub struct AtlasDb {
    pub conn: Mutex<Connection>,
    pub records_dir: PathBuf,
}

impl crate::diskcache::IndexDb for AtlasDb {
    fn conn(&self) -> &Mutex<Connection> {
        &self.conn
    }
}

impl AtlasDb {
    /// Opens (creating if needed) `birdatlas.sqlite` and attaches `species_ref.sqlite` as `ref`.
    pub fn open(data_dir: &Path, ref_path: &Path) -> rusqlite::Result<AtlasDb> {
        let _ = std::fs::create_dir_all(data_dir);
        let db_path = data_dir.join("birdatlas.sqlite");
        let records_dir = data_dir.join("atlas_records");
        let _ = std::fs::create_dir_all(&records_dir);

        let flags = OpenFlags::SQLITE_OPEN_READ_WRITE
            | OpenFlags::SQLITE_OPEN_CREATE
            | OpenFlags::SQLITE_OPEN_URI
            | OpenFlags::SQLITE_OPEN_NO_MUTEX;
        let conn = Connection::open_with_flags(&db_path, flags)?;
        conn.busy_timeout(std::time::Duration::from_secs(5))?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.pragma_update(None, "foreign_keys", "ON")?;
        attach_ref(&conn, ref_path)?;
        migrate(&conn)?;
        Ok(AtlasDb { conn: Mutex::new(conn), records_dir })
    }

    pub fn lock(&self) -> std::sync::MutexGuard<'_, Connection> {
        self.conn.lock().unwrap_or_else(|e| e.into_inner())
    }

    #[cfg(test)]
    pub fn open_test(records_dir: PathBuf) -> AtlasDb {
        let _ = std::fs::create_dir_all(&records_dir);
        let conn = Connection::open_in_memory().expect("memory db");
        conn.pragma_update(None, "foreign_keys", "ON").expect("fk");
        conn.execute_batch("ATTACH DATABASE ':memory:' AS ref").expect("attach");
        create_ref_schema(&conn, "ref").expect("ref schema");
        crate::species_ref::create_fixture(&conn, "ref");
        migrate(&conn).expect("migrate");
        AtlasDb { conn: Mutex::new(conn), records_dir }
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
    let version: i64 = conn.query_row("PRAGMA main.user_version", [], |r| r.get(0))?;
    if version > SCHEMA_VERSION {
        return Err(rusqlite::Error::SqliteFailure(
            rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CANTOPEN),
            Some(format!("birdatlas.sqlite schema {version} is newer than {SCHEMA_VERSION}")),
        ));
    }
    if version < 1 {
        conn.execute_batch(&format!("BEGIN; {SCHEMA_SQL} PRAGMA main.user_version = 2; COMMIT;"))?;
    } else if version < 2 {
        conn.execute_batch(
            "BEGIN;
             ALTER TABLE artwork ADD COLUMN subsec_original TEXT;
             ALTER TABLE artwork ADD COLUMN dhash INTEGER;
             CREATE INDEX IF NOT EXISTS idx_artwork_shot_cam ON artwork(shot_at, camera);
             PRAGMA main.user_version = 2;
             COMMIT;",
        )?;
    }
    // 不提高库版本：5.0.9 看到更高的版本会拒绝打开，而多出的一列不影响它。
    // The version stays: 5.0.9 refuses a newer one, while an extra column does not bother it.
    if conn.prepare("SELECT rating FROM main.field_record LIMIT 0").is_err() {
        conn.execute_batch("ALTER TABLE main.field_record ADD COLUMN rating INTEGER")?;
    }
    Ok(())
}

/// 保存设置窗口里的选项。归档目录换了才检查和创建，没换时盘不在线也能存其他选项；
/// 上次看的地区由地区页自己记，不取设置窗口带来的旧值。
/// Saves the settings window. The archive folder is only created when it changed, so the rest can
/// be saved while its drive is offline; the last region belongs to the region page, not to this form.
pub fn save_settings(db: &AtlasDb, mut config: AtlasConfig) -> Result<AtlasConfig, String> {
    let before = load_config(&db.lock());
    let root = config.archive_root.as_deref().map(str::trim).filter(|s| !s.is_empty());
    if let Some(root) = root.filter(|r| before.archive_root.as_deref() != Some(*r)) {
        std::fs::create_dir_all(root).map_err(|e| format!("{root}: {e}"))?;
    }
    let conn = db.lock();
    config.last_region = load_config(&conn).last_region;
    save_config(&conn, &config).map_err(|e| e.to_string())?;
    Ok(load_config(&conn))
}

pub(super) fn get_kv(conn: &Connection, key: &str) -> Option<String> {
    conn.query_row("SELECT value FROM atlas_config WHERE key = ?1", [key], |r| r.get::<_, String>(0))
        .optional()
        .ok()
        .flatten()
        .filter(|s| !s.trim().is_empty())
}

pub(super) fn set_kv(conn: &Connection, key: &str, value: Option<&str>) -> rusqlite::Result<()> {
    match value.map(str::trim).filter(|s| !s.is_empty()) {
        Some(v) => {
            conn.execute(
                "INSERT INTO atlas_config(key, value) VALUES (?1, ?2)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                params![key, v],
            )?;
        }
        None => {
            conn.execute("DELETE FROM atlas_config WHERE key = ?1", [key])?;
        }
    }
    Ok(())
}

pub fn load_config(conn: &Connection) -> AtlasConfig {
    AtlasConfig {
        archive_root: get_kv(conn, "archive_root"),
        inbox_dir: get_kv(conn, "inbox_dir"),
        folder_template: get_kv(conn, "folder_template").as_deref().map(FolderTemplate::parse).unwrap_or_default(),
        ingest_mode: get_kv(conn, "ingest_mode").as_deref().map(IngestMode::parse).unwrap_or_default(),
        write_xmp: get_kv(conn, "write_xmp").as_deref() != Some("0"),
        last_region: get_kv(conn, "last_region"),
    }
}

pub fn save_config(conn: &Connection, cfg: &AtlasConfig) -> rusqlite::Result<()> {
    let tx = conn.unchecked_transaction()?;
    set_kv(&tx, "archive_root", cfg.archive_root.as_deref())?;
    set_kv(&tx, "inbox_dir", cfg.inbox_dir.as_deref())?;
    set_kv(&tx, "folder_template", Some(cfg.folder_template.as_str()))?;
    set_kv(&tx, "ingest_mode", Some(cfg.ingest_mode.as_str()))?;
    set_kv(&tx, "write_xmp", Some(if cfg.write_xmp { "1" } else { "0" }))?;
    set_kv(&tx, "last_region", cfg.last_region.as_deref())?;
    tx.commit()
}

/// Converts EXIF `"YYYY:MM:DD HH:MM:SS"` (or ISO) into `"YYYY-MM-DDTHH:MM:SS"`.
pub fn normalize_exif_datetime(raw: &str) -> Option<String> {
    let s = raw.trim();
    if s.len() < 10 {
        return None;
    }
    let bytes = s.as_bytes();
    let date_ok = bytes[0..4].iter().all(u8::is_ascii_digit)
        && (bytes[4] == b':' || bytes[4] == b'-')
        && bytes[5..7].iter().all(u8::is_ascii_digit)
        && (bytes[7] == b':' || bytes[7] == b'-')
        && bytes[8..10].iter().all(u8::is_ascii_digit);
    if !date_ok {
        return None;
    }
    let date = format!("{}-{}-{}", &s[0..4], &s[5..7], &s[8..10]);
    if date.starts_with("0000") {
        return None;
    }
    if s.len() >= 19
        && (bytes[10] == b' ' || bytes[10] == b'T')
        && bytes[11..13].iter().all(u8::is_ascii_digit)
        && bytes[13] == b':'
        && bytes[14..16].iter().all(u8::is_ascii_digit)
        && bytes[16] == b':'
        && bytes[17..19].iter().all(u8::is_ascii_digit)
    {
        Some(format!("{date}T{}", &s[11..19]))
    } else {
        Some(date)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testutil::TempDir;

    #[test]
    fn config_roundtrip_defaults_to_copy_and_species() {
        let dir = TempDir::new("atlas-db");
        let db = AtlasDb::open_test(dir.path().join("rec"));
        let conn = db.lock();
        let def = load_config(&conn);
        assert_eq!(def.folder_template, FolderTemplate::Species);
        assert_eq!(def.ingest_mode, IngestMode::Copy);
        assert!(def.write_xmp);

        let updated = AtlasConfig {
            archive_root: Some("/tmp/archive".into()),
            inbox_dir: Some("/tmp/inbox".into()),
            folder_template: FolderTemplate::FamilySpecies,
            ingest_mode: IngestMode::Move,
            write_xmp: false,
            last_region: Some("AU-VIC".into()),
        };
        save_config(&conn, &updated).unwrap();
        assert_eq!(load_config(&conn), updated);
    }

    #[test]
    fn normalize_datetime_cases() {
        assert_eq!(normalize_exif_datetime("2026:10:26 07:15:30"), Some("2026-10-26T07:15:30".into()));
        assert_eq!(normalize_exif_datetime("2026-10-26"), Some("2026-10-26".into()));
        assert_eq!(normalize_exif_datetime("0000:00:00 00:00:00"), None);
        assert_eq!(normalize_exif_datetime("bad"), None);
    }

    /// 旧库补上星级列，版本号不变，5.0.9 仍能打开 / An older database gains the stars column and keeps
    /// its version, so 5.0.9 still opens it.
    #[test]
    fn an_older_database_gains_the_rating_column() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(&SCHEMA_SQL.replace("external_id TEXT,\n    rating INTEGER", "external_id TEXT")).unwrap();
        conn.execute_batch(
            "PRAGMA user_version = 2;
             INSERT INTO field_record(record_key, class_id, recorded_at, thumb_rel) VALUES ('k', 1, '2026-01-01', 'k.jpg');",
        )
        .unwrap();
        assert!(conn.prepare("SELECT rating FROM field_record").is_err());
        for _ in 0..2 {
            migrate(&conn).unwrap();
        }
        let row = conn.query_row("SELECT rating FROM field_record", [], |r| r.get::<_, Option<i64>>(0));
        assert_eq!(row.unwrap(), None);
        assert_eq!(conn.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0)).unwrap(), 2);
    }

    /// 归档目录建不出来（盘没接上），其他设置仍要能存 / Other settings save while the archive is unreachable.
    #[test]
    fn settings_save_while_the_archive_is_offline() {
        let dir = crate::testutil::TempDir::new("atlas-settings");
        let db = AtlasDb::open_test(dir.path().join("rec"));
        let file = dir.path().join("not-a-folder");
        std::fs::write(&file, b"x").unwrap();
        let offline = file.join("archive").to_string_lossy().into_owned();
        let saved = AtlasConfig {
            archive_root: Some(offline.clone()),
            last_region: Some("US-CA".into()),
            ..Default::default()
        };
        save_config(&db.lock(), &saved).unwrap();

        let form = AtlasConfig { write_xmp: false, last_region: Some("AU".into()), ..saved.clone() };
        let got = save_settings(&db, form).unwrap();
        assert!(!got.write_xmp);
        assert_eq!(got.archive_root, Some(offline.clone()));
        assert_eq!(got.last_region.as_deref(), Some("US-CA"));

        let moved = AtlasConfig { archive_root: Some(format!("{offline}2")), ..saved };
        assert!(save_settings(&db, moved).is_err());
    }
}
