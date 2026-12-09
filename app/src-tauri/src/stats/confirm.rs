//! The user's species decisions. Only confirmed photos count in statistics.
//!
//! Decisions live in `confirmation`, keyed by `photo_key`. Scans rewrite
//! `sp_photo` (SuperPicky's suggestions) but never this table, so a later
//! SuperPicky run cannot change what the user confirmed.

use std::collections::HashMap;
use std::fmt;
use std::path::PathBuf;

use rusqlite::{Connection, OptionalExtension, params, params_from_iter};
use serde::{Deserialize, Serialize};

use super::catalog::{Catalog, join_mount, mount_of_key};

const SAMPLES_PER_GROUP: usize = 6;
const MAX_GROUP_PHOTOS: usize = 100_000;

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PendingGroup {
    /// `{source_db_id}|{class_id}`, `{source_db_id}|unmatched:{en}` or `{source_db_id}|unknown`.
    pub group_id: String,
    /// Absolute folder of the SuperPicky database when its volume is mounted, else `folder_rel`.
    pub folder: String,
    pub folder_rel: String,
    pub sp_species_en: Option<String>,
    pub sp_species_cn: Option<String>,
    pub class_id: Option<i64>,
    pub count: usize,
    pub avg_conf: Option<f64>,
    pub alt_species_en: Option<String>,
    /// Up to 6 photo ids, best rated first.
    pub sample_photo_ids: Vec<i64>,
    pub earliest: Option<String>,
}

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
    /// The user's decision: `Some(class)` confirmed, `None` excluded or pending.
    pub confirmed_class_id: Option<i64>,
}

#[derive(Deserialize, Debug, Clone, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Decision {
    /// Take SuperPicky's species.
    Accept,
    #[serde(rename_all = "camelCase")]
    Reassign { class_id: i64 },
    /// Not counted: not a bird, unidentifiable, or unwanted.
    Exclude,
    /// Back to pending.
    Reset,
}

#[derive(Debug)]
pub enum ConfirmError {
    Db(rusqlite::Error),
    /// `Accept` on photos whose SuperPicky name matched no species.
    Unmatched(usize),
    UnknownSpecies(i64),
    BadGroup(String),
}

impl fmt::Display for ConfirmError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            ConfirmError::Db(e) => write!(f, "database error: {e}"),
            ConfirmError::Unmatched(n) => write!(f, "{n} photo(s) have no matched species; choose one instead"),
            ConfirmError::UnknownSpecies(id) => write!(f, "unknown species {id}"),
            ConfirmError::BadGroup(g) => write!(f, "unknown group {g}"),
        }
    }
}

