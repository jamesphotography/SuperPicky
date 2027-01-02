//! Read-only species reference data (`species_ref.sqlite`, attached as `ref`).
//!
//! Includes species names/aliases, IOC taxonomy (order/family/genus with Chinese names),
//! rarity/conservation badges, region list & offline boundaries, and per-region eBird/GBIF
//! species checklists keyed by unified `class_id`.

use std::path::Path;

use rusqlite::{Connection, OptionalExtension};
use serde::Serialize;

use crate::sqlite_snapshot::sqlite_uri;

/// Species information returned by reference lookup and search functions.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SpeciesInfo {
    pub class_id: i64,
    pub en: String,
    pub zh: Option<String>,
    pub zh_tw: Option<String>,
    pub sci: Option<String>,
    pub order_sci: Option<String>,
    pub order_zh: Option<String>,
    pub family_sci: Option<String>,
    pub family_zh: Option<String>,
    pub family_en: Option<String>,
    pub genus: Option<String>,
    pub genus_zh: Option<String>,
    pub ioc_sort: Option<i64>,
    pub iucn: Option<String>,
    pub gbif_rarity: Option<f64>,
    pub china_protection: Option<String>,
}

/// Region metadata from `ref.region`.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RegionInfo {
    pub code: String,
    pub parent: Option<String>,
    pub name_en: String,
    pub name_zh: String,
    pub has_checklist: bool,
}

/// Creates the `species_ref.sqlite` schema inside `schema` (e.g. `"ref"`).
/// Used for in-memory fallback when the bundled reference file is missing and by unit tests.
pub fn create_ref_schema(conn: &Connection, schema: &str) -> rusqlite::Result<()> {
    let s = schema;
    conn.execute_batch(&format!(
        "CREATE TABLE IF NOT EXISTS {s}.species(class_id INTEGER PRIMARY KEY, en TEXT NOT NULL, zh TEXT, zh_tw TEXT, sci TEXT, ebird_code TEXT, pinyin TEXT, alpha4 TEXT);
         CREATE TABLE IF NOT EXISTS {s}.species_alias(alias TEXT NOT NULL, class_id INTEGER NOT NULL, PRIMARY KEY(alias, class_id));
         CREATE TABLE IF NOT EXISTS {s}.taxon(class_id INTEGER PRIMARY KEY, order_sci TEXT, order_zh TEXT, family_sci TEXT, family_en TEXT, family_zh TEXT, genus TEXT, genus_zh TEXT, ioc_sort INTEGER);
         CREATE TABLE IF NOT EXISTS {s}.rarity(class_id INTEGER PRIMARY KEY, iucn TEXT, gbif_rarity_100 REAL, china_protection TEXT);
         CREATE TABLE IF NOT EXISTS {s}.region(code TEXT PRIMARY KEY, parent TEXT, name_en TEXT NOT NULL, name_zh TEXT NOT NULL);
         CREATE TABLE IF NOT EXISTS {s}.boundary(region TEXT NOT NULL, level INTEGER NOT NULL, ring_id INTEGER NOT NULL, is_hole INTEGER NOT NULL,
             min_lat REAL, max_lat REAL, min_lon REAL, max_lon REAL, area REAL NOT NULL, coords BLOB NOT NULL);
         CREATE TABLE IF NOT EXISTS {s}.region_species(region TEXT NOT NULL, class_id INTEGER NOT NULL, records INTEGER, PRIMARY KEY(region, class_id)) WITHOUT ROWID;
         CREATE TABLE IF NOT EXISTS {s}.region_total(region TEXT PRIMARY KEY, records INTEGER NOT NULL);
         CREATE TABLE IF NOT EXISTS {s}.meta(key TEXT PRIMARY KEY, value TEXT);
         CREATE INDEX IF NOT EXISTS {s}.idx_species_en ON species(lower(en));"
    ))
}

