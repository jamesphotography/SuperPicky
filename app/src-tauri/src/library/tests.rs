use super::*;
use crate::testutil::TempDir;

const TABLE: &str = "CREATE TABLE photos (filename TEXT, has_bird INTEGER, rating INTEGER, confidence REAL,
    head_sharp REAL, left_eye REAL, right_eye REAL, beak REAL, nima_score REAL, iso INTEGER, is_flying INTEGER,
    focus_status TEXT, bird_species_cn TEXT, bird_species_en TEXT, birdid_confidence REAL, burst_id INTEGER,
    date_time_original TEXT, camera_model TEXT, current_path TEXT);";

struct Setup {
    dir: TempDir,
    library: Library,
}

impl Setup {
    fn new() -> Setup {
        let dir = TempDir::new("library");
        let library = Library::open(Path::new(":memory:"), Path::new("")).unwrap();
        Setup { dir, library }
    }

    /// 一个选过片的文件夹 / A culled folder.
    fn day(&self, name: &str) -> Day {
        let root = self.dir.path().join(name);
        std::fs::create_dir_all(root.join(".superpicky")).unwrap();
        let root = plain(&root);
        let conn = Connection::open(root.join(".superpicky").join("report.db")).unwrap();
        conn.execute_batch(TABLE).unwrap();
        Day { root, conn: Some(conn) }
    }

    fn sync(&self, day: &Day) -> Synced {
        self.library.sync(&day.root).unwrap()
    }

    fn best(&self, key: &str) -> Vec<String> {
        self.stems(key, &Query { collapse: true, ..Query::default() })
    }

    fn list(&self, key: &str, query: &Query) -> BestPhotos {
        // 南半球算一个地方，北半球算另一个 / The hemispheres stand in for places.
        self.library.best(key, query, &|lat, _| Some(if lat < 0.0 { "AU".into() } else { "GB".into() })).unwrap()
    }

    fn stems(&self, key: &str, query: &Query) -> Vec<String> {
        self.list(key, query).photos.into_iter().map(|p| p.stem).collect()
    }

    fn species(&self) -> Vec<(String, usize, usize)> {
        self.library.species().unwrap().into_iter().map(|s| (s.key, s.photos, s.folders)).collect()
    }
}

struct Day {
    root: PathBuf,
    conn: Option<Connection>,
}

impl Day {
    /// 越锐利分数越高，其余相同 / The sharper the better; all else is equal.
    fn add(&self, stem: &str, species: &str, sharp: f64, burst: Option<i64>) {
        std::fs::write(self.root.join(format!("{stem}.NEF")), b"raw").unwrap();
        self.conn()
            .execute(
                "INSERT INTO photos VALUES (?1,1,2,0.9,?3,0.9,0.5,0.9,5.0,400,0,'GOOD',NULL,?2,92.0,?4,?5,'Z 9',?6)",
                params![stem, species, sharp, burst, format!("2026:10:10 07:{stem}:00"), format!("{stem}.NEF")],
            )
            .unwrap();
    }

    fn run(&self, sql: &str) {
        self.conn().execute_batch(sql).unwrap();
    }

    fn conn(&self) -> &Connection {
        self.conn.as_ref().expect("closed")
    }

    /// 引擎已经退出。Windows 上文件还开着就不能移动或删除文件夹，所以移动之前先关；
    /// 总库若占着 `report.db` 不放，那里也会失败。
    /// The engine has quit. Windows refuses to move or delete a folder with an open file, so close
    /// before doing so; it would fail there too if the library kept `report.db` open.
    fn close(&mut self) {
        self.conn = None;
    }
}

