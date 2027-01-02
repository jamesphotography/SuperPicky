//! `birdthumb://` protocol backend for Bird Portfolio & Atlas.
//!
//! URL formats:
//! - `birdthumb://localhost/a-<artwork_id>-<s|m|l>`: finished artwork thumbnail
//!   (`s` = 480px cached on disk for offline browsing; `m`/`l` = 800/2048px on demand).
//! - `birdthumb://localhost/r-<record_id>-s`: 800px bird-cropped record thumbnail from `atlas_records/`.
//! - `birdthumb://localhost/src-<base64url_path>`: on-demand 480px preview for unarchived inbox files
//!   inside the 5-second ingest review modal.
//! - `birdthumb://localhost/bird-<base64url_path>`: 800px crop around the bird of a culled photo,
//!   for the batch record list.
//! - `birdthumb://localhost/best/<base64url_path>/<base64url "bbox|head|ratio">`: the bird, cropped to
//!   a ratio, for the page of a species, cached on disk so that it still shows when the drive is away.
//! - `birdthumb://localhost/full-<base64url_path>`: the whole photo at 2048px.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex};

use base64::Engine as _;
use tauri::UriSchemeResponder;
use tauri::http::{Request, Response, StatusCode, header};

use crate::diskcache::{DiskCache, IndexDb};
use crate::superpicky::BirdHint;

use super::db::{AtlasDb, load_config};

