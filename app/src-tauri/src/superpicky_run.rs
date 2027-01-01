//! Subprocess runner for SuperPicky CLI (`--cli process --jsonl`).
//!
//! Spawns SuperPicky without a shell, streams JSON Lines events from stdout
//! (with 64 KiB line cap and 100 ms progress throttling), retains the last 200
//! lines of stderr for error reporting, and supports cooperative cancellation
//! over stdin (`cancel\n` + EOF) with a 15-second force-kill fallback.

use std::collections::{HashMap, VecDeque};
use std::ffi::OsString;
use std::io::{self, BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

const MAX_LINE_BYTES: usize = 64 * 1024;
const STDERR_TAIL_LINES: usize = 200;
const PROGRESS_THROTTLE: Duration = Duration::from_millis(100);
// A cold first launch (fresh .pyc compile, Gatekeeper check of a new sidecar) can take
// well over 10 s; a timeout is reported as "needs upgrade", so leave generous room.
const PROBE_TIMEOUT: Duration = Duration::from_secs(30);
pub(crate) const CANCEL_KILL_TIMEOUT: Duration = Duration::from_secs(15);
const EXIT_WAIT_TIMEOUT: Duration = Duration::from_secs(3);

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SuperPickyConfig {
    pub program: String,
    #[serde(default)]
    pub prefix_args: Vec<String>,
    /// Birdsville's UI language (`en` / `zh-CN` / `zh-TW`). Passed as the engine's global
    /// `--lang` so its messages, setting labels and new folder names match Birdsville; only
    /// sent when the engine reports the `lang` capability (older engines would reject it).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lang: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProbeResult {
    pub version: String,
    pub api: u32,
    #[serde(default)]
    pub capabilities: Vec<String>,
    pub program: String,
    pub prefix_args: Vec<String>,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum ProbeStatus {
    Ready {
        version: String,
        api: u32,
        capabilities: Vec<String>,
        program: String,
        prefix_args: Vec<String>,
    },
    NotInstalled {
        path: String,
    },
    NeedsUpgrade {
        path: String,
        detail: String,
    },
}

#[derive(Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct RunOptions {
    /// Default false (`--no-organize`): keep photos in place.
    #[serde(default)]
    pub organize: bool,
    /// Pass `-i` (auto bird species identification).
    #[serde(default)]
    pub auto_identify: bool,
    /// `Some(true)` -> `--flight`, `Some(false)` -> `--no-flight`, `None` -> use SuperPicky's saved setting.
    #[serde(default)]
    pub flight: Option<bool>,
    /// Pass `--resume` to continue from an existing checkpoint.
    #[serde(default)]
    pub resume: bool,
    /// Pass `--incremental`: cull only photos without results, leave existing ones alone.
    #[serde(default)]
    pub incremental: bool,
    /// Run `reset <dir> --yes` before `process` to clear previous SuperPicky results and re-cull.
    #[serde(default)]
    pub reset_first: bool,
    /// The user confirmed resetting a folder deeper than one day's photos (`reset --allow-deep`).
    #[serde(default)]
    pub allow_deep_reset: bool,
}

/// 导出类型：HTML 报告或 eBird CSV 清单。
/// Export kind: HTML report or eBird CSV checklist.
#[derive(Deserialize, Clone, Copy, Debug)]
#[serde(rename_all = "camelCase")]
pub enum ExportKind {
    Report,
    Ebird,
}

/// 导出命令选项（camelCase 对应前端参数）。
/// Options for the export command (camelCase for the front end).
#[derive(Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct ExportOptions {
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub text_only: bool,
    #[serde(default)]
    pub location: Option<String>,
    #[serde(default)]
    pub country: Option<String>,
    #[serde(default)]
    pub include_gps: bool,
    #[serde(default)]
    pub force: bool,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FolderSpStatus {
    pub has_report_db: bool,
    pub has_checkpoint: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RunSummary {
    pub total: Option<usize>,
    pub picked: Option<usize>,
    pub rejected: Option<usize>,
    pub failed: Option<usize>,
    /// Count per star rating, keys `"3"`, `"2"`, `"1"`, `"0"` (engine `log-events`).
    #[serde(default)]
    pub stars: Option<HashMap<String, usize>>,
    #[serde(default, alias = "no_bird")]
    pub no_bird: Option<usize>,
    #[serde(default)]
    pub flying: Option<usize>,
    /// Burst groups found.
    #[serde(default)]
    pub bursts: Option<usize>,
    #[serde(default, alias = "elapsed_sec")]
    pub elapsed_sec: Option<u64>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(tag = "event", rename_all = "camelCase")]
pub enum Event {
    Start {
        api: u32,
        version: String,
        dir: String,
        total: usize,
    },
    Progress {
        done: usize,
        total: usize,
        #[serde(default)]
        current: String,
        #[serde(default)]
        stage: Option<String>,
    },
    Warning {
        message: String,
        #[serde(default)]
        file: Option<String>,
    },
    /// An ordinary processing log line (engine `log-events`); level `info` or `success`.
    Log {
        #[serde(default)]
        level: String,
        message: String,
    },
    /// Live YOLO bird crop preview frame (base64 JPEG data URI + focus/rating metadata).
    Preview {
        image: String,
        #[serde(default)]
        focus: Option<String>,
        #[serde(default)]
        rating: Option<i32>,
        #[serde(default)]
        file: Option<String>,
    },
    Error {
        message: String,
        #[serde(default)]
        fatal: bool,
        #[serde(default)]
        file: Option<String>,
    },
    Done {
        status: String,
        #[serde(default, alias = "report_db")]
        report_db: Option<String>,
        #[serde(default)]
        summary: Option<RunSummary>,
    },
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RunOutcome {
    pub status: String,
    pub report_db: Option<String>,
    pub summary: Option<RunSummary>,
    pub stderr_tail: String,
    pub force_killed: bool,
}

/// Where the bundled engine lives for a given Birdsville executable path.
/// macOS: <App>.app/Contents/Resources/engine/SuperPickyEngine/SuperPickyEngine
/// Windows: <exe dir>\engine\SuperPickyEngine\SuperPickyEngine.exe
/// Other platforms: None.
pub fn bundled_engine_path(current_exe: &Path) -> Option<PathBuf> {
    #[cfg(target_os = "macos")]
    {
        Some(
            current_exe
                .parent()?
                .parent()?
                .join("Resources/engine/SuperPickyEngine/SuperPickyEngine"),
        )
    }
    #[cfg(target_os = "windows")]
    {
        Some(
            current_exe
                .parent()?
                .join("engine")
                .join("SuperPickyEngine")
                .join("SuperPickyEngine.exe"),
        )
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = current_exe;
        None
    }
}

/// Pure resolution used by `resolve_config`; every input is passed in so tests need no
/// global env or real install.
/// - `override_program` / `override_args`: values of SUPERPICKY_ENGINE / SUPERPICKY_ENGINE_ARGS,
///   already filtered to None in release builds by the caller.
/// - `bundled`: result of `bundled_engine_path`.
/// - `bundled_exists`: whether that file exists.
pub fn select_engine(
    override_program: Option<&str>,
    override_args: Option<&str>,
    bundled: Option<&Path>,
    bundled_exists: bool,
) -> (String, Vec<String>) {
    if let Some(prog) = override_program.map(str::trim).filter(|s| !s.is_empty()) {
        let args = override_args
            .map(|a| a.split_whitespace().map(str::to_string).collect())
            .unwrap_or_default();
        return (prog.to_string(), args);
    }
    let _ = bundled_exists;
    match bundled {
        Some(path) => (path.to_string_lossy().into_owned(), Vec::new()),
        None => (String::new(), Vec::new()),
    }
}

/// Resolves the platform-default SuperPicky executable and prefix arguments.
#[allow(dead_code)]
pub fn default_config() -> SuperPickyConfig {
    resolve_config(None)
}

/// Resolves the active SuperPicky engine configuration.
/// Frontend-provided `program` and `prefix_args` are ignored; only `lang` is preserved.
pub fn resolve_config(cfg: Option<SuperPickyConfig>) -> SuperPickyConfig {
    let lang = cfg.and_then(|c| c.lang);
    let (ovr_prog, ovr_args) = if cfg!(debug_assertions) {
        (
            std::env::var("SUPERPICKY_ENGINE").ok(),
            std::env::var("SUPERPICKY_ENGINE_ARGS").ok(),
        )
    } else {
        (None, None)
    };
    let bundled = std::env::current_exe()
        .ok()
        .and_then(|exe| bundled_engine_path(&exe));
    let exists = bundled.as_deref().is_some_and(Path::is_file);
    let (program, prefix_args) =
        select_engine(ovr_prog.as_deref(), ovr_args.as_deref(), bundled.as_deref(), exists);
    SuperPickyConfig { program, prefix_args, lang }
}

/// Checks whether `dir/.superpicky/resume_state.json` contains a resumable checkpoint
/// (`version == 1`, `status == "running"`, non-empty `pending_prefixes`).
pub fn has_resume_checkpoint(dir: &Path) -> bool {
    let path = dir.join(".superpicky").join("resume_state.json");
    let Ok(text) = std::fs::read_to_string(path) else {
        return false;
    };
    let Ok(val) = serde_json::from_str::<serde_json::Value>(&text) else {
        return false;
    };
    let ver_ok = val.get("version").and_then(|v| v.as_u64()) == Some(1);
    let status_ok = val.get("status").and_then(|v| v.as_str()) == Some("running");
    let pending_ok = val
        .get("pending_prefixes")
        .and_then(|v| v.as_array())
        .is_some_and(|a| !a.is_empty());
    ver_ok && status_ok && pending_ok
}

/// Inspects whether `dir` already has SuperPicky output (`report.db`) and/or a resumable checkpoint.
pub fn folder_status(dir: &Path) -> FolderSpStatus {
    FolderSpStatus {
        has_report_db: dir.join(".superpicky").join("report.db").is_file(),
        has_checkpoint: has_resume_checkpoint(dir),
    }
}

/// Pure JSONL event parser. Unknown events, invalid JSON, or missing required fields return `None`.
pub fn parse_event(line: &str) -> Option<Event> {
    let trimmed = line.trim();
    if trimmed.is_empty() || !trimmed.starts_with('{') {
        return None;
    }
    serde_json::from_str::<Event>(trimmed).ok()
}

/// Reads one `\n`-terminated line up to `max_bytes`. Returns `(line, truncated, reached_eof)`.
/// Decodes bytes with lossy UTF-8 so non-UTF-8 output (e.g. GBK system/DirectML messages on
/// Windows) never aborts the reader or closes the pipe.
pub(crate) fn read_line_capped<R: BufRead>(reader: &mut R, max_bytes: usize) -> io::Result<(String, bool, bool)> {
    let mut buf = Vec::new();
    let mut truncated = false;
    loop {
        let avail = match reader.fill_buf() {
            Ok(b) => b,
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(e),
        };
        if avail.is_empty() {
            if buf.last() == Some(&b'\r') {
                buf.pop();
            }
            let s = String::from_utf8_lossy(&buf).into_owned();
            return Ok((s, truncated, true));
        }
        if let Some(pos) = avail.iter().position(|&b| b == b'\n') {
            let take = &avail[..pos];
            if buf.len() < max_bytes {
                let rem = max_bytes - buf.len();
                if take.len() > rem {
                    buf.extend_from_slice(&take[..rem]);
                    truncated = true;
                } else {
                    buf.extend_from_slice(take);
                }
            } else {
                truncated = true;
            }
            reader.consume(pos + 1);
            if buf.last() == Some(&b'\r') {
                buf.pop();
            }
            let s = String::from_utf8_lossy(&buf).into_owned();
            return Ok((s, truncated, false));
        } else {
            let n = avail.len();
            if buf.len() < max_bytes {
                let rem = max_bytes - buf.len();
                if n > rem {
                    buf.extend_from_slice(&avail[..rem]);
                    truncated = true;
                } else {
                    buf.extend_from_slice(avail);
                }
            } else {
                truncated = true;
            }
            reader.consume(n);
        }
    }
}

/// Capabilities each engine (program + prefix arguments) reported from `version --json`,
/// filled by every successful [`probe`]. Lets commands add `--lang` only when supported.
type CapabilityCache = Mutex<HashMap<(String, Vec<String>), Vec<String>>>;

fn capability_cache() -> &'static CapabilityCache {
    static CACHE: OnceLock<CapabilityCache> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Whether the engine reports `cap`, probing it once (30 s timeout) when not yet known.
/// A failed probe counts as unsupported; the real command then reports the problem.
pub fn engine_supports(cfg: &SuperPickyConfig, cap: &str) -> bool {
    let key = (cfg.program.clone(), cfg.prefix_args.clone());
    if let Some(caps) = capability_cache().lock().unwrap().get(&key) {
        return caps.iter().any(|c| c == cap);
    }
    match probe(cfg) {
        Ok(r) => r.capabilities.iter().any(|c| c == cap),
        Err(_) => false,
    }
}

/// The arguments that start every engine command: prefix arguments, then `--lang <lang>`
/// when a language is set and the engine supports it (it must come first, see the engine's
/// `split_global_lang`).
pub fn engine_lead_args(cfg: &SuperPickyConfig) -> Vec<OsString> {
    let mut args: Vec<OsString> = cfg.prefix_args.iter().map(OsString::from).collect();
    if let Some(lang) = cfg.lang.as_deref().map(str::trim).filter(|l| !l.is_empty())
        && engine_supports(cfg, "lang")
    {
        args.push("--lang".into());
        args.push(lang.into());
    }
    args
}

/// A `Command` for the engine with its lead arguments (see [`engine_lead_args`]), the path of
/// the app's ExifTool and, on Windows, no console window. Callers add the subcommand and pipes.
pub fn engine_command(cfg: &SuperPickyConfig) -> Command {
    let mut cmd = Command::new(&cfg.program);
    cmd.args(engine_lead_args(cfg));
    if let Some(p) = crate::exiftool::own_exiftool() {
        cmd.env("SUPERPICKY_EXIFTOOL", p);
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

/// The `process` flags shared by a real run and `--plan`.
pub fn run_flag_args(opts: &RunOptions) -> Vec<OsString> {
    let mut args: Vec<OsString> = Vec::new();
    if !opts.organize {
        args.push("--no-organize".into());
    }
    if opts.auto_identify {
        args.push("-i".into());
    }
    match opts.flight {
        Some(true) => args.push("--flight".into()),
        Some(false) => args.push("--no-flight".into()),
        None => {}
    }
    args
}

/// The flag that picks what a real run works on: continue a stopped batch, only new
/// photos, or (no flag) the whole folder. Not used by `--plan`.
pub fn run_mode_args(opts: &RunOptions) -> Vec<OsString> {
    if opts.reset_first {
        return Vec::new();
    }
    if opts.resume {
        return vec!["--resume".into()];
    }
    if opts.incremental {
        return vec!["--incremental".into()];
    }
    Vec::new()
}

/// An engine without `--incremental` would cull the whole folder and overwrite manual
/// ratings, so refuse instead of falling back.
pub fn check_mode_supported(cfg: &SuperPickyConfig, opts: &RunOptions) -> Result<(), String> {
    if opts.incremental && !opts.resume && !opts.reset_first && !engine_supports(cfg, "incremental") {
        return Err("The culling engine cannot cull only new photos; please reinstall SuperPicky".into());
    }
    Ok(())
}

/// Classifies SuperPicky availability into `Ready`, `NotInstalled`, or `NeedsUpgrade`.
pub fn probe_status(cfg: &SuperPickyConfig) -> ProbeStatus {
    let prog = cfg.program.trim();
    if prog.is_empty() || (prog.contains(std::path::MAIN_SEPARATOR) && !Path::new(prog).is_file()) {
        return ProbeStatus::NotInstalled {
            path: prog.to_string(),
        };
    }
    match probe(cfg) {
        Ok(r) => ProbeStatus::Ready {
            version: r.version,
            api: r.api,
            capabilities: r.capabilities,
            program: r.program,
            prefix_args: r.prefix_args,
        },
        Err(detail) => {
            if detail.contains("No such file") || detail.contains("cannot find the file") || detail.contains("not found") {
                ProbeStatus::NotInstalled {
                    path: prog.to_string(),
                }
            } else {
                ProbeStatus::NeedsUpgrade {
                    path: prog.to_string(),
                    detail,
                }
            }
        }
    }
}

/// Probes SuperPicky via `version --json` with a 10-second timeout.
pub fn probe(cfg: &SuperPickyConfig) -> Result<ProbeResult, String> {
    if cfg.program.trim().is_empty() {
        return Err("culling engine path is not configured".into());
    }
    if cfg.program.contains(std::path::MAIN_SEPARATOR) && !Path::new(&cfg.program).is_file() {
        return Err(format!("culling engine not found: {}", cfg.program));
    }

    let mut cmd = Command::new(&cfg.program);
    cmd.args(&cfg.prefix_args)
        .arg("version")
        .arg("--json")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("failed to start the culling engine ({}): {e}", cfg.program))?;

    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let out_handle = std::thread::spawn(move || crate::superpicky_writeback::read_lossy(stdout));
    let err_handle = std::thread::spawn(move || crate::superpicky_writeback::read_lossy(stderr));

    let start = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(st)) => break st,
            Ok(None) => {
                if start.elapsed() >= PROBE_TIMEOUT {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err("culling engine version check timed out (30s)".into());
                }
                std::thread::sleep(Duration::from_millis(25));
            }
            Err(e) => return Err(format!("failed waiting for the culling engine: {e}")),
        }
    };

    let out_str = out_handle.join().unwrap_or_default();
    let err_str = err_handle.join().unwrap_or_default();

    if !status.success() {
        let detail = err_str.trim();
        return Err(if detail.is_empty() {
            format!("The culling engine exited with status {status}; please reinstall SuperPicky")
        } else {
            format!("culling engine version check failed ({status}): {detail}")
        });
    }

    #[derive(Deserialize)]
    struct WireVersion {
        version: String,
        api: u32,
        #[serde(default)]
        capabilities: Vec<String>,
    }

    let parsed = out_str
        .lines()
        .find_map(|line| serde_json::from_str::<WireVersion>(line.trim()).ok())
        .ok_or_else(|| "The culling engine does not support --cli version --json; please reinstall SuperPicky".to_string())?;

    if parsed.api < 1 {
        return Err(format!(
            "The culling engine CLI API version {} is too old; please reinstall SuperPicky",
            parsed.api
        ));
    }

    capability_cache().lock().unwrap().insert(
        (cfg.program.clone(), cfg.prefix_args.clone()),
        parsed.capabilities.clone(),
    );
    Ok(ProbeResult {
        version: parsed.version,
        api: parsed.api,
        capabilities: parsed.capabilities,
        program: cfg.program.clone(),
        prefix_args: cfg.prefix_args.clone(),
    })
}

/// 选片 / 重置的唯一占用标记，由常驻引擎与一次性进程两条路径共用；同时记住「已请求取消」，
/// 这样在重置或启动引擎阶段（还没有任务可取消）点停止也不会丢。
///
/// The one slot for culling and reset, shared by the resident worker and the one-shot
/// runner. It also remembers a cancel request, so pressing Stop while the folder is being
/// reset or the engine is starting (nothing to cancel yet) is not lost.
#[derive(Default)]
pub struct RunSlot {
    busy: AtomicBool,
    cancel: AtomicBool,
}

impl RunSlot {
    /// Takes the slot, or `None` when a run or reset already holds it.
    pub(crate) fn acquire(self: &Arc<Self>) -> Option<RunSlotGuard> {
        if self.busy.swap(true, Ordering::SeqCst) {
            return None;
        }
        self.cancel.store(false, Ordering::SeqCst);
        Some(RunSlotGuard(Arc::clone(self)))
    }

    pub(crate) fn is_busy(&self) -> bool {
        self.busy.load(Ordering::SeqCst)
    }

    pub(crate) fn cancel_requested(&self) -> bool {
        self.cancel.load(Ordering::SeqCst)
    }

    /// Remembers a cancel for the current run; false when nothing is running.
    pub(crate) fn request_cancel(&self) -> bool {
        if !self.is_busy() {
            return false;
        }
        self.cancel.store(true, Ordering::SeqCst);
        true
    }
}

/// Frees the [`RunSlot`] on every exit path, panics included.
pub(crate) struct RunSlotGuard(Arc<RunSlot>);

impl Drop for RunSlotGuard {
    fn drop(&mut self) {
        self.0.busy.store(false, Ordering::SeqCst);
    }
}

/// Reports a run stopped before any photo was sent to the engine.
pub(crate) fn paused_before_start(on_event: &mut impl FnMut(&Event)) -> RunOutcome {
    on_event(&Event::Done { status: "paused".into(), report_db: None, summary: None });
    RunOutcome {
        status: "paused".into(),
        report_db: None,
        summary: None,
        stderr_tail: String::new(),
        force_killed: false,
    }
}

struct ActiveHandle {
    stdin: Option<ChildStdin>,
    child: Arc<Mutex<Option<Child>>>,
    finished: Arc<(Mutex<bool>, Condvar)>,
    force_killed: Arc<AtomicBool>,
}

/// Manages the single active SuperPicky CLI process.
#[derive(Default)]
pub struct SuperPickyRunner {
    slot: Arc<RunSlot>,
    active: Mutex<Option<ActiveHandle>>,
}

/// Clears the active child handle, then (field drop) frees the slot.
struct BusyGuard<'a> {
    runner: &'a SuperPickyRunner,
    _slot: RunSlotGuard,
}

