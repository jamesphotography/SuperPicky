//! Manual Q-ReAlign runner talking to local oMLX over HTTP.
//!
//! Enforces single active job, unloads conflicting resident models on request,
//! extracts 1024px JPEG previews via `bv-preview` on a prefetch thread, scores
//! IQA + IAA sequentially (leveraging oMLX vision prefix cache), persists each
//! photo immediately to `.birdsville/aesthetics.db`, and always unloads the
//! model when the run finishes, is cancelled, or errors.

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, mpsc};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use reqwest::blocking::Client;
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::aesthetics::{
    AestheticsRecord, DEFAULT_MODEL_ID, PROMPT_VER, ScoreWrite, content_hash,
    db_path_for, open_or_init_db, read_existing_hashes, update_filename, upsert_score, write_meta,
};
use crate::scanner;

pub const DEFAULT_BASE_URL: &str = "http://127.0.0.1:18432";

const MAX_SIDE: u32 = 1024;
const JPEG_QUALITY: i32 = 95;
const MIN_EMBEDDED_LONG_EDGE: u32 = 512;
const LEVELS: [&str; 5] = ["excellent", "good", "fair", "poor", "bad"];
const WEIGHTS: [f64; 5] = [1.0, 0.75, 0.5, 0.25, 0.0];

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct AestheticsConfig {
    pub base_url: String,
    pub model_id: String,
}

pub fn default_config() -> AestheticsConfig {
    AestheticsConfig {
        base_url: DEFAULT_BASE_URL.to_string(),
        model_id: DEFAULT_MODEL_ID.to_string(),
    }
}

pub fn resolve_config(cfg: Option<AestheticsConfig>) -> AestheticsConfig {
    let def = default_config();
    match cfg {
        Some(c) => {
            let base = c.base_url.trim().trim_end_matches('/').to_string();
            let model = c.model_id.trim().to_string();
            AestheticsConfig {
                base_url: if base.is_empty() { def.base_url } else { base },
                model_id: if model.is_empty() { def.model_id } else { model },
            }
        }
        None => def,
    }
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct AestheticsRunOptions {
    #[serde(default)]
    pub recursive: bool,
    #[serde(default)]
    pub force: bool,
    #[serde(default)]
    pub unload_other_models: bool,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct LoadedModelInfo {
    pub id: String,
    pub memory_gb: f64,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct AestheticsProbeResult {
    pub ok: bool,
    pub error: Option<String>,
    pub model_available: bool,
    pub model_loaded: bool,
    pub other_loaded_models: Vec<LoadedModelInfo>,
    pub folder_count: usize,
    pub total_images: usize,
    pub already_scored: usize,
    pub pending_count: usize,
    pub estimated_seconds: u64,
}

#[derive(Serialize, Clone, Debug)]
#[serde(tag = "event", rename_all = "snake_case")]
pub enum AestheticsEvent {
    Start {
        total: usize,
        skipped: usize,
        folders: usize,
    },
    Stage {
        stage: String,
        message: String,
    },
    ItemDone {
        rel: String,
        record: AestheticsRecord,
    },
    Progress {
        done: usize,
        total: usize,
        skipped: usize,
        failed: usize,
        current_file: String,
        eta_seconds: u64,
    },
    Error {
        file: String,
        message: String,
    },
    Done {
        status: String,
        scored: usize,
        skipped: usize,
        failed: usize,
        unloaded: bool,
        error: Option<String>,
    },
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct AestheticsRunOutcome {
    pub status: String,
    pub scored: usize,
    pub skipped: usize,
    pub failed: usize,
    pub unloaded: bool,
    pub error: Option<String>,
}

pub struct AestheticsRunner {
    busy: AtomicBool,
    cancel: Arc<AtomicBool>,
    active_dir: Mutex<Option<PathBuf>>,
}

impl Default for AestheticsRunner {
    fn default() -> Self {
        Self::new()
    }
}

struct BusyGuard<'a>(&'a AestheticsRunner);

impl Drop for BusyGuard<'_> {
    fn drop(&mut self) {
        if let Ok(mut guard) = self.0.active_dir.lock() {
            *guard = None;
        }
        self.0.busy.store(false, Ordering::Release);
    }
}

struct UnloadGuard<'a> {
    client: &'a Client,
    base_url: String,
    model_id: String,
    armed: bool,
    unloaded: bool,
}

impl<'a> UnloadGuard<'a> {
    fn new(client: &'a Client, base_url: &str, model_id: &str) -> Self {
        Self {
            client,
            base_url: base_url.to_string(),
            model_id: model_id.to_string(),
            armed: true,
            unloaded: false,
        }
    }

    fn unload_now(&mut self) -> bool {
        if !self.armed || self.unloaded {
            return self.unloaded;
        }
        self.armed = false;
        self.unloaded = unload_model(self.client, &self.base_url, &self.model_id).is_ok();
        self.unloaded
    }
}

impl Drop for UnloadGuard<'_> {
    fn drop(&mut self) {
        if self.armed && !self.unloaded {
            let _ = unload_model(self.client, &self.base_url, &self.model_id);
        }
    }
}

