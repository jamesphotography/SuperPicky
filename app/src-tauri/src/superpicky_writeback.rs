//! Writes Birdsville rating changes back into SuperPicky results
//! (`--cli set-rating <dir> <files...> --rating N --jsonl`).
//!
//! In a SuperPicky folder a star is more than XMP: SuperPicky keeps the rating
//! in `report.db`, adds a "changed by hand" line to the caption, and moves the
//! photo (and its sidecar) into the matching rating folder when the batch is
//! organized (a burst moves as one folder). Only SuperPicky can do all three
//! consistently, so Birdsville asks its CLI to, after writing its own XMP.
//!
//! Files are grouped by the `report.db` above them (a recursive view can span
//! several batches); files with no `report.db` above them are left alone.
//! SuperPicky builds without the `set-rating` capability are reported as
//! `unsupported`, never as failures: the XMP rating has already been written.

use std::collections::{BTreeMap, HashMap};
use std::ffi::OsString;
use std::io;
use std::path::{Path, PathBuf};
use std::process::{ExitStatus, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use crate::superpicky::find_db;
use crate::superpicky_run::{SuperPickyConfig, probe};

/// Capability `version --json` must list for the write-back to be attempted.
pub const CAP_SET_RATING: &str = "set-rating";
/// `set-rating` takes `--pick`; without it the engine always writes "no flag".
const CAP_SET_RATING_PICK: &str = "set-rating-pick";
/// The per-photo commands take `--files-from`; without it the paths go on the command line.
const CAP_FILES_FROM: &str = "files-from";

/// How long one command may take; generous because files may move on a slow drive.
fn writeback_timeout(photos: usize) -> Duration {
    Duration::from_secs(180 + 2 * photos as u64)
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WritebackItem {
    /// `report.db` key (file name without extension) as SuperPicky reports it.
    pub file: String,
    pub ok: bool,
    pub moved: bool,
    /// Absolute path after the change (differs from before when moved).
    pub path: Option<String>,
    pub error: Option<String>,
}

#[derive(Serialize, Clone, Debug, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WritebackOutcome {
    /// `ok`, `partial` (some photos failed), `failed`, or `unsupported`
    /// (SuperPicky missing or too old: nothing was written back).
    pub status: String,
    pub items: Vec<WritebackItem>,
    pub moved: usize,
    pub failed: usize,
    /// Files with no SuperPicky result above them: not sent.
    pub unmanaged: Vec<String>,
    /// Why it failed or is unsupported (error message or stderr tail).
    pub detail: Option<String>,
}

/// Caches the capabilities of the configured SuperPicky so a burst of star
/// changes does not start `version --json` every time; and serializes
/// write-backs so two never touch the same `report.db` at once.
/// The probed SuperPicky and what it answered: its capabilities, or why the probe failed.
type CachedCaps = (SuperPickyConfig, Result<Vec<String>, String>);

#[derive(Default)]
pub struct WritebackState {
    caps: Mutex<Option<CachedCaps>>,
    run: Mutex<()>,
}

impl WritebackState {
    pub fn new() -> Self {
        Self::default()
    }

    fn capabilities(&self, cfg: &SuperPickyConfig) -> Result<Vec<String>, String> {
        let mut guard = self.caps.lock().unwrap_or_else(|e| e.into_inner());
        if let Some((cached_cfg, caps)) = guard.as_ref()
            && cached_cfg == cfg
        {
            return caps.clone();
        }
        let caps = probe(cfg).map(|r| r.capabilities);
        *guard = Some((cfg.clone(), caps.clone()));
        caps
    }

    /// Forgets the cached probe (e.g. after the user installs a newer SuperPicky).
    pub fn forget(&self) {
        *self.caps.lock().unwrap_or_else(|e| e.into_inner()) = None;
    }
}

/// Groups `paths` by the batch root (the folder holding `.superpicky/report.db`)
/// above each file, keeping first-appearance order. Returns the groups and the
/// files that belong to no batch.
pub fn group_by_batch(paths: &[PathBuf]) -> (Vec<(PathBuf, Vec<PathBuf>)>, Vec<PathBuf>) {
    let mut by_dir: HashMap<PathBuf, Option<PathBuf>> = HashMap::new();
    let mut order: Vec<PathBuf> = Vec::new();
    let mut groups: HashMap<PathBuf, Vec<PathBuf>> = HashMap::new();
    let mut unmanaged = Vec::new();
    for path in paths {
        let Some(dir) = path.parent() else {
            unmanaged.push(path.clone());
            continue;
        };
        let root = by_dir
            .entry(dir.to_path_buf())
            .or_insert_with(|| {
                find_db(dir)
                    .and_then(|db| db.parent().and_then(Path::parent).map(Path::to_path_buf))
            })
            .clone();
        match root {
            Some(root) => {
                if !groups.contains_key(&root) {
                    order.push(root.clone());
                }
                groups.entry(root).or_default().push(path.clone());
            }
            None => unmanaged.push(path.clone()),
        }
    }
    let grouped = order
        .into_iter()
        .map(|root| {
            let files = groups.remove(&root).unwrap_or_default();
            (root, files)
        })
        .collect();
    (grouped, unmanaged)
}

/// Parses `set-rating --jsonl` stdout: per-photo `result` events, `warning`s
/// naming a file (not in the results), a fatal `error`, and the final `done`
/// status. Lines that are not JSON (should not happen on stdout) are ignored.
pub fn parse_output(stdout: &str) -> (Vec<WritebackItem>, Option<String>, Option<String>) {
    let mut items = Vec::new();
    let mut status = None;
    let mut fatal = None;
    for line in stdout.lines() {
        let Ok(v) = serde_json::from_str::<serde_json::Value>(line.trim()) else {
            continue;
        };
        let s = |k: &str| v.get(k).and_then(|x| x.as_str()).map(str::to_string);
        match v.get("event").and_then(|e| e.as_str()) {
            Some("result") => items.push(WritebackItem {
                file: s("file").unwrap_or_default(),
                ok: v.get("ok").and_then(|x| x.as_bool()).unwrap_or(false),
                moved: v.get("moved").and_then(|x| x.as_bool()).unwrap_or(false),
                path: s("path").filter(|p| !p.is_empty()),
                error: s("error"),
            }),
            Some("warning") => {
                if let Some(file) = s("file") {
                    items.push(WritebackItem {
                        file,
                        ok: false,
                        moved: false,
                        path: None,
                        error: Some(s("message").unwrap_or_else(|| "not_found".into())),
                    });
                }
            }
            Some("error") if v.get("fatal").and_then(|x| x.as_bool()).unwrap_or(false) => {
                fatal = s("message");
            }
            Some("done") => status = s("status"),
            _ => {}
        }
    }
    (items, status, fatal)
}

fn tail(text: &str, lines: usize) -> String {
    let all: Vec<&str> = text.lines().collect();
    all[all.len().saturating_sub(lines)..].join("\n")
}

/// Runs one SuperPicky CLI command to completion (or `timeout`), returning exit code, stdout and stderr.
pub(crate) fn run_cli_with_status(
    cfg: &SuperPickyConfig,
    args: &[OsString],
    timeout: Duration,
) -> Result<(Option<i32>, String, String), String> {
    run_cli_to_exit(cfg, args, timeout).map(|(status, out, err)| (status.code(), out, err))
}

/// 读完一个管道。中文 Windows 的系统报错可能是 GBK：读不懂的字节换成 �，其余照留。
/// `read_to_string` 遇到一个坏字节就会丢掉全部内容。
/// Reads a pipe to its end. System errors on a Chinese Windows may be GBK: bytes that are not
/// UTF-8 become � and the rest is kept, where `read_to_string` would drop everything.
pub(crate) fn read_lossy(pipe: Option<impl io::Read>) -> String {
    let mut bytes = Vec::new();
    if let Some(mut p) = pipe {
        // What arrived before a read error is still worth showing.
        let _ = p.read_to_end(&mut bytes);
    }
    String::from_utf8_lossy(&bytes).into_owned()
}

fn run_cli_to_exit(
    cfg: &SuperPickyConfig,
    args: &[OsString],
    timeout: Duration,
) -> Result<(ExitStatus, String, String), String> {
    let mut cmd = crate::superpicky_run::engine_command(cfg);
    cmd.args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("failed to start the culling engine ({}): {e}", cfg.program))?;
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let out_handle = std::thread::spawn(move || read_lossy(stdout));
    let err_handle = std::thread::spawn(move || read_lossy(stderr));
    let start = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(st)) => break st,
            Ok(None) => {
                if start.elapsed() >= timeout {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(format!(
                        "The culling engine did not finish within {}s",
                        timeout.as_secs()
                    ));
                }
                std::thread::sleep(Duration::from_millis(25));
            }
            Err(e) => return Err(format!("failed waiting for the culling engine: {e}")),
        }
    };
    Ok((
        status,
        out_handle.join().unwrap_or_default(),
        err_handle.join().unwrap_or_default(),
    ))
}