/// 把对照库挂成 `ref`；打不开时挂一个空的，查不到鸟名但不报错。
/// Attaches the reference database as `ref`, or an empty one when it cannot be opened.
pub fn attach_ref(conn: &Connection, ref_path: &Path) -> rusqlite::Result<()> {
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

/// Look up `class_id` by English, Simplified/Traditional Chinese, or scientific name (exact match, case-insensitive).
///
/// Checks `ref.species.en`, `ref.species.zh`, `ref.species.zh_tw`, `ref.species.sci`, then `ref.species_alias`.
pub fn class_id_for_name(conn: &Connection, name: &str) -> Option<i64> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return None;
    }
    let lower = trimmed.to_lowercase();

    // 1. Direct match on English name (indexed).
    if let Ok(id) = conn.query_row(
        "SELECT class_id FROM ref.species WHERE lower(en) = ?1 LIMIT 1",
        rusqlite::params![lower],
        |row| row.get::<_, i64>(0),
    ) {
        return Some(id);
    }

    // 2. Direct match on Chinese (Hans/Hant) or scientific name (common in user XMP Title/Keywords).
    if let Ok(id) = conn.query_row(
        "SELECT class_id FROM ref.species
         WHERE zh = ?1 OR zh_tw = ?1 OR lower(COALESCE(sci, '')) = ?2
         ORDER BY class_id ASC LIMIT 1",
        rusqlite::params![trimmed, lower],
        |row| row.get::<_, i64>(0),
    ) {
        return Some(id);
    }

    // 3. Fallback to alias table (smallest class_id wins).
    conn.query_row(
        "SELECT MIN(class_id) FROM ref.species_alias WHERE alias = ?1",
        rusqlite::params![lower],
        |row| row.get(0),
    )
    .ok()
    .flatten()
}

/// Try extracting a known species `class_id` from a list of XMP strings (e.g. Title + Keywords).
/// Also handles composite labels like `"月斑澳蜜鸟 Crescent Honeyeater"` or `"月斑澳蜜鸟_Crescent Honeyeater"`.
pub fn match_from_labels(conn: &Connection, labels: &[String]) -> Option<i64> {
    for raw in labels {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Some(id) = class_id_for_name(conn, trimmed) {
            return Some(id);
        }
        // Try splitting common bilingual delimiters: "中文 - English", "中文_English", "中文 / English", "中文 (English)"
        for sep in [" - ", " / ", " | ", "_", "（", "(", "：", ":"] {
            if trimmed.contains(sep) {
                for part in trimmed.split(sep) {
                    let clean = part.trim().trim_end_matches([')', '）']).trim();
                    if clean.len() >= 2
                        && let Some(id) = class_id_for_name(conn, clean)
                    {
                        return Some(id);
                    }
                }
            }
        }
    }
    None
}

fn row_to_species(row: &rusqlite::Row<'_>) -> rusqlite::Result<SpeciesInfo> {
    Ok(SpeciesInfo {
        class_id: row.get(0)?,
        en: row.get(1)?,
        zh: row.get(2)?,
        zh_tw: row.get(3)?,
        sci: row.get(4)?,
        order_sci: row.get(5)?,
        order_zh: row.get(6)?,
        family_sci: row.get(7)?,
        family_zh: row.get(8)?,
        family_en: row.get(9)?,
        genus: row.get(10)?,
        genus_zh: row.get(11)?,
        ioc_sort: row.get(12)?,
        iucn: row.get(13)?,
        gbif_rarity: row.get(14)?,
        china_protection: row.get(15)?,
    })
}

/// Retrieve full [`SpeciesInfo`] for a given `class_id`.
pub fn species(conn: &Connection, class_id: i64) -> Option<SpeciesInfo> {
    conn.query_row(
        "SELECT s.class_id, s.en, s.zh, s.zh_tw, s.sci,
                t.order_sci, t.order_zh, t.family_sci, t.family_zh, t.family_en, t.genus, t.genus_zh, t.ioc_sort,
                r.iucn, r.gbif_rarity_100, r.china_protection
         FROM ref.species s
         LEFT JOIN ref.taxon t ON t.class_id = s.class_id
         LEFT JOIN ref.rarity r ON r.class_id = s.class_id
         WHERE s.class_id = ?1",
        rusqlite::params![class_id],
        row_to_species,
    )
    .ok()
}

fn escape_like(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        match ch {
            '%' | '_' | '\\' => {
                out.push('\\');
                out.push(ch);
            }
            _ => out.push(ch),
        }
    }
    out
}

