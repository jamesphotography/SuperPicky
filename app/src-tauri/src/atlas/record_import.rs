//! Right-click "Record to Tree of Life (record-only)" import from the RAW culling view,
//! plus combined Species Archive Detail query (finished artworks + record-only sightings).

use std::fs;
use std::path::Path;

use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use xxhash_rust::xxh3::xxh3_64;

use crate::bird_crop::{crop_bird_jpeg, parse_bbox};
use crate::geo::Geo;
use crate::species_ref::{SpeciesInfo, country_of, species};
use crate::superpicky::{self, SuperPickyRecord};

use super::archive::{ArtworkFilter, ArtworkItem, list_artworks};
use super::db::{AtlasDb, normalize_exif_datetime};

const RECORD_THUMB_EDGE: u32 = 800;
const RECORD_THUMB_QUALITY: i32 = 84;

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct AddFieldRecordRequest {
    pub photo_path: String,
    pub class_id: i64,
    pub bird_bbox: Option<String>,
    pub shot_at: Option<String>,
    pub country: Option<String>,
    pub region: Option<String>,
    pub place_note: Option<String>,
    #[serde(default)]
    pub is_flying: bool,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct FieldRecordItem {
    pub id: i64,
    pub class_id: i64,
    pub species: Option<SpeciesInfo>,
    pub shot_at: Option<String>,
    pub recorded_at: String,
    pub lat: Option<f64>,
    pub lon: Option<f64>,
    pub country: Option<String>,
    pub region: Option<String>,
    pub place_note: Option<String>,
    pub source_folder: Option<String>,
    pub source_filename: Option<String>,
    pub camera: Option<String>,
    pub lens: Option<String>,
    pub focal_mm: Option<f64>,
    pub is_flying: bool,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct AddFieldRecordResult {
    pub record: FieldRecordItem,
    pub already_existed: bool,
    pub lit_new_species: bool,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SpeciesArchiveDetail {
    pub species: SpeciesInfo,
    pub artworks: Vec<ArtworkItem>,
    pub records: Vec<FieldRecordItem>,
    pub first_shot_at: Option<String>,
    pub regions: Vec<String>,
}

/// 这张照片的选片结果（只读）：鸟框、星级 / This photo's culling record (read-only): bird box and stars.
pub(super) fn culled_record(path: &Path) -> Option<SuperPickyRecord> {
    let name = path.file_name()?.to_string_lossy().into_owned();
    superpicky::load_for_folder(path.parent()?, &[name])?.records.into_iter().next()?
}

/// 国家和省州必须属于同一个地方：用户选了就以用户为准，只有 GPS 在同一个国家时才补上省州。
/// Country and state must belong together: the user's choice wins, and the GPS state is only added
/// when it lies in the chosen country.
fn place_of(
    country: Option<String>,
    region: Option<String>,
    gps_country: Option<String>,
    gps_region: Option<String>,
) -> (Option<String>, Option<String>) {
    let given = |s: Option<String>| s.filter(|s| !s.trim().is_empty());
    match (given(country), given(region)) {
        (None, None) => (gps_country, gps_region),
        (country, Some(region)) => (country.or_else(|| Some(country_of(&region).to_string())), Some(region)),
        (Some(country), None) => {
            let region = gps_region.filter(|_| gps_country.as_deref() == Some(country.as_str()));
            (Some(country), region)
        }
    }
}

/// Captures an 800px bird-cropped thumbnail from a RAW/JPG photo and stores a frozen
/// record-only sighting in `field_record` without modifying or copying the original file.
pub fn add_field_record(db: &AtlasDb, geo: &Geo, req: AddFieldRecordRequest) -> Result<AddFieldRecordResult, String> {
    add_record(db, geo, req, None)
}

/// `batch`：批量收录的批次号。这时地区是给没有 GPS 的照片统一选的，照片自己有 GPS 就以 GPS 为准。
/// `batch`: id of a batch. Its region was chosen for the photos without GPS, so a photo's own GPS wins.
pub(super) fn add_record(
    db: &AtlasDb,
    geo: &Geo,
    req: AddFieldRecordRequest,
    batch: Option<&str>,
) -> Result<AddFieldRecordResult, String> {
    let path = Path::new(&req.photo_path);
    if !path.is_file() {
        return Err(format!("{}: file not found", req.photo_path));
    }

    // Extract EXIF from original file (read-only).
    let (exif_shot, lat, lon, camera, lens, focal_mm) = match bv_preview::RawFile::open(path) {
        Ok(raw) => {
            let m = &raw.info().meta;
            let fl = m.focal_length.and_then(|(n, d)| (d > 0 && n > 0).then(|| (f64::from(n) / f64::from(d) * 10.0).round() / 10.0));
            (
                m.taken.as_deref().and_then(normalize_exif_datetime),
                m.gps_lat.filter(|v| v.is_finite()),
                m.gps_lon.filter(|v| v.is_finite()),
                m.model.clone().or_else(|| m.make.clone()),
                m.lens.clone(),
                fl,
            )
        }
        Err(_) => (None, None, None, None, None, None),
    };

    let shot_at = req
        .shot_at
        .as_deref()
        .and_then(normalize_exif_datetime)
        .or(req.shot_at.clone())
        .or(exif_shot);

    let (gps_country, gps_region) = match (lat, lon) {
        (Some(la), Some(lo)) => {
            let loc = geo.locate(la, lo);
            (loc.country, loc.region)
        }
        _ => (None, None),
    };
    let (country, region) = if batch.is_some() && gps_country.is_some() {
        (gps_country, gps_region)
    } else {
        place_of(req.country, req.region, gps_country, gps_region)
    };

    let source_folder = path.parent().map(|p| p.to_string_lossy().into_owned());
    let source_filename = path.file_name().map(|n| n.to_string_lossy().into_owned());
    let key_input = format!(
        "{}|{}|{}",
        source_filename.as_deref().unwrap_or(""),
        shot_at.as_deref().unwrap_or(""),
        req.class_id
    );
    let record_key = format!("rec-{:016x}", xxh3_64(key_input.as_bytes()));

    {
        let conn = db.lock();
        if species(&conn, req.class_id).is_none() {
            return Err(format!("unknown species {}", req.class_id));
        }
        if let Some(existing_id) = conn
            .query_row("SELECT id FROM field_record WHERE record_key = ?1", [&record_key], |r| r.get::<_, i64>(0))
            .optional()
            .map_err(|e| e.to_string())?
        {
            let record = get_field_record_by_id(&conn, existing_id)?.ok_or("record vanished")?;
            return Ok(AddFieldRecordResult { record, already_existed: true, lit_new_species: false });
        }
    }

    let culled = culled_record(path);
    let rating = culled.as_ref().map(|r| r.rating);
    // Generate 800px bird-cropped preview (fallback to whole-frame thumbnail).
    let thumb_bytes = req
        .bird_bbox
        .as_deref()
        .and_then(parse_bbox)
        .and_then(|b| crop_bird_jpeg(path, &b, RECORD_THUMB_EDGE, RECORD_THUMB_QUALITY))
        .or_else(|| {
            let hint = culled?.bird?;
            crate::thumbs::crop_to_bird(path, None, &hint, RECORD_THUMB_EDGE, RECORD_THUMB_QUALITY)
        })
        .or_else(|| crate::thumbs::make_sized(path, RECORD_THUMB_EDGE, None))
        .ok_or_else(|| "cannot generate preview for record".to_string())?;

    let thumb_name = format!("{record_key}.jpg");
    let thumb_abs = db.records_dir.join(&thumb_name);
    fs::create_dir_all(&db.records_dir).map_err(|e| e.to_string())?;
    fs::write(&thumb_abs, &thumb_bytes).map_err(|e| e.to_string())?;

    let (record, lit_new_species) = {
        let conn = db.lock();
        let had_any: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM artwork WHERE class_id = ?1)
                     OR EXISTS(SELECT 1 FROM field_record WHERE class_id = ?1)",
                [req.class_id],
                |r| r.get::<_, i64>(0),
            )
            .unwrap_or(0)
            != 0;
        conn.execute(
            "INSERT INTO field_record(
                record_key, class_id, shot_at, recorded_at, lat, lon, country, region, place_note,
                source_folder, source_filename, thumb_rel, camera, lens, focal_mm, is_flying,
                rating, source, external_id
             ) VALUES (
                ?1, ?2, ?3, strftime('%Y-%m-%dT%H:%M:%SZ','now'), ?4, ?5, ?6, ?7, ?8,
                ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18
             )",
            params![
                record_key,
                req.class_id,
                shot_at,
                lat,
                lon,
                country,
                region,
                req.place_note,
                source_folder,
                source_filename,
                thumb_name,
                camera,
                lens,
                focal_mm,
                i64::from(req.is_flying),
                rating,
                if batch.is_some() { super::record_batch::SOURCE } else { "culling_right_click" },
                batch,
            ],
        )
        .map_err(|e| e.to_string())?;
        let id = conn.last_insert_rowid();
        let rec = get_field_record_by_id(&conn, id)?.ok_or("inserted record missing")?;
        (rec, !had_any)
    };

    Ok(AddFieldRecordResult { record, already_existed: false, lit_new_species })
}

