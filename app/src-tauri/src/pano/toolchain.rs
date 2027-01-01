//! Hugin toolchain detection and probing for panorama stitching.

#[cfg(unix)]
use std::fs;
use std::path::{Path, PathBuf};

use serde::Serialize;

#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;

/// The seven Hugin tools required for panorama stitching.
pub const REQUIRED: [&str; 7] = [
    "pto_gen",
    "cpfind",
    "cpclean",
    "autooptimiser",
    "pano_modify",
    "nona",
    "enblend",
];

/// Default search directories (macOS), tried after an optional user-supplied dir.
const DEFAULT_DIRS: &[&str] = &[
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/Applications/Hugin/Hugin.app/Contents/MacOS",
    "/Applications/Hugin/tools_mac",
];

/// Fixed absolute celeste.model candidates (kept separate so tests can override).
const CELESTE_FIXED: &[&str] = &["/opt/homebrew/share/hugin/data/celeste.model"];

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/// Returns `true` when `path` is a regular file with at least one execute bit.
/// On non-unix platforms we only check `is_file()`.
fn is_executable(path: &Path) -> bool {
    #[cfg(unix)]
    {
        let Ok(meta) = fs::metadata(path) else {
            return false;
        };
        if !meta.is_file() {
            return false;
        }
        meta.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    {
        path.is_file()
    }
}

/// Returns `true` when every name in `REQUIRED` is found as an executable
/// inside `dir`.
fn dir_has_all_tools(dir: &Path) -> bool {
    REQUIRED.iter().all(|name| is_executable(&dir.join(name)))
}

/// Counts how many of the required tools are executable inside `dir`.
fn count_tools(dir: &Path) -> usize {
    REQUIRED.iter().filter(|name| is_executable(&dir.join(name))).count()
}

/// Returns the names of tools that are **not** executable inside `dir`.
fn missing_tools(dir: &Path) -> Vec<String> {
    REQUIRED
        .iter()
        .filter(|name| !is_executable(&dir.join(name)))
        .map(|s| (*s).to_owned())
        .collect()
}

/// Builds the ordered list of candidate directories.
fn candidate_dirs(user_dir: Option<&Path>) -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Some(ud) = user_dir {
        dirs.push(ud.to_path_buf());
    }
    for d in DEFAULT_DIRS {
        dirs.push(PathBuf::from(d));
    }
    dirs
}

/// Searches for `celeste.model` given the chosen `bin_dir` and a list of
/// fixed absolute fallback paths.  Exposed as `pub(crate)` so tests can
/// supply their own fallback list without touching the real filesystem.
pub(crate) fn find_celeste(bin_dir: &Path, fixed_candidates: &[&str]) -> Option<PathBuf> {
    // 1. Relative to bin_dir: <bin>/../share/hugin/data/celeste.model
    let relative = bin_dir.join("../share/hugin/data/celeste.model");
    if relative.is_file() {
        return Some(relative);
    }

    // 2. Fixed absolute candidates.
    for candidate in fixed_candidates {
        let p = Path::new(candidate);
        if p.is_file() {
            return Some(p.to_path_buf());
        }
    }

    // 3. If bin_dir lives inside a `.app` bundle, look in Resources.
    for ancestor in bin_dir.ancestors() {
        if let Some(name) = ancestor.file_name()
            && name.to_string_lossy().ends_with(".app") {
                let candidate = ancestor.join("Contents/Resources/xrc/data/celeste.model");
                if candidate.is_file() {
                    return Some(candidate);
                }
                break;
            }
    }

    None
}

// ---------------------------------------------------------------------------
// Core logic (testable without machine dependencies)
// ---------------------------------------------------------------------------

/// Locates a complete toolchain within the given candidate directories.
///
/// Returns `Ok(Toolchain)` from the first directory that has all seven tools,
/// or `Err(missing_tool_names)` from the best candidate (most tools present).
fn locate_in(dirs: &[PathBuf], celeste_fixed: &[&str]) -> Result<Toolchain, Vec<String>> {
    for dir in dirs {
        if dir_has_all_tools(dir) {
            let celeste = find_celeste(dir, celeste_fixed);
            return Ok(Toolchain {
                bin_dir: dir.clone(),
                celeste,
            });
        }
    }

    // No complete directory — report missing tools from the best candidate.
    let best = dirs
        .iter()
        .map(|d| (count_tools(d), d))
        .max_by_key(|(count, _)| *count);

    match best {
        Some((_, dir)) => Err(missing_tools(dir)),
        None => Err(REQUIRED.iter().map(|s| (*s).to_owned()).collect()),
    }
}

