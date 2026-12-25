//! Folder tree for the left panel: roots (volumes) and lazily listed
//! subfolders. Only directory entries are read, never file contents.
//!
//! Finder-like on macOS: the system disk comes first and opens onto the
//! user's Pictures, Movies, Documents, … before the disk's own folders;
//! volumes Finder hides (Recovery, Time Machine, anything mounted
//! `nobrowse`) are left out, and so are folders Finder hides (dot names and
//! the `hidden` flag) unless the user asks for hidden folders.

use std::fs::Metadata;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::scanner::is_image_ext;

/// A folder with more entries than this is counted only up to it, so one
/// huge directory cannot stall the tree. The UI shows "5000+".
const MAX_COUNT: u32 = 5000;
/// At most this many subfolders are returned per folder.
const MAX_CHILDREN: usize = 2000;

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    /// The startup disk.
    System,
    Volume,
    /// SMB / AFP / NFS / WebDAV share.
    Network,
    Home,
    Pictures,
    Movies,
    Documents,
    Desktop,
    Downloads,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderNode {
    pub name: String,
    pub path: String,
    /// Set for disks and the user's standard folders (icon and translated name).
    pub kind: Option<Kind>,
    pub has_children: bool,
    /// Images directly inside (RAW and JPEG counted separately), capped.
    pub image_count: u32,
    pub count_capped: bool,
    /// False when the folder was not read (slow drives): `image_count` is
    /// unknown and `has_children` is just a guess.
    pub counted: bool,
    /// True when `.superpicky/report.db` exists directly inside this folder.
    /// Always false in the viewer edition, like `aesthetics_status` is always `None`.
    pub has_superpicky: bool,
    /// `"done"` / `"partial"` when `.birdsville/aesthetics.db` exists directly inside this folder.
    pub aesthetics_status: Option<String>,
}