pub fn delete_field_record(db: &AtlasDb, record_id: i64) -> Result<(), String> {
    let thumb_rel: Option<String> = {
        let conn = db.lock();
        let rel = conn
            .query_row("SELECT thumb_rel FROM field_record WHERE id = ?1", [record_id], |r| r.get(0))
            .optional()
            .map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM field_record WHERE id = ?1", [record_id]).map_err(|e| e.to_string())?;
        rel
    };
    if let Some(rel) = thumb_rel {
        let _ = fs::remove_file(db.records_dir.join(rel));
    }
    Ok(())
}

fn get_field_record_by_id(conn: &rusqlite::Connection, id: i64) -> Result<Option<FieldRecordItem>, String> {
    conn.query_row(
        "SELECT id, class_id, shot_at, recorded_at, lat, lon, country, region, place_note,
                source_folder, source_filename, camera, lens, focal_mm, is_flying
         FROM field_record WHERE id = ?1",
        [id],
        |r| {
            let class_id: i64 = r.get(1)?;
            Ok(FieldRecordItem {
                id: r.get(0)?,
                class_id,
                species: species(conn, class_id),
                shot_at: r.get(2)?,
                recorded_at: r.get(3)?,
                lat: r.get(4)?,
                lon: r.get(5)?,
                country: r.get(6)?,
                region: r.get(7)?,
                place_note: r.get(8)?,
                source_folder: r.get(9)?,
                source_filename: r.get(10)?,
                camera: r.get(11)?,
                lens: r.get(12)?,
                focal_mm: r.get(13)?,
                is_flying: r.get::<_, i64>(14)? != 0,
            })
        },
    )
    .optional()
    .map_err(|e| e.to_string())
}