/// Search species by partial match on `en`, `zh`, `zh_tw`, `pinyin`, or `sci`.
///
/// 也认北美四字母代码（`SEOW`，须完整）和 eBird 代码（`sheowl`，四个字母起按开头匹配），
/// 代码排在名字完全相同的之后、其余之前（issue #215）。
/// Also takes North American banding codes (whole) and eBird codes (by prefix, from four
/// letters on). A code ranks below an exact name and above every partial one.
///
/// `first` 里的鸟种排在最前。必须在 SQL 里排：取回来再排的话，搜「莺」这类宽泛的字时，
/// 它们可能已经被 `limit` 截掉了。
/// Species in `first` come ahead of the rest. Sorted in SQL, since a broad query could
/// otherwise lose them to `limit` before any later sorting.
pub fn search(conn: &Connection, q: &str, limit: usize, first: &[i64]) -> Vec<SpeciesInfo> {
    let trimmed = q.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }
    let limit = limit.clamp(1, 50);
    let escaped = escape_like(trimmed);
    let lower = trimmed.to_lowercase();
    let contains = format!("%{escaped}%");
    let prefix = format!("{}%", escape_like(&lower));

    let ebird_prefix = if lower.chars().count() >= 4 { prefix.as_str() } else { "" };

    let first = first.iter().map(i64::to_string).collect::<Vec<_>>().join(",");

    let mut stmt = match conn.prepare(&format!(
        "SELECT s.class_id, s.en, s.zh, s.zh_tw, s.sci,
                t.order_sci, t.order_zh, t.family_sci, t.family_zh, t.family_en, t.genus, t.genus_zh, t.ioc_sort,
                r.iucn, r.gbif_rarity_100, r.china_protection,
                CASE
                  WHEN lower(s.en) = ?2
                    OR lower(COALESCE(s.zh, '')) = ?2
                    OR lower(COALESCE(s.zh_tw, '')) = ?2
                    OR lower(COALESCE(s.pinyin, '')) = ?2
                    OR lower(COALESCE(s.sci, '')) = ?2
                    THEN 0
                  WHEN lower(COALESCE(s.alpha4, '')) = ?2
                    OR lower(COALESCE(s.ebird_code, '')) = ?2
                    THEN 1
                  WHEN lower(s.en) LIKE ?3 ESCAPE '\\'
                    OR lower(COALESCE(s.zh, '')) LIKE ?3 ESCAPE '\\'
                    OR lower(COALESCE(s.zh_tw, '')) LIKE ?3 ESCAPE '\\'
                    OR lower(COALESCE(s.pinyin, '')) LIKE ?3 ESCAPE '\\'
                    OR lower(COALESCE(s.sci, '')) LIKE ?3 ESCAPE '\\'
                    THEN 2
                  ELSE 3
                END AS rank
         FROM ref.species s
         LEFT JOIN ref.taxon t ON t.class_id = s.class_id
         LEFT JOIN ref.rarity r ON r.class_id = s.class_id
         WHERE s.en LIKE ?1 ESCAPE '\\'
            OR COALESCE(s.zh, '') LIKE ?1 ESCAPE '\\'
            OR COALESCE(s.zh_tw, '') LIKE ?1 ESCAPE '\\'
            OR COALESCE(s.pinyin, '') LIKE ?1 ESCAPE '\\'
            OR COALESCE(s.sci, '') LIKE ?1 ESCAPE '\\'
            OR lower(COALESCE(s.alpha4, '')) = ?2
            OR (?5 <> '' AND lower(COALESCE(s.ebird_code, '')) LIKE ?5 ESCAPE '\\')
         ORDER BY s.class_id IN ({first}) DESC, rank ASC, s.class_id ASC
         LIMIT ?4",
    )) {
        Ok(s) => s,
        Err(_) => return Vec::new(),
    };

    stmt.query_map(rusqlite::params![contains, lower, prefix, limit as i64, ebird_prefix], row_to_species)
        .map(|rows| rows.filter_map(Result::ok).collect())
        .unwrap_or_default()
}

/// 省州代码所属的国家：`AU-VIC` → `AU` / The country a state code belongs to.
pub fn country_of(region: &str) -> &str {
    region.split_once('-').map_or(region, |(country, _)| country)
}

/// Look up region name by code. Returns `(name_en, name_zh)` or `None`.
pub fn region_name(conn: &Connection, code: &str) -> Option<(String, String)> {
    conn.query_row(
        "SELECT name_en, name_zh FROM ref.region WHERE code = ?1",
        rusqlite::params![code],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )
    .optional()
    .ok()?
}

