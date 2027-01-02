//! Offline vector map geometry & GPS footprint clustering for Regional Needs.
//!
//! Reads simplified country (`level = 0`) and province/state (`level = 1`) vector
//! polygons directly from `ref.boundary` (`species_ref.sqlite`), and aggregates
//! real GPS-tagged artworks & field records from `birdatlas.sqlite`.

use std::collections::{HashMap, HashSet};

use rusqlite::Connection;
use serde::Serialize;

use crate::species_ref::{SpeciesInfo, species};

use super::db::AtlasDb;
use super::tree::ThumbRef;

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct MapRegionPolygon {
    pub code: String,
    pub parent: Option<String>,
    pub name_en: String,
    pub name_zh: String,
    /// SVG path `d` attribute in world coordinates (`0..1000` × `0..520`).
    pub path: String,
    /// Tight visual bounding box `[x, y, w, h]` in world SVG units for smooth full-screen zoom.
    pub bbox: [f64; 4],
    /// Visual label anchor `[cx, cy]` (centroid of largest polygon ring).
    pub cx: f64,
    pub cy: f64,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct RegionCount {
    pub code: String,
    pub mastered_species: usize,
    pub record_only_species: usize,
    pub artwork_count: usize,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GpsSpotSpecies {
    pub species: SpeciesInfo,
    pub is_mastered: bool,
    pub cover: Option<ThumbRef>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GpsSpot {
    pub id: String,
    pub lat: f64,
    pub lon: f64,
    pub x: f64,
    pub y: f64,
    pub country: Option<String>,
    pub region: Option<String>,
    pub place_label: Option<String>,
    pub species_count: usize,
    pub artwork_count: usize,
    pub record_count: usize,
    pub cover: Option<ThumbRef>,
    pub species: Vec<GpsSpotSpecies>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct RegionMapStats {
    pub regions: Vec<RegionCount>,
    pub gps_spots: Vec<GpsSpot>,
    pub total_countries: usize,
    pub total_subregions: usize,
    pub total_mastered_species: usize,
    pub total_record_only_species: usize,
    /// 能选的年份，总是全部 / The years to choose from, whichever one is shown.
    pub years: Vec<String>,
}

/// Projects WGS-84 `(lon, lat)` to equirectangular world SVG coordinates (`0..1000` × `0..520`).
pub fn project_world(lon: f64, lat: f64) -> (f64, f64) {
    let lat_c = lat.clamp(-58.0, 82.0);
    let x = ((lon + 180.0) * (1000.0 / 360.0) * 100.0).round() / 100.0;
    let y = ((82.0 - lat_c) * (520.0 / 140.0) * 100.0).round() / 100.0;
    (x, y)
}

fn decode_points(blob: &[u8]) -> Vec<(f64, f64)> {
    let mut out = Vec::with_capacity(blob.len() / 8);
    for chunk in blob.as_chunks::<8>().0 {
        let lon = i32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]) as f64 / 100.0;
        let lat = i32::from_le_bytes([chunk[4], chunk[5], chunk[6], chunk[7]]) as f64 / 100.0;
        out.push((lon, lat));
    }
    out
}

/// Iterative Douglas-Peucker polyline simplification in degree space.
fn dp_simplify(pts: &[(f64, f64)], eps: f64) -> Vec<(f64, f64)> {
    if pts.len() <= 4 {
        return pts.to_vec();
    }
    let mut keep = vec![false; pts.len()];
    keep[0] = true;
    keep[pts.len() - 1] = true;
    let mut stack = vec![(0usize, pts.len() - 1)];
    let eps2 = eps * eps;
    while let Some((a, b)) = stack.pop() {
        if b <= a + 1 {
            continue;
        }
        let (x1, y1) = pts[a];
        let (x2, y2) = pts[b];
        let dx = x2 - x1;
        let dy = y2 - y1;
        let denom = dx * dx + dy * dy;
        let mut max_d2 = -1.0f64;
        let mut idx = None;
        for (i, &(px, py)) in pts.iter().enumerate().take(b).skip(a + 1) {
            let d2 = if denom == 0.0 {
                (px - x1).powi(2) + (py - y1).powi(2)
            } else {
                let t = (((px - x1) * dx + (py - y1) * dy) / denom).clamp(0.0, 1.0);
                let projx = x1 + t * dx;
                let projy = y1 + t * dy;
                (px - projx).powi(2) + (py - projy).powi(2)
            };
            if d2 > max_d2 {
                max_d2 = d2;
                idx = Some(i);
            }
        }
        if let Some(mid) = idx
            && max_d2 > eps2
        {
            keep[mid] = true;
            stack.push((a, mid));
            stack.push((mid, b));
        }
    }
    pts.iter().zip(keep).filter_map(|(&p, k)| k.then_some(p)).collect()
}

fn split_antimeridian(pts: &[(f64, f64)]) -> Vec<Vec<(f64, f64)>> {
    if pts.len() < 3 {
        return Vec::new();
    }
    let mut segs = Vec::new();
    let mut cur = vec![pts[0]];
    for &p in &pts[1..] {
        if (p.0 - cur.last().unwrap().0).abs() > 180.0 {
            if cur.len() >= 3 {
                segs.push(cur);
            }
            cur = vec![p];
        } else {
            cur.push(p);
        }
    }
    if cur.len() >= 3 {
        segs.push(cur);
    }
    segs
}

/// Optional geographic mainland filter for level-1 country maps so tiny remote islands
/// don't distort the country's full-screen framing.
fn in_mainland_window(parent: &str, lon: f64, lat: f64) -> bool {
    match parent {
        "AU" => (110.0..=156.0).contains(&lon) && (-45.0..=-9.0).contains(&lat),
        "CN" => (72.0..=136.0).contains(&lon) && (17.0..=55.0).contains(&lat),
        "US" => (-179.0..=-65.0).contains(&lon) && (18.0..=72.0).contains(&lat),
        _ => true,
    }
}

/// Loads simplified SVG polygons for world countries (`level = 0`) or one country's
/// provinces/states (`level = 1`, `parent = Some("CN" | "AU" | "US")`).
pub fn load_map_geometry(db: &AtlasDb, level: i64, parent: Option<&str>) -> Result<Vec<MapRegionPolygon>, String> {
    let conn = db.lock();
    let eps = if level == 0 { 0.40 } else { 0.07 };
    let min_area = if level == 0 { 0.12 } else { 0.005 };

    let mut region_meta: HashMap<String, (Option<String>, String, String)> = HashMap::new();
    {
        let mut stmt = conn
            .prepare("SELECT code, parent, name_en, name_zh FROM ref.region")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, Option<String>>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                ))
            })
            .map_err(|e| e.to_string())?;
        for (code, par, en, zh) in rows.flatten() {
            region_meta.insert(code, (par, en, zh));
        }
    }

    struct Acc {
        paths: Vec<String>,
        min_x: f64,
        max_x: f64,
        min_y: f64,
        max_y: f64,
        primary_area: f64,
        cx: f64,
        cy: f64,
    }

    let mut by_region: HashMap<String, Acc> = HashMap::new();

    let mut process_row = |reg: String, area: f64, blob: Vec<u8>| {
        if area < min_area {
            return;
        }
        let pts = decode_points(&blob);
        if pts.len() < 3 {
            return;
        }
        let avg_lon = pts.iter().map(|p| p.0).sum::<f64>() / pts.len() as f64;
        let avg_lat = pts.iter().map(|p| p.1).sum::<f64>() / pts.len() as f64;
        if let Some(p) = parent
            && !in_mainland_window(p, avg_lon, avg_lat)
        {
            return;
        }

        let simp = dp_simplify(&pts, eps);
        let segs = split_antimeridian(&simp);
        if segs.is_empty() {
            return;
        }

        let entry = by_region.entry(reg).or_insert_with(|| Acc {
            paths: Vec::new(),
            min_x: f64::INFINITY,
            max_x: f64::NEG_INFINITY,
            min_y: f64::INFINITY,
            max_y: f64::NEG_INFINITY,
            primary_area: -1.0,
            cx: 0.0,
            cy: 0.0,
        });

        let mut seg_min_x = f64::INFINITY;
        let mut seg_max_x = f64::NEG_INFINITY;
        let mut seg_min_y = f64::INFINITY;
        let mut seg_max_y = f64::NEG_INFINITY;

        for seg in segs {
            let mut d = String::with_capacity(seg.len() * 14);
            for (i, &(lon, lat)) in seg.iter().enumerate() {
                let (x, y) = project_world(lon, lat);
                if x < seg_min_x {
                    seg_min_x = x;
                }
                if x > seg_max_x {
                    seg_max_x = x;
                }
                if y < seg_min_y {
                    seg_min_y = y;
                }
                if y > seg_max_y {
                    seg_max_y = y;
                }
                if i == 0 {
                    d.push_str(&format!("M {x} {y}"));
                } else {
                    d.push_str(&format!(" L {x} {y}"));
                }
            }
            d.push_str(" Z");
            entry.paths.push(d);
        }

        // Track largest ring for centroid; include all rings ≥ 8% of largest ring in visual bbox
        // so tiny remote territories don't blow up zoom framing.
        if area > entry.primary_area {
            entry.primary_area = area;
            let (cx, cy) = project_world(avg_lon, avg_lat);
            entry.cx = cx;
            entry.cy = cy;
        }
        if area >= entry.primary_area * 0.08 || !entry.min_x.is_finite() {
            if seg_min_x < entry.min_x {
                entry.min_x = seg_min_x;
            }
            if seg_max_x > entry.max_x {
                entry.max_x = seg_max_x;
            }
            if seg_min_y < entry.min_y {
                entry.min_y = seg_min_y;
            }
            if seg_max_y > entry.max_y {
                entry.max_y = seg_max_y;
            }
        }
    };

    if level == 0 {
        let mut stmt = conn
            .prepare(
                "SELECT region, area, coords FROM ref.boundary
                 WHERE level = 0 AND is_hole = 0 AND region != 'AQ'
                 ORDER BY region, area DESC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, f64>(1)?, r.get::<_, Vec<u8>>(2)?)))
            .map_err(|e| e.to_string())?;
        for (reg, area, blob) in rows.flatten() {
            process_row(reg, area, blob);
        }
    } else if let Some(p) = parent {
        let like = format!("{p}-%");
        let mut stmt = conn
            .prepare(
                "SELECT region, area, coords FROM ref.boundary
                 WHERE level = 1 AND is_hole = 0 AND region LIKE ?1
                 ORDER BY region, area DESC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([like], |r| Ok((r.get::<_, String>(0)?, r.get::<_, f64>(1)?, r.get::<_, Vec<u8>>(2)?)))
            .map_err(|e| e.to_string())?;
        for (reg, area, blob) in rows.flatten() {
            process_row(reg, area, blob);
        }
    }

    let mut out: Vec<MapRegionPolygon> = by_region
        .into_iter()
        .filter(|(_, acc)| !acc.paths.is_empty() && acc.min_x.is_finite())
        .map(|(code, acc)| {
            let (par, en, zh) = region_meta
                .get(&code)
                .cloned()
                .unwrap_or_else(|| (parent.map(str::to_string), code.clone(), code.clone()));
            let w = (acc.max_x - acc.min_x).max(0.5);
            let h = (acc.max_y - acc.min_y).max(0.5);
            MapRegionPolygon {
                code,
                parent: par,
                name_en: en,
                name_zh: zh,
                path: acc.paths.join(" "),
                bbox: [acc.min_x, acc.min_y, w, h],
                cx: acc.cx,
                cy: acc.cy,
            }
        })
        .collect();
    out.sort_by(|a, b| a.code.cmp(&b.code));
    Ok(out)
}

