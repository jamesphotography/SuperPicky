//! SQLite storage and reader for Birdsville's `.birdsville/aesthetics.db`.
//!
//! Stores per-folder Q-ReAlign aesthetics (IAA) and quality (IQA) scores plus
//! raw 5-level probabilities, keyed by content hash + model + prompt version.
//! Uses `journal_mode = DELETE` so databases on SMB/NAS shares stay safe.

use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::Duration;

use rusqlite::{Connection, OpenFlags, params};
use serde::{Deserialize, Serialize};
use xxhash_rust::xxh3::Xxh3;

pub const DB_DIR: &str = ".birdsville";
pub const DB_FILE: &str = "aesthetics.db";
pub const SCHEMA_VERSION: &str = "1";
pub const PROMPT_VER: i32 = 1;
pub const DEFAULT_MODEL_ID: &str = "Q-ReAlign-Pro-9B-bf16";

const MAX_ANCESTOR_HOPS: usize = 5;
const HASH_CHUNK_BYTES: usize = 64 * 1024;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AestheticsRecord {
    pub iaa_score: f64,
    pub iqa_score: f64,
    pub iaa_probs: [f64; 5],
    pub iqa_probs: [f64; 5],
    pub model_id: String,
    pub prompt_ver: i32,
    pub scored_at: i64,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct AestheticsFolder {
    pub db_path: String,
    pub status: Option<String>,
    pub matched: usize,
    /// Aligned 1-to-1 with the folder's entries.
    pub records: Vec<Option<AestheticsRecord>>,
    /// Score databases that exist but could not be read (corrupt, locked, other schema).
    pub unreadable: Vec<String>,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FolderAestheticsStatus {
    pub has_db: bool,
    pub status: Option<String>,
    pub scored_count: usize,
    pub total_count: usize,
    pub model_id: Option<String>,
}

#[derive(Clone, Debug)]
pub struct ScoreWrite {
    pub content_hash: String,
    pub model_id: String,
    pub prompt_ver: i32,
    pub filename: String,
    pub file_size: u64,
    pub iaa_score: f64,
    pub iqa_score: f64,
    pub iaa_probs: [f64; 5],
    pub iqa_probs: [f64; 5],
    pub scored_at: i64,
}

pub fn db_path_for(dir: &Path) -> PathBuf {
    dir.join(DB_DIR).join(DB_FILE)
}

/// Walks up from `dir` (at most `MAX_ANCESTOR_HOPS` levels) looking for `.birdsville/aesthetics.db`.
pub fn find_db(dir: &Path) -> Option<PathBuf> {
    let mut cur = dir;
    for _ in 0..=MAX_ANCESTOR_HOPS {
        let candidate = db_path_for(cur);
        if candidate.is_file() {
            return Some(candidate);
        }
        match cur.parent() {
            Some(p) if p != cur => cur = p,
            _ => break,
        }
    }
    None
}

/// Computes a fast 64-bit xxh3 fingerprint over `(file_size_le || head 64 KB || tail 64 KB)`.
pub fn content_hash(path: &Path) -> std::io::Result<(String, u64)> {
    let mut file = File::open(path)?;
    let size = file.metadata()?.len();
    let mut hasher = Xxh3::new();
    hasher.update(&size.to_le_bytes());

    let mut buf = vec![0u8; HASH_CHUNK_BYTES];
    if size <= (HASH_CHUNK_BYTES as u64) * 2 {
        loop {
            let n = file.read(&mut buf)?;
            if n == 0 {
                break;
            }
            hasher.update(&buf[..n]);
        }
    } else {
        file.read_exact(&mut buf)?;
        hasher.update(&buf);
        file.seek(SeekFrom::Start(size - HASH_CHUNK_BYTES as u64))?;
        file.read_exact(&mut buf)?;
        hasher.update(&buf);
    }

    Ok((format!("{:016x}", hasher.digest()), size))
}

pub fn open_or_init_db(dir: &Path) -> Result<Connection, String> {
    let db_dir = dir.join(DB_DIR);
    fs::create_dir_all(&db_dir).map_err(|e| format!("create {}: {e}", db_dir.display()))?;
    let db_path = db_dir.join(DB_FILE);
    let conn = Connection::open(&db_path).map_err(|e| format!("open {}: {e}", db_path.display()))?;
    conn.execute_batch(
        "PRAGMA journal_mode = DELETE;
         PRAGMA synchronous = NORMAL;
         PRAGMA busy_timeout = 5000;
         CREATE TABLE IF NOT EXISTS scores (
             content_hash TEXT NOT NULL,
             model_id     TEXT NOT NULL,
             prompt_ver   INTEGER NOT NULL,
             filename     TEXT NOT NULL,
             file_size    INTEGER NOT NULL,
             iaa_score    REAL NOT NULL,
             iqa_score    REAL NOT NULL,
             iaa_probs    TEXT NOT NULL,
             iqa_probs    TEXT NOT NULL,
             scored_at    INTEGER NOT NULL,
             PRIMARY KEY (content_hash, model_id, prompt_ver)
         );
         CREATE INDEX IF NOT EXISTS idx_scores_filename ON scores(filename);
         CREATE TABLE IF NOT EXISTS meta (
             key   TEXT PRIMARY KEY,
             value TEXT NOT NULL
         );
         INSERT OR IGNORE INTO meta (key, value) VALUES ('schema_version', '1');",
    )
    .map_err(|e| format!("init {}: {e}", db_path.display()))?;
    Ok(conn)
}

pub fn upsert_score(conn: &Connection, row: &ScoreWrite) -> Result<(), String> {
    let iaa_probs = serde_json::to_string(&row.iaa_probs).map_err(|e| e.to_string())?;
    let iqa_probs = serde_json::to_string(&row.iqa_probs).map_err(|e| e.to_string())?;
    conn.execute(
        "INSERT INTO scores (
             content_hash, model_id, prompt_ver, filename, file_size,
             iaa_score, iqa_score, iaa_probs, iqa_probs, scored_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
         ON CONFLICT(content_hash, model_id, prompt_ver) DO UPDATE SET
             filename = excluded.filename,
             file_size = excluded.file_size,
             iaa_score = excluded.iaa_score,
             iqa_score = excluded.iqa_score,
             iaa_probs = excluded.iaa_probs,
             iqa_probs = excluded.iqa_probs,
             scored_at = excluded.scored_at",
        params![
            row.content_hash,
            row.model_id,
            row.prompt_ver,
            row.filename,
            row.file_size as i64,
            row.iaa_score,
            row.iqa_score,
            iaa_probs,
            iqa_probs,
            row.scored_at,
        ],
    )
    .map(|_| ())
    .map_err(|e| e.to_string())
}

pub fn update_filename(
    conn: &Connection,
    content_hash: &str,
    model_id: &str,
    prompt_ver: i32,
    filename: &str,
) -> Result<(), String> {
    conn.execute(
        "UPDATE scores SET filename = ?4
         WHERE content_hash = ?1 AND model_id = ?2 AND prompt_ver = ?3",
        params![content_hash, model_id, prompt_ver, filename],
    )
    .map(|_| ())
    .map_err(|e| e.to_string())
}

pub fn read_existing_hashes(
    conn: &Connection,
    model_id: &str,
    prompt_ver: i32,
) -> Result<HashMap<String, String>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT content_hash, filename FROM scores
             WHERE model_id = ?1 AND prompt_ver = ?2",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![model_id, prompt_ver], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
        })
        .map_err(|e| e.to_string())?;
    let mut out = HashMap::new();
    for item in rows {
        let (h, f) = item.map_err(|e| e.to_string())?;
        out.insert(h, f);
    }
    Ok(out)
}

