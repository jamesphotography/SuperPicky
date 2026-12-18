//! External photo editors (macOS `.app` paths + `open -a`).

use std::io;
use std::path::{Path, PathBuf};
use std::process::Command;

use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct Editor {
    pub name: String,
    pub path: String,
}

const DEFAULT_EDITORS: &[(&str, &str)] = &[
    ("DxO PhotoLab 10", "/Applications/DXOPhotoLab10.app"),
    ("Photoshop 2027", "/Applications/Adobe Photoshop 2027/Adobe Photoshop 2027.app"),
];

fn defaults_from(candidates: &[(&str, &str)]) -> Vec<Editor> {
    candidates
        .iter()
        .filter(|(_, p)| Path::new(p).exists())
        .map(|(name, p)| Editor { name: (*name).to_string(), path: (*p).to_string() })
        .collect()
}

pub fn defaults() -> Vec<Editor> {
    defaults_from(DEFAULT_EDITORS)
}

/// Strips a trailing `.app` extension (case-insensitive) from the bundle file name.
pub fn display_name(app: &Path) -> String {
    let Some(name) = app.file_name().and_then(|n| n.to_str()) else {
        return app.to_string_lossy().into_owned();
    };
    if app.extension().and_then(|e| e.to_str()).is_some_and(|e| e.eq_ignore_ascii_case("app")) {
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

#[cfg(not(target_os = "macos"))]
pub fn open_with(_app: &Path, _files: &[PathBuf]) -> io::Result<()> {
    Err(io::Error::new(io::ErrorKind::Unsupported, "opening external editors is only implemented on macOS"))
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

#[cfg(target_os = "windows")]
pub fn reveal(path: &Path) -> io::Result<()> {
    let status = Command::new("explorer").arg(format!("/select,{}", path.display())).status()?;
    if status.success() {
        Ok(())
    } else {
        Err(io::Error::other(format!("explorer /select exited with status {status}")))
    }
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
    Command::new("explorer.exe").arg(path).spawn()?;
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
