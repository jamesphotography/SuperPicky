//! Statistics over confirmed photos: overview, life list, year birds, months,
//! regions and single-species detail.
//!
//! A photo counts when `confirmation.class_id IS NOT NULL`; the species is
//! the confirmation's class, never SuperPicky's suggestion. Photos whose file
//! is gone (`present = 0`) still count. Every query returns empty/default
//! values on SQL errors rather than panicking.

use std::collections::HashMap;

use rusqlite::{Connection, params_from_iter};
use serde::{Deserialize, Serialize};

use super::catalog::Catalog;
use super::confirm::pending_count;

const MAX_DETAIL_PHOTOS: usize = 5_000;

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Overview {
    pub photos: usize,
    pub species: usize,
    pub countries: usize,
    pub this_year_species: usize,
    pub pending: usize,
    pub recent_life: Vec<LifeEntry>,
    pub top_species: Vec<SpeciesCount>,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LifeEntry {
    pub number: usize,
    pub class_id: i64,
    pub first_shot_at: Option<String>,
    pub first_country: Option<String>,
    pub first_region: Option<String>,
    pub photos: usize,
    pub best_rating: Option<i64>,
    pub best_photo_id: i64,
    pub flying: usize,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SpeciesCount {
    pub class_id: i64,
    pub photos: usize,
    pub best_photo_id: i64,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MonthStat {
    pub month: u32,
    pub life_new: usize,
    pub year_new: usize,
    pub photos: usize,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct YearStats {
    pub year: i32,
    pub species: usize,
    pub life_new: usize,
    pub months: Vec<MonthStat>,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RegionStat {
    /// `None` = unknown.
    pub code: Option<String>,
    pub species: usize,
    pub photos: usize,
    pub life_new: usize,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SpeciesDetail {
    pub class_id: i64,
    pub number: Option<usize>,
    pub first_shot_at: Option<String>,
    pub last_shot_at: Option<String>,
    pub days: usize,
    pub places: usize,
    pub best_rating: Option<i64>,
    pub flying: usize,
    /// All confirmed photos of the species; `photos` holds at most the first 5,000.
    pub photo_count: usize,
    pub photos: Vec<i64>,
}

#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum PhotoOrder {
    Time,
    Rating,
}

/// Best photo first: rating, aesthetic, head sharpness, then earliest, then id.
const BEST_ORDER: &str = "rating DESC NULLS LAST, aesthetic DESC NULLS LAST, head_sharp DESC NULLS LAST, \
                          shot_at ASC NULLS LAST, id ASC";

fn lock(cat: &Catalog) -> std::sync::MutexGuard<'_, Connection> {
    cat.conn.lock().unwrap_or_else(|e| e.into_inner())
}

fn count(n: i64) -> usize {
    usize::try_from(n).unwrap_or(0)
}

/// CTE `conf`: confirmed photos, optionally narrowed by `filter` (an
/// ` AND …` fragment that may use `?1`).
fn conf_cte(filter: &str) -> String {
    format!(
        "conf AS (SELECT p.id, c.class_id, p.shot_at, p.country, p.region, p.rating, p.aesthetic, \
                         p.head_sharp, p.is_flying \
                  FROM confirmation c JOIN sp_photo p ON p.photo_key = c.photo_key \
                  WHERE c.class_id IS NOT NULL{filter})"
    )
}

fn life_entries(conn: &Connection, filter: &str, param: Option<i64>) -> Vec<LifeEntry> {
    let sql = format!(
        "WITH {conf},
         firsts AS (SELECT class_id, shot_at, country, region,
                           row_number() OVER (PARTITION BY class_id ORDER BY shot_at IS NULL, shot_at, id) AS rn
                    FROM conf),
         bests AS (SELECT class_id, id, rating,
                          row_number() OVER (PARTITION BY class_id ORDER BY {BEST_ORDER}) AS rn
                   FROM conf),
         agg AS (SELECT class_id, count(*) AS n, coalesce(sum(is_flying = 1), 0) AS fly
                 FROM conf GROUP BY class_id)
         SELECT row_number() OVER (ORDER BY f.shot_at IS NULL, f.shot_at, f.class_id) AS number,
                f.class_id, f.shot_at, f.country, f.region, agg.n, b.rating, b.id, agg.fly
         FROM firsts f
         JOIN bests b ON b.class_id = f.class_id AND b.rn = 1
         JOIN agg ON agg.class_id = f.class_id
         WHERE f.rn = 1
         ORDER BY number",
        conf = conf_cte(filter)
    );
    let run = || -> rusqlite::Result<Vec<LifeEntry>> {
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(params_from_iter(param), |r| {
            Ok(LifeEntry {
                number: count(r.get(0)?),
                class_id: r.get(1)?,
                first_shot_at: r.get(2)?,
                first_country: r.get(3)?,
                first_region: r.get(4)?,
                photos: count(r.get(5)?),
                best_rating: r.get(6)?,
                best_photo_id: r.get(7)?,
                flying: count(r.get(8)?),
            })
        })?;
        rows.collect()
    };
    run().unwrap_or_default()
}

/// Species counts over the confirmed photos matching `filter` (may use `?1`
/// bound to `param`), each with its best photo within that set.
fn species_counts(conn: &Connection, filter: &str, param: Option<&str>) -> Vec<SpeciesCount> {
    let sql = format!(
        "WITH {conf},
         bests AS (SELECT class_id, id,
                          row_number() OVER (PARTITION BY class_id ORDER BY {BEST_ORDER}) AS rn
                   FROM conf)
         SELECT b.class_id, n.n, b.id
         FROM bests b JOIN (SELECT class_id, count(*) AS n FROM conf GROUP BY class_id) n
              ON n.class_id = b.class_id
         WHERE b.rn = 1
         ORDER BY n.n DESC, b.class_id ASC",
        conf = conf_cte(filter)
    );
    let run = || -> rusqlite::Result<Vec<SpeciesCount>> {
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(params_from_iter(param), |r| {
            Ok(SpeciesCount { class_id: r.get(0)?, photos: count(r.get(1)?), best_photo_id: r.get(2)? })
        })?;
        rows.collect()
    };
    run().unwrap_or_default()
}

/// One row per species: first photo's (class, shot_at, country, region).
/// Same first-photo rule as the life list, without best photos or counts.
type FirstRow = (i64, Option<String>, Option<String>, Option<String>);

fn first_rows(conn: &Connection) -> Vec<FirstRow> {
    let sql = format!(
        "WITH {}, f AS (SELECT class_id, shot_at, country, region, \
                row_number() OVER (PARTITION BY class_id ORDER BY shot_at IS NULL, shot_at, id) AS rn FROM conf) \
         SELECT class_id, shot_at, country, region FROM f WHERE rn = 1",
        conf_cte("")
    );
    let run = || -> rusqlite::Result<Vec<_>> {
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?;
        rows.collect()
    };
    run().unwrap_or_default()
}

fn scalar(conn: &Connection, sql: &str, params: &[&dyn rusqlite::ToSql]) -> usize {
    conn.query_row(sql, params, |r| r.get::<_, i64>(0)).map(count).unwrap_or(0)
}

/// Year of a `YYYY-MM…` timestamp; anything else is ignored.
fn year_of(shot_at: &str) -> Option<i32> {
    let b = shot_at.as_bytes();
    if b.len() >= 7 && b[..4].iter().all(u8::is_ascii_digit) && b[4] == b'-' {
        shot_at.get(0..4)?.parse().ok()
    } else {
        None
    }
}

/// SQL twin of `year_of` for `shot_at`.
const VALID_DATE: &str = "shot_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]*'";

fn month_of(shot_at: &str) -> Option<u32> {
    shot_at.get(5..7)?.parse().ok().filter(|m| (1..=12).contains(m))
}

pub fn overview(cat: &Catalog, today_year: i32) -> Overview {
    let pending = pending_count(cat);
    let conn = lock(cat);
    let life = life_entries(&conn, "", None);
    let cte = conf_cte("");
    let countries = scalar(&conn, &format!("WITH {cte} SELECT count(DISTINCT country) FROM conf"), &[]);
    let year = format!("{today_year:04}");
    let this_year_species = scalar(
        &conn,
        &format!("WITH {cte} SELECT count(DISTINCT class_id) FROM conf WHERE {VALID_DATE} AND substr(shot_at, 1, 4) = ?1"),
        &[&year],
    );
    let mut dated: Vec<&LifeEntry> = life.iter().filter(|e| e.first_shot_at.is_some()).collect();
    dated.sort_by(|a, b| b.first_shot_at.cmp(&a.first_shot_at).then(b.number.cmp(&a.number)));
    let recent_life = dated.into_iter().take(8).cloned().collect();
    let mut top_species = species_counts(&conn, "", None);
    top_species.truncate(10);
    Overview {
        photos: life.iter().map(|e| e.photos).sum(),
        species: life.len(),
        countries,
        this_year_species,
        pending,
        recent_life,
        top_species,
    }
}

pub fn life_list(cat: &Catalog) -> Vec<LifeEntry> {
    life_entries(&lock(cat), "", None)
}

pub fn years(cat: &Catalog) -> Vec<i32> {
    let conn = lock(cat);
    let sql = format!(
        "WITH {} SELECT DISTINCT CAST(substr(shot_at, 1, 4) AS INTEGER) AS y FROM conf \
         WHERE {VALID_DATE} ORDER BY y DESC",
        conf_cte("")
    );
    let run = || -> rusqlite::Result<Vec<i32>> {
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map([], |r| r.get::<_, i32>(0))?;
        rows.collect()
    };
    run().unwrap_or_default()
}

pub fn year_stats(cat: &Catalog, year: i32) -> YearStats {
    let conn = lock(cat);
    let mut months: Vec<MonthStat> =
        (1..=12).map(|month| MonthStat { month, life_new: 0, year_new: 0, photos: 0 }).collect();
    let mut life_new = 0;
    for (_, first, _, _) in &first_rows(&conn) {
        let Some(s) = first.as_deref() else { continue };
        if year_of(s) == Some(year) {
            life_new += 1;
            if let Some(m) = month_of(s) {
                months[m as usize - 1].life_new += 1;
            }
        }
    }
    let y = format!("{year:04}");
    let cte = conf_cte("");
    let species = scalar(
        &conn,
        &format!("WITH {cte} SELECT count(DISTINCT class_id) FROM conf WHERE {VALID_DATE} AND substr(shot_at, 1, 4) = ?1"),
        &[&y],
    );
    let mut fill = |sql: String, set: fn(&mut MonthStat, usize)| {
        let mut run = || -> rusqlite::Result<()> {
            let mut stmt = conn.prepare(&sql)?;
            let rows = stmt.query_map([&y], |r| Ok((r.get::<_, u32>(0)?, r.get::<_, i64>(1)?)))?;
            for row in rows {
                let (m, n) = row?;
                if (1..=12).contains(&m) {
                    set(&mut months[m as usize - 1], count(n));
                }
            }
            Ok(())
        };
        let _ = run();
    };
    fill(
        format!(
            "WITH {cte} SELECT CAST(substr(shot_at, 6, 2) AS INTEGER), count(*) FROM conf \
             WHERE {VALID_DATE} AND substr(shot_at, 1, 4) = ?1 GROUP BY 1"
        ),
        |m, n| m.photos = n,
    );
    fill(
        format!(
            "WITH {cte}, f AS (SELECT shot_at, row_number() OVER (PARTITION BY class_id ORDER BY shot_at, id) AS rn \
                               FROM conf WHERE {VALID_DATE} AND substr(shot_at, 1, 4) = ?1) \
             SELECT CAST(substr(shot_at, 6, 2) AS INTEGER), count(*) FROM f WHERE rn = 1 GROUP BY 1"
        ),
        |m, n| m.year_new = n,
    );
    YearStats { year, species, life_new, months }
}

pub fn regions(cat: &Catalog, parent: Option<&str>) -> Vec<RegionStat> {
    let conn = lock(cat);
    let firsts_rows = first_rows(&conn);
    let (col, filter) = match parent {
        None => ("country", ""),
        Some(_) => ("region", " AND p.country = ?1"),
    };
    let sql = format!(
        "WITH {} SELECT {col}, count(DISTINCT class_id), count(*) FROM conf GROUP BY {col}",
        conf_cte(filter)
    );
    let run = || -> rusqlite::Result<Vec<RegionStat>> {
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(params_from_iter(parent), |r| {
            Ok(RegionStat {
                code: r.get(0)?,
                species: count(r.get(1)?),
                photos: count(r.get(2)?),
                life_new: 0,
            })
        })?;
        rows.collect()
    };
    let mut out = run().unwrap_or_default();
    let mut firsts: HashMap<Option<&str>, usize> = HashMap::new();
    for (_, _, country, region) in &firsts_rows {
        let in_scope = match parent {
            None => Some(country.as_deref()),
            Some(p) => (country.as_deref() == Some(p)).then_some(region.as_deref()),
        };
        if let Some(code) = in_scope {
            *firsts.entry(code).or_default() += 1;
        }
    }
    for r in &mut out {
        r.life_new = firsts.get(&r.code.as_deref()).copied().unwrap_or(0);
    }
    out.sort_by(|a, b| {
        a.code.is_none().cmp(&b.code.is_none()).then(b.species.cmp(&a.species)).then(a.code.cmp(&b.code))
    });
    out
}

/// Species of a region. `code` Some: that country or subregion. `code` None with `parent` Some(c):
/// the unknown-province bucket of country c. Both None: the unknown-country bucket.
pub fn region_species(cat: &Catalog, code: Option<&str>, parent: Option<&str>) -> Vec<SpeciesCount> {
    let conn = lock(cat);
    match (code, parent) {
        (Some(c), _) => species_counts(&conn, " AND (p.country = ?1 OR p.region = ?1)", Some(c)),
        (None, Some(c)) => species_counts(&conn, " AND p.country = ?1 AND p.region IS NULL", Some(c)),
        (None, None) => species_counts(&conn, " AND p.country IS NULL", None),
    }
}

/// Life number of a species: 1 + species whose first photo sorts before its own
/// (first shot_at NULLS LAST, then class_id).
fn species_number(conn: &Connection, class_id: i64) -> usize {
    let sql = format!(
        "WITH {}, f AS (SELECT class_id, shot_at, \
                row_number() OVER (PARTITION BY class_id ORDER BY shot_at IS NULL, shot_at, id) AS rn FROM conf), \
         f1 AS (SELECT class_id, shot_at FROM f WHERE rn = 1), \
         t AS (SELECT class_id AS c, shot_at AS s FROM f1 WHERE class_id = ?1) \
         SELECT 1 + count(*) FROM f1, t WHERE \
            (f1.shot_at IS NOT NULL AND t.s IS NULL) \
         OR (f1.shot_at IS NOT NULL AND t.s IS NOT NULL AND (f1.shot_at < t.s OR (f1.shot_at = t.s AND f1.class_id < t.c))) \
         OR (f1.shot_at IS NULL AND t.s IS NULL AND f1.class_id < t.c)",
        conf_cte("")
    );
    conn.query_row(&sql, [class_id], |r| r.get::<_, i64>(0)).map(count).unwrap_or(0)
}

pub fn species_detail(cat: &Catalog, class_id: i64, order: PhotoOrder) -> Option<SpeciesDetail> {
    let conn = lock(cat);
    let entry = life_entries(&conn, " AND c.class_id = ?1", Some(class_id)).into_iter().next()?;
    let cte = conf_cte("");
    let (last_shot_at, days) = conn
        .query_row(
            &format!(
                "WITH {cte} SELECT max(shot_at), count(DISTINCT substr(shot_at, 1, 10)) \
                 FROM conf WHERE class_id = ?1"
            ),
            [class_id],
            |r| Ok((r.get::<_, Option<String>>(0)?, count(r.get(1)?))),
        )
        .unwrap_or((None, 0));
    let places = scalar(
        &conn,
        &format!(
            "WITH {cte} SELECT count(*) FROM (SELECT DISTINCT country, region FROM conf \
             WHERE class_id = ?1 AND country IS NOT NULL)"
        ),
        &[&class_id],
    );
    let order_sql = match order {
        PhotoOrder::Time => "shot_at ASC NULLS LAST, id ASC",
        PhotoOrder::Rating => BEST_ORDER,
    };
    let sql = format!("WITH {cte} SELECT id FROM conf WHERE class_id = ?1 ORDER BY {order_sql} LIMIT {MAX_DETAIL_PHOTOS}");
    let run = || -> rusqlite::Result<Vec<i64>> {
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map([class_id], |r| r.get(0))?;
        rows.collect()
    };
    Some(SpeciesDetail {
        class_id,
        number: Some(species_number(&conn, class_id)),
        first_shot_at: entry.first_shot_at,
        last_shot_at,
        days,
        places,
        best_rating: entry.best_rating,
        flying: entry.flying,
        photo_count: entry.photos,
        photos: run().unwrap_or_default(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::stats::confirm::{Decision, decide_photos};

    /// One photo to insert: (shot_at, country, region, rating, is_flying).
    struct P {
        shot: Option<&'static str>,
        country: Option<&'static str>,
        region: Option<&'static str>,
        rating: Option<i64>,
        flying: i64,
        aesthetic: Option<f64>,
        has_bird: i64,
        present: i64,
    }

    fn p(shot: Option<&'static str>) -> P {
        P { shot, country: None, region: None, rating: None, flying: 0, aesthetic: None, has_bird: 1, present: 1 }
    }

    impl P {
        fn at(mut self, c: &'static str, r: &'static str) -> P {
            self.country = Some(c);
            self.region = Some(r);
            self
        }
        fn rated(mut self, r: i64) -> P {
            self.rating = Some(r);
            self
        }
    }

    /// Inserts a photo (unconfirmed) and returns its id.
    fn add(cat: &Catalog, n: usize, ph: &P) -> i64 {
        let conn = cat.conn.lock().unwrap();
        conn.execute(
            "INSERT OR IGNORE INTO source_db(id, volume_key, dir_rel, status) VALUES (1, 'v', 'd', 'ok')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO sp_photo(photo_key, source_db_id, volume_key, path_rel, stem, shot_at, has_bird, rating, \
             is_flying, aesthetic, country, region, present, sp_class_id) \
             VALUES (?1, 1, 'v', ?2, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 101)",
            rusqlite::params![
                format!("k{n}"),
                format!("p{n}"),
                ph.shot,
                ph.has_bird,
                ph.rating,
                ph.flying,
                ph.aesthetic,
                ph.country,
                ph.region,
                ph.present
            ],
        )
        .unwrap();
        conn.last_insert_rowid()
    }

    /// Inserts and confirms every photo as `class`; returns ids.
    fn seed(cat: &Catalog, rows: &[(i64, P)]) -> Vec<i64> {
        static NEXT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        let mut ids = Vec::new();
        for (class, ph) in rows {
            let id = add(cat, NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed), ph);
            decide_photos(cat, &[id], &Decision::Reassign { class_id: *class }).unwrap();
            ids.push(id);
        }
        ids
    }

    fn numbers(cat: &Catalog) -> Vec<(i64, usize)> {
        life_list(cat).iter().map(|e| (e.class_id, e.number)).collect()
    }

    #[test]
    fn life_numbers_by_first_shot() {
        let cat = Catalog::open_test();
        seed(
            &cat,
            &[
                (102, p(Some("2023-05-01T08:00:00"))),
                (101, p(Some("2023-03-01T08:00:00"))),
                (103, p(Some("2024-01-10T08:00:00"))),
                (101, p(Some("2022-01-01T08:00:00"))),
            ],
        );
        // 101's earliest photo is 2022, so it is number 1.
        assert_eq!(numbers(&cat), vec![(101, 1), (102, 2), (103, 3)]);
        // Same first shot_at: lower class_id first.
        seed(&cat, &[(105, p(Some("2025-01-01T00:00:00"))), (104, p(Some("2025-01-01T00:00:00")))]);
        assert_eq!(numbers(&cat)[3..], [(104, 4), (105, 5)]);
        // First country/region come from the first photo, not a later one.
        seed(&cat, &[(102, p(Some("2030-01-01T00:00:00")).at("NZ", "NZ-AUK"))]);
        let e = life_list(&cat).into_iter().find(|e| e.class_id == 102).unwrap();
        assert_eq!((e.first_country, e.first_region), (None, None));
        assert_eq!(e.photos, 2);
        let l = life_list(&cat);
        assert_eq!(l[0].photos, 2);
        assert_eq!(l[0].first_shot_at.as_deref(), Some("2022-01-01T08:00:00"));
    }

    #[test]
    fn detail_number_matches_life_list() {
        let cat = Catalog::open_test();
        seed(
            &cat,
            &[
                (105, p(None)),
                (103, p(Some("2023-01-01T00:00:00"))),
                (102, p(Some("2023-01-01T00:00:00"))),
                (104, p(Some("2022-01-01T00:00:00"))),
                (101, p(None)),
                (103, p(Some("not a date"))),
            ],
        );
        let l = life_list(&cat);
        assert_eq!(l.len(), 5);
        for e in &l {
            let d = species_detail(&cat, e.class_id, PhotoOrder::Time).unwrap();
            assert_eq!(d.number, Some(e.number), "class {}", e.class_id);
        }
        assert_eq!(years(&cat), vec![2023, 2022]);
    }

    #[test]
    fn undated_photos_number_last() {
        let cat = Catalog::open_test();
        seed(&cat, &[(105, p(None)), (103, p(None)), (102, p(Some("2023-01-01T00:00:00")))]);
        assert_eq!(numbers(&cat), vec![(102, 1), (103, 2), (105, 3)]);
        // A species with both dated and undated photos uses the dated one.
        seed(&cat, &[(105, p(Some("2024-01-01T00:00:00")))]);
        assert_eq!(numbers(&cat), vec![(102, 1), (105, 2), (103, 3)]);
    }

    #[test]
    fn renumber_after_reassign() {
        let cat = Catalog::open_test();
        let ids = seed(
            &cat,
            &[(101, p(Some("2023-01-01T00:00:00"))), (102, p(Some("2023-02-01T00:00:00"))), (103, p(Some("2023-03-01T00:00:00")))],
        );
        assert_eq!(numbers(&cat), vec![(101, 1), (102, 2), (103, 3)]);
        decide_photos(&cat, &[ids[0]], &Decision::Reassign { class_id: 104 }).unwrap();
        // The reassigned photo (January) makes 104 the first species.
        assert_eq!(numbers(&cat), vec![(104, 1), (102, 2), (103, 3)]);
        assert_eq!(life_list(&cat).iter().find(|e| e.class_id == 104).unwrap().first_shot_at.as_deref(), Some("2023-01-01T00:00:00"));
    }

    #[test]
    fn excluded_and_pending_not_counted() {
        let cat = Catalog::open_test();
        let ids = seed(&cat, &[(101, p(Some("2023-01-01T00:00:00"))), (102, p(Some("2023-02-01T00:00:00")))]);
        decide_photos(&cat, &[ids[1]], &Decision::Exclude).unwrap();
        add(&cat, 9999, &p(Some("2023-03-01T00:00:00"))); // pending
        let o = overview(&cat, 2023);
        assert_eq!((o.photos, o.species, o.pending), (1, 1, 1));
        assert_eq!(life_list(&cat).len(), 1);
        assert_eq!(years(&cat), vec![2023]);
        assert!(species_detail(&cat, 102, PhotoOrder::Time).is_none());
    }

    #[test]
    fn year_birds_and_life_new_differ() {
        let cat = Catalog::open_test();
        seed(
            &cat,
            &[
                (101, p(Some("2023-03-05T00:00:00"))),
                (102, p(Some("2023-03-06T00:00:00"))),
                (101, p(Some("2024-02-01T00:00:00"))), // seen again: year bird, not life bird
                (101, p(Some("2024-04-01T00:00:00"))),
                (103, p(Some("2024-04-02T00:00:00"))), // new life bird
            ],
        );
        assert_eq!(years(&cat), vec![2024, 2023]);
        let y = year_stats(&cat, 2024);
        assert_eq!((y.species, y.life_new), (2, 1));
        assert_eq!(y.months.len(), 12);
        let feb = &y.months[1];
        assert_eq!((feb.life_new, feb.year_new, feb.photos), (0, 1, 1));
        let apr = &y.months[3];
        assert_eq!((apr.life_new, apr.year_new, apr.photos), (1, 1, 2));
        let y23 = year_stats(&cat, 2023);
        assert_eq!((y23.species, y23.life_new, y23.months[2].life_new, y23.months[2].year_new), (2, 2, 2, 2));
        let o = overview(&cat, 2024);
        assert_eq!((o.species, o.this_year_species, o.photos), (3, 2, 5));
        assert_eq!(o.recent_life[0].class_id, 103);
        assert_eq!(o.top_species[0], SpeciesCount { class_id: 101, photos: 3, best_photo_id: o.top_species[0].best_photo_id });
    }

    #[test]
    fn best_photo_order() {
        let cat = Catalog::open_test();
        let mut a = p(Some("2023-01-01T00:00:00")).rated(3);
        a.flying = 1;
        let mut b = p(Some("2023-01-02T00:00:00")).rated(5);
        b.aesthetic = Some(1.0);
        let mut c = p(Some("2023-01-03T00:00:00")).rated(5);
        c.aesthetic = Some(9.0);
        c.flying = 1;
        let d = p(Some("2023-01-04T00:00:00")); // unrated
        let ids = seed(&cat, &[(101, a), (101, b), (101, c), (101, d)]);
        let e = &life_list(&cat)[0];
        assert_eq!(e.best_photo_id, ids[2]);
        assert_eq!(e.best_rating, Some(5));
        assert_eq!(e.flying, 2);
        let det = species_detail(&cat, 101, PhotoOrder::Rating).unwrap();
        assert_eq!(det.photos, vec![ids[2], ids[1], ids[0], ids[3]]);
        let det = species_detail(&cat, 101, PhotoOrder::Time).unwrap();
        assert_eq!(det.photos, ids);
    }

    #[test]
    fn regions_country_then_subnational() {
        let cat = Catalog::open_test();
        seed(
            &cat,
            &[
                (101, p(Some("2023-01-01T00:00:00")).at("AU", "AU-NSW")),
                (102, p(Some("2023-01-02T00:00:00")).at("AU", "AU-NSW")),
                (101, p(Some("2023-01-03T00:00:00")).at("AU", "AU-QLD")),
                (103, p(Some("2023-02-01T00:00:00")).at("AU", "AU-QLD")),
                (101, p(Some("2023-03-01T00:00:00")).at("NZ", "NZ-AUK")),
                (104, p(Some("2023-03-02T00:00:00")).at("NZ", "NZ-AUK")),
            ],
        );
        let c = regions(&cat, None);
        let codes: Vec<_> = c.iter().map(|r| r.code.as_deref()).collect();
        assert_eq!(codes, vec![Some("AU"), Some("NZ")]);
        assert_eq!((c[0].species, c[0].photos, c[0].life_new), (3, 4, 3));
        assert_eq!((c[1].species, c[1].photos, c[1].life_new), (2, 2, 1));
        let au = regions(&cat, Some("AU"));
        assert_eq!(au.len(), 2);
        assert_eq!(au[0].code.as_deref(), Some("AU-NSW"));
        assert_eq!((au[0].species, au[0].photos, au[0].life_new), (2, 2, 2));
        assert_eq!((au[1].species, au[1].photos, au[1].life_new), (2, 2, 1));
        let sp = region_species(&cat, Some("AU-QLD"), None);
        assert_eq!(sp.iter().map(|s| (s.class_id, s.photos)).collect::<Vec<_>>(), vec![(101, 1), (103, 1)]);
        let sp = region_species(&cat, Some("AU"), None);
        assert_eq!(sp[0].class_id, 101);
        assert_eq!(sp[0].photos, 2);
    }

    #[test]
    fn unknown_province_inside_country() {
        let cat = Catalog::open_test();
        let mut no_region = p(Some("2023-01-04T00:00:00"));
        no_region.country = Some("AU");
        seed(
            &cat,
            &[
                (101, p(Some("2023-01-01T00:00:00"))),
                (102, p(Some("2023-01-03T00:00:00")).at("AU", "AU-NSW")),
                (103, no_region),
            ],
        );
        let sp = region_species(&cat, None, Some("AU"));
        assert_eq!(sp.iter().map(|s| s.class_id).collect::<Vec<_>>(), vec![103]);
        let sp = region_species(&cat, None, None);
        assert_eq!(sp.iter().map(|s| s.class_id).collect::<Vec<_>>(), vec![101]);
    }

    #[test]
    fn unknown_region_bucket() {
        let cat = Catalog::open_test();
        seed(
            &cat,
            &[
                (101, p(Some("2023-01-01T00:00:00"))),
                (102, p(Some("2023-01-02T00:00:00"))),
                (103, p(Some("2023-01-03T00:00:00")).at("AU", "AU-NSW")),
            ],
        );
        let c = regions(&cat, None);
        assert_eq!(c.len(), 2);
        assert_eq!(c[0].code.as_deref(), Some("AU")); // known first even with fewer species
        assert_eq!((c[1].code.clone(), c[1].species, c[1].photos, c[1].life_new), (None, 2, 2, 2));
        let sp = region_species(&cat, None, None);
        assert_eq!(sp.iter().map(|s| s.class_id).collect::<Vec<_>>(), vec![101, 102]);
        let o = overview(&cat, 2023);
        assert_eq!(o.countries, 1);
    }

    #[test]
    fn species_detail_days_places() {
        let cat = Catalog::open_test();
        let mut gone = p(Some("2023-06-02T09:00:00")).at("AU", "AU-QLD");
        gone.present = 0; // file removed: still counts
        let ids = seed(
            &cat,
            &[
                (101, p(Some("2023-06-01T08:00:00")).at("AU", "AU-NSW")),
                (101, p(Some("2023-06-01T09:00:00")).at("AU", "AU-NSW")),
                (101, gone),
                (101, p(None)),
                (102, p(Some("2023-01-01T00:00:00"))),
            ],
        );
        let d = species_detail(&cat, 101, PhotoOrder::Time).unwrap();
        assert_eq!(d.number, Some(2));
        assert_eq!((d.days, d.places), (2, 2));
        assert_eq!(d.first_shot_at.as_deref(), Some("2023-06-01T08:00:00"));
        assert_eq!(d.last_shot_at.as_deref(), Some("2023-06-02T09:00:00"));
        assert_eq!(d.photos, vec![ids[0], ids[1], ids[2], ids[3]]);
        assert_eq!(d.photo_count, 4);
        assert!(species_detail(&cat, 999, PhotoOrder::Time).is_none());
        let json = serde_json::to_string(&d).unwrap();
        assert!(json.contains("\"classId\":101") && json.contains("\"firstShotAt\""));
        assert_eq!(serde_json::from_str::<PhotoOrder>("\"rating\"").unwrap(), PhotoOrder::Rating);
    }

    /// End to end on the real library with a temporary in-memory catalog and the
    /// real reference DB: scan, accept every matched group, then query. The user's
    /// app catalog is not touched, and the library is only read.
    /// `cargo test -p birdsville --lib real_library_e2e -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn real_library_e2e() {
        use crate::stats::catalog::Catalog;
        use crate::stats::confirm::{decide_group, pending_groups};
        use crate::stats::geo::Geo;
        use std::path::{Path, PathBuf};
        use std::sync::atomic::AtomicBool;
        let root = PathBuf::from("/Volumes/990PRO4TB/2026");
        let reference = Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/species_ref.sqlite");
        if !root.is_dir() {
            eprintln!("skipped: {root:?} not mounted");
            return;
        }
        let dir = crate::stats::testutil::TempDir::new("e2e");
        let cat = Catalog::open(&dir.path().join("cat.sqlite"), &reference).unwrap();
        let geo = Geo::load(&cat.conn.lock().unwrap(), "ref").unwrap();
        let t = std::time::Instant::now();
        let rep = crate::stats::scan::scan(&cat, &geo, &[root], &AtomicBool::new(false), &mut |_| {});
        eprintln!("scan {:?}: {rep:?}", t.elapsed());
        let groups = pending_groups(&cat, None);
        let (mut matched, mut accepted) = (0, 0);
        for g in groups.iter().filter(|g| g.class_id.is_some()) {
            matched += 1;
            accepted += decide_group(&cat, &g.group_id, &Decision::Accept).unwrap();
        }
        eprintln!("groups {} (matched {matched}), accepted photos {accepted}, still pending {}",
            groups.len(), crate::stats::confirm::pending_count(&cat));
        let t = std::time::Instant::now();
        let ov = overview(&cat, 2026);
        let life = life_list(&cat);
        let regs = regions(&cat, None);
        eprintln!("queries {:?}", t.elapsed());
        eprintln!("overview {ov:?}");
        eprintln!("life list {} species; first 5:", life.len());
        for e in life.iter().take(5) {
            eprintln!("  No.{} class {} {:?} {:?}/{:?} photos {}", e.number, e.class_id, e.first_shot_at, e.first_country, e.first_region, e.photos);
        }
        eprintln!("countries {regs:?}");
        if let Some(c) = regs.iter().find_map(|r| r.code.clone()) {
            eprintln!("{c} subregions {:?}", regions(&cat, Some(&c)));
        }
        assert_eq!(life.len(), ov.species);
        assert!(life.iter().enumerate().all(|(i, e)| e.number == i + 1));
    }

}
