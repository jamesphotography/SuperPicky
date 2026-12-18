//! Single-job panorama runner: busy lock, cancel flag, and the latest preview JPEG
//! that the `pano://` protocol serves.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use serde::Serialize;

use crate::pano::pipeline::{self, Outcome};
use crate::pano::pto::Layout;

/// What `pano_run` returns to the front end.
#[derive(Serialize, Clone, Debug)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum RunOutcome {
    Preview { url: String, layout: &'static str, crop: [f32; 4] },
    Saved { path: String },
}

pub fn layout_name(l: Layout) -> &'static str {
    match l {
        Layout::Horizontal => "horizontal",
        Layout::Vertical => "vertical",
        Layout::MultiRow => "multiRow",
        Layout::Sphere360 => "sphere360",
    }
}

/// At least two entries, none of them a video.
pub fn validate_selection(paths: &[PathBuf]) -> Result<(), String> {
    if paths.len() < 2 {
        return Err("pano.error.needTwo".to_string());
    }
    if paths.iter().any(|p| crate::scanner::is_video_path(p)) {
        return Err("pano.error.video".to_string());
    }
    Ok(())
}

/// Map pipeline error text to an i18n key where we can tell, else keep the raw text.
pub fn classify_error(msg: &str) -> String {
    if msg == pipeline::CANCELLED {
        "pano.error.cancelled".to_string()
    } else if msg.contains("excessive image overlap") {
        "pano.error.overlap".to_string()
    } else if msg.starts_with("no matching features found") {
        "pano.error.noMatch".to_string()
    } else {
        msg.to_string()
    }
}

pub struct PanoRunner {
    busy: AtomicBool,
    cancel: AtomicBool,
    next_id: AtomicU64,
    preview: Mutex<Option<(u64, Arc<Vec<u8>>)>>,
}

impl Default for PanoRunner {
    fn default() -> Self {
        Self::new()
    }
}

struct BusyGuard<'a>(&'a PanoRunner);

impl Drop for BusyGuard<'_> {
    fn drop(&mut self) {
        self.0.busy.store(false, Ordering::Release);
    }
}

impl PanoRunner {
    pub fn new() -> Self {
        Self {
            busy: AtomicBool::new(false),
            cancel: AtomicBool::new(false),
            next_id: AtomicU64::new(1),
            preview: Mutex::new(None),
        }
    }

    pub fn cancel(&self) -> bool {
        if self.busy.load(Ordering::Acquire) {
            self.cancel.store(true, Ordering::Release);
            true
        } else {
            false
        }
    }

    pub fn cancel_on_exit(&self) {
        self.cancel.store(true, Ordering::Release);
    }

    /// Run one job; a second call while one runs fails with `pano.error.busy`.
    pub fn run_job<F>(&self, job: F) -> Result<RunOutcome, String>
    where
        F: FnOnce(&AtomicBool) -> Result<Outcome, String>,
    {
        if self.busy.swap(true, Ordering::AcqRel) {
            return Err("pano.error.busy".to_string());
        }
        let _busy = BusyGuard(self);
        self.cancel.store(false, Ordering::Release);
        let outcome = job(&self.cancel).map_err(|e| classify_error(&e))?;
        Ok(match outcome {
            Outcome::Preview { jpeg, layout, crop } => {
                let id = self.next_id.fetch_add(1, Ordering::Relaxed);
                if let Ok(mut g) = self.preview.lock() {
                    *g = Some((id, Arc::new(jpeg)));
                }
                RunOutcome::Preview {
                    url: format!("pano://localhost/{id}"),
                    layout: layout_name(layout),
                    crop: [crop.0, crop.1, crop.2, crop.3],
                }
            }
            Outcome::Saved { path } => RunOutcome::Saved { path: path.to_string_lossy().into_owned() },
        })
    }

    /// JPEG of preview `id` when it is still the latest one.
    pub fn preview_jpeg(&self, id: u64) -> Option<Arc<Vec<u8>>> {
        let g = self.preview.lock().ok()?;
        match g.as_ref() {
            Some((i, b)) if *i == id => Some(Arc::clone(b)),
            _ => None,
        }
    }

    /// `pano://localhost/<run_id>` request handler.
    pub fn handle(&self, request: tauri::http::Request<Vec<u8>>) -> tauri::http::Response<Vec<u8>> {
        use tauri::http::{Response, StatusCode, header};
        let id = request.uri().path().trim_start_matches('/').parse::<u64>().ok();
        match id.and_then(|i| self.preview_jpeg(i)) {
            Some(b) => Response::builder()
                .header(header::CONTENT_TYPE, "image/jpeg")
                .header(header::CACHE_CONTROL, "no-store")
                .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
                .body(b.as_ref().clone())
                .unwrap(),
            None => Response::builder()
                .status(StatusCode::NOT_FOUND)
                .header(header::CACHE_CONTROL, "no-store")
                .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
                .body(Vec::new())
                .unwrap(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn run_rejects_fewer_than_two_or_video() {
        let a = PathBuf::from("/x/a.nef");
        let b = PathBuf::from("/x/b.nef");
        assert!(validate_selection(std::slice::from_ref(&a)).is_err());
        assert!(validate_selection(&[]).is_err());
        assert!(validate_selection(&[a.clone(), PathBuf::from("/x/c.mp4")]).is_err());
        assert!(validate_selection(&[a, b]).is_ok());
    }

    #[test]
    fn classify_error_maps_known_messages() {
        assert_eq!(classify_error(pipeline::CANCELLED), "pano.error.cancelled");
        assert_eq!(classify_error("enblend: excessive image overlap detected"), "pano.error.overlap");
        assert_eq!(classify_error("no matching features found between frames"), "pano.error.noMatch");
        assert_eq!(classify_error("boom"), "boom");
    }

    #[test]
    fn second_run_while_busy_errors() {
        let r = PanoRunner::new();
        let out = r.run_job(|_| {
            assert!(r.cancel());
            let inner = r.run_job(|_| Err("x".into()));
            assert_eq!(inner.unwrap_err(), "pano.error.busy");
            Ok(Outcome::Saved { path: PathBuf::from("/o.dng") })
        });
        assert!(matches!(out, Ok(RunOutcome::Saved { .. })));
        assert!(!r.cancel(), "idle runner has nothing to cancel");
        assert!(r.run_job(|_| Err(pipeline::CANCELLED.into())).is_err());
    }

    #[test]
    fn preview_served_only_for_latest_id() {
        let r = PanoRunner::new();
        let o = r
            .run_job(|_| Ok(Outcome::Preview { jpeg: vec![1, 2], layout: Layout::MultiRow, crop: (0.0, 0.1, 0.8, 0.9) }))
            .unwrap();
        let RunOutcome::Preview { url, layout, .. } = o else { panic!() };
        assert_eq!(layout, "multiRow");
        assert_eq!(url, "pano://localhost/1");
        assert!(r.preview_jpeg(1).is_some());
        assert!(r.preview_jpeg(2).is_none());
    }
}