#[test]
fn a_folder_is_recorded_again_only_when_its_results_change() {
    let s = Setup::new();
    let day = s.day("day");
    day.add("01", "Robin", 500.0, None);
    day.add("02", "Wren", 500.0, None);
    day.run("INSERT INTO photos(filename, has_bird) VALUES ('03', 0)");
    assert_eq!(s.sync(&day), Synced::Updated);
    assert_eq!(s.sync(&day), Synced::Unchanged);
    let folders = s.library.folders().unwrap();
    assert_eq!((folders.len(), folders[0].photos, folders[0].birds), (1, 3, 2));
    assert_eq!(folders[0].path, text(&day.root));

    day.run("UPDATE photos SET bird_species_en = 'Robin' WHERE filename = '02'");
    assert_eq!(s.sync(&day), Synced::Updated);
    assert_eq!(s.species(), [("name:robin".to_string(), 2, 1)]);
}

/// 重置之后不再算选过；硬盘没插时记录留着 / Gone after a reset, but kept while the drive is away.
#[test]
fn a_reset_folder_is_forgotten_but_an_unplugged_one_is_kept() {
    let s = Setup::new();
    let mut day = s.day("day");
    day.add("01", "Robin", 500.0, None);
    s.sync(&day);
    day.close();
    std::fs::remove_dir_all(day.root.join(".superpicky")).unwrap();
    assert_eq!(s.sync(&day), Synced::Forgotten);
    assert!(s.library.folders().unwrap().is_empty() && s.species().is_empty());
    // Never culled: nothing to do.
    assert_eq!(s.sync(&day), Synced::NotCulled);

    let mut away = s.day("away");
    away.add("01", "Robin", 500.0, None);
    s.sync(&away);
    away.close();
    std::fs::rename(&away.root, s.dir.path().join("elsewhere")).unwrap();
    assert_eq!(s.sync(&away), Synced::Unreachable);
    assert_eq!(s.library.folders().unwrap().len(), 1);
}

#[test]
fn best_photos_come_from_all_folders_one_per_burst() {
    let s = Setup::new();
    let (a, b) = (s.day("a"), s.day("b"));
    a.add("01", "Robin", 300.0, None);
    a.add("02", "Robin", 700.0, Some(1));
    a.add("03", "Robin", 690.0, Some(1));
    b.add("04", "robin ", 500.0, Some(1));
    b.add("05", "Robin", 40.0, None);
    b.add("06", "Wren", 900.0, None);
    s.sync(&a);
    s.sync(&b);
    // The same burst number in another folder is another burst; the one failing the gates is last.
    assert_eq!(s.best("name:robin"), ["02", "04", "01", "05"]);
    let first = &s.list("name:robin", &Query { collapse: true, ..Query::default() }).photos[0];
    assert_eq!((first.scene_photos, first.path.as_str()), (2, &*text(&a.root.join("02.NEF"))));
    assert_eq!(s.species(), [("name:robin".to_string(), 5, 2), ("name:wren".to_string(), 1, 1)]);

    // The user's own 4 and 5 stars go before the computed order.
    a.run("UPDATE photos SET rating = 5 WHERE filename = '01'");
    s.sync(&a);
    assert_eq!(s.best("name:robin")[0], "01");

    // Deleted behind our back: the next of the burst takes its place.
    std::fs::remove_file(a.root.join("02.NEF")).unwrap();
    assert_eq!(s.best("name:robin"), ["01", "03", "04", "05"]);
}

/// 引擎不算连拍、但前后几秒内的几张，也只出最好的一张。
/// Shots seconds apart show once as well, though the engine does not call them a burst.
#[test]
fn shots_of_one_moment_show_once() {
    let s = Setup::new();
    let day = s.day("day");
    for (stem, sharp, taken) in
        [("01", 500.0, "07:00:00"), ("02", 800.0, "07:00:09"), ("03", 700.0, "07:00:18"), ("04", 600.0, "07:00:20"), ("05", 400.0, "")]
    {
        day.add(stem, "Robin", sharp, None);
        let taken = if taken.is_empty() { "NULL".into() } else { format!("'2026:10:10 {taken}'") };
        day.run(&format!("UPDATE photos SET date_time_original = {taken} WHERE filename = '{stem}'"));
    }
    s.sync(&day);
    // 04 is 11 s from 02, which was shown; being near 03 does not matter, as 03 is not shown.
    let best = s.list("name:robin", &Query { collapse: true, ..Query::default() });
    let got: Vec<_> = best.photos.iter().map(|p| (&*p.stem, p.scene_photos)).collect();
    assert_eq!(got, [("02", 3), ("04", 1), ("05", 1)]);
}

