//! Records: the counted photos of a species grouped by (day, place), and the record-level
//! fixes (`record_override`) the user makes in the species detail.
//!
//! A record is keyed by (class, `day`, `place`), so a fix survives rescans, including photos
//! scanned into the same record later. `day` is the first 10 characters of `shot_at` (`''`
//! without a shot time), `place` is `country/region` (`/` without GPS).

use rusqlite::params;
use serde::{Deserialize, Serialize};

use super::catalog::Catalog;
use super::confirm::{BRIEF_COLS, ConfirmError, PhotoBrief, brief};
use super::counted::counted_cte;
use super::query::BEST_ORDER;

const MAX_RECORD_PHOTOS: usize = 5_000;

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SpeciesRecord {
    pub day: String,
    pub place: String,
    pub country: Option<String>,
    pub region: Option<String>,
    pub photos: usize,
    pub best_photo_id: i64,
}

#[derive(Deserialize, Debug, Clone, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum RecordAction {
    /// The record is not counted.
    Exclude,
    /// The record's photos count as another species.
    #[serde(rename_all = "camelCase")]
    Reassign { class_id: i64 },
}

fn lock(cat: &Catalog) -> std::sync::MutexGuard<'_, rusqlite::Connection> {
    cat.conn.lock().unwrap_or_else(|e| e.into_inner())
}

/// The species' records, newest day first; the undated record last.
pub fn species_records(cat: &Catalog, class_id: i64) -> Vec<SpeciesRecord> {
    let conn = lock(cat);
    let sql = format!(
        "WITH {cte}, r AS (SELECT day, place, country, region, id,
                           row_number() OVER (PARTITION BY day, place ORDER BY {BEST_ORDER}) AS rn,
                           count(*) OVER (PARTITION BY day, place) AS n
                    FROM conf WHERE class_id = ?1)
         SELECT day, place, country, region, n, id FROM r WHERE rn = 1
         ORDER BY day = '', day DESC, place",
        cte = counted_cte("")
    );
    let run = || -> rusqlite::Result<Vec<SpeciesRecord>> {
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map([class_id], |r| {
            Ok(SpeciesRecord {
                day: r.get(0)?,
                place: r.get(1)?,
                country: r.get(2)?,
                region: r.get(3)?,
                photos: usize::try_from(r.get::<_, i64>(4)?).unwrap_or(0),
                best_photo_id: r.get(5)?,
            })
        })?;
        rows.collect()
    };
    run().unwrap_or_default()
}

/// The photos of one record, best first (at most 5,000).
pub fn record_photos(cat: &Catalog, class_id: i64, day: &str, place: &str) -> Vec<PhotoBrief> {
    let conn = lock(cat);
    let sql = format!(
        "WITH {cte}, r AS (SELECT id, row_number() OVER (ORDER BY {BEST_ORDER}) AS n
                    FROM conf WHERE class_id = ?1 AND day = ?2 AND place = ?3)
         SELECT {BRIEF_COLS}, ?1 FROM r JOIN sp_photo p ON p.id = r.id ORDER BY r.n LIMIT ?4",
        cte = counted_cte("")
    );
    let run = || -> rusqlite::Result<Vec<PhotoBrief>> {
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(params![class_id, day, place, MAX_RECORD_PHOTOS as i64], brief)?;
        rows.collect()
    };
    run().unwrap_or_default()
}

