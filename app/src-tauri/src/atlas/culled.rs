//! 成片对应原片的选片记录：选片时识别过（或手动改过）的鸟种直接带进核对窗。
//! 只读 `.superpicky/report.db`。对不准的不带，留给重新识别。
//!
//! Finds the culling record behind a finished photo, so a species identified (or corrected) while
//! culling goes straight into the review. `report.db` is only read. Whatever cannot be matched for
//! sure is left to Bird ID.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

use super::db::normalize_exif_datetime;
use crate::cull_folder;
use crate::superpicky::{CulledShot, culled_shots};

/// 一个文件夹里最多看多少项 / Most entries looked at in one folder.
const MAX_ENTRIES: usize = 4000;
/// 太短的编号容易碰巧出现在别的文件名里 / Shorter numbers turn up in other names by chance.
const MIN_STEM: usize = 4;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct CulledSpecies {
    pub class_id: i64,
    /// 0–1；手动改过的是 1 / 0–1; 1 when set by hand.
    pub confidence: Option<f64>,
}

/// 用到时才读，一轮核对只读一次 / Read on first use, once per review.
pub struct CulledShots {
    near: Vec<PathBuf>,
    by_second: Option<HashMap<String, Vec<CulledShot>>>,
}

impl CulledShots {
    /// `near`：选过片的、最近打开的文件夹，以及成片所在处 / Folders culled or opened lately, and where the finished photos are.
    pub fn new(near: Vec<PathBuf>) -> Self {
        Self { near, by_second: None }
    }

    /// `class_id`：鸟名 → 图鉴编号 / Bird name → atlas id.
    pub fn species_of(
        &mut self,
        stem: &str,
        shot_at: Option<&str>,
        camera: Option<&str>,
        class_id: impl Fn(&str) -> Option<i64>,
    ) -> Option<CulledSpecies> {
        let taken = shot_at?;
        let near = &self.near;
        let shots = self.by_second.get_or_insert_with(|| load(near)).get(taken)?;
        pick(shots, stem, camera, class_id)
    }
}

/// `shots`：同一秒拍的记录。文件名里有原片编号就只看那一张；看不出编号的，
/// 要同一台相机这一秒的记录全是同一种鸟才算。
///
/// `shots`: records of the same second. A name holding the original's number settles which one;
/// without it, every record of that camera and second must be the same species.
fn pick(
    shots: &[CulledShot],
    stem: &str,
    camera: Option<&str>,
    class_id: impl Fn(&str) -> Option<i64>,
) -> Option<CulledSpecies> {
    let camera = camera.map(str::trim).filter(|c| !c.is_empty());
    let same_camera = |s: &CulledShot| match (&s.camera, camera) {
        (Some(a), Some(b)) => Some(a.trim().eq_ignore_ascii_case(b)),
        _ => None,
    };
    let named: Vec<&CulledShot> =
        shots.iter().filter(|s| same_camera(s) != Some(false) && holds_number(stem, &s.stem)).collect();
    let chosen = if named.is_empty() {
        shots.iter().filter(|s| same_camera(s) == Some(true)).collect()
    } else {
        named
    };
    let mut found: Option<CulledSpecies> = None;
    for shot in chosen {
        // 没定种的也算不一致 / One without a species disagrees too.
        let id = [&shot.species_en, &shot.species_cn].into_iter().flatten().find_map(|n| class_id(n))?;
        let confidence = shot.confidence.map(|c| (c / 100.0).clamp(0.0, 1.0));
        match &mut found {
            None => found = Some(CulledSpecies { class_id: id, confidence }),
            Some(f) if f.class_id != id => return None,
            // 分不清是哪一张时取最低的把握 / Not knowing which one it is, take the lowest.
            Some(f) => {
                f.confidence = match (f.confidence, confidence) {
                    (Some(a), Some(b)) => Some(a.min(b)),
                    (a, b) => a.or(b),
                }
            }
        }
    }
    found
}