const SMALL_EDGE: u32 = 480;
const MEDIUM_EDGE: u32 = 800;
const LARGE_EDGE: u32 = 2048;
const CACHE_CAP: u64 = 2 << 30;
/// 一屏瀑布流有二十来张，每张约 45 毫秒 / A screen of the waterfall is about twenty crops of 45 ms each.
const MAX_WORKERS: usize = 8;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Size {
    S,
    M,
    L,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Target {
    Artwork(i64, Size),
    Record(i64),
    SourceFile(String),
    SourceBird(String),
    /// 路径，和总库里记的鸟框、头部位置 / Path, and the bird's box and head as the library has them.
    Best(String, String),
    Whole(String),
}

/// 地址和请求头里的文件路径 / A file path as carried in URLs and headers.
pub fn decode_path(b64: &str) -> Option<String> {
    let bytes = base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(b64).ok()?;
    String::from_utf8(bytes).ok().filter(|s| !s.is_empty())
}

pub fn parse_url(path: &str) -> Option<Target> {
    let clean = path.split(['?', '#']).next().unwrap_or("").trim_start_matches('/');
    if let Some(b64) = clean.strip_prefix("src-") {
        return decode_path(b64).map(Target::SourceFile);
    }
    if let Some(b64) = clean.strip_prefix("bird-") {
        return decode_path(b64).map(Target::SourceBird);
    }
    if let Some((path, place)) = clean.strip_prefix("best/").and_then(|r| r.split_once('/')) {
        return Some(Target::Best(decode_path(path)?, decode_path(place)?));
    }
    if let Some(b64) = clean.strip_prefix("full-") {
        return decode_path(b64).map(Target::Whole);
    }
    let parts: Vec<&str> = clean.split('-').collect();
    match parts.as_slice() {
        ["a", id, sz] => {
            let id = id.parse::<i64>().ok()?;
            let size = match *sz {
                "s" => Size::S,
                "m" => Size::M,
                "l" => Size::L,
                _ => return None,
            };
            Some(Target::Artwork(id, size))
        }
        ["r", id, "s" | "m" | "l"] => Some(Target::Record(id.parse::<i64>().ok()?)),
        _ => None,
    }
}

struct Job {
    target: Target,
    responder: UriSchemeResponder,
}

pub struct AtlasThumbs {
    db: Arc<AtlasDb>,
    disk: DiskCache,
    stack: Mutex<Vec<Job>>,
    ready: Condvar,
    workers: AtomicUsize,
}

impl AtlasThumbs {
    pub fn new(cache_dir: PathBuf, db: Arc<AtlasDb>) -> Arc<AtlasThumbs> {
        let _ = std::fs::create_dir_all(&cache_dir);
        let index: Arc<dyn IndexDb> = Arc::clone(&db) as Arc<dyn IndexDb>;
        let me = Arc::new(AtlasThumbs {
            disk: DiskCache::new(index, "atlas_thumb_cache", "cache_key", cache_dir, CACHE_CAP),
            db,
            stack: Mutex::new(Vec::new()),
            ready: Condvar::new(),
            workers: AtomicUsize::new(0),
        });
        let workers = std::thread::available_parallelism().map_or(3, |n| n.get() / 2).clamp(3, MAX_WORKERS);
        for i in 0..workers {
            let w = Arc::clone(&me);
            match std::thread::Builder::new().name(format!("atlasthumb-{i}")).spawn(move || w.worker()) {
                Ok(_) => {
                    me.workers.fetch_add(1, Ordering::Relaxed);
                }
                Err(e) => eprintln!("atlasthumb: cannot start worker {i}: {e}"),
            }
        }
        me
    }

    pub fn handle(&self, req: Request<Vec<u8>>, responder: UriSchemeResponder) {
        match parse_url(req.uri().path()) {
            Some(_) if self.workers.load(Ordering::Relaxed) == 0 => {
                responder.respond(status(StatusCode::SERVICE_UNAVAILABLE))
            }
            Some(target) => {
                self.stack.lock().unwrap_or_else(|e| e.into_inner()).push(Job { target, responder });
                self.ready.notify_one();
            }
            None => responder.respond(status(StatusCode::BAD_REQUEST)),
        }
    }

    pub fn clear_cache(&self) -> Result<u64, String> {
        self.disk.clear().map_err(|e| e.to_string())
    }

    fn worker(&self) {
        loop {
            let job = {
                let mut stack = self.stack.lock().unwrap_or_else(|e| e.into_inner());
                loop {
                    if let Some(j) = stack.pop() {
                        break j;
                    }
                    stack = self.ready.wait(stack).unwrap_or_else(|e| e.into_inner());
                }
            };
            let resp = match std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| self.serve(&job.target))) {
                Ok(Some((bytes, long_lived))) => jpeg_resp(bytes, long_lived),
                _ => status(StatusCode::NOT_FOUND),
            };
            job.responder.respond(resp);
        }
    }

    fn serve(&self, target: &Target) -> Option<(Vec<u8>, bool)> {
        match target {
            Target::Artwork(id, size) => self.serve_artwork(*id, *size),
            Target::Record(id) => self.serve_record(*id),
            Target::SourceFile(p) => {
                let path = Path::new(p);
                let bytes = crate::thumbs::make_sized(path, SMALL_EDGE, None)?;
                Some((bytes, false))
            }
            Target::SourceBird(p) => {
                let path = Path::new(p);
                let bytes = super::record_import::culled_record(path)
                    .and_then(|r| crate::thumbs::crop_to_bird(path, None, &r.bird?, MEDIUM_EDGE, 84))
                    .or_else(|| crate::thumbs::make_sized(path, MEDIUM_EDGE, None))?;
                Some((bytes, false))
            }
            Target::Best(p, place) => self.serve_best(p, place),
            Target::Whole(p) => Some((crate::thumbs::make_sized(Path::new(p), LARGE_EDGE, None)?, false)),
        }
    }

    fn serve_best(&self, photo: &str, place: &str) -> Option<(Vec<u8>, bool)> {
        let key = best_key(photo, place);
        if let Some(hit) = self.disk.get(&key) {
            self.disk.flush();
            return Some((hit, true));
        }
        let path = Path::new(photo);
        let mut parts = place.split('|');
        let (bbox, head) = (parts.next().unwrap_or(""), parts.next().unwrap_or(""));
        let ratio = parts.next().and_then(|r| r.parse::<f64>().ok()).filter(|r| (0.5..=2.0).contains(r));
        // 旧的选片结果没有鸟框，显示整张 / Older culls have no box: the whole photo.
        let bytes = crate::bird_crop::parse_bbox(bbox)
            .and_then(|bird| {
                let hint = BirdHint::Box { bird, head: crate::bird_crop::parse_head(head) };
                crate::thumbs::crop_to_bird_shaped(path, None, &hint, MEDIUM_EDGE, 84, ratio)
            })
            .or_else(|| crate::thumbs::make_sized(path, MEDIUM_EDGE, None))?;
        let stored = self.disk.put(&key, &bytes);
        Some((bytes, stored))
    }

    fn serve_artwork(&self, id: i64, size: Size) -> Option<(Vec<u8>, bool)> {
        let (cache_key, abs_path) = {
            let conn = self.db.lock();
            let cfg = load_config(&conn);
            let (hash, rel): (String, String) = conn
                .query_row("SELECT content_hash, file_rel FROM artwork WHERE id = ?1", [id], |r| {
                    Ok((r.get(0)?, r.get(1)?))
                })
                .ok()?;
            let abs = cfg
                .archive_root
                .as_deref()
                .map(|root| Path::new(root).join(rel.replace('/', std::path::MAIN_SEPARATOR_STR)))
                .filter(|p| p.is_file());
            (format!("art-{hash}"), abs)
        };

        if size == Size::S
            && let Some(hit) = self.disk.get(&cache_key)
        {
            self.disk.flush();
            return Some((hit, true));
        }

        let path = abs_path?;
        let edge = match size {
            Size::S => SMALL_EDGE,
            Size::M => MEDIUM_EDGE,
            Size::L => LARGE_EDGE,
        };
        let bytes = crate::thumbs::make_sized(&path, edge, None)?;
        if size == Size::S {
            let stored = self.disk.put(&cache_key, &bytes);
            return Some((bytes, stored));
        }
        Some((bytes, false))
    }

    fn serve_record(&self, id: i64) -> Option<(Vec<u8>, bool)> {
        let rel: String = {
            let conn = self.db.lock();
            conn.query_row("SELECT thumb_rel FROM field_record WHERE id = ?1", [id], |r| r.get(0)).ok()?
        };
        let bytes = std::fs::read(self.db.records_dir.join(rel)).ok()?;
        Some((bytes, true))
    }
}