/// Excludes a record or moves it to another species. Returns the photos it applies to now.
/// An existing fix of the record is replaced.
pub fn override_record(
    cat: &Catalog,
    class_id: i64,
    day: &str,
    place: &str,
    a: &RecordAction,
) -> Result<usize, ConfirmError> {
    let mut conn = lock(cat);
    let tx = conn.transaction()?;
    let (action, target) = match a {
        RecordAction::Exclude => ("excluded", None),
        RecordAction::Reassign { class_id: target } => {
            let known: bool =
                tx.query_row("SELECT EXISTS(SELECT 1 FROM ref.species WHERE class_id = ?1)", [target], |r| r.get(0))?;
            if !known {
                return Err(ConfirmError::UnknownSpecies(*target));
            }
            ("reassigned", Some(*target))
        }
    };
    // Count the record's photos with its earlier fix (if any) lifted.
    tx.execute("DELETE FROM record_override WHERE class_id = ?1 AND day = ?2 AND place = ?3", params![class_id, day, place])?;
    let photos: i64 = tx.query_row(
        &format!("WITH {} SELECT count(*) FROM conf WHERE class_id = ?1 AND day = ?2 AND place = ?3", counted_cte("")),
        params![class_id, day, place],
        |r| r.get(0),
    )?;
    if photos == 0 {
        return Err(ConfirmError::BadKey(format!("{class_id}|{day}|{place}")));
    }
    // Records moved into this one by a fix on their source species: the fix applies to
    // the source rows (the counted CTE joins on the pre-fix class).
    if target != Some(class_id) {
        match a {
            RecordAction::Exclude => {
                tx.execute(
                    "UPDATE record_override SET action = 'excluded', target_class_id = NULL,
                         decided_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
                     WHERE action = 'reassigned' AND target_class_id = ?1 AND day = ?2 AND place = ?3",
                    params![class_id, day, place],
                )?;
            }
            RecordAction::Reassign { class_id: to } => {
                tx.execute(
                    "DELETE FROM record_override
                     WHERE action = 'reassigned' AND target_class_id = ?1 AND day = ?2 AND place = ?3 AND class_id = ?4",
                    params![class_id, day, place, to],
                )?;
                tx.execute(
                    "UPDATE record_override SET target_class_id = ?4,
                         decided_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
                     WHERE action = 'reassigned' AND target_class_id = ?1 AND day = ?2 AND place = ?3",
                    params![class_id, day, place, to],
                )?;
            }
        }
    }
    // The record's own (native) photos left in this species get the usual row; none left, no row.
    let native: i64 = tx.query_row(
        &format!("WITH {} SELECT count(*) FROM conf WHERE class_id = ?1 AND day = ?2 AND place = ?3", counted_cte("")),
        params![class_id, day, place],
        |r| r.get(0),
    )?;
    if native > 0 || target == Some(class_id) {
        tx.execute(
            "INSERT INTO record_override(class_id, day, place, action, target_class_id, decided_at)
             VALUES (?1, ?2, ?3, ?4, ?5, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
             ON CONFLICT(class_id, day, place) DO UPDATE SET action = ?4, target_class_id = ?5,
                 decided_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')",
            params![class_id, day, place, action, target],
        )?;
    }
    tx.commit()?;
    Ok(usize::try_from(photos).unwrap_or(0))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::stats::confirm::{SpeciesDecision, decide_species};
    use crate::geo::Geo;
    use crate::stats::query::{life_list, species_detail};
    use crate::stats::scan::scan;
    use crate::stats::testutil::{SpRow, make_report_db};
    use crate::testutil::TempDir;
    use std::path::Path;
    use std::sync::atomic::AtomicBool;

    fn row(name: &'static str, en: &'static str, shot: Option<&'static str>) -> SpRow {
        let mut r = SpRow::new(name);
        r.species_en = Some(en);
        r.conf = Some(0.9);
        r.shot = shot;
        r
    }

    fn rescan(cat: &Catalog, root: &Path) {
        let rep = scan(cat, &Geo::empty(), &[root.to_path_buf()], &AtomicBool::new(false), &mut |_| {});
        assert!(rep.unreadable.is_empty() && rep.busy.is_empty(), "{rep:?}");
    }

    fn rewrite(folder: &Path, rows: &[SpRow]) {
        let db = make_report_db(folder, rows);
        let later = std::time::SystemTime::now() + std::time::Duration::from_secs(5);
        std::fs::File::options().write(true).open(&db).unwrap().set_modified(later).unwrap();
    }

    fn rows() -> Vec<SpRow> {
        vec![
            row("a1.NEF", "Crescent Honeyeater", Some("2026:10:26 08:00:00")),
            row("a2.NEF", "Crescent Honeyeater", Some("2026:10:26 09:00:00")),
            row("b1.NEF", "Crescent Honeyeater", Some("2026:10:27 08:00:00")),
            row("k1.NEF", "Laughing Kookaburra", Some("2026:10:27 09:00:00")),
        ]
    }

    /// Crescent Honeyeater accepted: 2 photos on 10-26, 1 on 10-27, all without GPS.
    fn setup() -> (TempDir, Catalog) {
        let t = TempDir::new("records");
        make_report_db(&t.path().join("d"), &rows());
        let cat = Catalog::open_test();
        rescan(&cat, t.path());
        decide_species(&cat, "101", &SpeciesDecision::Accept).unwrap();
        decide_species(&cat, "102", &SpeciesDecision::Accept).unwrap();
        (t, cat)
    }

    #[test]
    fn records_group_by_day_and_place() {
        let (_t, cat) = setup();
        let r = species_records(&cat, 101);
        let days: Vec<(&str, &str, usize)> = r.iter().map(|x| (x.day.as_str(), x.place.as_str(), x.photos)).collect();
        assert_eq!(days, [("2026-10-27", "/", 1), ("2026-10-26", "/", 2)], "newest day first");
        assert_eq!(record_photos(&cat, 101, "2026-10-26", "/").len(), 2);
        assert!(record_photos(&cat, 101, "2026-10-26", "AU/AU-VIC").is_empty());
        assert_eq!(record_photos(&cat, 101, "2026-10-26", "/")[0].confirmed_class_id, Some(101));
        assert_eq!(record_photos(&cat, 101, "2026-10-26", "/")[0].photo_id, r[1].best_photo_id);
    }

    #[test]
    fn exclude_record_survives_rescan() {
        let (t, cat) = setup();
        assert_eq!(override_record(&cat, 102, "2026-10-27", "/", &RecordAction::Exclude).unwrap(), 1);
        assert!(life_list(&cat).iter().all(|e| e.class_id != 102), "its only record is gone");
        assert!(species_detail(&cat, 102).is_none());
        // Another photo of the same day and place arrives: still excluded.
        let mut rs = rows();
        rs.push(row("k2.NEF", "Laughing Kookaburra", Some("2026:10:27 10:00:00")));
        rewrite(&t.path().join("d"), &rs);
        rescan(&cat, t.path());
        assert!(species_records(&cat, 102).is_empty());
        assert_eq!(life_list(&cat).len(), 1);
        // A different day counts.
        rs.push(row("k3.NEF", "Laughing Kookaburra", Some("2026:10:28 10:00:00")));
        rewrite(&t.path().join("d"), &rs);
        rescan(&cat, t.path());
        assert_eq!(species_records(&cat, 102).len(), 1);
    }

    #[test]
    fn reassign_record_moves_to_target() {
        let (_t, cat) = setup();
        assert_eq!(override_record(&cat, 102, "2026-10-27", "/", &RecordAction::Reassign { class_id: 103 }).unwrap(), 1);
        let ids: Vec<i64> = life_list(&cat).iter().map(|e| e.class_id).collect();
        assert_eq!(ids, [101, 103]);
        assert!(species_records(&cat, 102).is_empty());
        assert_eq!(species_records(&cat, 103).len(), 1);
        assert!(matches!(
            override_record(&cat, 101, "2026-10-26", "/", &RecordAction::Reassign { class_id: 99_999 }),
            Err(ConfirmError::UnknownSpecies(99_999))
        ));
        // Changing the fix replaces it; lifting is by `undo_species`.
        assert_eq!(override_record(&cat, 102, "2026-10-27", "/", &RecordAction::Exclude).unwrap(), 1);
        assert!(species_records(&cat, 103).is_empty());
        assert_eq!(crate::stats::confirm::undo_species(&cat, 102).unwrap(), 1, "the accepted photo goes back to new species");
        assert!(species_records(&cat, 102).is_empty());
    }

    #[test]
    fn undo_species_drops_records_moved_into_it() {
        let (_t, cat) = setup();
        override_record(&cat, 102, "2026-10-27", "/", &RecordAction::Reassign { class_id: 103 }).unwrap();
        assert_eq!(species_records(&cat, 103).len(), 1);
        assert!(species_records(&cat, 102).is_empty());
        // 103 has no decision of its own; undoing it lifts the move.
        assert_eq!(crate::stats::confirm::undo_species(&cat, 103).unwrap(), 0, "the photos count as 102 again, not new");
        assert!(species_records(&cat, 103).is_empty());
        assert_eq!(species_records(&cat, 102).len(), 1);
    }

    #[test]
    fn fix_on_moved_in_record_applies() {
        // Exclude in the target after a move in.
        let (_t, cat) = setup();
        override_record(&cat, 102, "2026-10-27", "/", &RecordAction::Reassign { class_id: 103 }).unwrap();
        assert_eq!(override_record(&cat, 103, "2026-10-27", "/", &RecordAction::Exclude).unwrap(), 1);
        assert!(species_records(&cat, 103).is_empty());
        assert!(species_records(&cat, 102).is_empty(), "not back in the source");
        // Reassign to a third species.
        let (_t, cat) = setup();
        override_record(&cat, 102, "2026-10-27", "/", &RecordAction::Reassign { class_id: 103 }).unwrap();
        assert_eq!(override_record(&cat, 103, "2026-10-27", "/", &RecordAction::Reassign { class_id: 104 }).unwrap(), 1);
        assert!(species_records(&cat, 103).is_empty());
        assert_eq!(species_records(&cat, 104).len(), 1);
        assert!(species_records(&cat, 102).is_empty());
        // Reassign back to the source: no leftover row.
        let (_t, cat) = setup();
        override_record(&cat, 102, "2026-10-27", "/", &RecordAction::Reassign { class_id: 103 }).unwrap();
        assert_eq!(override_record(&cat, 103, "2026-10-27", "/", &RecordAction::Reassign { class_id: 102 }).unwrap(), 1);
        assert!(species_records(&cat, 103).is_empty());
        assert_eq!(species_records(&cat, 102).len(), 1);
        let n: i64 = lock(&cat).query_row("SELECT count(*) FROM record_override", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 0, "no leftover row");
    }

    #[test]
    fn record_without_date_or_place() {
        let t = TempDir::new("records-none");
        make_report_db(&t.path().join("d"), &[row("n1.NEF", "Crescent Honeyeater", None), row("n2.NEF", "Crescent Honeyeater", None)]);
        let cat = Catalog::open_test();
        rescan(&cat, t.path());
        decide_species(&cat, "101", &SpeciesDecision::Accept).unwrap();
        let r = species_records(&cat, 101);
        assert_eq!((r.len(), r[0].day.as_str(), r[0].place.as_str(), r[0].photos), (1, "", "/", 2));
        assert_eq!(record_photos(&cat, 101, "", "/").len(), 2);
        assert_eq!(override_record(&cat, 101, "", "/", &RecordAction::Exclude).unwrap(), 2);
        assert!(life_list(&cat).is_empty());
        assert_eq!(override_record(&cat, 101, "", "/", &RecordAction::Exclude).unwrap(), 2, "excluding again is idempotent");
        assert!(matches!(override_record(&cat, 101, "x", "/", &RecordAction::Exclude), Err(ConfirmError::BadKey(_))));
    }

    #[test]
    fn action_json_shape() {
        let a: RecordAction = serde_json::from_str(r#"{"kind":"reassign","classId":7}"#).unwrap();
        assert_eq!(a, RecordAction::Reassign { class_id: 7 });
        assert_eq!(serde_json::from_str::<RecordAction>(r#"{"kind":"exclude"}"#).unwrap(), RecordAction::Exclude);
    }
}