pub fn write_meta(
    conn: &Connection,
    model_id: &str,
    status: &str,
    scored_count: usize,
    total_count: usize,
    updated_at: i64,
) -> Result<(), String> {
    let pairs = [
        ("schema_version", SCHEMA_VERSION.to_string()),
        ("model_id", model_id.to_string()),
        ("status", status.to_string()),
        ("scored_count", scored_count.to_string()),
        ("total_count", total_count.to_string()),
        ("updated_at", updated_at.to_string()),
    ];
    let mut stmt = conn
        .prepare("INSERT OR REPLACE INTO meta (key, value) VALUES (?1, ?2)")
        .map_err(|e| e.to_string())?;
    for (k, v) in pairs {
        stmt.execute(params![k, v]).map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn open_ro(db_path: &Path) -> Option<Connection> {
    let flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let conn = Connection::open_with_flags(db_path, flags).ok()?;
    let _ = conn.busy_timeout(Duration::from_millis(1500));
    Some(conn)
}

fn read_meta_map(conn: &Connection) -> HashMap<String, String> {
    let mut out = HashMap::new();
    let Ok(mut stmt) = conn.prepare("SELECT key, value FROM meta") else {
        return out;
    };
    let Ok(rows) = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))) else {
        return out;
    };
    for item in rows.flatten() {
        out.insert(item.0, item.1);
    }
    out
}

