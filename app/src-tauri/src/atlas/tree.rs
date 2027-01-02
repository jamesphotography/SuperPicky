//! Tree of Life queries: Order → Family → Genus → Species illumination progress
//! built over `ref.taxon` + `artwork` + `field_record`.

use std::collections::{BTreeMap, HashMap};

use rusqlite::Connection;
use serde::{Deserialize, Serialize};

use crate::species_ref::SpeciesInfo;

use super::db::AtlasDb;

#[derive(Deserialize, Clone, Copy, Debug, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub enum TreeScope {
    /// Count only finished artworks as illuminated.
    ArtworkOnly,
    /// Count both finished artworks and right-clicked field records.
    #[default]
    All,
}

#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum LightState {
    Mastered,
    RecordOnly,
    Unlit,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ThumbRef {
    /// `"a"` for artwork, `"r"` for field_record.
    pub kind: &'static str,
    pub id: i64,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct OrderNode {
    pub order_sci: String,
    pub order_zh: Option<String>,
    pub sort_key: i64,
    pub total_species: usize,
    pub family_count: usize,
    pub mastered_species: usize,
    pub record_only_species: usize,
    pub covers: Vec<ThumbRef>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct TreeOverview {
    pub total_species: usize,
    pub total_orders: usize,
    pub total_families: usize,
    pub mastered_species: usize,
    pub record_only_species: usize,
    pub lit_orders: usize,
    pub lit_families: usize,
    pub orders: Vec<OrderNode>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct FamilyNode {
    pub order_sci: String,
    pub order_zh: Option<String>,
    pub family_sci: String,
    pub family_en: Option<String>,
    pub family_zh: Option<String>,
    pub sort_key: i64,
    pub total_species: usize,
    pub genus_count: usize,
    pub mastered_species: usize,
    pub record_only_species: usize,
    pub covers: Vec<ThumbRef>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct TreeSpeciesNode {
    pub species: SpeciesInfo,
    pub state: LightState,
    pub artwork_count: usize,
    pub record_count: usize,
    pub has_flying: bool,
    pub first_shot_at: Option<String>,
    pub cover: Option<ThumbRef>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GenusNode {
    pub genus: String,
    pub genus_zh: Option<String>,
    pub sort_key: i64,
    pub total_species: usize,
    pub mastered_species: usize,
    pub record_only_species: usize,
    pub species: Vec<TreeSpeciesNode>,
}

#[derive(Clone, Default)]
struct SpeciesStatus {
    artwork_count: usize,
    record_count: usize,
    has_flying: bool,
    first_shot_at: Option<String>,
    best_artwork: Option<i64>,
    best_record: Option<i64>,
}

impl SpeciesStatus {
    fn state(&self, scope: TreeScope) -> LightState {
        if self.artwork_count > 0 {
            LightState::Mastered
        } else if scope == TreeScope::All && self.record_count > 0 {
            LightState::RecordOnly
        } else {
            LightState::Unlit
        }
    }

    fn cover(&self, scope: TreeScope) -> Option<ThumbRef> {
        if let Some(id) = self.best_artwork {
            Some(ThumbRef { kind: "a", id })
        } else if scope == TreeScope::All {
            self.best_record.map(|id| ThumbRef { kind: "r", id })
        } else {
            None
        }
    }
}

fn load_status_map(conn: &Connection, region_code: Option<&str>) -> Result<HashMap<i64, SpeciesStatus>, String> {
    let mut map: HashMap<i64, SpeciesStatus> = HashMap::new();

    // Custom covers take priority for artwork thumbs.
    let mut custom_cover: HashMap<i64, i64> = HashMap::new();
    if let Ok(mut st) = conn.prepare("SELECT class_id, artwork_id FROM species_cover WHERE artwork_id IS NOT NULL")
        && let Ok(rows) = st.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)))
    {
        for (cid, aid) in rows.flatten() {
            custom_cover.insert(cid, aid);
        }
    }

    let (art_sql, rec_sql, filter_param): (&str, &str, Option<&str>) = match region_code.filter(|s| !s.is_empty()) {
        Some(code) if code.contains('-') => (
            "SELECT id, class_id, shot_at, is_flying FROM artwork WHERE region = ?1 ORDER BY rating DESC, COALESCE(shot_at, archived_at) DESC, id DESC",
            "SELECT id, class_id, shot_at, is_flying FROM field_record WHERE region = ?1 ORDER BY COALESCE(rating, 0) DESC, COALESCE(shot_at, recorded_at) DESC, id DESC",
            Some(code),
        ),
        Some(code) => (
            "SELECT id, class_id, shot_at, is_flying FROM artwork WHERE country = ?1 ORDER BY rating DESC, COALESCE(shot_at, archived_at) DESC, id DESC",
            "SELECT id, class_id, shot_at, is_flying FROM field_record WHERE country = ?1 ORDER BY COALESCE(rating, 0) DESC, COALESCE(shot_at, recorded_at) DESC, id DESC",
            Some(code),
        ),
        None => (
            "SELECT id, class_id, shot_at, is_flying FROM artwork ORDER BY rating DESC, COALESCE(shot_at, archived_at) DESC, id DESC",
            "SELECT id, class_id, shot_at, is_flying FROM field_record ORDER BY COALESCE(rating, 0) DESC, COALESCE(shot_at, recorded_at) DESC, id DESC",
            None,
        ),
    };

    {
        let mut st = conn.prepare(art_sql).map_err(|e| e.to_string())?;
        let mut rows = match filter_param {
            Some(c) => st.query([c]).map_err(|e| e.to_string())?,
            None => st.query([]).map_err(|e| e.to_string())?,
        };
        while let Some(r) = rows.next().map_err(|e| e.to_string())? {
            let id: i64 = r.get(0).map_err(|e| e.to_string())?;
            let cid: i64 = r.get(1).map_err(|e| e.to_string())?;
            let shot: Option<String> = r.get(2).map_err(|e| e.to_string())?;
            let flying = r.get::<_, i64>(3).unwrap_or(0) != 0;
            let entry = map.entry(cid).or_default();
            entry.artwork_count += 1;
            entry.has_flying |= flying;
            if entry.best_artwork.is_none() {
                entry.best_artwork = Some(id);
            }
            if let Some(s) = shot
                && entry.first_shot_at.as_deref().is_none_or(|cur| s.as_str() < cur)
            {
                entry.first_shot_at = Some(s);
            }
        }
    }

    // Apply explicit species covers when no region filter restricts which artwork is shown.
    if filter_param.is_none() {
        for (cid, aid) in custom_cover {
            if let Some(entry) = map.get_mut(&cid) {
                entry.best_artwork = Some(aid);
            }
        }
    }

    {
        let mut st = conn.prepare(rec_sql).map_err(|e| e.to_string())?;
        let mut rows = match filter_param {
            Some(c) => st.query([c]).map_err(|e| e.to_string())?,
            None => st.query([]).map_err(|e| e.to_string())?,
        };
        while let Some(r) = rows.next().map_err(|e| e.to_string())? {
            let id: i64 = r.get(0).map_err(|e| e.to_string())?;
            let cid: i64 = r.get(1).map_err(|e| e.to_string())?;
            let shot: Option<String> = r.get(2).map_err(|e| e.to_string())?;
            let flying = r.get::<_, i64>(3).unwrap_or(0) != 0;
            let entry = map.entry(cid).or_default();
            entry.record_count += 1;
            entry.has_flying |= flying;
            if entry.best_record.is_none() {
                entry.best_record = Some(id);
            }
            if let Some(s) = shot
                && entry.first_shot_at.as_deref().is_none_or(|cur| s.as_str() < cur)
            {
                entry.first_shot_at = Some(s);
            }
        }
    }

    Ok(map)
}

pub fn tree_overview(db: &AtlasDb, scope: TreeScope, region_code: Option<&str>) -> Result<TreeOverview, String> {
    let conn = db.lock();
    let status_map = load_status_map(&conn, region_code)?;

    let mut stmt = conn
        .prepare(
            "SELECT t.class_id, COALESCE(t.order_sci, 'OTHER'), t.order_zh, COALESCE(t.family_sci, 'Other'),
                    COALESCE(t.ioc_sort, 999999)
             FROM ref.taxon t
             JOIN ref.species s ON s.class_id = t.class_id
             ORDER BY COALESCE(t.ioc_sort, 999999), t.class_id",
        )
        .map_err(|e| e.to_string())?;

    struct OrderAcc {
        order_zh: Option<String>,
        sort_key: i64,
        total_species: usize,
        families: std::collections::HashSet<String>,
        lit_families: std::collections::HashSet<String>,
        mastered: usize,
        record_only: usize,
        covers: Vec<ThumbRef>,
    }

    let mut orders: BTreeMap<String, OrderAcc> = BTreeMap::new();
    let mut total_species = 0usize;
    let mut mastered_species = 0usize;
    let mut record_only_species = 0usize;

    let rows = stmt
        .query_map([], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, Option<String>>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, i64>(4)?,
            ))
        })
        .map_err(|e| e.to_string())?;

    for row in rows.flatten() {
        let (cid, order_sci, order_zh, family_sci, sort) = row;
        total_species += 1;
        let acc = orders.entry(order_sci).or_insert_with(|| OrderAcc {
            order_zh: order_zh.clone(),
            sort_key: sort,
            total_species: 0,
            families: Default::default(),
            lit_families: Default::default(),
            mastered: 0,
            record_only: 0,
            covers: Vec::new(),
        });
        if acc.order_zh.is_none() {
            acc.order_zh = order_zh;
        }
        acc.sort_key = acc.sort_key.min(sort);
        acc.total_species += 1;
        acc.families.insert(family_sci.clone());

        if let Some(st) = status_map.get(&cid) {
            match st.state(scope) {
                LightState::Mastered => {
                    acc.mastered += 1;
                    mastered_species += 1;
                    acc.lit_families.insert(family_sci);
                    if acc.covers.len() < 4
                        && let Some(c) = st.cover(scope)
                    {
                        acc.covers.push(c);
                    }
                }
                LightState::RecordOnly => {
                    acc.record_only += 1;
                    record_only_species += 1;
                    acc.lit_families.insert(family_sci);
                    if acc.covers.len() < 4
                        && let Some(c) = st.cover(scope)
                    {
                        acc.covers.push(c);
                    }
                }
                LightState::Unlit => {}
            }
        }
    }

    let total_families: usize = orders.values().map(|o| o.families.len()).sum();
    let lit_families: usize = orders.values().map(|o| o.lit_families.len()).sum();
    let mut order_nodes: Vec<OrderNode> = orders
        .into_iter()
        .map(|(order_sci, acc)| OrderNode {
            order_sci,
            order_zh: acc.order_zh,
            sort_key: acc.sort_key,
            total_species: acc.total_species,
            family_count: acc.families.len(),
            mastered_species: acc.mastered,
            record_only_species: acc.record_only,
            covers: acc.covers,
        })
        .collect();
    order_nodes.sort_by(|a, b| (a.sort_key, &a.order_sci).cmp(&(b.sort_key, &b.order_sci)));
    let lit_orders = order_nodes.iter().filter(|o| o.mastered_species + o.record_only_species > 0).count();

    Ok(TreeOverview {
        total_species,
        total_orders: order_nodes.len(),
        total_families,
        mastered_species,
        record_only_species,
        lit_orders,
        lit_families,
        orders: order_nodes,
    })
}