impl AestheticsRunner {
    pub fn new() -> Self {
        Self {
            busy: AtomicBool::new(false),
            cancel: Arc::new(AtomicBool::new(false)),
            active_dir: Mutex::new(None),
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

    #[allow(dead_code)]
    pub fn active_dir(&self) -> Option<PathBuf> {
        self.active_dir.lock().ok().and_then(|g| g.clone())
    }

    pub fn run<F>(
        &self,
        cfg: &AestheticsConfig,
        dir: &Path,
        options: &AestheticsRunOptions,
        mut emit: F,
    ) -> Result<AestheticsRunOutcome, String>
    where
        F: FnMut(AestheticsEvent),
    {
        if !dir.is_dir() {
            return Err(format!("folder does not exist: {}", dir.display()));
        }
        if self
            .busy
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .is_err()
        {
            return Err("an aesthetics scoring job is already running".into());
        }
        let _busy = BusyGuard(self);
        self.cancel.store(false, Ordering::Release);
        if let Ok(mut g) = self.active_dir.lock() {
            *g = Some(dir.to_path_buf());
        }

        let by_dir = scan_images_by_dir(dir, options.recursive)?;
        let mut dir_conns: HashMap<PathBuf, Connection> = HashMap::new();
        let mut dir_totals: HashMap<PathBuf, DirProgress> = HashMap::new();
        let mut pending: Vec<PendingItem> = Vec::new();
        let mut skipped = 0usize;

        for (folder_dir, items) in &by_dir {
            let has_db = db_path_for(folder_dir).is_file();
            let mut existing = HashMap::new();
            if !options.force && has_db {
                let conn = open_or_init_db(folder_dir)?;
                existing = read_existing_hashes(&conn, &cfg.model_id, PROMPT_VER)?;
                dir_conns.insert(folder_dir.clone(), conn);
            }

            let mut dir_skipped = 0usize;
            for item in items {
                let (hash, size) = content_hash(&item.path)
                    .map_err(|e| format!("hash {}: {e}", item.path.display()))?;
                if !options.force && existing.contains_key(&hash) {
                    if existing.get(&hash).map(String::as_str) != Some(item.filename.as_str())
                        && let Some(conn) = dir_conns.get(folder_dir)
                    {
                        let _ = update_filename(
                            conn,
                            &hash,
                            &cfg.model_id,
                            PROMPT_VER,
                            &item.filename,
                        );
                    }
                    skipped += 1;
                    dir_skipped += 1;
                } else {
                    pending.push(PendingItem {
                        dir: folder_dir.clone(),
                        rel: item.rel.clone(),
                        path: item.path.clone(),
                        filename: item.filename.clone(),
                        content_hash: hash,
                        file_size: size,
                    });
                }
            }

            dir_totals.insert(
                folder_dir.clone(),
                DirProgress {
                    total: items.len(),
                    done: dir_skipped,
                    failed: 0,
                },
            );
        }

        let folder_count = by_dir.len();
        if pending.is_empty() {
            let now = unix_now();
            for (folder_dir, dp) in &dir_totals {
                let conn = match dir_conns.get(folder_dir) {
                    Some(c) => c,
                    None => {
                        let c = open_or_init_db(folder_dir)?;
                        dir_conns.insert(folder_dir.clone(), c);
                        dir_conns.get(folder_dir).unwrap()
                    }
                };
                write_meta(conn, &cfg.model_id, "done", dp.done, dp.total, now)?;
            }
            emit(AestheticsEvent::Start {
                total: 0,
                skipped,
                folders: folder_count,
            });
            emit(AestheticsEvent::Done {
                status: "ok".into(),
                scored: 0,
                skipped,
                failed: 0,
                unloaded: false,
                error: None,
            });
            return Ok(AestheticsRunOutcome {
                status: "ok".into(),
                scored: 0,
                skipped,
                failed: 0,
                unloaded: false,
                error: None,
            });
        }

        let client = http_client()?;
        let status = fetch_models_status(&client, &cfg.base_url)?;
        let target = status.models.iter().find(|m| m.id == cfg.model_id);
        let Some(target) = target else {
            return Err(format!("model not found in oMLX: {}", cfg.model_id));
        };

        let others: Vec<String> = status
            .models
            .iter()
            .filter(|m| m.loaded && m.id != cfg.model_id)
            .map(|m| m.id.clone())
            .collect();
        if !others.is_empty() && !options.unload_other_models {
            return Err(format!("other_models_loaded: {}", others.join(", ")));
        }

        for other in &others {
            emit(AestheticsEvent::Stage {
                stage: "unloading_other".into(),
                message: other.clone(),
            });
            unload_model(&client, &cfg.base_url, other)?;
        }

        if !target.loaded {
            emit(AestheticsEvent::Stage {
                stage: "loading_model".into(),
                message: cfg.model_id.clone(),
            });
            load_model(&client, &cfg.base_url, &cfg.model_id)?;
        }

        let mut unload_guard = UnloadGuard::new(&client, &cfg.base_url, &cfg.model_id);

        let total = pending.len();
        emit(AestheticsEvent::Start {
            total,
            skipped,
            folders: folder_count,
        });
        emit(AestheticsEvent::Stage {
            stage: "scoring".into(),
            message: cfg.model_id.clone(),
        });

        let mut scored = 0usize;
        let mut failed = 0usize;
        let mut last_err: Option<String> = None;
        let started_at = Instant::now();
        let cancel_flag = Arc::clone(&self.cancel);

        std::thread::scope(|scope| {
            let (tx, rx) = mpsc::sync_channel::<PrefetchResult>(2);
            let cancel_prefetch = Arc::clone(&cancel_flag);
            let pending_ref = &pending;

            scope.spawn(move || {
                for item in pending_ref {
                    if cancel_prefetch.load(Ordering::Acquire) {
                        break;
                    }
                    let extracted = extract_scoring_jpeg(&item.path).map(|jpeg| {
                        format!("data:image/jpeg;base64,{}", BASE64_STANDARD.encode(jpeg))
                    });
                    if tx.send(PrefetchResult { item, data_url: extracted }).is_err() {
                        break;
                    }
                }
            });

            for prefetched in rx {
                if cancel_flag.load(Ordering::Acquire) {
                    break;
                }
                let item = prefetched.item;
                let step_res: Result<AestheticsRecord, String> = match prefetched.data_url {
                    Ok(url) => score_image(&client, &cfg.base_url, &cfg.model_id, &url),
                    Err(e) => Err(e),
                };

                let conn = match dir_conns.entry(item.dir.clone()) {
                    std::collections::hash_map::Entry::Occupied(e) => e.into_mut(),
                    std::collections::hash_map::Entry::Vacant(e) => {
                        match open_or_init_db(&item.dir) {
                            Ok(c) => e.insert(c),
                            Err(err) => {
                                failed += 1;
                                last_err = Some(err.clone());
                                emit(AestheticsEvent::Error {
                                    file: item.rel.clone(),
                                    message: err,
                                });
                                continue;
                            }
                        }
                    }
                };

                let dp = dir_totals.get_mut(&item.dir).expect("dir registered");
                match step_res {
                    Ok(rec) => {
                        let sw = ScoreWrite {
                            content_hash: item.content_hash.clone(),
                            model_id: rec.model_id.clone(),
                            prompt_ver: rec.prompt_ver,
                            filename: item.filename.clone(),
                            file_size: item.file_size,
                            iaa_score: rec.iaa_score,
                            iqa_score: rec.iqa_score,
                            iaa_probs: rec.iaa_probs,
                            iqa_probs: rec.iqa_probs,
                            scored_at: rec.scored_at,
                        };
                        if let Err(err) = upsert_score(conn, &sw) {
                            failed += 1;
                            dp.failed += 1;
                            last_err = Some(err.clone());
                            emit(AestheticsEvent::Error {
                                file: item.rel.clone(),
                                message: err,
                            });
                        } else {
                            scored += 1;
                            dp.done += 1;
                            emit(AestheticsEvent::ItemDone {
                                rel: item.rel.clone(),
                                record: rec,
                            });
                        }
                    }
                    Err(err) => {
                        failed += 1;
                        dp.failed += 1;
                        last_err = Some(err.clone());
                        emit(AestheticsEvent::Error {
                            file: item.rel.clone(),
                            message: err,
                        });
                    }
                }

                let now = unix_now();
                if dp.done + dp.failed >= dp.total {
                    let st = if dp.failed == 0 { "done" } else { "partial" };
                    let _ = write_meta(conn, &cfg.model_id, st, dp.done, dp.total, now);
                } else {
                    let _ = write_meta(conn, &cfg.model_id, "partial", dp.done, dp.total, now);
                }

                let processed = scored + failed;
                let elapsed = started_at.elapsed().as_secs_f64();
                let eta_seconds = if processed > 0 && total > processed {
                    ((elapsed / processed as f64) * ((total - processed) as f64)).round() as u64
                } else {
                    0
                };
                emit(AestheticsEvent::Progress {
                    done: processed,
                    total,
                    skipped,
                    failed,
                    current_file: item.rel.clone(),
                    eta_seconds,
                });
            }
        });

        let cancelled = cancel_flag.load(Ordering::Acquire);
        let now = unix_now();
        for (folder_dir, dp) in &dir_totals {
            if let Some(conn) = dir_conns.get(folder_dir) {
                let st = if !cancelled && dp.failed == 0 && dp.done >= dp.total {
                    "done"
                } else {
                    "partial"
                };
                let _ = write_meta(conn, &cfg.model_id, st, dp.done, dp.total, now);
            }
        }

        emit(AestheticsEvent::Stage {
            stage: "unloading_model".into(),
            message: cfg.model_id.clone(),
        });
        let unloaded = unload_guard.unload_now();

        let status_str = if cancelled {
            "cancelled"
        } else if failed > 0 && scored == 0 {
            "error"
        } else if failed > 0 {
            "partial"
        } else {
            "ok"
        };

        let outcome = AestheticsRunOutcome {
            status: status_str.to_string(),
            scored,
            skipped,
            failed,
            unloaded,
            error: if status_str == "error" { last_err } else { None },
        };
        emit(AestheticsEvent::Done {
            status: outcome.status.clone(),
            scored: outcome.scored,
            skipped: outcome.skipped,
            failed: outcome.failed,
            unloaded: outcome.unloaded,
            error: outcome.error.clone(),
        });
        Ok(outcome)
    }
}

struct ImageItem {
    rel: String,
    path: PathBuf,
    filename: String,
}

struct PendingItem {
    dir: PathBuf,
    rel: String,
    path: PathBuf,
    filename: String,
    content_hash: String,
    file_size: u64,
}

struct PrefetchResult<'a> {
    item: &'a PendingItem,
    data_url: Result<String, String>,
}

struct DirProgress {
    total: usize,
    done: usize,
    failed: usize,
}

fn scan_images_by_dir(
    root: &Path,
    recursive: bool,
) -> Result<BTreeMap<PathBuf, Vec<ImageItem>>, String> {
    let listing = scanner::list(root, recursive, false, false).map_err(|e| e.to_string())?;
    let mut by_dir: BTreeMap<PathBuf, Vec<ImageItem>> = BTreeMap::new();
    for (entry, path) in listing.entries.into_iter().zip(listing.paths) {
        if entry.is_video {
            continue;
        }
        let Some(parent) = path.parent() else {
            continue;
        };
        let Some(filename) = path.file_name().map(|n| n.to_string_lossy().into_owned()) else {
            continue;
        };
        by_dir.entry(parent.to_path_buf()).or_default().push(ImageItem {
            rel: entry.rel,
            path,
            filename,
        });
    }
    Ok(by_dir)
}

pub fn probe(cfg: &AestheticsConfig, dir: &Path, recursive: bool) -> AestheticsProbeResult {
    let mut folder_count = 0usize;
    let mut total_images = 0usize;
    let mut already_scored = 0usize;

    if dir.is_dir()
        && let Ok(by_dir) = scan_images_by_dir(dir, recursive)
    {
        folder_count = by_dir.len();
        for (folder_dir, items) in by_dir {
            total_images += items.len();
            if db_path_for(&folder_dir).is_file()
                && let Ok(conn) = open_or_init_db(&folder_dir)
                && let Ok(existing) = read_existing_hashes(&conn, &cfg.model_id, PROMPT_VER)
            {
                for item in items {
                    if let Ok((h, _)) = content_hash(&item.path)
                        && existing.contains_key(&h)
                    {
                        already_scored += 1;
                    }
                }
            }
        }
    }

    let pending_count = total_images.saturating_sub(already_scored);
    let estimated_seconds = (pending_count as u64) * 23 / 10;

    let client = match http_client() {
        Ok(c) => c,
        Err(e) => {
            return AestheticsProbeResult {
                ok: false,
                error: Some(e),
                model_available: false,
                model_loaded: false,
                other_loaded_models: Vec::new(),
                folder_count,
                total_images,
                already_scored,
                pending_count,
                estimated_seconds,
            };
        }
    };

    match fetch_models_status(&client, &cfg.base_url) {
        Ok(st) => {
            let target = st.models.iter().find(|m| m.id == cfg.model_id);
            let other_loaded_models = st
                .models
                .iter()
                .filter(|m| m.loaded && m.id != cfg.model_id)
                .map(|m| LoadedModelInfo {
                    id: m.id.clone(),
                    memory_gb: ((m.actual_size.or(m.resident_estimated_size).unwrap_or(0) as f64)
                        / 1e9
                        * 10.0)
                        .round()
                        / 10.0,
                })
                .collect();
            AestheticsProbeResult {
                ok: true,
                error: None,
                model_available: target.is_some(),
                model_loaded: target.is_some_and(|m| m.loaded),
                other_loaded_models,
                folder_count,
                total_images,
                already_scored,
                pending_count,
                estimated_seconds,
            }
        }
        Err(e) => AestheticsProbeResult {
            ok: false,
            error: Some(e),
            model_available: false,
            model_loaded: false,
            other_loaded_models: Vec::new(),
            folder_count,
            total_images,
            already_scored,
            pending_count,
            estimated_seconds,
        },
    }
}

pub fn unload_configured_model(cfg: &AestheticsConfig) -> Result<(), String> {
    let client = http_client()?;
    unload_model(&client, &cfg.base_url, &cfg.model_id)
}

fn http_client() -> Result<Client, String> {
    Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(300))
        .build()
        .map_err(|e| format!("http client: {e}"))
}

