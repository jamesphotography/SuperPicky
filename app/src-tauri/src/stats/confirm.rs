//! The user's species decisions. Only photos of decided species count in statistics.
//!
//! The user decides once per SuperPicky species key (`counted::SP_KEY_SQL`: the class id,
//! or `unmatched:<name>`), not per photo:
//!
//! - `accepted` / `rejected` live in `species_decision`, global and permanent; an accepted
//!   key counts all its photos, now and after later scans.
//! - 「改为」 (reassign) writes one `photo_reassign` row per photo the key has at decision
//!   time and no `species_decision`. Photos scanned in later keep waiting as a new species.
//!   A row stops applying when SuperPicky relabels the photo (its `sp_key` no longer matches).
//!
//! Scans rewrite `sp_photo` but never change a decision. A key with no decision is a "new
//! species" card. Which photos count, and as which species, is `counted::counted_cte`.

use std::collections::{HashMap, HashSet};
use std::fmt;

use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};

use super::catalog::Catalog;
use super::counted::{ELIGIBLE_SQL, SP_KEY_SQL};

/// Most photos the lightbox of one new species shows.
const LIGHTBOX_PHOTOS: usize = 20;
/// Extra photos on a card besides its best one.
const SAMPLES_PER_CARD: usize = 3;

/// Best photo first (over alias `p`).
pub const BEST_ORDER_P: &str = "p.rating DESC NULLS LAST, p.sp_conf DESC NULLS LAST, p.head_sharp DESC NULLS LAST, p.id";

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PhotoBrief {
    pub photo_id: i64,
    pub stem: String,
    pub shot_at: Option<String>,
    pub rating: Option<i64>,
    pub sp_species_en: Option<String>,
    pub sp_conf: Option<f64>,
    pub is_flying: bool,
    pub present: bool,
    /// The species the photo counts as, where the list knows it (record photos), else `None`.
    pub confirmed_class_id: Option<i64>,
}

/// A card of the 新鸟种 page: one SuperPicky species key with no decision, and its photos
/// that are not already reassigned.
#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NewSpecies {
    pub sp_key: String,
    pub class_id: Option<i64>,
    pub sp_species_en: Option<String>,
    pub sp_species_cn: Option<String>,
    pub photos: usize,
    pub days: usize,
    pub first_shot_at: Option<String>,
    pub first_country: Option<String>,
    pub first_region: Option<String>,
    /// Average SuperPicky confidence, 0–1.
    pub avg_conf: Option<f64>,
    /// SuperPicky's below-threshold guess, only when it differs from the suggested species.
    pub alt_species_en: Option<String>,
    pub alt_class_id: Option<i64>,
    pub alt_conf: Option<f64>,
    pub best_photo_id: i64,
    /// Up to 3 more photos, the best of each other day first.
    pub sample_photo_ids: Vec<i64>,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RejectedSpecies {
    pub sp_key: String,
    pub class_id: Option<i64>,
    pub sp_species_en: Option<String>,
    pub photos: usize,
    pub decided_at: String,
}

#[derive(Deserialize, Debug, Clone, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum SpeciesDecision {
    /// Take SuperPicky's species, for this and later photos.
    Accept,
    /// Count the key's current photos as another species.
    #[serde(rename_all = "camelCase")]
    Reassign { class_id: i64 },
    /// Not counted: not a bird, unidentifiable, or unwanted.
    Reject,
}

#[derive(Debug)]
pub enum ConfirmError {
    Db(rusqlite::Error),
    /// `Accept` on a name that matched no reference species.
    Unmatched(usize),
    UnknownSpecies(i64),
    /// No eligible photo has this species key (or this record).
    BadKey(String),
}

impl fmt::Display for ConfirmError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            ConfirmError::Db(e) => write!(f, "database error: {e}"),
            ConfirmError::Unmatched(n) => write!(f, "{n} photo(s) have no matched species; choose one instead"),
            ConfirmError::UnknownSpecies(id) => write!(f, "unknown species {id}"),
            ConfirmError::BadKey(k) => write!(f, "unknown species key {k}"),
        }
    }
}

impl ConfirmError {
    /// Stable machine-readable code for the front end (it maps these to localized text).
    pub fn code(&self) -> String {
        match self {
            ConfirmError::Unmatched(n) => format!("unmatched:{n}"),
            ConfirmError::UnknownSpecies(id) => format!("unknown_species:{id}"),
            ConfirmError::BadKey(_) => "bad_key".to_string(),
            ConfirmError::Db(_) => "db_error".to_string(),
        }
    }
}