#[test]
fn intervals_cross_midnight_and_leap_days() {
    let gap = |a: &str, b: &str| exif_seconds(b).unwrap() - exif_seconds(a).unwrap();
    assert_eq!(gap("2026:12:31 23:59:58", "2027:01:01 00:00:03"), 5);
    assert_eq!(gap("2028:02:28 12:00:00", "2028-03-01T12:00:00"), 2 * 86_400);
    assert!(["", "0000:00:00 00:00:00", "2026:10:10", "bad"].iter().all(|t| exif_seconds(t).is_none()));
}

/// 备份盘上的同一张照片只算一次，以最近选的那份为准。
/// The same photo on a backup drive counts once, by its most recent cull.
#[test]
fn a_copy_of_a_folder_does_not_count_twice() {
    let s = Setup::new();
    let (old, mut new) = (s.day("old"), s.day("new"));
    old.add("01", "Wren", 500.0, None);
    new.add("01", "Robin", 500.0, None);
    s.sync(&old);
    s.sync(&new);
    s.library.db().execute("UPDATE folder SET culled_ms = id", []).unwrap();
    assert_eq!(s.species(), [("name:robin".to_string(), 1, 1)]);
    // The newer copy is gone, so the one still there is used.
    new.close();
    std::fs::remove_dir_all(&new.root).unwrap();
    assert_eq!(s.species(), [("name:wren".to_string(), 1, 1)]);
}

/// 刚写进 WAL 的也要读到，并且不在用户的文件夹里留下任何文件。
/// Rows still in the WAL are read, and nothing is left in the user's folder.
#[test]
fn rows_in_the_wal_are_read_without_touching_the_folder() {
    let s = Setup::new();
    let day = s.day("live");
    day.run("PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0;");
    day.add("01", "Robin", 500.0, None);
    let copy = s.dir.path().join("copy");
    std::fs::create_dir_all(copy.join(".superpicky")).unwrap();
    for name in ["report.db", "report.db-wal"] {
        std::fs::copy(day.root.join(".superpicky").join(name), copy.join(".superpicky").join(name)).unwrap();
    }
    assert_eq!(s.library.sync(&copy).unwrap(), Synced::Updated);
    assert_eq!(s.species(), [("name:robin".to_string(), 1, 1)]);
    let mut left: Vec<_> =
        std::fs::read_dir(copy.join(".superpicky")).unwrap().map(|e| e.unwrap().file_name()).collect();
    left.sort();
    assert_eq!(left, ["report.db", "report.db-wal"]);
}

#[test]
fn a_parent_folder_brings_in_every_culled_folder_below() {
    let s = Setup::new();
    for name in ["2026/a", "2026/trip/b", "2027/c"] {
        s.day(name).add("01", "Robin", 500.0, None);
    }
    let bad = s.dir.path().join("2026").join("bad").join(".superpicky");
    std::fs::create_dir_all(&bad).unwrap();
    std::fs::write(bad.join("report.db"), b"not a database").unwrap();

    let mut seen = Vec::new();
    let done = s.library.scan(&s.dir.path().join("2026"), |p| {
        seen.push((p.done, p.total));
        true
    });
    assert_eq!((done.folders, done.unreadable.len(), done.cancelled), (2, 1, false));
    assert_eq!(seen.last(), Some(&(3, 3)));
    assert_eq!(s.library.folders().unwrap().len(), 2);

    let stopped = s.library.scan(s.dir.path(), |_| false);
    assert!(stopped.cancelled);
    assert_eq!(s.library.folders().unwrap().len(), 2);
}

