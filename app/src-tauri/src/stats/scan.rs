//! Discovery and import of SuperPicky `report.db` files into the catalog.
//!
//! Databases are only opened in place immutable (see [`open_immutable`]): a scan
//! creates no `-shm`/`-wal` files next to the user's data. A non-empty `-wal`
//! touched in the last 10 minutes may be in use: busy, skipped. An older one is
//! a leftover with real data: db + wal are read through a private temp copy.
//! Scans write `sp_photo`/`source_db`; the only write to the user's decisions is re-keying
//! a `photo_reassign` row when its photo's key changes (see `import_db`).

use std::collections::{HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::atomic::AtomicU64;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use rusqlite::{Connection, OpenFlags, OptionalExtension, params};
use serde::Serialize;

use super::catalog::{Catalog, Volume, is_fallback_key, parse_exif_datetime, photo_key, rel_to_mount, sqlite_uri, volume_of};
use crate::geo::{Geo, Located};
use super::bbox::{format_bbox, parse_bbox};
use super::confirm::new_species_keys;
use super::refdata::class_id_for_name;

const MAX_DEPTH: usize = 8;
const MAX_FOLDERS: usize = 50_000;
const MAX_ROWS: usize = 200_000;
/// A non-empty `-wal` modified within this window may still be written by SuperPicky.
const BUSY_WAL_WINDOW: Duration = Duration::from_secs(10 * 60);
/// Largest db + wal copied to read a stale WAL.
const MAX_WAL_COPY_BYTES: u64 = 512 * 1024 * 1024;

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ScanProgress {
    pub phase: &'static str, // "discover" | "import" | "done"
    pub folders: usize,
    pub dbs_found: usize,
    pub dbs_imported: usize,
    pub current: Option<String>,
}

#[derive(Serialize, Clone, Default, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ScanReport {
    pub dbs_found: usize,
    pub imported: usize,
    pub unchanged: usize,
    /// Database folders skipped because SuperPicky has a non-empty `-wal` open.
    pub busy: Vec<String>,
    /// Database folders that could not be read.
    pub unreadable: Vec<String>,
    pub missing: usize,
    pub offline_roots: Vec<String>,
    pub photos: usize,
    /// Folder or row limit reached: results may be incomplete.
    pub truncated: bool,
    /// Rows left out because their path could not be made relative to the volume.
    pub skipped_rows: usize,
    /// Photos whose original file is gone (left out of the queue and the statistics).
    pub files_missing: usize,
    /// SuperPicky species waiting for a decision after the scan (new species), and how many
    /// of them were not waiting before it.
    pub new_species: usize,
    pub new_species_added: usize,
}

/// Opens a SuperPicky database read-only and immutable: never creates or
/// touches `-shm`/`-wal` files, and does not see uncommitted WAL content.
pub fn open_immutable(db: &Path) -> rusqlite::Result<Connection> {
    let flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_URI | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    Connection::open_with_flags(sqlite_uri(db, "mode=ro&immutable=1"), flags)
}

/// All `<dir>/.superpicky/report.db` under `root` (breadth first, sorted per
/// folder). Skips hidden folders and `.app`/`.photoslibrary`/`.bundle`
/// packages, does not follow symlinks, searches at most 8 levels deep and
/// 50,000 folders (then `truncated`). `incomplete` is set when a folder could
/// not be listed, so absence of a database below it proves nothing.
pub fn find_dbs(root: &Path, cancel: &AtomicBool, on_folder: &mut dyn FnMut(usize)) -> Found {
    find_dbs_limited(root, cancel, on_folder, MAX_DEPTH, MAX_FOLDERS)
}

fn find_dbs_limited(
    root: &Path,
    cancel: &AtomicBool,
    on_folder: &mut dyn FnMut(usize),
    max_depth: usize,
    max_folders: usize,
) -> Found {
    let mut found = Vec::new();
    let mut incomplete = false;
    let mut queue: VecDeque<(PathBuf, usize)> = VecDeque::new();
    queue.push_back((root.to_path_buf(), 0));
    let mut folders = 0usize;
    while let Some((dir, depth)) = queue.pop_front() {
        if cancel.load(Ordering::Relaxed) {
            break;
        }
        if folders >= max_folders {
            return Found { dbs: found, truncated: true, incomplete };
        }
        folders += 1;
        on_folder(folders);
        let db = dir.join(".superpicky").join("report.db");
        if db.is_file() {
            found.push(db);
        }
        if depth >= max_depth {
            continue;
        }
        let Ok(rd) = std::fs::read_dir(&dir) else {
            incomplete = true;
            continue;
        };
        let mut subs: Vec<PathBuf> = Vec::new();
        for e in rd {
            let Ok(e) = e else {
                incomplete = true;
                continue;
            };
            match e.file_type() {
                Ok(t) if t.is_dir() => {}
                Ok(_) => continue,
                Err(_) => {
                    incomplete = true;
                    continue;
                }
            }
            let name = e.file_name().to_string_lossy().to_lowercase();
            if !name.starts_with('.') && !(name.ends_with(".app") || name.ends_with(".photoslibrary") || name.ends_with(".bundle")) {
                subs.push(e.path());
            }
        }
        subs.sort();
        queue.extend(subs.into_iter().map(|p| (p, depth + 1)));
    }
    Found { dbs: found, truncated: false, incomplete }
}

/// Result of [`find_dbs`].
pub struct Found {
    pub dbs: Vec<PathBuf>,
    pub truncated: bool,
    pub incomplete: bool,
}

/// One `photos` row, columns missing from older SuperPicky schemas as `None`.
#[derive(Default)]
struct SpPhoto {
    filename: String,
    current_path: Option<String>,
    original_path: Option<String>,
    has_bird: bool,
    rating: Option<i64>,
    picked: Option<i64>,
    is_flying: Option<i64>,
    head_sharp: Option<f64>,
    aesthetic: Option<f64>,
    species_cn: Option<String>,
    species_en: Option<String>,
    conf: Option<f64>,
    alt_en: Option<String>,
    alt_conf: Option<f64>,
    lat: Option<f64>,
    lon: Option<f64>,
    camera: Option<String>,
    lens: Option<String>,
    focal: Option<f64>,
    shot: Option<String>,
    bbox: Option<String>,
    yolo: Option<String>,
}

/// SuperPicky stores confidences in percent (98.4); older rows and tests use 0–1.
fn unit_conf(v: f64) -> f64 {
    if v > 1.0 { (v / 100.0).min(1.0) } else { v.max(0.0) }
}