/// Runs one SuperPicky CLI command to completion (or `timeout`), returning stdout and stderr.
///
/// 引擎非正常退出，或什么都没输出时，在 stderr 末尾补一行子命令和退出码，报错才有据可查。
/// When the engine exits abnormally or prints nothing at all, a last stderr line names the
/// subcommand and the exit status, so the error the user sees says what happened.
pub(crate) fn run_cli(
    cfg: &SuperPickyConfig,
    args: &[OsString],
    timeout: Duration,
) -> Result<(String, String), String> {
    let (status, out, mut err) = run_cli_to_exit(cfg, args, timeout)?;
    if !status.success() || (out.trim().is_empty() && err.trim().is_empty()) {
        if !err.is_empty() && !err.ends_with('\n') {
            err.push('\n');
        }
        let command = args.first().map(|a| a.to_string_lossy()).unwrap_or_default();
        err.push_str(&format!("The culling engine stopped during `{command}` ({status})"));
    }
    Ok((out, err))
}

/// A species to write: any of the names may be empty, but not all of them
/// (SuperPicky fills in the others from a scientific name).
#[derive(Deserialize, Clone, Debug, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SpeciesName {
    #[serde(default)]
    pub cn: String,
    #[serde(default)]
    pub en: String,
    #[serde(default)]
    pub latin: String,
}

/// One candidate species from `reidentify`.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Candidate {
    pub cn: String,
    pub en: String,
    pub latin: String,
    pub confidence: Option<f64>,
}

/// `reidentify` result for one photo.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ReidPhoto {
    /// The path Birdsville asked about (matched back from SuperPicky's key).
    pub path: Option<String>,
    pub file: String,
    pub ok: bool,
    pub error: Option<String>,
    pub current_cn: String,
    pub current_en: String,
    pub candidates: Vec<Candidate>,
}

#[derive(Serialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ReidOutcome {
    /// `ok`, `partial`, `failed`, or `unsupported`.
    pub status: String,
    pub photos: Vec<ReidPhoto>,
    pub unmanaged: Vec<String>,
    pub detail: Option<String>,
}

pub const CAP_SET_SPECIES: &str = "set-species";
pub const CAP_MERGE_SPECIES: &str = "merge-species";
pub const CAP_MERGE_SPECIES_PLAN: &str = "merge-species-plan";
pub const CAP_MARK_NO_BIRD: &str = "mark-no-bird";
pub const CAP_REIDENTIFY: &str = "reidentify";
pub const CAP_FORGET_MISSING: &str = "forget-missing";
pub const CAP_RENAME_PHOTOS: &str = "rename-photos";

/// Checks that the configured SuperPicky offers `cap`; the error explains why not.
fn require(state: &WritebackState, cfg: &SuperPickyConfig, cap: &str) -> Result<(), String> {
    match state.capabilities(cfg) {
        Ok(caps) if caps.iter().any(|c| c == cap) => Ok(()),
        Ok(_) => Err(format!(
            "The culling engine does not support {cap}; please reinstall SuperPicky"
        )),
        Err(e) => Err(e),
    }
}

fn lossy(paths: &[PathBuf]) -> Vec<String> {
    paths
        .iter()
        .map(|p| p.to_string_lossy().into_owned())
        .collect()
}

/// Runs one write-back command per batch (`build` gives its arguments, without
/// `--jsonl`) and merges the per-photo `result` events.
fn run_writeback(
    state: &WritebackState,
    cfg: &SuperPickyConfig,
    cap: &str,
    paths: &[PathBuf],
    build: impl Fn(&Path, &[PathBuf]) -> Vec<OsString>,
) -> WritebackOutcome {
    let (groups, unmanaged) = group_by_batch(paths);
    let unmanaged = lossy(&unmanaged);
    if groups.is_empty() {
        return WritebackOutcome {
            status: "ok".into(),
            unmanaged,
            ..Default::default()
        };
    }
    if let Err(detail) = require(state, cfg, cap) {
        return WritebackOutcome {
            status: "unsupported".into(),
            unmanaged,
            detail: Some(detail),
            ..Default::default()
        };
    }

    let _serial = state.run.lock().unwrap_or_else(|e| e.into_inner());
    let mut out = WritebackOutcome {
        unmanaged,
        ..Default::default()
    };
    let mut any_failed = false;
    let mut all_failed = true;
    for (root, files) in groups {
        let mut args = build(&root, &files);
        args.push("--jsonl".into());
        match run_cli(cfg, &args, writeback_timeout(files.len())) {
            Ok((stdout, stderr)) => {
                let (items, status, fatal) = parse_output(&stdout);
                let ok_status = matches!(status.as_deref(), Some("ok"));
                if !ok_status {
                    any_failed = true;
                    let detail = fatal.unwrap_or_else(|| tail(&stderr, 20));
                    if !detail.is_empty() {
                        out.detail = Some(detail);
                    }
                }
                if items.iter().any(|i| i.ok) || ok_status {
                    all_failed = false;
                }
                out.items.extend(items);
            }
            Err(e) => {
                any_failed = true;
                out.detail = Some(e);
            }
        }
    }
    out.moved = out.items.iter().filter(|i| i.moved).count();
    out.failed = out.items.iter().filter(|i| !i.ok).count();
    out.status = if !any_failed {
        "ok".into()
    } else if all_failed {
        "failed".into()
    } else {
        "partial".into()
    };
    out
}