/// Fast badge check for `folders.rs`: `"done"`, `"partial"`, or `None`.
pub fn read_badge_status(db_path: &Path) -> Option<String> {
    let conn = open_ro(db_path)?;
    if let Ok(status) = conn.query_row(
        "SELECT value FROM meta WHERE key = 'status'",
        [],
        |r| r.get::<_, String>(0),
    ) && (status == "done" || status == "partial")
    {
        return Some(status);
    }
    let count: i64 = conn
        .query_row("SELECT COUNT(*) FROM scores", [], |r| r.get(0))
        .unwrap_or(0);
    if count > 0 {
        Some("done".to_string())
    } else {
        None
    }
}

pub fn folder_status(dir: &Path) -> FolderAestheticsStatus {
    let db_path = db_path_for(dir);
    if !db_path.is_file() {
        return FolderAestheticsStatus {
            has_db: false,
            status: None,
            scored_count: 0,
            total_count: 0,
            model_id: None,
        };
    }
    let Some(conn) = open_ro(&db_path) else {
        return FolderAestheticsStatus {
            has_db: true,
            status: None,
            scored_count: 0,
            total_count: 0,
            model_id: None,
        };
    };
    let meta = read_meta_map(&conn);
    let score_rows: usize = conn
        .query_row("SELECT COUNT(*) FROM scores", [], |r| r.get::<_, i64>(0))
        .map(|n| n.max(0) as usize)
        .unwrap_or(0);
    let scored_count = meta
        .get("scored_count")
        .and_then(|v| v.parse::<usize>().ok())
        .unwrap_or(score_rows);
    let total_count = meta
        .get("total_count")
        .and_then(|v| v.parse::<usize>().ok())
        .unwrap_or(scored_count);
    let status = meta
        .get("status")
        .filter(|s| *s == "done" || *s == "partial")
        .cloned()
        .or_else(|| (score_rows > 0).then(|| "done".to_string()));
    let model_id = meta.get("model_id").filter(|s| !s.trim().is_empty()).cloned();

    FolderAestheticsStatus {
        has_db: true,
        status,
        scored_count,
        total_count,
        model_id,
    }
}

fn filename_key(rel: &str) -> String {
    rel.rsplit(['/', '\\'])
        .next()
        .unwrap_or(rel)
        .to_ascii_lowercase()
}

fn stem_key(rel: &str) -> String {
    let file = rel.rsplit(['/', '\\']).next().unwrap_or(rel);
    let stem = match file.rfind('.') {
        Some(dot) if dot > 0 => &file[..dot],
        _ => file,
    };
    stem.to_ascii_lowercase()
}

struct LoadedDb {
    status: Option<String>,
    by_name: HashMap<String, AestheticsRecord>,
    by_stem: HashMap<String, AestheticsRecord>,
}

fn insert_if_newer(map: &mut HashMap<String, AestheticsRecord>, key: String, rec: &AestheticsRecord) {
    match map.get(&key) {
        Some(prev) if prev.scored_at > rec.scored_at => {}
        _ => {
            map.insert(key, rec.clone());
        }
    }
}

