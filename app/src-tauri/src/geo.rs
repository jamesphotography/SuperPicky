// geo.rs — lat/lon → country/region via boundary rings, shared by both editions.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};

use rusqlite::{Connection, OpenFlags};
use serde::Serialize;
use tauri::State;

// ---------------------------------------------------------------------------
// Constants (matching Swift EBirdRegionFilter)
// ---------------------------------------------------------------------------

const SCALE: f64 = 100.0;
const OFFSHORE_TOLERANCE_KM: f64 = 370.0;
const KM_PER_DEG_LAT: f64 = 110.574;
const KM_PER_DEG_LON_EQUATOR: f64 = 111.320;
/// Cap on decoded i32 values (two per point) across all rings: 80 MB.
const MAX_TOTAL_VALUES: usize = 20_000_000;

/// Countries that have subnational (province / state) boundary data.
const SUBNATIONAL_COUNTRIES: &[&str] = &["CN", "AU", "US"];

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

/// Result of a geographic lookup.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Located {
    pub country: Option<String>,
    pub region: Option<String>,
}

// ---------------------------------------------------------------------------
// Internal types
// ---------------------------------------------------------------------------

struct Ring {
    region: String,
    is_hole: bool,
    min_lat: f64,
    max_lat: f64,
    min_lon: f64,
    max_lon: f64,
    area: f64,
    /// Flat array of little-endian i32 pairs `(lon*100, lat*100)`.
    points: Vec<i32>,
}

// ---------------------------------------------------------------------------
// Geo
// ---------------------------------------------------------------------------

/// Immutable geographic boundary database. `Send + Sync` after construction.
pub struct Geo {
    /// Level-0 (country) rings, ordered by region then ring_id.
    country_rings: Vec<Ring>,
    /// Level-1 (subnational) rings, ordered by region then ring_id.
    level1_rings: Vec<Ring>,
    /// Indices into `level1_rings`, grouped by parent country code.
    sub_by_country: HashMap<String, Vec<usize>>,
    /// Region code → parent code.
    parents: HashMap<String, String>,
}

const _: fn() = || {
    fn assert_send_sync<T: Send + Sync>() {}
    assert_send_sync::<Geo>();
};

impl Default for Geo {
    fn default() -> Self {
        Self::empty()
    }
}

impl Geo {
    /// An empty `Geo` — every `locate` call returns `Located::default()`.
    #[must_use]
    pub fn empty() -> Self {
        Self {
            country_rings: Vec::new(),
            level1_rings: Vec::new(),
            sub_by_country: HashMap::new(),
            parents: HashMap::new(),
        }
    }

