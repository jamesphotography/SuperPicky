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
use std::io::{BufReader, Write};
use std::path::Path;
use std::process::{Child, ChildStdin, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::superpicky_engine::{IdentifyOptions, IdentifyResult};
use crate::superpicky_run::{
    check_mode_supported, engine_command, engine_supports, parse_event, paused_before_start, read_line_capped,
    run_flag_args, run_mode_args, Event, RunOptions, RunOutcome, RunSlot, RunSummary, SuperPickyConfig,
    SuperPickyRunner, CANCEL_KILL_TIMEOUT,
};

const READY_TIMEOUT: Duration = Duration::from_secs(20);
const WARMUP_TIMEOUT: Duration = Duration::from_secs(180);
const IDENTIFY_TIMEOUT: Duration = Duration::from_secs(120);
const EXIT_SHUTDOWN_TIMEOUT: Duration = Duration::from_millis(1500);
const IDLE_SLEEP_TIMEOUT: Duration = Duration::from_secs(600);
const IDLE_POLL_INTERVAL: Duration = Duration::from_secs(15);
const PROGRESS_THROTTLE: Duration = Duration::from_millis(100);
const STDERR_TAIL_LINES: usize = 200;
const STDERR_MAX_LINE_BYTES: usize = 64 * 1024;
const STDOUT_MAX_LINE_BYTES: usize = 4 * 1024 * 1024;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WorkerStatus {
    /// "stopped" | "warming" | "ready" | "busy"
    pub phase: String,
    pub warmed: Vec<String>,
    /// 上次预热失败的原因：进程活着，但模型没装进来 / why the last warm-up failed: the
    /// process is alive, but the models did not load.
    pub error: Option<String>,
}

impl WorkerStatus {
    fn stopped() -> Self {
        Self {
            phase: "stopped".into(),
            warmed: Vec::new(),
            error: None,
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
        // 按原始字节读行并做容错 UTF-8 解码，避免 Windows 下非 UTF-8（如 GBK 驱动/DirectML 报错）
        // 触发 `lines()` 错误导致读线程退出、关闭管道，进而让子进程写 stderr 时报 Errno 22。
        // Read raw bytes with lossy UTF-8 decoding so non-UTF-8 output (e.g. GBK DirectML/driver
        // errors on Windows) never terminates this thread and closes the stderr pipe (causing
        // Python writes to fail with Errno 22).
        let stderr_worker = Arc::clone(&worker);
        std::thread::Builder::new()
            .name("sp-worker-stderr".into())
            .spawn(move || {
                let mut reader = BufReader::new(stderr);
                while let Ok((line, _, eof)) = read_line_capped(&mut reader, STDERR_MAX_LINE_BYTES) {
                    if !line.is_empty() || !eof {
                        stderr_worker.push_stderr_line(line);
                    }
                    if eof {
                        break;
                    }
                }
            })
            .ok();

        // Stdout protocol dispatcher thread.
        // 同样按原始字节读行并容错解码，避免偶发非 UTF-8 杂行中断协议循环。
        // Same lossy byte-line reader so an unexpected non-UTF-8 line never tears down the worker.
        let out_worker = Arc::clone(&worker);
        std::thread::Builder::new()
            .name("sp-worker-stdout".into())
            .spawn(move || {
                let mut reader = BufReader::new(stdout);
                let mut signaled_ready = false;
                while let Ok((line, truncated, eof)) =
                    read_line_capped(&mut reader, STDOUT_MAX_LINE_BYTES)
                {
                    if !truncated {
                        let trimmed = line.trim();
                        if !trimmed.is_empty()
                            && let Ok(val) = serde_json::from_str::<Value>(trimmed)
                        {
                            if !signaled_ready
                                && val.get("type").and_then(|v| v.as_str()) == Some("ready")
                            {
                                signaled_ready = true;
                                let _ = ready_tx.send(true);
                            } else if let Some(req_id) = val.get("req_id").and_then(|v| v.as_str())
                            {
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
                    }
                    if eof {
                        break;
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
                // Never hold `child` lock across a blocking `wait()`: poll `try_wait()`
                // briefly so `shutdown()` can always acquire the lock and kill the child.
                // 不在持锁状态下阻塞 `wait()`，改用短轮询 `try_wait()`，避免与 `shutdown()` 强杀形成死锁。
                loop {
                    let exited_now = match out_worker.child.lock() {
                        Ok(mut c_guard) => match c_guard.as_mut() {
                            Some(c) => match c.try_wait() {
                                Ok(Some(_)) | Err(_) => true,
                                Ok(None) => false,
                            },
                            None => true,
                        },
                        Err(_) => true,
                    };
                    if exited_now {
                        break;
                    }
                    std::thread::sleep(Duration::from_millis(20));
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

    fn push_stderr_line(&self, line: String) {
        if let Ok(mut buf) = self.stderr_tail.lock() {
            if buf.len() == STDERR_TAIL_LINES {
                buf.pop_front();
            }
            buf.push_back(line);
        }
    }

    fn stderr_snapshot(&self) -> String {
        self.stderr_tail
            .lock()
            .map(|q| q.iter().cloned().collect::<Vec<_>>().join("\n"))
            .unwrap_or_default()
    }

    /// Kills the process at once and wakes the caller waiting on `req_id`.
    fn kill(&self, req_id: &str) {
        self.alive.store(false, Ordering::Release);
        if let Ok(mut guard) = self.child.lock()
            && let Some(c) = guard.as_mut()
        {
            let _ = c.kill();
        }
        self.remove_waiter(req_id);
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
            if !*done {
                let child_opt = self.child.lock().ok().and_then(|mut g| g.take());
                if let Some(mut c) = child_opt {
                    let _ = c.kill();
                    let _ = c.wait();
                }
            }
        }
        self.alive.store(false, Ordering::Release);
    }
}

/// One `process` or animation job sent to the worker. The cancel watchdog holds this very job, so a
/// late watchdog can never touch the job that runs after it.
struct ActiveJob {
    req_id: String,
    live: Arc<LiveWorker>,
    finished: (Mutex<bool>, Condvar),
    force_killed: AtomicBool,
    watchdog: AtomicBool,
}

impl ActiveJob {
    fn new(req_id: &str, live: &Arc<LiveWorker>) -> Arc<Self> {
        Arc::new(Self {
            req_id: req_id.to_string(),
            live: Arc::clone(live),
            finished: (Mutex::new(false), Condvar::new()),
            force_killed: AtomicBool::new(false),
            watchdog: AtomicBool::new(false),
        })
    }

    /// 发取消；`kill_after` 后任务仍未结束就强制结束引擎进程。
    /// Sends the cancel; kills the engine if the job is still running after `kill_after`.
    fn cancel(self: &Arc<Self>, kill_after: Duration) {
        let _ = self.live.send_json(&json!({ "cmd": "cancel", "req_id": self.req_id }));
        if self.watchdog.swap(true, Ordering::AcqRel) {
            return;
        }
        let job = Arc::clone(self);
        std::thread::Builder::new()
            .name("sp-worker-cancel-watchdog".into())
            .spawn(move || {
                let (lock, cv) = &job.finished;
                let done = lock.lock().unwrap();
                // `done` stays locked while killing: the job cannot finish (and the next one
                // cannot start) between the check and the kill.
                let (done, _) = cv.wait_timeout_while(done, kill_after, |d| !*d).unwrap();
                if !*done {
                    job.force_killed.store(true, Ordering::Release);
                    job.live.kill(&job.req_id);
                }
            })
            .ok();
    }

    fn finish(&self) {
        *self.finished.0.lock().unwrap() = true;
        self.finished.1.notify_all();
    }
}

struct WorkerInner {
    phase: String,
    warmed: Vec<String>,
    warm_error: Option<String>,
    last_activity: Instant,
    proc: Option<Arc<LiveWorker>>,
    active_job: Option<Arc<ActiveJob>>,
    animate_job: Option<Arc<ActiveJob>>,
    idle_thread_started: bool,
}

impl WorkerInner {
    fn status(&self) -> WorkerStatus {
        WorkerStatus {
            phase: self.phase.clone(),
            warmed: self.warmed.clone(),
            error: self.warm_error.clone(),
        }
    }

    /// 进程没了，装好的模型和预热错误一起作废 / The process is gone, and with it what it had loaded.
    fn clear_warmed(&mut self) {
        self.warmed.clear();
        self.warm_error = None;
    }
}

/// Manages a single lazily-spawned resident SuperPicky engine subprocess.
pub struct EngineWorker {
    inner: Mutex<WorkerInner>,
    slot: Arc<RunSlot>,
    cancel_kill_after: Duration,
    /// 动图任务两条消息之间最多等多久 / longest wait between two messages of an animation.
    animate_silence: Duration,
    next_req: AtomicU64,
    exiting: AtomicBool,
    exit_cv: (Mutex<bool>, Condvar),
}

impl EngineWorker {
    /// Shares `slot` with the one-shot runner, so only one cull or reset runs at a time.
    pub fn with_slot(slot: Arc<RunSlot>) -> Self {
        Self {
            slot,
            cancel_kill_after: CANCEL_KILL_TIMEOUT,
            animate_silence: IDENTIFY_TIMEOUT,
            inner: Mutex::new(WorkerInner {
                phase: "stopped".into(),
                warmed: Vec::new(),
                warm_error: None,
                last_activity: Instant::now(),
                proc: None,
                active_job: None,
                animate_job: None,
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
            g.clear_warmed();
        }
        g.status()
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
                            && !worker.slot.is_busy()
                            && g.last_activity.elapsed() >= IDLE_SLEEP_TIMEOUT;
                        if should_sleep {
                            g.phase = "stopped".into();
                            g.clear_warmed();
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
                g.clear_warmed();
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
                        on_status(g.status());
                        return;
                    }
                }

                {
                    let mut g = this.inner.lock().unwrap();
                    if g.phase != "busy" {
                        g.phase = "warming".into();
                    }
                    on_status(g.status());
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
                                let failed = (val["ok"].as_bool() == Some(false)).then(|| {
                                    val["error"].as_str().filter(|e| !e.is_empty()).unwrap_or("model warm-up failed").to_string()
                                });
                                if let Some(err) = &failed {
                                    live.push_stderr_line(format!("[warmup_done] {err}"));
                                }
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
                                g.warm_error = failed;
                                g.last_activity = Instant::now();
                                if g.phase != "busy" {
                                    g.phase = "ready".into();
                                }
                                on_status(g.status());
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
        let request = json!({
            "cmd": "identify",
            "image": image.to_string_lossy(),
            "options": {
                "top": opts.top.unwrap_or(5),
                "use_yolo": opts.use_yolo,
                "use_gps": opts.use_gps,
                "use_ebird": opts.use_ebird,
                "country": opts.country,
                "region": opts.region,
            }
        });
        let Some(mut reply) = self.call_birdid(cfg, "id", request)? else {
            return Ok(None);
        };
        serde_json::from_value(reply["result"].take())
            .map(Some)
            .map_err(|e| format!("invalid identify response: {e}"))
    }

    /// Answers one Lightroom plug-in request; returns the HTTP status and JSON body for it.
    /// 处理一次 Lightroom 插件请求，返回要回给它的 HTTP 状态码与 JSON。
    pub fn recognize(self: &Arc<Self>, cfg: &SuperPickyConfig, body: Value) -> Result<(u16, Value), String> {
        let request = json!({ "cmd": "recognize", "lang": cfg.lang, "body": body });
        let mut reply = self
            .call_birdid(cfg, "lr", request)?
            .ok_or("The bird ID engine could not be started")?;
        let status = reply["status"].as_u64().and_then(|s| u16::try_from(s).ok()).unwrap_or(200);
        Ok((status, reply["body"].take()))
    }

    /// Runs one burst-animation request (`animate_analyze` / `animate_render`), passing each
    /// `animate_progress` to `on_progress`, and returns the `animate_done` reply.
    /// The engine is told to stop when it goes silent, and is ended if it does not, so the slot is
    /// never freed while it is still working.
    /// 执行一次动图请求，进度逐条回调，返回结束帧。引擎太久没动静就让它停，停不下来就结束它，
    /// 绝不在它还在做的时候放开占用。
    pub fn animate(
        self: &Arc<Self>,
        cfg: &SuperPickyConfig,
        mut request: Value,
        cancelled: impl Fn() -> bool,
        mut on_progress: impl FnMut(u64, u64),
    ) -> Result<Value, String> {
        if !engine_supports(cfg, "animate") {
            return Err("unsupported".into());
        }
        let _slot = self.slot.acquire().ok_or("busy")?;
        let live = self.ensure_live(cfg)?;
        let req_id = self.next_id("anim");
        request["req_id"] = json!(req_id);
        let rx = live.register_waiter(&req_id);
        {
            let mut g = self.inner.lock().unwrap();
            g.phase = "busy".into();
        }
        let job = ActiveJob::new(&req_id, &live);
        let reply = live.send_json(&request).and_then(|()| {
            self.inner.lock().unwrap().animate_job = Some(Arc::clone(&job));
            // 任务登记前到达的取消找不到任务；请求发出后补发，引擎才认得
            // A cancel that came before the job was registered found nothing; send it after the request
            if cancelled() {
                self.cancel_animate();
            }
            let mut timed_out = false;
            loop {
                // 每条消息之间的上限 / the limit is between two messages, not for the whole job
                match rx.recv_timeout(self.animate_silence) {
                    Ok(v) if v["type"] == "animate_progress" => {
                        on_progress(v["done"].as_u64().unwrap_or(0), v["total"].as_u64().unwrap_or(0));
                    }
                    Ok(v) if timed_out && v["ok"] != true => break Err("timeout".to_string()),
                    Ok(v) => break Ok(v),
                    Err(mpsc::RecvTimeoutError::Timeout) => {
                        timed_out = true;
                        job.cancel(self.cancel_kill_after);
                    }
                    Err(mpsc::RecvTimeoutError::Disconnected) => {
                        let killed = job.force_killed.load(Ordering::Acquire);
                        break Err(if timed_out {
                            "timeout"
                        } else if killed {
                            "cancelled"
                        } else {
                            "engine exited"
                        }
                        .to_string());
                    }
                }
            }
        });
        job.finish();
        live.remove_waiter(&req_id);
        let mut g = self.inner.lock().unwrap();
        g.animate_job = None;
        g.last_activity = Instant::now();
        g.phase = if live.is_alive() { "ready".into() } else { "stopped".into() };
        reply
    }

    /// 停止正在做的动图任务 / stops the running animation job.
    pub fn cancel_animate(&self) {
        let job = self.inner.lock().unwrap().animate_job.clone();
        if let Some(job) = job {
            job.cancel(self.cancel_kill_after);
        }
    }

    /// Sends one bird-ID request and waits for its single reply. `Ok(None)`: the resident
    /// engine is unsupported, could not start, or died before answering.
    fn call_birdid(
        self: &Arc<Self>,
        cfg: &SuperPickyConfig,
        id_prefix: &str,
        mut request: Value,
    ) -> Result<Option<Value>, String> {
        if !engine_supports(cfg, "serve") {
            return Ok(None);
        }
        let Ok(live) = self.ensure_live(cfg) else {
            return Ok(None);
        };
        let req_id = self.next_id(id_prefix);
        request["req_id"] = json!(req_id);
        let rx = live.register_waiter(&req_id);
        if live.send_json(&request).is_err() {
            live.remove_waiter(&req_id);
            return Ok(None);
        }
        let reply = rx.recv_timeout(IDENTIFY_TIMEOUT);
        live.remove_waiter(&req_id);
        match reply {
            Ok(val) if val["ok"].as_bool() == Some(true) => {
                let mut g = self.inner.lock().unwrap();
                g.last_activity = Instant::now();
                if !g.warmed.iter().any(|w| w == "birdid") {
                    g.warmed.push("birdid".into());
                }
                if g.phase == "warming" {
                    g.phase = "ready".into();
                }
                Ok(Some(val))
            }
            Ok(val) => Err(val["error"].as_str().unwrap_or("Bird identification failed").to_string()),
            Err(mpsc::RecvTimeoutError::Timeout) => Err("Bird identification timed out".into()),
            Err(mpsc::RecvTimeoutError::Disconnected) => Ok(None),
        }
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
        // One cull or reset at a time, across this worker and the one-shot runner. Taken
        // first, so Stop works while the engine is still being probed; freed on every
        // return, so the `Ok(None)` fallback can take it again.
        let _slot = self.slot.acquire().ok_or("The culling engine is already running")?;
        if !engine_supports(cfg, "serve") {
            return Ok(None);
        }
        if !dir.is_dir() {
            return Err(format!("folder does not exist: {}", dir.display()));
        }

        check_mode_supported(cfg, opts)?;


        if opts.reset_first {
            on_event(&Event::Progress {
                done: 0,
                total: 0,
                current: String::new(),
                stage: Some("reset".into()),
            });
            SuperPickyRunner::run_reset_inner(cfg, dir, false, opts.allow_deep_reset)?;
            if self.slot.cancel_requested() {
                return Ok(Some(paused_before_start(&mut on_event)));
            }
        }

        let live = self.ensure_live(cfg);
        if self.slot.cancel_requested() {
            return Ok(Some(paused_before_start(&mut on_event)));
        }
        let Ok(live) = live else {
            return Ok(None);
        };

        let req_id = self.next_id("proc");
        let rx = live.register_waiter(&req_id);

        let mut argv: Vec<String> = vec![
            "process".into(),
            dir.to_string_lossy().into_owned(),
            "--jsonl".into(),
        ];
        for flag in run_flag_args(opts).into_iter().chain(run_mode_args(opts)) {
            argv.push(flag.to_string_lossy().into_owned());
        }

        let job = ActiveJob::new(&req_id, &live);
        {
            let mut g = self.inner.lock().unwrap();
            g.active_job = Some(Arc::clone(&job));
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
            g.active_job = None;
            g.phase = if live.is_alive() { "ready".into() } else { "stopped".into() };
            drop(g);
            job.finish();
            if self.slot.cancel_requested() {
                return Ok(Some(paused_before_start(&mut on_event)));
            }
            return Ok(None);
        }
        // Stop pressed just before `process` was sent: that cancel reached the engine too
        // early to match any job, so send it again.
        if self.slot.cancel_requested() {
            job.cancel(self.cancel_kill_after);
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

        job.finish();
        live.remove_waiter(&req_id);
        {
            let mut g = self.inner.lock().unwrap();
            g.active_job = None;
            g.last_activity = Instant::now();
            if live.is_alive() {
                g.phase = "ready".into();
                if !g.warmed.iter().any(|w| w == "cull") {
                    g.warmed.push("cull".into());
                }
                if matches!(&done_event, Some((status, _, _)) if status == "ok") {
                    g.warm_error = None;
                }
            } else {
                g.phase = "stopped".into();
                g.proc = None;
                g.clear_warmed();
            }
        }

        let stderr_tail = live.stderr_snapshot();
        let outcome = if let Some((status, report_db, summary)) = done_event {
            // A finished `done` wins even if the watchdog fired while the engine wound down.
            RunOutcome {
                status,
                report_db,
                summary,
                stderr_tail,
                force_killed: false,
            }
        } else if job.force_killed.load(Ordering::Acquire) {
            on_event(&Event::Done { status: "failed".into(), report_db: None, summary: None });
            let note = "The culling engine did not stop in time after cancel and was force-killed";
            RunOutcome {
                status: "failed".into(),
                report_db: None,
                summary: None,
                stderr_tail: if stderr_tail.is_empty() { note.into() } else { format!("{stderr_tail}\n{note}") },
                force_killed: true,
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

    /// 请求停止当前选片，不结束常驻引擎；15 秒内停不下来才强制结束。重置或启动引擎阶段
    /// 还没有任务，请求会记在共用占用标记里，到下一个检查点生效。
    ///
    /// Asks the running cull to stop without ending the worker (force-killed only if it does
    /// not stop in time). While the folder is being reset or the engine is starting, the
    /// request is remembered in the shared slot and honoured at the next checkpoint.
    pub fn cancel_process(&self) -> bool {
        let busy = self.slot.request_cancel();
        let job = self.inner.lock().unwrap().active_job.clone();
        if let Some(job) = job {
            job.cancel(self.cancel_kill_after);
            return true;
        }
        busy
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
            g.clear_warmed();
            g.active_job = None;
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

    /// 假常驻引擎的公共部分：`$LOG` 记录收到的命令；`process` 时发 start，之后按 `on_cancel`。
    /// A fake resident engine; `$LOG` lists what it was asked. `on_cancel` runs on `cancel`.
    #[cfg(unix)]
    fn fake_engine(name: &str, on_process: &str, on_cancel: &str) -> (std::path::PathBuf, std::path::PathBuf, SuperPickyConfig) {
        let dir = crate::superpicky_run::tests::tmp(name);
        let photos = dir.join("photos");
        std::fs::create_dir_all(&photos).unwrap();
        let body = format!(
            r#"#!/bin/sh
LOG='{log}'
echo "$1" >> "$LOG"
case "$1" in
  version) echo '{{"version":"5.0.0","api":1,"capabilities":["process","serve","animate"]}}'; exit 0;;
  reset) sleep 0.3; exit 0;;
  serve) ;;
  *) exit 1;;
esac
echo '{{"type":"ready"}}'
while read -r line; do
  id=$(printf '%s' "$line" | sed 's/.*"req_id":"\([^"]*\)".*/\1/')
  case "$line" in
    *'"cmd":"process"'*) echo job >> "$LOG"; echo '{{"req_id":"'$id'","event":"start","api":1,"version":"5","dir":"x","total":2}}'
      {on_process} ;;
    *'"cmd":"warmup"'*) echo warm >> "$LOG"
      if [ $(grep -c warm "$LOG") -gt 1 ]; then echo '{{"req_id":"'$id'","type":"warmup_done","ok":true,"warmed":["cull"]}}'
      else echo '{{"req_id":"'$id'","type":"warmup_done","ok":false,"warmed":[],"error":"cull: no DLL"}}'; fi ;;
    *'"cmd":"animate_render"'*) echo anim >> "$LOG" ;;
    *'"cmd":"cancel"'*) echo cancel >> "$LOG"
      {on_cancel} ;;
    *'"cmd":"shutdown"'*) exit 0;;
  esac
done
"#,
            log = dir.join("log").display()
        );
        let script = crate::superpicky_run::tests::write_script(&dir, "fake.sh", &body);
        let cfg = SuperPickyConfig { program: script.to_string_lossy().into_owned(), prefix_args: vec![], lang: None };
        (dir, photos, cfg)
    }

    #[cfg(unix)]
    const FINISH_OK: &str = r#"echo '{"req_id":"'$id'","event":"done","status":"ok"}'; echo '{"req_id":"'$id'","type":"process_exit","exit_code":0}'"#;
    #[cfg(unix)]
    const FINISH_PAUSED: &str = r#"echo '{"req_id":"'$id'","event":"done","status":"paused"}'; echo '{"req_id":"'$id'","type":"process_exit","exit_code":130}'"#;

    #[cfg(unix)]
    fn worker(kill_after_ms: u64) -> (Arc<EngineWorker>, Arc<RunSlot>) {
        worker_with(kill_after_ms, 120_000)
    }

    #[cfg(unix)]
    fn worker_with(kill_after_ms: u64, silence_ms: u64) -> (Arc<EngineWorker>, Arc<RunSlot>) {
        let slot: Arc<RunSlot> = Arc::default();
        let mut w = EngineWorker::with_slot(Arc::clone(&slot));
        w.cancel_kill_after = Duration::from_millis(kill_after_ms);
        w.animate_silence = Duration::from_millis(silence_ms);
        (Arc::new(w), slot)
    }

    /// 模型装不进来时，进程活着也不能只说「已就绪」/ Alive but without its models is not simply ready.
    #[cfg(unix)]
    #[test]
    fn a_failed_warmup_is_reported_until_one_works() {
        let (dir, _photos, cfg) = fake_engine("w-warm-fail", FINISH_OK, "");
        let (w, _slot) = worker(5000);
        let warm = || {
            let (tx, rx) = mpsc::channel();
            w.warmup(cfg.clone(), vec!["cull".into()], move |s| { let _ = tx.send(s); });
            rx.iter().last().unwrap()
        };
        let bad = warm();
        assert_eq!((bad.phase.as_str(), bad.error.as_deref()), ("ready", Some("cull: no DLL")));
        assert_eq!(w.status().error.as_deref(), Some("cull: no DLL"));
        let good = warm();
        assert_eq!((good.phase.as_str(), good.error), ("ready", None));
        w.shutdown_on_exit();
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// 取消点在任务登记之前：登记时补发，引擎收到请求之后才收到取消。
    /// A cancel that arrived before the job was registered is sent right after the request.
    #[cfg(unix)]
    #[test]
    fn animation_cancelled_before_registration_still_reaches_the_engine() {
        let cancelled = r#"echo '{"req_id":"'$id'","type":"animate_done","ok":false,"error":"cancelled"}'"#;
        let (dir, _photos, cfg) = fake_engine("w-anim-cancel", FINISH_OK, cancelled);
        let (w, slot) = worker(5000);
        let reply = w.animate(&cfg, json!({ "cmd": "animate_render" }), || true, |_, _| {}).unwrap();
        assert_eq!(reply["error"], "cancelled");
        let log = std::fs::read_to_string(dir.join("log")).unwrap();
        assert!(log.find("anim").unwrap() < log.find("cancel").unwrap(), "{log}");
        assert!(!slot.is_busy());
        w.shutdown_on_exit();
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// 引擎长时间不出声：先发取消，它照做就留着继续用；占用标记等它停下才放开。
    /// A silent engine is asked to stop first; the slot is only freed once it has.
    #[cfg(unix)]
    #[test]
    fn a_silent_animation_is_cancelled_before_the_slot_is_freed() {
        let cancelled = r#"echo '{"req_id":"'$id'","type":"animate_done","ok":false,"error":"cancelled"}'"#;
        let (dir, _photos, cfg) = fake_engine("w-anim-timeout", FINISH_OK, cancelled);
        let (w, slot) = worker_with(5000, 300);
        let reply = w.animate(&cfg, json!({ "cmd": "animate_render" }), || false, |_, _| {});
        assert_eq!(reply, Err("timeout".into()));
        assert!(std::fs::read_to_string(dir.join("log")).unwrap().contains("cancel"));
        assert!(!slot.is_busy());
        assert_eq!(w.status().phase, "ready");
        w.shutdown_on_exit();
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// 取消也不理的引擎要结束掉，否则下次一直是「忙」/ An engine that ignores the cancel is ended.
    #[cfg(unix)]
    #[test]
    fn an_animation_that_ignores_cancel_ends_the_engine() {
        let (dir, _photos, cfg) = fake_engine("w-anim-hang", FINISH_OK, "");
        let (w, slot) = worker_with(200, 300);
        let reply = w.animate(&cfg, json!({ "cmd": "animate_render" }), || false, |_, _| {});
        assert_eq!(reply, Err("timeout".into()));
        assert_eq!(w.status().phase, "stopped");
        assert!(!slot.is_busy());
        w.shutdown_on_exit();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn cancel_during_reset_never_sends_the_job() {
        let (dir, photos, cfg) = fake_engine("w-cancel-reset", FINISH_OK, "");
        let (w, slot) = worker(5000);
        let opts = RunOptions { reset_first: true, ..Default::default() };
        let mut last = None;
        let out = w
            .run_process(&cfg, &photos, &opts, |ev| {
                if matches!(ev, Event::Progress { .. }) {
                    assert!(w.cancel_process());
                }
                last = Some(ev.clone());
            })
            .unwrap()
            .unwrap();
        assert_eq!(out.status, "paused");
        assert!(matches!(last, Some(Event::Done { status, .. }) if status == "paused"));
        let log = std::fs::read_to_string(dir.join("log")).unwrap();
        assert!(log.contains("reset") && !log.contains("job"), "{log}");
        assert!(!slot.is_busy());
        w.shutdown_on_exit();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn engine_that_ignores_cancel_is_killed_and_the_next_run_works() {
        let (dir, photos, cfg) = fake_engine("w-cancel-kill", &format!("[ $(grep -c job \"$LOG\") -gt 1 ] && {{ {FINISH_OK}; }}"), "");
        let (w, _slot) = worker(300);
        let cancel_on_start = |ev: &Event| {
            if matches!(ev, Event::Start { .. }) {
                assert!(w.cancel_process());
            }
        };
        let t = Instant::now();
        let out = w.run_process(&cfg, &photos, &RunOptions::default(), cancel_on_start).unwrap().unwrap();
        assert!(out.force_killed, "{out:?}");
        assert!(t.elapsed() < Duration::from_secs(10));
        assert_eq!(w.status().phase, "stopped");
        let out = w.run_process(&cfg, &photos, &RunOptions::default(), |_| {}).unwrap().unwrap();
        assert_eq!((out.status.as_str(), out.force_killed), ("ok", false));
        w.shutdown_on_exit();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn a_late_watchdog_does_not_touch_the_next_job() {
        // Job 1 stops when asked; job 2 outlasts job 1's watchdog.
        let on_process = format!("[ $(grep -c job \"$LOG\") -gt 1 ] && {{ sleep 0.8; {FINISH_OK}; }}");
        let (dir, photos, cfg) = fake_engine("w-watchdog", &on_process, FINISH_PAUSED);
        let (w, _slot) = worker(400);
        let out = w
            .run_process(&cfg, &photos, &RunOptions::default(), |ev| {
                if matches!(ev, Event::Start { .. }) {
                    w.cancel_process();
                }
            })
            .unwrap()
            .unwrap();
        assert_eq!((out.status.as_str(), out.force_killed), ("paused", false));
        let out = w.run_process(&cfg, &photos, &RunOptions::default(), |_| {}).unwrap().unwrap();
        assert_eq!((out.status.as_str(), out.force_killed), ("ok", false));
        w.shutdown_on_exit();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn reset_is_refused_while_the_worker_culls_and_fallback_can_run() {
        let (dir, photos, cfg) = fake_engine("w-exclusive", FINISH_OK, "");
        let (w, slot) = worker(5000);
        let runner = SuperPickyRunner::with_slot(Arc::clone(&slot));
        let mut refused = None;
        w.run_process(&cfg, &photos, &RunOptions::default(), |ev| {
            if matches!(ev, Event::Start { .. }) {
                refused = Some(runner.reset(&cfg, &photos, false, false));
            }
        })
        .unwrap()
        .unwrap();
        assert!(refused.unwrap().is_err());
        w.shutdown_on_exit();
        // The worker cannot start any more: `None`, and the one-shot path is not blocked.
        assert!(w.run_process(&cfg, &photos, &RunOptions::default(), |_| {}).unwrap().is_none());
        assert!(runner.reset(&cfg, &photos, false, false).is_ok());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn initial_status_is_stopped_and_cancel_returns_false() {
        let w = EngineWorker::with_slot(Arc::default());
        assert_eq!(w.status(), WorkerStatus::stopped());
        assert!(!w.cancel_process());
        w.shutdown_on_exit();
        assert_eq!(w.status(), WorkerStatus::stopped());
    }

    #[test]
    fn shutdown_kills_hung_child_even_after_stdout_eof_without_deadlock() {
        // Simulate a child that sends ready, closes stdout (so stdout reader exits and
        // enters child-exit wait), and then keeps running/sleeping ignoring shutdown.
        let mut cmd = if cfg!(windows) {
            let mut c = std::process::Command::new("python");
            c.args([
                "-c",
                "import sys, time; print('{\"type\":\"ready\"}', flush=True); sys.stdout.close(); time.sleep(30)",
            ]);
            c
        } else {
            let mut c = std::process::Command::new("sh");
            c.args([
                "-c",
                "printf '{\"type\":\"ready\"}\\n'; exec 1>&-; sleep 30",
            ]);
            c
        };
        cmd.stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        let mut child = cmd.spawn().expect("spawn mock hung child");
        let stdin = child.stdin.take();
        let stdout = child.stdout.take().unwrap();

        let (ready_tx, ready_rx) = mpsc::channel::<bool>();
        let worker = Arc::new(LiveWorker {
            stdin: Mutex::new(stdin),
            child: Mutex::new(Some(child)),
            waiters: Mutex::new(HashMap::new()),
            stderr_tail: Mutex::new(VecDeque::new()),
            alive: AtomicBool::new(true),
            exited: (Mutex::new(false), Condvar::new()),
        });

        let out_worker = Arc::clone(&worker);
        let handle = std::thread::spawn(move || {
            let mut reader = BufReader::new(stdout);
            while let Ok((line, truncated, eof)) =
                read_line_capped(&mut reader, STDOUT_MAX_LINE_BYTES)
            {
                if !truncated
                    && let Ok(val) = serde_json::from_str::<Value>(line.trim())
                    && val.get("type").and_then(|v| v.as_str()) == Some("ready")
                {
                    let _ = ready_tx.send(true);
                }
                if eof {
                    break;
                }
            }
            out_worker.alive.store(false, Ordering::Release);
            loop {
                let exited_now = match out_worker.child.lock() {
                    Ok(mut c_guard) => match c_guard.as_mut() {
                        Some(c) => match c.try_wait() {
                            Ok(Some(_)) | Err(_) => true,
                            Ok(None) => false,
                        },
                        None => true,
                    },
                    Err(_) => true,
                };
                if exited_now {
                    break;
                }
                std::thread::sleep(Duration::from_millis(20));
            }
            let (lock, cv) = &out_worker.exited;
            if let Ok(mut done) = lock.lock() {
                *done = true;
                cv.notify_all();
            }
        });

        // 忙碌的 CI 机器上 Python 启动可能超过 5 秒 / Python can take over 5 s to start on a busy CI runner.
        assert_eq!(ready_rx.recv_timeout(Duration::from_secs(30)), Ok(true));
        // Give stdout thread a moment to see EOF and enter the wait loop.
        std::thread::sleep(Duration::from_millis(80));

        let start = Instant::now();
        worker.shutdown(Duration::from_millis(200));
        let elapsed = start.elapsed();
        assert!(
            elapsed < Duration::from_secs(3),
            "shutdown deadlocked or took too long: {elapsed:?}"
        );
        assert!(!worker.is_alive());
        handle.join().expect("stdout thread should exit cleanly");
    }

    fn python_cfg(script: &str) -> SuperPickyConfig {
        SuperPickyConfig {
            program: if cfg!(windows) { "python" } else { "python3" }.into(),
            prefix_args: vec!["-u".into(), "-c".into(), script.into()],
            lang: None,
        }
    }

    #[test]
    fn worker_keeps_stderr_pipe_open_after_non_utf8_gbk_output() {
        // Reproduces the Windows DirectML + Chinese OS failure: a C++ library writes raw GBK
        // bytes to stderr during startup/warmup. Previously `BufRead::lines().map_while(Result::ok)`
        // exited on InvalidData and closed the stderr pipe, causing subsequent Python print()
        // writes to raise OSError [Errno 22] Invalid argument (or BrokenPipeError on POSIX).
        let script = r#"
import json, sys
sys.stderr.buffer.write(b"DirectML \xb2\xce\xca\xfd\xb4\xed\xce\xf3\n")
sys.stderr.buffer.flush()
sys.stdout.write(json.dumps({"type": "ready"}) + "\n")
sys.stdout.flush()
for raw in sys.stdin:
    msg = json.loads(raw)
    if msg.get("cmd") == "shutdown":
        break
    req_id = msg.get("req_id")
    err = None
    try:
        # Exceed pipe buffer (>64 KiB) so a closed read end always triggers an OSError.
        for i in range(128):
            sys.stderr.write(f"after-gbk-marker-{i:03d} " + ("x" * 1024) + "\n")
        sys.stderr.flush()
    except OSError as exc:
        err = str(exc)
    sys.stdout.write(json.dumps({"req_id": req_id, "ok": err is None, "err": err}) + "\n")
    sys.stdout.flush()
"#;
        let cfg = python_cfg(script);
        let live = LiveWorker::spawn(&cfg).expect("spawn worker with GBK stderr");
        let rx = live.register_waiter("gbk-1");
        live.send_json(&json!({ "cmd": "ping", "req_id": "gbk-1" }))
            .expect("send ping");
        let reply = rx
            .recv_timeout(Duration::from_secs(10))
            .expect("receive ping reply");
        assert_eq!(reply.get("ok").and_then(|v| v.as_bool()), Some(true), "{reply}");

        // Wait briefly for stderr thread to drain the tail.
        let mut tail = String::new();
        for _ in 0..20 {
            tail = live.stderr_snapshot();
            if tail.contains("after-gbk-marker-127") {
                break;
            }
            std::thread::sleep(Duration::from_millis(25));
        }
        assert!(tail.contains("DirectML "), "missing GBK prefix in stderr tail: {tail}");
        assert!(tail.contains("after-gbk-marker-127"), "stderr reader stopped early: {tail}");
        live.shutdown(Duration::from_secs(2));
    }

    #[test]
    fn worker_survives_non_utf8_noise_line_on_stdout() {
        let script = r#"
import json, sys
sys.stdout.write(json.dumps({"type": "ready"}) + "\n")
sys.stdout.flush()
for raw in sys.stdin:
    msg = json.loads(raw)
    if msg.get("cmd") == "shutdown":
        break
    req_id = msg.get("req_id")
    sys.stdout.buffer.write(b"stray gbk \xb2\xce\xca\xfd\xb4\xed\xce\xf3\n")
    sys.stdout.buffer.flush()
    sys.stdout.write(json.dumps({"req_id": req_id, "ok": True}) + "\n")
    sys.stdout.flush()
"#;
        let cfg = python_cfg(script);
        let live = LiveWorker::spawn(&cfg).expect("spawn worker with noisy stdout");
        let rx = live.register_waiter("noise-1");
        live.send_json(&json!({ "cmd": "ping", "req_id": "noise-1" }))
            .expect("send ping");
        let reply = rx
            .recv_timeout(Duration::from_secs(10))
            .expect("receive reply after non-UTF-8 noise");
        assert_eq!(reply.get("ok").and_then(|v| v.as_bool()), Some(true), "{reply}");
        assert!(live.is_alive());
        live.shutdown(Duration::from_secs(2));
    }
}