/// 传给引擎的临时 JSON 清单，用完即删。几百个路径就放不进 Windows 命令行
/// （上限 32767 字符，os error 206）。
///
/// A temporary JSON list for the engine, deleted on drop: a few hundred paths already
/// exceed the Windows command line (32,767 characters, os error 206).
struct TempList(PathBuf);

impl TempList {
    fn new(kind: &str, list: Vec<serde_json::Value>) -> Self {
        static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let n = SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!("superpicky-{kind}-{}-{n}.json", std::process::id()));
        // When this fails the engine reports that it cannot read the list.
        let _ = std::fs::write(&path, serde_json::Value::Array(list).to_string());
        Self(path)
    }
}

impl Drop for TempList {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

/// `command root <files>`, and the list the files are in: keep it until the engine is done.
fn file_args(
    state: &WritebackState,
    cfg: &SuperPickyConfig,
    command: &str,
    root: &Path,
    files: &[PathBuf],
) -> (Vec<OsString>, Option<TempList>) {
    let mut args: Vec<OsString> = vec![command.into(), root.as_os_str().to_os_string()];
    if require(state, cfg, CAP_FILES_FROM).is_err() {
        args.extend(files.iter().map(|f| f.clone().into_os_string()));
        return (args, None);
    }
    let list = TempList::new("files", files.iter().map(|f| f.to_string_lossy().into()).collect());
    args.push("--files-from".into());
    args.push(list.0.clone().into_os_string());
    (args, Some(list))
}

/// [`run_writeback`] for a command named like its capability that takes the photos
/// themselves, followed by `options`.
fn run_on_files(
    state: &WritebackState,
    cfg: &SuperPickyConfig,
    command: &str,
    paths: &[PathBuf],
    options: &[OsString],
) -> WritebackOutcome {
    let lists = std::cell::RefCell::new(Vec::new());
    run_writeback(state, cfg, command, paths, |root, files| {
        let (mut args, list) = file_args(state, cfg, command, root, files);
        lists.borrow_mut().extend(list);
        args.extend_from_slice(options);
        args
    })
}

fn species_args(prefix: &str, name: &SpeciesName) -> Vec<OsString> {
    vec![
        format!("--{prefix}cn").into(),
        name.cn.clone().into(),
        format!("--{prefix}en").into(),
        name.en.clone().into(),
    ]
}

/// 把 `rating` 写回选片结果。引擎改文件期间一直持有 `store` 的写锁，并把照片此刻的旗标
/// 一起传过去：打星后马上按的 P / X 不会被引擎晚到的写入盖掉；引擎工作时按的，等它写完、
/// 路径表换成搬走后的新位置再写。
///
/// Writes `rating` for `paths` back into their SuperPicky results. The engine rewrites the
/// flag, so it is given the one each photo has now, and `store`'s write lock is held while it
/// works: a flag pressed meanwhile is written afterwards, to where the photo was moved.
pub fn set_rating(
    state: &WritebackState,
    cfg: &SuperPickyConfig,
    paths: &[PathBuf],
    rating: u8,
    store: &crate::marks::Store,
) -> WritebackOutcome {
    let with_pick = require(state, cfg, CAP_SET_RATING_PICK).is_ok();
    let mut out = WritebackOutcome::default();
    let _ = store.rename_files(|| {
        let mut by_flag: BTreeMap<i8, Vec<PathBuf>> = BTreeMap::new();
        for p in paths {
            let flag = if with_pick { crate::marks::flag_on_disk(p) } else { 0 };
            by_flag.entry(flag).or_default().push(p.clone());
        }
        let sidecars: Vec<Option<PathBuf>> = paths.iter().map(|p| crate::scanner::existing_sidecar(p)).collect();
        let runs = by_flag.into_iter().map(|(flag, files)| {
            let mut options: Vec<OsString> = vec!["--rating".into(), rating.to_string().into()];
            if with_pick {
                options.push(format!("--pick={flag}").into());
            }
            run_on_files(state, cfg, CAP_SET_RATING, &files, &options)
        });
        out = runs.reduce(merge_outcomes).unwrap_or_else(|| WritebackOutcome { status: "ok".into(), ..Default::default() });
        Ok::<_, std::convert::Infallible>(moved_files(paths, &sidecars, &out.items))
    });
    out
}

/// One outcome for two runs of the same command.
fn merge_outcomes(mut a: WritebackOutcome, b: WritebackOutcome) -> WritebackOutcome {
    if a.status != b.status {
        a.status = "partial".into();
    }
    a.items.extend(b.items);
    a.moved += b.moved;
    a.failed += b.failed;
    a.unmanaged.extend(b.unmanaged);
    a.detail = a.detail.or(b.detail);
    a
}

/// `(old, new)` for the photos the engine moved and their sidecars. The engine names the RAW
/// of a RAW + JPEG pair, so only the folder is taken from its answer.
fn moved_files(paths: &[PathBuf], sidecars: &[Option<PathBuf>], items: &[WritebackItem]) -> Vec<(PathBuf, PathBuf)> {
    let stem = |s: &str| s.to_lowercase();
    let dirs: HashMap<String, &Path> = items
        .iter()
        .filter(|i| i.moved)
        .filter_map(|i| Some((stem(&i.file), Path::new(i.path.as_deref()?).parent()?)))
        .collect();
    let mut out = Vec::new();
    for (path, sidecar) in paths.iter().zip(sidecars) {
        let Some(dir) = path.file_stem().and_then(|s| dirs.get(&stem(&s.to_string_lossy()))) else { continue };
        for old in std::iter::once(path).chain(sidecar) {
            if let Some(new) = old.file_name().map(|n| dir.join(n)).filter(|n| n.is_file()) {
                out.push((old.clone(), new));
            }
        }
    }
    out
}

/// After `paths` were deleted (trash or permanently): drops their report.db
/// records, so SuperPicky's reports and eBird exports stop counting them.
/// SuperPicky only drops records whose file is really gone, so passing every
/// path that was meant to go is safe even when some deletes failed.
pub fn forget_missing(
    state: &WritebackState,
    cfg: &SuperPickyConfig,
    paths: &[PathBuf],
) -> WritebackOutcome {
    run_on_files(state, cfg, CAP_FORGET_MISSING, paths, &[])
}

/// The photos of `paths` that `dest` takes out of their batch. A move inside the batch
/// keeps the results, so those must not be forgotten.
pub fn moved_out_of_batch(paths: &[PathBuf], dest: &Path) -> Vec<PathBuf> {
    let real = |p: &Path| std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
    let dest_root = find_db(dest).and_then(|db| db.parent().and_then(Path::parent).map(real));
    let (groups, _) = group_by_batch(paths);
    groups
        .into_iter()
        .filter(|(root, _)| dest_root.as_ref() != Some(&real(root)))
        .flat_map(|(_, files)| files)
        .collect()
}

/// 照片改名之后，让选片结果跟着换到新文件名。`pairs` 是改掉的全部文件 (旧, 新)。
/// 映射经临时 JSON 文件传给引擎，见 [`TempList`]。
///
/// After photos were renamed: moves their culling results to the new names. `pairs` lists
/// every renamed file `(old, new)`. The mapping goes through a [`TempList`].
pub fn rename_photos(state: &WritebackState, cfg: &SuperPickyConfig, pairs: &[(PathBuf, PathBuf)]) -> WritebackOutcome {
    let new_of: HashMap<&PathBuf, &PathBuf> = pairs.iter().map(|(a, b)| (a, b)).collect();
    let old: Vec<PathBuf> = pairs.iter().map(|(a, _)| a.clone()).collect();
    let maps = std::cell::RefCell::new(Vec::new());
    run_writeback(state, cfg, CAP_RENAME_PHOTOS, &old, |root, files| {
        let list = files
            .iter()
            .map(|f| serde_json::json!({ "from": f.to_string_lossy(), "to": new_of[f].to_string_lossy() }))
            .collect();
        let map = TempList::new("rename", list);
        let args = vec!["rename-photos".into(), root.as_os_str().to_os_string(), "--map".into(), map.0.clone().into_os_string()];
        maps.borrow_mut().push(map);
        args
    })
}

/// Changes the species of `paths` (a burst changes as a group, as in SuperPicky).
pub fn set_species(
    state: &WritebackState,
    cfg: &SuperPickyConfig,
    paths: &[PathBuf],
    species: &SpeciesName,
) -> WritebackOutcome {
    let mut options = species_args("", species);
    options.push("--latin".into());
    options.push(species.latin.clone().into());
    run_on_files(state, cfg, CAP_SET_SPECIES, paths, &options)
}

/// Marks `paths` as not a bird: species cleared, no-bird rating, moved (bursts are not affected).
pub fn mark_no_bird(state: &WritebackState, cfg: &SuperPickyConfig, paths: &[PathBuf]) -> WritebackOutcome {
    run_on_files(state, cfg, CAP_MARK_NO_BIRD, paths, &[])
}

/// Retags every photo of `from` in the batch holding `any_file` as `to`.
pub fn merge_species(
    state: &WritebackState,
    cfg: &SuperPickyConfig,
    any_file: &Path,
    from: &SpeciesName,
    to: &SpeciesName,
) -> WritebackOutcome {
    run_writeback(
        state,
        cfg,
        CAP_MERGE_SPECIES,
        &[any_file.to_path_buf()],
        |root, _files| merge_args(root, from, to),
    )
}

/// 整种合并的预览 / What a whole-species merge would change.
#[derive(Serialize, serde::Deserialize, Clone, Debug, Default, PartialEq)]
pub struct MergePlan {
    pub photos: u32,
    pub bursts: u32,
    /// 相对批次根目录，空串是根目录本身 / Relative to the batch; empty means the batch itself.
    pub folders: Vec<String>,
}

/// Asks the engine what `merge_species` with the same arguments would change; changes nothing.
pub fn merge_species_plan(
    state: &WritebackState,
    cfg: &SuperPickyConfig,
    any_file: &Path,
    from: &SpeciesName,
    to: &SpeciesName,
) -> Result<MergePlan, String> {
    require(state, cfg, CAP_MERGE_SPECIES_PLAN)?;
    let (groups, _) = group_by_batch(&[any_file.to_path_buf()]);
    let Some((root, _)) = groups.into_iter().next() else {
        return Ok(MergePlan::default());
    };
    let mut args = merge_args(&root, from, to);
    args.push("--dry-run".into());
    args.push("--jsonl".into());
    let _serial = state.run.lock().unwrap_or_else(|e| e.into_inner());
    let (stdout, stderr) = run_cli(cfg, &args, writeback_timeout(1))?;
    let plan = stdout
        .lines()
        .filter_map(|l| serde_json::from_str::<serde_json::Value>(l.trim()).ok())
        .find(|v| v["event"] == "merge_plan")
        .and_then(|v| serde_json::from_value(v).ok());
    plan.ok_or_else(|| parse_output(&stdout).2.unwrap_or_else(|| tail(&stderr, 20)))
}

fn merge_args(root: &Path, from: &SpeciesName, to: &SpeciesName) -> Vec<OsString> {
    let mut args: Vec<OsString> = vec!["merge-species".into(), root.as_os_str().to_os_string()];
    args.extend(species_args("from-", from));
    args.extend(species_args("", to));
    args.push("--latin".into());
    args.push(to.latin.clone().into());
    args
}

fn stem_lower(path: &Path) -> String {
    path.file_stem()
        .map(|s| s.to_string_lossy().to_lowercase())
        .unwrap_or_default()
}

/// Parses `reidentify --jsonl` stdout into per-photo candidates and the `done` status.
pub fn parse_candidates(stdout: &str) -> (Vec<ReidPhoto>, Option<String>, Option<String>) {
    let mut photos = Vec::new();
    let mut status = None;
    let mut fatal = None;
    for line in stdout.lines() {
        let Ok(v) = serde_json::from_str::<serde_json::Value>(line.trim()) else {
            continue;
        };
        let s = |k: &str| v.get(k).and_then(|x| x.as_str()).map(str::to_string);
        match v.get("event").and_then(|e| e.as_str()) {
            Some("candidates") => {
                let candidates = v
                    .get("candidates")
                    .and_then(|c| c.as_array())
                    .map(|list| {
                        list.iter()
                            .map(|c| {
                                let cs = |k: &str| {
                                    c.get(k)
                                        .and_then(|x| x.as_str())
                                        .unwrap_or_default()
                                        .to_string()
                                };
                                Candidate {
                                    cn: cs("cn"),
                                    en: cs("en"),
                                    latin: cs("latin"),
                                    confidence: c.get("confidence").and_then(|x| x.as_f64()),
                                }
                            })
                            .collect()
                    })
                    .unwrap_or_default();
                photos.push(ReidPhoto {
                    path: None,
                    file: s("file").unwrap_or_default(),
                    ok: v.get("ok").and_then(|x| x.as_bool()).unwrap_or(false),
                    error: s("error"),
                    current_cn: s("current_cn").unwrap_or_default(),
                    current_en: s("current_en").unwrap_or_default(),
                    candidates,
                });
            }
            Some("error") if v.get("fatal").and_then(|x| x.as_bool()).unwrap_or(false) => {
                fatal = s("message");
            }
            Some("done") => status = s("status"),
            _ => {}
        }
    }
    (photos, status, fatal)
}

/// Re-identifies `paths` with SuperPicky's saved Bird ID settings (read-only).
pub fn reidentify(
    state: &WritebackState,
    cfg: &SuperPickyConfig,
    paths: &[PathBuf],
    top: u8,
) -> ReidOutcome {
    let (groups, unmanaged) = group_by_batch(paths);
    let unmanaged = lossy(&unmanaged);
    if groups.is_empty() {
        return ReidOutcome {
            status: "ok".into(),
            unmanaged,
            ..Default::default()
        };
    }
    if let Err(detail) = require(state, cfg, CAP_REIDENTIFY) {
        return ReidOutcome {
            status: "unsupported".into(),
            unmanaged,
            detail: Some(detail),
            ..Default::default()
        };
    }
    let by_stem: HashMap<String, String> = paths
        .iter()
        .map(|p| (stem_lower(p), p.to_string_lossy().into_owned()))
        .collect();
    let _serial = state.run.lock().unwrap_or_else(|e| e.into_inner());
    let mut out = ReidOutcome {
        unmanaged,
        ..Default::default()
    };
    let mut any_failed = false;
    for (root, files) in groups {
        let (mut args, _list) = file_args(state, cfg, CAP_REIDENTIFY, &root, &files);
        args.push("--top".into());
        args.push(top.max(1).to_string().into());
        args.push("--jsonl".into());
        match run_cli(cfg, &args, writeback_timeout(files.len())) {
            Ok((stdout, stderr)) => {
                let (mut photos, status, fatal) = parse_candidates(&stdout);
                if !matches!(status.as_deref(), Some("ok")) {
                    any_failed = true;
                    let detail = fatal.unwrap_or_else(|| tail(&stderr, 20));
                    if !detail.is_empty() {
                        out.detail = Some(detail);
                    }
                }
                for p in &mut photos {
                    p.path = by_stem.get(&p.file.to_lowercase()).cloned();
                }
                out.photos.extend(photos);
            }
            Err(e) => {
                any_failed = true;
                out.detail = Some(e);
            }
        }
    }
    out.status = if !any_failed {
        "ok".into()
    } else if out.photos.iter().any(|p| p.ok) {
        "partial".into()
    } else {
        "failed".into()
    };
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    /// 一个只执行 `body` 的假引擎 / A fake engine that only runs `body`.
    #[cfg(unix)]
    fn fake_engine(dir: &Path, body: &str) -> SuperPickyConfig {
        let script = crate::superpicky_run::tests::write_script(dir, "fake.sh", &format!("#!/bin/sh\n{body}\n"));
        SuperPickyConfig { program: script.to_string_lossy().into_owned(), prefix_args: vec![], lang: None }
    }

    #[test]
    fn output_that_is_not_utf8_is_kept() {
        // "拒绝访问" in GBK between two readable parts.
        let gbk: &[u8] = b"WinError 5: \xbe\xdc\xbe\xf8\xb7\xc3\xce\xca\r\nat startup";
        let text = read_lossy(Some(gbk));
        assert!(text.contains("WinError 5") && text.contains("at startup"), "{text}");
        assert_eq!(read_lossy(None::<&[u8]>), "");
    }

    #[cfg(unix)]
    #[test]
    fn an_engine_that_dies_reports_its_exit_status() {
        let dir = tmp("exit-status");
        let run = |body: &str| run_cli(&fake_engine(&dir, body), &["log".into()], Duration::from_secs(20)).unwrap();

        let (_, err) = run("exit 7");
        assert!(err.contains("`log`") && err.contains('7'), "{err}");
        // The engine's own words stay, invalid bytes included, with the status after them.
        let (_, err) = run("printf 'DLL \\276\\334 failed' >&2; exit 3");
        assert!(err.starts_with("DLL ") && err.contains(" failed\n") && err.ends_with("3)"), "{err}");
        // Success without a word is just as puzzling.
        let (_, err) = run("exit 0");
        assert!(err.contains("`log`"), "{err}");
        // A normal answer gets nothing added.
        assert_eq!(run("echo ok").1, "");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn only_photos_leaving_their_batch_are_forgotten() {
        let dir = std::env::temp_dir().join(format!("bv-moved-out-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        for d in ["a/.superpicky", "a/keep", "b/.superpicky", "plain"] {
            std::fs::create_dir_all(dir.join(d)).unwrap();
        }
        for d in ["a", "b"] {
            std::fs::write(dir.join(d).join(".superpicky/report.db"), b"").unwrap();
        }
        let photos = vec![dir.join("a/X.NEF"), dir.join("plain/Y.NEF")];
        assert!(moved_out_of_batch(&photos, &dir.join("a/keep")).is_empty());
        assert_eq!(moved_out_of_batch(&photos, &dir.join("plain")), vec![dir.join("a/X.NEF")]);
        assert_eq!(moved_out_of_batch(&photos, &dir.join("b")), vec![dir.join("a/X.NEF")]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    fn tmp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("bv-writeback-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn groups_files_by_the_batch_above_them() {
        let root = tmp("group");
        let a = root.join("a");
        let b = root.join("b");
        for batch in [&a, &b] {
            fs::create_dir_all(batch.join(".superpicky")).unwrap();
            fs::write(batch.join(".superpicky/report.db"), b"").unwrap();
            fs::create_dir_all(batch.join("Species/3")).unwrap();
        }
        fs::create_dir_all(root.join("loose")).unwrap();
        let files = vec![
            a.join("Species/3/1.NEF"),
            b.join("Species/3/2.NEF"),
            root.join("loose/3.NEF"),
            a.join("4.NEF"),
        ];
        let (groups, unmanaged) = group_by_batch(&files);
        assert_eq!(groups.len(), 2);
        assert_eq!(groups[0].0, a);
        assert_eq!(
            groups[0].1,
            vec![a.join("Species/3/1.NEF"), a.join("4.NEF")]
        );
        assert_eq!(groups[1].0, b);
        assert_eq!(unmanaged, vec![root.join("loose/3.NEF")]);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn parses_results_warnings_and_done() {
        let out = concat!(
            "{\"event\":\"start\",\"api\":1,\"version\":\"4.7\",\"dir\":\"/x\",\"total\":2}\n",
            "{\"event\":\"result\",\"file\":\"A\",\"ok\":true,\"rating\":4,\"changed\":true,\"moved\":true,\"path\":\"/x/4/A.NEF\",\"error\":null}\n",
            "{\"event\":\"result\",\"file\":\"B\",\"ok\":false,\"moved\":false,\"path\":\"\",\"error\":\"file_missing\"}\n",
            "{\"event\":\"warning\",\"message\":\"not in results: C\",\"file\":\"C\"}\n",
            "not json\n",
            "{\"event\":\"done\",\"status\":\"partial\",\"summary\":{}}\n",
        );
        let (items, status, fatal) = parse_output(out);
        assert_eq!(status.as_deref(), Some("partial"));
        assert_eq!(fatal, None);
        assert_eq!(items.len(), 3);
        assert!(items[0].ok && items[0].moved);
        assert_eq!(items[0].path.as_deref(), Some("/x/4/A.NEF"));
        assert_eq!(items[1].path, None);
        assert_eq!(items[1].error.as_deref(), Some("file_missing"));
        assert_eq!(items[2].file, "C");
        assert!(!items[2].ok);
    }

    #[test]
    fn fatal_error_is_reported() {
        let out = "{\"event\":\"error\",\"message\":\"no report.db\",\"fatal\":true}\n{\"event\":\"done\",\"status\":\"failed\"}\n";
        let (items, status, fatal) = parse_output(out);
        assert!(items.is_empty());
        assert_eq!(status.as_deref(), Some("failed"));
        assert_eq!(fatal.as_deref(), Some("no report.db"));
    }

    #[test]
    fn files_outside_any_batch_are_not_sent() {
        let root = tmp("unmanaged");
        let state = WritebackState::new();
        // A program that does not exist: never started, since nothing is managed.
        let cfg = SuperPickyConfig {
            program: "/nonexistent/superpicky".into(),
            prefix_args: vec![],
            lang: None,
        };
        let out = set_rating(&state, &cfg, &[root.join("x.NEF")], 3, &crate::marks::Store::default());
        assert_eq!(out.status, "ok");
        assert_eq!(out.unmanaged.len(), 1);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn missing_superpicky_is_unsupported_not_failed() {
        let root = tmp("unsupported");
        fs::create_dir_all(root.join(".superpicky")).unwrap();
        fs::write(root.join(".superpicky/report.db"), b"").unwrap();
        let state = WritebackState::new();
        let cfg = SuperPickyConfig {
            program: "/nonexistent/superpicky".into(),
            prefix_args: vec![],
            lang: None,
        };
        let out = set_rating(&state, &cfg, &[root.join("x.NEF")], 3, &crate::marks::Store::default());
        assert_eq!(out.status, "unsupported");
        assert!(out.detail.is_some());
        let _ = fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[test]
    fn runs_set_rating_and_reads_its_events() {
        use std::os::unix::fs::PermissionsExt;
        let root = tmp("run");
        fs::create_dir_all(root.join(".superpicky")).unwrap();
        fs::write(root.join(".superpicky/report.db"), b"").unwrap();
        let args_log = root.join("args.txt");
        let script = root.join("fake-sp.sh");
        fs::write(
            &script,
            format!(
                "#!/bin/sh\nif [ \"$1\" = version ]; then echo '{{\"version\":\"4.7\",\"api\":1,\"capabilities\":[\"process\",\"set-rating\"]}}'; exit 0; fi\n\
                 echo \"$@\" > '{}'\n\
                 echo 'log line' >&2\n\
                 echo '{{\"event\":\"result\",\"file\":\"x\",\"ok\":true,\"moved\":true,\"path\":\"/moved/x.NEF\"}}'\n\
                 echo '{{\"event\":\"done\",\"status\":\"ok\"}}'\n",
                args_log.display()
            ),
        )
        .unwrap();
        fs::set_permissions(&script, fs::Permissions::from_mode(0o755)).unwrap();
        let state = WritebackState::new();
        let cfg = SuperPickyConfig {
            program: script.to_string_lossy().into_owned(),
            prefix_args: vec![],
            lang: None,
        };
        let out = set_rating(&state, &cfg, &[root.join("x.NEF")], 4, &crate::marks::Store::default());
        assert_eq!(out.status, "ok", "{out:?}");
        assert_eq!(out.moved, 1);
        assert_eq!(out.items[0].path.as_deref(), Some("/moved/x.NEF"));
        let args = fs::read_to_string(&args_log).unwrap();
        assert_eq!(
            args.trim(),
            format!(
                "set-rating {} {} --rating 4 --jsonl",
                root.display(),
                root.join("x.NEF").display()
            )
        );
        let _ = fs::remove_dir_all(&root);
    }

    /// A flag set after the star must survive: photos are sent with the flag they have when
    /// the engine starts, and one pressed while it works is written to the moved photo.
    #[cfg(unix)]
    #[test]
    fn a_flag_set_around_the_rating_survives_the_move() {
        use std::os::unix::fs::PermissionsExt;
        let root = tmp("flag");
        fs::create_dir_all(root.join(".superpicky")).unwrap();
        fs::create_dir_all(root.join("new")).unwrap();
        fs::write(root.join(".superpicky/report.db"), b"").unwrap();
        let (a, b) = (root.join("a.NEF"), root.join("b.NEF"));
        for f in [&a, &b] {
            fs::write(f, b"raw").unwrap();
        }
        let (args_log, started) = (root.join("args.txt"), root.join("started"));
        let script = root.join("fake-sp.sh");
        fs::write(
            &script,
            format!(
                "#!/bin/sh\nif [ \"$1\" = version ]; then echo '{{\"version\":\"5\",\"api\":1,\"capabilities\":[\"set-rating\",\"set-rating-pick\"]}}'; exit 0; fi\n\
                 echo \"$@\" >> '{log}'\n\
                 f=\"$3\"; n=$(basename \"$f\" .NEF)\n\
                 touch '{started}'; sleep 0.4\n\
                 mv \"$f\" '{root}/new/'; mv '{root}/'$n.xmp '{root}/new/' 2>/dev/null\n\
                 echo '{{\"event\":\"result\",\"file\":\"'$n'\",\"ok\":true,\"moved\":true,\"path\":\"{root}/new/'$n'.NEF\"}}'\n\
                 echo '{{\"event\":\"done\",\"status\":\"ok\"}}'\n",
                log = args_log.display(),
                started = started.display(),
                root = root.display()
            ),
        )
        .unwrap();
        fs::set_permissions(&script, fs::Permissions::from_mode(0o755)).unwrap();
        let cfg = SuperPickyConfig { program: script.to_string_lossy().into_owned(), prefix_args: vec![], lang: None };
        let mark = |flag: Option<&str>| crate::marks::Mark { rating: 4, flag: flag.map(String::from), label: None, no_rating: false };
        let store = crate::marks::Store::default();
        store.set_folder(1, vec![a.clone(), b.clone()], vec![None, None]);
        store.save(1, 0, &mark(Some("reject"))).unwrap();
        store.save(1, 1, &mark(None)).unwrap();

        let out = std::thread::scope(|sc| {
            sc.spawn(|| {
                while !started.exists() {
                    std::thread::sleep(Duration::from_millis(5));
                }
                store.save(1, 1, &mark(Some("pick"))).unwrap();
            });
            set_rating(&WritebackState::new(), &cfg, &[a.clone(), b.clone()], 4, &store)
        });
        assert_eq!((out.status.as_str(), out.moved, out.items.len()), ("ok", 2, 2), "{out:?}");
        let log = fs::read_to_string(&args_log).unwrap();
        assert!(log.contains("a.NEF --rating 4 --pick=-1 --jsonl"), "{log}");
        assert!(log.contains("b.NEF --rating 4 --pick=0 --jsonl"), "{log}");
        assert_eq!(crate::marks::flag_on_disk(&root.join("new/b.NEF")), 1);
        assert!(!a.with_extension("xmp").exists() && !b.with_extension("xmp").exists(), "no orphan sidecars");
        let _ = fs::remove_dir_all(&root);
    }

    /// Against a real SuperPicky: `BV_SP_E2E_PROGRAM` (e.g. python3), `BV_SP_E2E_ARGS`
    /// (prefix args, `|`-separated, e.g. `/path/main.py|--cli`) and `BV_SP_E2E_FILE`
    /// (a photo in a culled COPY; it is re-rated to 2 and may move).
    /// Run: `cargo test --lib real_superpicky -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn real_superpicky_rates_and_moves() {
        let (Ok(program), Ok(file)) = (
            std::env::var("BV_SP_E2E_PROGRAM"),
            std::env::var("BV_SP_E2E_FILE"),
        ) else {
            return;
        };
        let prefix_args = std::env::var("BV_SP_E2E_ARGS")
            .map(|a| a.split('|').map(str::to_string).collect())
            .unwrap_or_default();
        let state = WritebackState::new();
        let cfg = SuperPickyConfig {
            program,
            prefix_args,
            lang: None,
        };
        let out = set_rating(&state, &cfg, &[PathBuf::from(&file)], 2, &crate::marks::Store::default());
        println!("{out:#?}");
        assert_eq!(out.status, "ok", "{out:?}");
        let moved_to = out.items[0].path.clone().unwrap();
        assert!(Path::new(&moved_to).is_file());
    }

    #[test]
    fn parses_reidentify_candidates() {
        let out = concat!(
            "{\"event\":\"start\",\"api\":1,\"version\":\"4.7\",\"dir\":\"/x\",\"total\":2}\n",
            "{\"event\":\"candidates\",\"file\":\"A\",\"ok\":true,\"current_cn\":\"家燕\",\"current_en\":\"Barn Swallow\",",
            "\"candidates\":[{\"cn\":\"金腰燕\",\"en\":\"Red-rumped Swallow\",\"latin\":\"Cecropis daurica\",\"confidence\":91.5}]}\n",
            "{\"event\":\"candidates\",\"file\":\"B\",\"ok\":false,\"error\":\"file_missing\",\"candidates\":[]}\n",
            "{\"event\":\"done\",\"status\":\"partial\"}\n",
        );
        let (photos, status, _) = parse_candidates(out);
        assert_eq!(status.as_deref(), Some("partial"));
        assert_eq!(photos.len(), 2);
        assert_eq!(photos[0].current_cn, "家燕");
        assert_eq!(photos[0].candidates[0].latin, "Cecropis daurica");
        assert_eq!(photos[0].candidates[0].confidence, Some(91.5));
        assert!(!photos[1].ok);
    }

    #[cfg(unix)]
    #[test]
    fn forget_missing_sends_deleted_paths_to_their_batch() {
        use std::os::unix::fs::PermissionsExt;
        let root = tmp("forget");
        fs::create_dir_all(root.join(".superpicky")).unwrap();
        fs::create_dir_all(root.join("3")).unwrap();
        fs::write(root.join(".superpicky/report.db"), b"").unwrap();
        let args_log = root.join("args.txt");
        let script = root.join("fake-sp.sh");
        fs::write(
            &script,
            format!(
                "#!/bin/sh\nif [ \"$1\" = version ]; then echo '{{\"version\":\"4.7\",\"api\":1,\"capabilities\":[\"forget-missing\"]}}'; exit 0; fi\n\
                 printf '%s\\n' \"$@\" > '{}'\n\
                 echo '{{\"event\":\"result\",\"file\":\"gone\",\"ok\":true,\"forgotten\":true}}'\n\
                 echo '{{\"event\":\"done\",\"status\":\"ok\"}}'\n",
                args_log.display()
            ),
        )
        .unwrap();
        fs::set_permissions(&script, fs::Permissions::from_mode(0o755)).unwrap();
        let state = WritebackState::new();
        let cfg = SuperPickyConfig {
            program: script.to_string_lossy().into_owned(),
            prefix_args: vec![],
            lang: None,
        };
        // The photo is already deleted: its batch is still found from the folder.
        let gone = root.join("3").join("gone.NEF");
        let out = forget_missing(&state, &cfg, std::slice::from_ref(&gone));
        let logged = fs::read_to_string(&args_log).unwrap();
        let root_s = root.to_string_lossy().into_owned();
        let gone_s = gone.to_string_lossy().into_owned();
        let _ = fs::remove_dir_all(&root);
        assert_eq!(out.status, "ok");
        assert_eq!(out.failed, 0);
        assert_eq!(
            logged.lines().collect::<Vec<_>>(),
            vec![
                "forget-missing",
                root_s.as_str(),
                gone_s.as_str(),
                "--jsonl"
            ]
        );
    }

    /// Windows refuses a command line over 32,767 characters (os error 206), which a few
    /// hundred selected photos reach. They go through a file, removed once the engine is done.
    #[cfg(unix)]
    #[test]
    fn many_photos_do_not_go_on_the_command_line() {
        use std::os::unix::fs::PermissionsExt;
        let root = tmp("many");
        fs::create_dir_all(root.join(".superpicky")).unwrap();
        fs::write(root.join(".superpicky/report.db"), b"").unwrap();
        let (args_log, list_log) = (root.join("args.txt"), root.join("list.txt"));
        let script = root.join("fake-sp.sh");
        fs::write(
            &script,
            format!(
                "#!/bin/sh\nif [ \"$1\" = version ]; then echo '{{\"version\":\"5\",\"api\":1,\"capabilities\":[\"set-rating\",\"set-species\",\"mark-no-bird\",\"forget-missing\",\"reidentify\",\"files-from\"]}}'; exit 0; fi\n\
                 printf '%s\\n' \"$@\" > '{}'\n\
                 [ \"$3\" = --files-from ] && cp \"$4\" '{}'\n\
                 echo '{{\"event\":\"done\",\"status\":\"ok\"}}'\n",
                args_log.display(),
                list_log.display()
            ),
        )
        .unwrap();
        fs::set_permissions(&script, fs::Permissions::from_mode(0o755)).unwrap();
        let state = WritebackState::new();
        let cfg = SuperPickyConfig { program: script.to_string_lossy().into_owned(), prefix_args: vec![], lang: None };
        let photos: Vec<PathBuf> = (0..2000).map(|i| root.join(format!("翠鸟_{i:05}.NEF"))).collect();
        let to = SpeciesName { cn: "翠鸟".into(), ..Default::default() };
        let store = crate::marks::Store::default();
        let runs: [(&str, &dyn Fn() -> String); 5] = [
            ("set-rating", &|| set_rating(&state, &cfg, &photos, 4, &store).status),
            ("set-species", &|| set_species(&state, &cfg, &photos, &to).status),
            ("mark-no-bird", &|| mark_no_bird(&state, &cfg, &photos).status),
            ("forget-missing", &|| forget_missing(&state, &cfg, &photos).status),
            ("reidentify", &|| reidentify(&state, &cfg, &photos, 5).status),
        ];
        for (command, run) in runs {
            let _ = fs::remove_file(&list_log);
            assert_eq!(run(), "ok", "{command}");
            let args = fs::read_to_string(&args_log).unwrap();
            assert!(args.starts_with(command) && args.len() < 2000, "{command}: {} bytes", args.len());
            let sent: Vec<PathBuf> = serde_json::from_str(&fs::read_to_string(&list_log).unwrap()).unwrap();
            assert_eq!(sent, photos, "{command}");
            assert!(!Path::new(args.lines().nth(3).unwrap()).exists(), "{command}: the list is left behind");
        }
        let _ = fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[test]
    fn species_commands_pass_names_and_need_their_capability() {
        use std::os::unix::fs::PermissionsExt;
        let root = tmp("species");
        fs::create_dir_all(root.join(".superpicky")).unwrap();
        fs::write(root.join(".superpicky/report.db"), b"").unwrap();
        let args_log = root.join("args.txt");
        let script = root.join("fake-sp.sh");
        fs::write(
            &script,
            format!(
                "#!/bin/sh\nif [ \"$1\" = version ]; then echo '{{\"version\":\"4.7\",\"api\":1,\"capabilities\":[\"set-species\",\"merge-species\",\"merge-species-plan\",\"mark-no-bird\"]}}'; exit 0; fi\n\
                 printf '%s\\n' \"$@\" >> '{}'\n\
                 echo '{{\"event\":\"merge_plan\",\"photos\":3,\"bursts\":1,\"folders\":[\"a/b\"]}}'\n\
                 echo '{{\"event\":\"result\",\"file\":\"x\",\"ok\":true,\"moved\":true,\"path\":\"/n/x.NEF\"}}'\n\
                 echo '{{\"event\":\"done\",\"status\":\"ok\"}}'\n",
                args_log.display()
            ),
        )
        .unwrap();
        fs::set_permissions(&script, fs::Permissions::from_mode(0o755)).unwrap();
        let state = WritebackState::new();
        let cfg = SuperPickyConfig {
            program: script.to_string_lossy().into_owned(),
            prefix_args: vec![],
            lang: None,
        };
        let to = SpeciesName {
            cn: "金腰燕".into(),
            en: "Red-rumped Swallow".into(),
            latin: "Cecropis daurica".into(),
        };
        let file = root.join("x.NEF");
        assert_eq!(
            set_species(&state, &cfg, std::slice::from_ref(&file), &to).status,
            "ok"
        );
        let from = SpeciesName {
            cn: "家燕".into(),
            ..Default::default()
        };
        assert_eq!(merge_species(&state, &cfg, &file, &from, &to).status, "ok");
        let plan = merge_species_plan(&state, &cfg, &file, &from, &to).unwrap();
        assert_eq!(plan, MergePlan { photos: 3, bursts: 1, folders: vec!["a/b".into()] });
        let asked = fs::read_to_string(&args_log).unwrap();
        assert!(asked.trim_end().ends_with("--dry-run\n--jsonl"), "a preview must never run the real merge");
        assert_eq!(mark_no_bird(&state, &cfg, std::slice::from_ref(&file)).status, "ok");
        let logged = fs::read_to_string(&args_log).unwrap();
        let lines: Vec<&str> = logged.lines().collect();
        let root_s = root.to_string_lossy().into_owned();
        let file_s = file.to_string_lossy().into_owned();
        assert_eq!(&lines[lines.len() - 4..], &["mark-no-bird", &root_s, &file_s, "--jsonl"]);
        assert_eq!(
            &lines[..10],
            &[
                "set-species",
                &root_s,
                &file_s,
                "--cn",
                "金腰燕",
                "--en",
                "Red-rumped Swallow",
                "--latin",
                "Cecropis daurica",
                "--jsonl"
            ]
        );
        assert_eq!(
            &lines[10..23], // the preview follows, checked above
            &[
                "merge-species",
                &root_s,
                "--from-cn",
                "家燕",
                "--from-en",
                "",
                "--cn",
                "金腰燕",
                "--en",
                "Red-rumped Swallow",
                "--latin",
                "Cecropis daurica",
                "--jsonl"
            ]
        );
        // No reidentify capability: unsupported, nothing started.
        let r = reidentify(&state, &cfg, &[file], 3);
        assert_eq!(r.status, "unsupported");
        let _ = fs::remove_dir_all(&root);
    }
}
