//! Regional Needs calculator — ported 1:1 from SuperBirdCount's `RegionNeedsCalculator`
//! and `RegionChecklist`, upgraded with 4 photographer-centric states:
//! `Mastered` (finished artwork), `RecordOnly` (upgrade candidate), `Missing` (sorted by
//! GBIF rarity so the easiest nearby birds come first), and `Vagrant` (bonus species
//! outside the regular regional checklist).

use std::collections::{BTreeMap, HashMap};

use rusqlite::{OptionalExtension, params};
use serde::Serialize;

use crate::species_ref::{SpeciesInfo, region_name, species};

use super::db::AtlasDb;
use super::tree::ThumbRef;

const MIN_SHARE: f64 = 1e-6;

#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum RegionSpeciesState {
    Mastered,
    RecordOnly,
    Missing,
    Vagrant,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct RegionSpeciesEntry {
    pub species: SpeciesInfo,
    pub state: RegionSpeciesState,
    pub artwork_count: usize,
    pub record_count: usize,
    pub gbif_records: Option<i64>,
    /// 在本地区常见种里按记录数的百分位（100 = 记录最多）；没有本地频次时为空。
    /// Percentile by record count among this region's regular species (100 = most recorded).
    pub commonness: Option<u8>,
    pub cover: Option<ThumbRef>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct RegionTaxonGroup {
    pub id: String,
    pub title_zh: Option<String>,
    pub title_en: Option<String>,
    pub title_sci: String,
    pub sort_key: i64,
    pub mastered_count: usize,
    pub record_only_count: usize,
    pub total_count: usize,
    pub species: Vec<RegionSpeciesEntry>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct RegionNeedsSnapshot {
    pub region: String,
    pub region_name_en: Option<String>,
    pub region_name_zh: Option<String>,
    pub is_unfiltered: bool,
    pub mastered_count: usize,
    pub record_only_count: usize,
    pub total_count: usize,
    pub families: Vec<RegionTaxonGroup>,
    pub genera: Vec<RegionTaxonGroup>,
    /// All missing regular species, the most recorded in this region first.
    pub missing_by_rarity: Vec<RegionSpeciesEntry>,
    /// Regular species that only have a right-clicked field record (awaiting finished artwork).
    pub upgrade_list: Vec<RegionSpeciesEntry>,
    /// Species recorded in this region that are outside the regular checklist.
    pub vagrants: Vec<RegionSpeciesEntry>,
}

/// Same tiered minimum-record floor as SuperBirdCount's `RegionChecklist.minRecords`.
pub fn min_records(region_total: i64) -> i64 {
    if region_total < 100_000 {
        1
    } else if region_total < 1_000_000 {
        2
    } else {
        3
    }
}

/// Whether a species with GBIF count `records` belongs to the regular regional checklist.
pub fn is_regular_species(records: Option<i64>, region_total: Option<i64>) -> bool {
    let Some(total) = region_total.filter(|&t| t > 0) else {
        return true;
    };
    let Some(n) = records else {
        // Unmatched scientific name in GBIF → always keep in regular list.
        return true;
    };
    let threshold = (min_records(total) as f64).max((total as f64) * MIN_SHARE);
    (n as f64) >= threshold
}

/// `year` 只点亮那一年拍的，此时「缺」的是那年没拍的，不等于从没拍过；`None` 是全部。
/// With a `year` only its photos light species, so "missing" then means missing that year, not never seen.
pub fn compute_region_needs(db: &AtlasDb, region_code: &str, year: Option<&str>) -> Result<RegionNeedsSnapshot, String> {
    let conn = db.lock();

    let reg_names = region_name(&conn, region_code);
    let region_total: Option<i64> = conn
        .query_row("SELECT records FROM ref.region_total WHERE region = ?1", [region_code], |r| r.get(0))
        .optional()
        .map_err(|e| e.to_string())?;
    let is_unfiltered = region_total.is_none_or(|t| t <= 0);

    // 1. Load regular checklist for `region_code`.
    let mut regular_map: HashMap<i64, (SpeciesInfo, Option<i64>)> = HashMap::new();
    {
        let mut stmt = conn
            .prepare("SELECT class_id, records FROM ref.region_species WHERE region = ?1")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([region_code], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, Option<i64>>(1)?)))
            .map_err(|e| e.to_string())?;
        for (cid, recs) in rows.flatten() {
            if !is_regular_species(recs, region_total) {
                continue;
            }
            if let Some(sp) = species(&conn, cid)
                && sp.family_sci.is_some()
                && sp.genus.is_some()
            {
                regular_map.insert(cid, (sp, recs));
            }
        }
    }

    // 2. Collect user artworks and field records belonging to `region_code`.
    #[derive(Default)]
    struct Seen {
        artworks: usize,
        records: usize,
        cover_art: Option<i64>,
        cover_rec: Option<i64>,
    }
    let mut seen_map: HashMap<i64, Seen> = HashMap::new();
    let is_subnational = region_code.contains('-');
    let art_sql = if is_subnational {
        "SELECT id, class_id FROM artwork WHERE region = ?1 AND (?2 IS NULL OR substr(shot_at, 1, 4) = ?2) ORDER BY rating DESC, COALESCE(shot_at, archived_at) DESC, id DESC"
    } else {
        "SELECT id, class_id FROM artwork WHERE country = ?1 AND (?2 IS NULL OR substr(shot_at, 1, 4) = ?2) ORDER BY rating DESC, COALESCE(shot_at, archived_at) DESC, id DESC"
    };
    let rec_sql = if is_subnational {
        "SELECT id, class_id FROM field_record WHERE region = ?1 AND (?2 IS NULL OR substr(shot_at, 1, 4) = ?2) ORDER BY COALESCE(rating, 0) DESC, COALESCE(shot_at, recorded_at) DESC, id DESC"
    } else {
        "SELECT id, class_id FROM field_record WHERE country = ?1 AND (?2 IS NULL OR substr(shot_at, 1, 4) = ?2) ORDER BY COALESCE(rating, 0) DESC, COALESCE(shot_at, recorded_at) DESC, id DESC"
    };

    {
        let mut st = conn.prepare(art_sql).map_err(|e| e.to_string())?;
        let rows = st.query_map(params![region_code, year], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?))).map_err(|e| e.to_string())?;
        for (aid, cid) in rows.flatten() {
            let e = seen_map.entry(cid).or_default();
            e.artworks += 1;
            if e.cover_art.is_none() {
                e.cover_art = Some(aid);
            }
        }
    }
    {
        let mut st = conn.prepare(rec_sql).map_err(|e| e.to_string())?;
        let rows = st.query_map(params![region_code, year], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?))).map_err(|e| e.to_string())?;
        for (rid, cid) in rows.flatten() {
            let e = seen_map.entry(cid).or_default();
            e.records += 1;
            if e.cover_rec.is_none() {
                e.cover_rec = Some(rid);
            }
        }
    }

    // 3. Build species entries (regular + vagrants).
    let mut counts: Vec<i64> = regular_map.values().filter_map(|(_, n)| *n).collect();
    counts.sort_unstable();
    let commonness =
        |n: Option<i64>| n.map(|n| (counts.partition_point(|&c| c <= n) * 100 / counts.len()) as u8);
    let mut all: Vec<RegionSpeciesEntry> = Vec::with_capacity(regular_map.len() + seen_map.len());
    for (cid, (sp, gbif_records)) in &regular_map {
        let s = seen_map.get(cid);
        let (state, cover) = match s {
            Some(x) if x.artworks > 0 => (RegionSpeciesState::Mastered, x.cover_art.map(|id| ThumbRef { kind: "a", id })),
            Some(x) if x.records > 0 => (RegionSpeciesState::RecordOnly, x.cover_rec.map(|id| ThumbRef { kind: "r", id })),
            _ => (RegionSpeciesState::Missing, None),
        };
        all.push(RegionSpeciesEntry {
            species: sp.clone(),
            state,
            artwork_count: s.map_or(0, |x| x.artworks),
            record_count: s.map_or(0, |x| x.records),
            gbif_records: *gbif_records,
            commonness: commonness(*gbif_records),
            cover,
        });
    }
    for (cid, s) in &seen_map {
        if regular_map.contains_key(cid) {
            continue;
        }
        let Some(sp) = species(&conn, *cid) else { continue };
        let cover = s
            .cover_art
            .map(|id| ThumbRef { kind: "a", id })
            .or_else(|| s.cover_rec.map(|id| ThumbRef { kind: "r", id }));
        all.push(RegionSpeciesEntry {
            species: sp,
            state: RegionSpeciesState::Vagrant,
            artwork_count: s.artworks,
            record_count: s.records,
            gbif_records: None,
            commonness: None,
            cover,
        });
    }

    all.sort_by_key(|e| (e.species.ioc_sort.unwrap_or(999_999), e.species.class_id));

    // 4. Group by family and genus (exclude vagrant-only groups from regular list).
    let mut fam_map: BTreeMap<String, RegionTaxonGroup> = BTreeMap::new();
    let mut gen_map: BTreeMap<String, RegionTaxonGroup> = BTreeMap::new();

    for entry in &all {
        let sort = entry.species.ioc_sort.unwrap_or(999_999);
        if let Some(f_sci) = entry.species.family_sci.as_deref() {
            let g = fam_map.entry(f_sci.to_string()).or_insert_with(|| RegionTaxonGroup {
                id: f_sci.to_string(),
                title_zh: entry.species.family_zh.clone(),
                title_en: entry.species.family_en.clone(),
                title_sci: f_sci.to_string(),
                sort_key: sort,
                mastered_count: 0,
                record_only_count: 0,
                total_count: 0,
                species: Vec::new(),
            });
            g.sort_key = g.sort_key.min(sort);
            match entry.state {
                RegionSpeciesState::Mastered => {
                    g.mastered_count += 1;
                    g.total_count += 1;
                }
                RegionSpeciesState::RecordOnly => {
                    g.record_only_count += 1;
                    g.total_count += 1;
                }
                RegionSpeciesState::Missing => {
                    g.total_count += 1;
                }
                RegionSpeciesState::Vagrant => {}
            }
            g.species.push(entry.clone());
        }
        if let Some(genus) = entry.species.genus.as_deref() {
            let g = gen_map.entry(genus.to_string()).or_insert_with(|| RegionTaxonGroup {
                id: genus.to_string(),
                title_zh: entry.species.genus_zh.clone(),
                title_en: None,
                title_sci: genus.to_string(),
                sort_key: sort,
                mastered_count: 0,
                record_only_count: 0,
                total_count: 0,
                species: Vec::new(),
            });
            g.sort_key = g.sort_key.min(sort);
            match entry.state {
                RegionSpeciesState::Mastered => {
                    g.mastered_count += 1;
                    g.total_count += 1;
                }
                RegionSpeciesState::RecordOnly => {
                    g.record_only_count += 1;
                    g.total_count += 1;
                }
                RegionSpeciesState::Missing => {
                    g.total_count += 1;
                }
                RegionSpeciesState::Vagrant => {}
            }
            g.species.push(entry.clone());
        }
    }

    let mut families: Vec<RegionTaxonGroup> = fam_map.into_values().filter(|g| g.total_count > 0).collect();
    families.sort_by(|a, b| (a.sort_key, &a.id).cmp(&(b.sort_key, &b.id)));
    let mut genera: Vec<RegionTaxonGroup> = gen_map.into_values().filter(|g| g.total_count > 0).collect();
    genera.sort_by(|a, b| (a.sort_key, &a.id).cmp(&(b.sort_key, &b.id)));

    let mut missing_by_rarity: Vec<RegionSpeciesEntry> =
        all.iter().filter(|e| e.state == RegionSpeciesState::Missing).cloned().collect();
    // 当地记录多的在前；没有本地频次的排后面，再按全球稀有度。
    // Most recorded here first; species without a local count go last, ordered by global rarity.
    missing_by_rarity.sort_by(|a, b| {
        let ra = a.species.gbif_rarity.unwrap_or(f64::INFINITY);
        let rb = b.species.gbif_rarity.unwrap_or(f64::INFINITY);
        b.gbif_records
            .cmp(&a.gbif_records)
            .then_with(|| ra.total_cmp(&rb))
            .then_with(|| a.species.ioc_sort.unwrap_or(999_999).cmp(&b.species.ioc_sort.unwrap_or(999_999)))
            .then_with(|| a.species.class_id.cmp(&b.species.class_id))
    });

    let upgrade_list: Vec<RegionSpeciesEntry> =
        all.iter().filter(|e| e.state == RegionSpeciesState::RecordOnly).cloned().collect();
    let vagrants: Vec<RegionSpeciesEntry> =
        all.iter().filter(|e| e.state == RegionSpeciesState::Vagrant).cloned().collect();

    let mastered_count = all.iter().filter(|e| e.state == RegionSpeciesState::Mastered).count();
    let record_only_count = upgrade_list.len();

    Ok(RegionNeedsSnapshot {
        region: region_code.to_string(),
        region_name_en: reg_names.as_ref().map(|(en, _)| en.clone()),
        region_name_zh: reg_names.as_ref().map(|(_, zh)| zh.clone()),
        is_unfiltered,
        mastered_count,
        record_only_count,
        total_count: regular_map.len(),
        families,
        genera,
        missing_by_rarity,
        upgrade_list,
        vagrants,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testutil::TempDir;

    #[test]
    fn region_needs_filters_vagrants_and_sorts_missing_by_rarity() {
        let dir = TempDir::new("atlas-needs");
        let db = AtlasDb::open_test(dir.path().join("rec"));
        // In fixture for AU (total = 2,000,000 => threshold = max(3, 2.0) = 3):
        // 101 (5000), 102 (80000), 103 (12000), 105 (NULL -> kept) => 4 regular species.
        // 104 has records=1 (<3) => excluded from regular list (becomes vagrant if seen!).
        {
            let conn = db.lock();
            conn.execute(
                "INSERT INTO artwork(content_hash, file_rel, orig_filename, file_ext, file_size, class_id, archived_at, country, region)
                 VALUES ('h1', 'a.jpg', 'a.jpg', 'jpg', 100, 102, '2026-10-26T00:00:00Z', 'AU', 'AU-VIC'),
                        ('h2', 'b.jpg', 'b.jpg', 'jpg', 100, 104, '2026-10-26T00:00:00Z', 'AU', 'AU-VIC')",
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

        let snap = compute_region_needs(&db, "AU", None).unwrap();
        assert!(!snap.is_unfiltered);
        assert_eq!(snap.total_count, 4);
        assert_eq!(snap.mastered_count, 1); // 102
        assert_eq!(snap.record_only_count, 1); // 103
        assert_eq!(snap.upgrade_list.len(), 1);
        assert_eq!(snap.upgrade_list[0].species.class_id, 103);
        assert_eq!(snap.vagrants.len(), 1);
        assert_eq!(snap.vagrants[0].species.class_id, 104);

        // 缺的两种：101 本地有记录（全球稀有度 18.9），105 没有本地频次（全球 5.2）。
        // 按本地常见度，101 在前。
        // Of the two missing, 101 has local records and 105 none, so 101 comes first
        // although 105 is the commoner bird worldwide.
        assert_eq!(snap.missing_by_rarity.len(), 2);
        assert_eq!(snap.missing_by_rarity[0].species.class_id, 101);
        assert_eq!(snap.missing_by_rarity[1].species.class_id, 105);
        // 本地频次 5000 / 12000 / 80000 里最少的一种 / The least recorded of the three with counts.
        assert_eq!(snap.missing_by_rarity[0].commonness, Some(33));
        assert_eq!(snap.missing_by_rarity[1].commonness, None);
    }

    #[test]
    fn needs_for_one_year_only_light_that_years_birds() {
        let dir = TempDir::new("atlas-needs-year");
        let db = AtlasDb::open_test(dir.path().join("rec"));
        db.lock()
            .execute(
                "INSERT INTO artwork(content_hash, file_rel, orig_filename, file_ext, file_size, class_id, shot_at, archived_at, country)
                 VALUES ('h1', 'a.jpg', 'a.jpg', 'jpg', 100, 102, '2025-06-01T08:00:00', '2026-12-01T00:00:00Z', 'AU'),
                        ('h2', 'b.jpg', 'b.jpg', 'jpg', 100, 101, '2026-06-01T08:00:00', '2026-12-01T00:00:00Z', 'AU')",
                [],
            )
            .unwrap();
        assert_eq!(compute_region_needs(&db, "AU", Some("2026")).unwrap().mastered_count, 1);
        let all = compute_region_needs(&db, "AU", None).unwrap();
        assert_eq!(all.mastered_count, 2);
        assert!(all.missing_by_rarity.iter().all(|e| ![101, 102].contains(&e.species.class_id)));
    }
}
