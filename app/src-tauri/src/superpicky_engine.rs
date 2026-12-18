//! One-shot SuperPicky engine queries that answer with JSON events:
//! `process DIR --plan` (pre-run summary), `config get/set/restore-defaults`
//! (the engine's culling settings, rendered by Birdsville's settings window),
//! `regions` (country / region lists) and `doctor` (health check). Each query is
//! gated on the engine's reported capability, so an older engine yields `None`
//! and the caller keeps its previous behaviour.

use std::ffi::OsString;
use std::path::Path;
use std::time::Duration;

use serde_json::{Map, Value};

use crate::superpicky_run::{engine_supports, run_flag_args, RunOptions, SuperPickyConfig};
use crate::superpicky_writeback::run_cli;

/// `--plan` scans the folder; slow or network drives can take a while.
const PLAN_TIMEOUT: Duration = Duration::from_secs(60);
/// Settings and region queries only read small files.
const QUICK_TIMEOUT: Duration = Duration::from_secs(30);
/// `doctor --deep` loads every model once; a cold CoreML compile took ~30 s.
const DOCTOR_DEEP_TIMEOUT: Duration = Duration::from_secs(300);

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
    fn all_events_keeps_order() {
        let out = "{\"event\":\"settings_section\",\"id\":\"a\"}\nx\n{\"event\":\"settings_section\",\"id\":\"b\"}\n{\"event\":\"done\",\"status\":\"ok\"}\n";
        let ids: Vec<_> = all_events(out, "settings_section")
            .into_iter()
            .map(|s| s.get("id").and_then(Value::as_str).unwrap().to_string())
            .collect();
        assert_eq!(ids, ["a", "b"]);
    }
}