/// Builds a [`ProbeStatus`] from the given candidate directories.
fn probe_in(dirs: &[PathBuf], celeste_fixed: &[&str]) -> ProbeStatus {
    let supported = cfg!(target_os = "macos");

    match locate_in(dirs, celeste_fixed) {
        Ok(tc) => ProbeStatus {
            supported,
            bin_dir: Some(tc.bin_dir.display().to_string()),
            missing: Vec::new(),
            celeste: tc.celeste.is_some(),
        },
        Err(missing) => ProbeStatus {
            supported,
            bin_dir: None,
            missing,
            celeste: false,
        },
    }
}

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

/// Represents a located Hugin toolchain installation.
#[derive(Debug)]
pub struct Toolchain {
    pub bin_dir: PathBuf,
    pub celeste: Option<PathBuf>,
}

impl Toolchain {
    /// Returns the full path to the named tool inside `bin_dir`.
    pub fn tool(&self, name: &str) -> PathBuf {
        self.bin_dir.join(name)
    }
}

/// Serializable probe result returned to the frontend.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeStatus {
    pub supported: bool,
    pub bin_dir: Option<String>,
    pub missing: Vec<String>,
    pub celeste: bool,
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/// Locates a complete Hugin toolchain.
///
/// Search order: `user_dir` (if provided) → `/opt/homebrew/bin` →
/// `/usr/local/bin` → `/Applications/Hugin/Hugin.app/Contents/MacOS` →
/// `/Applications/Hugin/tools_mac`.
///
/// A directory is accepted only when **all seven** required tools are present
/// as executable files.  Returns `Err(missing_tool_names)` when no directory
/// has all seven.
pub fn locate(user_dir: Option<&Path>) -> Result<Toolchain, Vec<String>> {
    locate_in(&candidate_dirs(user_dir), CELESTE_FIXED)
}

