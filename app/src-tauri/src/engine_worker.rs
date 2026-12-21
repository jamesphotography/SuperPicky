//! Resident SuperPicky engine worker (`engine serve`):
//! keeps a single long-lived Python sidecar alive when the user enters the
//! Culling Workbench or BirdID, lazily warming ONNX model singletons in the
//! background so culling & single-photo identification start with zero cold-start.
//!
//! - Pure Fast Photo Browser users never spawn this worker (0 MB overhead).
//! - Automatically sleeps after 10 minutes of idle time to reclaim ~600MB–1.2GB RAM.
//! - Deterministically shuts down and kills the child on app exit.
//! - Transparently falls back to one-shot CLI commands if the engine lacks `"serve"`
//!   or the worker dies unexpectedly.

use std::collections::{HashMap, VecDeque};
use std::io::{BufRead, BufReader, Write};
use std::path::Path;
use std::process::{Child, ChildStdin, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::superpicky_engine::{IdentifyOptions, IdentifyResult};
use crate::superpicky_run::{
    engine_command, engine_supports, parse_event, run_flag_args, Event, RunOptions, RunOutcome,
    RunSummary, SuperPickyConfig, SuperPickyRunner,
};

const READY_TIMEOUT: Duration = Duration::from_secs(20);
const WARMUP_TIMEOUT: Duration = Duration::from_secs(180);
const IDENTIFY_TIMEOUT: Duration = Duration::from_secs(120);
const EXIT_SHUTDOWN_TIMEOUT: Duration = Duration::from_millis(1500);
const IDLE_SLEEP_TIMEOUT: Duration = Duration::from_secs(600);
const IDLE_POLL_INTERVAL: Duration = Duration::from_secs(15);
const PROGRESS_THROTTLE: Duration = Duration::from_millis(100);
const STDERR_TAIL_LINES: usize = 200;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WorkerStatus {
    /// "stopped" | "warming" | "ready" | "busy"
    pub phase: String,
    pub warmed: Vec<String>,
}

impl WorkerStatus {
    fn stopped() -> Self {
        Self {
            phase: "stopped".into(),
            warmed: Vec::new(),
        }
    }
}

struct LiveWorker {
    stdin: Mutex<Option<ChildStdin>>,
    child: Mutex<Option<Child>>,
    waiters: Mutex<HashMap<String, mpsc::Sender<Value>>>,
    stderr_tail: Mutex<VecDeque<String>>,
    alive: AtomicBool,
    exited: (Mutex<bool>, Condvar),
}

impl LiveWorker {
    fn spawn(cfg: &SuperPickyConfig) -> Result<Arc<Self>, String> {
        let mut cmd = engine_command(cfg);
        cmd.arg("serve")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        let mut child = cmd
            .spawn()
            .map_err(|e| format!("failed to spawn resident engine ({}): {e}", cfg.program))?;
        let stdin = child.stdin.take();
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "failed to capture resident engine stdout".to_string())?;
        let stderr = child
            .stderr
            .take()
            .ok_or_else(|| "failed to capture resident engine stderr".to_string())?;

        let (ready_tx, ready_rx) = mpsc::channel::<bool>();

        let worker = Arc::new(Self {
            stdin: Mutex::new(stdin),
            child: Mutex::new(Some(child)),
            waiters: Mutex::new(HashMap::new()),
            stderr_tail: Mutex::new(VecDeque::with_capacity(STDERR_TAIL_LINES)),
            alive: AtomicBool::new(true),
            exited: (Mutex::new(false), Condvar::new()),
        });

        // Stderr reader thread (ring buffer of last 200 lines).
        let stderr_worker = Arc::clone(&worker);
        std::thread::Builder::new()
            .name("sp-worker-stderr".into())
            .spawn(move || {
                let reader = BufReader::new(stderr);
                for line in reader.lines().map_while(Result::ok) {
                    if let Ok(mut buf) = stderr_worker.stderr_tail.lock() {
                        if buf.len() == STDERR_TAIL_LINES {
                            buf.pop_front();
                        }
                        buf.push_back(line);
                    }
                }
            })
            .ok();

        // Stdout protocol dispatcher thread.
        let out_worker = Arc::clone(&worker);
        std::thread::Builder::new()
            .name("sp-worker-stdout".into())
            .spawn(move || {
                let reader = BufReader::new(stdout);
                let mut signaled_ready = false;
                for line in reader.lines().map_while(Result::ok) {
                    let trimmed = line.trim();
                    if trimmed.is_empty() {
                        continue;
                    }
                    let Ok(val) = serde_json::from_str::<Value>(trimmed) else {
                        continue;
                    };
                    if !signaled_ready && val.get("type").and_then(|v| v.as_str()) == Some("ready") {
                        signaled_ready = true;
                        let _ = ready_tx.send(true);
                        continue;
                    }
                    if let Some(req_id) = val.get("req_id").and_then(|v| v.as_str()) {
                        let tx_opt = out_worker
                            .waiters
                            .lock()
                            .ok()
                            .and_then(|map| map.get(req_id).cloned());
                        if let Some(tx) = tx_opt {
                            let _ = tx.send(val);
                        }
                    }
                }
                if !signaled_ready {
                    let _ = ready_tx.send(false);
                }
                out_worker.alive.store(false, Ordering::Release);
                // Drop all pending waiters so callers wake up immediately.
                if let Ok(mut map) = out_worker.waiters.lock() {
                    map.clear();
                }
                if let Ok(mut c_guard) = out_worker.child.lock()
                    && let Some(c) = c_guard.as_mut()
                {
                    let _ = c.wait();
                }
                let (lock, cv) = &out_worker.exited;
                if let Ok(mut done) = lock.lock() {
                    *done = true;
                    cv.notify_all();
                }
            })
            .map_err(|e| format!("failed to spawn worker stdout reader: {e}"))?;

        match ready_rx.recv_timeout(READY_TIMEOUT) {
            Ok(true) => Ok(worker),
            Ok(false) => {
                worker.shutdown(Duration::from_millis(500));
                Err("resident engine exited before ready handshake".into())
            }
            Err(_) => {
                worker.shutdown(Duration::from_millis(500));
                Err("resident engine timed out waiting for ready handshake".into())
            }
        }
    }

    fn is_alive(&self) -> bool {
        self.alive.load(Ordering::Acquire)
    }

    fn send_json(&self, payload: &Value) -> Result<(), String> {
        let mut line = serde_json::to_string(payload).map_err(|e| e.to_string())?;
        line.push('\n');
        let mut guard = self.stdin.lock().unwrap();
        let stdin = guard
            .as_mut()
            .ok_or_else(|| "resident engine stdin closed".to_string())?;
        stdin
            .write_all(line.as_bytes())
            .and_then(|_| stdin.flush())
            .map_err(|e| format!("failed to write to resident engine: {e}"))
    }

    fn register_waiter(&self, req_id: &str) -> mpsc::Receiver<Value> {
        let (tx, rx) = mpsc::channel();
        self.waiters.lock().unwrap().insert(req_id.to_string(), tx);
        rx
    }

    fn remove_waiter(&self, req_id: &str) {
        self.waiters.lock().unwrap().remove(req_id);
    }

    fn stderr_snapshot(&self) -> String {
        self.stderr_tail
            .lock()
            .map(|q| q.iter().cloned().collect::<Vec<_>>().join("\n"))
            .unwrap_or_default()
    }

    fn shutdown(&self, wait_timeout: Duration) {
        let _ = self.send_json(&json!({ "cmd": "shutdown" }));
        if let Ok(mut guard) = self.stdin.lock() {
            guard.take();
        }
        let (lock, cv) = &self.exited;
        if let Ok(done) = lock.lock() {
            let (done, _) = cv
                .wait_timeout_while(done, wait_timeout, |d| !*d)
                .unwrap();
            if !*done
                && let Ok(mut c_guard) = self.child.lock()
                && let Some(c) = c_guard.as_mut()
            {
                let _ = c.kill();
                let _ = c.wait();
            }
        }
        self.alive.store(false, Ordering::Release);
    }
}

