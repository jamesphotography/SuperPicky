//! One-shot SuperPicky engine queries that answer with JSON events:
//! `process DIR --plan` (pre-run summary), `config get/set/restore-defaults`
//! (the engine's culling settings, rendered by Birdsville's settings window),
//! `regions` (country / region lists) and `doctor` (health check). Each query is
//! gated on the engine's reported capability, so an older engine yields `None`
//! and the caller keeps its previous behaviour.

use std::ffi::OsString;
use std::path::Path;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::superpicky_run::{engine_supports, run_flag_args, RunOptions, SuperPickyConfig};
use crate::superpicky_writeback::{run_cli, run_cli_with_status};

/// `--plan` scans the folder; slow or network drives can take a while.
const PLAN_TIMEOUT: Duration = Duration::from_secs(60);
/// Settings and region queries only read small files.
const QUICK_TIMEOUT: Duration = Duration::from_secs(30);
/// Single-image bird identification (model load + YOLO + classifier).
const IDENTIFY_TIMEOUT: Duration = Duration::from_secs(120);
/// `doctor --deep` loads every model once; a cold CoreML compile took ~30 s.
const DOCTOR_DEEP_TIMEOUT: Duration = Duration::from_secs(300);

fn default_true() -> bool {
    true
}

/// Options for single-image `identify --json`.
#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct IdentifyOptions {
    pub top: Option<u32>,
    #[serde(default = "default_true")]
    pub use_yolo: bool,
    #[serde(default = "default_true")]
    pub use_gps: bool,
    #[serde(default = "default_true")]
    pub use_ebird: bool,
    pub country: Option<String>,
    pub region: Option<String>,
}