/// 成片名里有没有这个原片编号，前后不能紧跟别的字母数字：`…-260904_Z9W3473-Edit` 有 `_Z9W3473`，没有 `_Z9W347`。
/// Whether a finished name holds the original's number as a whole word.
fn holds_number(finished: &str, original: &str) -> bool {
    let finished = finished.to_ascii_lowercase();
    let original = original.to_ascii_lowercase();
    let number = original.trim_matches('_');
    if number.len() < MIN_STEM {
        return false;
    }
    let word = |b: Option<&u8>| b.is_some_and(u8::is_ascii_alphanumeric);
    let bytes = finished.as_bytes();
    finished.match_indices(number).any(|(at, _)| {
        !word(at.checked_sub(1).and_then(|i| bytes.get(i))) && !word(bytes.get(at + number.len()))
    })
}

fn load(near: &[PathBuf]) -> HashMap<String, Vec<CulledShot>> {
    let mut by_second: HashMap<String, Vec<CulledShot>> = HashMap::new();
    for dir in culled_folders(near) {
        for mut shot in culled_shots(&dir).unwrap_or_default() {
            let Some(taken) = normalize_exif_datetime(&shot.taken) else { continue };
            shot.taken.clone_from(&taken);
            by_second.entry(taken).or_default().push(shot);
        }
    }
    by_second
}

/// 已知文件夹里外的选片文件夹：它自己或上级、下一层；选过片的还看并排的（日期文件夹通常放在一起）。
/// 没选过片的不看并排的，免得翻遍用户主目录。硬盘没接上的自然找不到。
///
/// Culled folders at and around the known ones: the folder or one above it, one level down, and, for a
/// culled one, those next to it, as day folders usually sit side by side. Others are not looked around,
/// or the whole home folder would be searched. Unplugged drives simply yield nothing.
fn culled_folders(near: &[PathBuf]) -> Vec<PathBuf> {
    let mut looked = HashSet::new();
    let mut seen = HashSet::new();
    let mut found = Vec::new();
    for dir in near.iter().filter(|d| d.is_absolute()) {
        let own = cull_folder::find_db(dir).and_then(|db| Some(db.parent()?.parent()?.to_path_buf()));
        let beside = own.as_deref().and_then(Path::parent).filter(|p| !holds_drives(p)).map(Path::to_path_buf);
        found.extend(own.filter(|o| seen.insert(o.clone())));
        for parent in [Some(dir.clone()), beside].into_iter().flatten() {
            if !looked.insert(parent.clone()) {
                continue;
            }
            let Ok(entries) = std::fs::read_dir(&parent) else { continue };
            let culled = entries.take(MAX_ENTRIES).flatten().map(|e| e.path()).filter(|p| cull_folder::has_results(p));
            found.extend(culled.filter(|p| seen.insert(p.clone())));
        }
    }
    found
}