/// List all regions (countries and subnationals) in `ref.region`, annotated with whether
/// they have a checklist in `ref.region_species`.
pub fn list_regions(conn: &Connection) -> Vec<RegionInfo> {
    let mut stmt = match conn.prepare(
        "SELECT r.code, r.parent, r.name_en, r.name_zh,
                EXISTS(SELECT 1 FROM ref.region_species rs WHERE rs.region = r.code) AS has_checklist
         FROM ref.region r
         ORDER BY COALESCE(r.parent, r.code), r.parent IS NOT NULL, r.code",
    ) {
        Ok(s) => s,
        Err(_) => return Vec::new(),
    };
    stmt.query_map([], |row| {
        Ok(RegionInfo {
            code: row.get(0)?,
            parent: row.get(1)?,
            name_en: row.get(2)?,
            name_zh: row.get(3)?,
            has_checklist: row.get::<_, i64>(4)? != 0,
        })
    })
    .map(|rows| rows.filter_map(Result::ok).collect())
    .unwrap_or_default()
}

/// Read all attribution/build metadata entries from `ref.meta`.
pub fn ref_meta(conn: &Connection) -> Vec<(String, String)> {
    let mut stmt = match conn.prepare("SELECT key, value FROM ref.meta ORDER BY key") {
        Ok(s) => s,
        Err(_) => return Vec::new(),
    };
    stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
        .map(|rows| rows.filter_map(Result::ok).collect())
        .unwrap_or_default()
}

