//! Test helpers shared by the `stats` modules.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

/// A unique directory under the system temp dir, removed on drop.
pub struct TempDir(PathBuf);

impl TempDir {
    pub fn new(tag: &str) -> TempDir {
        static N: AtomicU64 = AtomicU64::new(0);
        let n = N.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("bv-stats-{tag}-{}-{n}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("create temp dir");
        TempDir(dir)
    }

    pub fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// One row of a fake SuperPicky `photos` table.
pub struct SpRow {
    pub filename: &'static str,
    pub current_path: Option<&'static str>,
    pub species_en: Option<&'static str>,
    pub species_cn: Option<&'static str>,
    pub conf: Option<f64>,
    pub has_bird: bool,
    pub rating: i64,
    pub shot: Option<&'static str>,
    pub lat: Option<f64>,
    pub lon: Option<f64>,
}

impl SpRow {
    pub fn new(filename: &'static str) -> SpRow {
        SpRow {
            filename,
            current_path: None,
            species_en: None,
            species_cn: None,
            conf: None,
            has_bird: true,
            rating: 0,
            shot: None,
            lat: None,
            lon: None,
        }
    }
}

/// Creates `<folder>/.superpicky/report.db` (SuperPicky schema v10 columns,
/// rollback journal) with `rows`, replacing any existing one. Returns the db path.
pub fn make_report_db(folder: &Path, rows: &[SpRow]) -> PathBuf {
    let dir = folder.join(".superpicky");
    std::fs::create_dir_all(&dir).expect("create .superpicky");
    let db = dir.join("report.db");
    for suffix in ["", "-wal", "-shm", "-journal"] {
        let _ = std::fs::remove_file(dir.join(format!("report.db{suffix}")));
    }
    let conn = rusqlite::Connection::open(&db).expect("create report.db");
    conn.pragma_update(None, "journal_mode", "DELETE").expect("journal_mode");
    conn.execute_batch(
        "CREATE TABLE photos(
            filename TEXT NOT NULL, current_path TEXT, original_path TEXT,
            has_bird INTEGER, rating INTEGER, picked INTEGER, is_flying INTEGER,
            head_sharp REAL, aesthetic_index REAL,
            bird_species_cn TEXT, bird_species_en TEXT, birdid_confidence REAL,
            alt_species_en TEXT, alt_confidence REAL,
            gps_latitude REAL, gps_longitude REAL,
            camera_model TEXT, lens_model TEXT, focal_length REAL,
            date_time_original TEXT);",
    )
    .expect("create photos");
    for r in rows {
        conn.execute(
            "INSERT INTO photos(filename, current_path, has_bird, rating, picked, is_flying,
                bird_species_cn, bird_species_en, birdid_confidence, gps_latitude, gps_longitude,
                date_time_original)
             VALUES (?1, ?2, ?3, ?4, 0, 0, ?5, ?6, ?7, ?8, ?9, ?10)",
            rusqlite::params![
                r.filename, r.current_path, r.has_bird as i64, r.rating, r.species_cn, r.species_en,
                r.conf, r.lat, r.lon, r.shot
            ],
        )
        .expect("insert row");
    }
    drop(conn);
    db
}