fn load_from_db(db_path: &Path) -> Option<LoadedDb> {
    let conn = open_ro(db_path)?;
    let status = read_meta_map(&conn)
        .get("status")
        .filter(|s| *s == "done" || *s == "partial")
        .cloned();
    let mut stmt = conn
        .prepare(
            "SELECT filename, iaa_score, iqa_score, iaa_probs, iqa_probs, model_id, prompt_ver, scored_at
             FROM scores",
        )
        .ok()?;
    let rows = stmt
        .query_map([], |r| {
            let filename: String = r.get(0)?;
            let iaa_score: f64 = r.get(1)?;
            let iqa_score: f64 = r.get(2)?;
            let iaa_probs_raw: String = r.get(3)?;
            let iqa_probs_raw: String = r.get(4)?;
            let model_id: String = r.get(5)?;
            let prompt_ver: i32 = r.get(6)?;
            let scored_at: i64 = r.get(7)?;
            let iaa_probs = serde_json::from_str::<[f64; 5]>(&iaa_probs_raw).unwrap_or([0.0; 5]);
            let iqa_probs = serde_json::from_str::<[f64; 5]>(&iqa_probs_raw).unwrap_or([0.0; 5]);
            Ok((
                filename,
                AestheticsRecord {
                    iaa_score,
                    iqa_score,
                    iaa_probs,
                    iqa_probs,
                    model_id,
                    prompt_ver,
                    scored_at,
                },
            ))
        })
        .ok()?;

    let mut by_name = HashMap::new();
    let mut by_stem = HashMap::new();
    for item in rows.flatten() {
        let (filename, rec) = item;
        insert_if_newer(&mut by_name, filename_key(&filename), &rec);
        insert_if_newer(&mut by_stem, stem_key(&filename), &rec);
    }
    Some(LoadedDb { status, by_name, by_stem })
}

