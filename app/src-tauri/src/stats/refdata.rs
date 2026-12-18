//! Read-only species reference data (`species_ref.sqlite`, attached as `ref`).

use rusqlite::{Connection, OptionalExtension};
use serde::Serialize;

/// Species information returned by query functions.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SpeciesInfo {
    pub class_id: i64,
    pub en: String,
    pub zh: Option<String>,
    pub zh_tw: Option<String>,
    pub sci: Option<String>,
    pub family_sci: Option<String>,
    pub family_zh: Option<String>,
    pub family_en: Option<String>,
    pub genus: Option<String>,
    pub ioc_sort: Option<i64>,
    pub iucn: Option<String>,
    pub gbif_rarity: Option<f64>,
    pub china_protection: Option<String>,
}

/// Look up `class_id` by English name (case-insensitive, trimmed).
///
/// Checks `ref.species.en` first, then `ref.species_alias`.
/// Returns `None` for empty input or no match.
pub fn class_id_for_name(conn: &Connection, en: &str) -> Option<i64> {
    let trimmed = en.trim();
    if trimmed.is_empty() {
        return None;
    }
    let lower = trimmed.to_lowercase();

    // 1. Direct match on species.en (uses idx_species_en index).
    let direct: Option<i64> = conn
        .query_row(
            "SELECT class_id FROM ref.species WHERE lower(en) = ?1 LIMIT 1",
            rusqlite::params![lower],
            |row| row.get(0),
        )
        .ok();
    if direct.is_some() {
        return direct;
    }

    // 2. Fallback to alias table (smallest class_id wins).
    conn.query_row(
        "SELECT MIN(class_id) FROM ref.species_alias WHERE alias = ?1",
        rusqlite::params![lower],
        |row| row.get(0),
    )
    .ok()
    .flatten()
}

/// Retrieve full [`SpeciesInfo`] for a given `class_id`.
///
/// LEFT JOINs taxon and rarity; returns `None` if the species row is missing.
pub fn species(conn: &Connection, class_id: i64) -> Option<SpeciesInfo> {
    conn.query_row(
        "SELECT s.class_id, s.en, s.zh, s.zh_tw, s.sci,
                t.family_sci, t.family_zh, t.family_en, t.genus, t.ioc_sort,
                r.iucn, r.gbif_rarity_100, r.china_protection
         FROM ref.species s
         LEFT JOIN ref.taxon t ON t.class_id = s.class_id
         LEFT JOIN ref.rarity r ON r.class_id = s.class_id
         WHERE s.class_id = ?1",
        rusqlite::params![class_id],
        |row| {
            Ok(SpeciesInfo {
                class_id: row.get(0)?,
                en: row.get(1)?,
                zh: row.get(2)?,
                zh_tw: row.get(3)?,
                sci: row.get(4)?,
                family_sci: row.get(5)?,
                family_zh: row.get(6)?,
                family_en: row.get(7)?,
                genus: row.get(8)?,
                ioc_sort: row.get(9)?,
                iucn: row.get(10)?,
                gbif_rarity: row.get(11)?,
                china_protection: row.get(12)?,
            })
        },
    )
    .ok()
}