/// 各地区的鸟种数和 GPS 足迹；`year` 只算那一年拍的，`None` 是全部。
/// Aggregates per-region mastered/record counts and clusters real GPS-tagged photos, of one `year` or of all.
pub fn compute_map_stats(db: &AtlasDb, year: Option<&str>) -> Result<RegionMapStats, String> {
    let conn = db.lock();

    let mut mastered_by_reg: HashMap<String, HashSet<i64>> = HashMap::new();
    let mut record_by_reg: HashMap<String, HashSet<i64>> = HashMap::new();
    let mut artworks_by_reg: HashMap<String, usize> = HashMap::new();
    let mut all_mastered: HashSet<i64> = HashSet::new();
    let mut all_records: HashSet<i64> = HashSet::new();
    let mut lit_countries: HashSet<String> = HashSet::new();
    let mut lit_subregions: HashSet<String> = HashSet::new();

    // Cluster GPS photos into ~0.12° grid cells (~13 km)
    struct SpotAcc {
        lat_sum: f64,
        lon_sum: f64,
        n: usize,
        country: Option<String>,
        region: Option<String>,
        place_counts: HashMap<String, usize>,
        artwork_count: usize,
        record_count: usize,
        cover: Option<ThumbRef>,
        /// class_id -> (is_mastered, cover)
        species_map: HashMap<i64, (bool, Option<ThumbRef>)>,
    }
    let mut spots: HashMap<(i32, i32), SpotAcc> = HashMap::new();

    // 1. Finished artworks
    {
        let mut stmt = conn
            .prepare(
                "SELECT id, class_id, country, region, lat, lon, place_note
                 FROM artwork WHERE (?1 IS NULL OR substr(shot_at, 1, 4) = ?1) ORDER BY COALESCE(shot_at, archived_at) DESC, id DESC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([year], |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, Option<String>>(2)?,
                    r.get::<_, Option<String>>(3)?,
                    r.get::<_, Option<f64>>(4)?,
                    r.get::<_, Option<f64>>(5)?,
                    r.get::<_, Option<String>>(6)?,
                ))
            })
            .map_err(|e| e.to_string())?;
        for (id, cid, country, region, lat, lon, place_note) in rows.flatten() {
            all_mastered.insert(cid);
            if let Some(c) = country.as_deref().filter(|s| !s.is_empty()) {
                lit_countries.insert(c.to_string());
                mastered_by_reg.entry(c.to_string()).or_default().insert(cid);
                *artworks_by_reg.entry(c.to_string()).or_insert(0) += 1;
            }
            if let Some(reg) = region.as_deref().filter(|s| !s.is_empty()) {
                lit_subregions.insert(reg.to_string());
                mastered_by_reg.entry(reg.to_string()).or_default().insert(cid);
                *artworks_by_reg.entry(reg.to_string()).or_insert(0) += 1;
                if let Some((cc, _)) = reg.split_once('-') {
                    lit_countries.insert(cc.to_string());
                    mastered_by_reg.entry(cc.to_string()).or_default().insert(cid);
                }
            }
            if let (Some(la), Some(lo)) = (lat, lon)
                && la.is_finite()
                && lo.is_finite()
            {
                let key = ((la / 0.12).round() as i32, (lo / 0.12).round() as i32);
                let acc = spots.entry(key).or_insert_with(|| SpotAcc {
                    lat_sum: 0.0,
                    lon_sum: 0.0,
                    n: 0,
                    country: country.clone(),
                    region: region.clone(),
                    place_counts: HashMap::new(),
                    artwork_count: 0,
                    record_count: 0,
                    cover: None,
                    species_map: HashMap::new(),
                });
                acc.lat_sum += la;
                acc.lon_sum += lo;
                acc.n += 1;
                acc.artwork_count += 1;
                let thumb = ThumbRef { kind: "a", id };
                if acc.cover.is_none() {
                    acc.cover = Some(thumb.clone());
                }
                if let Some(note) = place_note.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                    *acc.place_counts.entry(note.to_string()).or_insert(0) += 1;
                }
                acc.species_map
                    .entry(cid)
                    .and_modify(|e| {
                        e.0 = true;
                        if e.1.is_none() {
                            e.1 = Some(thumb.clone());
                        }
                    })
                    .or_insert((true, Some(thumb)));
            }
        }
    }

    // 2. Right-clicked field records
    {
        let mut stmt = conn
            .prepare(
                "SELECT id, class_id, country, region, lat, lon, place_note
                 FROM field_record WHERE (?1 IS NULL OR substr(shot_at, 1, 4) = ?1) ORDER BY COALESCE(shot_at, recorded_at) DESC, id DESC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([year], |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, Option<String>>(2)?,
                    r.get::<_, Option<String>>(3)?,
                    r.get::<_, Option<f64>>(4)?,
                    r.get::<_, Option<f64>>(5)?,
                    r.get::<_, Option<String>>(6)?,
                ))
            })
            .map_err(|e| e.to_string())?;
        for (id, cid, country, region, lat, lon, place_note) in rows.flatten() {
            all_records.insert(cid);
            if let Some(c) = country.as_deref().filter(|s| !s.is_empty()) {
                lit_countries.insert(c.to_string());
                record_by_reg.entry(c.to_string()).or_default().insert(cid);
            }
            if let Some(reg) = region.as_deref().filter(|s| !s.is_empty()) {
                lit_subregions.insert(reg.to_string());
                record_by_reg.entry(reg.to_string()).or_default().insert(cid);
                if let Some((cc, _)) = reg.split_once('-') {
                    lit_countries.insert(cc.to_string());
                    record_by_reg.entry(cc.to_string()).or_default().insert(cid);
                }
            }
            if let (Some(la), Some(lo)) = (lat, lon)
                && la.is_finite()
                && lo.is_finite()
            {
                let key = ((la / 0.12).round() as i32, (lo / 0.12).round() as i32);
                let acc = spots.entry(key).or_insert_with(|| SpotAcc {
                    lat_sum: 0.0,
                    lon_sum: 0.0,
                    n: 0,
                    country: country.clone(),
                    region: region.clone(),
                    place_counts: HashMap::new(),
                    artwork_count: 0,
                    record_count: 0,
                    cover: None,
                    species_map: HashMap::new(),
                });
                acc.lat_sum += la;
                acc.lon_sum += lo;
                acc.n += 1;
                acc.record_count += 1;
                let thumb = ThumbRef { kind: "r", id };
                if acc.cover.is_none() {
                    acc.cover = Some(thumb.clone());
                }
                if let Some(note) = place_note.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                    *acc.place_counts.entry(note.to_string()).or_insert(0) += 1;
                }
                acc.species_map.entry(cid).or_insert((false, Some(thumb)));
            }
        }
    }

    // Build per-region summary counts
    let mut all_codes: HashSet<String> = HashSet::new();
    all_codes.extend(mastered_by_reg.keys().cloned());
    all_codes.extend(record_by_reg.keys().cloned());

    let mut regions: Vec<RegionCount> = all_codes
        .into_iter()
        .map(|code| {
            let m = mastered_by_reg.get(&code);
            let r = record_by_reg.get(&code);
            let mastered_species = m.map_or(0, HashSet::len);
            let record_only_species = r.map_or(0, |rs| {
                rs.iter().filter(|cid| m.is_none_or(|ms| !ms.contains(*cid))).count()
            });
            RegionCount {
                artwork_count: *artworks_by_reg.get(&code).unwrap_or(&0),
                code,
                mastered_species,
                record_only_species,
            }
        })
        .collect();
    regions.sort_by(|a, b| a.code.cmp(&b.code));

    // Build GPS spots
    let mut gps_spots: Vec<GpsSpot> = spots
        .into_iter()
        .map(|((k_lat, k_lon), acc)| {
            let lat = acc.lat_sum / acc.n as f64;
            let lon = acc.lon_sum / acc.n as f64;
            let (x, y) = project_world(lon, lat);
            let place_label = acc
                .place_counts
                .into_iter()
                .max_by_key(|(_, cnt)| *cnt)
                .map(|(label, _)| label);
            let mut sp_list = resolve_spot_species(&conn, &acc.species_map);
            sp_list.sort_by(|a, b| b.is_mastered.cmp(&a.is_mastered).then_with(|| a.species.en.cmp(&b.species.en)));
            let species_count = sp_list.len();
            sp_list.truncate(24);
            GpsSpot {
                id: format!("gps_{k_lat}_{k_lon}"),
                lat,
                lon,
                x,
                y,
                country: acc.country,
                region: acc.region,
                place_label,
                species_count,
                artwork_count: acc.artwork_count,
                record_count: acc.record_count,
                cover: acc.cover,
                species: sp_list,
            }
        })
        .collect();
    gps_spots.sort_by(|a, b| b.species_count.cmp(&a.species_count).then_with(|| b.artwork_count.cmp(&a.artwork_count)));

    let total_record_only_species = all_records.iter().filter(|cid| !all_mastered.contains(*cid)).count();

    Ok(RegionMapStats {
        regions,
        gps_spots,
        total_countries: lit_countries.len(),
        total_subregions: lit_subregions.len(),
        total_mastered_species: all_mastered.len(),
        total_record_only_species,
        years: super::recap::years(&conn).map_err(|e| e.to_string())?,
    })
}

