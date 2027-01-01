//! External photo editors: `.app` bundles via `open -a` on macOS, `.exe` files on Windows.

use std::io;
use std::path::{Path, PathBuf};
use std::process::Command;

use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct Editor {
    pub name: String,
    pub path: String,
}

#[cfg(not(target_os = "windows"))]
const DEFAULT_EDITORS: &[(&str, &str)] = &[
    ("DxO PhotoLab 10", "/Applications/DXOPhotoLab10.app"),
    ("Photoshop 2027", "/Applications/Adobe Photoshop 2027/Adobe Photoshop 2027.app"),
];

#[cfg(any(not(target_os = "windows"), test))]
fn defaults_from(candidates: &[(&str, &str)]) -> Vec<Editor> {
    candidates
        .iter()
        .filter(|(_, p)| Path::new(p).exists())
        .map(|(name, p)| Editor { name: (*name).to_string(), path: (*p).to_string() })
        .collect()
}

#[cfg(not(target_os = "windows"))]
pub fn defaults() -> Vec<Editor> {
    defaults_from(DEFAULT_EDITORS)
}

#[cfg(target_os = "windows")]
pub fn defaults() -> Vec<Editor> {
    let base = std::env::var_os("ProgramFiles").map_or_else(|| PathBuf::from(r"C:\Program Files"), PathBuf::from);
    windows_defaults_in(&base)
}

/// The newest installed DxO PhotoLab and Photoshop under `Program Files`. Both put the
/// version in the folder name, so the folders are listed rather than guessed.
#[cfg(any(target_os = "windows", test))]
fn windows_defaults_in(program_files: &Path) -> Vec<Editor> {
    [
        ("DxO", "DxO PhotoLab", "DxO.PhotoLab.exe"),
        ("Adobe", "Adobe Photoshop", "Photoshop.exe"),
    ]
    .into_iter()
    .filter_map(|(vendor, prefix, exe)| {
        let entries = std::fs::read_dir(program_files.join(vendor)).ok()?;
        entries
            .flatten()
            .filter_map(|e| {
                let name = e.file_name().into_string().ok()?;
                let version: u32 = name.strip_prefix(prefix)?.trim().parse().ok()?;
                let path = e.path().join(exe);
                path.is_file().then(|| (version, Editor { name, path: path.to_string_lossy().into_owned() }))
            })
            .max_by_key(|(version, _)| *version)
            .map(|(_, editor)| editor)
    })
    .collect()
}

/// Whether the program is still there: a macOS `.app` is a folder, a Windows `.exe` a file.
pub fn is_installed(app: &Path) -> bool {
    app.exists()
}

/// Strips a trailing `.app` / `.exe` extension (case-insensitive) from the program's file name.
pub fn display_name(app: &Path) -> String {
    let Some(name) = app.file_name().and_then(|n| n.to_str()) else {
        return app.to_string_lossy().into_owned();
    };
    if app.extension().and_then(|e| e.to_str()).is_some_and(|e| e.eq_ignore_ascii_case("app") || e.eq_ignore_ascii_case("exe")) {
        app.file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or(name)
            .to_string()
    } else {
        name.to_string()
    }
}

#[cfg(target_os = "macos")]
pub fn open_with(app: &Path, files: &[PathBuf]) -> io::Result<()> {
    let status = Command::new("open").arg("-a").arg(app).args(files).status()?;
    if status.success() {
        Ok(())
    } else {
        Err(io::Error::other(format!("open -a exited with status {status}")))
    }
}

/// Windows limits one command line to 32,767 UTF-16 units; leave room for the program's own.
#[cfg(target_os = "windows")]
const MAX_CMDLINE: usize = 32_000;

/// Splits `files` so that `app` plus each chunk stays within `limit` command-line characters
/// (every argument counts two quotes and a space). A single over-long path gets its own chunk.
#[cfg(any(target_os = "windows", test))]
fn chunk_for_cmdline(app: &Path, files: &[PathBuf], limit: usize) -> Vec<Vec<PathBuf>> {
    let cost = |p: &Path| p.to_string_lossy().encode_utf16().count() + 3;
    let base = cost(app);
    let mut chunks: Vec<Vec<PathBuf>> = Vec::new();
    let mut used = 0;
    for f in files {
        let c = cost(f);
        match chunks.last_mut() {
            Some(last) if used + c <= limit => last.push(f.clone()),
            _ => {
                chunks.push(vec![f.clone()]);
                used = base;
            }
        }
        used += c;
    }
    chunks
}