#[test]
fn photos_can_be_sorted_and_filtered() {
    let s = Setup::new();
    let day = s.day("day");
    for (stem, sharp) in [("01", 300.0), ("02", 900.0), ("03", 600.0), ("04", 50.0)] {
        day.add(stem, "Robin", sharp, None);
    }
    day.run(
        "ALTER TABLE photos ADD COLUMN gps_latitude REAL; ALTER TABLE photos ADD COLUMN gps_longitude REAL;
         UPDATE photos SET nima_score = 7, is_flying = 1, gps_latitude = -33, gps_longitude = 151 WHERE filename = '01';
         UPDATE photos SET rating = 1, date_time_original = '2025:03:01 08:00:00' WHERE filename = '02';
         UPDATE photos SET rating = 3, gps_latitude = 51, gps_longitude = 0 WHERE filename = '03';
         UPDATE photos SET nima_score = NULL, date_time_original = NULL WHERE filename = '04';",
    );
    s.sync(&day);
    let by = |sort| s.stems("name:robin", &Query { sort, ..Query::default() });
    assert_eq!(by(Sort::Sharpness), ["02", "03", "01", "04"]);
    assert_eq!(by(Sort::Aesthetics)[0], "01");
    assert_eq!(by(Sort::Aesthetics)[3], "04");
    assert_eq!(by(Sort::Rating)[0], "03");
    assert_eq!(by(Sort::Rating)[3], "02");
    // Without a time a photo comes last either way.
    assert_eq!(by(Sort::Newest), ["03", "01", "02", "04"]);
    assert_eq!(by(Sort::Oldest), ["02", "01", "03", "04"]);

    let all = s.list("name:robin", &Query { year: Some("2025".into()), ..Query::default() });
    assert_eq!((all.photos.len(), all.photos[0].stem.as_str(), all.flying), (1, "02", 1));
    // The choices offered do not shrink with the filter.
    assert_eq!((all.years, all.places), (vec!["2026".into(), "2025".into()], vec!["AU".to_string(), "GB".into()]));
    assert_eq!(s.stems("name:robin", &Query { flying: true, ..Query::default() }), ["01"]);
    assert_eq!(s.stems("name:robin", &Query { place: Some("GB".into()), ..Query::default() }), ["03"]);
}

/// 默认每一张都列，按时间排时连拍里的先后也不乱 / Every photo by default, and bursts keep their order by time.
#[test]
fn every_photo_is_listed_unless_collapsed() {
    let s = Setup::new();
    let day = s.day("day");
    day.add("01", "Robin", 400.0, Some(1));
    day.add("02", "Robin", 800.0, Some(1));
    day.add("03", "Robin", 300.0, Some(1));
    day.run("UPDATE photos SET date_time_original = '2026:01:02 08:00:00'");
    s.sync(&day);
    let by = |sort, collapse| s.stems("name:robin", &Query { sort, collapse, ..Query::default() });
    assert_eq!(by(Sort::Oldest, false), ["01", "02", "03"]);
    assert_eq!(by(Sort::Newest, false), ["03", "02", "01"]);
    assert_eq!(by(Sort::Newest, true), ["02"]);
}