pub fn tree_families(
    db: &AtlasDb,
    order_sci: Option<&str>,
    scope: TreeScope,
    region_code: Option<&str>,
) -> Result<Vec<FamilyNode>, String> {
    let conn = db.lock();
    let status_map = load_status_map(&conn, region_code)?;

    let sql = if order_sci.is_some() {
        "SELECT t.class_id, COALESCE(t.order_sci, 'OTHER'), t.order_zh, COALESCE(t.family_sci, 'Other'),
                t.family_en, t.family_zh, COALESCE(t.genus, 'Other'), COALESCE(t.ioc_sort, 999999)
         FROM ref.taxon t JOIN ref.species s ON s.class_id = t.class_id
         WHERE COALESCE(t.order_sci, 'OTHER') = ?1
         ORDER BY COALESCE(t.ioc_sort, 999999), t.class_id"
    } else {
        "SELECT t.class_id, COALESCE(t.order_sci, 'OTHER'), t.order_zh, COALESCE(t.family_sci, 'Other'),
                t.family_en, t.family_zh, COALESCE(t.genus, 'Other'), COALESCE(t.ioc_sort, 999999)
         FROM ref.taxon t JOIN ref.species s ON s.class_id = t.class_id
         ORDER BY COALESCE(t.ioc_sort, 999999), t.class_id"
    };

    let mut stmt = conn.prepare(sql).map_err(|e| e.to_string())?;
    let mut rows = match order_sci {
        Some(o) => stmt.query([o]).map_err(|e| e.to_string())?,
        None => stmt.query([]).map_err(|e| e.to_string())?,
    };

    struct FamAcc {
        order_sci: String,
        order_zh: Option<String>,
        family_en: Option<String>,
        family_zh: Option<String>,
        sort_key: i64,
        total_species: usize,
        genera: std::collections::HashSet<String>,
        mastered: usize,
        record_only: usize,
        covers: Vec<ThumbRef>,
    }

    let mut fams: BTreeMap<String, FamAcc> = BTreeMap::new();
    while let Some(r) = rows.next().map_err(|e| e.to_string())? {
        let cid: i64 = r.get(0).map_err(|e| e.to_string())?;
        let o_sci: String = r.get(1).map_err(|e| e.to_string())?;
        let o_zh: Option<String> = r.get(2).map_err(|e| e.to_string())?;
        let f_sci: String = r.get(3).map_err(|e| e.to_string())?;
        let f_en: Option<String> = r.get(4).map_err(|e| e.to_string())?;
        let f_zh: Option<String> = r.get(5).map_err(|e| e.to_string())?;
        let genus: String = r.get(6).map_err(|e| e.to_string())?;
        let sort: i64 = r.get(7).map_err(|e| e.to_string())?;

        let acc = fams.entry(f_sci).or_insert_with(|| FamAcc {
            order_sci: o_sci,
            order_zh: o_zh,
            family_en: f_en,
            family_zh: f_zh,
            sort_key: sort,
            total_species: 0,
            genera: Default::default(),
            mastered: 0,
            record_only: 0,
            covers: Vec::new(),
        });
        acc.sort_key = acc.sort_key.min(sort);
        acc.total_species += 1;
        acc.genera.insert(genus);

        if let Some(st) = status_map.get(&cid) {
            match st.state(scope) {
                LightState::Mastered => {
                    acc.mastered += 1;
                    if acc.covers.len() < 4
                        && let Some(c) = st.cover(scope)
                    {
                        acc.covers.push(c);
                    }
                }
                LightState::RecordOnly => {
                    acc.record_only += 1;
                    if acc.covers.len() < 4
                        && let Some(c) = st.cover(scope)
                    {
                        acc.covers.push(c);
                    }
                }
                LightState::Unlit => {}
            }
        }
    }

    let mut out: Vec<FamilyNode> = fams
        .into_iter()
        .map(|(family_sci, acc)| FamilyNode {
            order_sci: acc.order_sci,
            order_zh: acc.order_zh,
            family_sci,
            family_en: acc.family_en,
            family_zh: acc.family_zh,
            sort_key: acc.sort_key,
            total_species: acc.total_species,
            genus_count: acc.genera.len(),
            mastered_species: acc.mastered,
            record_only_species: acc.record_only,
            covers: acc.covers,
        })
        .collect();
    out.sort_by(|a, b| (a.sort_key, &a.family_sci).cmp(&(b.sort_key, &b.family_sci)));
    Ok(out)
}