/// Escape SQL `LIKE` special characters (`%`, `_`, `\`) in user input.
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
/// Results are ranked: exact match first, then prefix match, then contains.
/// Ties are broken by `class_id`. `limit` is clamped to 1..=50.
pub fn search(conn: &Connection, q: &str, limit: usize) -> Vec<SpeciesInfo> {
    let trimmed = q.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }
    let limit = limit.clamp(1, 50);
    let escaped = escape_like(trimmed);
    let lower = trimmed.to_lowercase();
    let contains = format!("%{escaped}%");
    let prefix = format!("{}%", escape_like(&lower));

    let mut stmt = match conn.prepare(
        "SELECT s.class_id, s.en, s.zh, s.zh_tw, s.sci,
                t.family_sci, t.family_zh, t.family_en, t.genus, t.ioc_sort,
                r.iucn, r.gbif_rarity_100, r.china_protection,
                CASE
                  WHEN lower(s.en) = ?2
                    OR lower(COALESCE(s.zh, '')) = ?2
                    OR lower(COALESCE(s.zh_tw, '')) = ?2
                    OR lower(COALESCE(s.pinyin, '')) = ?2
                    OR lower(COALESCE(s.sci, '')) = ?2
                    THEN 0
                  WHEN lower(s.en) LIKE ?3 ESCAPE '\\'
                    OR lower(COALESCE(s.zh, '')) LIKE ?3 ESCAPE '\\'
                    OR lower(COALESCE(s.zh_tw, '')) LIKE ?3 ESCAPE '\\'
                    OR lower(COALESCE(s.pinyin, '')) LIKE ?3 ESCAPE '\\'
                    OR lower(COALESCE(s.sci, '')) LIKE ?3 ESCAPE '\\'
                    THEN 1
                  ELSE 2
                END AS rank
         FROM ref.species s
         LEFT JOIN ref.taxon t ON t.class_id = s.class_id
         LEFT JOIN ref.rarity r ON r.class_id = s.class_id
         WHERE s.en LIKE ?1 ESCAPE '\\'
            OR COALESCE(s.zh, '') LIKE ?1 ESCAPE '\\'
            OR COALESCE(s.zh_tw, '') LIKE ?1 ESCAPE '\\'
            OR COALESCE(s.pinyin, '') LIKE ?1 ESCAPE '\\'
            OR COALESCE(s.sci, '') LIKE ?1 ESCAPE '\\'
         ORDER BY rank ASC, s.class_id ASC
         LIMIT ?4",
    ) {
        Ok(s) => s,
        Err(_) => return Vec::new(),
    };

    stmt.query_map(
        rusqlite::params![contains, lower, prefix, limit as i64],
        |row| {
            Ok(SpeciesInfo {
                class_id: row.get(0)?,
                en: row.get(1)?,
                zh: row.get(2)?,
                zh_tw: row.get(3)?,
                sci: row.get(4)?,
                family_sci: row.get(5)?,
                family_zh: row.get(6)?,
                family_en: row.get(7)?,
                genus: row.get(8)?,
                ioc_sort: row.get(9)?,
                iucn: row.get(10)?,
                gbif_rarity: row.get(11)?,
                china_protection: row.get(12)?,
            })
        },
    )
    .map(|rows| rows.filter_map(Result::ok).collect())
    .unwrap_or_default()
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

/// Fills the reference tables in `schema` (already created by
/// `catalog::create_ref_schema`) with a small fixture: five Australian
/// species, one alias and two regions.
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
         INSERT INTO {s}.taxon(class_id, order_sci, family_sci, family_en, family_zh, genus, genus_zh, ioc_sort) VALUES
           (101, 'PASSERIFORMES', 'Meliphagidae', 'Honeyeaters', '吸蜜鸟科', 'Phylidonyris', '澳蜜鸟属', 3000),
           (102, 'CORACIIFORMES', 'Alcedinidae', 'Kingfishers', '翠鸟科', 'Dacelo', '笑翠鸟属', 1000),
           (103, 'CORACIIFORMES', 'Alcedinidae', 'Kingfishers', '翠鸟科', 'Todiramphus', '翡翠属', 1001),
           (104, 'PSITTACIFORMES', 'Psittaculidae', 'Old World Parrots', '长尾鹦鹉科', 'Glossopsitta', '绿鹦鹉属', 2000),
           (105, 'PSITTACIFORMES', 'Psittaculidae', 'Old World Parrots', '长尾鹦鹉科', 'Platycercus', '玫瑰鹦鹉属', 2001);
         INSERT INTO {s}.rarity(class_id, iucn, gbif_rarity_100, china_protection) VALUES
           (101, 'LC', 18.9, NULL), (102, 'LC', 3.9, NULL), (104, NULL, 21.7, NULL);
         INSERT INTO {s}.region(code, parent, name_en, name_zh) VALUES
           ('AU', NULL, 'Australia', '澳大利亚'),
           ('AU-NSW', 'AU', 'New South Wales', '新南威尔士州');"
    ))
    .expect("insert ref fixture");
}