impl ConfirmError {
    /// Stable machine-readable code for the front end (it maps these to localized text).
    pub fn code(&self) -> String {
        match self {
            ConfirmError::Unmatched(n) => format!("unmatched:{n}"),
            ConfirmError::UnknownSpecies(id) => format!("unknown_species:{id}"),
            ConfirmError::BadGroup(_) => "bad_group".to_string(),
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

/// Which SuperPicky suggestion a group holds.
#[derive(Debug, Clone, PartialEq)]
enum GroupKind {
    Class(i64),
    Unmatched(String),
    Unknown,
}

/// SQL expression giving a photo's group key; must agree with `GroupKind`.
const GROUP_KEY_SQL: &str = "CASE
        WHEN p.sp_class_id IS NOT NULL THEN CAST(p.sp_class_id AS TEXT)
        WHEN trim(coalesce(p.sp_species_en, '')) <> '' THEN 'unmatched:' || trim(p.sp_species_en)
        ELSE 'unknown' END";

/// Photos waiting for a decision: SuperPicky saw a bird, the photo is still in
/// its database, and the user has not decided yet.
const PENDING_SQL: &str = "p.has_bird = 1 AND p.present = 1
        AND NOT EXISTS (SELECT 1 FROM confirmation c WHERE c.photo_key = p.photo_key)";

/// The catalog connection. A panic elsewhere while holding the lock leaves the
/// connection usable (every write is a transaction), so recover it like scan.rs.
fn lock(cat: &Catalog) -> std::sync::MutexGuard<'_, Connection> {
    cat.conn.lock().unwrap_or_else(|e| e.into_inner())
}

fn parse_group(group_id: &str) -> Result<(i64, GroupKind), ConfirmError> {
    let bad = || ConfirmError::BadGroup(group_id.to_string());
    let (sid, key) = group_id.split_once('|').ok_or_else(bad)?;
    let sid: i64 = sid.parse().map_err(|_| bad())?;
    let kind = if key == "unknown" {
        GroupKind::Unknown
    } else if let Some(en) = key.strip_prefix("unmatched:") {
        GroupKind::Unmatched(en.to_string())
    } else {
        GroupKind::Class(key.parse().map_err(|_| bad())?)
    };
    Ok((sid, kind))
}

fn group_key(kind: &GroupKind) -> String {
    match kind {
        GroupKind::Class(id) => id.to_string(),
        GroupKind::Unmatched(en) => format!("unmatched:{en}"),
        GroupKind::Unknown => "unknown".to_string(),
    }
}

/// Groups of pending photos by (SuperPicky database folder, suggested species).
/// `max_conf`: only groups whose average confidence is below it (groups without
/// a confidence are always listed).
pub fn pending_groups(cat: &Catalog, max_conf: Option<f64>) -> Vec<PendingGroup> {
    let rows = {
        let conn = lock(cat);
        pending_groups_in(&conn, max_conf).unwrap_or_default()
    };
    // statfs can stall on a stale mount: resolve each distinct volume once, without the lock.
    let mut mounts: HashMap<String, Option<PathBuf>> = HashMap::new();
    rows.into_iter()
        .map(|(mut g, volume_key)| {
            let mount = mounts.entry(volume_key.clone()).or_insert_with(|| mount_of_key(&volume_key));
            if let Some(m) = mount {
                g.folder = join_mount(m, &g.folder_rel).to_string_lossy().into_owned();
            }
            g
        })
        .collect()
}

/// Groups with `folder` still unresolved (= `folder_rel`), plus each group's volume key.
fn pending_groups_in(conn: &Connection, max_conf: Option<f64>) -> rusqlite::Result<Vec<(PendingGroup, String)>> {
    let sql = format!(
        "SELECT p.source_db_id, s.volume_key, s.dir_rel, {GROUP_KEY_SQL} AS gk,
                max(p.sp_class_id), max(p.sp_species_en), max(p.sp_species_cn),
                count(*), avg(p.sp_conf), min(p.shot_at)
         FROM sp_photo p JOIN source_db s ON s.id = p.source_db_id
         WHERE {PENDING_SQL}
         GROUP BY p.source_db_id, gk
         HAVING ?1 IS NULL OR avg(p.sp_conf) IS NULL OR avg(p.sp_conf) < ?1
         ORDER BY s.volume_key, s.dir_rel, count(*) DESC, gk"
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map([max_conf], |r| {
        Ok((
            r.get::<_, i64>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, String>(2)?,
            r.get::<_, String>(3)?,
            r.get::<_, Option<i64>>(4)?,
            r.get::<_, Option<String>>(5)?,
            r.get::<_, Option<String>>(6)?,
            r.get::<_, i64>(7)?,
            r.get::<_, Option<f64>>(8)?,
            r.get::<_, Option<String>>(9)?,
        ))
    })?;
    let mut out = Vec::new();
    for row in rows {
        let (sid, volume_key, dir_rel, gk, class_id, en, cn, count, avg_conf, earliest) = row?;
        let group_id = format!("{sid}|{gk}");
        let Ok((_, kind)) = parse_group(&group_id) else { continue };
        out.push((PendingGroup {
            sample_photo_ids: group_photo_ids(conn, sid, &kind, SAMPLES_PER_GROUP, true)?,
            alt_species_en: most_common_alt(conn, sid, &kind)?,
            group_id,
            folder: dir_rel.clone(),
            folder_rel: dir_rel,
            sp_species_en: en,
            sp_species_cn: cn,
            class_id,
            count: usize::try_from(count).unwrap_or(0),
            avg_conf,
            earliest,
        }, volume_key));
    }
    Ok(out)
}

/// Pending photo ids of one group: best first when `best_first`, else by time.
fn group_photo_ids(
    conn: &Connection,
    sid: i64,
    kind: &GroupKind,
    limit: usize,
    best_first: bool,
) -> rusqlite::Result<Vec<i64>> {
    let order = if best_first {
        "p.rating DESC NULLS LAST, p.aesthetic DESC NULLS LAST, p.id"
    } else {
        "p.shot_at NULLS LAST, p.stem, p.id"
    };
    let sql = format!(
        "SELECT p.id FROM sp_photo p
         WHERE p.source_db_id = ?1 AND {GROUP_KEY_SQL} = ?2 AND {PENDING_SQL}
         ORDER BY {order} LIMIT ?3"
    );
    let mut stmt = conn.prepare(&sql)?;
    let limit = i64::try_from(limit).unwrap_or(i64::MAX);
    let ids = stmt.query_map(params![sid, group_key(kind), limit], |r| r.get(0))?;
    ids.collect()
}

fn most_common_alt(conn: &Connection, sid: i64, kind: &GroupKind) -> rusqlite::Result<Option<String>> {
    let sql = format!(
        "SELECT p.alt_species_en FROM sp_photo p
         WHERE p.source_db_id = ?1 AND {GROUP_KEY_SQL} = ?2 AND {PENDING_SQL}
           AND trim(coalesce(p.alt_species_en, '')) <> ''
         GROUP BY p.alt_species_en ORDER BY count(*) DESC, p.alt_species_en LIMIT 1"
    );
    conn.query_row(&sql, params![sid, group_key(kind)], |r| r.get(0)).optional()
}

/// Ninth column: the confirmed class (`NULL AS ...` where there is no confirmation join).
const BRIEF_COLS: &str = "p.id, p.stem, p.shot_at, p.rating, p.sp_species_en, p.sp_conf, p.is_flying, p.present";

fn brief(r: &rusqlite::Row<'_>) -> rusqlite::Result<PhotoBrief> {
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

/// Pending photos of one group, in shooting order.
pub fn group_photos(cat: &Catalog, group_id: &str) -> Vec<PhotoBrief> {
    let Ok((sid, kind)) = parse_group(group_id) else { return Vec::new() };
    let conn = lock(cat);
    let sql = format!(
        "SELECT {BRIEF_COLS}, NULL FROM sp_photo p
         WHERE p.source_db_id = ?1 AND {GROUP_KEY_SQL} = ?2 AND {PENDING_SQL}
         ORDER BY p.shot_at NULLS LAST, p.stem, p.id LIMIT ?3"
    );
    let run = || -> rusqlite::Result<Vec<PhotoBrief>> {
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(params![sid, group_key(&kind), MAX_GROUP_PHOTOS as i64], brief)?;
        rows.collect()
    };
    run().unwrap_or_default()
}

/// Applies `d` to every pending photo of the group. Returns how many changed.
pub fn decide_group(cat: &Catalog, group_id: &str, d: &Decision) -> Result<usize, ConfirmError> {
    let (sid, kind) = parse_group(group_id)?;
    let mut conn = lock(cat);
    let ids = group_photo_ids(&conn, sid, &kind, MAX_GROUP_PHOTOS, false)?;
    apply(&mut conn, &ids, d)
}

/// Applies `d` to the given photos (pending or already decided).
pub fn decide_photos(cat: &Catalog, photo_ids: &[i64], d: &Decision) -> Result<usize, ConfirmError> {
    let mut conn = lock(cat);
    let mut ids = photo_ids.to_vec();
    ids.sort_unstable();
    ids.dedup();
    apply(&mut conn, &ids, d)
}

fn apply(conn: &mut Connection, photo_ids: &[i64], d: &Decision) -> Result<usize, ConfirmError> {
    let tx = conn.transaction()?;
    if let Decision::Reassign { class_id } = d {
        let known: bool = tx
            .query_row("SELECT EXISTS(SELECT 1 FROM ref.species WHERE class_id = ?1)", [class_id], |r| r.get(0))?;
        if !known {
            return Err(ConfirmError::UnknownSpecies(*class_id));
        }
    }
    let mut changed = 0usize;
    for chunk in photo_ids.chunks(500) {
        let marks = vec!["?"; chunk.len()].join(",");
        let photos: Vec<(String, Option<i64>, Option<String>)> = {
            let mut stmt = tx.prepare(&format!(
                "SELECT photo_key, sp_class_id, sp_species_en FROM sp_photo WHERE id IN ({marks})"
            ))?;
            let rows = stmt.query_map(params_from_iter(chunk), |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
            rows.collect::<rusqlite::Result<_>>()?
        };
        if matches!(d, Decision::Accept) {
            let unmatched = photos.iter().filter(|p| p.1.is_none()).count();
            if unmatched > 0 {
                return Err(ConfirmError::Unmatched(unmatched));
            }
        }
        for (key, sp_class, sp_en) in &photos {
            let n = match d {
                Decision::Reset => tx.execute("DELETE FROM confirmation WHERE photo_key = ?1", [key])?,
                _ => {
                    let (class_id, source) = match d {
                        Decision::Accept => (*sp_class, "accepted"),
                        Decision::Reassign { class_id } => (Some(*class_id), "reassigned"),
                        _ => (None, "excluded"),
                    };
                    tx.execute(
                        "INSERT INTO confirmation(photo_key, class_id, source, sp_species_en_at_confirm, confirmed_at)
                         VALUES (?1, ?2, ?3, ?4, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
                         ON CONFLICT(photo_key) DO UPDATE SET class_id = ?2, source = ?3,
                             sp_species_en_at_confirm = ?4, confirmed_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')",
                        params![key, class_id, source, sp_en],
                    )?
                }
            };
            changed += n;
        }
    }
    tx.commit()?;
    Ok(changed)
}

/// Confirmed photos whose SuperPicky suggestion changed after the user decided.
pub fn changed_since_confirm(cat: &Catalog) -> Vec<PhotoBrief> {
    list(
        cat,
        "c.class_id IS NOT NULL
         AND coalesce(p.sp_species_en, '') <> coalesce(c.sp_species_en_at_confirm, '')",
    )
}

/// Photos the user excluded.
pub fn excluded(cat: &Catalog) -> Vec<PhotoBrief> {
    list(cat, "c.class_id IS NULL")
}

fn list(cat: &Catalog, cond: &str) -> Vec<PhotoBrief> {
    let conn = lock(cat);
    let sql = format!(
        "SELECT {BRIEF_COLS}, c.class_id FROM confirmation c JOIN sp_photo p ON p.photo_key = c.photo_key
         WHERE {cond} ORDER BY p.shot_at NULLS LAST, p.stem, p.id LIMIT ?1"
    );
    let run = || -> rusqlite::Result<Vec<PhotoBrief>> {
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map([MAX_GROUP_PHOTOS as i64], brief)?;
        rows.collect()
    };
    run().unwrap_or_default()
}

pub fn pending_count(cat: &Catalog) -> usize {
    let conn = lock(cat);
    conn.query_row(&format!("SELECT count(*) FROM sp_photo p WHERE {PENDING_SQL}"), [], |r| r.get::<_, i64>(0))
        .map(|n| usize::try_from(n).unwrap_or(0))
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::stats::geo::Geo;
    use crate::stats::scan::scan;
    use crate::stats::testutil::{SpRow, TempDir, make_report_db};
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

    /// day1: 3 Crescent Honeyeater, 1 Kookaburra, 1 unknown bird, 1 no bird, 1 unmatched name.
    fn setup() -> (TempDir, Catalog) {
        let t = TempDir::new("confirm");
        let day1 = t.path().join("day1");
        let mut nobird = row("nb", "nb.NEF", None, "2026:10:26 07:00:00");
        nobird.has_bird = false;
        let mut low = row("h3", "CH/h3.NEF", Some("Crescent Honeyeater"), "2026:10:26 08:00:03");
        low.conf = Some(0.5);
        low.rating = 3;
        make_report_db(
            &day1,
            &[
                row("h1", "CH/h1.NEF", Some("Crescent Honeyeater"), "2026:10:26 08:00:01"),
                row("h2", "CH/h2.NEF", Some("Crescent Honeyeater"), "2026:10:26 08:00:02"),
                low,
                row("k1", "LK/k1.NEF", Some("Laughing Kookaburra"), "2026:10:26 09:00:00"),
                row("u1", "u1.NEF", None, "2026:10:26 10:00:00"),
                row("x1", "x1.NEF", Some("Mystery Warbler"), "2026:10:26 11:00:00"),
                nobird,
            ],
        );
        let cat = Catalog::open_test();
        rescan(&cat, t.path());
        (t, cat)
    }

    fn group<'a>(groups: &'a [PendingGroup], suffix: &str) -> &'a PendingGroup {
        groups.iter().find(|g| g.group_id.ends_with(suffix)).unwrap_or_else(|| panic!("{suffix} in {groups:?}"))
    }

    fn confirmed(cat: &Catalog, stem: &str) -> Option<(Option<i64>, String)> {
        let conn = cat.conn.lock().unwrap();
        conn.query_row(
            "SELECT c.class_id, c.source FROM confirmation c JOIN sp_photo p ON p.photo_key = c.photo_key WHERE p.stem = ?1",
            [stem],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .unwrap()
    }

    fn id_of(cat: &Catalog, stem: &str) -> i64 {
        cat.conn.lock().unwrap().query_row("SELECT id FROM sp_photo WHERE stem = ?1", [stem], |r| r.get(0)).unwrap()
    }

    #[test]
    fn groups_by_folder_and_species() {
        let (_t, cat) = setup();
        let g = pending_groups(&cat, None);
        assert_eq!(g.len(), 4, "{g:?}");
        let ch = group(&g, "|101");
        assert_eq!((ch.count, ch.class_id), (3, Some(101)));
        assert_eq!(ch.sp_species_en.as_deref(), Some("Crescent Honeyeater"));
        assert_eq!(ch.folder_rel.rsplit('/').next(), Some("day1"));
        assert_eq!(ch.earliest.as_deref(), Some("2026-10-26T08:00:01"));
        // Best rated first.
        assert_eq!(ch.sample_photo_ids.first(), Some(&id_of(&cat, "h3")));
        assert_eq!(ch.sample_photo_ids.len(), 3);
        assert!((ch.avg_conf.unwrap() - (0.9 + 0.9 + 0.5) / 3.0).abs() < 1e-9);
        assert_eq!(group(&g, "|102").count, 1);
        assert_eq!(pending_count(&cat), 6);
    }

    #[test]
    fn has_bird_zero_not_pending() {
        let (_t, cat) = setup();
        let all: usize = pending_groups(&cat, None).iter().map(|g| g.count).sum();
        assert_eq!(all, 6);
        assert!(pending_groups(&cat, None).iter().all(|g| group_photos(&cat, &g.group_id).iter().all(|p| p.stem != "nb")));
    }

    #[test]
    fn unknown_group_listed() {
        let (_t, cat) = setup();
        let g = pending_groups(&cat, None);
        let u = group(&g, "|unknown");
        assert_eq!((u.count, u.class_id, u.sp_species_en.clone()), (1, None, None));
    }

    #[test]
    fn unmatched_group_listed() {
        let (_t, cat) = setup();
        let g = pending_groups(&cat, None);
        let x = group(&g, "|unmatched:Mystery Warbler");
        assert_eq!((x.count, x.class_id), (1, None));
    }

    #[test]
    fn accept_group() {
        let (_t, cat) = setup();
        let gid = group(&pending_groups(&cat, None), "|101").group_id.clone();
        assert_eq!(decide_group(&cat, &gid, &Decision::Accept).unwrap(), 3);
        assert_eq!(confirmed(&cat, "h1"), Some((Some(101), "accepted".into())));
        assert!(pending_groups(&cat, None).iter().all(|g| !g.group_id.ends_with("|101")));
        assert_eq!(pending_count(&cat), 3);
        // Deciding an emptied group again changes nothing.
        assert_eq!(decide_group(&cat, &gid, &Decision::Accept).unwrap(), 0);
    }

    #[test]
    fn accept_unmatched_is_error() {
        let (_t, cat) = setup();
        let g = pending_groups(&cat, None);
        for suffix in ["|unknown", "|unmatched:Mystery Warbler"] {
            let gid = &group(&g, suffix).group_id;
            assert!(matches!(decide_group(&cat, gid, &Decision::Accept), Err(ConfirmError::Unmatched(1))));
        }
        assert_eq!(pending_count(&cat), 6, "a failed decision changes nothing");
        // A mixed selection fails as a whole.
        let ids = [id_of(&cat, "h1"), id_of(&cat, "u1")];
        assert!(decide_photos(&cat, &ids, &Decision::Accept).is_err());
        assert_eq!(confirmed(&cat, "h1"), None);
    }

    #[test]
    fn reassign_photos() {
        let (_t, cat) = setup();
        let ids = [id_of(&cat, "u1"), id_of(&cat, "x1")];
        let doubled = [ids[0], ids[1], ids[0]];
        assert_eq!(decide_photos(&cat, &doubled, &Decision::Reassign { class_id: 103 }).unwrap(), 2);
        assert_eq!(confirmed(&cat, "u1"), Some((Some(103), "reassigned".into())));
        assert_eq!(confirmed(&cat, "x1"), Some((Some(103), "reassigned".into())));
        assert!(matches!(
            decide_photos(&cat, &ids, &Decision::Reassign { class_id: 99_999 }),
            Err(ConfirmError::UnknownSpecies(99_999))
        ));
        assert_eq!(confirmed(&cat, "u1"), Some((Some(103), "reassigned".into())));
    }

    #[test]
    fn exclude_then_reset_returns_to_pending() {
        let (_t, cat) = setup();
        let gid = group(&pending_groups(&cat, None), "|102").group_id.clone();
        assert_eq!(decide_group(&cat, &gid, &Decision::Exclude).unwrap(), 1);
        assert_eq!(confirmed(&cat, "k1"), Some((None, "excluded".into())));
        assert_eq!(excluded(&cat).iter().map(|p| p.stem.as_str()).collect::<Vec<_>>(), ["k1"]);
        assert_eq!(pending_count(&cat), 5);
        assert_eq!(decide_photos(&cat, &[id_of(&cat, "k1")], &Decision::Reset).unwrap(), 1);
        assert_eq!(confirmed(&cat, "k1"), None);
        assert_eq!(pending_count(&cat), 6);
        assert!(excluded(&cat).is_empty());
    }

    #[test]
    fn max_conf_filter() {
        let (_t, cat) = setup();
        // Crescent avg 0.77, Kookaburra 0.9, unknown/unmatched: unknown has no conf (listed),
        // unmatched has 0.9.
        let g = pending_groups(&cat, Some(0.8));
        let mut ids: Vec<&str> = g.iter().map(|g| g.group_id.split_once('|').unwrap().1).collect();
        ids.sort();
        assert_eq!(ids, ["101", "unknown"]);
    }

    #[test]
    fn bad_group_ids() {
        let (_t, cat) = setup();
        for gid in ["", "x", "1", "a|101", "1|abc"] {
            assert!(matches!(decide_group(&cat, gid, &Decision::Accept), Err(ConfirmError::BadGroup(_))), "{gid}");
            assert!(group_photos(&cat, gid).is_empty());
        }
    }

    #[test]
    fn decision_json_shape() {
        let d: Decision = serde_json::from_str(r#"{"kind":"reassign","classId":7}"#).unwrap();
        assert_eq!(d, Decision::Reassign { class_id: 7 });
        let d: Decision = serde_json::from_str(r#"{"kind":"accept"}"#).unwrap();
        assert_eq!(d, Decision::Accept);
    }

    #[test]
    fn nested_takeover_keeps_photo_confirmed() {
        let (t, cat) = setup();
        let ids = [id_of(&cat, "h1")];
        decide_photos(&cat, &ids, &Decision::Accept).unwrap();
        let before = pending_count(&cat);
        assert_eq!(confirmed(&cat, "h1").map(|c| c.0), Some(Some(101)));
        // A child database now covers h1 (CH/h1.NEF under day1) and takes the photo over.
        let child = t.path().join("day1/CH");
        make_report_db(&child, &[row("h1", "h1.NEF", Some("Crescent Honeyeater"), "2026:10:26 08:00:01")]);
        rescan(&cat, t.path());
        assert_eq!(pending_count(&cat), before);
        assert_eq!(confirmed(&cat, "h1").map(|c| c.0), Some(Some(101)));
    }

    #[test]
    fn rescan_keeps_confirmation_after_move() {
        let (t, cat) = setup();
        let gid = group(&pending_groups(&cat, None), "|101").group_id.clone();
        decide_group(&cat, &gid, &Decision::Accept).unwrap();
        // SuperPicky re-runs: h1 is re-identified as a Kookaburra and moved to another folder.
        let day1 = t.path().join("day1");
        rewrite(
            &day1,
            &[
                row("h1", "LK/h1.NEF", Some("Laughing Kookaburra"), "2026:10:26 08:00:01"),
                row("h2", "CH/h2.NEF", Some("Crescent Honeyeater"), "2026:10:26 08:00:02"),
                row("h3", "CH/h3.NEF", Some("Crescent Honeyeater"), "2026:10:26 08:00:03"),
            ],
        );
        rescan(&cat, t.path());
        assert_eq!(confirmed(&cat, "h1"), Some((Some(101), "accepted".into())));
        let path: String = cat
            .conn
            .lock()
            .unwrap()
            .query_row("SELECT path_rel FROM sp_photo WHERE stem = 'h1'", [], |r| r.get(0))
            .unwrap();
        assert!(path.ends_with("day1/LK/h1.NEF"), "{path}");
        let changed = changed_since_confirm(&cat);
        assert_eq!(changed.iter().map(|p| p.stem.as_str()).collect::<Vec<_>>(), ["h1"]);
        assert_eq!(changed[0].sp_species_en.as_deref(), Some("Laughing Kookaburra"));
        assert_eq!(changed[0].confirmed_class_id, Some(101));
        // h1 is not pending again.
        assert!(pending_groups(&cat, None).iter().all(|g| group_photos(&cat, &g.group_id).iter().all(|p| p.stem != "h1")));
    }

    #[test]
    fn removed_photo_still_confirmed() {
        let (t, cat) = setup();
        decide_photos(&cat, &[id_of(&cat, "k1")], &Decision::Accept).unwrap();
        rewrite(&t.path().join("day1"), &[row("h1", "CH/h1.NEF", Some("Crescent Honeyeater"), "2026:10:26 08:00:01")]);
        rescan(&cat, t.path());
        assert_eq!(confirmed(&cat, "k1"), Some((Some(102), "accepted".into())));
        let present: i64 =
            cat.conn.lock().unwrap().query_row("SELECT present FROM sp_photo WHERE stem = 'k1'", [], |r| r.get(0)).unwrap();
        assert_eq!(present, 0);
        // Pending photos that vanished from SuperPicky's database (h2, h3, u1, x1) leave
        // the queue; h1 is still there and still pending.
        assert_eq!(pending_count(&cat), 1);
    }
}