/// Dot names, plus whatever the OS marks hidden (macOS `chflags hidden`,
/// Windows' hidden attribute). `meta` must not follow symlinks.
pub fn is_hidden(name: &str, meta: Option<&Metadata>) -> bool {
    if name.starts_with('.') {
        return true;
    }
    let Some(_m) = meta else { return false };
    #[cfg(target_os = "macos")]
    {
        use std::os::macos::fs::MetadataExt;
        const UF_HIDDEN: u32 = 0x8000;
        if _m.st_flags() & UF_HIDDEN != 0 {
            return true;
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_HIDDEN: u32 = 0x2;
        if _m.file_attributes() & FILE_ATTRIBUTE_HIDDEN != 0 {
            return true;
        }
    }
    false
}

pub(crate) fn home() -> Option<PathBuf> {
    std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")).map(PathBuf::from)
}

/// The user's standard folders, Finder's order.
const STANDARD: [(&str, Kind); 5] = [
    ("Pictures", Kind::Pictures),
    ("Movies", Kind::Movies),
    ("Documents", Kind::Documents),
    ("Desktop", Kind::Desktop),
    ("Downloads", Kind::Downloads),
];

/// `Some` if `path` is one of the user's standard folders (for its translated name).
pub fn standard_kind(path: &Path) -> Option<Kind> {
    let home = home()?;
    STANDARD.iter().find(|(dir, _)| home.join(dir) == path).map(|(_, k)| *k)
}

/// The user's standard folders that exist, then the home folder.
fn favourites(show_hidden: bool) -> Vec<FolderNode> {
    let Some(home) = home() else { return Vec::new() };
    let mut out: Vec<FolderNode> = STANDARD
        .into_iter()
        .filter_map(|(dir, kind)| {
            let p = home.join(dir);
            p.is_dir().then(|| node(&p, Some(kind), show_hidden))
        })
        .collect();
    out.push(node(&home, Some(Kind::Home), show_hidden));
    out
}

/// Top-level places: the system disk, then other mounted volumes.
pub fn roots(show_hidden: bool) -> Vec<FolderNode> {
    let mut out = Vec::new();
    #[cfg(target_os = "macos")]
    {
        let mut system_name = "Macintosh HD".to_string();
        let mut vols: Vec<(PathBuf, Kind)> = Vec::new();
        if let Ok(rd) = std::fs::read_dir("/Volumes") {
            for e in rd.flatten() {
                let name = e.file_name().to_string_lossy().into_owned();
                if name.starts_with('.') {
                    continue;
                }
                let p = e.path();
                // The startup disk appears as a symlink to "/".
                if std::fs::canonicalize(&p).is_ok_and(|c| c == Path::new("/")) {
                    system_name = name;
                    continue;
                }
                if let Some(kind) = mac::browsable_mount(&p) {
                    vols.push((p, kind));
                }
            }
        }
        vols.sort_by(|a, b| a.0.cmp(&b.0));
        let mut sys = node(Path::new("/"), Some(Kind::System), show_hidden);
        sys.name = system_name;
        sys.has_children = true;
        out.push(sys);
        // A network share is not read at startup: that could wake the NAS.
        out.extend(vols.iter().map(|(p, k)| match k {
            Kind::Network => light_node(p, Some(*k)),
            _ => node(p, Some(*k), show_hidden),
        }));
    }
    #[cfg(target_os = "windows")]
    for letter in b'A'..=b'Z' {
        let p = PathBuf::from(format!("{}:\\", letter as char));
        if p.is_dir() {
            let mut n = node(&p, Some(Kind::Volume), show_hidden);
            n.name = format!("{}:", letter as char);
            out.push(n);
        }
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    out.push(node(Path::new("/"), Some(Kind::System), show_hidden));
    // Elsewhere the user's folders sit at the top level.
    #[cfg(not(target_os = "macos"))]
    out.splice(0..0, favourites(show_hidden));
    out
}

/// Subfolders of `path`, sorted by name (case-insensitive). On macOS the
/// system disk's list starts with the user's standard folders.
///
/// `light` (slow drives): only `path` itself is read. Reading every
/// subfolder to count its images costs a round trip each, which on a NAS
/// turned a 157-folder year into a 47 s wait.
pub fn children(path: &Path, show_hidden: bool, light: bool) -> std::io::Result<Vec<FolderNode>> {
    let mut dirs: Vec<PathBuf> = std::fs::read_dir(path)?
        .flatten()
        .filter(|e| {
            // The entry's type comes with the listing; only symlinks need a stat.
            e.file_type().is_ok_and(|t| t.is_dir() || (t.is_symlink() && e.path().is_dir()))
        })
        .filter(|e| show_hidden || !is_hidden(&e.file_name().to_string_lossy(), e.metadata().ok().as_ref()))
        .map(|e| e.path())
        .take(MAX_CHILDREN)
        .collect();
    dirs.sort_by_key(|p| p.file_name().map(|n| n.to_string_lossy().to_lowercase()));
    let mut out = Vec::new();
    if cfg!(target_os = "macos") && path == Path::new("/") {
        out = favourites(show_hidden);
    }
    out.extend(dirs.iter().map(|p| if light { light_node(p, None) } else { node(p, None, show_hidden) }));
    Ok(out)
}

/// One folder, counted (for a folder just opened on a slow drive).
pub fn count(path: &Path, show_hidden: bool) -> FolderNode {
    node(path, None, show_hidden)
}

/// A folder by name only, without reading it.
fn light_node(path: &Path, kind: Option<Kind>) -> FolderNode {
    let name = path.file_name().map_or_else(|| path.to_string_lossy().into_owned(), |n| n.to_string_lossy().into_owned());
    FolderNode {
        name,
        path: path.to_string_lossy().into_owned(),
        kind,
        has_children: true,
        image_count: 0,
        count_capped: false,
        counted: false,
        has_superpicky: false,
        aesthetics_status: None,
    }
}

fn node(path: &Path, kind: Option<Kind>, show_hidden: bool) -> FolderNode {
    let name = path.file_name().map_or_else(|| path.to_string_lossy().into_owned(), |n| n.to_string_lossy().into_owned());
    let mut has_children = false;
    let mut image_count = 0u32;
    let mut seen = 0u32;
    let mut count_capped = false;
    let mut has_superpicky = false;
    #[cfg(feature = "culling")]
    let mut aesthetics_status = None;
    #[cfg(not(feature = "culling"))]
    let aesthetics_status = None;
    if let Ok(rd) = std::fs::read_dir(path) {
        for e in rd.flatten() {
            let fname = e.file_name();
            let fname = fname.to_string_lossy();
            if fname == ".superpicky" {
                has_superpicky = cfg!(feature = "culling") && e.path().join("report.db").is_file();
                continue;
            }
            #[cfg(feature = "culling")]
            if fname == ".birdsville" {
                let db = e.path().join("aesthetics.db");
                if db.is_file() {
                    aesthetics_status = crate::aesthetics::read_badge_status(&db);
                }
                continue;
            }
            seen += 1;
            if seen > MAX_COUNT {
                count_capped = true;
                break;
            }
            if fname.starts_with('.') {
                continue; // dotfiles and `._*` AppleDouble files: never images
            }
            let Ok(ft) = e.file_type() else { continue };
            if ft.is_dir() || (ft.is_symlink() && e.path().is_dir()) {
                if !has_children && (show_hidden || !is_hidden(&fname, e.metadata().ok().as_ref())) {
                    has_children = true;
                }
            } else if let Some((_, ext)) = fname.rsplit_once('.')
                && is_image_ext(&ext.to_ascii_lowercase())
            {
                image_count += 1;
            }
        }
    }
    FolderNode { name, path: path.to_string_lossy().into_owned(), kind, has_children, image_count, count_capped, counted: true, has_superpicky, aesthetics_status }
}

#[cfg(target_os = "macos")]
mod mac {
    use std::ffi::{CStr, CString};
    use std::os::unix::ffi::OsStrExt;
    use std::path::Path;

    use super::Kind;

    /// `Some` if `path` is itself a mount point Finder would show (not
    /// `nobrowse`, which covers Recovery and Time Machine volumes, and not
    /// mounted `.dmg` disk images). Leftover plain folders in /Volumes are
    /// not mount points and are skipped.
    pub fn browsable_mount(path: &Path) -> Option<Kind> {
        let c = CString::new(path.as_os_str().as_bytes()).ok()?;
        let mut st: libc::statfs = unsafe { std::mem::zeroed() };
        // SAFETY: `c` is a valid C string and `st` a properly sized buffer.
        if unsafe { libc::statfs(c.as_ptr(), &mut st) } != 0 {
            return None;
        }
        // SAFETY: statfs fills both fields with NUL-terminated strings.
        let on = unsafe { CStr::from_ptr(st.f_mntonname.as_ptr()) };
        if on.to_bytes() != path.as_os_str().as_bytes() || st.f_flags & libc::MNT_DONTBROWSE as u32 != 0 {
            return None;
        }
        let fstype = unsafe { CStr::from_ptr(st.f_fstypename.as_ptr()) }.to_string_lossy();
        if matches!(fstype.as_ref(), "smbfs" | "afpfs" | "nfs" | "webdav") {
            return Some(Kind::Network);
        }
        if is_disk_image(path) {
            return None;
        }
        Some(Kind::Volume)
    }

    fn is_disk_image(path: &Path) -> bool {
        let Ok(out) = std::process::Command::new("diskutil")
            .args(["info", "-plist"])
            .arg(path)
            .output()
        else {
            return false;
        };
        if !out.status.success() {
            return false;
        }
        is_disk_image_plist(&String::from_utf8_lossy(&out.stdout))
    }

    pub fn is_disk_image_plist(plist: &str) -> bool {
        let Some(idx) = plist.find("<key>BusProtocol</key>") else {
            return false;
        };
        let rest = &plist[idx + "<key>BusProtocol</key>".len()..];
        let Some(open) = rest.find("<string>") else {
            return false;
        };
        let after = &rest[open + "<string>".len()..];
        let Some(close) = after.find("</string>") else {
            return false;
        };
        after[..close].trim().eq_ignore_ascii_case("Disk Image")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Tmp(PathBuf);
    impl Tmp {
        fn new(name: &str) -> Self {
            let p = std::env::temp_dir().join(format!("bv-folders-{name}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&p);
            std::fs::create_dir_all(&p).unwrap();
            Tmp(p)
        }
        fn touch(&self, rel: &str) {
            let p = self.0.join(rel);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(p, b"").unwrap();
        }
    }
    impl Drop for Tmp {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn tree(name: &str) -> Tmp {
        let t = Tmp::new(name);
        t.touch("a/1.nef");
        t.touch("a/2.jpg");
        t.touch("a/deeper/3.nef");
        std::fs::create_dir_all(t.0.join("empty")).unwrap();
        t
    }

    #[test]
    fn children_counts_images_on_fast_drives() {
        let t = tree("full");
        let kids = children(&t.0, false, false).unwrap();
        let a = kids.iter().find(|n| n.name == "a").unwrap();
        assert!(a.counted);
        assert_eq!(a.image_count, 2);
        assert!(a.has_children);
        let empty = kids.iter().find(|n| n.name == "empty").unwrap();
        assert!(empty.counted);
        assert!(!empty.has_children);
    }

    #[test]
    fn children_light_lists_names_without_reading_subfolders() {
        let t = tree("light");
        let kids = children(&t.0, false, true).unwrap();
        let mut names: Vec<_> = kids.iter().map(|n| n.name.as_str()).collect();
        names.sort();
        assert_eq!(names, ["a", "empty"]);
        for n in &kids {
            assert!(!n.counted, "{} was read", n.name);
            assert_eq!(n.image_count, 0);
            // Unknown, so offer to expand; expanding an empty one shows nothing.
            assert!(n.has_children);
        }
    }

    #[test]
    fn count_one_folder() {
        let t = tree("one");
        let n = count(&t.0.join("a"), false);
        assert!(n.counted);
        assert_eq!(n.image_count, 2);
        assert!(n.has_children);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn skips_dmg_disk_images() {
        let dmg_plist = "<dict><key>BusProtocol</key>\n\t<string>Disk Image</string></dict>";
        let usb_plist = "<dict><key>BusProtocol</key>\n\t<string>USB</string></dict>";
        assert!(mac::is_disk_image_plist(dmg_plist));
        assert!(!mac::is_disk_image_plist(usb_plist));
        assert!(!mac::is_disk_image_plist("<dict></dict>"));
    }

    /// 看图版不检查选片结果 / The viewer edition does not look for culling results.
    #[cfg(not(feature = "culling"))]
    #[test]
    fn folder_node_ignores_superpicky() {
        let tmp = crate::testutil::TempDir::new("node-superpicky");
        std::fs::create_dir_all(tmp.path().join(".superpicky")).unwrap();
        std::fs::write(tmp.path().join(".superpicky/report.db"), b"").unwrap();
        std::fs::write(tmp.path().join("A.NEF"), b"x").unwrap();
        let n = node(tmp.path(), None, false);
        assert!(!n.has_superpicky);
        assert_eq!((n.image_count, n.has_children), (1, false));
    }
}
