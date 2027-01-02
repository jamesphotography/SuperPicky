//! 「回顾」分页的数字：某一年（或全部）拍了多少种、新增多少、在哪里拍的。只读。
//!
//! The numbers of the Recap page: species, first sightings and places of one year, or of all. Read-only.

use std::collections::{BTreeMap, HashMap, HashSet};

use rusqlite::Connection;
use serde::Serialize;

use crate::species_ref::{SpeciesInfo, species};

use super::db::AtlasDb;
use super::tree::ThumbRef;

/// 请求「全部年份」时传的值 / What callers pass to ask for every year.
pub(super) const ALL: &str = "all";

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Recap {
    /// 有照片的年份，新的在前 / Years with photos, newest first.
    pub years: Vec<String>,
    /// 实际给出的年份，`None` 是全部 / The year these numbers are for; `None` is all of them.
    pub year: Option<String>,
    pub species: usize,
    /// 首次出现在生命树里的鸟种，看全部时没有意义 / First seen in the atlas that year; absent for all years.
    pub new_species: Option<usize>,
    pub artworks: usize,
    pub records: usize,
    /// 鸟种多的在前 / Most species first.
    pub places: Vec<RecapPlace>,
    /// 这个范围里没有地点的张数 / Photos in range without a place.
    pub no_place: usize,
    /// 整个库里没有拍摄时间的张数 / Photos without a date, in the whole atlas.
    pub no_date: usize,
    /// 某年是 12 个月，全部是各个年份，都从早到晚 / Twelve months of a year, or the years; oldest first.
    pub bars: Vec<RecapBar>,
    /// 首见晚的在前 / Latest first sighting first.
    pub fresh: Vec<RecapSpecies>,
    /// 这个范围里的全部鸟种，按分类顺序 / Every species in range, in taxonomic order.
    pub seen: Vec<SpeciesInfo>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct RecapPlace {
    /// 有省州用省州，否则用国家 / The province where known, else the country.
    pub code: String,
    pub species: usize,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct RecapBar {
    /// `"01"`–`"12"`，或四位年份 / Or a four-digit year.
    pub key: String,
    pub species: usize,
    pub photos: usize,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct RecapSpecies {
    pub species: SpeciesInfo,
    pub cover: ThumbRef,
}

struct Row {
    kind: &'static str,
    id: i64,
    class_id: i64,
    shot_at: Option<String>,
    place: Option<String>,
}

/// 拍摄时间里的年份 / The year of a capture time.
pub(super) fn year_of(shot_at: &str) -> Option<&str> {
    shot_at.get(..4).filter(|y| y.bytes().all(|b| b.is_ascii_digit()))
}

impl Row {
    fn year(&self) -> Option<&str> {
        self.shot_at.as_deref().and_then(year_of)
    }

    fn month(&self) -> Option<&str> {
        self.shot_at.as_deref().and_then(|s| s.get(5..7))
    }
}

/// 每种鸟里最好的排最前，和开场动画一样。不连分类表：那里没有的鸟种也要算进来，数字才和地图一致。
/// Best of each species first, as in the opening. The taxonomy is not joined: species missing there still
/// count, as they do on the map.
const ROWS_SQL: &str = "
SELECT kind, id, class_id, shot_at, COALESCE(NULLIF(region, ''), NULLIF(country, '')) FROM (
    SELECT 'a' AS kind, a.id, a.class_id, a.shot_at, a.country, a.region, a.archived_at AS added_at,
           a.rating AS rating, (c.artwork_id IS NOT NULL) AS cover
    FROM artwork a LEFT JOIN species_cover c ON c.class_id = a.class_id AND c.artwork_id = a.id
    UNION ALL
    SELECT 'r', id, class_id, shot_at, country, region, recorded_at, COALESCE(rating, 0), 0 FROM field_record
)
ORDER BY cover DESC, kind, rating DESC, COALESCE(shot_at, added_at) DESC, id DESC";

/// 有照片的年份，新的在前 / Years with photos, newest first.
pub fn years(conn: &Connection) -> rusqlite::Result<Vec<String>> {
    conn.prepare(
        "SELECT DISTINCT substr(shot_at, 1, 4) AS y
         FROM (SELECT shot_at FROM artwork UNION ALL SELECT shot_at FROM field_record)
         WHERE y GLOB '[0-9][0-9][0-9][0-9]' ORDER BY y DESC",
    )?
    .query_map([], |r| r.get(0))?
    .collect()
}

/// `year`：`None` 是最近有成片的一年，`"all"` 是全部；没有照片的年份按默认处理。
/// `None` is the latest year with artworks and `"all"` is everything; a year without photos gives the default.
pub fn recap(db: &AtlasDb, year: Option<&str>) -> Result<Recap, String> {
    let conn = db.lock();
    let years = years(&conn).map_err(|e| e.to_string())?;
    let rows = load_rows(&conn).map_err(|e| e.to_string())?;
    let year: Option<String> = match year {
        Some(ALL) => None,
        Some(y) if years.iter().any(|known| known == y) => Some(y.to_string()),
        _ => rows
            .iter()
            .filter(|r| r.kind == "a")
            .filter_map(Row::year)
            .max()
            .map(str::to_string)
            .or_else(|| years.first().cloned()),
    };

    let in_range: Vec<&Row> = rows.iter().filter(|r| year.is_none() || r.year() == year.as_deref()).collect();
    let mut by_place: HashMap<&str, HashSet<i64>> = HashMap::new();
    let mut by_bar: BTreeMap<&str, (HashSet<i64>, usize)> = BTreeMap::new();
    const MONTHS: [&str; 12] = ["01", "02", "03", "04", "05", "06", "07", "08", "09", "10", "11", "12"];
    if year.is_some() {
        by_bar.extend(MONTHS.map(|m| (m, Default::default())));
    }
    for r in &in_range {
        if let Some(place) = r.place.as_deref() {
            by_place.entry(place).or_default().insert(r.class_id);
        }
        let key = if year.is_some() { r.month().filter(|m| MONTHS.contains(m)) } else { r.year() };
        if let Some(key) = key {
            let (species, photos) = by_bar.entry(key).or_default();
            species.insert(r.class_id);
            *photos += 1;
        }
    }
    let mut places: Vec<RecapPlace> =
        by_place.into_iter().map(|(code, sp)| RecapPlace { code: code.to_string(), species: sp.len() }).collect();
    places.sort_by(|a, b| b.species.cmp(&a.species).then_with(|| a.code.cmp(&b.code)));

    let fresh = year.as_deref().map(|y| first_seen_in(&rows, y));
    let ids: HashSet<i64> = in_range.iter().map(|r| r.class_id).collect();
    let mut seen: Vec<SpeciesInfo> = ids.iter().filter_map(|&id| species(&conn, id)).collect();
    seen.sort_by_key(|s| (s.ioc_sort.unwrap_or(i64::MAX), s.class_id));
    Ok(Recap {
        species: ids.len(),
        seen,
        new_species: fresh.as_ref().map(Vec::len),
        artworks: in_range.iter().filter(|r| r.kind == "a").count(),
        records: in_range.iter().filter(|r| r.kind == "r").count(),
        places,
        no_place: in_range.iter().filter(|r| r.place.is_none()).count(),
        no_date: rows.iter().filter(|r| r.year().is_none()).count(),
        bars: by_bar
            .into_iter()
            .map(|(key, (species, photos))| RecapBar { key: key.to_string(), species: species.len(), photos })
            .collect(),
        fresh: fresh
            .unwrap_or_default()
            .into_iter()
            .filter_map(|class_id| {
                let best = in_range.iter().find(|r| r.class_id == class_id)?;
                Some(RecapSpecies {
                    species: species(&conn, class_id)?,
                    cover: ThumbRef { kind: best.kind, id: best.id },
                })
            })
            .collect(),
        years,
        year,
    })
}

/// 最早一张拍在这一年的鸟种，首见晚的在前 / Species whose earliest photo is from `year`, latest first.
fn first_seen_in(rows: &[Row], year: &str) -> Vec<i64> {
    let mut first: HashMap<i64, &str> = HashMap::new();
    for r in rows.iter().filter(|r| r.year().is_some()) {
        let shot = r.shot_at.as_deref().unwrap_or_default();
        first.entry(r.class_id).and_modify(|f| *f = (*f).min(shot)).or_insert(shot);
    }
    let mut out: Vec<(&str, i64)> =
        first.into_iter().filter(|(_, shot)| shot.starts_with(year)).map(|(id, shot)| (shot, id)).collect();
    out.sort_unstable_by(|a, b| b.cmp(a));
    out.into_iter().map(|(_, id)| id).collect()
}

fn load_rows(conn: &Connection) -> rusqlite::Result<Vec<Row>> {
    conn.prepare(ROWS_SQL)?
        .query_map([], |r| {
            Ok(Row {
                kind: if r.get::<_, String>(0)? == "a" { "a" } else { "r" },
                id: r.get(1)?,
                class_id: r.get(2)?,
                shot_at: r.get(3)?,
                place: r.get(4)?,
            })
        })?
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::atlas::region_map::compute_map_stats;
    use crate::testutil::TempDir;
    use rusqlite::params;

    type Place<'a> = (Option<&'a str>, Option<&'a str>);
    const VIC: Place = (Some("AU"), Some("AU-VIC"));
    const NT: Place = (Some("AU"), Some("AU-NT"));

    fn art(db: &AtlasDb, id: i64, class_id: i64, shot: Option<&str>, (country, region): Place) {
        db.lock()
            .execute(
                "INSERT INTO artwork(id, content_hash, file_rel, orig_filename, file_ext, file_size,
                    class_id, shot_at, archived_at, country, region)
                 VALUES (?1, ?1, ?1, 'a.jpg', 'jpg', 1, ?2, ?3, '2027-01-01T00:00:00Z', ?4, ?5)",
                params![id, class_id, shot, country, region],
            )
            .unwrap();
    }

    fn rec(db: &AtlasDb, id: i64, class_id: i64, shot: Option<&str>, (country, region): Place) {
        db.lock()
            .execute(
                "INSERT INTO field_record(id, record_key, class_id, shot_at, recorded_at, thumb_rel, country, region)
                 VALUES (?1, ?1, ?2, ?3, '2027-01-01T00:00:00Z', 'r.jpg', ?4, ?5)",
                params![id, class_id, shot, country, region],
            )
            .unwrap();
    }

    fn two_years(db: &AtlasDb) {
        art(db, 1, 101, Some("2025-05-01T08:00:00"), VIC);
        art(db, 2, 101, Some("2026-02-01T08:00:00"), VIC);
        art(db, 3, 102, Some("2026-02-03T08:00:00"), NT);
        rec(db, 1, 102, Some("2026-03-01T08:00:00"), NT);
        // 日本没有省州数据 / Japan has no provinces in the reference.
        rec(db, 2, 103, Some("2026-03-02T08:00:00"), (Some("JP"), None));
    }

    #[test]
    fn a_year_counts_species_once_and_finds_first_sightings() {
        let dir = TempDir::new("atlas-recap-year");
        let db = AtlasDb::open_test(dir.path().join("rec"));
        two_years(&db);
        let r = recap(&db, Some("2026")).unwrap();
        assert_eq!(r.year.as_deref(), Some("2026"));
        assert_eq!((r.species, r.new_species, r.artworks, r.records), (3, Some(2), 2, 2));
        assert_eq!(r.fresh.iter().map(|f| f.species.class_id).collect::<Vec<_>>(), [103, 102]);
        assert_eq!((r.fresh[1].cover.kind, r.fresh[1].cover.id), ("a", 3));
        let mut seen: Vec<_> = r.seen.iter().map(|s| s.class_id).collect();
        seen.sort_unstable();
        assert_eq!(seen, [101, 102, 103]);
        let places: Vec<_> = r.places.iter().map(|p| (p.code.as_str(), p.species)).collect();
        assert_eq!(places, [("AU-NT", 1), ("AU-VIC", 1), ("JP", 1)]);
        assert_eq!((r.no_place, r.no_date), (0, 0));
        assert_eq!(r.bars.len(), 12);
        let bar = |i: usize| (r.bars[i].key.as_str(), r.bars[i].species, r.bars[i].photos);
        assert_eq!((bar(0), bar(1), bar(2)), (("01", 0, 0), ("02", 2, 2), ("03", 2, 2)));
    }

    #[test]
    fn the_default_is_the_latest_year_with_artworks() {
        let dir = TempDir::new("atlas-recap-default");
        let db = AtlasDb::open_test(dir.path().join("rec"));
        rec(&db, 1, 101, Some("2027-01-01T08:00:00"), VIC);
        let year = |asked| recap(&db, asked).unwrap().year;
        assert_eq!(year(None).as_deref(), Some("2027"));
        art(&db, 1, 101, Some("2025-05-01T08:00:00"), VIC);
        art(&db, 2, 102, Some("2026-05-01T08:00:00"), VIC);
        assert_eq!(year(None).as_deref(), Some("2026"));
        assert_eq!(recap(&db, None).unwrap().years, ["2027", "2026", "2025"]);
        // 看着的那一年被删空了 / The year being looked at has lost its last photo.
        assert_eq!(year(Some("2019")).as_deref(), Some("2026"));
    }

    #[test]
    fn undated_photos_only_count_in_all() {
        let dir = TempDir::new("atlas-recap-undated");
        let db = AtlasDb::open_test(dir.path().join("rec"));
        art(&db, 1, 101, None, (None, Some("")));
        let only = recap(&db, None).unwrap();
        assert_eq!((only.year.as_deref(), only.species), (None, 1));

        art(&db, 2, 102, Some("2026-05-01T08:00:00"), (Some("AU"), None));
        let year = recap(&db, Some("2026")).unwrap();
        assert_eq!((year.species, year.no_date, year.no_place), (1, 1, 0));
        let all = recap(&db, Some("all")).unwrap();
        assert_eq!((all.year.as_deref(), all.species, all.new_species), (None, 2, None));
        assert_eq!((all.no_date, all.no_place, all.fresh.len()), (1, 1, 0));
        assert_eq!(all.bars.iter().map(|b| b.key.as_str()).collect::<Vec<_>>(), ["2026"]);
    }

    #[test]
    fn an_empty_atlas_gives_an_empty_recap() {
        let dir = TempDir::new("atlas-recap-empty");
        let db = AtlasDb::open_test(dir.path().join("rec"));
        let r = recap(&db, None).unwrap();
        assert!(r.years.is_empty() && r.year.is_none() && r.bars.is_empty());
        assert_eq!(r.species, 0);
    }

    #[test]
    fn the_recap_and_the_map_agree() {
        let dir = TempDir::new("atlas-recap-map");
        let db = AtlasDb::open_test(dir.path().join("rec"));
        two_years(&db);
        for (asked, year) in [("all", None), ("2026", Some("2026")), ("2025", Some("2025"))] {
            let map = compute_map_stats(&db, year).unwrap();
            let species = recap(&db, Some(asked)).unwrap().species;
            assert_eq!(species, map.total_mastered_species + map.total_record_only_species, "{asked}");
        }
    }
}
