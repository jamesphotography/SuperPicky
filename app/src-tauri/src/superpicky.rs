//! Read-only reader for SuperPicky's `.superpicky/report.db` SQLite database.
//!
//! Automatically detects `.superpicky/report.db` in the opened folder, any close
//! ancestor (e.g. a species subfolder), or across child folders when browsing
//! recursively (e.g. a year folder `2026/`). Opens strictly read-only, with an
//! `immutable=1` URI fallback for WAL databases whose `-shm` file is absent.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

use rusqlite::{Connection, OpenFlags, Row};
use serde::Serialize;

const MAX_ANCESTOR_HOPS: usize = 5;

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SuperPickyRecord {
    pub has_bird: bool,
    pub rating: i32,
    pub picked: bool,
    pub is_flying: bool,
    pub focus_status: Option<String>,
    pub head_sharp: Option<f64>,
    pub adj_sharpness: Option<f64>,
    pub nima_score: Option<f64>,
    pub adj_topiq: Option<f64>,
    pub species_cn: Option<String>,
    pub species_en: Option<String>,
    pub species_conf: Option<f64>,
    pub alt_species_cn: Option<String>,
    pub alt_species_en: Option<String>,
    pub alt_conf: Option<f64>,
    pub iucn: Option<String>,
    pub rarity: Option<f64>,
    pub aesthetic_index: Option<f64>,
    pub exposure_status: Option<String>,
    pub burst_id: Option<i64>,
    pub burst_pos: Option<i64>,
    pub caption: Option<String>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SuperPickyFolder {
    pub db_path: String,
    pub matched: usize,
    /// Aligned 1-to-1 with the folder's entries.
    pub records: Vec<Option<SuperPickyRecord>>,
}

/// Walks up from `dir` (at most `MAX_ANCESTOR_HOPS` levels) looking for `.superpicky/report.db`.
pub fn find_db(dir: &Path) -> Option<PathBuf> {
    let mut cur = dir;
    for _ in 0..=MAX_ANCESTOR_HOPS {
        let candidate = cur.join(".superpicky").join("report.db");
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

fn stem_key(rel: &str) -> String {
    let file = rel.rsplit(['/', '\\']).next().unwrap_or(rel);
    let stem = match file.rfind('.') {
        Some(dot) if dot > 0 => &file[..dot],
        _ => file,
    };
    stem.to_ascii_lowercase()
}

fn non_empty(s: Option<String>) -> Option<String> {
    s.map(|v| v.trim().to_string()).filter(|v| !v.is_empty())
}

const WANTED_COLS: &[&str] = &[
    "filename",
    "has_bird",
    "rating",
    "picked",
    "is_flying",
    "focus_status",
    "head_sharp",
    "adj_sharpness",
    "nima_score",
    "adj_topiq",
    "bird_species_cn",
    "bird_species_en",
    "birdid_confidence",
    "alt_species_cn",
    "alt_species_en",
    "alt_confidence",
    "iucn_category",
    "gbif_rarity_100",
    "aesthetic_index",
    "exposure_status",
    "burst_id",
    "burst_position",
    "caption",
];

fn encode_sqlite_uri(path: &Path) -> String {
    let raw = path.to_string_lossy().replace('\\', "/");
    let mut out = String::with_capacity(raw.len() + 32);
    out.push_str("file:");
    for b in raw.bytes() {
        match b {
            b'?' => out.push_str("%3F"),
            b'#' => out.push_str("%23"),
            b'%' => out.push_str("%25"),
            _ => out.push(b as char),
        }
    }
    out.push_str("?mode=ro&immutable=1");
    out
}

fn read_table(conn: &Connection) -> Option<HashMap<String, SuperPickyRecord>> {
    let _ = conn.busy_timeout(std::time::Duration::from_millis(1500));

    let mut existing = HashSet::new();
    {
        let mut stmt = conn.prepare("PRAGMA table_info(photos)").ok()?;
        let rows = stmt.query_map([], |r| r.get::<_, String>(1)).ok()?;
        for col in rows.flatten() {
            existing.insert(col);
        }
    }
    if !existing.contains("filename") {
        return None;
    }

    let select_exprs: Vec<String> = WANTED_COLS
        .iter()
        .map(|c| {
            if existing.contains(*c) {
                (*c).to_string()
            } else {
                format!("NULL AS {c}")
            }
        })
        .collect();
    let sql = format!("SELECT {} FROM photos", select_exprs.join(", "));
    let mut stmt = conn.prepare(&sql).ok()?;

    let get_opt_str = |r: &Row<'_>, i: usize| non_empty(r.get::<_, Option<String>>(i).ok().flatten());
    let get_opt_f64 = |r: &Row<'_>, i: usize| r.get::<_, Option<f64>>(i).ok().flatten();
    let get_opt_i64 = |r: &Row<'_>, i: usize| r.get::<_, Option<i64>>(i).ok().flatten();

    let rows = stmt
        .query_map([], |r| {
            let filename: String = r.get(0)?;
            let rec = SuperPickyRecord {
                has_bird: get_opt_i64(r, 1).unwrap_or(0) != 0,
                rating: get_opt_i64(r, 2).unwrap_or(0) as i32,
                picked: get_opt_i64(r, 3).unwrap_or(0) != 0,
                is_flying: get_opt_i64(r, 4).unwrap_or(0) != 0,
                focus_status: get_opt_str(r, 5),
                head_sharp: get_opt_f64(r, 6),
                adj_sharpness: get_opt_f64(r, 7),
                nima_score: get_opt_f64(r, 8),
                adj_topiq: get_opt_f64(r, 9),
                species_cn: get_opt_str(r, 10),
                species_en: get_opt_str(r, 11),
                species_conf: get_opt_f64(r, 12),
                alt_species_cn: get_opt_str(r, 13),
                alt_species_en: get_opt_str(r, 14),
                alt_conf: get_opt_f64(r, 15),
                iucn: get_opt_str(r, 16),
                rarity: get_opt_f64(r, 17),
                aesthetic_index: get_opt_f64(r, 18),
                exposure_status: get_opt_str(r, 19),
                burst_id: get_opt_i64(r, 20),
                burst_pos: get_opt_i64(r, 21),
                caption: get_opt_str(r, 22),
            };
            Ok((filename, rec))
        })
        .ok()?;

    let mut map = HashMap::new();
    for item in rows.flatten() {
        map.insert(stem_key(&item.0), item.1);
    }
    Some(map)
}

fn load_from_db(db_path: &Path) -> Option<HashMap<String, SuperPickyRecord>> {
    // 1. Try normal read-only open first (sees live WAL writes if SuperPicky is running).
    let flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    if let Ok(conn) = Connection::open_with_flags(db_path, flags)
        && let Some(map) = read_table(&conn)
    {
        return Some(map);
    }
    // 2. Fallback to immutable=1 URI for WAL databases without an existing `-shm` file.
    let uri = encode_sqlite_uri(db_path);
    let uri_flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_URI | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let conn = Connection::open_with_flags(&uri, uri_flags).ok()?;
    read_table(&conn)
}

pub fn load_for_folder(root: &Path, rels: &[String]) -> Option<SuperPickyFolder> {
    let mut dir_to_db: HashMap<PathBuf, Option<PathBuf>> = HashMap::new();
    let mut db_cache: HashMap<PathBuf, Option<HashMap<String, SuperPickyRecord>>> = HashMap::new();

    let root_db = find_db(root);
    dir_to_db.insert(root.to_path_buf(), root_db.clone());

    let mut matched = 0usize;
    let mut first_db: Option<PathBuf> = None;
    let mut db_count = 0usize;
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
            let table = db_cache.entry(db_path.clone()).or_insert_with(|| {
                let loaded = load_from_db(&db_path);
                if loaded.is_some() {
                    if first_db.is_none() {
                        first_db = Some(db_path.clone());
                    }
                    db_count += 1;
                }
                loaded
            });
            table.as_ref().and_then(|m| m.get(&stem_key(rel)).cloned())
        } else {
            None
        };
        if rec.is_some() {
            matched += 1;
        }
        records.push(rec);
    }

    if matched == 0 {
        let same_dir = root_db.as_ref().and_then(|p| p.parent()).and_then(Path::parent) == Some(root);
        if !same_dir {
            return None;
        }
        let db = root_db?;
        return Some(SuperPickyFolder {
            db_path: db.to_string_lossy().into_owned(),
            matched: 0,
            records,
        });
    }

    let db_label = if db_count > 1 {
        format!("{} ({} DBs)", root.to_string_lossy(), db_count)
    } else {
        first_db.unwrap_or_else(|| root.to_path_buf()).to_string_lossy().into_owned()
    };

    Some(SuperPickyFolder { db_path: db_label, matched, records })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn reads_minimal_wal_schema_and_finds_ancestor_and_child_dbs() {
        let dir = std::env::temp_dir().join(format!("bv-sp-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let day = dir.join("2026-12-03");
        let sp_dir = day.join(".superpicky");
        let sub = day.join("红胁蓝尾鸲");
        fs::create_dir_all(&sp_dir).unwrap();
        fs::create_dir_all(&sub).unwrap();

        let db = sp_dir.join("report.db");
        let conn = Connection::open(&db).unwrap();
        // Enable WAL mode just like SuperPicky does, then close cleanly so -shm is removed.
        conn.pragma_update(None, "journal_mode", "WAL").unwrap();
        conn.execute(
            "CREATE TABLE photos (
                filename TEXT NOT NULL UNIQUE,
                has_bird INTEGER,
                rating INTEGER,
                picked INTEGER,
                is_flying INTEGER,
                focus_status TEXT,
                head_sharp REAL,
                bird_species_cn TEXT,
                bird_species_en TEXT
            )",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO photos VALUES ('DSC_001', 1, 3, 1, 1, 'BEST', 88.5, '红胁蓝尾鸲', 'Red-flanked Bluetail')",
            [],
        )
        .unwrap();
        drop(conn);

        // 1. Opening a species subfolder finds the ancestor report.db.
        let res = load_for_folder(&sub, &["DSC_001.NEF".into(), "DSC_002.NEF".into()]).unwrap();
        assert_eq!(res.matched, 1);
        let r0 = res.records[0].as_ref().unwrap();
        assert!(r0.has_bird && r0.picked && r0.is_flying);
        assert_eq!(r0.focus_status.as_deref(), Some("BEST"));
        assert_eq!(r0.species_cn.as_deref(), Some("红胁蓝尾鸲"));
        assert!(res.records[1].is_none());

        // 2. Opening the parent year folder recursively finds the child day's report.db.
        let res2 = load_for_folder(&dir, &["2026-12-03/红胁蓝尾鸲/DSC_001.NEF".into()]).unwrap();
        assert_eq!(res2.matched, 1);
        assert_eq!(res2.records[0].as_ref().unwrap().species_en.as_deref(), Some("Red-flanked Bluetail"));

        let _ = fs::remove_dir_all(&dir);
    }
}