impl std::error::Error for ConfirmError {}

impl From<rusqlite::Error> for ConfirmError {
    fn from(e: rusqlite::Error) -> Self {
        ConfirmError::Db(e)
    }
}

/// The catalog connection. A panic elsewhere while holding the lock leaves the
/// connection usable (every write is a transaction), so recover it like scan.rs.
fn lock(cat: &Catalog) -> std::sync::MutexGuard<'_, Connection> {
    cat.conn.lock().unwrap_or_else(|e| e.into_inner())
}

/// Eligible photos of key `?1` that no `photo_reassign` covers (over alias `p`).
const UNREASSIGNED_SQL: &str = "NOT EXISTS (SELECT 1 FROM photo_reassign pr WHERE pr.photo_key = p.photo_key AND pr.sp_key = ";

fn unreassigned() -> String {
    format!("{UNREASSIGNED_SQL}{SP_KEY_SQL})")
}

/// Ninth column: the species the photo counts as (`NULL` where unknown).
pub const BRIEF_COLS: &str = "p.id, p.stem, p.shot_at, p.rating, p.sp_species_en, p.sp_conf, p.is_flying, p.present";

pub fn brief(r: &rusqlite::Row<'_>) -> rusqlite::Result<PhotoBrief> {
    Ok(PhotoBrief {
        photo_id: r.get(0)?,
        stem: r.get(1)?,
        shot_at: r.get(2)?,
        rating: r.get(3)?,
        sp_species_en: r.get(4)?,
        sp_conf: r.get(5)?,
        is_flying: r.get::<_, Option<i64>>(6)?.unwrap_or(0) != 0,
        present: r.get::<_, i64>(7)? != 0,
        confirmed_class_id: r.get(8)?,
    })
}

fn count(n: i64) -> usize {
    usize::try_from(n).unwrap_or(0)
}

/// One eligible, undecided photo of a new species, as the card needs it.
struct Row {
    key: String,
    id: i64,
    en: Option<String>,
    cn: Option<String>,
    shot_at: Option<String>,
    country: Option<String>,
    region: Option<String>,
    conf: Option<f64>,
    alt_en: Option<String>,
    alt_conf: Option<f64>,
}

/// Cards for the keys with no decision, most photos first (ties by key).
pub fn new_species(cat: &Catalog) -> Vec<NewSpecies> {
    let conn = lock(cat);
    new_species_in(&conn).unwrap_or_default()
}