    /// Load boundary and region tables from an open SQLite connection.
    ///
    /// `schema` is the SQL schema qualifier (e.g. `"main"`).
    pub fn load(conn: &Connection, schema: &str) -> rusqlite::Result<Self> {
        let boundary_sql = format!(
            "SELECT region, level, is_hole, min_lat, max_lat, min_lon, max_lon, area, coords \
             FROM {schema}.boundary ORDER BY region, level, ring_id"
        );
        let region_sql = format!("SELECT code, parent FROM {schema}.region");

        // ---- boundary rows ------------------------------------------------
        let mut country_rings: Vec<Ring> = Vec::new();
        let mut level1_rings: Vec<Ring> = Vec::new();
        let mut total_values: usize = 0;

        {
            let mut stmt = conn.prepare(&boundary_sql)?;
            let rows = stmt.query_map([], |row| {
                let region: String = row.get(0)?;
                let level: i64 = row.get(1)?;
                let is_hole: bool = row.get(2)?;
                let min_lat: f64 = row.get(3)?;
                let max_lat: f64 = row.get(4)?;
                let min_lon: f64 = row.get(5)?;
                let max_lon: f64 = row.get(6)?;
                let area: f64 = row.get(7)?;
                let coords: Vec<u8> = row.get(8)?;
                Ok((
                    region,
                    level,
                    is_hole,
                    min_lat,
                    max_lat,
                    min_lon,
                    max_lon,
                    area,
                    coords,
                ))
            })?;

            for row_result in rows {
                // A malformed row means a corrupt reference file: fail the load
                // (the caller falls back to `Geo::empty()`) rather than silently
                // resolving part of the world to the wrong country.
                let (region, level, is_hole, min_lat, max_lat, min_lon, max_lon, area, coords) = row_result?;

                let points = decode_coords(&coords);
                total_values = total_values.saturating_add(points.len());
                if total_values > MAX_TOTAL_VALUES {
                    return Err(rusqlite::Error::InvalidQuery);
                }

                let ring = Ring {
                    region,
                    is_hole,
                    min_lat,
                    max_lat,
                    min_lon,
                    max_lon,
                    area,
                    points,
                };

                if level == 0 {
                    country_rings.push(ring);
                } else if level == 1 {
                    level1_rings.push(ring);
                }
            }
        }

        // ---- region rows ---------------------------------------------------
        let mut parents: HashMap<String, String> = HashMap::new();
        {
            let mut stmt = conn.prepare(&region_sql)?;
            let rows = stmt.query_map([], |row| {
                let code: String = row.get(0)?;
                let parent: Option<String> = row.get(1)?;
                Ok((code, parent))
            })?;

            for row_result in rows {
                if let Ok((code, Some(parent))) = row_result {
                    parents.insert(code, parent);
                }
            }
        }

        // ---- group level-1 ring indices by parent country ------------------
        let mut sub_by_country: HashMap<String, Vec<usize>> = HashMap::new();
        for (idx, ring) in level1_rings.iter().enumerate() {
            if let Some(parent) = parents.get(&ring.region) {
                sub_by_country
                    .entry(parent.clone())
                    .or_default()
                    .push(idx);
            }
        }

        Ok(Self {
            country_rings,
            level1_rings,
            sub_by_country,
            parents,
        })
    }

    /// Locate the country and subnational region for a given coordinate.
    ///
    /// Returns `Located::default()` for invalid inputs (NaN, Inf, out-of-range).
    #[must_use]
    pub fn locate(&self, lat: f64, lon: f64) -> Located {
        if !lat.is_finite()
            || !lon.is_finite()
            || lat.abs() > 90.0
            || lon.abs() > 180.0
        {
            return Located::default();
        }

        // 1. Country containment → subnational within that country.
        if let Some(country) = self.containing(self.country_rings.iter(), lat, lon) {
            let region = self.subnational_in(&country, lat, lon);
            return Located {
                country: Some(country),
                region,
            };
        }

        // 2. Level-1 containment (orphan subnational).
        if let Some(sub) = self.containing(self.level1_rings.iter(), lat, lon) {
            let parent = self.parents.get(&sub).cloned();
            return Located {
                country: parent,
                region: Some(sub),
            };
        }

        // 3. Nearest country within offshore tolerance.
        if let Some(country) = self.nearest_within(self.country_rings.iter(), lat, lon) {
            let region = self.subnational_in(&country, lat, lon);
            return Located {
                country: Some(country),
                region,
            };
        }

        // 4. Nearest level-1 within offshore tolerance.
        if let Some(sub) = self.nearest_within(self.level1_rings.iter(), lat, lon) {
            let parent = self.parents.get(&sub).cloned();
            return Located {
                country: parent,
                region: Some(sub),
            };
        }

        Located::default()
    }

    // -----------------------------------------------------------------------
    // Private helpers
    // -----------------------------------------------------------------------

    fn subnational_in(&self, country: &str, lat: f64, lon: f64) -> Option<String> {
        if !SUBNATIONAL_COUNTRIES.contains(&country) {
            return None;
        }
        let indices = self.sub_by_country.get(country)?;
        let rings: Vec<&Ring> = indices.iter().filter_map(|&i| self.level1_rings.get(i)).collect();
        self.containing(rings.iter().copied(), lat, lon)
            .or_else(|| self.nearest_within(rings.iter().copied(), lat, lon))
    }