/// Fixture with five Australian species, one alias, two regions and checklists for unit tests.
#[cfg(test)]
pub fn create_fixture(conn: &Connection, schema: &str) {
    let s = schema;
    conn.execute_batch(&format!(
        "INSERT INTO {s}.species(class_id, en, zh, zh_tw, sci, ebird_code, pinyin) VALUES
           (101, 'Crescent Honeyeater', '月斑澳蜜鸟', '月斑澳蜜鳥', 'Phylidonyris pyrrhopterus', 'creshon1', 'yuebanaominiao'),
           (102, 'Laughing Kookaburra', '笑翠鸟', '笑翠鳥', 'Dacelo novaeguineae', 'laukoo1', 'xiaocuiniao'),
           (103, 'Sacred Kingfisher', '白眉翡翠', '白眉翡翠', 'Todiramphus sanctus', 'sackin1', 'baimeifeicui'),
           (104, 'Musk Lorikeet', '红耳绿鹦鹉', '紅耳綠鸚鵡', 'Glossopsitta concinna', 'muslor1', 'hongerlvyingwu'),
           (105, 'Crimson Rosella', '红玫瑰鹦鹉', '紅玫瑰鸚鵡', 'Platycercus elegans', 'crirose1', 'hongmeiguiyingwu');
         INSERT INTO {s}.species_alias(alias, class_id) VALUES ('kookaburra', 102);
         INSERT INTO {s}.taxon(class_id, order_sci, order_zh, family_sci, family_en, family_zh, genus, genus_zh, ioc_sort) VALUES
           (101, 'PASSERIFORMES', '雀形目', 'Meliphagidae', 'Honeyeaters', '吸蜜鸟科', 'Phylidonyris', '澳蜜鸟属', 3000),
           (102, 'CORACIIFORMES', '佛法僧目', 'Alcedinidae', 'Kingfishers', '翠鸟科', 'Dacelo', '笑翠鸟属', 1000),
           (103, 'CORACIIFORMES', '佛法僧目', 'Alcedinidae', 'Kingfishers', '翠鸟科', 'Todiramphus', '翡翠属', 1001),
           (104, 'PSITTACIFORMES', '鹦形目', 'Psittaculidae', 'Old World Parrots', '长尾鹦鹉科', 'Glossopsitta', '绿鹦鹉属', 2000),
           (105, 'PSITTACIFORMES', '鹦形目', 'Psittaculidae', 'Old World Parrots', '长尾鹦鹉科', 'Platycercus', '玫瑰鹦鹉属', 2001);
         INSERT INTO {s}.rarity(class_id, iucn, gbif_rarity_100, china_protection) VALUES
           (101, 'LC', 18.9, NULL), (102, 'LC', 3.9, NULL), (103, 'LC', 12.4, NULL), (104, NULL, 21.7, NULL), (105, 'LC', 5.2, NULL);
         INSERT INTO {s}.region(code, parent, name_en, name_zh) VALUES
           ('AU', NULL, 'Australia', '澳大利亚'),
           ('AU-NSW', 'AU', 'New South Wales', '新南威尔士州'),
           ('AU-VIC', 'AU', 'Victoria', '维多利亚州');
         INSERT INTO {s}.region_total(region, records) VALUES
           ('AU', 2000000),
           ('AU-VIC', 500000);
         INSERT INTO {s}.region_species(region, class_id, records) VALUES
           ('AU', 101, 5000), ('AU', 102, 80000), ('AU', 103, 12000), ('AU', 104, 1), ('AU', 105, NULL),
           ('AU-VIC', 101, 2000), ('AU-VIC', 102, 40000), ('AU-VIC', 103, 5000), ('AU-VIC', 104, 1);"
    ))
    .expect("insert ref fixture");
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_conn() -> Connection {
        let conn = Connection::open_in_memory().expect("open in-memory db");
        conn.execute_batch("ATTACH DATABASE ':memory:' AS ref").expect("attach ref");
        create_ref_schema(&conn, "ref").expect("create ref schema");
        create_fixture(&conn, "ref");
        conn
    }

    #[test]
    fn lookup_by_en_zh_sci_and_alias() {
        let conn = test_conn();
        assert_eq!(class_id_for_name(&conn, "Crescent Honeyeater"), Some(101));
        assert_eq!(class_id_for_name(&conn, "月斑澳蜜鸟"), Some(101));
        assert_eq!(class_id_for_name(&conn, "月斑澳蜜鳥"), Some(101));
        assert_eq!(class_id_for_name(&conn, "Dacelo novaeguineae"), Some(102));
        assert_eq!(class_id_for_name(&conn, "Kookaburra"), Some(102));
    }

    #[test]
    fn species_of_this_shoot_survive_the_limit() {
        let conn = test_conn();
        let ids = |first: &[i64]| search(&conn, "a", 1, first).iter().map(|s| s.class_id).collect::<Vec<_>>();
        assert_eq!(ids(&[]), [101]);
        assert_eq!(ids(&[103]), [103]);
        // 搜不到的不会硬塞进来 / One that does not match is not forced in.
        assert!(search(&conn, "zzz", 5, &[103]).is_empty());
    }

    /// 用随包数据库查：代码是数据，光测查询语句会漏掉「库里没有」（issue #215）。
    /// Against the shipped file, since a code missing from the data would pass a fixture test.
    #[test]
    fn banding_and_ebird_codes_find_the_species() {
        let conn = Connection::open_in_memory().unwrap();
        let file = concat!(env!("CARGO_MANIFEST_DIR"), "/resources/species_ref.sqlite");
        conn.execute("ATTACH DATABASE ?1 AS ref", [file]).unwrap();
        let top = |q: &str| search(&conn, q, 20, &[]).first().map(|s| s.en.clone());
        for (q, en) in [
            ("SEOW", "Short-eared Owl"),
            ("seow", "Short-eared Owl"),
            ("NOHA", "Northern Harrier"),
            ("GWTE", "Green-winged Teal"),
            ("sheowl", "Short-eared Owl"),
            ("norhar2", "Northern Harrier"),
            ("Short-eared Owl", "Short-eared Owl"),
        ] {
            assert_eq!(top(q).as_deref(), Some(en), "{q}");
        }
        // 三个字母还在打字途中，不按代码匹配 / Three letters are not treated as a code.
        assert!(search(&conn, "sheo", 50, &[]).iter().any(|s| s.en == "Short-eared Owl"));
        assert!(!search(&conn, "she", 50, &[]).iter().any(|s| s.en == "Short-eared Owl"));
    }

    #[test]
    fn match_from_bilingual_xmp_labels() {
        let conn = test_conn();
        assert_eq!(
            match_from_labels(&conn, &["笑翠鸟_Laughing Kookaburra".into()]),
            Some(102)
        );
        assert_eq!(
            match_from_labels(&conn, &["鸟类".into(), "白眉翡翠 (Sacred Kingfisher)".into()]),
            Some(103)
        );
    }
}