/// 根目录和挂载点：不去碰别的硬盘 / The root and mount points: other drives are left alone.
fn holds_drives(dir: &Path) -> bool {
    dir.parent().is_none() || dir == Path::new("/Volumes")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testutil::TempDir;

    fn shot(stem: &str, camera: &str, species: Option<&str>, confidence: f64) -> CulledShot {
        CulledShot {
            stem: stem.into(),
            taken: "2026-10-23T05:58:46".into(),
            camera: Some(camera.into()).filter(|c: &String| !c.is_empty()),
            species_cn: None,
            species_en: species.map(Into::into),
            confidence: Some(confidence),
        }
    }

    fn id(name: &str) -> Option<i64> {
        match name {
            "Galah" => Some(1),
            "Crimson Chat" => Some(2),
            _ => None,
        }
    }

    fn picked(shots: &[CulledShot], stem: &str, camera: Option<&str>) -> Option<(i64, Option<f64>)> {
        pick(shots, stem, camera, id).map(|s| (s.class_id, s.confidence))
    }

    #[test]
    fn the_number_in_the_name_settles_which_photo_it_is() {
        let shots = [shot("_Z9W3473", "NIKON Z 9", Some("Galah"), 90.0), shot("_Z9W3474", "NIKON Z 9", Some("Crimson Chat"), 60.0)];
        for name in ["粉红凤头鹦鹉-260904_Z9W3473-Edit", "_z9w3473", "鸟Z9W3473"] {
            assert_eq!(picked(&shots, name, Some("NIKON Z 9")), Some((1, Some(0.9))), "{name}");
        }
        assert_eq!(picked(&shots, "_Z9W3474-2", None), Some((2, Some(0.6))));
        // 编号对得上，但那张没定种 / The right photo, but without a species.
        assert_eq!(picked(&[shot("_Z9W3473", "NIKON Z 9", None, 0.0)], "_Z9W3473", None), None);
        // 换了相机，编号碰巧一样 / Same number from another camera.
        assert_eq!(picked(&shots, "_Z9W3473", Some("Canon EOS R5")), None);
        // 编号只对上一部分 / Only part of a number.
        assert_eq!(picked(&shots, "_Z9W34731", Some("NIKON Z 9")), None);
        assert_eq!(picked(&[shot("12", "", Some("Galah"), 90.0)], "a-12", None), None);
    }

    #[test]
    fn a_renamed_photo_needs_everything_of_that_second_to_agree() {
        let galah = |n: &str, c| shot(n, "NIKON Z 9", Some("Galah"), c);
        let name = "粉红凤头鹦鹉-260904-3274 x 2254-F";
        let agree = [galah("_Z9W3473", 90.0), galah("_Z9W3474", 70.0), shot("IMG_1", "Canon EOS R5", Some("Crimson Chat"), 99.0)];
        assert_eq!(picked(&agree, name, Some("nikon z 9 ")), Some((1, Some(0.7))));
        // 不知道相机就分不清 / Without the camera there is no telling.
        assert_eq!(picked(&agree, name, None), None);
        let mixed = [galah("_Z9W3473", 90.0), shot("_Z9W3474", "NIKON Z 9", Some("Crimson Chat"), 90.0)];
        assert_eq!(picked(&mixed, name, Some("NIKON Z 9")), None);
        let unnamed = [galah("_Z9W3473", 90.0), shot("_Z9W3474", "NIKON Z 9", None, 0.0)];
        assert_eq!(picked(&unnamed, name, Some("NIKON Z 9")), None);
    }

    fn cull(dir: &Path, stem: &str, species: &str) {
        std::fs::create_dir_all(dir.join(".superpicky")).unwrap();
        let conn = rusqlite::Connection::open(dir.join(".superpicky").join("report.db")).unwrap();
        conn.execute_batch(
            "CREATE TABLE photos (filename TEXT, date_time_original TEXT, camera_model TEXT,
             bird_species_en TEXT, birdid_confidence REAL)",
        )
        .unwrap();
        conn.execute(
            "INSERT INTO photos VALUES (?1, '2026:10:23 05:58:46', 'NIKON Z 9', ?2, 100.0)",
            [stem, species],
        )
        .unwrap();
    }

    #[test]
    fn day_folders_next_to_a_known_one_are_read_too() {
        let dir = TempDir::new("atlas-culled");
        let year = dir.path().join("2026");
        cull(&year.join("2026-10-22"), "_Z9W0001", "Galah");
        cull(&year.join("2026-10-23"), "_Z9W0002", "Crimson Chat");
        std::fs::create_dir_all(year.join("2026-10-24")).unwrap();
        let at = Some("2026-10-23T05:58:46");
        let find = |near: PathBuf, stem: &str, at| {
            CulledShots::new(vec![near]).species_of(stem, at, Some("NIKON Z 9"), id).map(|s| s.class_id)
        };
        // 并排的、上级的、里面的 / Beside it, above it, below it.
        for near in [year.join("2026-10-22"), year.clone(), year.join("2026-10-22").join("Export")] {
            assert_eq!(find(near.clone(), "x_Z9W0002-Edit", at), Some(2), "{near:?}");
        }
        assert_eq!(find(year.clone(), "_Z9W0002", None), None);
        assert_eq!(find(year.clone(), "_Z9W0002", Some("2026-10-23T05:58:47")), None);
        // 没选过片的不看并排的 / Next to a folder that was not culled nothing is searched.
        assert_eq!(find(year.join("2026-10-24"), "_Z9W0002", at), None);
        // 没接上的硬盘、虚拟路径 / An unplugged drive, a virtual path.
        assert_eq!(find(dir.path().join("offline/2026/a"), "_Z9W0002", at), None);
        assert_eq!(find("batch://3".into(), "_Z9W0002", at), None);
    }
}