/// Starts the editor with the files as arguments (`Editor.exe f1 f2 …`) and does not wait:
/// the process lives as long as the user keeps the editor open.
#[cfg(target_os = "windows")]
pub fn open_with(app: &Path, files: &[PathBuf]) -> io::Result<()> {
    for chunk in chunk_for_cmdline(app, files, MAX_CMDLINE) {
        Command::new(app).args(chunk).spawn()?;
    }
    Ok(())
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
pub fn open_with(_app: &Path, _files: &[PathBuf]) -> io::Result<()> {
    Err(io::Error::new(io::ErrorKind::Unsupported, "opening external editors is only implemented on macOS and Windows"))
}

#[cfg(target_os = "macos")]
pub fn reveal(path: &Path) -> io::Result<()> {
    let status = Command::new("open").arg("-R").arg(path).status()?;
    if status.success() {
        Ok(())
    } else {
        Err(io::Error::other(format!("open -R exited with status {status}")))
    }
}

/// 资源管理器只认反斜杠：子文件夹里照片的路径是混着 `/` 拼出来的（issue #205）。
/// Explorer only understands backslashes; paths of photos in subfolders arrive with `/`.
#[cfg(any(target_os = "windows", test))]
fn windows_path(path: &Path) -> String {
    path.to_string_lossy().replace('/', "\\")
}

/// `/select,"路径"`：引号只包住路径，须原样传给 Explorer（Windows 路径里不会有引号）。
/// The quotes go around the path only, so this is passed to Explorer as written.
#[cfg(any(target_os = "windows", test))]
fn explorer_select_arg(path: &Path) -> String {
    format!("/select,\"{}\"", windows_path(path))
}

#[cfg(target_os = "windows")]
pub fn reveal(path: &Path) -> io::Result<()> {
    use std::os::windows::process::CommandExt;
    // Explorer commonly returns exit code 1 even when /select succeeds; spawn without waiting.
    // `raw_arg`: `arg` would quote the whole `/select,…` when the path has spaces.
    Command::new("explorer.exe").raw_arg(explorer_select_arg(path)).spawn()?;
    Ok(())
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
pub fn reveal(_path: &Path) -> io::Result<()> {
    Err(io::Error::new(io::ErrorKind::Unsupported, "reveal is only implemented on macOS and Windows"))
}

/// Opens `path` with the OS default application (e.g. QuickTime / default video player).
/// Always passes `path` via `Command::arg`, never via shell string interpolation.
#[cfg(target_os = "macos")]
pub fn open_default(path: &Path) -> io::Result<()> {
    let status = Command::new("open").arg(path).status()?;
    if status.success() {
        Ok(())
    } else {
        Err(io::Error::other(format!("open exited with status {status}")))
    }
}

#[cfg(target_os = "windows")]
pub fn open_default(path: &Path) -> io::Result<()> {
    // Not `cmd /C start`: cmd re-parses the line, and `&`, `^`, `%` are legal in
    // Windows file names. explorer.exe takes the path as one argument and opens
    // it with the default app; its exit code is unreliable (1 on success), so
    // only a failure to launch is an error.
    Command::new("explorer.exe").arg(windows_path(path)).spawn()?;
    Ok(())
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
pub fn open_default(path: &Path) -> io::Result<()> {
    let status = Command::new("xdg-open").arg(path).status()?;
    if status.success() {
        Ok(())
    } else {
        Err(io::Error::other(format!("xdg-open exited with status {status}")))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn explorer_gets_backslashes_and_a_quoted_path() {
        // What the front end sends for a photo in a subfolder (issue #205).
        let mixed = Path::new(r"C:\Users\al\Pictures\2026-12-27\Export/鸟 A.jpg");
        assert_eq!(windows_path(mixed), r"C:\Users\al\Pictures\2026-12-27\Export\鸟 A.jpg");
        assert_eq!(explorer_select_arg(mixed), r#"/select,"C:\Users\al\Pictures\2026-12-27\Export\鸟 A.jpg""#);
        // Favourites send forward slashes only.
        assert_eq!(windows_path(Path::new("D:/p/a,b/c.cr3")), r"D:\p\a,b\c.cr3");
    }
    use std::fs;

    #[test]
    fn display_name_strips_app() {
        assert_eq!(display_name(Path::new("/Applications/DXOPhotoLab10.app")), "DXOPhotoLab10");
        assert_eq!(
            display_name(Path::new("/Applications/Adobe Photoshop 2027/Adobe Photoshop 2027.app")),
            "Adobe Photoshop 2027"
        );
        assert_eq!(display_name(Path::new("/Applications/Custom.APP")), "Custom");
        assert_eq!(display_name(Path::new("/usr/local/bin/editor")), "editor");
        assert_eq!(display_name(Path::new("Photoshop.exe")), "Photoshop");
        assert_eq!(display_name(Path::new("DxO.PhotoLab.EXE")), "DxO.PhotoLab");
    }

    /// Windows: every added program was reported missing, because only folders counted.
    #[test]
    fn installed_programs_are_files_or_bundles() {
        let dir = std::env::temp_dir().join(format!("sp-installed-{}", std::process::id()));
        let (bundle, exe) = (dir.join("DxO.app"), dir.join("PureRAWv6.exe"));
        fs::create_dir_all(&bundle).unwrap();
        fs::write(&exe, b"").unwrap();
        let got = [&bundle, &exe, &dir.join("Gone.exe")].map(|p| is_installed(p));
        fs::remove_dir_all(&dir).unwrap();
        assert_eq!(got, [true, true, false]);
    }

    #[test]
    fn chunks_split_on_the_command_line_limit_and_keep_order() {
        let files: Vec<PathBuf> = (0..5).map(|i| PathBuf::from(format!("photo-{i}.nef"))).collect();
        // Everything fits: one launch.
        assert_eq!(chunk_for_cmdline(Path::new("a.exe"), &files, 32_767).len(), 1);
        // app 5+3 + two files (11+3 each) = 36; a third one does not fit.
        let chunks = chunk_for_cmdline(Path::new("a.exe"), &files, 36);
        assert_eq!(chunks.iter().map(|c| c.len()).collect::<Vec<_>>(), [2, 2, 1]);
        assert_eq!(chunks.concat(), files);
        // A path longer than the limit still gets its own launch instead of vanishing.
        assert_eq!(chunk_for_cmdline(Path::new("a.exe"), &files[..2], 5).len(), 2);
        assert!(chunk_for_cmdline(Path::new("a.exe"), &[], 100).is_empty());
    }

    #[test]
    fn windows_defaults_find_installed_versions_newest_first() {
        let root = std::env::temp_dir().join(format!("bv-winapps-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        for (dir, exe) in [
            ("Adobe/Adobe Photoshop 2025", "Photoshop.exe"),
            ("Adobe/Adobe Photoshop 2026", "Photoshop.exe"),
            ("Adobe/Adobe Lightroom Classic", "Lightroom.exe"),
            ("DxO/DxO PhotoLab 9", "DxO.PhotoLab.exe"),
            ("DxO/DxO PhotoLab 10", "DxO.PhotoLab.exe"),
        ] {
            fs::create_dir_all(root.join(dir)).unwrap();
            fs::write(root.join(dir).join(exe), b"").unwrap();
        }
        // An uninstalled version often leaves its folder behind.
        fs::create_dir_all(root.join("Adobe/Adobe Photoshop 2027")).unwrap();
        let names: Vec<String> = windows_defaults_in(&root).into_iter().map(|e| e.name).collect();
        let _ = fs::remove_dir_all(&root);
        assert_eq!(names, ["DxO PhotoLab 10", "Adobe Photoshop 2026"]);
    }

    #[test]
    fn defaults_only_existing() {
        let dir = std::env::temp_dir().join(format!("bv-editors-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let existing = dir.join("DxO.app");
        let missing = dir.join("Missing.app");
        fs::create_dir_all(&existing).unwrap();

        let ex_str = existing.to_string_lossy().into_owned();
        let ms_str = missing.to_string_lossy().into_owned();
        let found = defaults_from(&[("DxO", &ex_str), ("Missing", &ms_str)]);

        let _ = fs::remove_dir_all(&dir);
        assert_eq!(found, vec![Editor { name: "DxO".into(), path: ex_str }]);
    }
}