fn resolve_spot_species(conn: &Connection, map: &HashMap<i64, (bool, Option<ThumbRef>)>) -> Vec<GpsSpotSpecies> {
    map.iter()
        .filter_map(|(&cid, &(is_mastered, ref cover))| {
            species(conn, cid).map(|sp| GpsSpotSpecies { species: sp, is_mastered, cover: cover.clone() })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testutil::TempDir;

    #[test]
    fn project_and_cluster_gps_spots() {
        let (x, y) = project_world(144.96, -37.81);
        assert!(x > 900.0 && x < 910.0);
        assert!(y > 440.0 && y < 450.0);

        let dir = TempDir::new("atlas-map");
        let db = AtlasDb::open_test(dir.path().join("rec"));
        {
            let conn = db.lock();
            conn.execute(
                "INSERT INTO artwork(content_hash, file_rel, orig_filename, file_ext, file_size, class_id, archived_at, country, region, lat, lon, place_note)
                 VALUES ('h1', 'a.jpg', 'a.jpg', 'jpg', 100, 102, '2026-01-01T00:00:00Z', 'AU', 'AU-VIC', -37.81, 144.96, 'Werribee')",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO field_record(record_key, class_id, recorded_at, country, region, lat, lon, thumb_rel)
                 VALUES ('rk1', 103, '2026-01-02T00:00:00Z', 'AU', 'AU-VIC', -37.82, 144.97, 'r1.jpg')",
                [],
            )
            .unwrap();
        }
        let stats = compute_map_stats(&db, None).unwrap();
        assert_eq!(stats.total_countries, 1);
        assert_eq!(stats.total_subregions, 1);
        assert_eq!(stats.total_mastered_species, 1);
        assert_eq!(stats.total_record_only_species, 1);
        assert_eq!(stats.gps_spots.len(), 1);
        assert_eq!(stats.gps_spots[0].species_count, 2);
        assert_eq!(stats.gps_spots[0].place_label.as_deref(), Some("Werribee"));
    }

    #[test]
    fn the_map_can_show_one_year() {
        let dir = TempDir::new("atlas-map-year");
        let db = AtlasDb::open_test(dir.path().join("rec"));
        db.lock()
            .execute(
                "INSERT INTO artwork(content_hash, file_rel, orig_filename, file_ext, file_size, class_id, shot_at, archived_at, country, region, lat, lon)
                 VALUES ('h1', 'a.jpg', 'a.jpg', 'jpg', 100, 102, '2025-06-01T08:00:00', '2026-12-01T00:00:00Z', 'AU', 'AU-VIC', -37.81, 144.96),
                        ('h2', 'b.jpg', 'b.jpg', 'jpg', 100, 103, '2026-06-01T08:00:00', '2026-12-01T00:00:00Z', 'AU', 'AU-NT', -12.46, 130.84)",
                [],
            )
            .unwrap();
        let counts = |year| {
            let s = compute_map_stats(&db, year).unwrap();
            assert_eq!(s.years, ["2026", "2025"]);
            (s.total_mastered_species, s.total_subregions, s.gps_spots.len())
        };
        assert_eq!(counts(Some("2026")), (1, 1, 1));
        assert_eq!(counts(None), (2, 2, 2));
    }
}
