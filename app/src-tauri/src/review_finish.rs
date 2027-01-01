//! 「完成复核」：把一批里用户排除的照片移入废纸篓，其余留在原位。
//! 引擎给没有鸟的照片也写排除旗标，文件里看不出是谁写的，要对照选片记录才能分开；
//! 拿不准的一律留下。旗标和记录每次都从磁盘重读。
//!
//! Finishing a review: photos the user rejected go to the trash, the rest stay where they are.
//! The engine writes the same reject flag on photos without a bird, so only the culling records
//! tell the two apart; when in doubt a photo stays. Flags and records are read from disk each time.

use std::collections::HashSet;
use std::path::PathBuf;

use serde::Serialize;

use crate::fileops::{Bundle, PartialTrashFailure, TrashReport, collect_bundle};
use crate::import_ledger::{Ledger, text};
use crate::review::list_batch;

#[derive(Clone, Debug, PartialEq, Eq)]
#[cfg_attr(not(feature = "culling"), allow(dead_code))]
enum Kind {
    Keep,
    /// 用户排除的 / Rejected by the user.
    Rejected { recorded: bool },
    /// 引擎判定没有鸟的 / The engine found no bird.
    NoBird,
    /// 引擎判定没有鸟，但用户打过星级或补过鸟种 / No bird for the engine, but the user rated or named it.
    Rescued,
    /// 有排除旗标，但选片记录读不出来 / Rejected, but the records cannot be read.
    Unreadable(PathBuf),
}

struct Photo {
    path: PathBuf,
    paired: Vec<String>,
    seen: bool,
    kind: Kind,
}

impl Photo {
    fn bundle(&self) -> Bundle {
        collect_bundle(&self.path, &self.paired)
    }
}

#[cfg(feature = "culling")]
fn kinds(rejected: &[(PathBuf, u8)]) -> Vec<Kind> {
    use crate::superpicky::Judgement;
    let paths: Vec<PathBuf> = rejected.iter().map(|(p, _)| p.clone()).collect();
    crate::superpicky::judgements(&paths)
        .into_iter()
        .zip(rejected)
        .map(|(judged, (_, stars))| match judged {
            Judgement::None => Kind::Rejected { recorded: false },
            Judgement::Unreadable(dir) => Kind::Unreadable(dir),
            // 只有没检测到鸟才记 -1；补过鸟种后 `has_bird` 变成 1，旗标却还是引擎写的。
            // Only "no bird" is stored as -1. Naming the species sets `has_bird`, yet the flag is still the engine's.
            Judgement::Bird { rating } if rating < 0 => Kind::Rescued,
            Judgement::Bird { .. } => Kind::Rejected { recorded: true },
            Judgement::NoBird { rating } if *stars > 0 || rating > 0 => Kind::Rescued,
            Judgement::NoBird { .. } => Kind::NoBird,
        })
        .collect()
}

/// 这个版本读不了选片记录，选过片的文件夹整个不清理。
/// This edition cannot read culling records: a folder that was culled is left alone.
#[cfg(not(feature = "culling"))]
fn kinds(rejected: &[(PathBuf, u8)]) -> Vec<Kind> {
    rejected
        .iter()
        .map(|(path, _)| {
            let db = path.parent().and_then(crate::cull_folder::find_db);
            match db.as_deref().and_then(|db| db.parent()?.parent()) {
                Some(dir) => Kind::Unreadable(dir.to_path_buf()),
                None => Kind::Rejected { recorded: false },
            }
        })
        .collect()
}

/// 有排除旗标的给出星级，其余为 None / The stars of the photos that carry a reject flag, None for the others.
fn rejected_stars(paths: &[PathBuf]) -> Vec<Option<u8>> {
    let threads = std::thread::available_parallelism().map_or(4, |n| n.get()).clamp(1, 8);
    let chunk = paths.len().div_ceil(threads).max(64);
    let mut out = vec![None; paths.len()];
    std::thread::scope(|sc| {
        for (ps, slots) in paths.chunks(chunk).zip(out.chunks_mut(chunk)) {
            sc.spawn(move || {
                for (p, slot) in ps.iter().zip(slots) {
                    *slot = crate::marks::mark_on_disk(p)
                        .filter(|m| m.flag.as_deref() == Some("reject"))
                        .map(|m| m.rating);
                }
            });
        }
    });
    out
}