#[cfg(test)]
/// Creates an in-memory connection with the ref schema attached and
/// populated with the five-species fixture.
pub fn test_conn() -> Connection {
    let conn = Connection::open_in_memory().expect("open in-memory db");
    conn.execute_batch("ATTACH DATABASE ':memory:' AS ref")
        .expect("attach ref");
    crate::stats::catalog::create_ref_schema(&conn, "ref")
        .expect("create ref schema");
    create_fixture(&conn, "ref");
    conn
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exact_name() {
        let conn = test_conn();
        assert_eq!(class_id_for_name(&conn, "Crescent Honeyeater"), Some(101));
    }

    #[test]
    fn case_and_space() {
        let conn = test_conn();
        assert_eq!(
            class_id_for_name(&conn, "  crescent HONEYEATER "),
            Some(101)
        );
    }

    #[test]
    fn alias() {
        let conn = test_conn();
        assert_eq!(class_id_for_name(&conn, "Kookaburra"), Some(102));
    }

    #[test]
    fn unmatched_name_is_none() {
        let conn = test_conn();
        assert_eq!(class_id_for_name(&conn, "Unknown Bird"), None);
        assert_eq!(class_id_for_name(&conn, ""), None);
    }

    #[test]
    fn search_by_zh_prefix() {
        let conn = test_conn();
        let results = search(&conn, "月斑", 50);
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].class_id, 101);
        assert_eq!(search(&conn, "laugh", 50)[0].class_id, 102);
        assert_eq!(search(&conn, "Musk Lorikeet", 50)[0].class_id, 104);
        assert_eq!(search(&conn, "rosella", 50)[0].class_id, 105);
        let by_sci = search(&conn, "todiramphus", 50);
        assert_eq!(by_sci.len(), 1);
        assert_eq!(by_sci[0].class_id, 103);
    }

    #[test]
    fn search_limit() {
        let conn = test_conn();
        let results = search(&conn, "a", 100);
        assert_eq!(results.len(), 5, "all five fixture species contain an 'a'");
        assert_eq!(search(&conn, "a", 2).len(), 2);
    }

    #[test]
    fn search_ranks_exact_then_prefix_then_contains() {
        let conn = test_conn();
        // 106 "Rosella" is an exact match, 107 "Rosellas of the West" a prefix match,
        // 105 "Crimson Rosella" only contains the query. Class ids deliberately run
        // against the expected order so a tie-break by class_id cannot fake it.
        conn.execute_batch(
            "INSERT INTO ref.species(class_id, en) VALUES (106, 'Rosella'), (107, 'Rosellas of the West');",
        )
        .unwrap();
        let ids: Vec<i64> = search(&conn, "rosella", 50).iter().map(|s| s.class_id).collect();
        assert_eq!(ids, vec![106, 107, 105]);
        // Within one tier, class_id decides: 101 and 105 are prefix matches for "cr";
        // "Sacred Kingfisher" (103) only contains it, so it comes last.
        let ids: Vec<i64> = search(&conn, "cr", 50).iter().map(|s| s.class_id).collect();
        assert_eq!(ids, vec![101, 105, 103]);
    }

    #[test]
    fn species_joins_taxon_and_rarity() {
        let conn = test_conn();
        let info = species(&conn, 101).expect("species 101");
        assert_eq!(info.en, "Crescent Honeyeater");
        assert_eq!(info.family_sci.as_deref(), Some("Meliphagidae"));
        assert_eq!(info.family_zh.as_deref(), Some("吸蜜鸟科"));
        assert_eq!(info.genus.as_deref(), Some("Phylidonyris"));
        assert_eq!(info.ioc_sort, Some(3000));
        assert_eq!(info.iucn.as_deref(), Some("LC"));
        assert!((info.gbif_rarity.unwrap() - 18.9).abs() < f64::EPSILON);
        assert_eq!(info.china_protection, None);

        // Species 103 has no rarity row.
        let info103 = species(&conn, 103).expect("species 103");
        assert_eq!(info103.iucn, None);
        assert_eq!(info103.gbif_rarity, None);

        // Non-existent class_id.
        assert!(species(&conn, 999).is_none());
    }

    #[test]
    fn search_escapes_wildcards() {
        let conn = test_conn();
        // Without escaping, "%" and "_" would match every species.
        assert!(search(&conn, "a", 50).len() > 1, "search itself must work");
        assert!(search(&conn, "%", 50).is_empty());
        assert!(search(&conn, "_", 50).is_empty());
        assert!(search(&conn, "\\", 50).is_empty());
    }

    #[test]
    fn region_name_au() {
        let conn = test_conn();
        let (en, zh) = region_name(&conn, "AU").expect("AU region");
        assert_eq!(en, "Australia");
        assert_eq!(zh, "澳大利亚");

        let (en, zh) = region_name(&conn, "AU-NSW").expect("AU-NSW region");
        assert_eq!(en, "New South Wales");
        assert_eq!(zh, "新南威尔士州");

        assert!(region_name(&conn, "XX").is_none());
    }
}
