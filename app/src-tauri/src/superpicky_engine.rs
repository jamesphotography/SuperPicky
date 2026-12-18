//! One-shot SuperPicky engine queries that answer with a single JSON event:
//! `process DIR --plan` (pre-run summary). Settings, regions and the health check
//! join later. Each query is gated on the engine's reported capability, so an
//! older engine yields `None` and the caller keeps its previous behaviour.

use std::ffi::OsString;
use std::path::Path;
use std::time::Duration;

use serde_json::{Map, Value};

use crate::superpicky_run::{engine_supports, run_flag_args, RunOptions, SuperPickyConfig};
use crate::superpicky_writeback::run_cli;

/// `--plan` scans the folder; slow or network drives can take a while.
const PLAN_TIMEOUT: Duration = Duration::from_secs(60);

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
}
