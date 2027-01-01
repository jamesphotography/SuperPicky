//! Runs one external command-line tool (Hugin) with cancel support.
//!
//! stdout goes to null and stderr to a file in `cwd`, so a chatty tool can never
//! fill a pipe and hang. The wait loop polls every 100 ms and kills the child
//! when `cancel` is set (port of PhotoPicky `ToolProcess.swift`).

use std::ffi::OsString;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::Duration;

/// How much of stderr is kept for error messages.
const STDERR_TAIL: u64 = 2048;
const POLL: Duration = Duration::from_millis(100);

#[derive(Debug)]
pub enum ToolError {
    Cancelled,
    Spawn(String),
    Failed { tool: String, stderr_tail: String },
}

impl std::fmt::Display for ToolError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            ToolError::Cancelled => write!(f, "cancelled"),
            ToolError::Spawn(e) => write!(f, "could not start tool: {e}"),
            ToolError::Failed { tool, stderr_tail } => {
                write!(f, "{tool} failed: {}", stderr_tail.trim())
            }
        }
    }
}

/// `nona -i N` rejects frames that fall entirely outside the output; that is not an error.
pub fn is_frame_outside_output(stderr_tail: &str) -> bool {
    stderr_tail.contains("does not contains an image with number")
        || stderr_tail.contains("does not contain an image with number")
}

#[cfg(test)] // the pipeline always passes an environment
pub fn run_tool(
    tool: &Path,
    args: &[OsString],
    cwd: &Path,
    cancel: &AtomicBool,
) -> Result<(), ToolError> {
    run_tool_env(tool, args, cwd, cancel, &[])
}

/// Like [`run_tool`] with extra environment variables for the child.
pub fn run_tool_env(
    tool: &Path,
    args: &[OsString],
    cwd: &Path,
    cancel: &AtomicBool,
    env: &[(OsString, OsString)],
) -> Result<(), ToolError> {
    static SEQ: AtomicU64 = AtomicU64::new(0);
    if cancel.load(Ordering::Relaxed) {
        return Err(ToolError::Cancelled);
    }
    let name = tool
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| tool.to_string_lossy().into_owned());
    let log = cwd.join(format!(
        "tool-{}-{}.log",
        std::process::id(),
        SEQ.fetch_add(1, Ordering::Relaxed)
    ));
    let err_file = File::create(&log).map_err(|e| ToolError::Spawn(e.to_string()))?;
    let result = (|| {
        let mut cmd = Command::new(tool);
        cmd.args(args)
            .current_dir(cwd)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::from(err_file));
        for (k, v) in env {
            cmd.env(k, v);
        }
        let mut child = cmd.spawn().map_err(|e| ToolError::Spawn(e.to_string()))?;
        loop {
            match child.try_wait() {
                Ok(Some(status)) => {
                    if status.success() {
                        return Ok(());
                    }
                    let mut tail = read_tail(&log);
                    if tail.trim().is_empty() {
                        tail = format!("{status}");
                    }
                    return Err(ToolError::Failed { tool: name.clone(), stderr_tail: tail });
                }
                Ok(None) => {}
                Err(e) => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(ToolError::Spawn(e.to_string()));
                }
            }
            if cancel.load(Ordering::Relaxed) {
                let _ = child.kill();
                let _ = child.wait();
                return Err(ToolError::Cancelled);
            }
            std::thread::sleep(POLL);
        }
    })();
    let _ = std::fs::remove_file(&log);
    result
}

fn read_tail(path: &Path) -> String {
    let Ok(mut f) = File::open(path) else { return String::new() };
    let len = f.metadata().map(|m| m.len()).unwrap_or(0);
    if f.seek(SeekFrom::Start(len.saturating_sub(STDERR_TAIL))).is_err() {
        return String::new();
    }
    let mut buf = Vec::new();
    let _ = f.take(STDERR_TAIL).read_to_end(&mut buf);
    String::from_utf8_lossy(&buf).into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(unix)]
    use std::time::Instant;

    fn tmp() -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("bv-proc-test-{}-{:?}", std::process::id(), std::thread::current().id()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[cfg(unix)]
    #[test]
    fn cancel_kills_child_and_cleans_workdir() {
        let dir = tmp();
        let cancel = std::sync::Arc::new(AtomicBool::new(false));
        let c2 = cancel.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(50));
            c2.store(true, Ordering::Relaxed);
        });
        let t = Instant::now();
        let r = run_tool(Path::new("/bin/sleep"), &[OsString::from("30")], &dir, &cancel);
        assert!(matches!(r, Err(ToolError::Cancelled)), "{r:?}");
        assert!(t.elapsed() < Duration::from_secs(2), "{:?}", t.elapsed());
        // the stderr log is removed again
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 0);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn failed_tool_reports_stderr_tail() {
        let dir = tmp();
        let cancel = AtomicBool::new(false);
        let args = [OsString::from("-c"), OsString::from("echo boom >&2; exit 3")];
        match run_tool(Path::new("/bin/sh"), &args, &dir, &cancel) {
            Err(ToolError::Failed { tool, stderr_tail }) => {
                assert_eq!(tool, "sh");
                assert!(stderr_tail.contains("boom"));
            }
            other => panic!("{other:?}"),
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn missing_tool_is_spawn_error() {
        let dir = tmp();
        let cancel = AtomicBool::new(false);
        let r = run_tool(Path::new("/nonexistent/tool"), &[], &dir, &cancel);
        assert!(matches!(r, Err(ToolError::Spawn(_))));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn frame_outside_output_is_skipped() {
        assert!(is_frame_outside_output("x does not contains an image with number 3"));
        assert!(is_frame_outside_output("x does not contain an image with number 3"));
        assert!(!is_frame_outside_output("segfault"));
    }
}