    fn containing<'a>(
        &self,
        rings: impl IntoIterator<Item = &'a Ring>,
        lat: f64,
        lon: f64,
    ) -> Option<String> {
        let mut outer_area: HashMap<&str, f64> = HashMap::new();
        let mut holed: HashSet<&str> = HashSet::new();

        for ring in rings {
            if ring.min_lat > lat
                || lat > ring.max_lat
                || ring.min_lon > lon
                || lon > ring.max_lon
            {
                continue;
            }
            if !point_in_ring(lat, lon, &ring.points) {
                continue;
            }
            if ring.is_hole {
                holed.insert(ring.region.as_str());
            } else {
                let entry = outer_area
                    .entry(ring.region.as_str())
                    .or_insert(f64::INFINITY);
                if ring.area < *entry {
                    *entry = ring.area;
                }
            }
        }

        outer_area
            .into_iter()
            .filter(|(region, _)| !holed.contains(region))
            .min_by(|(a_region, a_area), (b_region, b_area)| {
                a_area
                    .partial_cmp(b_area)
                    .unwrap_or(std::cmp::Ordering::Equal)
                    .then_with(|| a_region.cmp(b_region))
            })
            .map(|(region, _)| region.to_owned())
    }

    fn nearest_within<'a>(
        &self,
        rings: impl IntoIterator<Item = &'a Ring>,
        lat: f64,
        lon: f64,
    ) -> Option<String> {
        let dlat = OFFSHORE_TOLERANCE_KM / KM_PER_DEG_LAT;
        let dlon = OFFSHORE_TOLERANCE_KM
            / (KM_PER_DEG_LON_EQUATOR * lat.to_radians().cos().max(0.05));

        let mut best: Option<String> = None;
        let mut best_km = OFFSHORE_TOLERANCE_KM;

        for ring in rings {
            if ring.is_hole {
                continue;
            }
            if ring.min_lat - dlat > lat
                || lat > ring.max_lat + dlat
                || ring.min_lon - dlon > lon
                || lon > ring.max_lon + dlon
            {
                continue;
            }
            let km = distance_to_ring_km(lat, lon, &ring.points);
            if km < best_km {
                best = Some(ring.region.clone());
                best_km = km;
            }
        }

        best
    }
}

// ---------------------------------------------------------------------------
// Free functions — geometry
// ---------------------------------------------------------------------------

/// Decode a blob of raw little-endian i32 pairs into a flat `Vec<i32>`.
///
/// Returns an empty vec if the blob length is not a multiple of 8.
fn decode_coords(blob: &[u8]) -> Vec<i32> {
    if blob.is_empty() || !blob.len().is_multiple_of(8) {
        return Vec::new();
    }
    blob.as_chunks::<4>().0.iter().map(|c| i32::from_le_bytes(*c)).collect()
}

/// Ray-casting point-in-polygon test.
///
/// `pts` is a flat array of `(x, y)` pairs in ×100 integer space.
/// The query point is converted to the same space via `× SCALE`.
fn point_in_ring(lat: f64, lon: f64, pts: &[i32]) -> bool {
    let x = lon * SCALE;
    let y = lat * SCALE;
    let n = pts.len() / 2;
    if n == 0 {
        return false;
    }
    let mut inside = false;
    let mut j = n - 1;
    for i in 0..n {
        let xi = f64::from(pts[2 * i]);
        let yi = f64::from(pts[2 * i + 1]);
        let xj = f64::from(pts[2 * j]);
        let yj = f64::from(pts[2 * j + 1]);
        if (yi > y) != (yj > y) {
            let x_cross = xi + (y - yi) * (xj - xi) / (yj - yi);
            if x < x_cross {
                inside = !inside;
            }
        }
        j = i;
    }
    inside
}