/// Wraps [`locate`] into a [`ProbeStatus`] suitable for IPC.
///
/// `supported` reflects platform capability (macOS only), not tool availability.
pub fn probe(user_dir: Option<&Path>) -> ProbeStatus {
    probe_in(&candidate_dirs(user_dir), CELESTE_FIXED)
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::path::PathBuf;
    use std::time::{SystemTime, UNIX_EPOCH};

    /// Creates a unique temporary directory under `std::env::temp_dir()`.
    fn make_temp_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock")
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "superpicky-pano-toolchain-test-{label}-{nanos}"
        ));
        fs::create_dir_all(&dir).expect("create temp dir");
        dir
    }

    /// Removes a directory tree (best-effort).
    fn cleanup(dir: &Path) {
        let _ = fs::remove_dir_all(dir);
    }

    /// Creates an empty file with mode 0o755 (executable on unix).
    #[cfg(unix)]
    fn create_executable(path: &Path) {
        fs::write(path, b"").expect("write tool stub");
        let mut perms = fs::metadata(path).expect("metadata").permissions();
        perms.set_mode(0o755);
        fs::set_permissions(path, perms).expect("set permissions");
    }

    #[cfg(not(unix))]
    fn create_executable(path: &Path) {
        fs::write(path, b"").expect("write tool stub");
    }

    /// Populates `dir` with executable stubs for the given tool names.
    fn populate_tools(dir: &Path, tools: &[&str]) {
        for name in tools {
            create_executable(&dir.join(name));
        }
    }

    // -----------------------------------------------------------------------
    // locate_picks_complete_dir
    // -----------------------------------------------------------------------
    #[test]
    fn locate_picks_complete_dir() {
        let tmp = make_temp_dir("complete");
        populate_tools(&tmp, &REQUIRED);

        let result = locate_in(std::slice::from_ref(&tmp), &[]);
        assert!(result.is_ok(), "expected Ok, got {:?}", result.err());

        let tc = result.unwrap();
        assert_eq!(tc.bin_dir, tmp);

        for name in &REQUIRED {
            assert_eq!(tc.tool(name), tmp.join(name));
        }

        cleanup(&tmp);
    }

    // -----------------------------------------------------------------------
    // locate_reports_missing
    // -----------------------------------------------------------------------
    #[test]
    fn locate_reports_missing() {
        let tmp = make_temp_dir("missing");
        // Only 6 of 7 tools — omit the last one ("enblend").
        let six = &REQUIRED[..6];
        populate_tools(&tmp, six);

        let result = locate_in(std::slice::from_ref(&tmp), &[]);
        assert!(result.is_err(), "expected Err for incomplete dir");

        let missing = result.unwrap_err();
        assert_eq!(missing.len(), 1);
        assert_eq!(missing[0], "enblend");

        cleanup(&tmp);
    }

    // -----------------------------------------------------------------------
    // user_dir_wins
    // -----------------------------------------------------------------------
    #[test]
    fn user_dir_wins() {
        let tmp_user = make_temp_dir("user");
        let tmp_other = make_temp_dir("other");

        // Both directories have all 7 tools.
        populate_tools(&tmp_user, &REQUIRED);
        populate_tools(&tmp_other, &REQUIRED);

        // When both are complete, the first in the list wins.
        let result = locate_in(&[tmp_user.clone(), tmp_other.clone()], &[]);
        assert!(result.is_ok());
        assert_eq!(result.unwrap().bin_dir, tmp_user);

        cleanup(&tmp_user);
        cleanup(&tmp_other);
    }

    // -----------------------------------------------------------------------
    // falls_through_to_next_complete_dir
    // -----------------------------------------------------------------------
    #[test]
    fn falls_through_to_next_complete_dir() {
        let tmp_incomplete = make_temp_dir("incomplete");
        let tmp_complete = make_temp_dir("complete2");

        // First dir has only 3 tools.
        populate_tools(&tmp_incomplete, &REQUIRED[..3]);
        // Second dir has all 7.
        populate_tools(&tmp_complete, &REQUIRED);

        let result = locate_in(&[tmp_incomplete.clone(), tmp_complete.clone()], &[]);
        assert!(result.is_ok());
        assert_eq!(result.unwrap().bin_dir, tmp_complete);

        cleanup(&tmp_incomplete);
        cleanup(&tmp_complete);
    }

    // -----------------------------------------------------------------------
    // find_celeste_relative
    // -----------------------------------------------------------------------
    #[test]
    fn find_celeste_relative() {
        let tmp = make_temp_dir("celeste");
        let bin_dir = tmp.join("bin");
        fs::create_dir_all(&bin_dir).expect("create bin");

        let celeste_dir = tmp.join("share/hugin/data");
        fs::create_dir_all(&celeste_dir).expect("create celeste dir");
        let celeste_file = celeste_dir.join("celeste.model");
        fs::write(&celeste_file, b"model").expect("write celeste");

        let found = find_celeste(&bin_dir, &[]);
        assert!(found.is_some(), "expected to find celeste.model via relative path");

        cleanup(&tmp);
    }

    // -----------------------------------------------------------------------
    // find_celeste_none
    // -----------------------------------------------------------------------
    #[test]
    fn find_celeste_none() {
        let tmp = make_temp_dir("celeste-none");
        let bin_dir = tmp.join("bin");
        fs::create_dir_all(&bin_dir).expect("create bin");

        let found = find_celeste(&bin_dir, &[]);
        assert!(found.is_none(), "expected None when celeste.model is absent");

        cleanup(&tmp);
    }

    // -----------------------------------------------------------------------
    // probe_shape_when_missing
    // -----------------------------------------------------------------------
    #[test]
    fn probe_shape_when_missing() {
        let tmp = make_temp_dir("probe-missing");
        // Empty dir — no tools at all.

        let status = probe_in(std::slice::from_ref(&tmp), &[]);

        if cfg!(target_os = "macos") {
            assert!(status.supported, "macOS should always report supported");
        } else {
            assert!(!status.supported, "non-macOS should report unsupported");
        }

        assert!(status.bin_dir.is_none(), "bin_dir should be None when no complete dir");
        assert_eq!(status.missing.len(), 7, "all 7 tools should be reported missing");
        assert!(!status.celeste, "celeste should be false");

        cleanup(&tmp);
    }
}