impl Drop for BusyGuard<'_> {
    fn drop(&mut self) {
        if let Ok(mut guard) = self.runner.active.lock() {
            *guard = None;
        }
    }
}

/// 构造传给引擎导出子命令（`report` / `export-ebird`）的参数列表；不经 shell，逐个作为独立参数传递。
/// Build the argument vector for the engine's `report` / `export-ebird` subcommand; each entry is a discrete OS argument with no shell.
fn export_args(
    kind: ExportKind,
    dir: &Path,
    output: &Path,
    opts: &ExportOptions,
) -> Result<Vec<OsString>, String> {
    let mut args: Vec<OsString> = Vec::new();
    match kind {
        ExportKind::Report => {
            args.push(OsString::from("report"));
            args.push(dir.as_os_str().to_os_string());
            args.push(OsString::from("-o"));
            args.push(output.as_os_str().to_os_string());
            if let Some(title) = opts.title.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                args.push(OsString::from("--title"));
                args.push(OsString::from(title));
            }
            if opts.text_only {
                args.push(OsString::from("--text-only"));
            }
            if opts.force {
                args.push(OsString::from("--force"));
            }
        }
        ExportKind::Ebird => {
            let location = opts
                .location
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "eBird location is required".to_string())?;
            args.push(OsString::from("export-ebird"));
            args.push(dir.as_os_str().to_os_string());
            args.push(OsString::from("-o"));
            args.push(output.as_os_str().to_os_string());
            args.push(OsString::from("--location"));
            args.push(OsString::from(location));
            if let Some(country) = opts.country.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                args.push(OsString::from("--country"));
                args.push(OsString::from(country));
            }
            if opts.include_gps {
                args.push(OsString::from("--include-gps"));
            }
            if opts.force {
                args.push(OsString::from("--force"));
            }
        }
    }
    Ok(args)
}