impl Default for IdentifyOptions {
    fn default() -> Self {
        Self {
            top: Some(5),
            use_yolo: true,
            use_gps: true,
            use_ebird: true,
            country: None,
            region: None,
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct IdentifyCandidate {
    pub cn_name: Option<String>,
    pub en_name: Option<String>,
    pub scientific_name: Option<String>,
    pub confidence: f64,
    pub ebird_code: Option<String>,
    pub class_id: Option<i64>,
    pub pinyin: Option<String>,
    pub rarity_tier: Option<String>,
    pub iucn: Option<String>,
    pub china_protection: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct IdentifyGps {
    pub lat: f64,
    pub lon: f64,
    pub country_code: Option<String>,
    pub subnational_code: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct IdentifyGeoFilter {
    pub enabled: bool,
    pub tier: Option<String>,
    pub region_code: Option<String>,
    pub species_count: Option<u64>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct IdentifyResult {
    pub image: String,
    pub results: Vec<IdentifyCandidate>,
    pub bbox: Option<[i32; 4]>,
    pub image_size: Option<[u32; 2]>,
    pub gps: Option<IdentifyGps>,
    pub geo_filter: Option<IdentifyGeoFilter>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct SpeciesSearchItem {
    pub key: String,
    pub cn_name: Option<String>,
    pub en_name: Option<String>,
    pub scientific_name: Option<String>,
    pub ebird_code: Option<String>,
    pub pinyin: Option<String>,
    #[serde(rename = "match")]
    pub match_kind: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct SpeciesSearchResult {
    pub query: String,
    pub results: Vec<SpeciesSearchItem>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct SpeciesInfo {
    pub key: String,
    pub cn_name: Option<String>,
    pub en_name: Option<String>,
    pub scientific_name: Option<String>,
    pub family: Option<String>,
    pub order: Option<String>,
    pub rarity_tier: Option<String>,
    pub iucn: Option<String>,
    pub intro: Option<String>,
    pub china_protection: Option<String>,
    pub pinyin: Option<String>,
    pub ebird_code: Option<String>,
}

/// 引擎存放设置、模型的用户目录，规则与 `config.py` 的 `get_app_config_dir` 一致。
/// Where the engine keeps its settings and models; same rule as `get_app_config_dir` in `config.py`.
pub(crate) fn user_dir() -> Option<std::path::PathBuf> {
    let home = std::path::PathBuf::from(std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })?);
    let base = if cfg!(target_os = "macos") {
        home.join("Library").join("Application Support")
    } else if cfg!(windows) {
        home.join("AppData").join("Local")
    } else {
        home.join(".config")
    };
    Some(base.join("SuperPicky"))
}

/// Picks the first `event` line of that name from JSON Lines output and returns its
/// other fields. Otherwise reports the engine's fatal error message, or the stderr tail.
pub fn pick_event(stdout: &str, stderr: &str, event: &str) -> Result<Map<String, Value>, String> {
    let mut fatal: Option<String> = None;
    for line in stdout.lines() {
        let Ok(Value::Object(mut obj)) = serde_json::from_str::<Value>(line.trim()) else {
            continue;
        };
        match obj.get("event").and_then(Value::as_str) {
            Some(name) if name == event => {
                obj.remove("event");
                return Ok(obj);
            }
            Some("error") if fatal.is_none() => {
                fatal = obj.get("message").and_then(Value::as_str).map(str::to_string);
            }
            _ => {}
        }
    }
    Err(fatal.unwrap_or_else(|| {
        let tail: Vec<&str> = stderr.lines().rev().take(20).collect();
        let tail: Vec<&str> = tail.into_iter().rev().collect();
        if tail.is_empty() {
            format!("SuperPicky gave no '{event}' answer")
        } else {
            tail.join("\n")
        }
    }))
}

/// The pre-run summary for `dir` with these options (`process DIR --plan --jsonl`).
/// Read-only on the engine side. `Ok(None)` when the engine lacks the `plan` capability.
pub fn plan(cfg: &SuperPickyConfig, dir: &Path, opts: &RunOptions) -> Result<Option<Map<String, Value>>, String> {
    if !engine_supports(cfg, "plan") {
        return Ok(None);
    }
    let mut args: Vec<OsString> = vec!["process".into(), dir.as_os_str().to_owned(), "--plan".into(), "--jsonl".into()];
    args.extend(run_flag_args(opts));
    let (out, err) = run_cli(cfg, &args, PLAN_TIMEOUT)?;
    pick_event(&out, &err, "plan").map(Some)
}

/// Every `event` line of that name, without the `event` field.
pub fn all_events(stdout: &str, event: &str) -> Vec<Map<String, Value>> {
    stdout
        .lines()
        .filter_map(|line| match serde_json::from_str::<Value>(line.trim()) {
            Ok(Value::Object(mut obj)) if obj.get("event").and_then(Value::as_str) == Some(event) => {
                obj.remove("event");
                Some(obj)
            }
            _ => None,
        })
        .collect()
}

/// The engine's settings sections (`config get --jsonl`), in its order. Each section has
/// `page` / `id` / `title` / `order` / `collapsed` / `fields`; see the engine's
/// core/settings_schema.py. `Ok(None)` when the engine lacks the `config` capability.
pub fn config_get(cfg: &SuperPickyConfig) -> Result<Option<Vec<Map<String, Value>>>, String> {
    if !engine_supports(cfg, "config") {
        return Ok(None);
    }
    let args: Vec<OsString> = vec!["config".into(), "get".into(), "--jsonl".into()];
    let (out, err) = run_cli(cfg, &args, QUICK_TIMEOUT)?;
    let sections = all_events(&out, "settings_section");
    if sections.is_empty() {
        return pick_event(&out, &err, "settings_section").map(|s| Some(vec![s]));
    }
    Ok(Some(sections))
}

/// Writes `key=value` pairs (`config set`): all of them or none. Returns the engine's
/// `settings_changed` (`changed` / `clamped` / `linked`); an unknown key or bad value is
/// an error carrying the engine's translated message.
pub fn config_set(cfg: &SuperPickyConfig, pairs: &[(String, String)]) -> Result<Map<String, Value>, String> {
    if pairs.is_empty() {
        return Ok(Map::new());
    }
    let mut args: Vec<OsString> = vec!["config".into(), "set".into()];
    args.extend(pairs.iter().map(|(k, v)| OsString::from(format!("{k}={v}"))));
    args.push("--jsonl".into());
    let (out, err) = run_cli(cfg, &args, QUICK_TIMEOUT)?;
    pick_event(&out, &err, "settings_changed")
}

/// Restores the engine's default settings (it backs up the old file first).
/// Returns `{ok, backup}`.
pub fn config_restore(cfg: &SuperPickyConfig) -> Result<Map<String, Value>, String> {
    let args: Vec<OsString> = vec!["config".into(), "restore-defaults".into(), "--jsonl".into()];
    let (out, err) = run_cli(cfg, &args, QUICK_TIMEOUT)?;
    pick_event(&out, &err, "result")
}

/// Countries (`country == None`) or one country's regions, for the Bird ID location
/// picker. `system_country` is the OS region (two letters, from the webview locale); the
/// engine puts it first in the shortlist. `Ok(None)` when the engine lacks `regions`.
pub fn regions(
    cfg: &SuperPickyConfig,
    country: Option<&str>,
    system_country: Option<&str>,
) -> Result<Option<Map<String, Value>>, String> {
    if !engine_supports(cfg, "regions") {
        return Ok(None);
    }
    let mut args: Vec<OsString> = vec!["regions".into()];
    if let Some(c) = country.map(str::trim).filter(|c| !c.is_empty()) {
        args.push(c.into());
    }
    // Older engines reject the flag, so only pass it when they say they know it.
    let knows_flag = engine_supports(cfg, "regions-system-country");
    if let Some(sc) = system_country
        .map(str::trim)
        .filter(|c| knows_flag && c.len() == 2 && c.chars().all(|ch| ch.is_ascii_alphabetic()))
    {
        args.push("--system-country".into());
        args.push(sc.into());
    }
    args.push("--jsonl".into());
    let (out, err) = run_cli(cfg, &args, QUICK_TIMEOUT)?;
    pick_event(&out, &err, "result").map(Some)
}

/// The engine's health check (`doctor [--deep]`); read-only. `Ok(None)` when the engine
/// lacks the `doctor` capability.
pub fn doctor(cfg: &SuperPickyConfig, deep: bool) -> Result<Option<Map<String, Value>>, String> {
    if !engine_supports(cfg, "doctor") {
        return Ok(None);
    }
    let mut args: Vec<OsString> = vec!["doctor".into()];
    if deep {
        args.push("--deep".into());
    }
    args.push("--jsonl".into());
    let timeout = if deep { DOCTOR_DEEP_TIMEOUT } else { QUICK_TIMEOUT };
    let (out, err) = run_cli(cfg, &args, timeout)?;
    pick_event(&out, &err, "result").map(Some)
}

/// The folder's previous processing log (`log DIR`), one `{level, message}` per line; empty
/// when there is none. Read-only. `Ok(None)` when the engine lacks the `log` capability.
pub fn previous_log(cfg: &SuperPickyConfig, dir: &Path) -> Result<Option<Vec<Map<String, Value>>>, String> {
    if !engine_supports(cfg, "log") {
        return Ok(None);
    }
    let args: Vec<OsString> = vec!["log".into(), dir.as_os_str().to_owned(), "--jsonl".into()];
    let (out, err) = run_cli(cfg, &args, PLAN_TIMEOUT)?;
    pick_ok_done(&out, &err)?;
    Ok(Some(all_events(&out, "log")))
}

/// Fails with the engine's own message unless the output ends in `done` with status `ok`.
fn pick_ok_done(stdout: &str, stderr: &str) -> Result<(), String> {
    let done = pick_event(stdout, stderr, "done")?;
    if done.get("status").and_then(Value::as_str) == Some("ok") {
        return Ok(());
    }
    // Asking for an event that never comes yields the fatal error text or the stderr tail.
    pick_event(stdout, stderr, "").map(|_| ())
}

/// Anonymous usage statistics: `status` / `on` / `off` / `ping` (one launch report, sent
/// only while switched on). Returns whether it is on; `Ok(None)` without the capability.
pub fn telemetry(cfg: &SuperPickyConfig, action: &str) -> Result<Option<bool>, String> {
    if !["status", "on", "off", "ping"].contains(&action) {
        return Err(format!("unknown telemetry action: {action}"));
    }
    if !engine_supports(cfg, "telemetry") {
        return Ok(None);
    }
    let args: Vec<OsString> = vec!["telemetry".into(), action.into(), "--jsonl".into()];
    let (out, err) = run_cli(cfg, &args, QUICK_TIMEOUT)?;
    pick_event(&out, &err, "result").map(|r| Some(r.get("enabled").and_then(Value::as_bool).unwrap_or(false)))
}

/// Builds argv for `identify <image> --json ...` with each argument pushed separately.
pub fn identify_args(image: &Path, opts: &IdentifyOptions) -> Vec<OsString> {
    let top = opts.top.unwrap_or(5).clamp(1, 50);
    let mut args: Vec<OsString> = vec![
        "identify".into(),
        image.as_os_str().to_owned(),
        "--json".into(),
        "--top".into(),
        top.to_string().into(),
    ];
    if !opts.use_yolo {
        args.push("--no-yolo".into());
    }
    if !opts.use_gps {
        args.push("--no-gps".into());
    }
    if !opts.use_ebird {
        args.push("--no-ebird".into());
    }
    if let Some(country) = opts.country.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        args.push("--country".into());
        args.push(country.into());
        if let Some(region) = opts.region.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            args.push("--region".into());
            args.push(region.into());
        }
    }
    args
}

/// Last non-empty line of text (trimmed).
pub(crate) fn last_non_empty_line(s: &str) -> Option<&str> {
    s.lines().rev().map(str::trim).find(|l| !l.is_empty())
}

/// Parses the last non-empty JSON line from a `--json` command, or returns the last stderr line on error.
pub(crate) fn parse_single_json<T: serde::de::DeserializeOwned>(
    stdout: &str,
    stderr: &str,
    exit_code: Option<i32>,
    context: &str,
) -> Result<T, String> {
    if exit_code != Some(0) {
        return Err(last_non_empty_line(stderr)
            .map(str::to_string)
            .unwrap_or_else(|| match exit_code {
                Some(code) => format!("SuperPicky {context} failed (exit code {code})"),
                None => format!("SuperPicky {context} failed"),
            }));
    }
    let line = last_non_empty_line(stdout).ok_or_else(|| {
        last_non_empty_line(stderr)
            .map(str::to_string)
            .unwrap_or_else(|| format!("SuperPicky {context} produced no JSON output"))
    })?;
    serde_json::from_str::<T>(line).map_err(|e| {
        last_non_empty_line(stderr)
            .map(str::to_string)
            .unwrap_or_else(|| format!("SuperPicky {context} returned invalid JSON: {e}"))
    })
}

/// Runs `identify <image> --json` without touching the photo or any `report.db`.
pub fn identify(
    cfg: &SuperPickyConfig,
    image: &Path,
    opts: &IdentifyOptions,
) -> Result<IdentifyResult, String> {
    let args = identify_args(image, opts);
    let (code, out, err) = run_cli_with_status(cfg, &args, IDENTIFY_TIMEOUT)?;
    parse_single_json(&out, &err, code, "identify")
}

/// Builds argv for `species search <query> --json --limit N`.
pub fn species_search_args(query: &str, limit: Option<u32>) -> Vec<OsString> {
    let lim = limit.unwrap_or(30).clamp(1, 200);
    vec![
        "species".into(),
        "search".into(),
        query.into(),
        "--json".into(),
        "--limit".into(),
        lim.to_string().into(),
    ]
}

/// Builds argv for `species info <key> --json`.
pub fn species_info_args(key: &str) -> Vec<OsString> {
    vec!["species".into(), "info".into(), key.into(), "--json".into()]
}

/// Searches bird species via `species search <query> --json`.
pub fn species_search(
    cfg: &SuperPickyConfig,
    query: &str,
    limit: Option<u32>,
) -> Result<SpeciesSearchResult, String> {
    let args = species_search_args(query, limit);
    let (code, out, err) = run_cli_with_status(cfg, &args, QUICK_TIMEOUT)?;
    parse_single_json(&out, &err, code, "species search")
}

/// Fetches detailed info for one species via `species info <key> --json`.
pub fn species_info(cfg: &SuperPickyConfig, key: &str) -> Result<SpeciesInfo, String> {
    let args = species_info_args(key);
    let (code, out, err) = run_cli_with_status(cfg, &args, QUICK_TIMEOUT)?;
    parse_single_json(&out, &err, code, "species info")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pick_event_returns_fields_without_event() {
        let out = "noise\n{\"event\":\"plan\",\"dir\":\"/a\",\"blocked\":null}\n{\"event\":\"done\",\"status\":\"ok\"}\n";
        let plan = pick_event(out, "", "plan").unwrap();
        assert_eq!(plan.get("dir").and_then(Value::as_str), Some("/a"));
        assert!(plan.get("event").is_none());
    }

    #[test]
    fn pick_event_reports_fatal_error_then_stderr() {
        let out = "{\"event\":\"error\",\"message\":\"Config: bad\",\"fatal\":true}\n{\"event\":\"done\",\"status\":\"failed\"}\n";
        assert_eq!(pick_event(out, "trace", "plan").unwrap_err(), "Config: bad");
        assert_eq!(pick_event("", "a\nb", "plan").unwrap_err(), "a\nb");
        assert!(pick_event("", "", "plan").unwrap_err().contains("plan"));
    }

    #[test]
    fn a_failed_done_reports_the_engines_message() {
        assert!(pick_ok_done("{\"event\":\"done\",\"status\":\"ok\"}\n", "").is_ok());
        let out = "{\"event\":\"error\",\"message\":\"cannot read\",\"fatal\":true}\n{\"event\":\"done\",\"status\":\"failed\"}\n";
        assert_eq!(pick_ok_done(out, "trace").unwrap_err(), "cannot read");
        assert!(pick_ok_done("", "").is_err());
    }

    #[test]
    fn telemetry_rejects_unknown_actions() {
        let cfg = crate::superpicky_run::resolve_config(None);
        assert!(telemetry(&cfg, "--help").is_err());
    }

    #[test]
    fn all_events_keeps_order() {
        let out = "{\"event\":\"settings_section\",\"id\":\"a\"}\nx\n{\"event\":\"settings_section\",\"id\":\"b\"}\n{\"event\":\"done\",\"status\":\"ok\"}\n";
        let ids: Vec<_> = all_events(out, "settings_section")
            .into_iter()
            .map(|s| s.get("id").and_then(Value::as_str).unwrap().to_string())
            .collect();
        assert_eq!(ids, ["a", "b"]);
    }

    #[test]
    fn identify_args_switches_and_country_region_pair() {
        let img = std::env::temp_dir().join("bird photo.jpg");
        let defaults = identify_args(&img, &IdentifyOptions::default());
        assert_eq!(
            defaults,
            vec![
                OsString::from("identify"),
                img.as_os_str().to_owned(),
                OsString::from("--json"),
                OsString::from("--top"),
                OsString::from("5"),
            ]
        );

        let all_off = identify_args(
            &img,
            &IdentifyOptions {
                top: Some(10),
                use_yolo: false,
                use_gps: false,
                use_ebird: false,
                country: Some("AU".into()),
                region: Some("AU-NT".into()),
            },
        );
        assert_eq!(
            all_off,
            vec![
                OsString::from("identify"),
                img.as_os_str().to_owned(),
                OsString::from("--json"),
                OsString::from("--top"),
                OsString::from("10"),
                OsString::from("--no-yolo"),
                OsString::from("--no-gps"),
                OsString::from("--no-ebird"),
                OsString::from("--country"),
                OsString::from("AU"),
                OsString::from("--region"),
                OsString::from("AU-NT"),
            ]
        );

        // Region without country is omitted.
        let orphan_region = identify_args(
            &img,
            &IdentifyOptions {
                region: Some("AU-NT".into()),
                ..IdentifyOptions::default()
            },
        );
        assert!(!orphan_region.contains(&OsString::from("--region")));
    }

    #[test]
    fn parse_single_json_handles_noise_and_exit_error() {
        let noisy_stdout = "loading model...\n{\"image\":\"a.jpg\",\"results\":[],\"bbox\":null,\"image_size\":[800,600],\"gps\":null,\"geo_filter\":null}\n";
        let parsed: IdentifyResult =
            parse_single_json(noisy_stdout, "", Some(0), "identify").unwrap();
        assert_eq!(parsed.image, "a.jpg");
        assert_eq!(parsed.image_size, Some([800, 600]));

        let err = parse_single_json::<IdentifyResult>("", "warn\nFile not found\n", Some(1), "identify")
            .unwrap_err();
        assert_eq!(err, "File not found");
        let silent = parse_single_json::<IdentifyResult>("", "", Some(9), "identify").unwrap_err();
        assert!(silent.contains("exit code 9"), "{silent}");
    }

    #[test]
    fn species_args_pass_user_input_as_single_arg() {
        assert_eq!(
            species_search_args("Green-winged Teal", Some(20)),
            vec![
                OsString::from("species"),
                OsString::from("search"),
                OsString::from("Green-winged Teal"),
                OsString::from("--json"),
                OsString::from("--limit"),
                OsString::from("20"),
            ]
        );
        assert_eq!(
            species_info_args("Nymphicus hollandicus"),
            vec![
                OsString::from("species"),
                OsString::from("info"),
                OsString::from("Nymphicus hollandicus"),
                OsString::from("--json"),
            ]
        );
    }

    #[cfg(unix)]
    #[test]
    fn identify_runs_fake_engine_and_handles_failure() {
        use std::os::unix::fs::PermissionsExt;

        let dir = std::env::temp_dir().join(format!("bv-engine-id-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let script = dir.join("fake_engine.sh");
        std::fs::write(
            &script,
            "#!/bin/sh\n\
             if [ \"$1\" = \"--lang\" ]; then shift 2; fi\n\
             if [ \"$2\" = \"missing.jpg\" ]; then\n\
               echo 'debug line' >&2\n\
               echo 'File does not exist' >&2\n\
               exit 1\n\
             fi\n\
             echo 'non-json noise'\n\
             echo '{\"image\":\"ok.jpg\",\"results\":[{\"cn_name\":\"鸡尾鹦鹉\",\"en_name\":\"Cockatiel\",\"scientific_name\":\"Nymphicus hollandicus\",\"confidence\":99.8,\"ebird_code\":\"cockat\",\"class_id\":123,\"pinyin\":\"jī wěi yīng wǔ\",\"rarity_tier\":\"common\",\"iucn\":\"LC\",\"china_protection\":null}],\"bbox\":[10,20,300,400],\"image_size\":[1000,800],\"gps\":null,\"geo_filter\":{\"enabled\":true,\"tier\":\"country\",\"region_code\":\"AU\",\"species_count\":800}}'\n",
        )
        .unwrap();
        let mut perms = std::fs::metadata(&script).unwrap().permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(&script, perms).unwrap();

        let cfg = SuperPickyConfig {
            program: script.to_string_lossy().into_owned(),
            prefix_args: vec![],
            lang: Some("zh-CN".into()),
        };
        let ok = identify(&cfg, Path::new("ok.jpg"), &IdentifyOptions::default()).unwrap();
        assert_eq!(ok.results.len(), 1);
        assert_eq!(ok.results[0].scientific_name.as_deref(), Some("Nymphicus hollandicus"));
        assert_eq!(ok.bbox, Some([10, 20, 300, 400]));

        let err = identify(&cfg, Path::new("missing.jpg"), &IdentifyOptions::default()).unwrap_err();
        assert_eq!(err, "File does not exist");

        let _ = std::fs::remove_dir_all(&dir);
    }
}