/// Approximate distance in km from a point to the nearest edge of a ring.
///
/// Uses a simple equirectangular projection scaled by `SCALE`.
fn distance_to_ring_km(lat: f64, lon: f64, pts: &[i32]) -> f64 {
    let n = pts.len() / 2;
    if n == 0 {
        return f64::INFINITY;
    }
    let kx = KM_PER_DEG_LON_EQUATOR * lat.to_radians().cos() / SCALE;
    let ky = KM_PER_DEG_LAT / SCALE;
    let px = lon * SCALE * kx;
    let py = lat * SCALE * ky;

    let mut best = f64::INFINITY;
    for i in 0..n {
        let k = (i + 1) % n;
        let ax = f64::from(pts[2 * i]) * kx;
        let ay = f64::from(pts[2 * i + 1]) * ky;
        let bx = f64::from(pts[2 * k]) * kx;
        let by = f64::from(pts[2 * k + 1]) * ky;
        let dx = bx - ax;
        let dy = by - ay;
        let seg = dx * dx + dy * dy;
        let t = if seg == 0.0 {
            0.0
        } else {
            ((px - ax) * dx + (py - ay) * dy) / seg
        };
        let t = t.clamp(0.0, 1.0);
        let d = ((px - (ax + t * dx)).powi(2) + (py - (ay + t * dy)).powi(2)).sqrt();
        if d < best {
            best = d;
        }
    }
    best
}

// ---------------------------------------------------------------------------
// GeoState: place names for the place editor and card import
// ---------------------------------------------------------------------------

/// 地图坐标对应的国家 / 省州（英文名和代码），查不到为 `None`。
/// Country / state of a map point, English names and codes; all `None` when unknown.
#[derive(Serialize, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PointPlace {
    pub country_code: Option<String>,
    pub country: Option<String>,
    pub state: Option<String>,
    pub state_code: Option<String>,
}

#[derive(Default)]
struct Loaded {
    geo: Arc<Geo>,
    /// Region code → English name.
    names: HashMap<String, String>,
}

/// 随包附带的地理库（只需要 `boundary`、`region` 两张表），第一次查询时才读入，不拖慢启动；
/// 读不了就当作空库，查询结果为空，不影响其他功能。
///
/// The bundled geography file (only its `boundary` and `region` tables are used). It is read on
/// the first lookup, not at start-up; when it cannot be read every lookup is simply empty.
pub struct GeoState {
    path: PathBuf,
    loaded: OnceLock<Loaded>,
}

impl GeoState {
    /// Remembers where the file is; nothing is read yet.
    pub fn open(ref_path: &Path) -> GeoState {
        GeoState { path: ref_path.to_path_buf(), loaded: OnceLock::new() }
    }

    /// The boundaries, shared with the bird statistics so they are held in memory once.
    #[cfg(feature = "culling")]
    pub fn geo(&self) -> Arc<Geo> {
        Arc::clone(&self.loaded().geo)
    }

    /// Country and state at a point; empty for invalid or unknown coordinates.
    pub fn place(&self, lat: f64, lon: f64) -> PointPlace {
        let l = self.loaded();
        let at = l.geo.locate(lat, lon);
        let name = |code: &Option<String>| code.as_ref().and_then(|c| l.names.get(c)).cloned();
        PointPlace { country: name(&at.country), state: name(&at.region), country_code: at.country, state_code: at.region }
    }

    fn loaded(&self) -> &Loaded {
        self.loaded.get_or_init(|| {
            read_reference(&self.path).unwrap_or_else(|e| {
                eprintln!("geo: boundary data unavailable: {e}");
                Loaded::default()
            })
        })
    }
}

fn read_reference(path: &Path) -> rusqlite::Result<Loaded> {
    let flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let conn = Connection::open_with_flags(path, flags)?;
    let geo = Arc::new(Geo::load(&conn, "main")?);
    let names = conn
        .prepare("SELECT code, name_en FROM region")?
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?;
    Ok(Loaded { geo, names })
}