/// 取输出文本中最后一个非空行（去掉首尾空白）。
/// Return the last non-empty trimmed line from command output.
fn last_non_empty_line(text: &str) -> Option<&str> {
    text.lines().rev().map(str::trim).find(|l| !l.is_empty())
}

#[derive(Deserialize, Debug, Default, Clone)]
#[serde(rename_all = "camelCase")]
pub struct VideoAnalyzeOptions {
    #[serde(default)]
    pub organize: bool,
    #[serde(default)]
    pub species: bool,
    #[serde(default)]
    pub flight: bool,
    #[serde(default)]
    pub species_mode: Option<String>,
}

/// 同步调用引擎运行独立视频分析（`video <path> --json`）。
/// Runs the engine's `video` subcommand synchronously and returns parsed JSON results.
pub fn run_video_analysis(
    cfg: &SuperPickyConfig,
    target: &Path,
    opts: &VideoAnalyzeOptions,
) -> Result<serde_json::Value, String> {
    if !target.exists() {
        return Err(format!("path does not exist: {}", target.display()));
    }
    if cfg.program.trim().is_empty() {
        return Err("culling engine path is not configured".into());
    }
    let mut cmd = engine_command(cfg);
    cmd.arg("video").arg(target).arg("--json");
    if opts.organize {
        cmd.arg("--organize");
    }
    cmd.arg(if opts.species { "--species" } else { "--no-species" });
    cmd.arg(if opts.flight { "--flight" } else { "--no-flight" });
    if let Some(mode) = opts.species_mode.as_deref()
        && matches!(mode, "instant" | "fast" | "full")
    {
        cmd.arg("--species-mode").arg(mode);
    }
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let out = cmd
        .output()
        .map_err(|e| format!("failed to launch video analysis ({}): {e}", cfg.program))?;
    let stdout = String::from_utf8_lossy(&out.stdout);
    let stderr = String::from_utf8_lossy(&out.stderr);
    if let Some(line) = last_non_empty_line(&stdout)
        && let Ok(val) = serde_json::from_str::<serde_json::Value>(line)
    {
        return Ok(val);
    }
    Err(last_non_empty_line(&stderr)
        .or_else(|| last_non_empty_line(&stdout))
        .map(str::to_string)
        .unwrap_or_else(|| format!("video analysis failed ({})", out.status)))
}