#[derive(Deserialize)]
struct ModelsStatusWire {
    #[serde(default)]
    models: Vec<ModelEntryWire>,
}

#[derive(Deserialize)]
struct ModelEntryWire {
    id: String,
    #[serde(default)]
    loaded: bool,
    actual_size: Option<u64>,
    resident_estimated_size: Option<u64>,
}

fn fetch_models_status(client: &Client, base_url: &str) -> Result<ModelsStatusWire, String> {
    let url = format!("{base_url}/v1/models/status");
    let resp = client
        .get(&url)
        .send()
        .map_err(|e| format!("GET {url}: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("GET {url} -> HTTP {}", resp.status()));
    }
    resp.json::<ModelsStatusWire>()
        .map_err(|e| format!("parse {url}: {e}"))
}

fn unload_model(client: &Client, base_url: &str, model_id: &str) -> Result<(), String> {
    let url = format!("{base_url}/v1/models/{model_id}/unload");
    let resp = client
        .post(&url)
        .send()
        .map_err(|e| format!("POST {url}: {e}"))?;
    let status = resp.status();
    if status.is_success() || status.as_u16() == 400 {
        return Ok(());
    }
    let body = resp.text().unwrap_or_default();
    Err(format!("POST {url} -> HTTP {status}: {body}"))
}

fn load_model(client: &Client, base_url: &str, model_id: &str) -> Result<(), String> {
    let url = format!("{base_url}/v1/models/{model_id}/load");
    let resp = client
        .post(&url)
        .send()
        .map_err(|e| format!("POST {url}: {e}"))?;
    let status = resp.status();
    if !status.is_success() {
        let body = resp.text().unwrap_or_default();
        return Err(format!("POST {url} -> HTTP {status}: {body}"));
    }
    Ok(())
}

#[derive(Deserialize)]
struct ChatResponseWire {
    choices: Vec<ChatChoiceWire>,
}

#[derive(Deserialize)]
struct ChatChoiceWire {
    logprobs: Option<ChatLogprobsWire>,
}

#[derive(Deserialize)]
struct ChatLogprobsWire {
    content: Vec<ChatTokenLogprobWire>,
}

#[derive(Deserialize)]
pub struct TopLogprobWire {
    pub token: String,
    pub logprob: f64,
}

#[derive(Deserialize)]
struct ChatTokenLogprobWire {
    #[serde(default)]
    top_logprobs: Vec<TopLogprobWire>,
}

pub fn parse_level_logprobs(top: &[TopLogprobWire]) -> Result<([f64; 5], f64), String> {
    let mut best = [f64::NEG_INFINITY; 5];
    for item in top {
        let norm = item.token.trim().to_ascii_lowercase();
        if let Some(idx) = LEVELS.iter().position(|lvl| *lvl == norm)
            && item.logprob > best[idx]
        {
            best[idx] = item.logprob;
        }
    }
    let raw: [f64; 5] = std::array::from_fn(|i| {
        if best[i].is_finite() {
            best[i].exp()
        } else {
            0.0
        }
    });
    let sum: f64 = raw.iter().sum();
    if sum <= 0.0 {
        return Err("no Q-ReAlign level tokens found in top_logprobs".into());
    }
    let probs: [f64; 5] = std::array::from_fn(|i| raw[i] / sum);
    let score: f64 = probs.iter().zip(WEIGHTS.iter()).map(|(p, w)| p * w).sum();
    Ok((probs, score))
}

fn score_single_task(
    client: &Client,
    base_url: &str,
    model_id: &str,
    data_url: &str,
    question: &str,
    stem: &str,
) -> Result<([f64; 5], f64), String> {
    let url = format!("{base_url}/v1/chat/completions");
    let body = json!({
        "model": model_id,
        "messages": [
            {
                "role": "user",
                "content": [
                    { "type": "image_url", "image_url": { "url": data_url } },
                    { "type": "text", "text": question }
                ]
            },
            {
                "role": "assistant",
                "content": stem,
                "partial": true
            }
        ],
        "max_tokens": 1,
        "temperature": 0,
        "logprobs": true,
        "top_logprobs": 20,
        "chat_template_kwargs": { "enable_thinking": false }
    });

    let resp = client
        .post(&url)
        .json(&body)
        .send()
        .map_err(|e| format!("POST {url}: {e}"))?;
    let status = resp.status();
    if !status.is_success() {
        let text = resp.text().unwrap_or_default();
        return Err(format!("POST {url} -> HTTP {status}: {text}"));
    }
    let parsed: ChatResponseWire = resp.json().map_err(|e| format!("parse {url}: {e}"))?;
    let top = parsed
        .choices
        .first()
        .and_then(|c| c.logprobs.as_ref())
        .and_then(|l| l.content.first())
        .map(|t| t.top_logprobs.as_slice())
        .ok_or_else(|| "missing logprobs in oMLX response".to_string())?;
    parse_level_logprobs(top)
}

fn score_image(
    client: &Client,
    base_url: &str,
    model_id: &str,
    data_url: &str,
) -> Result<AestheticsRecord, String> {
    let (iqa_probs, iqa_score) = score_single_task(
        client,
        base_url,
        model_id,
        data_url,
        "How would you rate the quality of this image?",
        "The quality of the image is",
    )?;
    let (iaa_probs, iaa_score) = score_single_task(
        client,
        base_url,
        model_id,
        data_url,
        "How would you rate the aesthetics of this image?",
        "The aesthetics of the image is",
    )?;
    Ok(AestheticsRecord {
        iaa_score,
        iqa_score,
        iaa_probs,
        iqa_probs,
        model_id: model_id.to_string(),
        prompt_ver: PROMPT_VER,
        scored_at: unix_now(),
    })
}

pub fn extract_scoring_jpeg(path: &Path) -> Result<Vec<u8>, String> {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    if ext == "tif" || ext == "tiff" {
        return extract_tiff_with_sips(path);
    }

    let preview =
        bv_preview::RawFile::open(path).map_err(|e| format!("open {}: {e}", path.display()))?;
    let orientation = preview.info().orientation.unwrap_or(1);
    let candidate = preview
        .info()
        .smallest_at_least(MAX_SIDE)
        .or_else(|| preview.info().largest());

    if let Some(img) = candidate
        && img.long_edge() >= MIN_EMBEDDED_LONG_EDGE
    {
        let bytes = preview
            .read(img)
            .map_err(|e| format!("read preview {}: {e}", path.display()))?;
        let thumb = bv_preview::thumb::make_preview_oriented(
            &bytes,
            MAX_SIDE,
            JPEG_QUALITY,
            orientation,
        )
        .map_err(|e| format!("orient preview {}: {e}", path.display()))?;
        return Ok(thumb.jpeg);
    }

    let decoded = bv_preview::raw_decode::decode_raw_to_jpeg(path, JPEG_QUALITY, None)
        .map_err(|e| format!("raw decode {}: {e}", path.display()))?;
    let thumb = bv_preview::thumb::make_preview_oriented(&decoded, MAX_SIDE, JPEG_QUALITY, 1)
        .map_err(|e| format!("resize raw {}: {e}", path.display()))?;
    Ok(thumb.jpeg)
}

#[cfg(target_os = "macos")]
fn extract_tiff_with_sips(path: &Path) -> Result<Vec<u8>, String> {
    use std::sync::atomic::AtomicU64;
    static SEQ: AtomicU64 = AtomicU64::new(0);
    let n = SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp = std::env::temp_dir().join(format!("bv-sips-{}-{n}.jpg", std::process::id()));
    let out = std::process::Command::new("sips")
        .args(["-s", "format", "jpeg", "-s", "formatOptions", "95", "-Z", "1024"])
        .arg(path)
        .arg("--out")
        .arg(&tmp)
        .output()
        .map_err(|e| format!("sips {}: {e}", path.display()))?;
    if !out.status.success() {
        let _ = std::fs::remove_file(&tmp);
        return Err(format!(
            "sips failed for {}: {}",
            path.display(),
            String::from_utf8_lossy(&out.stderr)
        ));
    }
    let bytes = std::fs::read(&tmp).map_err(|e| format!("read {}: {e}", tmp.display()));
    let _ = std::fs::remove_file(&tmp);
    bytes
}

#[cfg(not(target_os = "macos"))]
fn extract_tiff_with_sips(path: &Path) -> Result<Vec<u8>, String> {
    Err(format!("TIFF scoring requires macOS sips: {}", path.display()))
}

fn unix_now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::aesthetics;
    use std::fs;
    use std::io::{Read, Write};
    use std::net::TcpListener;

    fn temp_dir(tag: &str) -> PathBuf {
        let nanos = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let d = std::env::temp_dir().join(format!("bv-aerun-{tag}-{}-{nanos}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    fn sample_jpeg_bytes() -> Vec<u8> {
        let p = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../samples/xmp-test/_Z9W2376.jpg");
        if let Ok(bytes) = fs::read(p) {
            return bytes;
        }
        // Synthetic 640x480 RGB JPEG (>= MIN_EMBEDDED_LONG_EDGE) so CI (without `samples/`) runs cleanly.
        let pixels = vec![128u8; 640 * 480 * 3];
        let img = turbojpeg::Image {
            pixels: pixels.as_slice(),
            width: 640,
            pitch: 640 * 3,
            height: 480,
            format: turbojpeg::PixelFormat::RGB,
        };
        turbojpeg::compress(img, 85, turbojpeg::Subsamp::Sub2x2)
            .expect("compress synthetic jpeg")
            .to_vec()
    }

    type MockOmlx = (String, Arc<Mutex<Vec<(String, String)>>>, std::thread::JoinHandle<()>);

    fn spawn_mock_omlx(fail_on_chat_call: Option<usize>) -> MockOmlx {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let base_url = format!("http://{addr}");
        let log: Arc<Mutex<Vec<(String, String)>>> = Arc::new(Mutex::new(Vec::new()));
        let log_bg = Arc::clone(&log);

        let handle = std::thread::spawn(move || {
            let mut chat_calls = 0usize;
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { break };
                let mut raw = Vec::new();
                let mut buf = [0u8; 4096];
                let mut header_end = None;
                let mut content_len = 0usize;

                while let Ok(n) = stream.read(&mut buf) {
                    if n == 0 {
                        break;
                    }
                    raw.extend_from_slice(&buf[..n]);
                    if header_end.is_none()
                        && let Some(pos) = raw.windows(4).position(|w| w == b"\r\n\r\n")
                    {
                        header_end = Some(pos + 4);
                        let hdr = String::from_utf8_lossy(&raw[..pos]);
                        for line in hdr.lines() {
                            if let Some((k, v)) = line.split_once(':')
                                && k.eq_ignore_ascii_case("content-length")
                            {
                                content_len = v.trim().parse().unwrap_or(0);
                            }
                        }
                    }
                    if let Some(end) = header_end
                        && raw.len() >= end + content_len
                    {
                        break;
                    }
                }

                let end = header_end.unwrap_or(raw.len());
                let hdr = String::from_utf8_lossy(&raw[..end]);
                let first_line = hdr.lines().next().unwrap_or("");
                let mut parts = first_line.split_whitespace();
                let method = parts.next().unwrap_or("");
                let path = parts.next().unwrap_or("").to_string();
                let body = String::from_utf8_lossy(&raw[end..end.saturating_add(content_len).min(raw.len())]).into_owned();

                if path == "/__stop" {
                    let _ = stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok");
                    break;
                }

                log_bg.lock().unwrap().push((format!("{method} {path}"), body.clone()));

                let (status, resp_body) = if path == "/v1/models/status" {
                    (
                        "200 OK",
                        json!({
                            "models": [
                                {
                                    "id": "Qwen4-35B-A3B-oQ4e-mtp",
                                    "loaded": true,
                                    "actual_size": 23_000_000_000u64
                                },
                                {
                                    "id": DEFAULT_MODEL_ID,
                                    "loaded": false,
                                    "resident_estimated_size": 19_700_000_000u64
                                }
                            ]
                        })
                        .to_string(),
                    )
                } else if path.ends_with("/unload") || path.ends_with("/load") {
                    ("200 OK", json!({"status": "ok"}).to_string())
                } else if path == "/v1/chat/completions" {
                    chat_calls += 1;
                    if fail_on_chat_call == Some(chat_calls) {
                        ("500 Internal Server Error", "boom".to_string())
                    } else {
                        let is_iaa = body.contains("aesthetics");
                        let top = if is_iaa {
                            json!([
                                {"token": " good", "logprob": -0.22314355},
                                {"token": " excellent", "logprob": -1.6094379}
                            ])
                        } else {
                            json!([
                                {"token": " excellent", "logprob": -0.1053605},
                                {"token": " good", "logprob": -std::f64::consts::LN_10}
                            ])
                        };
                        (
                            "200 OK",
                            json!({
                                "choices": [{
                                    "logprobs": {
                                        "content": [{ "top_logprobs": top }]
                                    }
                                }]
                            })
                            .to_string(),
                        )
                    }
                } else {
                    ("404 Not Found", "not found".to_string())
                };

                let reply = format!(
                    "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{resp_body}",
                    resp_body.len()
                );
                let _ = stream.write_all(reply.as_bytes());
            }
        });

        (base_url, log, handle)
    }

    fn stop_mock(base_url: &str, handle: std::thread::JoinHandle<()>) {
        let _ = http_client().unwrap().get(format!("{base_url}/__stop")).send();
        let _ = handle.join();
    }

    #[test]
    fn parse_level_logprobs_matches_weights() {
        let top = vec![
            TopLogprobWire { token: " Excellent".into(), logprob: 0.8f64.ln() },
            TopLogprobWire { token: "good".into(), logprob: 0.2f64.ln() },
            TopLogprobWire { token: "other".into(), logprob: 0.5f64.ln() },
        ];
        let (probs, score) = parse_level_logprobs(&top).unwrap();
        assert!((probs[0] - 0.8).abs() < 1e-6);
        assert!((probs[1] - 0.2).abs() < 1e-6);
        assert_eq!(probs[2], 0.0);
        assert!((score - (0.8 * 1.0 + 0.2 * 0.75)).abs() < 1e-6);

        let err = parse_level_logprobs(&[TopLogprobWire { token: "unknown".into(), logprob: -0.1 }]);
        assert!(err.is_err());
    }

    #[test]
    fn mock_omlx_full_lifecycle_and_skip_on_rerun() {
        let root = temp_dir("lifecycle");
        let d1 = root.join("day1");
        let d2 = root.join("day2");
        fs::create_dir_all(&d1).unwrap();
        fs::create_dir_all(&d2).unwrap();
        let jpg = sample_jpeg_bytes();
        fs::write(d1.join("A.jpg"), &jpg).unwrap();
        // Slightly vary bytes of B.jpg (different EXIF comment or tail byte) so hashes differ.
        let mut jpg2 = jpg.clone();
        jpg2.extend_from_slice(b"extra");
        fs::write(d2.join("B.jpg"), &jpg2).unwrap();

        let (base_url, log, handle) = spawn_mock_omlx(None);
        let cfg = AestheticsConfig { base_url: base_url.clone(), model_id: DEFAULT_MODEL_ID.into() };
        let runner = AestheticsRunner::new();

        // Probe sees 1 other loaded model + 2 pending photos across 2 folders.
        let pr = probe(&cfg, &root, true);
        assert!(pr.ok);
        assert!(pr.model_available);
        assert_eq!(pr.other_loaded_models.len(), 1);
        assert_eq!(pr.other_loaded_models[0].id, "Qwen4-35B-A3B-oQ4e-mtp");
        assert_eq!(pr.folder_count, 2);
        assert_eq!(pr.pending_count, 2);

        // Running without unload_other_models rejects before loading target model.
        let err = runner.run(
            &cfg,
            &root,
            &AestheticsRunOptions { recursive: true, force: false, unload_other_models: false },
            |_| {},
        );
        assert!(err.unwrap_err().starts_with("other_models_loaded:"));

        // Running with unload_other_models executes full sequence.
        log.lock().unwrap().clear();
        let mut events = Vec::new();
        let outcome = runner
            .run(
                &cfg,
                &root,
                &AestheticsRunOptions { recursive: true, force: false, unload_other_models: true },
                |ev| events.push(ev),
            )
            .unwrap();
        assert_eq!(outcome.status, "ok");
        assert_eq!(outcome.scored, 2);
        assert_eq!(outcome.skipped, 0);
        assert_eq!(outcome.failed, 0);
        assert!(outcome.unloaded);

        let paths: Vec<String> = log.lock().unwrap().iter().map(|(p, _)| p.clone()).collect();
        assert_eq!(
            paths,
            vec![
                "GET /v1/models/status".to_string(),
                "POST /v1/models/Qwen4-35B-A3B-oQ4e-mtp/unload".to_string(),
                format!("POST /v1/models/{DEFAULT_MODEL_ID}/load"),
                "POST /v1/chat/completions".to_string(),
                "POST /v1/chat/completions".to_string(),
                "POST /v1/chat/completions".to_string(),
                "POST /v1/chat/completions".to_string(),
                format!("POST /v1/models/{DEFAULT_MODEL_ID}/unload"),
            ]
        );
        // Verify partial: true and enable_thinking: false on chat calls.
        let chat_body = log.lock().unwrap()[3].1.clone();
        assert!(chat_body.contains(r#""partial":true"#));
        assert!(chat_body.contains(r#""enable_thinking":false"#));

        assert_eq!(aesthetics::folder_status(&d1).status.as_deref(), Some("done"));
        assert_eq!(aesthetics::folder_status(&d2).status.as_deref(), Some("done"));

        // Second run with force=false skips everything with zero /load calls.
        log.lock().unwrap().clear();
        let outcome2 = runner
            .run(
                &cfg,
                &root,
                &AestheticsRunOptions { recursive: true, force: false, unload_other_models: true },
                |_| {},
            )
            .unwrap();
        assert_eq!(outcome2.scored, 0);
        assert_eq!(outcome2.skipped, 2);
        assert!(!outcome2.unloaded);
        assert!(log.lock().unwrap().is_empty());

        stop_mock(&base_url, handle);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn mock_omlx_auto_unloads_on_error_and_marks_partial() {
        let root = temp_dir("err");
        let jpg = sample_jpeg_bytes();
        fs::write(root.join("01.jpg"), &jpg).unwrap();
        let mut jpg2 = jpg.clone();
        jpg2.extend_from_slice(b"v2");
        fs::write(root.join("02.jpg"), &jpg2).unwrap();

        // 3rd chat completion belongs to 02.jpg -> fails with 500.
        let (base_url, log, handle) = spawn_mock_omlx(Some(3));
        let cfg = AestheticsConfig { base_url: base_url.clone(), model_id: DEFAULT_MODEL_ID.into() };
        let runner = AestheticsRunner::new();

        let outcome = runner
            .run(
                &cfg,
                &root,
                &AestheticsRunOptions { recursive: false, force: false, unload_other_models: true },
                |_| {},
            )
            .unwrap();
        assert_eq!(outcome.status, "partial");
        assert_eq!(outcome.scored, 1);
        assert_eq!(outcome.failed, 1);
        assert!(outcome.unloaded);

        let last_path = log.lock().unwrap().last().map(|(p, _)| p.clone());
        assert_eq!(last_path.as_deref(), Some(format!("POST /v1/models/{DEFAULT_MODEL_ID}/unload").as_str()));
        assert_eq!(aesthetics::folder_status(&root).status.as_deref(), Some("partial"));

        stop_mock(&base_url, handle);
        let _ = fs::remove_dir_all(&root);
    }
}