fn new_species_in(conn: &Connection) -> rusqlite::Result<Vec<NewSpecies>> {
    let sql = format!(
        "SELECT {SP_KEY_SQL} AS k, p.id, p.sp_species_en, p.sp_species_cn, p.shot_at, p.country,
                p.region, p.sp_conf, p.alt_species_en, p.alt_conf
         FROM sp_photo p
         WHERE {ELIGIBLE_SQL} AND k IS NOT NULL
           AND NOT EXISTS (SELECT 1 FROM species_decision sd WHERE sd.sp_key = k)
           AND {un}
         ORDER BY {BEST_ORDER_P}",
        un = unreassigned()
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map([], |r| {
        Ok(Row {
            key: r.get(0)?,
            id: r.get(1)?,
            en: r.get(2)?,
            cn: r.get(3)?,
            shot_at: r.get(4)?,
            country: r.get(5)?,
            region: r.get(6)?,
            conf: r.get(7)?,
            alt_en: r.get(8)?,
            alt_conf: r.get(9)?,
        })
    })?;
    // Rows come best first, so the first row of a key is its best photo.
    let mut by_key: HashMap<String, Vec<Row>> = HashMap::new();
    for row in rows {
        let row = row?;
        by_key.entry(row.key.clone()).or_default().push(row);
    }
    let mut cards: Vec<NewSpecies> = by_key.into_iter().map(|(key, rows)| card(conn, key, &rows)).collect();
    cards.sort_by(|a, b| b.photos.cmp(&a.photos).then_with(|| a.sp_key.cmp(&b.sp_key)));
    Ok(cards)
}

fn day_of(shot_at: &Option<String>) -> String {
    shot_at.as_deref().map(|s| s.chars().take(10).collect()).unwrap_or_default()
}

fn card(conn: &Connection, sp_key: String, rows: &[Row]) -> NewSpecies {
    let best = &rows[0];
    // Undated photos are not a day (same rule as the species detail).
    let days: HashSet<String> = rows.iter().map(|r| day_of(&r.shot_at)).filter(|d| !d.is_empty()).collect();
    // First photo in time order decides first date and place.
    let first = rows
        .iter()
        .filter(|r| r.shot_at.is_some())
        .min_by(|a, b| a.shot_at.cmp(&b.shot_at).then(a.id.cmp(&b.id)));
    // SuperPicky repeats the suggested species as its guess when it was the guess itself:
    // then its confidence stands in for the missing one.
    let same_name = |r: &Row| match (&r.alt_en, &r.en) {
        (Some(a), Some(e)) => a.trim().to_lowercase() == e.trim().to_lowercase(),
        _ => false,
    };
    let confs: Vec<f64> = rows.iter().filter_map(|r| r.conf.or(if same_name(r) { r.alt_conf } else { None })).collect();
    let avg_conf = (!confs.is_empty()).then(|| confs.iter().sum::<f64>() / confs.len() as f64);

    // Most common below-threshold guess that is not the species itself.
    let mut alts: HashMap<String, (String, usize, Vec<f64>)> = HashMap::new();
    for r in rows {
        let Some(a) = r.alt_en.as_deref().map(str::trim).filter(|a| !a.is_empty()) else { continue };
        if same_name(r) {
            continue;
        }
        let e = alts.entry(a.to_lowercase()).or_insert_with(|| (a.to_string(), 0, Vec::new()));
        e.1 += 1;
        e.2.extend(r.alt_conf);
    }
    let alt = alts.into_values().max_by(|a, b| a.1.cmp(&b.1).then_with(|| b.0.cmp(&a.0)));
    let alt_conf = alt.as_ref().and_then(|a| (!a.2.is_empty()).then(|| a.2.iter().sum::<f64>() / a.2.len() as f64));
    let alt_class_id = alt.as_ref().and_then(|a| super::refdata::class_id_for_name(conn, &a.0));

    // Up to 3 more: the best of each other day first, then the rest in best order.
    let mut samples: Vec<i64> = Vec::new();
    let mut used_days: HashSet<String> = HashSet::from([day_of(&best.shot_at)]);
    for r in &rows[1..] {
        if samples.len() < SAMPLES_PER_CARD && used_days.insert(day_of(&r.shot_at)) {
            samples.push(r.id);
        }
    }
    for r in &rows[1..] {
        if samples.len() < SAMPLES_PER_CARD && !samples.contains(&r.id) {
            samples.push(r.id);
        }
    }
    NewSpecies {
        class_id: sp_key.parse().ok(),
        sp_species_en: best.en.clone(),
        sp_species_cn: best.cn.clone(),
        photos: rows.len(),
        days: days.len(),
        first_shot_at: first.and_then(|f| f.shot_at.clone()),
        first_country: first.and_then(|f| f.country.clone()),
        first_region: first.and_then(|f| f.region.clone()),
        avg_conf,
        alt_species_en: alt.map(|a| a.0),
        alt_class_id,
        alt_conf,
        best_photo_id: best.id,
        sample_photo_ids: samples,
        sp_key,
    }
}

/// Keys with no decision that still have photos waiting (the cards of `new_species`), sorted.
pub fn new_species_keys(cat: &Catalog) -> Vec<String> {
    let conn = lock(cat);
    let sql = format!(
        "SELECT DISTINCT {SP_KEY_SQL} AS k FROM sp_photo p
         WHERE {ELIGIBLE_SQL} AND k IS NOT NULL
           AND NOT EXISTS (SELECT 1 FROM species_decision sd WHERE sd.sp_key = k)
           AND {un}
         ORDER BY k",
        un = unreassigned()
    );
    let run = || -> rusqlite::Result<Vec<String>> {
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map([], |r| r.get(0))?;
        rows.collect()
    };
    run().unwrap_or_default()
}

pub fn new_species_count(cat: &Catalog) -> usize {
    new_species_keys(cat).len()
}

/// Up to 20 photos of a key that wait for a decision, best first (the lightbox of a card).
pub fn new_species_photos(cat: &Catalog, sp_key: &str) -> Vec<PhotoBrief> {
    let conn = lock(cat);
    let sql = format!(
        "SELECT {BRIEF_COLS}, NULL FROM sp_photo p
         WHERE {ELIGIBLE_SQL} AND {SP_KEY_SQL} = ?1 AND {un}
         ORDER BY {BEST_ORDER_P} LIMIT ?2",
        un = unreassigned()
    );
    let run = || -> rusqlite::Result<Vec<PhotoBrief>> {
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(params![sp_key, LIGHTBOX_PHOTOS as i64], brief)?;
        rows.collect()
    };
    run().unwrap_or_default()
}

/// Eligible photos SuperPicky saw as a bird but could not name; they never count.
pub fn unidentified_count(cat: &Catalog) -> usize {
    let conn = lock(cat);
    conn.query_row(
        &format!("SELECT count(*) FROM sp_photo p WHERE {ELIGIBLE_SQL} AND ({SP_KEY_SQL}) IS NULL"),
        [],
        |r| r.get::<_, i64>(0),
    )
    .map(count)
    .unwrap_or(0)
}

/// Eligible photos of any key that wait for a decision (no species decision, no reassign).
fn waiting_photos(conn: &Connection) -> rusqlite::Result<usize> {
    conn.query_row(
        &format!(
            "SELECT count(*) FROM sp_photo p WHERE {ELIGIBLE_SQL} AND ({SP_KEY_SQL}) IS NOT NULL
               AND NOT EXISTS (SELECT 1 FROM species_decision sd WHERE sd.sp_key = ({SP_KEY_SQL}))
               AND {un}",
            un = unreassigned()
        ),
        [],
        |r| r.get::<_, i64>(0),
    )
    .map(count)
}

/// Applies `d` to the species key `sp_key`. Returns how many photos it applies to now: for
/// accept and reject the key's eligible photos not already reassigned, for reassign the
/// photos newly assigned (the key's undecided ones). Accept and reject also cover later scans.
pub fn decide_species(cat: &Catalog, sp_key: &str, d: &SpeciesDecision) -> Result<usize, ConfirmError> {
    let mut conn = lock(cat);
    let tx = conn.transaction()?;
    let eligible: usize = tx
        .query_row(
            &format!("SELECT count(*) FROM sp_photo p WHERE {ELIGIBLE_SQL} AND {SP_KEY_SQL} = ?1"),
            [sp_key],
            |r| r.get::<_, i64>(0),
        )
        .map(count)?;
    if eligible == 0 {
        return Err(ConfirmError::BadKey(sp_key.to_string()));
    }
    let undecided: usize = tx
        .query_row(
            &format!("SELECT count(*) FROM sp_photo p WHERE {ELIGIBLE_SQL} AND {SP_KEY_SQL} = ?1 AND {un}", un = unreassigned()),
            [sp_key],
            |r| r.get::<_, i64>(0),
        )
        .map(count)?;
    let affected = match d {
        SpeciesDecision::Accept => {
            if sp_key.starts_with("unmatched:") {
                return Err(ConfirmError::Unmatched(eligible));
            }
            upsert_decision(&tx, sp_key, "accepted")?;
            undecided
        }
        SpeciesDecision::Reject => {
            upsert_decision(&tx, sp_key, "rejected")?;
            undecided
        }
        SpeciesDecision::Reassign { class_id } => {
            let known: bool =
                tx.query_row("SELECT EXISTS(SELECT 1 FROM ref.species WHERE class_id = ?1)", [class_id], |r| r.get(0))?;
            if !known {
                return Err(ConfirmError::UnknownSpecies(*class_id));
            }
            // A row of a stale key (SuperPicky relabeled the photo since) is replaced.
            tx.execute(
                &format!(
                    "INSERT INTO photo_reassign(photo_key, sp_key, target_class_id, decided_at)
                     SELECT p.photo_key, ?1, ?2, strftime('%Y-%m-%dT%H:%M:%SZ', 'now') FROM sp_photo p
                     WHERE {ELIGIBLE_SQL} AND {SP_KEY_SQL} = ?1 AND {un}
                     ON CONFLICT(photo_key) DO UPDATE SET sp_key = excluded.sp_key,
                         target_class_id = excluded.target_class_id, decided_at = excluded.decided_at",
                    un = unreassigned()
                ),
                params![sp_key, class_id],
            )?
        }
    };
    tx.commit()?;
    Ok(affected)
}

fn upsert_decision(conn: &Connection, sp_key: &str, decision: &str) -> rusqlite::Result<usize> {
    conn.execute(
        "INSERT INTO species_decision(sp_key, decision, decided_at) VALUES (?1, ?2, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
         ON CONFLICT(sp_key) DO UPDATE SET decision = ?2, decided_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')",
        params![sp_key, decision],
    )
}

/// Takes a key back from `rejected` (its photos become a new species again). An accepted key stays.
pub fn unreject(cat: &Catalog, sp_key: &str) -> Result<(), ConfirmError> {
    let conn = lock(cat);
    conn.execute("DELETE FROM species_decision WHERE sp_key = ?1 AND decision = 'rejected'", [sp_key])?;
    Ok(())
}

/// Undoes every decision that makes photos count as `class_id`: its own acceptance, photos
/// reassigned to it, record fixes on it, and records moved into it. Returns how many photos went back to new species.
pub fn undo_species(cat: &Catalog, class_id: i64) -> Result<usize, ConfirmError> {
    let mut conn = lock(cat);
    let tx = conn.transaction()?;
    let before = waiting_photos(&tx)?;
    tx.execute("DELETE FROM species_decision WHERE sp_key = ?1 AND decision = 'accepted'", [class_id.to_string()])?;
    tx.execute("DELETE FROM photo_reassign WHERE target_class_id = ?1", [class_id])?;
    // Fixes on its own records, and records of other species moved into it.
    tx.execute("DELETE FROM record_override WHERE class_id = ?1 OR target_class_id = ?1", [class_id])?;
    let after = waiting_photos(&tx)?;
    tx.commit()?;
    Ok(after.saturating_sub(before))
}

/// Rejected keys that still have photos, newest decision first.
pub fn rejected_species(cat: &Catalog) -> Vec<RejectedSpecies> {
    let conn = lock(cat);
    let sql = format!(
        "SELECT sd.sp_key, max(p.sp_class_id), max(p.sp_species_en), count(*), sd.decided_at
         FROM species_decision sd JOIN sp_photo p ON {SP_KEY_SQL} = sd.sp_key
         WHERE sd.decision = 'rejected' AND {ELIGIBLE_SQL} AND {un}
         GROUP BY sd.sp_key ORDER BY sd.decided_at DESC, sd.sp_key",
        un = unreassigned()
    );
    let run = || -> rusqlite::Result<Vec<RejectedSpecies>> {
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map([], |r| {
            Ok(RejectedSpecies {
                sp_key: r.get(0)?,
                class_id: r.get(1)?,
                sp_species_en: r.get(2)?,
                photos: count(r.get(3)?),
                decided_at: r.get(4)?,
            })
        })?;
        rows.collect()
    };
    run().unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::stats::counted::counted_cte;
    use crate::geo::Geo;
    use crate::stats::scan::scan;
    use crate::stats::testutil::{SpRow, make_report_db};
    use crate::testutil::TempDir;
    use std::path::Path;
    use std::sync::atomic::AtomicBool;

    fn row(name: &'static str, path: &'static str, en: Option<&'static str>, shot: &'static str) -> SpRow {
        let mut r = SpRow::new(name);
        r.current_path = Some(path);
        r.species_en = en;
        r.conf = en.map(|_| 0.9);
        r.shot = Some(shot);
        r
    }

    fn rescan(cat: &Catalog, root: &Path) {
        let rep = scan(cat, &Geo::empty(), &[root.to_path_buf()], &AtomicBool::new(false), &mut |_| {});
        assert!(rep.unreadable.is_empty() && rep.busy.is_empty(), "{rep:?}");
    }

    /// Rewrites a folder's report.db and pushes its mtime forward so the scan
    /// sees a change regardless of timestamp resolution.
    fn rewrite(folder: &Path, rows: &[SpRow]) {
        let db = make_report_db(folder, rows);
        let later = std::time::SystemTime::now() + std::time::Duration::from_secs(5);
        std::fs::File::options().write(true).open(&db).unwrap().set_modified(later).unwrap();
    }

    /// day1: 3 Crescent Honeyeater (h3 is the best: 3 stars), 1 Kookaburra, 1 unknown bird,
    /// 1 no bird, 1 unmatched name.
    fn day1_rows() -> Vec<SpRow> {
        let mut nobird = row("nb", "nb.NEF", None, "2026:10:26 07:00:00");
        nobird.has_bird = false;
        let mut low = row("h3", "CH/h3.NEF", Some("Crescent Honeyeater"), "2026:10:26 08:00:03");
        low.conf = Some(0.5);
        low.rating = 3;
        vec![
            row("h1", "CH/h1.NEF", Some("Crescent Honeyeater"), "2026:10:26 08:00:01"),
            row("h2", "CH/h2.NEF", Some("Crescent Honeyeater"), "2026:10:26 08:00:02"),
            low,
            row("k1", "LK/k1.NEF", Some("Laughing Kookaburra"), "2026:10:26 09:00:00"),
            row("u1", "u1.NEF", None, "2026:10:26 10:00:00"),
            row("x1", "x1.NEF", Some("Mystery Warbler"), "2026:10:26 11:00:00"),
            nobird,
        ]
    }

    fn setup() -> (TempDir, Catalog) {
        let t = TempDir::new("confirm");
        make_report_db(&t.path().join("day1"), &day1_rows());
        let cat = Catalog::open_test();
        rescan(&cat, t.path());
        (t, cat)
    }

    /// Counted photos per class.
    fn counted(cat: &Catalog) -> Vec<(i64, usize)> {
        let conn = cat.conn.lock().unwrap();
        let mut st = conn
            .prepare(&format!("WITH {} SELECT class_id, count(*) FROM conf GROUP BY class_id ORDER BY class_id", counted_cte("")))
            .unwrap();
        st.query_map([], |r| Ok((r.get(0)?, r.get::<_, i64>(1)? as usize))).unwrap().flatten().collect()
    }

    fn card<'a>(cards: &'a [NewSpecies], key: &str) -> &'a NewSpecies {
        cards.iter().find(|c| c.sp_key == key).unwrap_or_else(|| panic!("{key} in {cards:?}"))
    }

    fn has_card(cat: &Catalog, key: &str) -> bool {
        new_species(cat).iter().any(|c| c.sp_key == key)
    }

    fn id_of(cat: &Catalog, stem: &str) -> i64 {
        cat.conn.lock().unwrap().query_row("SELECT id FROM sp_photo WHERE stem = ?1", [stem], |r| r.get(0)).unwrap()
    }

    const MYSTERY: &str = "unmatched:mystery warbler";

    #[test]
    fn new_species_lists_one_card_per_key() {
        let (_t, cat) = setup();
        let cards = new_species(&cat);
        let keys: Vec<&str> = cards.iter().map(|c| c.sp_key.as_str()).collect();
        assert_eq!(keys, ["101", "102", MYSTERY], "photos DESC, then key");
        let ch = card(&cards, "101");
        assert_eq!((ch.photos, ch.days, ch.class_id), (3, 1, Some(101)));
        assert_eq!(ch.sp_species_en.as_deref(), Some("Crescent Honeyeater"));
        assert_eq!(ch.first_shot_at.as_deref(), Some("2026-10-26T08:00:01"));
        assert_eq!(ch.best_photo_id, id_of(&cat, "h3"), "3 stars first");
        assert_eq!(ch.sample_photo_ids.len(), 2);
        assert!(!ch.sample_photo_ids.contains(&ch.best_photo_id));
        assert!((ch.avg_conf.unwrap() - (0.9 + 0.9 + 0.5) / 3.0).abs() < 1e-9);
        assert_eq!(card(&cards, "102").photos, 1);
        let m = card(&cards, MYSTERY);
        assert_eq!((m.class_id, m.sp_species_en.as_deref()), (None, Some("Mystery Warbler")));
        assert_eq!(unidentified_count(&cat), 1, "the unknown bird is only counted");
        assert_eq!(new_species_count(&cat), 3);
        assert_eq!(new_species_keys(&cat), ["101", "102", MYSTERY]);
        assert!(counted(&cat).is_empty(), "nothing counts before a decision");
    }

    #[test]
    fn sample_photos_prefer_different_days() {
        let t = TempDir::new("samples");
        let mut rows = vec![
            row("a1", "a1.NEF", Some("Crescent Honeyeater"), "2026:10:26 08:00:01"),
            row("a2", "a2.NEF", Some("Crescent Honeyeater"), "2026:10:26 08:00:02"),
            row("a3", "a3.NEF", Some("Crescent Honeyeater"), "2026:10:26 08:00:03"),
            row("b1", "b1.NEF", Some("Crescent Honeyeater"), "2026:10:27 08:00:01"),
            row("c1", "c1.NEF", Some("Crescent Honeyeater"), "2026:10:28 08:00:01"),
        ];
        rows[0].rating = 5;
        rows[1].rating = 4;
        rows[2].rating = 3;
        make_report_db(&t.path().join("d"), &rows);
        let cat = Catalog::open_test();
        rescan(&cat, t.path());
        let c = new_species(&cat).remove(0);
        assert_eq!((c.photos, c.days), (5, 3));
        assert_eq!(c.best_photo_id, id_of(&cat, "a1"));
        assert_eq!(c.sample_photo_ids, [id_of(&cat, "b1"), id_of(&cat, "c1"), id_of(&cat, "a2")]);
        assert_eq!(new_species_photos(&cat, "101").len(), 5);
        assert_eq!(new_species_photos(&cat, "101")[0].photo_id, c.best_photo_id);
    }

    #[test]
    fn card_days_ignore_undated_photos() {
        let t = TempDir::new("confirm-days");
        let mut dated = SpRow::new("d1.NEF");
        dated.species_en = Some("Crescent Honeyeater");
        dated.conf = Some(0.9);
        dated.shot = Some("2026:10:26 08:00:00");
        let mut undated = SpRow::new("n1.NEF");
        undated.species_en = Some("Crescent Honeyeater");
        undated.conf = Some(0.9);
        make_report_db(&t.path().join("d"), &[dated, undated]);
        let cat = Catalog::open_test();
        rescan(&cat, t.path());
        let c = new_species(&cat).remove(0);
        assert_eq!((c.photos, c.days), (2, 1), "undated is not a day");
    }

    #[test]
    fn accept_counts_now_and_later() {
        let (t, cat) = setup();
        assert_eq!(decide_species(&cat, "101", &SpeciesDecision::Accept).unwrap(), 3);
        assert_eq!(counted(&cat), [(101, 3)]);
        assert!(!has_card(&cat, "101"));
        let mut rows = day1_rows();
        rows.push(row("h4", "CH/h4.NEF", Some("Crescent Honeyeater"), "2026:10:26 08:00:04"));
        rewrite(&t.path().join("day1"), &rows);
        rescan(&cat, t.path());
        assert_eq!(counted(&cat), [(101, 4)]);
        assert!(!has_card(&cat, "101"));
    }

    #[test]
    fn reassign_only_covers_photos_at_decision_time() {
        let (t, cat) = setup();
        assert_eq!(decide_species(&cat, "102", &SpeciesDecision::Reassign { class_id: 103 }).unwrap(), 1);
        assert_eq!(counted(&cat), [(103, 1)]);
        assert!(!has_card(&cat, "102"));
        let mut rows = day1_rows();
        rows.push(row("k2", "LK/k2.NEF", Some("Laughing Kookaburra"), "2026:10:26 09:00:05"));
        rewrite(&t.path().join("day1"), &rows);
        rescan(&cat, t.path());
        assert_eq!(card(&new_species(&cat), "102").photos, 1, "only the new photo waits");
        assert_eq!(counted(&cat), [(103, 1)]);
        let g = cat.conn.lock().unwrap().query_row("SELECT count(*) FROM species_decision", [], |r| r.get::<_, i64>(0)).unwrap();
        assert_eq!(g, 0, "reassign writes no species decision");
    }

    #[test]
    fn reject_hides_and_unreject_restores() {
        let (_t, cat) = setup();
        assert_eq!(decide_species(&cat, "102", &SpeciesDecision::Reject).unwrap(), 1);
        assert!(!has_card(&cat, "102"));
        assert!(counted(&cat).is_empty());
        let r = rejected_species(&cat);
        assert_eq!(r.len(), 1);
        assert_eq!((r[0].sp_key.as_str(), r[0].photos, r[0].class_id), ("102", 1, Some(102)));
        assert_eq!(r[0].sp_species_en.as_deref(), Some("Laughing Kookaburra"));
        unreject(&cat, "102").unwrap();
        assert!(has_card(&cat, "102"));
        assert!(rejected_species(&cat).is_empty());
        // Unreject never removes an acceptance.
        decide_species(&cat, "101", &SpeciesDecision::Accept).unwrap();
        unreject(&cat, "101").unwrap();
        assert_eq!(counted(&cat), [(101, 3)]);
    }

    #[test]
    fn photo_reassign_beats_key_reject() {
        let (t, cat) = setup();
        decide_species(&cat, "102", &SpeciesDecision::Reassign { class_id: 103 }).unwrap();
        let mut rows = day1_rows();
        rows.push(row("k2", "LK/k2.NEF", Some("Laughing Kookaburra"), "2026:10:26 09:00:05"));
        rewrite(&t.path().join("day1"), &rows);
        rescan(&cat, t.path());
        decide_species(&cat, "102", &SpeciesDecision::Reject).unwrap();
        assert_eq!(counted(&cat), [(103, 1)]);
        assert!(!has_card(&cat, "102"));
    }

    #[test]
    fn accept_unmatched_is_error() {
        let (_t, cat) = setup();
        assert!(matches!(decide_species(&cat, MYSTERY, &SpeciesDecision::Accept), Err(ConfirmError::Unmatched(1))));
        assert!(matches!(
            decide_species(&cat, "102", &SpeciesDecision::Reassign { class_id: 99_999 }),
            Err(ConfirmError::UnknownSpecies(99_999))
        ));
        assert!(matches!(decide_species(&cat, "999", &SpeciesDecision::Accept), Err(ConfirmError::BadKey(_))));
        assert!(matches!(decide_species(&cat, "", &SpeciesDecision::Reject), Err(ConfirmError::BadKey(_))));
        assert_eq!(new_species_count(&cat), 3, "failed decisions change nothing");
        // An unmatched name can be reassigned or rejected.
        assert_eq!(decide_species(&cat, MYSTERY, &SpeciesDecision::Reassign { class_id: 104 }).unwrap(), 1);
        assert_eq!(counted(&cat), [(104, 1)]);
    }

    #[test]
    fn sp_change_moves_photo_to_new_key() {
        let (t, cat) = setup();
        decide_species(&cat, "101", &SpeciesDecision::Accept).unwrap();
        let mut rows = day1_rows();
        rows[0] = row("h1", "LK/h1.NEF", Some("Laughing Kookaburra"), "2026:10:26 08:00:01");
        rewrite(&t.path().join("day1"), &rows);
        rescan(&cat, t.path());
        assert_eq!(counted(&cat), [(101, 2)]);
        let k = new_species(&cat);
        assert_eq!(card(&k, "102").photos, 2);
        assert!(card(&k, "102").sample_photo_ids.contains(&id_of(&cat, "h1")) || card(&k, "102").best_photo_id == id_of(&cat, "h1"));
        assert!(!has_card(&cat, "101"));
    }

    #[test]
    fn file_missing_not_counted_nor_listed() {
        let (t, cat) = setup();
        std::fs::remove_file(t.path().join("day1/CH/h1.NEF")).unwrap();
        std::fs::remove_file(t.path().join("day1/CH/h2.NEF")).unwrap();
        rescan(&cat, t.path());
        assert_eq!(card(&new_species(&cat), "101").photos, 1, "only h3 is left");
        decide_species(&cat, "101", &SpeciesDecision::Accept).unwrap();
        assert_eq!(counted(&cat), [(101, 1)]);
        std::fs::remove_file(t.path().join("day1/CH/h3.NEF")).unwrap();
        rescan(&cat, t.path());
        assert!(counted(&cat).is_empty());
        assert!(!has_card(&cat, "101"));
    }

    #[test]
    fn undo_species_returns_photos_to_new() {
        let (_t, cat) = setup();
        decide_species(&cat, "101", &SpeciesDecision::Accept).unwrap();
        decide_species(&cat, "102", &SpeciesDecision::Reassign { class_id: 101 }).unwrap();
        assert_eq!(counted(&cat), [(101, 4)]);
        assert_eq!(undo_species(&cat, 101).unwrap(), 4);
        assert!(counted(&cat).is_empty());
        let cards = new_species(&cat);
        assert_eq!((card(&cards, "101").photos, card(&cards, "102").photos), (3, 1));
    }

    #[test]
    fn decision_json_shape() {
        let d: SpeciesDecision = serde_json::from_str(r#"{"kind":"reassign","classId":7}"#).unwrap();
        assert_eq!(d, SpeciesDecision::Reassign { class_id: 7 });
        assert_eq!(serde_json::from_str::<SpeciesDecision>(r#"{"kind":"reject"}"#).unwrap(), SpeciesDecision::Reject);
        assert_eq!(serde_json::from_str::<SpeciesDecision>(r#"{"kind":"accept"}"#).unwrap(), SpeciesDecision::Accept);
    }
}