impl SuperPickyRunner {
    /// Shares `slot` with the resident worker, so only one cull or reset runs at a time.
    pub fn with_slot(slot: Arc<RunSlot>) -> Self {
        Self { slot, active: Mutex::new(None) }
    }

    fn begin(&self) -> Result<BusyGuard<'_>, String> {
        let slot = self.slot.acquire().ok_or("The culling engine is already running")?;
        Ok(BusyGuard { runner: self, _slot: slot })
    }

    pub(crate) fn run_reset_inner(
        cfg: &SuperPickyConfig,
        dir: &Path,
        clear_species_locks: bool,
        allow_deep: bool,
    ) -> Result<(), String> {
        if !dir.is_dir() {
            return Err(format!("folder does not exist: {}", dir.display()));
        }
        if cfg.program.trim().is_empty() {
            return Err("culling engine path is not configured".into());
        }
        let mut cmd = engine_command(cfg);
        cmd.arg("reset")
            .arg(dir)
            .arg("--yes");
        if clear_species_locks {
            cmd.arg("--clear-species-locks");
        }
        if allow_deep {
            cmd.arg("--allow-deep");
        }
        cmd.stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        let out = cmd
            .output()
            .map_err(|e| format!("failed to launch culling engine reset ({}): {e}", cfg.program))?;
        if !out.status.success() {
            let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
            let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
            let detail = if !err.is_empty() { err } else { stdout };
            return Err(if detail.is_empty() {
                format!("culling engine reset failed ({})", out.status)
            } else {
                format!("culling engine reset failed ({}): {detail}", out.status)
            });
        }
        Ok(())
    }

    /// Runs `SuperPicky reset <dir> --yes [--clear-species-locks]` synchronously, sharing the single-run mutex.
    pub fn reset(
        &self,
        cfg: &SuperPickyConfig,
        dir: &Path,
        clear_species_locks: bool,
        allow_deep: bool,
    ) -> Result<(), String> {
        let _guard = self.begin()?;
        Self::run_reset_inner(cfg, dir, clear_species_locks, allow_deep)
    }

    /// 同步调用引擎导出报告（`report`）或 eBird 清单（`export-ebird`）；不占用选片运行锁。
    /// Runs the engine's `report` or `export-ebird` subcommand synchronously without taking the culling run lock.
    pub fn export(
        &self,
        cfg: &SuperPickyConfig,
        kind: ExportKind,
        dir: &Path,
        output: &Path,
        opts: &ExportOptions,
    ) -> Result<String, String> {
        if !dir.is_dir() {
            return Err(format!("folder does not exist: {}", dir.display()));
        }
        if cfg.program.trim().is_empty() {
            return Err("culling engine path is not configured".into());
        }
        let args = export_args(kind, dir, output, opts)?;
        let mut cmd = engine_command(cfg);
        cmd.args(args)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        let out = cmd
            .output()
            .map_err(|e| format!("failed to launch culling engine export ({}): {e}", cfg.program))?;
        let stdout = String::from_utf8_lossy(&out.stdout);
        let stderr = String::from_utf8_lossy(&out.stderr);
        if out.status.success() {
            return Ok(last_non_empty_line(&stdout).unwrap_or("").to_string());
        }
        Err(last_non_empty_line(&stderr)
            .or_else(|| last_non_empty_line(&stdout))
            .map(str::to_string)
            .unwrap_or_else(|| format!("culling engine export failed ({})", out.status)))
    }

    /// Runs `SuperPicky process <dir> --jsonl ...` synchronously on the calling thread,
    /// streaming parsed events to `on_event`. Enforces single active run.
    pub fn run(
        &self,
        cfg: &SuperPickyConfig,
        dir: &Path,
        opts: &RunOptions,
        mut on_event: impl FnMut(&Event),
    ) -> Result<RunOutcome, String> {
        let _guard = self.begin()?;

        if !dir.is_dir() {
            return Err(format!("folder does not exist: {}", dir.display()));
        }
        if cfg.program.trim().is_empty() {
            return Err("culling engine path is not configured".into());
        }
        check_mode_supported(cfg, opts)?;

        if opts.reset_first {
            on_event(&Event::Progress {
                done: 0,
                total: 0,
                current: String::new(),
                stage: Some("reset".into()),
            });
            Self::run_reset_inner(cfg, dir, false, opts.allow_deep_reset)?;
        }
        if self.slot.cancel_requested() {
            return Ok(paused_before_start(&mut on_event));
        }

        let mut cmd = engine_command(cfg);
        cmd.arg("process").arg(dir).arg("--jsonl");
        cmd.args(run_flag_args(opts));
        cmd.args(run_mode_args(opts));

        cmd.stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        let mut child = cmd
            .spawn()
            .map_err(|e| format!("failed to launch the culling engine ({}): {e}", cfg.program))?;

        let stdin = child.stdin.take();
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "failed to capture culling engine stdout".to_string())?;
        let stderr = child
            .stderr
            .take()
            .ok_or_else(|| "failed to capture culling engine stderr".to_string())?;

        let child_arc = Arc::new(Mutex::new(Some(child)));
        let finished = Arc::new((Mutex::new(false), Condvar::new()));
        let force_killed = Arc::new(AtomicBool::new(false));

        {
            let mut active = self.active.lock().unwrap();
            *active = Some(ActiveHandle {
                stdin,
                child: Arc::clone(&child_arc),
                finished: Arc::clone(&finished),
                force_killed: Arc::clone(&force_killed),
            });
        }
        // Stop pressed while the process was being launched.
        if self.slot.cancel_requested() {
            self.cancel();
        }

        // Reader thread for stderr: retain only the last 200 lines.
        let stderr_handle = std::thread::Builder::new()
            .name("superpicky-stderr".into())
            .spawn(move || {
                let mut reader = BufReader::new(stderr);
                let mut ring: VecDeque<String> = VecDeque::with_capacity(STDERR_TAIL_LINES);
                while let Ok((line, _, eof)) = read_line_capped(&mut reader, MAX_LINE_BYTES) {
                    if !line.is_empty() || !eof {
                        if ring.len() == STDERR_TAIL_LINES {
                            ring.pop_front();
                        }
                        ring.push_back(line);
                    }
                    if eof {
                        break;
                    }
                }
                ring.into_iter().collect::<Vec<_>>().join("\n")
            })
            .map_err(|e| format!("spawn stderr reader: {e}"))?;

        // Read stdout on this thread so `on_event` doesn't need `Send`.
        let mut out_reader = BufReader::new(stdout);
        let mut last_progress = Instant::now() - PROGRESS_THROTTLE;
        let mut done_event: Option<(String, Option<String>, Option<RunSummary>)> = None;

        while let Ok((line, truncated, eof)) = read_line_capped(&mut out_reader, MAX_LINE_BYTES) {
            if truncated {
                let warn = Event::Warning {
                    message: "The culling engine output line exceeded 64 KiB and was discarded".into(),
                    file: None,
                };
                on_event(&warn);
            } else if let Some(ev) = parse_event(&line) {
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
            if eof {
                break;
            }
        }

        // Wait for child to terminate (polling while releasing the lock so cancel() can kill if needed).
        let exit_status = loop {
            let maybe = {
                let mut guard = child_arc.lock().unwrap();
                match guard.as_mut() {
                    Some(c) => c.try_wait().ok().flatten(),
                    None => break None,
                }
            };
            if let Some(st) = maybe {
                break Some(st);
            }
            std::thread::sleep(Duration::from_millis(20));
        };

        // Notify any cancel / exit waiter that the process has exited.
        {
            let (lock, cv) = &*finished;
            *lock.lock().unwrap() = true;
            cv.notify_all();
        }

        let stderr_tail = stderr_handle.join().unwrap_or_default();
        let was_force_killed = force_killed.load(Ordering::Acquire);

        let outcome = if was_force_killed {
            let ev = Event::Done {
                status: "failed".into(),
                report_db: None,
                summary: None,
            };
            if done_event.is_none() {
                on_event(&ev);
            }
            RunOutcome {
                status: "failed".into(),
                report_db: None,
                summary: None,
                stderr_tail: if stderr_tail.is_empty() {
                    "The culling engine did not exit within 15 seconds after cancel and was force-killed".into()
                } else {
                    format!(
                        "{stderr_tail}\nThe culling engine did not exit within 15 seconds after cancel and was force-killed"
                    )
                },
                force_killed: true,
            }
        } else if let Some((status, report_db, summary)) = done_event {
            RunOutcome {
                status,
                report_db,
                summary,
                stderr_tail,
                force_killed: false,
            }
        } else {
            let code_note = match exit_status {
                Some(st) => format!("The culling engine exited ({st}) without sending a done event"),
                None => "The culling engine exited without sending a done event".into(),
            };
            let ev = Event::Done {
                status: "failed".into(),
                report_db: None,
                summary: None,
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

        Ok(outcome)
    }

    /// Sends `cancel\n` + closes stdin; spawns a 15-second watchdog to force-kill if still alive.
    /// While the folder is still being reset the request is remembered (see [`RunSlot`]).
    pub fn cancel(&self) -> bool {
        let busy = self.slot.request_cancel();
        let (stdin_opt, child_arc, finished, force_killed) = {
            let mut active = self.active.lock().unwrap();
            let Some(h) = active.as_mut() else {
                return busy;
            };
            (
                h.stdin.take(),
                Arc::clone(&h.child),
                Arc::clone(&h.finished),
                Arc::clone(&h.force_killed),
            )
        };

        if let Some(mut stdin) = stdin_opt {
            let _ = stdin.write_all(b"cancel\n");
            let _ = stdin.flush();
            drop(stdin);
        }

        std::thread::Builder::new()
            .name("superpicky-cancel-watchdog".into())
            .spawn(move || {
                let (lock, cv) = &*finished;
                let done = lock.lock().unwrap();
                let (done, _) = cv
                    .wait_timeout_while(done, CANCEL_KILL_TIMEOUT, |d| !*d)
                    .unwrap();
                if !*done {
                    force_killed.store(true, Ordering::Release);
                    if let Ok(mut guard) = child_arc.lock()
                        && let Some(c) = guard.as_mut()
                    {
                        let _ = c.kill();
                    }
                }
            })
            .ok();

        true
    }

    /// Called on app exit: requests cancellation if running, waits up to 3 seconds, then
    /// kills the engine. See [`Self::cancel_on_exit_within`].
    pub fn cancel_on_exit(&self) {
        self.cancel_on_exit_within(EXIT_WAIT_TIMEOUT);
    }

    /// 退出时先请引擎自己停（`cancel` + 关 stdin），最多等 `wait`；还没停就直接结束进程。
    /// `cancel()` 自带的 15 秒强杀看门狗是个线程，app 退出时会跟着进程一起消失，所以退出路径
    /// 必须自己收尾。引擎卡在 CoreML 模型编译这类整块调用里时看不到取消，实测会多活约 20 秒；
    /// 这时它没在写照片，报告库是事务写入，直接结束是安全的。
    ///
    /// On exit, ask the engine to stop (`cancel` + closed stdin), wait up to `wait`, then kill
    /// it. The 15-second watchdog from `cancel()` is a thread that dies with the app, so the
    /// exit path must finish the job itself. An engine inside a blocking call such as a
    /// CoreML compile cannot see the cancel (it lingered ~20 s in testing); it is not writing
    /// photos then and the report DB is transactional, so killing it is safe.
    pub fn cancel_on_exit_within(&self, wait: Duration) {
        let handles = {
            let active = self.active.lock().unwrap();
            active
                .as_ref()
                .map(|h| (Arc::clone(&h.finished), Arc::clone(&h.child), Arc::clone(&h.force_killed)))
        };
        let Some((finished, child_arc, force_killed)) = handles else {
            return;
        };
        self.cancel();
        let (lock, cv) = &*finished;
        let done = lock.lock().unwrap();
        let (done, _) = cv.wait_timeout_while(done, wait, |d| !*d).unwrap();
        if *done {
            return;
        }
        drop(done);
        force_killed.store(true, Ordering::Release);
        if let Ok(mut guard) = child_arc.lock()
            && let Some(c) = guard.as_mut()
        {
            let _ = c.kill();
            // 回收进程，避免留下僵尸 / Reap it so no zombie is left behind.
            let _ = c.wait();
        }
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::fs;
    use std::path::PathBuf;

    pub(crate) fn tmp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("bv-sp-run-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// The engine must use the same ExifTool as the shell; it no longer carries its own.
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    #[test]
    fn engine_command_passes_our_exiftool() {
        let cfg = SuperPickyConfig { program: "engine".into(), prefix_args: Vec::new(), lang: None };
        let cmd = engine_command(&cfg);
        let passed = cmd.get_envs().find(|(k, _)| *k == "SUPERPICKY_EXIFTOOL").and_then(|(_, v)| v);
        let own = crate::exiftool::own_exiftool().expect("the repository copy");
        assert_eq!(passed, Some(own.as_os_str()));
    }

    #[test]
    fn parse_event_handles_valid_unknown_malformed_and_missing_fields() {
        assert_eq!(
            parse_event(r#"{"event":"start","api":1,"version":"4.6.5","dir":"/tmp/a","total":42}"#),
            Some(Event::Start {
                api: 1,
                version: "4.6.5".into(),
                dir: "/tmp/a".into(),
                total: 42,
            })
        );
        assert_eq!(
            parse_event(r#"{"event":"progress","done":5,"total":42,"current":"A.NEF","stage":"detect"}"#),
            Some(Event::Progress {
                done: 5,
                total: 42,
                current: "A.NEF".into(),
                stage: Some("detect".into()),
            })
        );
        assert_eq!(
            parse_event(r#"{"event":"warning","message":"slow","file":"A.NEF"}"#),
            Some(Event::Warning {
                message: "slow".into(),
                file: Some("A.NEF".into()),
            })
        );
        assert_eq!(
            parse_event(r#"{"event":"error","message":"bad","fatal":true}"#),
            Some(Event::Error {
                message: "bad".into(),
                fatal: true,
                file: None,
            })
        );
        assert_eq!(
            parse_event(
                r#"{"event":"done","status":"ok","report_db":"/tmp/a/.superpicky/report.db","summary":{"total":42,"picked":10,"rejected":30,"failed":2}}"#
            ),
            Some(Event::Done {
                status: "ok".into(),
                report_db: Some("/tmp/a/.superpicky/report.db".into()),
                summary: Some(RunSummary {
                    total: Some(42),
                    picked: Some(10),
                    rejected: Some(30),
                    failed: Some(2),
                    ..Default::default()
                }),
            })
        );
        // Unknown event, non-JSON, missing required fields -> None
        assert_eq!(parse_event(r#"{"event":"future_unknown","x":1}"#), None);
        assert_eq!(parse_event("plain text log line"), None);
        assert_eq!(parse_event(r#"{"event":"start","api":1}"#), None);
        assert_eq!(parse_event(""), None);
    }

    #[test]
    fn mode_args_pick_exactly_one_mode() {
        let args = |o: RunOptions| -> Vec<String> {
            run_mode_args(&o).iter().map(|a| a.to_string_lossy().into_owned()).collect()
        };
        assert!(args(RunOptions::default()).is_empty());
        assert_eq!(args(RunOptions { resume: true, ..Default::default() }), ["--resume"]);
        assert_eq!(args(RunOptions { incremental: true, ..Default::default() }), ["--incremental"]);
        // Results were just cleared: nothing to resume or to keep.
        assert!(
            args(RunOptions { reset_first: true, resume: true, incremental: true, ..Default::default() }).is_empty()
        );
        let opts: RunOptions = serde_json::from_str(r#"{"incremental":true}"#).unwrap();
        assert!(opts.incremental);
    }

    #[test]
    fn read_line_capped_truncates_overlong_lines() {
        let mut payload = vec![b'a'; MAX_LINE_BYTES + 128];
        payload.push(b'\n');
        payload.extend_from_slice(b"next\n");
        let mut cursor = io::Cursor::new(payload);
        let (line1, trunc1, eof1) = read_line_capped(&mut cursor, MAX_LINE_BYTES).unwrap();
        assert!(trunc1);
        assert!(!eof1);
        assert_eq!(line1.len(), MAX_LINE_BYTES);
        let (line2, trunc2, eof2) = read_line_capped(&mut cursor, MAX_LINE_BYTES).unwrap();
        assert!(!trunc2);
        assert!(!eof2);
        assert_eq!(line2, "next");
    }

    #[test]
    fn read_line_capped_handles_non_utf8_gbk_bytes_without_error() {
        // GBK bytes for "参数错误" (\xb2\xce\xca\xfd\xb4\xed\xce\xf3) — invalid UTF-8.
        let mut payload = b"DML \xb2\xce\xca\xfd\xb4\xed\xce\xf3\r\n".to_vec();
        payload.extend_from_slice(b"after gbk\n");
        let mut cursor = io::Cursor::new(payload);

        let (line1, trunc1, eof1) = read_line_capped(&mut cursor, MAX_LINE_BYTES).unwrap();
        assert!(!trunc1);
        assert!(!eof1);
        assert!(line1.starts_with("DML "), "{line1:?}");
        assert!(line1.contains('\u{FFFD}'), "{line1:?}");

        let (line2, trunc2, eof2) = read_line_capped(&mut cursor, MAX_LINE_BYTES).unwrap();
        assert!(!trunc2);
        assert!(!eof2);
        assert_eq!(line2, "after gbk");

        let (line3, trunc3, eof3) = read_line_capped(&mut cursor, MAX_LINE_BYTES).unwrap();
        assert!(!trunc3);
        assert!(eof3);
        assert!(line3.is_empty());
    }

    #[test]
    fn read_line_capped_retries_on_interrupted() {
        struct OnceInterrupted<'a> {
            interrupted: bool,
            inner: io::Cursor<&'a [u8]>,
        }
        impl io::Read for OnceInterrupted<'_> {
            fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
                self.inner.read(buf)
            }
        }
        impl BufRead for OnceInterrupted<'_> {
            fn fill_buf(&mut self) -> io::Result<&[u8]> {
                if !self.interrupted {
                    self.interrupted = true;
                    return Err(io::Error::new(io::ErrorKind::Interrupted, "EINTR"));
                }
                self.inner.fill_buf()
            }
            fn consume(&mut self, amt: usize) {
                self.inner.consume(amt);
            }
        }

        let mut reader = OnceInterrupted {
            interrupted: false,
            inner: io::Cursor::new(b"ok\n"),
        };
        let (line, trunc, eof) = read_line_capped(&mut reader, MAX_LINE_BYTES).unwrap();
        assert_eq!((line.as_str(), trunc, eof), ("ok", false, false));
    }

    #[test]
    fn has_resume_checkpoint_validates_schema() {
        let dir = tmp("checkpoint");
        assert!(!has_resume_checkpoint(&dir));

        let sp = dir.join(".superpicky");
        fs::create_dir_all(&sp).unwrap();
        let cp = sp.join("resume_state.json");

        fs::write(&cp, r#"{"version":1,"status":"completed","pending_prefixes":["A"]}"#).unwrap();
        assert!(!has_resume_checkpoint(&dir));

        fs::write(&cp, r#"{"version":1,"status":"running","pending_prefixes":[]}"#).unwrap();
        assert!(!has_resume_checkpoint(&dir));

        fs::write(&cp, r#"{"version":1,"status":"running","pending_prefixes":["A","B"]}"#).unwrap();
        assert!(has_resume_checkpoint(&dir));

        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    pub(crate) fn write_script(dir: &Path, name: &str, body: &str) -> PathBuf {
        use std::os::unix::fs::PermissionsExt;
        let p = dir.join(name);
        fs::write(&p, body).unwrap();
        let mut perms = fs::metadata(&p).unwrap().permissions();
        perms.set_mode(0o755);
        fs::set_permissions(&p, perms).unwrap();
        p
    }

    #[cfg(unix)]
    #[test]
    fn runner_streams_events_cancels_and_detects_missing_done() {
        let dir = tmp("integration");
        let target = dir.join("photos");
        fs::create_dir_all(&target).unwrap();

        // 1. Happy path + probe
        let ok_script = write_script(
            &dir,
            "fake_ok.sh",
            r#"#!/bin/sh
if [ "$1" = "version" ]; then
  echo '{"version":"4.6.5","api":1,"capabilities":["process","resume"]}'
  exit 0
fi
echo '{"event":"start","api":1,"version":"4.6.5","dir":"'"$2"'","total":2}'
echo '{"event":"progress","done":1,"total":2,"current":"A.NEF","stage":"detect"}'
echo '{"event":"progress","done":2,"total":2,"current":"B.NEF","stage":"write"}'
echo '{"event":"done","status":"ok","report_db":"'"$2"'/.superpicky/report.db","summary":{"total":2,"picked":1,"rejected":1,"failed":0}}'
exit 0
"#,
        );
        let cfg = SuperPickyConfig {
            program: ok_script.to_string_lossy().into_owned(),
            prefix_args: vec![],
            lang: None,
        };
        let probed = probe(&cfg).unwrap();
        assert_eq!(probed.version, "4.6.5");
        assert_eq!(probed.api, 1);

        let runner = SuperPickyRunner::default();
        let mut events = Vec::new();
        let outcome = runner
            .run(&cfg, &target, &RunOptions::default(), |ev| events.push(ev.clone()))
            .unwrap();
        assert_eq!(outcome.status, "ok");
        assert_eq!(outcome.summary.as_ref().and_then(|s| s.picked), Some(1));
        assert!(matches!(events.first(), Some(Event::Start { total: 2, .. })));
        assert!(matches!(events.last(), Some(Event::Done { status, .. }) if status == "ok"));

        // 2. Cooperative cancel via stdin
        let cancel_script = write_script(
            &dir,
            "fake_cancel.sh",
            r#"#!/bin/sh
echo '{"event":"start","api":1,"version":"4.6.5","dir":"'"$2"'","total":10}'
read line
if [ "$line" = "cancel" ]; then
  echo '{"event":"done","status":"paused"}'
  exit 130
fi
exit 1
"#,
        );
        let cancel_cfg = SuperPickyConfig {
            program: cancel_script.to_string_lossy().into_owned(),
            prefix_args: vec![],
            lang: None,
        };
        let runner_arc = Arc::new(SuperPickyRunner::default());
        let r2 = Arc::clone(&runner_arc);
        let t2 = target.clone();
        let handle = std::thread::spawn(move || {
            let mut evs = Vec::new();
            let res = r2.run(&cancel_cfg, &t2, &RunOptions::default(), |ev| {
                evs.push(ev.clone());
                if matches!(ev, Event::Start { .. }) {
                    r2.cancel();
                }
            });
            (res, evs)
        });
        let (res, evs) = handle.join().unwrap();
        let outcome = res.unwrap();
        assert_eq!(outcome.status, "paused");
        assert!(!outcome.force_killed);
        assert!(matches!(evs.last(), Some(Event::Done { status, .. }) if status == "paused"));

        // 3. Missing done event -> failed with stderr tail
        let nodone_script = write_script(
            &dir,
            "fake_nodone.sh",
            r#"#!/bin/sh
echo "crash detail on stderr" >&2
exit 0
"#,
        );
        let nodone_cfg = SuperPickyConfig {
            program: nodone_script.to_string_lossy().into_owned(),
            prefix_args: vec![],
            lang: None,
        };
        let mut evs3 = Vec::new();
        let out3 = runner
            .run(&nodone_cfg, &target, &RunOptions::default(), |ev| evs3.push(ev.clone()))
            .unwrap();
        assert_eq!(out3.status, "failed");
        assert!(out3.stderr_tail.contains("crash detail on stderr"));
        assert!(matches!(evs3.last(), Some(Event::Done { status, .. }) if status == "failed"));

        let _ = fs::remove_dir_all(&dir);
    }

    /// 重置阶段点停止：重置照常做完，但不再启动选片。
    /// Stop pressed during the reset: the reset finishes, but no cull is started.
    #[cfg(unix)]
    #[test]
    fn cancel_during_reset_stops_before_processing() {
        let dir = tmp("cancel-reset");
        let target = dir.join("photos");
        fs::create_dir_all(&target).unwrap();
        let log = dir.join("log");
        let script = write_script(
            &dir,
            "fake.sh",
            &format!("#!/bin/sh\necho \"$1\" >> '{}'\n[ \"$1\" = reset ] && sleep 0.3\nexit 0\n", log.display()),
        );
        let cfg = SuperPickyConfig { program: script.to_string_lossy().into_owned(), prefix_args: vec![], lang: None };
        let runner = SuperPickyRunner::default();
        let mut events = Vec::new();
        let opts = RunOptions { reset_first: true, ..Default::default() };
        let out = runner
            .run(&cfg, &target, &opts, |ev| {
                if matches!(ev, Event::Progress { stage: Some(s), .. } if s == "reset") {
                    assert!(runner.cancel());
                }
                events.push(ev.clone());
            })
            .unwrap();
        assert_eq!(out.status, "paused");
        assert!(matches!(events.last(), Some(Event::Done { status, .. }) if status == "paused"));
        assert!(!fs::read_to_string(&log).unwrap().contains("process"));
        assert!(!runner.cancel(), "the slot is free again");
        let _ = fs::remove_dir_all(&dir);
    }

    /// 退出时引擎不理取消（例如卡在 CoreML 模型编译里）：等满后必须被结束，不能留成孤儿。
    /// On exit an engine that ignores cancel (e.g. stuck compiling a CoreML model) must be
    /// killed once the wait runs out, not left behind as an orphan.
    #[cfg(unix)]
    #[test]
    fn exit_kills_an_engine_that_ignores_cancel() {
        let dir = tmp("exit-kill");
        let target = dir.join("photos");
        fs::create_dir_all(&target).unwrap();
        let pid_file = dir.join("engine.pid");
        let script = write_script(
            &dir,
            "fake_stuck.sh",
            &format!(
                "#!/bin/sh\necho $$ > '{}'\necho '{{\"event\":\"start\",\"api\":1,\"version\":\"5.0.0\",\"dir\":\"x\",\"total\":9}}'\nexec sleep 30\n",
                pid_file.display()
            ),
        );
        let cfg = SuperPickyConfig {
            program: script.to_string_lossy().into_owned(),
            prefix_args: vec![],
            lang: None,
        };
        let runner = Arc::new(SuperPickyRunner::default());
        let (tx, rx) = std::sync::mpsc::channel();
        let r2 = Arc::clone(&runner);
        let t2 = target.clone();
        let handle = std::thread::spawn(move || {
            r2.run(&cfg, &t2, &RunOptions::default(), |ev| {
                if matches!(ev, Event::Start { .. }) {
                    let _ = tx.send(());
                }
            })
        });
        rx.recv_timeout(Duration::from_secs(10)).expect("engine never started");
        let pid = fs::read_to_string(&pid_file).unwrap().trim().to_string();

        let started = Instant::now();
        runner.cancel_on_exit_within(Duration::from_millis(300));
        assert!(started.elapsed() < Duration::from_secs(3), "exit wait overran");

        // 结束后 run 线程能收尾，进程已不存在 / run finishes and the process is gone.
        let outcome = handle.join().unwrap().unwrap();
        assert!(outcome.force_killed);
        let alive = std::process::Command::new("kill")
            .args(["-0", &pid])
            .status()
            .map(|s| s.success())
            .unwrap_or(false);
        assert!(!alive, "engine process {pid} still alive after exit");

        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn lang_is_passed_only_when_the_engine_supports_it() {
        let dir = tmp("lang-lead");
        fs::create_dir_all(&dir).unwrap();
        let new_engine = write_script(
            &dir,
            "new.sh",
            "#!/bin/sh\necho '{\"version\":\"4.7\",\"api\":1,\"capabilities\":[\"process\",\"lang\"]}'\n",
        );
        let old_engine = write_script(
            &dir,
            "old.sh",
            "#!/bin/sh\necho '{\"version\":\"4.6\",\"api\":1,\"capabilities\":[\"process\"]}'\n",
        );
        let mk = |p: &Path, lang: Option<&str>| SuperPickyConfig {
            program: p.to_string_lossy().into_owned(),
            prefix_args: vec!["--cli".into()],
            lang: lang.map(str::to_string),
        };
        let as_str = |v: Vec<OsString>| v.into_iter().map(|s| s.to_string_lossy().into_owned()).collect::<Vec<_>>();
        assert_eq!(as_str(engine_lead_args(&mk(&new_engine, Some("zh-CN")))), ["--cli", "--lang", "zh-CN"]);
        assert_eq!(as_str(engine_lead_args(&mk(&old_engine, Some("zh-CN")))), ["--cli"]);
        assert_eq!(as_str(engine_lead_args(&mk(&new_engine, None))), ["--cli"]);
        assert_eq!(as_str(engine_lead_args(&mk(&new_engine, Some(" ")))), ["--cli"]);
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn bundled_engine_path_macos() {
        let exe = Path::new("/X/SuperPicky.app/Contents/MacOS/superpicky");
        assert_eq!(
            bundled_engine_path(exe),
            Some(PathBuf::from(
                "/X/SuperPicky.app/Contents/Resources/engine/SuperPickyEngine/SuperPickyEngine"
            ))
        );
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn bundled_engine_path_windows() {
        let exe = Path::new(r"C:\App\SuperPicky.exe");
        assert_eq!(
            bundled_engine_path(exe),
            Some(PathBuf::from(
                r"C:\App\engine\SuperPickyEngine\SuperPickyEngine.exe"
            ))
        );
    }

    #[test]
    fn select_engine_uses_override_and_ignores_blank() {
        let bundled = Path::new("/App/Contents/Resources/engine/SuperPickyEngine/SuperPickyEngine");
        assert_eq!(
            select_engine(Some("  /usr/bin/python3  "), Some("a  b"), Some(bundled), true),
            ("/usr/bin/python3".to_string(), vec!["a".to_string(), "b".to_string()])
        );
        assert_eq!(
            select_engine(Some("   "), Some("a  b"), Some(bundled), true),
            (bundled.to_string_lossy().into_owned(), Vec::new())
        );
    }

    #[test]
    fn select_engine_uses_bundled_when_exists() {
        let bundled = Path::new("/App/Contents/Resources/engine/SuperPickyEngine/SuperPickyEngine");
        assert_eq!(
            select_engine(None, None, Some(bundled), true),
            (bundled.to_string_lossy().into_owned(), Vec::new())
        );
    }

    #[test]
    fn select_engine_returns_expected_path_when_bundled_missing() {
        let bundled = Path::new("/App/Contents/Resources/engine/SuperPickyEngine/SuperPickyEngine");
        assert_eq!(
            select_engine(None, None, Some(bundled), false),
            (bundled.to_string_lossy().into_owned(), Vec::new())
        );
    }

    #[test]
    fn select_engine_returns_empty_when_bundled_none() {
        assert_eq!(
            select_engine(None, None, None, false),
            (String::new(), Vec::new())
        );
    }

    #[test]
    fn blank_program_keeps_the_language() {
        let cfg = resolve_config(Some(SuperPickyConfig {
            program: " ".into(),
            prefix_args: vec![],
            lang: Some("en".into()),
        }));
        assert_eq!(cfg.lang.as_deref(), Some("en"));
        assert!(!cfg.program.trim().is_empty());
    }

    #[test]
    fn resolve_config_ignores_frontend_program_and_prefix_args() {
        let from_arbitrary = resolve_config(Some(SuperPickyConfig {
            program: "/fake/custom/SuperPicky".into(),
            prefix_args: vec!["--cli".into(), "--extra".into()],
            lang: Some("zh-CN".into()),
        }));
        let from_empty = resolve_config(Some(SuperPickyConfig {
            program: String::new(),
            prefix_args: vec![],
            lang: Some("zh-CN".into()),
        }));
        assert_eq!(from_arbitrary, from_empty);
        assert_eq!(from_arbitrary.lang.as_deref(), Some("zh-CN"));
    }

    #[test]
    fn summary_and_log_events_parse() {
        let done = parse_event(
            r#"{"event":"done","status":"ok","summary":{"total":3,"picked":1,"rejected":1,"failed":0,"stars":{"3":1,"2":0,"1":1,"0":1},"no_bird":0,"flying":1,"bursts":0,"elapsed_sec":12}}"#,
        );
        let Some(Event::Done { summary: Some(s), .. }) = done else { panic!("no done") };
        assert_eq!(s.no_bird, Some(0));
        assert_eq!(s.elapsed_sec, Some(12));
        assert_eq!(s.stars.unwrap().get("3"), Some(&1));
        let old = parse_event(r#"{"event":"done","status":"ok","summary":{"total":2,"picked":1,"rejected":1,"failed":0}}"#);
        assert!(matches!(old, Some(Event::Done { summary: Some(RunSummary { stars: None, .. }), .. })));
        assert_eq!(
            parse_event(r#"{"event":"log","level":"info","message":"[1/3] a.NEF"}"#),
            Some(Event::Log { level: "info".into(), message: "[1/3] a.NEF".into() })
        );
        assert_eq!(parse_event(r#"{"event":"plan","dir":"/a"}"#), None);
    }

    #[test]
    fn export_args_report_minimal_and_full() {
        let dir = Path::new("/tmp/photos");
        let out = Path::new("/tmp/out.html");
        let minimal = export_args(ExportKind::Report, dir, out, &ExportOptions::default()).unwrap();
        assert_eq!(
            minimal,
            vec![
                OsString::from("report"),
                OsString::from("/tmp/photos"),
                OsString::from("-o"),
                OsString::from("/tmp/out.html"),
            ]
        );

        let full = export_args(
            ExportKind::Report,
            dir,
            out,
            &ExportOptions {
                title: Some("卡卡杜观鸟".into()),
                text_only: true,
                force: true,
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(
            full,
            vec![
                OsString::from("report"),
                OsString::from("/tmp/photos"),
                OsString::from("-o"),
                OsString::from("/tmp/out.html"),
                OsString::from("--title"),
                OsString::from("卡卡杜观鸟"),
                OsString::from("--text-only"),
                OsString::from("--force"),
            ]
        );
    }

    #[test]
    fn export_args_ebird_location_optional_flags_and_validation() {
        let dir = Path::new("/tmp/photos");
        let out = Path::new("/tmp/ebird.csv");

        // 带中文与空格的地点作为一个独立参数；不带 country 与 include_gps=false 时不出现对应标志。
        let args = export_args(
            ExportKind::Ebird,
            dir,
            out,
            &ExportOptions {
                location: Some("卡卡杜 Yellow Water".into()),
                country: None,
                include_gps: false,
                force: false,
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(
            args,
            vec![
                OsString::from("export-ebird"),
                OsString::from("/tmp/photos"),
                OsString::from("-o"),
                OsString::from("/tmp/ebird.csv"),
                OsString::from("--location"),
                OsString::from("卡卡杜 Yellow Water"),
            ]
        );
        assert!(!args.contains(&OsString::from("--country")));
        assert!(!args.contains(&OsString::from("--include-gps")));

        let args_full = export_args(
            ExportKind::Ebird,
            dir,
            out,
            &ExportOptions {
                location: Some("卡卡杜 Yellow Water".into()),
                country: Some("AU".into()),
                include_gps: true,
                force: true,
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(
            args_full,
            vec![
                OsString::from("export-ebird"),
                OsString::from("/tmp/photos"),
                OsString::from("-o"),
                OsString::from("/tmp/ebird.csv"),
                OsString::from("--location"),
                OsString::from("卡卡杜 Yellow Water"),
                OsString::from("--country"),
                OsString::from("AU"),
                OsString::from("--include-gps"),
                OsString::from("--force"),
            ]
        );

        assert!(export_args(ExportKind::Ebird, dir, out, &ExportOptions::default()).is_err());
        assert!(export_args(
            ExportKind::Ebird,
            dir,
            out,
            &ExportOptions {
                location: Some("   ".into()),
                ..Default::default()
            }
        )
        .is_err());
    }

    #[cfg(unix)]
    #[test]
    fn export_returns_last_stdout_line_on_success_and_stderr_on_failure() {
        let dir = tmp("export");
        let target = dir.join("photos");
        let out_file = dir.join("out.csv");
        fs::create_dir_all(&target).unwrap();

        let ok_script = write_script(
            &dir,
            "fake_export_ok.sh",
            r#"#!/bin/sh
echo "arg6=$6"
echo "已保存到 $4"
exit 0
"#,
        );
        let ok_cfg = SuperPickyConfig {
            program: ok_script.to_string_lossy().into_owned(),
            prefix_args: vec![],
            lang: None,
        };
        let runner = SuperPickyRunner::default();
        let msg = runner
            .export(
                &ok_cfg,
                ExportKind::Ebird,
                &target,
                &out_file,
                &ExportOptions {
                    location: Some("卡卡杜 Yellow Water".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(msg, format!("已保存到 {}", out_file.display()));

        let err_script = write_script(
            &dir,
            "fake_export_err.sh",
            r#"#!/bin/sh
echo "warning line" >&2
echo "目标文件已存在，请确认覆盖" >&2
exit 1
"#,
        );
        let err_cfg = SuperPickyConfig {
            program: err_script.to_string_lossy().into_owned(),
            prefix_args: vec![],
            lang: None,
        };
        let err = runner
            .export(
                &err_cfg,
                ExportKind::Report,
                &target,
                &out_file,
                &ExportOptions::default(),
            )
            .unwrap_err();
        assert_eq!(err, "目标文件已存在，请确认覆盖");

        let _ = fs::remove_dir_all(&dir);
    }
}
