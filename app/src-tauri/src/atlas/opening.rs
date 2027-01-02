//! 开场动画「群鸟归树」用的照片：成片和收录记录里选一批，每种鸟先保证一张。
//!
//! Photos for the opening animation: a selection of artworks and records, one of every species first.

use std::collections::{HashMap, HashSet};

use rusqlite::{Connection, params};
use serde::Serialize;

use crate::species_ref::{self, SpeciesInfo};

use super::db::{AtlasDb, get_kv, set_kv};
use super::recap::{self, recap};

/// 同屏最多这么多张，再多也看不清，旧电脑还会卡。
/// More at once could not be told apart, and would stutter on older computers.
pub const MAX_PHOTOS: usize = 150;

const OPENING_PHOTO_KEY: &str = "opening_photo";

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct OpeningPhoto {
    /// `"a"` for artwork, `"r"` for field_record.
    pub kind: &'static str,
    pub id: i64,
    pub species: SpeciesInfo,
    pub shot_at: Option<String>,
    pub country: Option<String>,
    pub region: Option<String>,
    /// 上次播放之后才收进来的鸟种 / A species added since the last showing.
    pub is_new: bool,
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Opening {
    /// 第一张满屏开场 / The first one fills the screen.
    pub photos: Vec<OpeningPhoto>,
    pub artworks: usize,
    pub records: usize,
    pub species: usize,
    pub families: usize,
    pub places: usize,
    pub new_species: usize,
}

struct Row {
    kind: &'static str,
    id: i64,
    class_id: i64,
    family: Option<String>,
    shot_at: Option<String>,
    country: Option<String>,
    region: Option<String>,
    added_at: String,
    landscape: bool,
}

/// 每种鸟里最好的排最前：封面、成片、星级、日期 / Best of each species first: cover, artwork, stars, date.
const ROWS_SQL: &str = "
SELECT kind, id, p.class_id, t.family_sci, shot_at, country, region, added_at, landscape FROM (
    SELECT 'a' AS kind, a.id, a.class_id, a.shot_at, a.country, a.region, a.archived_at AS added_at,
           COALESCE(a.width > a.height * 1.2, 0) AS landscape, a.rating AS rating,
           (c.artwork_id IS NOT NULL) AS cover
    FROM artwork a LEFT JOIN species_cover c ON c.class_id = a.class_id AND c.artwork_id = a.id
    UNION ALL
    SELECT 'r', id, class_id, shot_at, country, region, recorded_at, 0, COALESCE(rating, 0), 0 FROM field_record
) p
JOIN ref.taxon t ON t.class_id = p.class_id
ORDER BY cover DESC, kind, rating DESC, COALESCE(shot_at, added_at) DESC, id DESC";

/// `since`：上次播放的时间，没播过就没有「新鸟种」。
/// `since` is the last showing; without one nothing counts as new.
///
/// `year`：只取这一年拍的，数字与回顾页相同，「新」改指这一年首次出现在生命树里，不看 `since`。
/// `"all"` 是全部照片，数字同样取自回顾页，没有「新」。
/// With a `year`, only photos taken in it, or every photo for `"all"`, when nothing is new. The numbers are those of the Recap page, and new means first
/// seen in the atlas that year, whatever `since` says.
pub fn opening(db: &AtlasDb, since: Option<&str>, year: Option<&str>) -> Result<Opening, String> {
    // 它自己要加锁，得在下面加锁之前 / It takes the lock itself, so it goes first.
    let yearly = year.map(|y| recap(db, Some(y))).transpose()?;
    let conn = db.lock();
    let mut rows = load_rows(&conn).map_err(|e| e.to_string())?;
    if let Some(y) = year.filter(|y| *y != recap::ALL) {
        rows.retain(|r| r.shot_at.as_deref().and_then(recap::year_of) == Some(y));
    }
    let Some(hero) = pick_hero(&rows, get_kv(&conn, OPENING_PHOTO_KEY).as_deref()) else {
        return Ok(Opening::default());
    };

    let mut first_added: HashMap<i64, &str> = HashMap::new();
    for r in &rows {
        let first = first_added.entry(r.class_id).or_insert(&r.added_at);
        *first = (*first).min(&r.added_at);
    }
    let fresh: Option<HashSet<i64>> =
        yearly.as_ref().map(|r| r.fresh.iter().map(|f| f.species.class_id).collect());
    let is_new = |class_id: i64| match &fresh {
        Some(fresh) => fresh.contains(&class_id),
        None => since.is_some_and(|s| first_added.get(&class_id).is_some_and(|a| *a > s)),
    };

    let mut out = Opening {
        artworks: rows.iter().filter(|r| r.kind == "a").count(),
        records: rows.iter().filter(|r| r.kind == "r").count(),
        species: first_added.len(),
        families: rows.iter().filter_map(|r| r.family.as_deref()).collect::<HashSet<_>>().len(),
        places: rows.iter().filter_map(|r| r.region.as_deref().or(r.country.as_deref())).collect::<HashSet<_>>().len(),
        new_species: first_added.keys().filter(|c| is_new(**c)).count(),
        photos: Vec::new(),
    };
    if let Some(r) = &yearly {
        (out.artworks, out.records, out.species) = (r.artworks, r.records, r.species);
        out.places = r.places.len();
        out.new_species = r.new_species.unwrap_or(0);
    }
    for i in select(&rows, hero, &is_new) {
        let r = &rows[i];
        let Some(species) = species_ref::species(&conn, r.class_id) else { continue };
        out.photos.push(OpeningPhoto {
            kind: r.kind,
            id: r.id,
            species,
            shot_at: r.shot_at.clone(),
            country: r.country.clone(),
            region: r.region.clone(),
            is_new: is_new(r.class_id),
        });
    }
    Ok(out)
}

/// 演示照片的鸟名和分类：只查自带的鸟种库，不碰用户的图鉴。
/// Names and families for the demo photos, from the bundled reference only; the user's atlas is not touched.
pub fn demo_species(db: &AtlasDb, class_ids: &[i64]) -> Vec<SpeciesInfo> {
    let conn = db.lock();
    class_ids.iter().take(MAX_PHOTOS).filter_map(|id| species_ref::species(&conn, *id)).collect()
}

/// 选哪张照片开场；`None` 恢复自动 / Chooses the first photo; `None` goes back to automatic.
pub fn set_opening_photo(db: &AtlasDb, artwork_id: Option<i64>) -> Result<(), String> {
    let id = artwork_id.map(|id| id.to_string());
    set_kv(&db.lock(), OPENING_PHOTO_KEY, id.as_deref()).map_err(|e| e.to_string())
}

pub fn opening_photo(db: &AtlasDb) -> Option<i64> {
    get_kv(&db.lock(), OPENING_PHOTO_KEY)?.parse().ok()
}

fn load_rows(conn: &Connection) -> rusqlite::Result<Vec<Row>> {
    conn.prepare(ROWS_SQL)?
        .query_map(params![], |r| {
            Ok(Row {
                kind: if r.get::<_, String>(0)? == "a" { "a" } else { "r" },
                id: r.get(1)?,
                class_id: r.get(2)?,
                family: r.get(3)?,
                shot_at: r.get(4)?,
                country: r.get(5)?,
                region: r.get(6)?,
                added_at: r.get(7)?,
                landscape: r.get(8)?,
            })
        })?
        .collect()
}

/// 用户指定的；否则最新的横构图成片，再不行就最新的成片、最新的记录。
/// The user's choice, else the newest landscape artwork, the newest artwork, the newest record.
fn pick_hero(rows: &[Row], chosen: Option<&str>) -> Option<usize> {
    let chosen = chosen.and_then(|id| id.parse::<i64>().ok());
    if let Some(i) = rows.iter().position(|r| r.kind == "a" && Some(r.id) == chosen) {
        return Some(i);
    }
    (0..rows.len()).max_by_key(|&i| {
        let r = &rows[i];
        (r.kind == "a", r.landscape, r.shot_at.as_deref().unwrap_or(&r.added_at), r.id)
    })
}

/// 开场那张在最前，接着每种鸟一张（新鸟种和还没出现的科优先），有余位再轮流加每种的第二张、第三张。
/// The lead, then one of each species (new ones and unseen families first), then second and third photos in turn.
fn select(rows: &[Row], hero: usize, is_new: &impl Fn(i64) -> bool) -> Vec<usize> {
    let mut nth: HashMap<i64, usize> = HashMap::from([(rows[hero].class_id, 1)]);
    let mut families: HashSet<Option<&str>> = HashSet::from([rows[hero].family.as_deref()]);
    let mut ranked: Vec<(usize, bool, bool, usize)> = Vec::new();
    for (i, r) in rows.iter().enumerate().filter(|(i, _)| *i != hero) {
        let n = nth.entry(r.class_id).or_insert(0);
        let first = *n == 0;
        ranked.push((*n, !(first && is_new(r.class_id)), !(first && families.insert(r.family.as_deref())), i));
        *n += 1;
    }
    ranked.sort_unstable();
    std::iter::once(hero).chain(ranked.into_iter().map(|r| r.3)).take(MAX_PHOTOS).collect()
}

/// 只写 MP4，写完整了才换上去，返回实际路径。
/// Writes an MP4 and nothing else, in place only once complete; returns the path written.
pub fn save_video(path: &str, video: &[u8]) -> Result<String, String> {
    let is_mp4 = video.get(4..8) == Some(b"ftyp".as_slice());
    super::share::save_checked(path, video, &["mp4"], is_mp4)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_video_is_saved_whole_and_only_as_mp4() {
        let dir = TempDir::new("atlas-video");
        let at = |name: &str| dir.path().join(name).to_string_lossy().into_owned();
        let video = b"\0\0\0\x20ftypisom-rest";
        let saved = save_video(&at("生命树.mp4"), video).unwrap();
        assert_eq!(std::fs::read(&saved).unwrap(), video);
        // 对话框已经问过要不要替换 / The dialog has asked about replacing.
        save_video(&at("生命树.mp4"), b"\0\0\0\x20ftypnew").unwrap();
        assert_eq!(std::fs::read(&saved).unwrap(), b"\0\0\0\x20ftypnew");
        // 补上扩展名后撞上已有文件，不覆盖 / An added extension never replaces a file.
        assert!(save_video(&at("生命树"), video).is_err());
        assert!(save_video(&at("b"), video).unwrap().ends_with("b.mp4"));
        assert!(save_video(&at("c.mp4"), b"not a video").is_err());
        assert!(save_video("relative.mp4", video).is_err());
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 2);
    }
    use crate::testutil::TempDir;

    fn artwork(db: &AtlasDb, id: i64, class_id: i64, shot: &str, added: &str, w: i64, h: i64) {
        db.lock()
            .execute(
                "INSERT INTO artwork(id, content_hash, file_rel, orig_filename, file_ext, file_size, width, height,
                    class_id, shot_at, archived_at, country, region)
                 VALUES (?1, ?1, ?1, 'a.jpg', 'jpg', 1, ?5, ?6, ?2, ?3, ?4, 'AU', 'AU-VIC')",
                params![id, class_id, shot, added, w, h],
            )
            .unwrap();
    }

    fn record(db: &AtlasDb, id: i64, class_id: i64, added: &str) {
        db.lock()
            .execute(
                "INSERT INTO field_record(id, record_key, class_id, recorded_at, thumb_rel, country)
                 VALUES (?1, ?1, ?2, ?3, 'r.jpg', 'AU')",
                params![id, class_id, added],
            )
            .unwrap();
    }

    #[test]
    fn an_empty_atlas_has_no_opening() {
        let dir = TempDir::new("atlas-opening-empty");
        let db = AtlasDb::open_test(dir.path().join("rec"));
        assert!(opening(&db, None, None).unwrap().photos.is_empty());
    }

    #[test]
    fn the_lead_is_the_newest_landscape_unless_chosen() {
        let dir = TempDir::new("atlas-opening-lead");
        let db = AtlasDb::open_test(dir.path().join("rec"));
        artwork(&db, 1, 101, "2026-01-01", "2026-06-01T00:00:00Z", 3000, 2000);
        artwork(&db, 2, 102, "2026-02-01", "2026-06-01T00:00:00Z", 3000, 2000);
        artwork(&db, 3, 103, "2026-03-01", "2026-06-01T00:00:00Z", 2000, 3000);
        record(&db, 1, 104, "2026-07-01T00:00:00Z");
        let lead = || opening(&db, None, None).map(|o| (o.photos[0].kind, o.photos[0].id)).unwrap();
        assert_eq!(lead(), ("a", 2));
        set_opening_photo(&db, Some(3)).unwrap();
        assert_eq!(lead(), ("a", 3));
        // 指定的那张被删掉后恢复自动 / A chosen photo that is gone falls back to automatic.
        db.lock().execute("DELETE FROM artwork WHERE id = 3", []).unwrap();
        assert_eq!(lead(), ("a", 2));

        // 删除时清掉指定，编号被新照片用上也不会跟过去 / Deleting clears the choice, as ids are reused.
        set_opening_photo(&db, Some(1)).unwrap();
        super::super::archive::delete_artwork(&db, 1, false).unwrap();
        assert_eq!(opening_photo(&db), None);
        artwork(&db, 1, 101, "2026-01-01", "2026-06-01T00:00:00Z", 3000, 2000);

        let all = opening(&db, None, None).unwrap();
        assert_eq!((all.artworks, all.records, all.species, all.families, all.places), (2, 1, 3, 3, 2));
    }

    #[test]
    fn only_species_first_added_since_the_last_showing_are_new() {
        let dir = TempDir::new("atlas-opening-new");
        let db = AtlasDb::open_test(dir.path().join("rec"));
        record(&db, 1, 102, "2026-06-01T00:00:00Z");
        artwork(&db, 1, 102, "2026-01-01", "2026-09-01T00:00:00Z", 3000, 2000);
        artwork(&db, 2, 103, "2026-01-01", "2026-09-01T00:00:00Z", 2000, 2000);
        let new = |since| {
            let o = opening(&db, since, None).unwrap();
            let ids: HashSet<i64> = o.photos.iter().filter(|p| p.is_new).map(|p| p.species.class_id).collect();
            assert_eq!(ids.len(), o.new_species);
            ids
        };
        assert_eq!(new(Some("2026-08-01T00:00:00.000Z")), HashSet::from([103]));
        assert!(new(Some("2026-10-01T00:00:00.000Z")).is_empty());
        assert!(new(None).is_empty());
    }

    #[test]
    fn a_year_shows_only_its_own_photos_and_the_recap_numbers() {
        let dir = TempDir::new("atlas-opening-year");
        let db = AtlasDb::open_test(dir.path().join("rec"));
        artwork(&db, 1, 101, "2025-05-01", "2026-06-01T00:00:00Z", 3000, 2000);
        artwork(&db, 2, 101, "2026-01-01", "2026-06-01T00:00:00Z", 3000, 2000);
        artwork(&db, 3, 102, "2026-02-01", "2026-06-01T00:00:00Z", 2000, 3000);
        // 没有拍摄时间，不属于任何一年 / Without a date it belongs to no year.
        record(&db, 1, 103, "2026-07-01T00:00:00Z");
        // 分类表里没有的鸟种，回顾也算 / Missing from the taxonomy, but counted by the recap.
        artwork(&db, 4, 999_999, "2026-03-01", "2026-06-01T00:00:00Z", 2000, 2000);
        // 指定的开场照片是另一年的，不能用 / The chosen photo is from another year.
        set_opening_photo(&db, Some(1)).unwrap();

        let o = opening(&db, Some("2026-01-01T00:00:00Z"), Some("2026")).unwrap();
        let r = recap(&db, Some("2026")).unwrap();
        assert_eq!((o.species, o.artworks, o.records, o.places), (r.species, r.artworks, r.records, r.places.len()));
        assert_eq!(Some(o.new_species), r.new_species);
        assert_eq!(o.photos[0].id, 2);
        assert!(o.photos.iter().all(|p| p.shot_at.as_deref().unwrap().starts_with("2026")));
        // 「新」指首次出现在生命树里，与上次播放无关 / New means first seen in the atlas, whatever was shown last.
        let new: HashSet<i64> = o.photos.iter().filter(|p| p.is_new).map(|p| p.species.class_id).collect();
        assert_eq!(new, HashSet::from([102]));
        // 看全部时数字也和回顾页一样，没有「新增」 / Over all years the numbers match the recap too, and nothing is new.
        let (o, r) = (opening(&db, None, Some("all")).unwrap(), recap(&db, Some("all")).unwrap());
        assert_eq!((o.species, o.artworks, o.records, o.places), (r.species, r.artworks, r.records, r.places.len()));
        assert_eq!((o.species, o.new_species, o.photos[0].id), (4, 0, 1));
        assert!(o.photos.iter().all(|p| !p.is_new));
        // 没有照片的年份是空的，不会换成别的年份 / A year without photos is empty, never another year.
        assert!(opening(&db, None, Some("2019")).unwrap().photos.is_empty());
    }

    /// 每张演示照片的编号都要能在真正的鸟种库里查到目和科，否则那只鸟没有枝头可落。
    /// Every demo photo must resolve to an order and family in the real reference, or its bird has no branch.
    #[test]
    fn every_demo_photo_has_a_branch() {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
        let reference = rusqlite::Connection::open_with_flags(
            root.join("resources/species_ref.sqlite"),
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
        )
        .unwrap();
        let (mut photos, mut leads) = (0, 0);
        for entry in std::fs::read_dir(root.join("../src/assets/openingDemo")).unwrap() {
            let name = entry.unwrap().file_name().into_string().unwrap();
            let Some(stem) = name.strip_suffix(".webp") else { continue };
            let id = match stem.strip_prefix("lead-") {
                Some(id) => {
                    leads += 1;
                    id
                }
                None => {
                    photos += 1;
                    stem.split_once('-').unwrap().0
                }
            };
            let known: i64 = reference
                .query_row(
                    "SELECT COUNT(*) FROM species s JOIN taxon t ON t.class_id = s.class_id
                     WHERE s.class_id = ?1 AND t.order_sci IS NOT NULL AND t.family_sci IS NOT NULL",
                    [id.parse::<i64>().unwrap()],
                    |r| r.get(0),
                )
                .unwrap();
            assert_eq!(known, 1, "{name}");
        }
        assert_eq!(leads, 1);
        assert!((8..=MAX_PHOTOS).contains(&photos));
    }

    #[test]
    fn every_species_gets_a_photo_before_any_gets_more() {
        let dir = TempDir::new("atlas-opening-cap");
        let db = AtlasDb::open_test(dir.path().join("rec"));
        for i in 0..400 {
            record(&db, i + 1, 102, "2026-06-01T00:00:00Z");
        }
        for (i, class_id) in [101, 103, 104, 105].into_iter().enumerate() {
            record(&db, 500 + i as i64, class_id, "2026-01-01T00:00:00Z");
        }
        let o = opening(&db, None, None).unwrap();
        assert_eq!((o.photos.len(), o.records, o.species), (MAX_PHOTOS, 404, 5));
        let first: HashSet<i64> = o.photos[..5].iter().map(|p| p.species.class_id).collect();
        assert_eq!(first.len(), 5);
    }
}