struct WorkerInner {
    phase: String,
    warmed: Vec<String>,
    last_activity: Instant,
    proc: Option<Arc<LiveWorker>>,
    active_process_req: Option<String>,
    idle_thread_started: bool,
}

/// Manages a single lazily-spawned resident SuperPicky engine subprocess.
pub struct EngineWorker {
    inner: Mutex<WorkerInner>,
    next_req: AtomicU64,
    exiting: AtomicBool,
    exit_cv: (Mutex<bool>, Condvar),
}

impl Default for EngineWorker {
    fn default() -> Self {
        Self::new()
    }
}

impl EngineWorker {
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(WorkerInner {
                phase: "stopped".into(),
                warmed: Vec::new(),
                last_activity: Instant::now(),
                proc: None,
                active_process_req: None,
                idle_thread_started: false,
            }),
            next_req: AtomicU64::new(1),
            exiting: AtomicBool::new(false),
            exit_cv: (Mutex::new(false), Condvar::new()),
        }
    }

    fn next_id(&self, prefix: &str) -> String {
        let n = self.next_req.fetch_add(1, Ordering::Relaxed);
        format!("{prefix}-{n}")
    }

    pub fn status(&self) -> WorkerStatus {
        let mut g = self.inner.lock().unwrap();
        if let Some(p) = &g.proc
            && !p.is_alive()
        {
            g.proc = None;
            g.phase = "stopped".into();
            g.warmed.clear();
            g.active_process_req = None;
        }
        WorkerStatus {
            phase: g.phase.clone(),
            warmed: g.warmed.clone(),
        }
    }

    fn ensure_idle_watchdog(self: &Arc<Self>) {
        let mut g = self.inner.lock().unwrap();
        if g.idle_thread_started {
            return;
        }
        g.idle_thread_started = true;
        drop(g);

        let weak = Arc::downgrade(self);
        std::thread::Builder::new()
            .name("sp-worker-idle".into())
            .spawn(move || {
                while let Some(worker) = weak.upgrade() {
                    let (lock, cv) = &worker.exit_cv;
                    let stop = lock.lock().unwrap();
                    let (stop, _) = cv
                        .wait_timeout_while(stop, IDLE_POLL_INTERVAL, |s| !*s)
                        .unwrap();
                    if *stop {
                        break;
                    }
                    drop(stop);

                    let to_shutdown: Option<Arc<LiveWorker>> = {
                        let mut g = worker.inner.lock().unwrap();
                        let should_sleep = g.phase == "ready"
                            && g.active_process_req.is_none()
                            && g.last_activity.elapsed() >= IDLE_SLEEP_TIMEOUT;
                        if should_sleep {
                            g.phase = "stopped".into();
                            g.warmed.clear();
                            g.proc.take()
                        } else {
                            None
                        }
                    };
                    if let Some(live) = to_shutdown {
                        live.shutdown(EXIT_SHUTDOWN_TIMEOUT);
                    }
                }
            })
            .ok();
    }

    fn ensure_live(self: &Arc<Self>, cfg: &SuperPickyConfig) -> Result<Arc<LiveWorker>, String> {
        if self.exiting.load(Ordering::Acquire) {
            return Err("application is exiting".into());
        }
        {
            let mut g = self.inner.lock().unwrap();
            if let Some(p) = g.proc.as_ref().cloned() {
                if p.is_alive() {
                    g.last_activity = Instant::now();
                    return Ok(p);
                }
                g.proc = None;
                g.phase = "stopped".into();
                g.warmed.clear();
                g.active_process_req = None;
            }
        }

        let live = LiveWorker::spawn(cfg)?;
        {
            let mut g = self.inner.lock().unwrap();
            if self.exiting.load(Ordering::Acquire) {
                drop(g);
                live.shutdown(Duration::from_millis(500));
                return Err("application is exiting".into());
            }
            // If another thread spawned one while we were starting, keep theirs.
            if let Some(existing) = &g.proc
                && existing.is_alive()
            {
                let res = Arc::clone(existing);
                drop(g);
                live.shutdown(Duration::from_millis(500));
                return Ok(res);
            }
            g.proc = Some(Arc::clone(&live));
            g.last_activity = Instant::now();
            if g.phase == "stopped" {
                g.phase = "warming".into();
            }
        }
        self.ensure_idle_watchdog();
        Ok(live)
    }

    /// Idempotently warms requested model targets (`"cull"`, `"birdid"`) in the background.
    pub fn warmup(
        self: &Arc<Self>,
        cfg: SuperPickyConfig,
        targets: Vec<String>,
        on_status: impl Fn(WorkerStatus) + Send + 'static,
    ) {
        if self.exiting.load(Ordering::Acquire) {
            return;
        }
        let this = Arc::clone(self);
        std::thread::Builder::new()
            .name("sp-worker-warmup".into())
            .spawn(move || {
                if !engine_supports(&cfg, "serve") {
                    return;
                }
                let clean_targets: Vec<String> = if targets.is_empty() {
                    vec!["cull".into()]
                } else {
                    targets
                };

                // Skip if every requested target is already warmed on a live worker.
                {
                    let g = this.inner.lock().unwrap();
                    if let Some(p) = &g.proc
                        && p.is_alive()
                        && clean_targets.iter().all(|t| g.warmed.contains(t))
                    {
                        on_status(WorkerStatus {
                            phase: g.phase.clone(),
                            warmed: g.warmed.clone(),
                        });
                        return;
                    }
                }

                {
                    let mut g = this.inner.lock().unwrap();
                    if g.phase != "busy" {
                        g.phase = "warming".into();
                    }
                    on_status(WorkerStatus {
                        phase: g.phase.clone(),
                        warmed: g.warmed.clone(),
                    });
                }

                let live = match this.ensure_live(&cfg) {
                    Ok(p) => p,
                    Err(_) => {
                        let mut g = this.inner.lock().unwrap();
                        if g.proc.is_none() {
                            g.phase = "stopped".into();
                        }
                        on_status(WorkerStatus::stopped());
                        return;
                    }
                };

                let req_id = this.next_id("warm");
                let rx = live.register_waiter(&req_id);
                let send_res = live.send_json(&json!({
                    "cmd": "warmup",
                    "req_id": req_id,
                    "targets": clean_targets,
                }));
                if send_res.is_err() {
                    live.remove_waiter(&req_id);
                    return;
                }

                let deadline = Instant::now() + WARMUP_TIMEOUT;
                while let Some(rem) = deadline.checked_duration_since(Instant::now()) {
                    match rx.recv_timeout(rem) {
                        Ok(val) => {
                            if val.get("type").and_then(|v| v.as_str()) == Some("warmup_done") {
                                let warmed: Vec<String> = val
                                    .get("warmed")
                                    .and_then(|v| v.as_array())
                                    .map(|arr| {
                                        arr.iter()
                                            .filter_map(|x| x.as_str().map(String::from))
                                            .collect()
                                    })
                                    .unwrap_or_default();
                                let mut g = this.inner.lock().unwrap();
                                g.warmed = warmed;
                                g.last_activity = Instant::now();
                                if g.phase != "busy" {
                                    g.phase = "ready".into();
                                }
                                on_status(WorkerStatus {
                                    phase: g.phase.clone(),
                                    warmed: g.warmed.clone(),
                                });
                                break;
                            }
                        }
                        Err(_) => break,
                    }
                }
                live.remove_waiter(&req_id);
            })
            .ok();
    }

    /// Runs single-photo `identify` on the warm worker.
    /// Returns `Ok(None)` when the engine lacks `"serve"` or the worker cannot be reached
    /// so the caller can fall back cleanly to one-shot `superpicky_engine::identify`.
    pub fn identify(
        self: &Arc<Self>,
        cfg: &SuperPickyConfig,
        image: &Path,
        opts: &IdentifyOptions,
    ) -> Result<Option<IdentifyResult>, String> {
        if !engine_supports(cfg, "serve") {
            return Ok(None);
        }
        let Ok(live) = self.ensure_live(cfg) else {
            return Ok(None);
        };

        let req_id = self.next_id("id");
        let rx = live.register_waiter(&req_id);
        let send_res = live.send_json(&json!({
            "cmd": "identify",
            "req_id": req_id,
            "image": image.to_string_lossy(),
            "options": {
                "top": opts.top.unwrap_or(5),
                "use_yolo": opts.use_yolo,
                "use_gps": opts.use_gps,
                "use_ebird": opts.use_ebird,
                "country": opts.country,
                "region": opts.region,
            }
        }));
        if send_res.is_err() {
            live.remove_waiter(&req_id);
            return Ok(None);
        }

        let res = match rx.recv_timeout(IDENTIFY_TIMEOUT) {
            Ok(val) => {
                if val.get("ok").and_then(|v| v.as_bool()) == Some(true) {
                    let payload = val.get("result").cloned().unwrap_or(Value::Null);
                    let parsed: IdentifyResult = serde_json::from_value(payload)
                        .map_err(|e| format!("invalid identify response: {e}"))?;
                    let mut g = self.inner.lock().unwrap();
                    g.last_activity = Instant::now();
                    if !g.warmed.iter().any(|w| w == "birdid") {
                        g.warmed.push("birdid".into());
                    }
                    if g.phase == "warming" {
                        g.phase = "ready".into();
                    }
                    Ok(Some(parsed))
                } else {
                    let err = val
                        .get("error")
                        .and_then(|v| v.as_str())
                        .unwrap_or("Bird identification failed")
                        .to_string();
                    Err(err)
                }
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {
                Err("Bird identification timed out".into())
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => Ok(None),
        };
        live.remove_waiter(&req_id);
        res
    }

    /// Streams `process <dir> --jsonl ...` through the warm resident worker.
    /// Returns `Ok(None)` if `"serve"` is unsupported or the worker cannot start
    /// (allowing transparent fallback to `SuperPickyRunner::run`).
    pub fn run_process(
        self: &Arc<Self>,
        cfg: &SuperPickyConfig,
        dir: &Path,
        opts: &RunOptions,
        mut on_event: impl FnMut(&Event),
    ) -> Result<Option<RunOutcome>, String> {
        if !engine_supports(cfg, "serve") {
            return Ok(None);
        }
        if !dir.is_dir() {
            return Err(format!("folder does not exist: {}", dir.display()));
        }

        // Reject overlapping culling runs.
        {
            let g = self.inner.lock().unwrap();
            if g.active_process_req.is_some() {
                return Err("The culling engine is already running".into());
            }
        }

        if opts.reset_first {
            on_event(&Event::Progress {
                done: 0,
                total: 0,
                current: String::new(),
                stage: Some("reset".into()),
            });
            SuperPickyRunner::run_reset_inner(cfg, dir, false)?;
        }

        let Ok(live) = self.ensure_live(cfg) else {
            return Ok(None);
        };

        let req_id = self.next_id("proc");
        let rx = live.register_waiter(&req_id);

        let mut argv: Vec<String> = vec![
            "process".into(),
            dir.to_string_lossy().into_owned(),
            "--jsonl".into(),
        ];
        for flag in run_flag_args(opts) {
            argv.push(flag.to_string_lossy().into_owned());
        }
        if opts.resume && !opts.reset_first {
            argv.push("--resume".into());
        }

        {
            let mut g = self.inner.lock().unwrap();
            g.active_process_req = Some(req_id.clone());
            g.phase = "busy".into();
            g.last_activity = Instant::now();
        }

        let send_res = live.send_json(&json!({
            "cmd": "process",
            "req_id": req_id,
            "argv": argv,
            "lang": cfg.lang,
        }));
        if send_res.is_err() {
            live.remove_waiter(&req_id);
            let mut g = self.inner.lock().unwrap();
            g.active_process_req = None;
            g.phase = if live.is_alive() { "ready".into() } else { "stopped".into() };
            return Ok(None);
        }

        let mut last_progress = Instant::now() - PROGRESS_THROTTLE;
        let mut done_event: Option<(String, Option<String>, Option<RunSummary>)> = None;
        let mut exit_code: Option<i64> = None;

        while let Ok(val) = rx.recv() {
            if val.get("type").and_then(|v| v.as_str()) == Some("process_exit") {
                exit_code = val.get("exit_code").and_then(|v| v.as_i64());
                break;
            }
            if let Ok(line) = serde_json::to_string(&val)
                && let Some(ev) = parse_event(&line)
            {
                match &ev {
                    Event::Progress { done, total, .. } => {
                        let is_final = *total > 0 && done >= total;
                        if is_final || last_progress.elapsed() >= PROGRESS_THROTTLE {
                            last_progress = Instant::now();
                            on_event(&ev);
                        }
                    }
                    Event::Done {
                        status,
                        report_db,
                        summary,
                    } => {
                        done_event = Some((status.clone(), report_db.clone(), summary.clone()));
                        on_event(&ev);
                    }
                    _ => on_event(&ev),
                }
            }
        }

        live.remove_waiter(&req_id);
        {
            let mut g = self.inner.lock().unwrap();
            g.active_process_req = None;
            g.last_activity = Instant::now();
            if live.is_alive() {
                g.phase = "ready".into();
                if !g.warmed.iter().any(|w| w == "cull") {
                    g.warmed.push("cull".into());
                }
            } else {
                g.phase = "stopped".into();
                g.proc = None;
                g.warmed.clear();
            }
        }

        let stderr_tail = live.stderr_snapshot();
        let outcome = if let Some((status, report_db, summary)) = done_event {
            RunOutcome {
                status,
                report_db,
                summary,
                stderr_tail,
                force_killed: false,
            }
        } else {
            let code_note = match exit_code {
                Some(c) => format!("The culling engine exited with code {c} without finishing"),
                None => "The culling engine worker disconnected unexpectedly".into(),
            };
            let ev = Event::Error {
                message: code_note.clone(),
                fatal: true,
                file: None,
            };
            on_event(&ev);
            RunOutcome {
                status: "failed".into(),
                report_db: None,
                summary: None,
                stderr_tail: if stderr_tail.is_empty() {
                    code_note
                } else {
                    format!("{stderr_tail}\n{code_note}")
                },
                force_killed: false,
            }
        };

        Ok(Some(outcome))
    }

    /// Cancels the active `process` job on the resident worker without killing the worker.
    pub fn cancel_process(&self) -> bool {
        let (live_opt, req_opt) = {
            let g = self.inner.lock().unwrap();
            (g.proc.clone(), g.active_process_req.clone())
        };
        let (Some(live), Some(req_id)) = (live_opt, req_opt) else {
            return false;
        };
        live.send_json(&json!({ "cmd": "cancel", "req_id": req_id }))
            .is_ok()
    }

    /// Deterministic shutdown on app exit: notifies watchdog, sends `shutdown`,
    /// waits briefly, and force-kills the child if still alive.
    pub fn shutdown_on_exit(&self) {
        self.exiting.store(true, Ordering::Release);
        {
            let (lock, cv) = &self.exit_cv;
            if let Ok(mut stop) = lock.lock() {
                *stop = true;
                cv.notify_all();
            }
        }
        let live_opt = {
            let mut g = self.inner.lock().unwrap();
            g.phase = "stopped".into();
            g.warmed.clear();
            g.active_process_req = None;
            g.proc.take()
        };
        if let Some(live) = live_opt {
            live.shutdown(EXIT_SHUTDOWN_TIMEOUT);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn initial_status_is_stopped_and_cancel_returns_false() {
        let w = EngineWorker::new();
        assert_eq!(w.status(), WorkerStatus::stopped());
        assert!(!w.cancel_process());
        w.shutdown_on_exit();
        assert_eq!(w.status(), WorkerStatus::stopped());
    }
}