/// 这一批的照片（不含视频）及去留 / The batch's photos, videos left out, and what each one is.
fn photos(ledger: &Ledger, dirs: &[PathBuf], show_hidden: bool, show_exports: bool) -> std::io::Result<Vec<Photo>> {
    let batch = list_batch(ledger, dirs, show_hidden, show_exports)?;
    let mut all: Vec<Photo> = batch
        .listing
        .entries
        .into_iter()
        .zip(batch.listing.paths)
        .zip(batch.seen)
        .filter(|((e, _), _)| !e.is_video)
        .map(|((e, path), seen)| Photo { path, paired: e.sidecars, seen, kind: Kind::Keep })
        .collect();
    let paths: Vec<PathBuf> = all.iter().map(|p| p.path.clone()).collect();
    let (at, rejected): (Vec<usize>, Vec<(PathBuf, u8)>) = rejected_stars(&paths)
        .into_iter()
        .enumerate()
        .filter_map(|(i, stars)| Some((i, (paths[i].clone(), stars?))))
        .unzip();
    for (i, kind) in at.into_iter().zip(kinds(&rejected)) {
        all[i].kind = kind;
    }
    Ok(all)
}

/// 可以清理的一组 / Photos that may be cleaned up together.
#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Group {
    pub paths: Vec<String>,
    /// 连同配对的 JPG、边车 / Paired JPEGs and sidecars included.
    pub bytes: u64,
}