pub fn load_for_folder(root: &Path, rels: &[String]) -> Option<AestheticsFolder> {
    let mut dir_to_db: HashMap<PathBuf, Option<PathBuf>> = HashMap::new();
    let mut db_cache: HashMap<PathBuf, Option<LoadedDb>> = HashMap::new();

    let root_db = find_db(root);
    dir_to_db.insert(root.to_path_buf(), root_db.clone());

    let mut matched = 0usize;
    let mut first_db: Option<PathBuf> = None;
    let mut first_status: Option<String> = None;
    let mut db_count = 0usize;
    let mut unreadable: Vec<String> = Vec::new();
    let mut records = Vec::with_capacity(rels.len());

    for rel in rels {
        let dir = match Path::new(rel).parent() {
            Some(p) if !p.as_os_str().is_empty() => root.join(p),
            _ => root.to_path_buf(),
        };
        let db_opt = dir_to_db
            .entry(dir.clone())
            .or_insert_with(|| find_db(&dir))
            .clone();
        let rec = if let Some(db_path) = db_opt {
            let loaded = db_cache.entry(db_path.clone()).or_insert_with(|| {
                let res = load_from_db(&db_path);
                if let Some(ref db) = res {
                    if first_db.is_none() {
                        first_db = Some(db_path.clone());
                        first_status = db.status.clone();
                    }
                    db_count += 1;
                } else {
                    unreadable.push(db_path.to_string_lossy().into_owned());
                }
                res
            });
            loaded.as_ref().and_then(|db| {
                db.by_name
                    .get(&filename_key(rel))
                    .or_else(|| db.by_stem.get(&stem_key(rel)))
                    .cloned()
            })
        } else {
            None
        };
        if rec.is_some() {
            matched += 1;
        }
        records.push(rec);
    }

    if matched == 0 {
        let direct = root_db.as_ref().and_then(|p| p.parent()).and_then(Path::parent) == Some(root);
        let (db_path, status) = match root_db.filter(|_| direct) {
            Some(db) => {
                let status = read_badge_status(&db);
                (db.to_string_lossy().into_owned(), status)
            }
            // No usable DB here, but some exist and failed: say so rather than show nothing.
            None => (unreadable.first()?.clone(), None),
        };
        return Some(AestheticsFolder { db_path, status, matched: 0, records, unreadable });
    }

    let (db_label, status) = if db_count > 1 {
        (format!("{} ({} DBs)", root.to_string_lossy(), db_count), None)
    } else {
        (
            first_db.unwrap_or_else(|| root.to_path_buf()).to_string_lossy().into_owned(),
            first_status,
        )
    };

    Some(AestheticsFolder {
        db_path: db_label,
        status,
        matched,
        records,
        unreadable,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_dir(tag: &str) -> PathBuf {
        let nanos = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let d = std::env::temp_dir().join(format!("bv-aesthetics-{tag}-{}-{nanos}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    /// An aesthetics DB that exists but cannot be read is reported, not silently "no data".
    #[test]
    fn unreadable_db_is_reported() {
        let dir = temp_dir("bad-db");
        let db = db_path_for(&dir);
        std::fs::create_dir_all(db.parent().unwrap()).unwrap();
        std::fs::write(&db, b"this is not a sqlite database, just garbage bytes").unwrap();

        let folder = load_for_folder(&dir, &["DSC_0001.NEF".to_string()]).expect("reported, not None");
        assert_eq!(folder.matched, 0);
        assert_eq!(folder.unreadable, vec![db.to_string_lossy().into_owned()]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    fn sample_write(hash: &str, filename: &str, iaa: f64, iqa: f64, scored_at: i64) -> ScoreWrite {
        ScoreWrite {
            content_hash: hash.to_string(),
            model_id: DEFAULT_MODEL_ID.to_string(),
            prompt_ver: PROMPT_VER,
            filename: filename.to_string(),
            file_size: 1234,
            iaa_score: iaa,
            iqa_score: iqa,
            iaa_probs: [0.5, 0.4, 0.1, 0.0, 0.0],
            iqa_probs: [0.8, 0.2, 0.0, 0.0, 0.0],
            scored_at,
        }
    }

    #[test]
    fn content_hash_small_and_large_files() {
        let dir = temp_dir("hash");
        let small_a = dir.join("small_a.bin");
        let small_b = dir.join("small_b.bin");
        fs::write(&small_a, b"hello-birdsville").unwrap();
        fs::write(&small_b, b"hello-birdsvillx").unwrap();

        let (ha, sa) = content_hash(&small_a).unwrap();
        let (hb, sb) = content_hash(&small_b).unwrap();
        assert_eq!(sa, 16);
        assert_eq!(sb, 16);
        assert_ne!(ha, hb);

        // Large file (> 128 KB): changing head or tail changes hash; changing middle doesn't.
        let large = dir.join("large.bin");
        let mut data = vec![0x11u8; 220 * 1024];
        fs::write(&large, &data).unwrap();
        let (h0, s0) = content_hash(&large).unwrap();
        assert_eq!(s0, data.len() as u64);

        data[100_000] = 0x99;
        fs::write(&large, &data).unwrap();
        assert_eq!(content_hash(&large).unwrap().0, h0);

        data[10] = 0x77;
        fs::write(&large, &data).unwrap();
        let h_head = content_hash(&large).unwrap().0;
        assert_ne!(h_head, h0);

        let tail_idx = data.len() - 10;
        data[tail_idx] = 0x55;
        fs::write(&large, &data).unwrap();
        let h_tail = content_hash(&large).unwrap().0;
        assert_ne!(h_tail, h_head);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn init_db_uses_delete_journal_and_upserts() {
        let dir = temp_dir("init");
        let conn = open_or_init_db(&dir).unwrap();
        let jm: String = conn.query_row("PRAGMA journal_mode", [], |r| r.get(0)).unwrap();
        assert_eq!(jm.to_ascii_lowercase(), "delete");

        upsert_score(&conn, &sample_write("h1", "DSC_001.NEF", 0.82, 0.94, 100)).unwrap();
        let existing = read_existing_hashes(&conn, DEFAULT_MODEL_ID, PROMPT_VER).unwrap();
        assert_eq!(existing.get("h1").map(String::as_str), Some("DSC_001.NEF"));

        update_filename(&conn, "h1", DEFAULT_MODEL_ID, PROMPT_VER, "RENAMED_001.NEF").unwrap();
        let existing2 = read_existing_hashes(&conn, DEFAULT_MODEL_ID, PROMPT_VER).unwrap();
        assert_eq!(existing2.get("h1").map(String::as_str), Some("RENAMED_001.NEF"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn folder_status_and_badge_status() {
        let dir = temp_dir("status");
        let missing = folder_status(&dir);
        assert!(!missing.has_db);
        assert_eq!(missing.status, None);
        assert_eq!(read_badge_status(&db_path_for(&dir)), None);

        let conn = open_or_init_db(&dir).unwrap();
        upsert_score(&conn, &sample_write("h1", "A.NEF", 0.7, 0.8, 10)).unwrap();
        write_meta(&conn, DEFAULT_MODEL_ID, "partial", 1, 4, 20).unwrap();
        drop(conn);

        let st_partial = folder_status(&dir);
        assert!(st_partial.has_db);
        assert_eq!(st_partial.status.as_deref(), Some("partial"));
        assert_eq!(st_partial.scored_count, 1);
        assert_eq!(st_partial.total_count, 4);
        assert_eq!(st_partial.model_id.as_deref(), Some(DEFAULT_MODEL_ID));
        assert_eq!(read_badge_status(&db_path_for(&dir)).as_deref(), Some("partial"));

        let conn = open_or_init_db(&dir).unwrap();
        write_meta(&conn, DEFAULT_MODEL_ID, "done", 4, 4, 30).unwrap();
        drop(conn);
        let st_done = folder_status(&dir);
        assert_eq!(st_done.status.as_deref(), Some("done"));
        assert_eq!(read_badge_status(&db_path_for(&dir)).as_deref(), Some("done"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn load_for_folder_direct_ancestor_and_recursive() {
        let root = temp_dir("load");
        let day1 = root.join("2026-12-01");
        let day1_sub = day1.join("sub");
        let day2 = root.join("2026-12-02");
        fs::create_dir_all(&day1_sub).unwrap();
        fs::create_dir_all(&day2).unwrap();

        let c1 = open_or_init_db(&day1).unwrap();
        upsert_score(&c1, &sample_write("h1", "IMG_01.NEF", 0.85, 0.92, 100)).unwrap();
        update_filename(&c1, "h1", DEFAULT_MODEL_ID, PROMPT_VER, "IMG_01_RENAMED.NEF").unwrap();
        upsert_score(&c1, &sample_write("h2", "IMG_02.NEF", 0.60, 0.75, 101)).unwrap();
        write_meta(&c1, DEFAULT_MODEL_ID, "done", 2, 2, 101).unwrap();
        drop(c1);

        let c2 = open_or_init_db(&day2).unwrap();
        upsert_score(&c2, &sample_write("h3", "DRONE_01.DNG", 0.78, 0.88, 200)).unwrap();
        write_meta(&c2, DEFAULT_MODEL_ID, "partial", 1, 2, 200).unwrap();
        drop(c2);

        // 1. Direct load + stem fallback (IMG_02.jpg matches IMG_02.NEF).
        let direct = load_for_folder(
            &day1,
            &["IMG_01_RENAMED.NEF".into(), "IMG_02.jpg".into(), "MISSING.NEF".into()],
        )
        .unwrap();
        assert_eq!(direct.matched, 2);
        assert_eq!(direct.status.as_deref(), Some("done"));
        assert!((direct.records[0].as_ref().unwrap().iaa_score - 0.85).abs() < 1e-6);
        assert!((direct.records[1].as_ref().unwrap().iaa_score - 0.60).abs() < 1e-6);
        assert!(direct.records[2].is_none());

        // 2. Ancestor DB discovery from child subfolder.
        let anc = load_for_folder(&day1_sub, &["IMG_01_RENAMED.NEF".into()]).unwrap();
        assert_eq!(anc.matched, 1);

        // 3. Recursive parent folder aggregates multiple child DBs.
        let rec = load_for_folder(
            &root,
            &[
                "2026-12-01/IMG_01_RENAMED.NEF".into(),
                "2026-12-02/DRONE_01.DNG".into(),
            ],
        )
        .unwrap();
        assert_eq!(rec.matched, 2);
        assert!(rec.db_path.contains("2 DBs"));
        assert!((rec.records[0].as_ref().unwrap().iaa_score - 0.85).abs() < 1e-6);
        assert!((rec.records[1].as_ref().unwrap().iaa_score - 0.78).abs() < 1e-6);

        let _ = fs::remove_dir_all(&root);
    }
}