/// 按时间排时，每一幕仍由最好的那张代表 / By time, each moment is still shown by its best photo.
/// 在结果浏览器里改星、改种会搬动照片 / Rating or renaming in the browser moves photos.
#[test]
fn listing_again_follows_moved_photos_and_keeps_their_order() {
    let s = Setup::new();
    let (a, b) = (s.day("a"), s.day("b"));
    a.add("01", "Robin", 500.0, None);
    a.add("02", "Robin", 500.0, None);
    b.add("03", "Robin", 500.0, None);
    b.add("04", "Robin", 500.0, None);
    s.sync(&a);
    s.sync(&b);
    let query = Query { sort: Sort::Rating, ..Query::default() };
    let open = |before: &[String]| -> Vec<String> {
        s.library.listed("name:robin", &query, &|_, _| None, before).unwrap().photos.into_iter().map(|p| p.path).collect()
    };
    let first = open(&[]);
    assert_eq!(first.len(), 4);

    // 最后一张升到 4 星并搬走，另一张改成别的鸟 / The last goes up to 4 stars and moves; another is renamed.
    let last = PathBuf::from(&first[3]);
    let (day, stem) = (if last.starts_with(&a.root) { &a } else { &b }, last.file_stem().unwrap().to_str().unwrap().to_string());
    std::fs::create_dir_all(day.root.join("4star")).unwrap();
    let moved = day.root.join("4star").join(format!("{stem}.NEF"));
    std::fs::rename(&last, &moved).unwrap();
    day.run(&format!("UPDATE photos SET rating = 4, current_path = '4star/{stem}.NEF' WHERE filename = '{stem}'"));
    let gone = PathBuf::from(&first[1]);
    let (day, stem) = (if gone.starts_with(&a.root) { &a } else { &b }, gone.file_stem().unwrap().to_str().unwrap().to_string());
    day.run(&format!("UPDATE photos SET bird_species_en = 'Wren' WHERE filename = '{stem}'"));

    assert_eq!(open(&first), [first[0].clone(), first[2].clone(), text(&moved)]);
    // 重新打开时按排序来 / Opened afresh, the order asked for applies.
    assert_eq!(open(&[])[0], text(&moved));
}

#[test]
fn a_moment_is_shown_by_its_best_photo_when_sorted_by_time() {
    let s = Setup::new();
    let day = s.day("day");
    day.add("01", "Robin", 800.0, Some(1));
    day.add("02", "Robin", 400.0, Some(1));
    day.add("03", "Robin", 300.0, None);
    s.sync(&day);
    assert_eq!(s.stems("name:robin", &Query { sort: Sort::Newest, collapse: true, ..Query::default() }), ["03", "01"]);
}

/// 用户定的最佳排第一；重新收录、改文件名都不丢，改成别的鸟就不算。
/// The photo the user chose comes first and survives a new cull and a rename, but not another species.
#[test]
fn the_users_choice_comes_first_and_is_kept() {
    let s = Setup::new();
    let day = s.day("day");
    day.add("01", "Robin", 300.0, None);
    day.add("02", "Robin", 900.0, None);
    s.sync(&day);
    let low = day.root.join("01.NEF");
    s.library.choose("name:robin", Some(&low)).unwrap();
    assert!(s.list("name:robin", &Query::default()).photos[0].chosen);
    assert_eq!(s.best("name:robin"), ["01", "02"]);

    std::fs::rename(&low, day.root.join("new.NEF")).unwrap();
    s.library.renamed(&[(low, day.root.join("new.NEF"))]);
    day.run("UPDATE photos SET filename = 'new', current_path = 'new.NEF' WHERE filename = '01'");
    s.sync(&day);
    assert_eq!(s.best("name:robin"), ["new", "02"]);

    day.run("UPDATE photos SET bird_species_en = 'Wren' WHERE filename = 'new'");
    s.sync(&day);
    assert!(!s.list("name:wren", &Query::default()).photos[0].chosen);

    s.library.choose("name:robin", Some(&day.root.join("02.NEF"))).unwrap();
    s.library.choose("name:robin", None).unwrap();
    assert!(!s.list("name:robin", &Query::default()).photos[0].chosen);
    assert!(s.library.choose("name:robin", Some(Path::new("/nowhere/x.NEF"))).is_err());
}

/// 中文名和英文名指同一种鸟；没有鸟种的单独一组 / One species under either name; unnamed birds apart.
#[test]
fn names_of_one_species_are_one_species() {
    let s = Setup::new();
    s.library.db().execute_batch("INSERT INTO ref.species(class_id, en, zh) VALUES (7, 'European Robin', '欧亚鸲')").unwrap();
    let day = s.day("day");
    day.add("01", "European Robin", 500.0, None);
    day.add("02", "", 600.0, None);
    day.run("UPDATE photos SET bird_species_cn = '欧亚鸲', bird_species_en = NULL WHERE filename = '02'");
    day.add("03", "", 500.0, None);
    s.sync(&day);
    assert_eq!(s.species(), [("id:7".to_string(), 2, 1), (String::new(), 1, 1)]);
    assert_eq!(s.best("id:7"), ["02", "01"]);
}