/// 离线查坐标所在的国家和省州，供导卡和地点编辑使用。
/// Offline reverse geocode for card import and the place editor.
#[tauri::command]
pub async fn locate_point(lat: f64, lon: f64, state: State<'_, Arc<GeoState>>) -> Result<PointPlace, String> {
    let state = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || state.place(lat, lon)).await.map_err(|e| e.to_string())
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::Connection;
    use std::path::PathBuf;

    fn real_ref() -> Option<Connection> {
        let p = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources/species_ref.sqlite");
        if !p.is_file() {
            return None;
        }
        let uri = format!("file:{}?mode=ro&immutable=1", p.display());
        let flags = rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_URI;
        Connection::open_with_flags(uri, flags).ok()
    }

    fn real_geo() -> Option<Geo> {
        let conn = real_ref()?;
        Geo::load(&conn, "main").ok()
    }

    fn at(geo: &Geo, lat: f64, lon: f64) -> (Option<String>, Option<String>) {
        let l = geo.locate(lat, lon);
        (l.country, l.region)
    }

    fn s(v: &str) -> Option<String> {
        Some(v.to_string())
    }

    #[test]
    fn sydney() {
        let Some(geo) = real_geo() else { return };
        assert_eq!(at(&geo, -33.87, 151.21), (s("AU"), s("AU-NSW")));
    }

    #[test]
    fn beijing() {
        let Some(geo) = real_geo() else { return };
        assert_eq!(at(&geo, 39.90, 116.40), (s("CN"), s("CN-11")));
    }

    #[test]
    fn alice_springs() {
        let Some(geo) = real_geo() else { return };
        assert_eq!(at(&geo, -23.70, 133.88), (s("AU"), s("AU-NT")));
    }

    #[test]
    fn coastal_offshore() {
        // ~20 km off Sydney: outside every polygon, within the 370 km tolerance.
        let Some(geo) = real_geo() else { return };
        assert_eq!(at(&geo, -33.90, 151.40).0, s("AU"));
    }

    #[test]
    fn no_subnational_outside_cn_au_us() {
        // Tokyo: Japan has no subnational lists, so region stays None.
        let Some(geo) = real_geo() else { return };
        assert_eq!(at(&geo, 35.68, 139.69), (s("JP"), None));
    }

    #[test]
    fn mid_pacific() {
        let Some(geo) = real_geo() else { return };
        assert_eq!(geo.locate(0.0, -150.0), Located::default());
    }

    #[test]
    fn invalid_inputs() {
        let Some(geo) = real_geo() else { return };
        assert_eq!(geo.locate(f64::NAN, 0.0), Located::default());
        assert_eq!(geo.locate(0.0, f64::INFINITY), Located::default());
        assert_eq!(geo.locate(95.0, 0.0), Located::default());
        assert_eq!(geo.locate(0.0, 181.0), Located::default());
    }

    #[test]
    fn empty_geo_locates_nothing() {
        assert_eq!(Geo::empty().locate(-33.87, 151.21), Located::default());
    }

    /// Square ring in ×100 coordinates as raw little-endian i32 (lon, lat) pairs.
    fn square(lon0: i32, lat0: i32, lon1: i32, lat1: i32) -> Vec<u8> {
        let pts = [(lon0, lat0), (lon1, lat0), (lon1, lat1), (lon0, lat1)];
        let mut out = Vec::new();
        for (x, y) in pts {
            out.extend_from_slice(&x.to_le_bytes());
            out.extend_from_slice(&y.to_le_bytes());
        }
        out
    }

    fn synthetic() -> Geo {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE boundary(region TEXT NOT NULL, level INTEGER NOT NULL, ring_id INTEGER NOT NULL, is_hole INTEGER NOT NULL,
                 min_lat REAL, max_lat REAL, min_lon REAL, max_lon REAL, area REAL NOT NULL, coords BLOB NOT NULL);
             CREATE TABLE region(code TEXT PRIMARY KEY, parent TEXT, name_en TEXT NOT NULL, name_zh TEXT NOT NULL);
             INSERT INTO region VALUES ('AU', NULL, 'A', 'A'), ('AU-X', 'AU', 'X', 'X'), ('ZZ', NULL, 'Z', 'Z');",
        )
        .unwrap();
        let ins = |region: &str, level: i64, ring: i64, hole: i64, b: (f64, f64, f64, f64), coords: Vec<u8>| {
            let area = (b.1 - b.0) * (b.3 - b.2) * 10_000.0;
            conn.execute(
                "INSERT INTO boundary VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
                rusqlite::params![region, level, ring, hole, b.0, b.1, b.2, b.3, area, coords],
            )
            .unwrap();
        };
        // Country AU: lon 0..10, lat 0..10, with a hole lon 4..6, lat 4..6.
        ins("AU", 0, 0, 0, (0.0, 10.0, 0.0, 10.0), square(0, 0, 1000, 1000));
        ins("AU", 0, 1, 1, (4.0, 6.0, 4.0, 6.0), square(400, 400, 600, 600));
        // Country ZZ: small square inside the hole (an enclave), lon 4.5..5.5.
        ins("ZZ", 0, 0, 0, (4.5, 5.5, 4.5, 5.5), square(450, 450, 550, 550));
        // State AU-X covers the west half of AU.
        ins("AU-X", 1, 0, 0, (0.0, 10.0, 0.0, 5.0), square(0, 0, 500, 1000));
        // A corrupt ring (odd byte count) must be ignored, not panic.
        ins("AU", 0, 2, 0, (0.0, 1.0, 0.0, 1.0), vec![1, 2, 3]);
        Geo::load(&conn, "main").unwrap()
    }

    #[test]
    fn synthetic_country_and_state() {
        let g = synthetic();
        assert_eq!(at(&g, 2.0, 2.0), (s("AU"), s("AU-X")));
        assert_eq!(at(&g, 2.0, 8.0), (s("AU"), s("AU-X"))); // east half: nearest state within tolerance
    }

    #[test]
    fn hole_excludes_region() {
        let g = synthetic();
        // In AU's hole, east of state AU-X and outside the ZZ enclave: AU's outer ring is
        // cancelled by the hole and no state contains the point, so the nearest outer ring
        // within tolerance wins (ZZ ~0.3° away; AU's outer edge ~4.2°, beyond 370 km).
        assert_eq!(at(&g, 4.2, 5.8).0, s("ZZ"));
        // In the hole but inside state AU-X: level-1 containment gives AU via the parent,
        // matching the Swift lookup order.
        assert_eq!(at(&g, 4.2, 4.2), (s("AU"), s("AU-X")));
        // Inside the enclave: ZZ by containment.
        assert_eq!(at(&g, 5.0, 5.0).0, s("ZZ"));
    }

    #[test]
    fn null_bbox_row_fails_load() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE boundary(region TEXT NOT NULL, level INTEGER NOT NULL, ring_id INTEGER NOT NULL, is_hole INTEGER NOT NULL,
                 min_lat REAL, max_lat REAL, min_lon REAL, max_lon REAL, area REAL NOT NULL, coords BLOB NOT NULL);
             CREATE TABLE region(code TEXT PRIMARY KEY, parent TEXT, name_en TEXT NOT NULL, name_zh TEXT NOT NULL);
             INSERT INTO boundary VALUES ('X', 0, 0, 0, NULL, 1, 0, 1, 1, x'00');",
        )
        .unwrap();
        assert!(Geo::load(&conn, "main").is_err());
    }

    #[test]
    fn smallest_containing_ring_wins() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE boundary(region TEXT NOT NULL, level INTEGER NOT NULL, ring_id INTEGER NOT NULL, is_hole INTEGER NOT NULL,
                 min_lat REAL, max_lat REAL, min_lon REAL, max_lon REAL, area REAL NOT NULL, coords BLOB NOT NULL);
             CREATE TABLE region(code TEXT PRIMARY KEY, parent TEXT, name_en TEXT NOT NULL, name_zh TEXT NOT NULL);",
        )
        .unwrap();
        conn.execute(
            "INSERT INTO boundary VALUES ('BIG', 0, 0, 0, 0, 10, 0, 10, 1000000, ?1)",
            [square(0, 0, 1000, 1000)],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO boundary VALUES ('SMALL', 0, 0, 0, 2, 3, 2, 3, 10000, ?1)",
            [square(200, 200, 300, 300)],
        )
        .unwrap();
        let g = Geo::load(&conn, "main").unwrap();
        assert_eq!(at(&g, 2.5, 2.5).0, s("SMALL"));
        assert_eq!(at(&g, 8.0, 8.0).0, s("BIG"));
    }

    #[test]
    fn perf_10k_points() {
        let Some(geo) = real_geo() else { return };
        let start = std::time::Instant::now();
        let mut seed: u64 = 42;
        for _ in 0..10_000 {
            seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            let lat = ((seed >> 33) % 18_000) as f64 / 100.0 - 90.0;
            let lon = ((seed >> 13) % 36_000) as f64 / 100.0 - 180.0;
            let _ = geo.locate(lat, lon);
        }
        let ms = start.elapsed().as_millis();
        // Release target is < 1 s; debug builds get 20× slack.
        let limit = if cfg!(debug_assertions) { 20_000 } else { 1_000 };
        assert!(ms < limit, "10k locates took {ms} ms");
    }

    /// A reference file holding only the geography tables, with a square around Sydney.
    fn geography_only(dir: &std::path::Path) -> PathBuf {
        let path = dir.join("geo.sqlite");
        let conn = Connection::open(&path).unwrap();
        conn.execute_batch(
            "CREATE TABLE region(code TEXT PRIMARY KEY, parent TEXT, name_en TEXT NOT NULL, name_zh TEXT NOT NULL);
             CREATE TABLE boundary(region TEXT NOT NULL, level INTEGER NOT NULL, ring_id INTEGER NOT NULL, is_hole INTEGER NOT NULL,
                min_lat REAL, max_lat REAL, min_lon REAL, max_lon REAL, area REAL NOT NULL, coords BLOB NOT NULL);
             CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT);
             INSERT INTO region VALUES ('AU', NULL, 'Australia', '澳大利亚'), ('AU-NSW', 'AU', 'New South Wales', '新南威尔士州');",
        )
        .unwrap();
        let ring: Vec<u8> = [(15000, -3500), (15200, -3500), (15200, -3300), (15000, -3300), (15000, -3500)]
            .iter()
            .flat_map(|&(lon, lat): &(i32, i32)| [lon.to_le_bytes(), lat.to_le_bytes()].concat())
            .collect();
        for (region, level) in [("AU", 0), ("AU-NSW", 1)] {
            conn.execute(
                "INSERT INTO boundary VALUES (?1, ?2, 0, 0, -35.0, -33.0, 150.0, 152.0, 4.0, ?3)",
                rusqlite::params![region, level, ring],
            )
            .unwrap();
        }
        path
    }

    /// 看图版的地理库查出的结果与鸟种库一致，且不含鸟种 / The viewer's database answers like
    /// the full one and holds no species.
    #[test]
    fn viewer_reference_gives_the_same_places() {
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources");
        let (full, viewer) = (GeoState::open(&dir.join("species_ref.sqlite")), GeoState::open(&dir.join("geo_ref.sqlite")));
        for (lat, lon) in [(-27.47, 153.02), (31.23, 121.47), (25.03, 121.56), (45.42, -75.7), (64.15, -21.94), (0.0, -140.0)] {
            let (a, b) = (full.place(lat, lon), viewer.place(lat, lon));
            assert_eq!((&a.country, &a.state, &a.country_code), (&b.country, &b.state, &b.country_code), "{lat},{lon}");
        }
        assert_eq!(viewer.place(-27.47, 153.02).country_code.as_deref(), Some("AU"));
        let conn = Connection::open_with_flags(dir.join("geo_ref.sqlite"), OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
        let tables: Vec<String> = conn
            .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap();
        assert_eq!(tables, ["boundary", "meta", "region"]);
    }

    #[test]
    fn locates_without_species_tables() {
        let t = crate::testutil::TempDir::new("geo-only");
        let state = GeoState::open(&geography_only(t.path()));
        let p = state.place(-33.87, 151.21);
        assert_eq!(p.state_code.as_deref(), Some("AU-NSW"));
        assert_eq!(p.country_code.as_deref(), Some("AU"));
        assert_eq!(p.country.as_deref(), Some("Australia"));
        assert_eq!(p.state.as_deref(), Some("New South Wales"));
        assert_eq!(state.place(f64::NAN, 0.0), PointPlace::default());
    }

    #[test]
    fn missing_database_gives_empty_place() {
        let t = crate::testutil::TempDir::new("geo-missing");
        let missing = t.path().join("none.sqlite");
        assert_eq!(GeoState::open(&missing).place(-33.87, 151.21), PointPlace::default());
        assert!(!missing.exists(), "looking a place up must not create the file");
    }
}