impl Group {
    fn add(&mut self, photo: &Photo) {
        self.paths.push(text(&photo.path));
        self.bytes += photo.bundle().all_paths().iter().filter_map(|p| p.metadata().ok()).map(|m| m.len()).sum::<u64>();
    }
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UnreadableFolder {
    pub dir: String,
    /// 其中有排除旗标、因此没有清理的张数 / Its photos with a reject flag, left where they are.
    pub photos: usize,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FinishCheck {
    pub total: usize,
    pub unseen: usize,
    pub rejected: Group,
    pub no_bird: Group,
    pub rescued: usize,
    pub unreadable: Vec<UnreadableFolder>,
}

pub fn check(ledger: &Ledger, dirs: &[PathBuf], show_hidden: bool, show_exports: bool) -> std::io::Result<FinishCheck> {
    let mut out = FinishCheck::default();
    for photo in photos(ledger, dirs, show_hidden, show_exports)? {
        out.total += 1;
        out.unseen += usize::from(!photo.seen);
        match &photo.kind {
            Kind::Keep => {}
            Kind::Rejected { .. } => out.rejected.add(&photo),
            Kind::NoBird => out.no_bird.add(&photo),
            Kind::Rescued => out.rescued += 1,
            Kind::Unreadable(dir) => {
                let dir = text(dir);
                match out.unreadable.iter_mut().find(|u| u.dir == dir) {
                    Some(u) => u.photos += 1,
                    None => out.unreadable.push(UnreadableFolder { dir, photos: 1 }),
                }
            }
        }
    }
    Ok(out)
}

/// 用户在确认框里看到并同意清理的照片 / The photos the user was shown and agreed to clean up.
#[derive(Default)]
pub struct Chosen {
    pub rejected: Vec<String>,
    pub no_bird: Vec<String>,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FinishReport {
    pub trashed: usize,
    /// 已移走、还留着选片记录的照片 / Photos gone whose culling records are still there.
    pub recorded: Vec<String>,
    /// 没能移走，仍在原处 / Could not be moved, still in place.
    pub failed: Vec<PartialTrashFailure>,
    /// 确认之后标记变了，因此没动 / Changed since the user agreed, so left alone.
    pub changed: usize,
}

/// 只移走用户同意过、而且此刻仍属于同一类的照片。
/// Moves only photos the user agreed to and that still are what they were shown as.
pub fn finish(
    ledger: &Ledger,
    dirs: &[PathBuf],
    show_hidden: bool,
    show_exports: bool,
    chosen: &Chosen,
    trash: impl FnOnce(&[Bundle]) -> TrashReport,
) -> std::io::Result<FinishReport> {
    let rejected: HashSet<&str> = chosen.rejected.iter().map(String::as_str).collect();
    let no_bird: HashSet<&str> = chosen.no_bird.iter().map(String::as_str).collect();
    let going: Vec<Photo> = photos(ledger, dirs, show_hidden, show_exports)?
        .into_iter()
        .filter(|p| match p.kind {
            Kind::Rejected { .. } => rejected.contains(&*text(&p.path)),
            Kind::NoBird => no_bird.contains(&*text(&p.path)),
            _ => false,
        })
        .collect();
    let bundles: Vec<Bundle> = going.iter().map(Photo::bundle).collect();
    let report = trash(&bundles);
    ledger.discard_gone(&bundles.iter().flat_map(Bundle::all_paths).collect::<Vec<_>>());
    Ok(FinishReport {
        trashed: report.trashed.len(),
        recorded: going
            .iter()
            .filter(|p| p.kind != Kind::Rejected { recorded: false } && !p.path.exists())
            .map(|p| text(&p.path))
            .collect(),
        failed: report.need_permanent,
        changed: rejected.len() + no_bird.len() - going.len(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fileops::trash_bundles_with;
    use crate::testutil::TempDir;
    use std::fs;
    use std::path::Path;

    struct Setup {
        dir: TempDir,
        ledger: Ledger,
        day: PathBuf,
    }

    impl Setup {
        fn new(tag: &str) -> Setup {
            let dir = TempDir::new(tag);
            let ledger = Ledger::open(&dir.path().join("workflow.sqlite")).unwrap();
            let day = dir.path().join("2026-12-27");
            fs::create_dir_all(&day).unwrap();
            ledger.add_to_review(std::slice::from_ref(&day));
            Setup { dir, ledger, day }
        }

        /// `pick`: 1, 0, -1 as in `xmpDM:pick`.
        fn photo(&self, name: &str, rating: u8, pick: i8) -> PathBuf {
            let path = self.day.join(name);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(&path, b"raw").unwrap();
            let xmp = format!(
                r#"<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmlns:xmpDM="http://ns.adobe.com/xmp/1.0/DynamicMedia/" xmp:Rating="{rating}" xmpDM:pick="{pick}"/></rdf:RDF></x:xmpmeta>"#
            );
            fs::write(crate::scanner::sidecar_path(&path), xmp).unwrap();
            path
        }

        #[cfg(feature = "culling")]
        fn records(&self, rows: &[(&str, i64, i64)]) {
            let sp = self.day.join(".superpicky");
            fs::create_dir_all(&sp).unwrap();
            let conn = rusqlite::Connection::open(sp.join("report.db")).unwrap();
            conn.execute_batch("CREATE TABLE photos (filename TEXT, has_bird INTEGER, rating INTEGER)").unwrap();
            for (name, bird, rating) in rows {
                conn.execute("INSERT INTO photos VALUES (?1, ?2, ?3)", rusqlite::params![name, bird, rating]).unwrap();
            }
        }

        fn check(&self) -> FinishCheck {
            check(&self.ledger, std::slice::from_ref(&self.day), false, false).unwrap()
        }

        /// Everything both groups offer, moved to a folder that stands in for the trash.
        fn finish(&self, c: FinishCheck) -> FinishReport {
            let bin = self.dir.path().join("trash");
            fs::create_dir_all(&bin).unwrap();
            let chosen = Chosen { rejected: c.rejected.paths, no_bird: c.no_bird.paths };
            let move_away = |files: &[PathBuf]| {
                files.iter().try_for_each(|f| fs::rename(f, bin.join(f.file_name().unwrap())).map_err(|e| e.to_string()))
            };
            finish(&self.ledger, std::slice::from_ref(&self.day), false, false, &chosen, |b| {
                trash_bundles_with(b, &mut |_, _, _| {}, move_away)
            })
            .unwrap()
        }
    }

    fn names(g: &Group) -> Vec<String> {
        g.paths.iter().map(|p| Path::new(p).file_name().unwrap().to_string_lossy().into_owned()).collect()
    }

    /// 没选过片：排除旗标只可能是用户打的 / Never culled: every reject flag is the user's.
    #[test]
    fn rejected_photos_go_with_their_files_and_the_rest_stay() {
        let s = Setup::new("finish-basic");
        let a = s.photo("Robin/A.NEF", 4, -1);
        fs::write(a.with_extension("JPG"), b"jpeg").unwrap();
        let (b, c) = (s.photo("B.NEF", 0, 1), s.photo("C.NEF", 0, 0));
        let clip = s.photo("D.MOV", 0, -1);
        s.ledger.see(std::slice::from_ref(&b));

        let check = s.check();
        assert_eq!((check.total, check.unseen), (3, 2));
        assert_eq!(names(&check.rejected), ["A.NEF"]);
        let xmp = fs::metadata(a.with_extension("xmp")).unwrap().len();
        assert_eq!(check.rejected.bytes, 3 + 4 + xmp);

        let report = s.finish(check);
        assert_eq!((report.trashed, report.changed, report.failed.len()), (1, 0, 0));
        assert!(report.recorded.is_empty(), "no culling record to drop");
        for gone in [a.clone(), a.with_extension("JPG"), a.with_extension("xmp")] {
            assert!(!gone.exists(), "{}", gone.display());
        }
        assert!(b.exists() && c.exists() && clip.exists());
    }

    /// 确认之后旗标没了、或又新排除了别的：都不动 / Unflagged, or newly rejected, after the user agreed: both stay.
    #[test]
    fn only_what_was_agreed_to_and_is_still_rejected_goes() {
        let s = Setup::new("finish-changed");
        let (a, b) = (s.photo("A.NEF", 0, -1), s.photo("B.NEF", 0, -1));
        let check = s.check();
        s.photo("A.NEF", 0, 0);
        let c = s.photo("C.NEF", 0, -1);
        let report = s.finish(check);
        assert_eq!((report.trashed, report.changed), (1, 1));
        assert!(a.exists() && !b.exists() && c.exists());
    }

    #[test]
    fn what_cannot_be_moved_stays_and_is_listed() {
        let s = Setup::new("finish-failed");
        let a = s.photo("A.NEF", 0, -1);
        let chosen = Chosen { rejected: s.check().rejected.paths, no_bird: vec![] };
        let report = finish(&s.ledger, std::slice::from_ref(&s.day), false, false, &chosen, |b| {
            trash_bundles_with(b, &mut |_, _, _| {}, |_| Err("no trash here".into()))
        })
        .unwrap();
        assert_eq!((report.trashed, report.failed.len()), (0, 1));
        assert!(a.exists() && a.with_extension("xmp").exists());
    }

    #[test]
    fn a_folder_whose_records_cannot_be_read_is_left_alone() {
        let s = Setup::new("finish-unreadable");
        let a = s.photo("Robin/A.NEF", 0, -1);
        fs::create_dir_all(s.day.join(".superpicky")).unwrap();
        fs::write(s.day.join(".superpicky").join("report.db"), b"not a database").unwrap();
        let check = s.check();
        assert!(check.rejected.paths.is_empty() && check.no_bird.paths.is_empty());
        assert_eq!(check.unreadable, [UnreadableFolder { dir: text(&s.day), photos: 1 }]);
        // Agreed to before the records broke: still left alone.
        let agreed = Group { paths: vec![text(&a)], bytes: 0 };
        let report = s.finish(FinishCheck { rejected: agreed, ..Default::default() });
        assert_eq!((report.trashed, report.changed), (0, 1));
        assert!(a.exists());
    }

    #[cfg(feature = "culling")]
    #[test]
    fn photos_the_engine_rejected_are_told_apart() {
        let s = Setup::new("finish-engine");
        s.photo("BIRD.NEF", 3, -1); // the user's X on a rated bird photo
        s.photo("EMPTY.NEF", 0, -1); // the engine's flag
        s.photo("RATED.NEF", 4, -1); // missed by the engine, rated by the user
        s.photo("STARRED.NEF", 0, -1); // the same, with the stars in the records only
        s.photo("NAMED.NEF", 0, -1); // missed by the engine, species named by the user
        s.photo("NEW.NEF", 0, -1); // added later, no record
        s.records(&[("BIRD", 1, 3), ("EMPTY", 0, -1), ("RATED", 0, -1), ("STARRED", 0, 4), ("NAMED", 1, -1)]);

        let check = s.check();
        assert_eq!(names(&check.rejected), ["BIRD.NEF", "NEW.NEF"]);
        assert_eq!(names(&check.no_bird), ["EMPTY.NEF"]);
        assert_eq!(check.rescued, 3);

        let report = s.finish(check);
        assert_eq!(report.trashed, 3);
        let mut recorded = report.recorded;
        recorded.sort();
        assert_eq!(names(&Group { paths: recorded, bytes: 0 }), ["BIRD.NEF", "EMPTY.NEF"]);
        for kept in ["RATED.NEF", "STARRED.NEF", "NAMED.NEF"] {
            assert!(s.day.join(kept).exists(), "{kept}");
        }
    }

    /// 同意清理时是「你排除的」，之后变成「没有鸟的」：不动。
    /// Agreed to as the user's own reject, but by now it is the engine's: it stays.
    #[cfg(feature = "culling")]
    #[test]
    fn a_photo_that_changed_group_stays() {
        let s = Setup::new("finish-regrouped");
        let a = s.photo("A.NEF", 0, -1);
        let check = s.check();
        s.records(&[("A", 0, -1)]);
        let report = s.finish(check);
        assert_eq!((report.trashed, report.changed), (0, 1));
        assert!(a.exists());
    }
}
