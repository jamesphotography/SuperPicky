//! ExifTool integration (Phase 2): read-only full EXIF / MakerNotes / XMP / IPTC / QuickTime inspector.
//!
//! Never modifies any file; invokes `exiftool` directly (no shell) and passes photo paths through stdin.

use std::collections::BTreeMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Arc;

use serde::Serialize;
use serde_json::Value;
use tauri::State;

use crate::focus::argfile_line;
use crate::thumbs::Thumbs;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExifToolStatus {
    pub available: bool,
    pub path: Option<String>,
    pub version: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExifField {
    pub group: String,
    pub tag: String,
    pub value: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExifHighlight {
    pub key: String,
    pub group: String,
    pub tag: String,
    pub value: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExifGroup {
    pub name: String,
    pub fields: Vec<ExifField>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExifInspectResult {
    pub path: String,
    pub total_tags: usize,
    pub highlights: Vec<ExifHighlight>,
    pub groups: Vec<ExifGroup>,
}

fn new_cmd(bin: &Path) -> Command {
    #[allow(unused_mut)]
    let mut cmd = Command::new(bin);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

/// Where the copy shipped with the app sits, relative to the running executable:
/// `<App>.app/Contents/Resources/exiftool/exiftool` on macOS,
/// `<install dir>\exiftool\exiftool.exe` on Windows. `None` on other systems.
pub fn bundled_exiftool_path(current_exe: &Path) -> Option<PathBuf> {
    let dir = current_exe.parent()?;
    if cfg!(target_os = "macos") {
        Some(dir.parent()?.join("Resources").join("exiftool").join("exiftool"))
    } else if cfg!(target_os = "windows") {
        Some(dir.join("exiftool").join("exiftool.exe"))
    } else {
        None
    }
}

/// The app's own copy, also handed to the engine. Debug builds and tests, which have no
/// bundle around them, use the one in the repository.
pub fn own_exiftool() -> Option<PathBuf> {
    let bundled = std::env::current_exe().ok().and_then(|exe| bundled_exiftool_path(&exe));
    if let Some(p) = bundled.filter(|p| p.is_file()) {
        return Some(p);
    }
    if !cfg!(debug_assertions) {
        return None;
    }
    let rel = if cfg!(target_os = "macos") {
        "exiftools_mac/exiftool"
    } else if cfg!(target_os = "windows") {
        "exiftools_win/exiftool.exe"
    } else {
        return None;
    };
    let repo = Path::new(env!("CARGO_MANIFEST_DIR")).ancestors().nth(2)?;
    Some(repo.join(rel)).filter(|p| p.is_file())
}

/// Locates an `exiftool` executable: optional user override, the app's own copy, `PATH`, then
/// common install locations.
pub fn find_exiftool(custom_path: Option<&str>) -> Option<PathBuf> {
    if let Some(raw) = custom_path.map(str::trim).filter(|s| !s.is_empty()) {
        let p = PathBuf::from(raw);
        if p.is_file() {
            return Some(p);
        }
    }

    if let Some(p) = own_exiftool() {
        return Some(p);
    }

    #[cfg(target_os = "windows")]
    let names = ["exiftool.exe", "exiftool(-k).exe"];
    #[cfg(not(target_os = "windows"))]
    let names = ["exiftool"];

    if let Some(paths) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&paths) {
            for name in names {
                let cand = dir.join(name);
                if cand.is_file() {
                    return Some(cand);
                }
            }
        }
    }

    #[cfg(target_os = "macos")]
    {
        for p in [
            "/opt/homebrew/bin/exiftool",
            "/usr/local/bin/exiftool",
            "/opt/local/bin/exiftool",
        ] {
            let cand = PathBuf::from(p);
            if cand.is_file() {
                return Some(cand);
            }
        }
    }

    #[cfg(target_os = "windows")]
    {
        let mut dirs = vec![
            PathBuf::from(r"C:\Program Files\ExifTool"),
            PathBuf::from(r"C:\exiftool"),
        ];
        if let Some(local) = std::env::var_os("LOCALAPPDATA") {
            dirs.push(PathBuf::from(local).join("Programs").join("ExifTool"));
        }
        for dir in dirs {
            for name in names {
                let cand = dir.join(name);
                if cand.is_file() {
                    return Some(cand);
                }
            }
        }
    }

    None
}

fn probe_sync(custom_path: Option<&str>) -> ExifToolStatus {
    let Some(bin) = find_exiftool(custom_path) else {
        return ExifToolStatus { available: false, path: None, version: None };
    };
    let out = new_cmd(&bin)
        .arg("-ver")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .output();
    match out {
        Ok(o) if o.status.success() => {
            let ver = String::from_utf8_lossy(&o.stdout).trim().to_string();
            ExifToolStatus {
                available: !ver.is_empty(),
                path: Some(bin.to_string_lossy().into_owned()),
                version: (!ver.is_empty()).then_some(ver),
            }
        }
        _ => ExifToolStatus { available: false, path: Some(bin.to_string_lossy().into_owned()), version: None },
    }
}

fn value_to_string(v: &Value) -> String {
    match v {
        Value::Null => String::new(),
        Value::Bool(b) => if *b { "true" } else { "false" }.to_string(),
        Value::Number(n) => n.to_string(),
        Value::String(s) => s.clone(),
        Value::Array(arr) => arr
            .iter()
            .map(value_to_string)
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join(", "),
        Value::Object(map) => serde_json::to_string(map).unwrap_or_default(),
    }
}

/// Group display order so the most relevant photographic groups appear first.
fn group_rank(name: &str) -> (u8, &str) {
    let r = match name {
        "EXIF" => 0,
        "MakerNotes" => 1,
        "Composite" => 2,
        "XMP" => 3,
        "IPTC" => 4,
        "QuickTime" => 5,
        "File" => 6,
        "ICC_Profile" => 7,
        _ => 8,
    };
    (r, name)
}

/// Highlight specs: `(highlight_key, candidate_tag_names_in_priority_order)`.
const HIGHLIGHT_SPECS: &[(&str, &[&str])] = &[
    (
        "shutterCount",
        &[
            "ShutterCount",
            "ImageCount",
            "ShutterCount2",
            "TotalShutterReleases",
            "MechanicalShutterCount",
        ],
    ),
    (
        "focusDistance",
        &[
            "FocusDistance",
            "FocusDistance2",
            "ApproximateFocusDistance",
            "FocusDistanceLower",
            "FocusDistanceUpper",
        ],
    ),
    ("afMode", &["FocusMode", "AFMode", "AutoFocus", "AFType"]),
    (
        "afArea",
        &[
            "AFAreaMode",
            "AFAreaModeSetting",
            "AFPointSelected",
            "AFPointsUsed",
            "PrimaryAFPoint",
        ],
    ),
    (
        "subjectDetect",
        &[
            "SubjectDetection",
            "AFSubjectDetection",
            "SubjectDetectionMode",
            "EyeDetection",
        ],
    ),
    (
        "stabilization",
        &[
            "VibrationReduction",
            "VRMode",
            "ImageStabilization",
            "ISMode",
            "OpticalImageStabilization",
        ],
    ),
    (
        "shutterMode",
        &[
            "ShutterMode",
            "SilentPhotography",
            "ElectronicFrontCurtainShutter",
            "ShutterType",
        ],
    ),
    (
        "driveMode",
        &[
            "ReleaseMode",
            "DriveMode",
            "ShootingMode",
            "ContinuousShootingSpeed",
        ],
    ),
    ("lensId", &["LensID", "LensSpec", "LensType"]),
    (
        "cameraTemp",
        &["CameraTemperature", "SensorTemperature", "AmbientTemperature"],
    ),
];

/// Parses the stdout of `exiftool -json -G0 -a -S` into grouped fields and birding highlights.
pub fn parse_exiftool_json(path: &str, json_str: &str) -> Result<ExifInspectResult, String> {
    let parsed: Value = serde_json::from_str(json_str).map_err(|e| format!("invalid exiftool json: {e}"))?;
    let obj = parsed
        .as_array()
        .and_then(|a| a.first())
        .and_then(|v| v.as_object())
        .ok_or_else(|| "exiftool returned empty metadata".to_string())?;

    let mut by_group: BTreeMap<String, Vec<ExifField>> = BTreeMap::new();
    let mut flat: Vec<ExifField> = Vec::with_capacity(obj.len());

    for (raw_key, val) in obj {
        if raw_key == "SourceFile" {
            continue;
        }
        let value = value_to_string(val);
        if value.is_empty() {
            continue;
        }
        let (group, tag) = match raw_key.split_once(':') {
            Some((g, t)) => (g.to_string(), t.to_string()),
            None => ("Other".to_string(), raw_key.clone()),
        };
        let field = ExifField { group: group.clone(), tag, value };
        by_group.entry(group).or_default().push(field.clone());
        flat.push(field);
    }

    // Build birding / camera highlights in priority order.
    let mut highlights = Vec::new();
    for &(key, candidates) in HIGHLIGHT_SPECS {
        'cand: for &cand in candidates {
            if let Some(f) = flat.iter().find(|f| f.tag.eq_ignore_ascii_case(cand)) {
                highlights.push(ExifHighlight {
                    key: key.to_string(),
                    group: f.group.clone(),
                    tag: f.tag.clone(),
                    value: f.value.clone(),
                });
                break 'cand;
            }
        }
    }

    let mut groups: Vec<ExifGroup> = by_group
        .into_iter()
        .map(|(name, mut fields)| {
            fields.sort_by(|a, b| a.tag.cmp(&b.tag));
            ExifGroup { name, fields }
        })
        .collect();
    groups.sort_by(|a, b| group_rank(&a.name).cmp(&group_rank(&b.name)));

    Ok(ExifInspectResult {
        path: path.to_string(),
        total_tags: flat.len(),
        highlights,
        groups,
    })
}

#[tauri::command]
pub async fn exiftool_probe(custom_path: Option<String>) -> ExifToolStatus {
    tauri::async_runtime::spawn_blocking(move || probe_sync(custom_path.as_deref()))
        .await
        .unwrap_or(ExifToolStatus { available: false, path: None, version: None })
}

/// Runs exiftool with `options` (ASCII) over `paths` and collects its output.
///
/// The paths go through stdin as UTF-8: on Windows a command line reaches exiftool in the system
/// code page, which garbles Chinese paths. A path `argfile_line` refuses is left out.
pub fn run_on_files(bin: &Path, options: &[&str], paths: &[PathBuf]) -> std::io::Result<std::process::Output> {
    let lines: String = paths.iter().filter_map(|p| argfile_line(p)).flat_map(|line| [line, "\n"]).collect();
    let mut child = new_cmd(bin)
        .args(options)
        .args(["-charset", "filename=UTF8", "-@", "-"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    let stdin = child.stdin.take();
    // On its own thread, so neither side can block the other on a full pipe. If exiftool quits
    // early the write fails, and its exit status and stderr tell the caller why.
    let writer = std::thread::spawn(move || {
        if let Some(mut stdin) = stdin {
            let _ = stdin.write_all(lines.as_bytes());
        }
    });
    let out = child.wait_with_output();
    let _ = writer.join();
    out
}

#[tauri::command]
pub async fn exiftool_inspect(
    generation: u64,
    index: u32,
    custom_path: Option<String>,
    thumbs: State<'_, Arc<Thumbs>>,
) -> Result<ExifInspectResult, String> {
    let path = thumbs.path(generation, index).ok_or("stale")?;
    tauri::async_runtime::spawn_blocking(move || {
        let bin = find_exiftool(custom_path.as_deref()).ok_or("exiftool_not_found")?;
        argfile_line(&path).ok_or("unsupported file name")?;
        let out = run_on_files(&bin, &["-json", "-G0", "-a", "-S"], std::slice::from_ref(&path))
            .map_err(|e| format!("failed to launch exiftool: {e}"))?;

        if !out.status.success() {
            let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
            return Err(if err.is_empty() {
                format!("exiftool exited with status {}", out.status)
            } else {
                err
            });
        }
        let stdout = String::from_utf8_lossy(&out.stdout);
        parse_exiftool_json(&path.to_string_lossy(), &stdout)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bundled_path_is_next_to_the_app() {
        #[cfg(target_os = "macos")]
        assert_eq!(
            bundled_exiftool_path(Path::new("/应用 程序/SuperPicky.app/Contents/MacOS/superpicky")),
            Some(PathBuf::from("/应用 程序/SuperPicky.app/Contents/Resources/exiftool/exiftool"))
        );
        #[cfg(target_os = "windows")]
        assert_eq!(
            bundled_exiftool_path(Path::new(r"C:\慧眼 选鸟\SuperPicky.exe")),
            Some(PathBuf::from(r"C:\慧眼 选鸟\exiftool\exiftool.exe"))
        );
    }

    #[cfg(any(target_os = "macos", target_os = "windows"))]
    #[test]
    fn own_copy_wins_over_path() {
        let own = own_exiftool().expect("the repository copy");
        assert_eq!(find_exiftool(None), Some(own.clone()));
        assert_eq!(find_exiftool(Some("/no/such/exiftool")), Some(own));
    }

    /// Windows hands a program its command line in the system code page, so a Chinese path there
    /// reaches exiftool as GBK while it expects UTF-8. Paths must go through stdin.
    #[cfg(unix)]
    #[test]
    fn photo_paths_are_not_put_on_the_command_line() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("sp-exiftool-argv-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let fake = dir.join("exiftool");
        std::fs::write(&fake, "#!/bin/sh\necho \"$@\"\ncat\n").unwrap();
        std::fs::set_permissions(&fake, std::fs::Permissions::from_mode(0o755)).unwrap();
        let photos = [PathBuf::from("/照片/鸟 1.NEF"), PathBuf::from("/照片/x\n-Comment=x"), PathBuf::from("/照片/2.NEF")];
        let out = run_on_files(&fake, &["-json"], &photos).unwrap();
        let _ = std::fs::remove_dir_all(&dir);
        let text = String::from_utf8(out.stdout).unwrap();
        let (argv, stdin) = text.split_once('\n').unwrap();
        assert!(argv.is_ascii(), "photo path on the command line: {argv}");
        assert_eq!(stdin, "/照片/鸟 1.NEF\n/照片/2.NEF\n", "a name with a line break is left out");
    }

    #[test]
    fn parses_grouped_exiftool_json_and_extracts_highlights() {
        let sample = r#"[{
            "SourceFile": "/photos/Z9_0001.NEF",
            "File:FileName": "Z9_0001.NEF",
            "EXIF:Model": "NIKON Z 9",
            "MakerNotes:ShutterCount": 42190,
            "MakerNotes:FocusDistance": "14.20 m",
            "MakerNotes:FocusMode": "AF-C",
            "MakerNotes:AFAreaMode": "Wide-area (S)",
            "MakerNotes:SubjectDetection": "Birds",
            "MakerNotes:VibrationReduction": "On (Sport)",
            "Composite:LensID": "NIKKOR Z 600mm f/4 TC VR S",
            "XMP:Subject": ["翠鸟", "Flight"]
        }]"#;

        let res = parse_exiftool_json("/photos/Z9_0001.NEF", sample).unwrap();
        assert_eq!(res.total_tags, 10);
        // Group order: EXIF -> MakerNotes -> Composite -> XMP -> File
        let group_names: Vec<&str> = res.groups.iter().map(|g| g.name.as_str()).collect();
        assert_eq!(group_names, vec!["EXIF", "MakerNotes", "Composite", "XMP", "File"]);

        // Highlights extracted in priority order
        let hl_keys: Vec<&str> = res.highlights.iter().map(|h| h.key.as_str()).collect();
        assert_eq!(
            hl_keys,
            vec!["shutterCount", "focusDistance", "afMode", "afArea", "subjectDetect", "stabilization", "lensId"]
        );
        assert_eq!(res.highlights[0].value, "42190");
        assert_eq!(res.highlights[1].value, "14.20 m");
        assert_eq!(res.highlights[4].value, "Birds");

        // Array values joined cleanly
        let xmp = res.groups.iter().find(|g| g.name == "XMP").unwrap();
        assert_eq!(xmp.fields[0].value, "翠鸟, Flight");
    }
}