/// 记录里的路径不可信，不能指到文件夹外面 / A recorded path may not lead out of the folder.
#[test]
fn a_recorded_path_stays_in_its_folder() {
    let s = Setup::new();
    let day = s.day("day");
    day.add("01", "Robin", 500.0, None);
    day.run("UPDATE photos SET current_path = '../secret.NEF'");
    std::fs::write(s.dir.path().join("secret.NEF"), b"x").unwrap();
    s.sync(&day);
    assert!(s.best("name:robin").is_empty());
}

/// 在真实的文件夹上看排名（只读）/ The ranking on real folders, read only:
/// `BV_LIBRARY_ROOT=DIR BV_LIBRARY_OUT=FILE.json cargo test -p superpicky rank_real_folders -- --ignored`
#[test]
#[ignore = "needs BV_LIBRARY_ROOT"]
fn rank_real_folders() {
    let (root, out) = (std::env::var("BV_LIBRARY_ROOT").unwrap(), std::env::var("BV_LIBRARY_OUT").unwrap());
    let names = Path::new(env!("CARGO_MANIFEST_DIR")).join("resources").join("species_ref.sqlite");
    let db = std::env::var("BV_LIBRARY_DB").unwrap_or(":memory:".into());
    let library = Library::open(Path::new(&db), &names).unwrap();
    let t = std::time::Instant::now();
    let scanned = library.scan(Path::new(&root), |_| true);
    eprintln!("{scanned:?} in {:?}", t.elapsed());
    let t = std::time::Instant::now();
    let species = library.species().unwrap();
    eprintln!("{} species in {:?}", species.len(), t.elapsed());
    let best: Vec<_> = species.iter().map(|s| (s, library.best(&s.key, &Query { collapse: true, ..Query::default() }, &|_, _| None).unwrap().photos)).collect();
    std::fs::write(out, serde_json::to_string(&(library.folders().unwrap(), best)).unwrap()).unwrap();
}

/// Windows 的规范化路径带 `\\?\`，引擎、外部程序和界面认的都是 `C:\...`。
/// Windows canonical paths start with `\\?\`; the engine, other programs and the front end use `C:\...`.
#[test]
fn paths_are_the_ones_the_rest_of_the_app_uses() {
    use crate::launch_open::strip_verbatim;
    assert_eq!(strip_verbatim(PathBuf::from(r"\\?\D:\鸟\day")), PathBuf::from(r"D:\鸟\day"));
    assert_eq!(strip_verbatim(PathBuf::from(r"\\?\UNC\nas\photos")), PathBuf::from(r"\\nas\photos"));
    assert_eq!(strip_verbatim(PathBuf::from("/photos/day")), PathBuf::from("/photos/day"));

    let s = Setup::new();
    let day = s.day("day");
    day.add("01", "Robin", 300.0, None);
    s.sync(&day);
    let photo = s.list("name:robin", &Query::default()).photos.remove(0);
    assert!(!photo.path.starts_with(r"\\?") && !photo.folder.starts_with(r"\\?"), "{}", photo.path);
    assert!(!s.library.folders().unwrap()[0].path.starts_with(r"\\?"));
    // 星级、鸟种子文件夹里的照片也只用系统自己的分隔符 / In subfolders too, only the system's own separator.
    let nested = photo_path(&day.root, "4star/Robin/04.NEF");
    assert_eq!(text(&nested), text(&day.root.join("4star").join("Robin").join("04.NEF")));
    // 中间夹着盘符也出不了文件夹 / A drive letter in the middle does not lead out of the folder.
    assert!(photo_path(&day.root, "x/D:/secret.NEF").starts_with(&day.root));
    // 界面给回来的路径用的是 `/` / The front end hands paths back with `/`.
    s.library.choose("name:robin", Some(Path::new(&photo.path.replace('\\', "/")))).unwrap();
    assert!(s.list("name:robin", &Query::default()).photos[0].chosen);
}