/// 照片内容不会变，认路径和鸟框就够；开头的数字是裁剪规则的版本，规则变了要加一。
/// A photo's picture never changes, so its path and box will do. Raise the number with the crop rule.
fn best_key(photo: &str, place: &str) -> String {
    let hash = format!("2|{photo}|{place}")
        .bytes()
        .fold(0xcbf2_9ce4_8422_2325_u64, |h, b| (h ^ u64::from(b)).wrapping_mul(0x100_0000_01b3));
    format!("best-{hash:016x}")
}

fn jpeg_resp(bytes: Vec<u8>, long_lived: bool) -> Response<Vec<u8>> {
    let mut b = Response::builder()
        .header(header::CONTENT_TYPE, "image/jpeg")
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*");
    if long_lived {
        b = b.header(header::CACHE_CONTROL, "max-age=31536000");
    }
    b.body(bytes).unwrap()
}

fn status(code: StatusCode) -> Response<Vec<u8>> {
    Response::builder()
        .status(code)
        .header(header::CACHE_CONTROL, "no-store")
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .body(Vec::new())
        .unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_atlas_and_source_urls() {
        assert_eq!(parse_url("/a-42-s"), Some(Target::Artwork(42, Size::S)));
        assert_eq!(parse_url("a-7-l?v=1"), Some(Target::Artwork(7, Size::L)));
        assert_eq!(parse_url("/r-9-s"), Some(Target::Record(9)));
        let enc = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode("/tmp/鸟.jpg");
        assert_eq!(parse_url(&format!("/src-{enc}")), Some(Target::SourceFile("/tmp/鸟.jpg".into())));
        assert_eq!(parse_url(&format!("/bird-{enc}")), Some(Target::SourceBird("/tmp/鸟.jpg".into())));
        assert_eq!(parse_url(&format!("/full-{enc}")), Some(Target::Whole("/tmp/鸟.jpg".into())));
        let place = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode("0.1,0.2,0.3,0.4|0.2,0.3");
        let best = Target::Best("/tmp/鸟.jpg".into(), "0.1,0.2,0.3,0.4|0.2,0.3".into());
        assert_eq!(parse_url(&format!("/best/{enc}/{place}")), Some(best));
        assert_eq!(parse_url(&format!("/best/{enc}")), None);
        assert_ne!(best_key("/a.NEF", "1|2"), best_key("/a.NEF", "1|3"));
        assert_eq!(parse_url("/bad"), None);
    }
}