pub fn tree_family_species(
    db: &AtlasDb,
    family_sci: &str,
    scope: TreeScope,
    region_code: Option<&str>,
) -> Result<Vec<GenusNode>, String> {
    let conn = db.lock();
    let status_map = load_status_map(&conn, region_code)?;

    let mut stmt = conn
        .prepare(
            "SELECT s.class_id, s.en, s.zh, s.zh_tw, s.sci,
                    t.order_sci, t.order_zh, t.family_sci, t.family_zh, t.family_en,
                    COALESCE(t.genus, 'Other'), t.genus_zh, t.ioc_sort,
                    r.iucn, r.gbif_rarity_100, r.china_protection
             FROM ref.taxon t
             JOIN ref.species s ON s.class_id = t.class_id
             LEFT JOIN ref.rarity r ON r.class_id = s.class_id
             WHERE COALESCE(t.family_sci, 'Other') = ?1
             ORDER BY COALESCE(t.ioc_sort, 999999), s.class_id",
        )
        .map_err(|e| e.to_string())?;

    let rows = stmt
        .query_map([family_sci], |r| {
            let genus: String = r.get(10)?;
            Ok((
                genus.clone(),
                SpeciesInfo {
                    class_id: r.get(0)?,
                    en: r.get(1)?,
                    zh: r.get(2)?,
                    zh_tw: r.get(3)?,
                    sci: r.get(4)?,
                    order_sci: r.get(5)?,
                    order_zh: r.get(6)?,
                    family_sci: r.get(7)?,
                    family_zh: r.get(8)?,
                    family_en: r.get(9)?,
                    genus: Some(genus),
                    genus_zh: r.get(11)?,
                    ioc_sort: r.get(12)?,
                    iucn: r.get(13)?,
                    gbif_rarity: r.get(14)?,
                    china_protection: r.get(15)?,
                },
            ))
        })
        .map_err(|e| e.to_string())?;

    let mut genera: BTreeMap<String, GenusNode> = BTreeMap::new();
    for (genus, sp) in rows.flatten() {
        let sort = sp.ioc_sort.unwrap_or(999_999);
        let st = status_map.get(&sp.class_id);
        let state = st.map_or(LightState::Unlit, |s| s.state(scope));
        let node = TreeSpeciesNode {
            species: sp.clone(),
            state,
            artwork_count: st.map_or(0, |s| s.artwork_count),
            record_count: st.map_or(0, |s| s.record_count),
            has_flying: st.is_some_and(|s| s.has_flying),
            first_shot_at: st.and_then(|s| s.first_shot_at.clone()),
            cover: st.and_then(|s| s.cover(scope)),
        };

        let g = genera.entry(genus.clone()).or_insert_with(|| GenusNode {
            genus,
            genus_zh: sp.genus_zh.clone(),
            sort_key: sort,
            total_species: 0,
            mastered_species: 0,
            record_only_species: 0,
            species: Vec::new(),
        });
        g.sort_key = g.sort_key.min(sort);
        g.total_species += 1;
        match state {
            LightState::Mastered => g.mastered_species += 1,
            LightState::RecordOnly => g.record_only_species += 1,
            LightState::Unlit => {}
        }
        g.species.push(node);
    }

    let mut out: Vec<GenusNode> = genera.into_values().collect();
    out.sort_by(|a, b| (a.sort_key, &a.genus).cmp(&(b.sort_key, &b.genus)));
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testutil::TempDir;

    #[test]
    fn tree_counts_mastered_and_record_only_by_scope() {
        let dir = TempDir::new("atlas-tree");
        let db = AtlasDb::open_test(dir.path().join("rec"));
        {
            let conn = db.lock();
            conn.execute(
                "INSERT INTO artwork(content_hash, file_rel, orig_filename, file_ext, file_size, class_id, archived_at, country, region)
                 VALUES ('h1', 'a.jpg', 'a.jpg', 'jpg', 100, 102, '2026-10-26T00:00:00Z', 'AU', 'AU-VIC')",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO field_record(record_key, class_id, recorded_at, thumb_rel, country, region)
                 VALUES ('r1', 103, '2026-10-26T00:00:00Z', 'r1.jpg', 'AU', 'AU-VIC')",
                [],
            )
            .unwrap();
        }

        let all = tree_overview(&db, TreeScope::All, None).unwrap();
        assert_eq!(all.total_species, 5);
        assert_eq!(all.mastered_species, 1);
        assert_eq!(all.record_only_species, 1);
        assert_eq!(all.lit_orders, 1);

        let art_only = tree_overview(&db, TreeScope::ArtworkOnly, None).unwrap();
        assert_eq!(art_only.mastered_species, 1);
        assert_eq!(art_only.record_only_species, 0);

        let genera = tree_family_species(&db, "Alcedinidae", TreeScope::All, None).unwrap();
        assert_eq!(genera.len(), 2);
        assert_eq!(genera[0].species[0].state, LightState::Mastered);
        assert_eq!(genera[1].species[0].state, LightState::RecordOnly);
    }

    /// 只看一个地区：三层数据都只算那里的，且与地图给出的各地区鸟种数一致。
    /// One region only: all three levels count its birds alone and agree with the map's numbers.
    #[test]
    fn a_region_counts_its_own_birds_only() {
        let dir = TempDir::new("atlas-tree-region");
        let db = AtlasDb::open_test(dir.path().join("rec"));
        for (key, id, country, region) in
            [("a", 102, "AU", Some("AU-VIC")), ("b", 102, "AU", Some("AU-NSW")), ("c", 103, "AU", Some("AU-NSW")), ("d", 104, "AU", None)]
        {
            db.lock()
                .execute(
                    "INSERT INTO field_record(record_key, class_id, recorded_at, thumb_rel, country, region)
                     VALUES (?1, ?2, '2026-10-26T00:00:00Z', ?1, ?3, ?4)",
                    rusqlite::params![key, id, country, region],
                )
                .unwrap();
        }
        let lit = |code| tree_overview(&db, TreeScope::All, Some(code)).unwrap().record_only_species;
        assert_eq!([lit("AU"), lit("AU-VIC"), lit("AU-NSW"), lit("CN")], [3, 1, 2, 0]);
        let map = super::super::region_map::compute_map_stats(&db, None).unwrap();
        for r in map.regions.iter().filter(|r| r.record_only_species > 0) {
            assert_eq!(lit(&r.code), r.record_only_species, "{}", r.code);
        }

        let fams = tree_families(&db, None, TreeScope::All, Some("AU-VIC")).unwrap();
        assert_eq!(fams.iter().map(|f| f.record_only_species).sum::<usize>(), 1);
        let genera = tree_family_species(&db, "Alcedinidae", TreeScope::All, Some("AU-VIC")).unwrap();
        let states: Vec<_> = genera.iter().flat_map(|g| &g.species).map(|s| s.state).collect();
        assert_eq!(states, [LightState::RecordOnly, LightState::Unlit]);
    }
}