fn clean(s: Option<String>) -> Option<String> {
    s.map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

/// Reads up to [`MAX_ROWS`] rows; the bool is true when there were more.
fn read_photos(conn: &Connection) -> rusqlite::Result<(Vec<SpPhoto>, bool)> {
    let cols: HashSet<String> = conn
        .prepare("PRAGMA table_info(photos)")?
        .query_map([], |r| r.get::<_, String>(1))?
        .flatten()
        .collect();
    if !cols.contains("filename") {
        return Err(rusqlite::Error::InvalidQuery);
    }
    const WANTED: [&str; 22] = [
        "filename", "current_path", "original_path", "has_bird", "rating", "picked", "is_flying", "head_sharp",
        "aesthetic_index", "bird_species_cn", "bird_species_en", "birdid_confidence", "alt_species_en",
        "alt_confidence", "gps_latitude", "gps_longitude", "camera_model", "lens_model", "focal_length",
        "date_time_original", "bird_bbox", "yolo_debug_path",
    ];
    let select: Vec<String> = WANTED
        .iter()
        .map(|c| if cols.contains(*c) { format!("\"{c}\"") } else { "NULL".to_string() })
        .collect();
    let mut stmt = conn.prepare(&format!("SELECT {} FROM photos LIMIT {}", select.join(", "), MAX_ROWS + 1))?;
    let mut rows = stmt.query([])?;
    let mut out = Vec::new();
    while let Some(r) = rows.next()? {
        if out.len() >= MAX_ROWS {
            return Ok((out, true));
        }
        // Loose typing: a wrongly typed cell reads as missing instead of failing the import.
        let s = |i: usize| clean(r.get::<_, Option<String>>(i).ok().flatten());
        let f = |i: usize| r.get::<_, Option<f64>>(i).ok().flatten().filter(|v| v.is_finite());
        let n = |i: usize| r.get::<_, Option<i64>>(i).ok().flatten();
        let Some(filename) = s(0) else { continue };
        out.push(SpPhoto {
            filename,
            current_path: s(1),
            original_path: s(2),
            has_bird: n(3).unwrap_or(0) != 0,
            rating: n(4),
            picked: n(5),
            is_flying: n(6),
            head_sharp: f(7),
            aesthetic: f(8),
            species_cn: s(9),
            species_en: s(10),
            conf: f(11).map(unit_conf),
            alt_en: s(12),
            alt_conf: f(13).map(unit_conf),
            lat: f(14),
            lon: f(15),
            camera: s(16),
            lens: s(17),
            focal: f(18),
            shot: s(19),
            bbox: s(20),
            yolo: s(21),
        });
    }
    Ok((out, false))
}

/// `path` relative to its volume. On macOS the data volume is mounted at
/// `/System/Volumes/Data` but paths are written from `/` (firmlinks).
fn rel_in_volume(path: &Path, vol: &Volume) -> Option<String> {
    rel_to_mount(path, &vol.mount).or_else(|| {
        (vol.mount == Path::new("/System/Volumes/Data")).then(|| rel_to_mount(path, Path::new("/"))).flatten()
    })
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
    /// SuperPicky may be writing: a non-empty `-wal` touched recently, or a
    /// non-empty rollback `-journal`.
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

/// Private temp dir (mode 0700, freshly created), removed on drop.
struct ScratchDir(PathBuf);

impl ScratchDir {
    fn new() -> std::io::Result<ScratchDir> {
        static N: AtomicU64 = AtomicU64::new(0);
        let base = std::env::temp_dir();
        let mut last = std::io::Error::other("no scratch dir");
        for _ in 0..8 {
            let dir = base.join(format!("bv-scan-{}-{}", std::process::id(), N.fetch_add(1, Ordering::Relaxed)));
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

/// Copies `src` to a new file `dst`; never follows or overwrites an existing path.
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

/// An open database to read from. Owns the scratch copy (if any), which
/// outlives the connection.
pub struct Snapshot {
    pub conn: Connection,
    _scratch: Option<ScratchDir>, // dropped after `conn`
}

#[derive(Debug)]
pub enum OpenError {
    /// SuperPicky may be writing (fresh `-wal` or a `-journal`).
    Busy,
    Failed(rusqlite::Error),
}

impl Snapshot {
    /// Immutable open of the original in place.
    pub fn immutable(db: &Path) -> rusqlite::Result<Snapshot> {
        Ok(Snapshot { conn: open_immutable(db)?, _scratch: None })
    }
}

/// Opens the best consistent view of `db` without writing next to it: in
/// place immutable when there is no WAL, through a private copy (so SQLite
/// replays the WAL) when the WAL is a stale leftover, `Busy` when it may be live.
pub fn open_snapshot(db: &Path, now: SystemTime) -> Result<Snapshot, OpenError> {
    let stat = stat_db(db).ok_or_else(|| OpenError::Failed(rusqlite::Error::InvalidPath(db.to_path_buf())))?;
    open_snapshot_with(db, &stat, now)
}

fn open_snapshot_with(db: &Path, stat: &Stat, now: SystemTime) -> Result<Snapshot, OpenError> {
    if stat.is_busy(now) {
        return Err(OpenError::Busy);
    }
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

/// `(db_mtime, db_size, wal_size, status)` of a known `source_db` row.
type PrevStat = (Option<i64>, Option<i64>, Option<i64>, String);

#[derive(Default)]
struct Counts {
    skipped_rows: usize,
    truncated: bool,
}

/// Per-scan lookup caches.
#[derive(Default)]
struct Caches {
    geo: HashMap<(i64, i64), Located>,
    class: HashMap<String, Option<i64>>,
}

/// The database being imported.
struct Source<'a> {
    vol: &'a Volume,
    db_dir: &'a Path,
    dir_rel: &'a str,
    stat: &'a Stat,
}

fn import_db(
    cat: &Catalog,
    geo: &Geo,
    caches: &mut Caches,
    src: &Source<'_>,
    photos: Vec<SpPhoto>,
    counts: &mut Counts,
) -> rusqlite::Result<()> {
    let Source { vol, db_dir, dir_rel, stat } = *src;
    // Geo lookups need no catalog lock.
    let located: Vec<Located> = photos
        .iter()
        .map(|p| match (p.lat, p.lon) {
            (Some(lat), Some(lon)) if (-90.0..=90.0).contains(&lat) && (-180.0..=180.0).contains(&lon) => caches
                .geo
                .entry(((lat * 1000.0).round() as i64, (lon * 1000.0).round() as i64))
                .or_insert_with(|| geo.locate(lat, lon))
                .clone(),
            _ => Located::default(),
        })
        .collect();

    let conn = cat.conn.lock().unwrap_or_else(|e| e.into_inner());
    let tx = conn.unchecked_transaction()?;
    tx.execute(
        "INSERT INTO source_db(volume_key, dir_rel, db_mtime, db_size, wal_size, status, last_import_at)
         VALUES (?1, ?2, ?3, ?4, ?5, 'ok', strftime('%Y-%m-%dT%H:%M:%S','now'))
         ON CONFLICT(volume_key, dir_rel) DO UPDATE SET db_mtime = ?3, db_size = ?4, wal_size = ?5,
             status = 'ok', last_import_at = strftime('%Y-%m-%dT%H:%M:%S','now')",
        params![vol.key, dir_rel, stat.mtime, stat.size, stat.wal_size],
    )?;
    let source_id: i64 =
        tx.query_row("SELECT id FROM source_db WHERE volume_key = ?1 AND dir_rel = ?2", params![vol.key, dir_rel], |r| r.get(0))?;
    // Rows still in the database flip back to present below.
    tx.execute("UPDATE sp_photo SET present = 0 WHERE source_db_id = ?1", [source_id])?;

    for (p, loc) in photos.iter().zip(&located) {
        let rel_file = p.current_path.as_deref().or(p.original_path.as_deref()).unwrap_or(&p.filename);
        let Some(path_rel) = rel_in_volume(&db_dir.join(rel_file), vol) else {
            counts.skipped_rows += 1;
            continue;
        };
        let shot_at = p.shot.as_deref().and_then(parse_exif_datetime);
        let key = photo_key(&vol.key, dir_rel, &p.filename, shot_at.as_deref());

        // Another row already at this path: nested databases, nearest wins.
        let existing: Option<(i64, String, i64, String)> = tx
            .query_row(
                "SELECT sp.id, sp.photo_key, sp.source_db_id, sd.dir_rel FROM sp_photo sp
                 JOIN source_db sd ON sd.id = sp.source_db_id WHERE sp.volume_key = ?1 AND sp.path_rel = ?2",
                params![vol.key, path_rel],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .optional()?;
        if let Some((id, existing_key, existing_source, existing_dir)) = existing
            && existing_key != key
        {
            if existing_source != source_id && existing_dir.len() > dir_rel.len() {
                continue;
            }
            // The photo at this path is getting a new identity (a nearer database
            // took it over, or its shot time changed). Carry the user's 「改为」 over
            // to the new key; this re-keying is the only way a scan ever writes
            // `photo_reassign`. A decision already on the new key wins.
            tx.execute(
                "UPDATE photo_reassign SET photo_key = ?2 WHERE photo_key = ?1
                   AND NOT EXISTS (SELECT 1 FROM photo_reassign WHERE photo_key = ?2)",
                params![existing_key, key],
            )?;
            tx.execute("DELETE FROM sp_photo WHERE id = ?1", [id])?;
        }

        let class_id = match p.species_en.as_deref() {
            Some(en) => *caches.class.entry(en.to_string()).or_insert_with(|| class_id_for_name(&tx, en)),
            None => None,
        };
        let bbox = p.bbox.as_deref().and_then(parse_bbox).map(|b| format_bbox(&b));
        // SuperPicky's debug frame with the box drawn (relative to the database folder);
        // older databases without the column use its conventional place.
        let yolo_rel = p.has_bird.then(|| match p.yolo.as_deref() {
            Some(y) => db_dir.join(y),
            None => db_dir.join(".superpicky/cache/yolo_debug").join(format!("{}.jpg", p.filename)),
        });
        let yolo_rel = yolo_rel.and_then(|y| rel_in_volume(&y, vol));
        tx.execute(
            "INSERT INTO sp_photo(photo_key, source_db_id, volume_key, path_rel, stem, shot_at,
                 sp_species_en, sp_species_cn, sp_class_id, sp_conf, alt_species_en, alt_conf,
                 has_bird, rating, picked, is_flying, head_sharp, aesthetic,
                 lat, lon, country, region, camera, lens, focal_mm, present, bbox, yolo_rel)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20,?21,?22,?23,?24,?25,1,?26,?27)
             ON CONFLICT(photo_key) DO UPDATE SET
                 source_db_id=?2, volume_key=?3, path_rel=?4, stem=?5, shot_at=?6,
                 sp_species_en=?7, sp_species_cn=?8, sp_class_id=?9, sp_conf=?10, alt_species_en=?11, alt_conf=?12,
                 has_bird=?13, rating=?14, picked=?15, is_flying=?16, head_sharp=?17, aesthetic=?18,
                 lat=?19, lon=?20, country=?21, region=?22, camera=?23, lens=?24, focal_mm=?25, present=1,
                 -- A box read back from the debug image stays while that image is the same one.
                 bbox=coalesce(?26, CASE WHEN yolo_rel IS ?27 THEN bbox END), yolo_rel=?27",
            params![
                key, source_id, vol.key, path_rel, p.filename, shot_at,
                p.species_en, p.species_cn, class_id, p.conf, p.alt_en, p.alt_conf,
                p.has_bird as i64, p.rating, p.picked, p.is_flying, p.head_sharp, p.aesthetic,
                p.lat, p.lon, loc.country, loc.region, p.camera, p.lens, p.focal, bbox, yolo_rel
            ],
        )?;
    }
    tx.execute(
        "UPDATE source_db SET row_count = (SELECT count(*) FROM sp_photo WHERE source_db_id = ?1 AND present = 1),
             status = CASE WHEN EXISTS(SELECT 1 FROM sp_photo WHERE source_db_id = ?1 AND present = 1) THEN 'ok' ELSE 'empty' END
         WHERE id = ?1",
        [source_id],
    )?;
    tx.commit()
}

/// Checks that every photo under the online roots still has its original file and
/// stores the result in `file_missing`. Returns how many are missing. Roots that are
/// offline keep their last result.
fn mark_missing_files(cat: &Catalog, online: &[(String, String, PathBuf)], cancel: &AtomicBool) -> usize {
    let mut missing = 0;
    for (key, root_rel, mount) in online {
        let rows: Vec<(i64, String, i64)> = {
            let conn = cat.conn.lock().unwrap_or_else(|e| e.into_inner());
            conn.prepare("SELECT id, path_rel, file_missing FROM sp_photo WHERE volume_key = ?1")
                .and_then(|mut st| st.query_map([key], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?.collect())
                .unwrap_or_default()
        };
        // Stat without the lock; write only the changes.
        let mut changes: Vec<(i64, bool)> = Vec::new();
        for (id, rel, was) in rows {
            if cancel.load(Ordering::Relaxed) {
                return missing;
            }
            if !Path::new(&rel).starts_with(root_rel) {
                continue;
            }
            let gone = !super::catalog::join_mount(mount, &rel).is_file();
            missing += gone as usize;
            if gone != (was != 0) {
                changes.push((id, gone));
            }
        }
        if changes.is_empty() {
            continue;
        }
        let conn = cat.conn.lock().unwrap_or_else(|e| e.into_inner());
        if let Ok(tx) = conn.unchecked_transaction() {
            for (id, gone) in &changes {
                let _ = tx.execute("UPDATE sp_photo SET file_missing = ?2 WHERE id = ?1", params![id, *gone as i64]);
            }
            let _ = tx.commit();
        }
    }
    missing
}

/// Records a database that could not be read; its existing photo rows stay.
fn mark_unreadable(cat: &Catalog, vol: &Volume, dir_rel: &str, stat: &Stat) {
    let conn = cat.conn.lock().unwrap_or_else(|e| e.into_inner());
    let _ = conn.execute(
        "INSERT INTO source_db(volume_key, dir_rel, db_mtime, db_size, wal_size, status)
         VALUES (?1, ?2, ?3, ?4, ?5, 'unreadable')
         ON CONFLICT(volume_key, dir_rel) DO UPDATE SET status = 'unreadable'",
        params![vol.key, dir_rel, stat.mtime, stat.size, stat.wal_size],
    );
}

/// Finds every SuperPicky database under `roots` and imports the changed
/// ones. The catalog lock is held per database, not for the whole scan.
pub fn scan(
    cat: &Catalog,
    geo: &Geo,
    roots: &[PathBuf],
    cancel: &AtomicBool,
    progress: &mut dyn FnMut(ScanProgress),
) -> ScanReport {
    scan_at(cat, geo, roots, cancel, progress, SystemTime::now(), &mut |_| {})
}

/// Compares the root's stored volume key with the one computed now. Returns false when the
/// stored key is `uuid:`/`net:` but only the `path:` fallback could be computed (diskutil
/// failed): the root must then be skipped this scan. Otherwise stores the computed key when
/// the stored one is NULL or `path:`.
fn reconcile_root_key(cat: &Catalog, paths: &[&Path], computed: &str) -> bool {
    let conn = cat.conn.lock().unwrap_or_else(|e| e.into_inner());
    for p in paths {
        let p = p.to_string_lossy();
        let stored: Option<Option<String>> =
            conn.query_row("SELECT volume_key FROM root WHERE path = ?1", [p.as_ref()], |r| r.get(0)).optional().unwrap_or(None);
        let Some(stored) = stored else { continue };
        return match stored {
            Some(s) if !is_fallback_key(&s) && is_fallback_key(computed) => false,
            Some(s) if s == computed => true,
            Some(s) if !is_fallback_key(&s) => true, // a real key is only replaced by a real one below
            _ => {
                let _ = conn.execute("UPDATE root SET volume_key = ?2 WHERE path = ?1", params![p.as_ref(), computed]);
                true
            }
        };
    }
    true
}

/// `now` and `after_read` (called after each database was read, before it is
/// re-checked for changes) are injectable for tests.
fn scan_at(
    cat: &Catalog,
    geo: &Geo,
    roots: &[PathBuf],
    cancel: &AtomicBool,
    progress: &mut dyn FnMut(ScanProgress),
    now: SystemTime,
    after_read: &mut dyn FnMut(&Path),
) -> ScanReport {
    let mut report = ScanReport::default();
    let mut dbs: Vec<PathBuf> = Vec::new();
    let mut seen: HashSet<PathBuf> = HashSet::new();
    let mut online: Vec<(String, String, PathBuf)> = Vec::new(); // (volume_key, root_rel, mount)
    let new_before: HashSet<String> = new_species_keys(cat).into_iter().collect();
    let mut folders = 0usize;

    for root in roots {
        if cancel.load(Ordering::Relaxed) {
            break;
        }
        let Ok(canon) = root.canonicalize().and_then(|c| if c.is_dir() { Ok(c) } else { Err(std::io::ErrorKind::NotFound.into()) })
        else {
            report.offline_roots.push(root.to_string_lossy().into_owned());
            continue;
        };
        // A root whose identity regressed to the diskutil fallback is treated as offline.
        if let Some(vol) = volume_of(&canon)
            && !reconcile_root_key(cat, &[root, &canon], &vol.key)
        {
            report.offline_roots.push(root.to_string_lossy().into_owned());
            continue;
        }
        let base = folders;
        let found_before = dbs.len();
        let Found { dbs: found, truncated, incomplete } = find_dbs(&canon, cancel, &mut |n| {
            folders = base + n;
            if n % 200 == 0 {
                progress(ScanProgress { phase: "discover", folders, dbs_found: found_before, dbs_imported: 0, current: None });
            }
        });
        report.truncated |= truncated;
        // A root that could not be listed completely must not mark anything missing.
        if !incomplete
            && let Some(vol) = volume_of(&canon)
            && let Some(rel) = rel_in_volume(&canon, &vol)
        {
            online.push((vol.key, rel, vol.mount));
        }
        for db in found {
            if let Ok(c) = db.canonicalize()
                && seen.insert(c.clone())
            {
                dbs.push(c);
            }
        }
        progress(ScanProgress { phase: "discover", folders, dbs_found: dbs.len(), dbs_imported: 0, current: None });
    }
    report.dbs_found = dbs.len();

    let mut caches = Caches::default();
    let mut counts = Counts::default();
    let mut seen_sources: HashSet<(String, String)> = HashSet::new();
    let mut done = 0usize;
    let mut cancelled = cancel.load(Ordering::Relaxed);

    for db in &dbs {
        if cancelled || cancel.load(Ordering::Relaxed) {
            cancelled = true;
            break;
        }
        let Some(db_dir) = db.parent().and_then(Path::parent) else { continue };
        let label = db_dir.to_string_lossy().into_owned();
        progress(ScanProgress { phase: "import", folders, dbs_found: dbs.len(), dbs_imported: done, current: Some(label.clone()) });
        if cancel.load(Ordering::Relaxed) {
            cancelled = true;
            break;
        }
        done += 1;
        let (Some(vol), Some(stat)) = (volume_of(db_dir), stat_db(db)) else {
            report.unreadable.push(label);
            continue;
        };
        let Some(dir_rel) = rel_in_volume(db_dir, &vol) else {
            report.unreadable.push(label);
            continue;
        };
        seen_sources.insert((vol.key.clone(), dir_rel.clone()));

        if stat.is_busy(now) {
            report.busy.push(label);
            continue;
        }
        let previous: Option<PrevStat> = cat
            .conn
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .query_row(
                "SELECT db_mtime, db_size, wal_size, status FROM source_db WHERE volume_key = ?1 AND dir_rel = ?2",
                params![vol.key, dir_rel],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .optional()
            .unwrap_or(None);
        if let Some((m, s, w, status)) = previous
            && (status == "ok" || status == "empty")
            && m == stat.mtime
            && s == Some(stat.size)
            && w == Some(stat.wal_size)
        {
            report.unchanged += 1;
            continue;
        }

        let read = match open_snapshot_with(db, &stat, now) {
            Err(OpenError::Busy) => {
                report.busy.push(label);
                continue;
            }
            Err(OpenError::Failed(e)) => Err(e),
            Ok(snap) => read_photos(&snap.conn),
        };
        after_read(db);
        // Written while we read: the rows may be torn, try again next scan.
        if stat_db(db).as_ref() != Some(&stat) {
            report.busy.push(label);
            continue;
        }
        let result = match read {
            Ok((photos, truncated)) => {
                counts.truncated |= truncated;
                import_db(cat, geo, &mut caches, &Source { vol: &vol, db_dir, dir_rel: &dir_rel, stat: &stat }, photos, &mut counts)
            }
            Err(e) => Err(e),
        };
        match result {
            Ok(()) => report.imported += 1,
            Err(_) => {
                mark_unreadable(cat, &vol, &dir_rel, &stat);
                report.unreadable.push(label);
            }
        }
    }
    report.skipped_rows = counts.skipped_rows;
    report.truncated |= counts.truncated;

    // Databases that were there before, whose root is online now, but were not found.
    if !cancelled && !report.truncated {
        let conn = cat.conn.lock().unwrap_or_else(|e| e.into_inner());
        let known: Vec<(i64, String, String)> = conn
            .prepare("SELECT id, volume_key, dir_rel FROM source_db WHERE status != 'missing'")
            .and_then(|mut s| s.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?.collect())
            .unwrap_or_default();
        for (id, key, dir_rel) in known {
            let under_online_root =
                online.iter().any(|(k, root_rel, _)| *k == key && Path::new(&dir_rel).starts_with(root_rel));
            if under_online_root
                && !seen_sources.contains(&(key, dir_rel))
                && conn.execute("UPDATE source_db SET status = 'missing' WHERE id = ?1", [id]).is_ok()
            {
                report.missing += 1;
            }
        }
    }

    if !cancelled {
        report.files_missing = mark_missing_files(cat, &online, cancel);
    }
    let new_after = new_species_keys(cat);
    report.new_species = new_after.len();
    report.new_species_added = new_after.iter().filter(|k| !new_before.contains(*k)).count();

    report.photos = cat
        .conn
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .query_row("SELECT count(*) FROM sp_photo WHERE present = 1", [], |r| r.get::<_, i64>(0))
        .map(|n| n as usize)
        .unwrap_or(0);
    progress(ScanProgress { phase: "done", folders, dbs_found: dbs.len(), dbs_imported: done, current: None });
    report
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::stats::testutil::{SpRow, make_report_db};
    use crate::testutil::TempDir;
    use std::sync::atomic::AtomicBool;

    fn run(cat: &Catalog, roots: &[&Path]) -> ScanReport {
        let roots: Vec<PathBuf> = roots.iter().map(|p| p.to_path_buf()).collect();
        scan(cat, &Geo::empty(), &roots, &AtomicBool::new(false), &mut |_| {})
    }

    fn count(cat: &Catalog, sql: &str) -> i64 {
        cat.conn.lock().unwrap().query_row(sql, [], |r| r.get(0)).unwrap()
    }

    fn row(name: &'static str, path: &'static str, shot: &'static str) -> SpRow {
        let mut r = SpRow::new(name);
        r.current_path = Some(path);
        r.shot = Some(shot);
        r
    }

    #[test]
    fn imports_bird_box_and_debug_path() {
        let t = TempDir::new("bbox");
        let mut a = row("a1", "a1.NEF", "2026:10:26 08:00:01");
        a.bbox = Some("0.1,0.2,0.3,0.4,1024,682");
        let mut b = row("b1", "b1.NEF", "2026:10:26 08:00:02");
        b.bbox = Some("garbage");
        make_report_db(t.path(), &[a, b]);
        let cat = Catalog::open_test();
        run(&cat, &[t.path()]);
        let get = |stem: &str| -> (Option<String>, String) {
            cat.conn
                .lock()
                .unwrap()
                .query_row("SELECT bbox, yolo_rel FROM sp_photo WHERE stem = ?1", [stem], |r| Ok((r.get(0)?, r.get(1)?)))
                .unwrap()
        };
        let (bbox, yolo) = get("a1");
        assert_eq!(bbox.as_deref(), Some("0.1000,0.2000,0.3000,0.4000,1024,682"));
        assert!(yolo.ends_with(".superpicky/cache/yolo_debug/a1.jpg"), "{yolo}");
        assert_eq!(get("b1").0, None);
    }

    #[test]
    fn finds_nested_and_skips_hidden() {
        let t = TempDir::new("find");
        make_report_db(&t.path().join("a"), &[]);
        make_report_db(&t.path().join("a/b"), &[]);
        make_report_db(&t.path().join(".hidden"), &[]);
        make_report_db(&t.path().join("x.photoslibrary/y"), &[]);
        make_report_db(&t.path().join("z.app"), &[]);
        let Found { dbs: found, truncated, incomplete } = find_dbs(t.path(), &AtomicBool::new(false), &mut |_| {});
        assert!(!truncated && !incomplete);
        let names: Vec<String> = found
            .iter()
            .map(|p| p.strip_prefix(t.path()).unwrap().to_string_lossy().replace('\\', "/"))
            .collect();
        assert_eq!(names, vec!["a/.superpicky/report.db", "a/b/.superpicky/report.db"]);
    }

    #[test]
    fn depth_and_folder_limits() {
        let t = TempDir::new("limits");
        let mut deep = t.path().to_path_buf();
        for i in 1..=8 {
            deep.push(format!("d{i}"));
        }
        make_report_db(&deep, &[]);
        let found = find_dbs(t.path(), &AtomicBool::new(false), &mut |_| {}).dbs;
        assert_eq!(found.len(), 1, "depth 8 is searched");
        let deeper = deep.join("d9");
        make_report_db(&deeper, &[]);
        let found = find_dbs(t.path(), &AtomicBool::new(false), &mut |_| {}).dbs;
        assert_eq!(found.len(), 1, "depth 9 is not");

        let t2 = TempDir::new("limits2");
        for i in 0..10 {
            std::fs::create_dir_all(t2.path().join(format!("f{i}"))).unwrap();
        }
        let truncated = find_dbs_limited(t2.path(), &AtomicBool::new(false), &mut |_| {}, 8, 4).truncated;
        assert!(truncated);
        let truncated = find_dbs_limited(t2.path(), &AtomicBool::new(false), &mut |_| {}, 8, 11).truncated;
        assert!(!truncated);
    }

    #[test]
    fn imports_rows_with_class_and_geo() {
        let t = TempDir::new("import");
        let mut r = row("_Z9W1451", "Laughing Kookaburra/_Z9W1451.NEF", "2026:10:26 08:11:53");
        r.species_en = Some("Laughing Kookaburra");
        r.species_cn = Some("笑翠鸟");
        r.conf = Some(0.93);
        r.rating = 3;
        r.lat = Some(-33.8688);
        r.lon = Some(151.2093);
        make_report_db(t.path(), &[r, SpRow::new("nogps")]);

        let ref_path = Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/species_ref.sqlite");
        assert!(ref_path.is_file(), "bundled species_ref.sqlite is missing");
        let geo = Geo::load(&open_immutable(&ref_path).unwrap(), "main").unwrap();

        let cat = Catalog::open_test();
        let rep = scan(&cat, &geo, &[t.path().to_path_buf()], &AtomicBool::new(false), &mut |_| {});
        assert_eq!((rep.dbs_found, rep.imported, rep.photos), (1, 1, 2), "{rep:?}");

        let conn = cat.conn.lock().unwrap();
        let (cls, shot, path, country, region, en, conf): (Option<i64>, String, String, Option<String>, Option<String>, String, f64) = conn
            .query_row(
                "SELECT sp_class_id, shot_at, path_rel, country, region, sp_species_en, sp_conf FROM sp_photo WHERE stem='_Z9W1451'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?)),
            )
            .unwrap();
        assert_eq!(cls, Some(102));
        assert_eq!(shot, "2026-10-26T08:11:53");
        assert!(path.ends_with("/Laughing Kookaburra/_Z9W1451.NEF"), "{path}");
        assert_eq!((en.as_str(), conf), ("Laughing Kookaburra", 0.93));
        assert_eq!(country.as_deref(), Some("AU"));
        assert_eq!(region.as_deref(), Some("AU-NSW"));
        let (cls2, shot2, path2): (Option<i64>, Option<String>, String) = conn
            .query_row("SELECT sp_class_id, shot_at, path_rel FROM sp_photo WHERE stem='nogps'", [], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?))
            })
            .unwrap();
        assert_eq!((cls2, shot2), (None, None));
        assert!(path2.ends_with("/nogps"), "{path2}");
        let st: String = conn.query_row("SELECT status FROM source_db", [], |r| r.get(0)).unwrap();
        assert_eq!(st, "ok");
    }

    #[test]
    fn unchanged_db_is_skipped() {
        let t = TempDir::new("unchanged");
        make_report_db(t.path(), &[row("a", "a.NEF", "2026:01:01 01:00:00")]);
        let cat = Catalog::open_test();
        let first = run(&cat, &[t.path()]);
        assert_eq!((first.imported, first.unchanged), (1, 0));
        let second = run(&cat, &[t.path()]);
        assert_eq!((second.imported, second.unchanged, second.photos), (0, 1, 1));
    }

    #[test]
    fn skips_db_with_nonempty_wal() {
        let t = TempDir::new("wal");
        let db = make_report_db(t.path(), &[row("a", "a.NEF", "2026:01:01 01:00:00")]);
        let cat = Catalog::open_test();
        run(&cat, &[t.path()]);
        // SuperPicky is writing: a non-empty -wal next to the db.
        std::fs::write(db.with_file_name("report.db-wal"), b"pending").unwrap();
        make_report_db(&t.path().join("other"), &[row("n", "n.NEF", "2026:01:01 01:00:00")]);
        std::fs::write(t.path().join("other/.superpicky/report.db-wal"), b"pending").unwrap();
        // The WALs were just written: within the busy window.
        let rep = run(&cat, &[t.path()]);
        assert_eq!((rep.imported, rep.unchanged, rep.busy.len()), (0, 0, 2), "{rep:?}");
        assert!(rep.busy.iter().any(|b| b == &t.path().canonicalize().unwrap().to_string_lossy()));
        assert_eq!(count(&cat, "SELECT count(*) FROM sp_photo WHERE present=1"), 1);
    }

    fn snapshot(dir: &Path, out: &mut Vec<(PathBuf, std::time::SystemTime, u64)>) {
        for e in std::fs::read_dir(dir).unwrap().flatten() {
            let m = e.metadata().unwrap();
            if m.is_dir() {
                snapshot(&e.path(), out);
                // NTFS can defer updating a directory's mtime after recent child writes;
                // still record the directory path to catch created/removed entries, and
                // check exact mtime + size on every file.
                out.push((e.path(), std::time::UNIX_EPOCH, 0));
            } else {
                out.push((e.path(), m.modified().unwrap(), m.len()));
            }
        }
        out.sort();
    }

    #[test]
    fn immutable_open_leaves_shm_untouched() {
        let t = TempDir::new("shm");
        make_report_db(&t.path().join("del"), &[row("a", "a.NEF", "2026:01:01 01:00:00")]);
        let wal_db = make_report_db(&t.path().join("wal"), &[row("b", "b.NEF", "2026:01:01 01:00:00")]);
        {
            // A WAL-mode database closed cleanly, like SuperPicky leaves it.
            let c = Connection::open(&wal_db).unwrap();
            c.pragma_update(None, "journal_mode", "WAL").unwrap();
        }
        let mut before = Vec::new();
        snapshot(t.path(), &mut before);
        let cat = Catalog::open_test();
        let rep = run(&cat, &[t.path()]);
        assert_eq!((rep.imported, rep.photos), (2, 2), "{rep:?}");
        let mut after = Vec::new();
        snapshot(t.path(), &mut after);
        assert_eq!(before, after);
        assert!(after.iter().all(|(p, _, _)| !p.to_string_lossy().ends_with("-shm")));
    }

    fn listing(dir: &Path) -> Vec<(PathBuf, std::time::SystemTime, u64)> {
        let mut v = Vec::new();
        snapshot(dir, &mut v);
        v
    }

    #[test]
    fn reads_stale_wal_via_copy() {
        let t = TempDir::new("stale-wal");
        let db = make_report_db(t.path(), &[row("a", "a.NEF", "2026:01:01 01:00:00")]);
        // WAL-only rows: a second connection keeps the WAL from being checkpointed away.
        let keep = Connection::open(&db).unwrap();
        keep.pragma_update(None, "journal_mode", "WAL").unwrap();
        keep.pragma_update(None, "wal_autocheckpoint", 0).unwrap();
        keep.execute(
            "INSERT INTO photos(filename, current_path, has_bird, date_time_original) VALUES ('walonly', 'walonly.NEF', 1, '2026:01:01 02:00:00')",
            [],
        )
        .unwrap();
        // Freeze the files as SuperPicky would leave them after a crash: db + non-empty wal.
        let frozen = TempDir::new("stale-wal-frozen");
        let folder = frozen.path().join("lib");
        std::fs::create_dir_all(folder.join(".superpicky")).unwrap();
        for suffix in ["", "-wal"] {
            std::fs::copy(
                t.path().join(format!(".superpicky/report.db{suffix}")),
                folder.join(format!(".superpicky/report.db{suffix}")),
            )
            .unwrap();
        }
        drop(keep);
        let wal = folder.join(".superpicky/report.db-wal");
        assert!(std::fs::metadata(&wal).unwrap().len() > 0);
        let old = std::time::SystemTime::now() - Duration::from_secs(3600);
        std::fs::File::options().write(true).open(&wal).unwrap().set_modified(old).unwrap();

        let before = listing(&folder);
        let cat = Catalog::open_test();
        let roots = vec![folder.clone()];
        let rep = scan_at(&cat, &Geo::empty(), &roots, &AtomicBool::new(false), &mut |_| {}, std::time::SystemTime::now(), &mut |_| {});
        assert_eq!((rep.imported, rep.busy.len(), rep.photos), (1, 0, 2), "{rep:?}");
        assert_eq!(count(&cat, "SELECT count(*) FROM sp_photo WHERE stem='walonly'"), 1);
        assert_eq!(before, listing(&folder), "originals untouched, no new files");
        // Same files again: unchanged.
        let rep = scan_at(&cat, &Geo::empty(), &roots, &AtomicBool::new(false), &mut |_| {}, std::time::SystemTime::now(), &mut |_| {});
        assert_eq!((rep.imported, rep.unchanged), (0, 1));
        // A fresh wal is busy even with the same bytes.
        let now_old = old;
        let rep = scan_at(&cat, &Geo::empty(), &roots, &AtomicBool::new(false), &mut |_| {}, now_old, &mut |_| {});
        assert_eq!(rep.busy.len(), 1);
    }

    #[test]
    fn db_changed_while_reading_is_busy() {
        let t = TempDir::new("torn");
        make_report_db(t.path(), &[row("a", "a.NEF", "2026:01:01 01:00:00")]);
        let cat = Catalog::open_test();
        let dir = t.path().to_path_buf();
        let roots = vec![dir.clone()];
        let rep = scan_at(&cat, &Geo::empty(), &roots, &AtomicBool::new(false), &mut |_| {}, std::time::SystemTime::now(), &mut |_| {
            make_report_db(&dir, &[row("a", "a.NEF", "2026:01:01 01:00:00"), row("b", "b.NEF", "2026:01:01 01:00:01")]);
        });
        assert_eq!((rep.imported, rep.busy.len(), rep.photos), (0, 1, 0), "{rep:?}");
        // Quiet again: imported normally.
        let rep = run(&cat, &[t.path()]);
        assert_eq!((rep.imported, rep.photos), (1, 2));
    }

    #[test]
    fn journal_file_means_busy() {
        let t = TempDir::new("journal");
        let db = make_report_db(t.path(), &[row("a", "a.NEF", "2026:01:01 01:00:00")]);
        std::fs::write(db.with_file_name("report.db-journal"), b"hot").unwrap();
        let cat = Catalog::open_test();
        let rep = run(&cat, &[t.path()]);
        assert_eq!((rep.imported, rep.busy.len()), (0, 1), "{rep:?}");
    }

    #[test]
    fn stat_change_detection() {
        let a = Stat { mtime: Some(1), size: 2, wal_size: 0, wal_mtime: None, journal_size: 0 };
        let b = Stat { wal_size: 5, wal_mtime: Some(UNIX_EPOCH), ..Stat { mtime: Some(1), size: 2, wal_size: 0, wal_mtime: None, journal_size: 0 } };
        assert_ne!(a, b);
    }

    #[cfg(unix)]
    #[test]
    fn unreadable_folder_prevents_missing() {
        use std::os::unix::fs::PermissionsExt;
        let t = TempDir::new("perm");
        make_report_db(&t.path().join("sub/deep"), &[row("a", "a.NEF", "2026:01:01 01:00:00")]);
        let cat = Catalog::open_test();
        run(&cat, &[t.path()]);
        let sub = t.path().join("sub");
        std::fs::set_permissions(&sub, std::fs::Permissions::from_mode(0o000)).unwrap();
        if std::fs::read_dir(&sub).is_ok() {
            // Running as root: permissions do not apply.
            std::fs::set_permissions(&sub, std::fs::Permissions::from_mode(0o755)).unwrap();
            return;
        }
        let found = find_dbs(t.path(), &AtomicBool::new(false), &mut |_| {});
        assert!(found.incomplete);
        let rep = run(&cat, &[t.path()]);
        std::fs::set_permissions(&sub, std::fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(rep.missing, 0, "{rep:?}");
        assert_eq!(count(&cat, "SELECT count(*) FROM source_db WHERE status='ok'"), 1);
    }

    #[test]
    fn takeover_moves_reassign() {
        let conf = |cat: &Catalog, key: &str| -> Option<(i64, String)> {
            cat.conn
                .lock()
                .unwrap()
                .query_row("SELECT target_class_id, sp_key FROM photo_reassign WHERE photo_key = ?1", [key], |r| Ok((r.get(0)?, r.get(1)?)))
                .optional()
                .unwrap()
        };
        let key_of = |cat: &Catalog| -> String {
            cat.conn.lock().unwrap().query_row("SELECT photo_key FROM sp_photo WHERE stem='p1'", [], |r| r.get(0)).unwrap()
        };
        let t = TempDir::new("takeover");
        make_report_db(&t.path().join("a"), &[row("p1", "b/p1.NEF", "2026:01:01 01:00:00")]);
        let cat = Catalog::open_test();
        run(&cat, &[t.path()]);
        let parent_key = key_of(&cat);
        cat.conn
            .lock()
            .unwrap()
            .execute("INSERT INTO photo_reassign VALUES (?1, '102', 101, '2026-01-02T00:00:00')", [&parent_key])
            .unwrap();
        // A child database now covers the same file.
        make_report_db(&t.path().join("a/b"), &[row("p1", "p1.NEF", "2026:01:01 01:00:00")]);
        run(&cat, &[t.path()]);
        let child_key = key_of(&cat);
        assert_ne!(parent_key, child_key);
        assert_eq!(conf(&cat, &child_key), Some((101, "102".to_string())));
        assert_eq!(conf(&cat, &parent_key), None);
        assert_eq!(count(&cat, "SELECT count(*) FROM photo_reassign"), 1);

        // Same database, same path, different shot time: the key changes, the decision follows.
        make_report_db(&t.path().join("a/b"), &[row("p1", "p1.NEF", "2026:01:01 01:00:09")]);
        let db = t.path().join("a/b/.superpicky/report.db");
        let later = std::time::SystemTime::now() + Duration::from_secs(5);
        std::fs::File::options().write(true).open(&db).unwrap().set_modified(later).unwrap();
        run(&cat, &[t.path()]);
        let new_key = key_of(&cat);
        assert_ne!(new_key, child_key);
        assert_eq!(conf(&cat, &new_key), Some((101, "102".to_string())));
        assert_eq!(count(&cat, "SELECT count(*) FROM photo_reassign"), 1);
    }

    #[test]
    fn moved_photo_updates_path() {
        let t = TempDir::new("moved");
        make_report_db(t.path(), &[row("p", "unsorted/p.NEF", "2026:01:01 01:00:00")]);
        let cat = Catalog::open_test();
        run(&cat, &[t.path()]);
        let key1: String = cat.conn.lock().unwrap().query_row("SELECT photo_key FROM sp_photo", [], |r| r.get(0)).unwrap();
        make_report_db(t.path(), &[row("p", "Kookaburra/3star_good/p.NEF", "2026:01:01 01:00:00")]);
        let rep = run(&cat, &[t.path()]);
        assert_eq!(rep.imported, 1);
        assert_eq!(count(&cat, "SELECT count(*) FROM sp_photo"), 1);
        let (key2, path): (String, String) = cat
            .conn
            .lock()
            .unwrap()
            .query_row("SELECT photo_key, path_rel FROM sp_photo", [], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap();
        assert_eq!(key1, key2);
        assert!(path.ends_with("/Kookaburra/3star_good/p.NEF"), "{path}");
    }

    #[test]
    fn removed_row_marks_not_present() {
        let t = TempDir::new("removed");
        make_report_db(
            t.path(),
            &[row("a", "a.NEF", "2026:01:01 01:00:00"), row("b", "b.NEF", "2026:01:01 01:00:01")],
        );
        let cat = Catalog::open_test();
        run(&cat, &[t.path()]);
        make_report_db(t.path(), &[row("a", "a.NEF", "2026:01:01 01:00:00")]);
        let rep = run(&cat, &[t.path()]);
        assert_eq!(rep.photos, 1);
        assert_eq!(count(&cat, "SELECT count(*) FROM sp_photo WHERE present=0 AND stem='b'"), 1);
        assert_eq!(count(&cat, "SELECT row_count FROM source_db"), 1);
    }

    fn owner_dir(cat: &Catalog) -> String {
        cat.conn
            .lock()
            .unwrap()
            .query_row(
                "SELECT sd.dir_rel FROM sp_photo sp JOIN source_db sd ON sd.id = sp.source_db_id WHERE sp.stem='p1'",
                [],
                |r| r.get(0),
            )
            .unwrap()
    }

    #[test]
    fn nested_db_nearest_wins() {
        for outer_first in [true, false] {
            let t = TempDir::new("nested");
            make_report_db(&t.path().join("a"), &[row("p1", "b/p1.NEF", "2026:01:01 01:00:00")]);
            make_report_db(&t.path().join("a/b"), &[row("p1", "p1.NEF", "2026:01:01 01:00:00")]);
            let cat = Catalog::open_test();
            let (a, ab) = (t.path().join("a"), t.path().join("a/b"));
            if outer_first {
                // Only the outer db is known first; the nearer one then takes over.
                std::fs::rename(ab.join(".superpicky"), t.path().join("hold")).unwrap();
                run(&cat, &[&a]);
                std::fs::rename(t.path().join("hold"), ab.join(".superpicky")).unwrap();
            } else {
                run(&cat, &[&ab]);
            }
            run(&cat, &[&a]);
            assert_eq!(count(&cat, "SELECT count(*) FROM sp_photo"), 1);
            assert!(owner_dir(&cat).ends_with("a/b"), "outer_first={outer_first}");
        }
    }

    #[test]
    fn overlapping_roots_no_double_count() {
        let t = TempDir::new("overlap");
        make_report_db(&t.path().join("a"), &[row("p1", "p1.NEF", "2026:01:01 01:00:00")]);
        let cat = Catalog::open_test();
        let rep = run(&cat, &[t.path(), &t.path().join("a")]);
        assert_eq!((rep.dbs_found, rep.imported, rep.photos), (1, 1, 1), "{rep:?}");
    }

    #[test]
    fn offline_root_keeps_sources() {
        let t = TempDir::new("offline");
        let root = t.path().join("vol");
        make_report_db(&root, &[row("p1", "p1.NEF", "2026:01:01 01:00:00")]);
        let cat = Catalog::open_test();
        run(&cat, &[&root]);
        std::fs::rename(&root, t.path().join("gone")).unwrap();
        let rep = run(&cat, &[&root]);
        assert_eq!(rep.offline_roots, vec![root.to_string_lossy().into_owned()]);
        assert_eq!((rep.missing, rep.dbs_found), (0, 0));
        assert_eq!(count(&cat, "SELECT count(*) FROM source_db WHERE status='ok'"), 1);
    }

    fn add_root(cat: &Catalog, path: &str, key: Option<&str>) {
        cat.conn
            .lock()
            .unwrap()
            .execute("INSERT INTO root(path, added_at, volume_key) VALUES (?1, 'x', ?2)", params![path, key])
            .unwrap();
    }

    fn stored_key(cat: &Catalog, path: &str) -> Option<String> {
        cat.conn.lock().unwrap().query_row("SELECT volume_key FROM root WHERE path=?1", [path], |r| r.get(0)).unwrap()
    }

    #[test]
    fn fallback_key_root_is_skipped() {
        let cat = Catalog::open_test();
        add_root(&cat, "/r1", Some("uuid:A"));
        assert!(!reconcile_root_key(&cat, &[Path::new("/r1")], "path:/Volumes/X"));
        assert_eq!(stored_key(&cat, "/r1").as_deref(), Some("uuid:A"));
        // the same real key, or a different real key, keeps scanning without overwriting
        assert!(reconcile_root_key(&cat, &[Path::new("/r1")], "uuid:A"));
        assert!(reconcile_root_key(&cat, &[Path::new("/r1")], "uuid:B"));
        assert_eq!(stored_key(&cat, "/r1").as_deref(), Some("uuid:A"));
        // NULL or `path:` stored keys are upgraded
        add_root(&cat, "/r2", None);
        assert!(reconcile_root_key(&cat, &[Path::new("/r2")], "path:/m"));
        assert_eq!(stored_key(&cat, "/r2").as_deref(), Some("path:/m"));
        assert!(reconcile_root_key(&cat, &[Path::new("/r2")], "uuid:C"));
        assert_eq!(stored_key(&cat, "/r2").as_deref(), Some("uuid:C"));
    }

    #[test]
    fn removed_db_marked_missing() {
        let t = TempDir::new("missing");
        make_report_db(&t.path().join("a"), &[row("p1", "p1.NEF", "2026:01:01 01:00:00")]);
        make_report_db(&t.path().join("b"), &[row("p2", "p2.NEF", "2026:01:01 01:00:00")]);
        let cat = Catalog::open_test();
        run(&cat, &[t.path()]);
        std::fs::remove_dir_all(t.path().join("a/.superpicky")).unwrap();
        let rep = run(&cat, &[t.path()]);
        assert_eq!((rep.missing, rep.unchanged), (1, 1), "{rep:?}");
        assert_eq!(count(&cat, "SELECT count(*) FROM source_db WHERE status='missing'"), 1);
    }

    #[test]
    fn unreadable_db_reported() {
        let t = TempDir::new("garbage");
        let bad = t.path().join("bad/.superpicky");
        std::fs::create_dir_all(&bad).unwrap();
        std::fs::write(bad.join("report.db"), vec![0xABu8; 4096]).unwrap();
        make_report_db(&t.path().join("good"), &[row("p1", "p1.NEF", "2026:01:01 01:00:00")]);
        let cat = Catalog::open_test();
        let rep = run(&cat, &[t.path()]);
        assert_eq!(rep.unreadable.len(), 1, "{rep:?}");
        assert!(rep.unreadable[0].replace('\\', "/").ends_with("/bad"));
        assert_eq!((rep.imported, rep.photos), (1, 1));
    }

    #[test]
    fn scan_never_touches_decisions() {
        let t = TempDir::new("confirm");
        make_report_db(
            t.path(),
            &[row("p1", "p1.NEF", "2026:01:01 01:00:00"), row("p2", "p2.NEF", "2026:01:01 01:00:02")],
        );
        let cat = Catalog::open_test();
        run(&cat, &[t.path()]);
        let key: String =
            cat.conn.lock().unwrap().query_row("SELECT photo_key FROM sp_photo WHERE stem='p1'", [], |r| r.get(0)).unwrap();
        {
            let conn = cat.conn.lock().unwrap();
            conn.execute("INSERT INTO photo_reassign VALUES (?1, '102', 101, '2026-01-02T00:00:00')", [&key]).unwrap();
            conn.execute("INSERT INTO photo_reassign VALUES ('orphan|k||', '102', 101, '2026-01-02T00:00:00')", []).unwrap();
            conn.execute("INSERT INTO species_decision VALUES ('101', 'accepted', '2026-01-02T00:00:00')", []).unwrap();
            conn.execute("INSERT INTO species_decision VALUES ('unmatched:x', 'rejected', '2026-01-02T00:00:00')", []).unwrap();
            conn.execute("INSERT INTO record_override VALUES (101, '2026-01-01', '/', 'excluded', NULL, '2026-01-02T00:00:00')", [])
                .unwrap();
        }
        let dump = |cat: &Catalog| -> String {
            let conn = cat.conn.lock().unwrap();
            let mut out = Vec::new();
            for sql in [
                "SELECT photo_key || '|' || sp_key || '|' || target_class_id || '|' || decided_at FROM photo_reassign ORDER BY 1",
                "SELECT sp_key || '|' || decision || '|' || decided_at FROM species_decision ORDER BY 1",
                "SELECT class_id || '|' || day || '|' || place || '|' || action || '|' || decided_at FROM record_override ORDER BY 1",
            ] {
                let mut st = conn.prepare(sql).unwrap();
                out.extend(st.query_map([], |r| r.get::<_, String>(0)).unwrap().flatten());
            }
            out.join("\n")
        };
        let before = dump(&cat);
        // Changed rows, removed rows, a moved photo, then a vanished db (key-changing
        // takeovers re-key on purpose: see `takeover_moves_reassign`).
        make_report_db(t.path(), &[row("p1", "x/p1.NEF", "2026:01:01 01:00:00")]);
        run(&cat, &[t.path()]);
        std::fs::remove_dir_all(t.path().join(".superpicky")).unwrap();
        run(&cat, &[t.path()]);
        assert_eq!(before, dump(&cat));
        assert_eq!(count(&cat, "SELECT count(*) FROM photo_reassign"), 2);
    }

    #[test]
    fn report_counts_new_species_added() {
        let mut a = SpRow::new("a1");
        (a.current_path, a.species_en, a.conf, a.shot) =
            (Some("a1.NEF"), Some("Crescent Honeyeater"), Some(0.9), Some("2026:10:26 08:00:01"));
        let mut b = SpRow::new("b1");
        (b.current_path, b.species_en, b.conf, b.shot) =
            (Some("b1.NEF"), Some("Laughing Kookaburra"), Some(0.9), Some("2026:10:26 09:00:01"));
        let mut c = SpRow::new("c1");
        (c.current_path, c.species_en, c.conf, c.shot) =
            (Some("c1.NEF"), Some("Mystery Warbler"), Some(0.9), Some("2026:10:26 10:00:01"));
        let t = TempDir::new("newsp");
        make_report_db(&t.path().join("day1"), &[a, b, c]);
        let cat = Catalog::open_test();
        let rep = run(&cat, &[t.path()]);
        assert_eq!((rep.new_species, rep.new_species_added), (3, 3), "{rep:?}");
        crate::stats::confirm::decide_species(&cat, "101", &crate::stats::confirm::SpeciesDecision::Accept).unwrap();
        let mut d = SpRow::new("d1");
        (d.current_path, d.species_en, d.conf, d.shot) =
            (Some("d1.NEF"), Some("Superb Fairy-wren"), Some(0.9), Some("2026:10:27 08:00:01"));
        make_report_db(&t.path().join("day2"), &[d]);
        let rep = run(&cat, &[t.path()]);
        assert_eq!((rep.new_species, rep.new_species_added), (3, 1), "{rep:?}");
        let rep = run(&cat, &[t.path()]);
        assert_eq!((rep.new_species, rep.new_species_added), (3, 0), "{rep:?}");
    }

    #[test]
    fn cancel_stops_early() {
        let t = TempDir::new("cancel");
        for d in ["a", "b", "c"] {
            make_report_db(&t.path().join(d), &[row("p", "p.NEF", "2026:01:01 01:00:00")]);
        }
        let cat = Catalog::open_test();
        let cancel = AtomicBool::new(false);
        let rep = scan(&cat, &Geo::empty(), &[t.path().to_path_buf()], &cancel, &mut |p| {
            if p.phase == "import" && p.dbs_imported >= 1 {
                cancel.store(true, Ordering::Relaxed);
            }
        });
        assert_eq!((rep.dbs_found, rep.imported), (3, 1), "{rep:?}");
        assert_eq!(rep.missing, 0);
    }

    /// Needs the real library; run by hand: `cargo test -p birdsville --lib real_library_smoke -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn real_library_smoke() {
        let root = PathBuf::from("/Volumes/990PRO4TB/2026");
        let tmp = TempDir::new("smoke");
        let ref_path = Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/species_ref.sqlite");
        let cat = Catalog::open(&tmp.path().join("birdstats.sqlite"), &ref_path).unwrap();
        let geo = Geo::load(&open_immutable(&ref_path).unwrap(), "main").unwrap();
        fn sp_files(dir: &Path, out: &mut Vec<(PathBuf, std::time::SystemTime, u64)>) {
            let Ok(rd) = std::fs::read_dir(dir) else { return };
            for e in rd.flatten() {
                let Ok(m) = e.metadata() else { continue };
                if m.is_dir() {
                    if !e.file_name().to_string_lossy().ends_with(".NEF") {
                        sp_files(&e.path(), out);
                    }
                } else if e.path().parent().is_some_and(|p| p.ends_with(".superpicky")) {
                    out.push((e.path(), m.modified().unwrap(), m.len()));
                }
            }
            out.sort();
        }
        let mut before = Vec::new();
        sp_files(&root, &mut before);
        let t0 = std::time::Instant::now();
        let rep = scan(&cat, &geo, std::slice::from_ref(&root), &AtomicBool::new(false), &mut |_| {});
        let mut after = Vec::new();
        sp_files(&root, &mut after);
        assert_eq!(before, after, "originals' .superpicky files changed");
        eprintln!("{} .superpicky files unchanged", after.len());
        eprintln!("{rep:?} in {:?}", t0.elapsed());
        let conn = cat.conn.lock().unwrap();
        let classified: i64 =
            conn.query_row("SELECT count(*) FROM sp_photo WHERE sp_class_id IS NOT NULL", [], |r| r.get(0)).unwrap();
        let geocoded: i64 = conn.query_row("SELECT count(*) FROM sp_photo WHERE country IS NOT NULL", [], |r| r.get(0)).unwrap();
        eprintln!("classified={classified} geocoded={geocoded}");
    }
}