pub fn list_records_for_species(db: &AtlasDb, class_id: i64) -> Result<Vec<FieldRecordItem>, String> {
    let conn = db.lock();
    let mut stmt = conn
        .prepare(
            "SELECT id, class_id, shot_at, recorded_at, lat, lon, country, region, place_note,
                    source_folder, source_filename, camera, lens, focal_mm, is_flying
             FROM field_record WHERE class_id = ?1
             ORDER BY COALESCE(shot_at, recorded_at) DESC, id DESC",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([class_id], |r| {
            Ok(FieldRecordItem {
                id: r.get(0)?,
                class_id,
                species: species(&conn, class_id),
                shot_at: r.get(2)?,
                recorded_at: r.get(3)?,
                lat: r.get(4)?,
                lon: r.get(5)?,
                country: r.get(6)?,
                region: r.get(7)?,
                place_note: r.get(8)?,
                source_folder: r.get(9)?,
                source_filename: r.get(10)?,
                camera: r.get(11)?,
                lens: r.get(12)?,
                focal_mm: r.get(13)?,
                is_flying: r.get::<_, i64>(14)? != 0,
            })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

pub fn species_detail(db: &AtlasDb, class_id: i64) -> Result<SpeciesArchiveDetail, String> {
    let sp = {
        let conn = db.lock();
        species(&conn, class_id).ok_or_else(|| format!("unknown species {class_id}"))?
    };
    let artworks = list_artworks(db, &ArtworkFilter { class_id: Some(class_id), ..Default::default() })?;
    let records = list_records_for_species(db, class_id)?;

    let mut first_shot_at: Option<String> = None;
    let mut regions_set = std::collections::BTreeSet::new();
    for a in &artworks {
        if let Some(s) = &a.shot_at
            && first_shot_at.as_deref().is_none_or(|cur| s.as_str() < cur)
        {
            first_shot_at = Some(s.clone());
        }
        if let Some(r) = a.region.as_deref().or(a.country.as_deref()) {
            regions_set.insert(r.to_string());
        }
    }
    for rec in &records {
        if let Some(s) = &rec.shot_at
            && first_shot_at.as_deref().is_none_or(|cur| s.as_str() < cur)
        {
            first_shot_at = Some(s.clone());
        }
        if let Some(r) = rec.region.as_deref().or(rec.country.as_deref()) {
            regions_set.insert(r.to_string());
        }
    }

    Ok(SpeciesArchiveDetail {
        species: sp,
        artworks,
        records,
        first_shot_at,
        regions: regions_set.into_iter().collect(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testutil::TempDir;

    fn make_jpeg(path: &Path) {
        let mut comp = turbojpeg::Compressor::new().unwrap();
        let px = vec![90u8; 64 * 64 * 3];
        let img = turbojpeg::Image { pixels: px.as_slice(), width: 64, pitch: 64 * 3, height: 64, format: turbojpeg::PixelFormat::RGB };
        fs::write(path, comp.compress_to_vec(img).unwrap()).unwrap();
    }

    #[test]
    fn record_import_creates_cropped_thumb_and_deduplicates() {
        let dir = TempDir::new("atlas-rec");
        let src = dir.path().join("raw_bird.jpg");
        make_jpeg(&src);
        let db = AtlasDb::open_test(dir.path().join("records"));

        let r1 = add_field_record(
            &db,
            &Geo::empty(),
            AddFieldRecordRequest {
                photo_path: src.to_string_lossy().into_owned(),
                class_id: 101,
                bird_bbox: Some("0.2,0.2,0.4,0.4".into()),
                shot_at: Some("2026-10-26T09:30:00".into()),
                country: Some("AU".into()),
                region: Some("AU-VIC".into()),
                place_note: Some("Park".into()),
                is_flying: false,
            },
        )
        .unwrap();
        assert!(!r1.already_existed);
        assert!(r1.lit_new_species);

        // Duplicate call returns existing record.
        let r2 = add_field_record(
            &db,
            &Geo::empty(),
            AddFieldRecordRequest {
                photo_path: src.to_string_lossy().into_owned(),
                class_id: 101,
                bird_bbox: None,
                shot_at: Some("2026-10-26T09:30:00".into()),
                country: Some("AU".into()),
                region: Some("AU-VIC".into()),
                place_note: None,
                is_flying: false,
            },
        )
        .unwrap();
        assert!(r2.already_existed);
        assert_eq!(r2.record.id, r1.record.id);

        let detail = species_detail(&db, 101).unwrap();
        assert_eq!(detail.records.len(), 1);
        assert_eq!(detail.artworks.len(), 0);
    }

    /// 右键菜单拿不到鸟框，要自己从选片结果里查，否则记录版存的是整张图。
    /// The menu has no box to pass, so it is read from the cull results.
    #[test]
    fn a_chosen_country_never_takes_another_countrys_state() {
        let s = |v: &str| Some(v.to_string());
        let gps = || (s("US"), s("US-CA"));
        let place = |c, r| place_of(c, r, gps().0, gps().1);
        assert_eq!(place(None, None), (s("US"), s("US-CA")));
        assert_eq!(place(s("AU"), None), (s("AU"), None));
        assert_eq!(place(s("US"), None), (s("US"), s("US-CA")));
        assert_eq!(place(None, s("AU-VIC")), (s("AU"), s("AU-VIC")));
        assert_eq!(place(s("AU"), s("AU-VIC")), (s("AU"), s("AU-VIC")));
    }

    #[test]
    fn record_thumb_is_cropped_by_the_box_in_report_db() {
        let dir = TempDir::new("atlas-rec-bird");
        let src = dir.path().join("DSC1.jpg");
        let (w, h) = (1200usize, 800usize);
        let mut px = vec![0u8; w * h * 3];
        for y in 560..640 {
            px[(y * w + 840) * 3..(y * w + 960) * 3].fill(255);
        }
        let mut comp = turbojpeg::Compressor::new().unwrap();
        let img = turbojpeg::Image { pixels: px.as_slice(), width: w, pitch: w * 3, height: h, format: turbojpeg::PixelFormat::RGB };
        fs::write(&src, comp.compress_to_vec(img).unwrap()).unwrap();
        fs::create_dir_all(dir.path().join(".superpicky")).unwrap();
        rusqlite::Connection::open(dir.path().join(".superpicky").join("report.db"))
            .unwrap()
            .execute_batch(
                "CREATE TABLE photos (filename TEXT NOT NULL UNIQUE, has_bird INTEGER, bird_bbox TEXT);
                 INSERT INTO photos VALUES ('DSC1', 1, '0.7,0.7,0.1,0.1');",
            )
            .unwrap();
        let db = AtlasDb::open_test(dir.path().join("records"));
        let req = serde_json::from_value(serde_json::json!({"photoPath": src.to_string_lossy(), "classId": 101})).unwrap();

        let record = add_field_record(&db, &Geo::empty(), req).unwrap().record;

        let rel: String = db
            .lock()
            .query_row("SELECT thumb_rel FROM field_record WHERE id = ?1", [record.id], |r| r.get(0))
            .unwrap();
        let bytes = fs::read(db.records_dir.join(rel)).unwrap();
        let thumb = turbojpeg::decompress(&bytes, turbojpeg::PixelFormat::GRAY).unwrap();
        let white = thumb.pixels.iter().filter(|&&v| v > 128).count() as f64 / thumb.pixels.len() as f64;
        assert!(white > 0.05, "bird covers only {white:.3} of the thumbnail");
    }
}
