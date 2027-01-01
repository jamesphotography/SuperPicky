//! Folder listing: names, sizes and times only. Never opens a file, so a
//! folder of thousands of RAWs lists in milliseconds and the grid can render
//! placeholders before any thumbnail exists (Design.md §6.2).
//!
//! Files that share a folder and a stem are one grid item: a RAW with its
//! camera JPEG (`_Z9W1451.NEF` + `_Z9W1451.JPG`), or an Olympus `.orf` with
//! its `.ori` (PROGRESS.md decision 5). The RAW is the primary file.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::Serialize;
use walkdir::WalkDir;

/// Extensions we can show, lower case.
const EXTENSIONS: &[&str] = &[
    "nef", "nrw", "cr3", "cr2", "arw", "raf", "orf", "ori", "dng", "pef", "rw2", "jpg", "jpeg",
    "hif", "heif", "heic", "tif", "tiff", "png", "webp",
];

/// Camera pictures only the OS can decode; paired with a RAW like a JPEG would be.
const HEIF: &[&str] = &["hif", "heif", "heic"];

/// 修好的成品图：即使和 RAW 同名也各自单独显示，删除、移动 RAW 不会带走它。
/// Finished pictures. Never paired by name: deleting `A.NEF` must not take `A.tif` with it.
const FINISHED: &[&str] = &["tif", "tiff", "png", "webp"];

pub fn is_finished_path(path: &Path) -> bool {
    path.extension().is_some_and(|e| FINISHED.iter().any(|f| e.eq_ignore_ascii_case(f)))
}

/// 新建边车用的路径：RAW 是 `A.xmp`；成品图是 `A.tif.xmp`，不和同名 RAW 争用。
/// Where a photo's XMP sidecar goes: `A.xmp`, or `A.tif.xmp` for finished pictures, so that
/// a RAW of the same name keeps its own.
pub fn sidecar_path(path: &Path) -> PathBuf {
    if is_finished_path(path) {
        let mut name = path.as_os_str().to_owned();
        name.push(".xmp");
        return name.into();
    }
    path.with_extension("xmp")
}

/// The photo's existing sidecar under either common spelling.
pub fn existing_sidecar(path: &Path) -> Option<PathBuf> {
    let lower = sidecar_path(path);
    let upper = lower.with_extension("XMP");
    [lower, upper].into_iter().find(|p| p.is_file())
}

/// Can this system show it? HEIF needs the OS decoder, wired up on macOS only.
fn can_show(ext: &str) -> bool {
    cfg!(target_os = "macos") || !HEIF.contains(&ext)
}

/// Video extensions listed in the grid, lower case. Shared with `ingest.rs`.
pub const VIDEO_EXTENSIONS: &[&str] = &["mov", "mp4", "m4v", "mts", "nev", "insv"];

/// Same-stem video companion extensions (attached as `sidecars` only when a matching video exists).
const VIDEO_COMPANION_EXTENSIONS: &[&str] = &["lrf", "srt", "xml", "thm"];

/// Deeper trees than this are almost certainly not a photo folder.
const MAX_DEPTH: usize = 8;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    /// Primary file's path relative to the opened folder, `/`-separated.
    pub rel: String,
    /// Primary file's size in bytes.
    pub size: u64,
    /// Modification time, milliseconds since the Unix epoch (0 if unknown).
    pub mtime: u64,
    /// Primary file's lower-case extension, for the format badge.
    pub ext: String,
    /// Extensions of the files paired with it, e.g. `["jpg"]` or `["lrf", "srt"]`.
    pub sidecars: Vec<String>,
    /// True when a DxO `.dop` sidecar (`<filename>.dop`, any case) exists alongside the primary file.
    pub has_dop: bool,
    /// True for video files (shown with a video placeholder; opened with the system default player).
    pub is_video: bool,
}

pub struct Listing {
    pub entries: Vec<Entry>,
    pub paths: Vec<PathBuf>,
    /// Each entry's existing `.xmp` sidecar (same stem, any case).
    pub xmp: Vec<Option<PathBuf>>,
}

pub fn is_image_ext(ext: &str) -> bool {
    EXTENSIONS.contains(&ext)
}

pub fn is_video_ext(ext: &str) -> bool {
    VIDEO_EXTENSIONS.contains(&ext)
}

pub fn is_video_path(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| VIDEO_EXTENSIONS.iter().any(|v| e.eq_ignore_ascii_case(v)))
}

/// Lower rank = better primary. JPEG loses to RAW, ORI loses to JPEG, HEIF loses to all.
fn rank(ext: &str) -> u8 {
    match ext {
        "jpg" | "jpeg" => 2,
        "ori" => 3,
        "hif" | "heif" | "heic" => 4,
        _ => 0,
    }
}

/// 导出目录名：`Export` 是快速导出和连拍动图的默认目录，`darktable_exported` 是 Darktable 的默认目录。
/// 从上级文件夹往下扫时默认跳过，免得导出的 JPG 和原片混在网格里（issue #205）。
/// Default folders of quick export / burst animation and of Darktable; a parent
/// listing leaves them out unless asked, so exports don't mix with the originals.
const EXPORT_DIRS: [&str; 2] = ["Export", "darktable_exported"];

struct Found {
    rel: String,
    path: PathBuf,
    ext: String,
    size: u64,
    mtime: u64,
}

/// `show_hidden`: also descend into hidden subfolders (see
/// `folders::is_hidden`). `show_exports`: also descend into export folders
/// (`EXPORT_DIRS`). The opened folder itself is always listed.
pub fn list(root: &Path, recursive: bool, show_hidden: bool, show_exports: bool) -> std::io::Result<Listing> {
    if !root.is_dir() {
        return Err(std::io::Error::new(std::io::ErrorKind::NotFound, "not a folder"));
    }
    let depth = if recursive { MAX_DEPTH } else { 1 };
    let mut photo_groups: HashMap<String, Vec<Found>> = HashMap::new();
    let mut video_groups: HashMap<String, Vec<Found>> = HashMap::new();
    let mut video_companions: HashMap<String, Vec<String>> = HashMap::new();
    let mut xmps: HashMap<String, PathBuf> = HashMap::new();
    let mut dops: HashSet<String> = HashSet::new();
    let walk = WalkDir::new(root).max_depth(depth).follow_links(false).into_iter().filter_entry(|e| {
        if e.depth() == 0 || !e.file_type().is_dir() {
            return true;
        }
        let name = e.file_name().to_string_lossy();
        (show_exports || !EXPORT_DIRS.iter().any(|d| d.eq_ignore_ascii_case(&name)))
            && (show_hidden || !crate::folders::is_hidden(&name, e.metadata().ok().as_ref()))
    });
    for e in walk {
        let Ok(e) = e else { continue };
        if !e.file_type().is_file() {
            continue;
        }
        let name = e.file_name().to_string_lossy();
        if name.starts_with('.') {
            continue; // dotfiles and macOS AppleDouble `._*` files on exFAT cards
        }
        let Some(ext) = e.path().extension().map(|x| x.to_string_lossy().to_ascii_lowercase()) else {
            continue;
        };
        if ext == "xmp" {
            let rel = e.path().strip_prefix(root).unwrap_or(e.path()).to_string_lossy().replace('\\', "/");
            xmps.insert(stem(&rel).to_ascii_lowercase(), e.into_path());
            continue;
        }
        if ext == "dop" {
            let rel = e.path().strip_prefix(root).unwrap_or(e.path()).to_string_lossy().replace('\\', "/");
            dops.insert(stem(&rel).to_ascii_lowercase());
            continue;
        }
        if VIDEO_COMPANION_EXTENSIONS.contains(&ext.as_str()) {
            let rel = e
                .path()
                .strip_prefix(root)
                .unwrap_or(e.path())
                .components()
                .map(|c| c.as_os_str().to_string_lossy())
                .collect::<Vec<_>>()
                .join("/");
            video_companions.entry(stem(&rel).to_ascii_lowercase()).or_default().push(ext);
            continue;
        }
        let is_img = is_image_ext(&ext);
        let is_vid = !is_img && is_video_ext(&ext);
        if !is_img && !is_vid {
            continue;
        }
        let Ok(meta) = e.metadata() else { continue };
        let mtime = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map_or(0, |d| d.as_millis() as u64);
        let rel = e
            .path()
            .strip_prefix(root)
            .unwrap_or(e.path())
            .components()
            .map(|c| c.as_os_str().to_string_lossy())
            .collect::<Vec<_>>()
            .join("/");
        let finished = FINISHED.contains(&ext.as_str());
        let key = if finished { &rel } else { stem(&rel) }.to_ascii_lowercase();
        let found = Found { rel, path: e.into_path(), ext, size: meta.len(), mtime };
        if is_vid {
            video_groups.entry(key).or_default().push(found);
        } else {
            photo_groups.entry(key).or_default().push(found);
        }
    }

    let mut items: Vec<(Entry, PathBuf)> = photo_groups
        .into_values()
        .filter_map(|mut files| {
            files.sort_by(|a, b| rank(&a.ext).cmp(&rank(&b.ext)).then(a.ext.cmp(&b.ext)));
            let mut it = files.into_iter();
            let p = it.next().expect("group is never empty");
            if !can_show(&p.ext) {
                return None;
            }
            let sidecars = it.map(|f| f.ext).collect();
            let has_dop = dops.contains(&p.rel.to_ascii_lowercase());
            Some((
                Entry {
                    rel: p.rel,
                    size: p.size,
                    mtime: p.mtime,
                    ext: p.ext,
                    sidecars,
                    has_dop,
                    is_video: false,
                },
                p.path,
            ))
        })
        .collect();

    for (key, mut vids) in video_groups {
        vids.sort_by(|a, b| a.ext.cmp(&b.ext).then(a.rel.cmp(&b.rel)));
        let mut companions = video_companions.remove(&key).unwrap_or_default();
        companions.sort();
        companions.dedup();
        let mut it = vids.into_iter();
        let p = it.next().expect("video group is never empty");
        let mut sidecars = companions;
        for extra in it {
            if !sidecars.contains(&extra.ext) {
                sidecars.push(extra.ext);
            }
        }
        items.push((
            Entry {
                rel: p.rel,
                size: p.size,
                mtime: p.mtime,
                ext: p.ext,
                sidecars,
                has_dop: false,
                is_video: true,
            },
            p.path,
        ));
    }

    items.sort_by(|a, b| a.0.rel.cmp(&b.0.rel));
    let xmp = items
        .iter()
        .map(|(e, _)| {
            if e.is_video {
                None
            } else {
                // `xmps` is keyed by name without `.xmp`: "a", or "a.tif" for `A.tif.xmp`.
                let finished = FINISHED.contains(&e.ext.as_str());
                xmps.remove(&if finished { e.rel.as_str() } else { stem(&e.rel) }.to_ascii_lowercase())
            }
        })
        .collect();
    let (entries, paths) = items.into_iter().unzip();
    Ok(Listing { entries, paths, xmp })
}

/// Lists an explicit ordered set of absolute file paths (used for virtual collections
/// spanning multiple folders). Missing/offline files are counted in the returned `missing`
/// total and skipped without failing the whole collection.
pub fn list_paths(raw_paths: &[String]) -> (Listing, usize) {
    let mut seen = HashSet::new();
    let mut entries = Vec::new();
    let mut paths = Vec::new();
    let mut xmp = Vec::new();
    let mut missing = 0usize;

    for raw in raw_paths {
        let p = PathBuf::from(raw);
        let norm = raw.replace('\\', "/");
        if !seen.insert(norm.clone()) {
            continue;
        }
        let Ok(meta) = std::fs::metadata(&p) else {
            missing += 1;
            continue;
        };
        if !meta.is_file() {
            missing += 1;
            continue;
        }
        let Some(ext) = p.extension().and_then(|e| e.to_str()).map(|s| s.to_ascii_lowercase()) else {
            missing += 1;
            continue;
        };
        let is_video = is_video_ext(&ext);
        if !is_video && (!is_image_ext(&ext) || !can_show(&ext)) {
            missing += 1;
            continue;
        }
        let mtime = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map_or(0, |d| d.as_millis() as u64);

        let mut sidecars = Vec::new();
        let mut has_dop = false;
        let mut xmp_path = None;
        if !is_video
            && let (Some(parent), Some(stem_os), Some(name_os)) = (p.parent(), p.file_stem(), p.file_name())
        {
            let stem_str = stem_os.to_string_lossy();
            let name_str = name_os.to_string_lossy();
            // Check common sidecar extensions alongside the primary file.
            xmp_path = existing_sidecar(&p);
            for cand in ["dop", "DOP"] {
                if parent.join(format!("{name_str}.{cand}")).is_file() {
                    has_dop = true;
                    break;
                }
            }
            if rank(&ext) < 2 && !FINISHED.contains(&ext.as_str()) {
                for cand in ["jpg", "JPG", "jpeg", "JPEG"] {
                    if parent.join(format!("{stem_str}.{cand}")).is_file() {
                        sidecars.push(cand.to_ascii_lowercase());
                        break;
                    }
                }
            }
        }

        entries.push(Entry {
            rel: norm,
            size: meta.len(),
            mtime,
            ext,
            sidecars,
            has_dop,
            is_video,
        });
        paths.push(p);
        xmp.push(xmp_path);
    }

    (Listing { entries, paths, xmp }, missing)
}

/// 照片已不在原处 / The photo is no longer there.
pub const ERR_FILE_MISSING: &str = "fileMissing";
/// 不是能显示的格式 / Not a format this app can show.
pub const ERR_FILE_UNSUPPORTED: &str = "fileUnsupported";

/// 只列一张照片所在的那一项，不读整个文件夹：几千张的网络文件夹也能马上显示双击的照片。
/// 有同名 RAW 时以 RAW 为准，和 [`list`] 的配对规则一致。
///
/// Lists just the item one photo belongs to, without reading its folder, so a double-clicked
/// photo shows at once even in a huge network folder. Pairs files by the same rules as
/// [`list`]: with a RAW of the same name, the RAW is the primary file.
///
/// Errors: [`ERR_FILE_MISSING`], [`ERR_FILE_UNSUPPORTED`].
pub fn list_one(path: &Path) -> Result<Listing, &'static str> {
    let meta = std::fs::metadata(path).map_err(|_| ERR_FILE_MISSING)?;
    let ext = path.extension().map(|e| e.to_string_lossy().to_ascii_lowercase()).unwrap_or_default();
    if !meta.is_file() || !(is_image_ext(&ext) || is_video_ext(&ext)) {
        return Err(ERR_FILE_UNSUPPORTED);
    }
    let mut files = vec![(ext.clone(), real_name(path))];
    if is_image_ext(&ext) && !is_finished_path(path) {
        for cand in EXTENSIONS.iter().filter(|e| !FINISHED.contains(e)) {
            for spelling in [cand.to_string(), cand.to_ascii_uppercase()] {
                let other = path.with_extension(spelling);
                if other.is_file() {
                    let found = (cand.to_string(), real_name(&other));
                    // Both spellings find the same file on most Mac and Windows drives.
                    if !files.contains(&found) {
                        files.push(found);
                    }
                }
            }
        }
        files.sort_by(|a, b| rank(&a.0).cmp(&rank(&b.0)).then_with(|| a.cmp(b)));
    }
    let primary = path.with_file_name(&files[0].1);
    let (mut listing, _) = list_paths(&[primary.to_string_lossy().into_owned()]);
    let entry = listing.entries.first_mut().ok_or(ERR_FILE_UNSUPPORTED)?;
    entry.rel = files[0].1.clone();
    entry.sidecars = files.into_iter().skip(1).map(|(ext, _)| ext).collect();
    Ok(listing)
}

/// 磁盘上真正的文件名（大小写以磁盘为准）/ The file's name as spelled on disk.
fn real_name(path: &Path) -> String {
    let name = path.file_name().unwrap_or_default().to_string_lossy().into_owned();
    std::fs::canonicalize(path)
        .ok()
        .and_then(|p| Some(p.file_name()?.to_string_lossy().into_owned()))
        .filter(|real| real.eq_ignore_ascii_case(&name))
        .unwrap_or(name)
}

/// `dir/name.ext` → `dir/name` (the directory stays part of the key).
fn stem(rel: &str) -> &str {
    match rel.rfind('.') {
        Some(dot) if dot > rel.rfind('/').map_or(0, |s| s + 1) => &rel[..dot],
        _ => rel,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    /// A finished TIFF next to its RAW is its own photo with its own marks.
    #[test]
    fn finished_pictures_stay_apart_from_the_raw_of_the_same_name() {
        let dir = std::env::temp_dir().join(format!("bv-scan-finished-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        for f in ["A.NEF", "A.JPG", "A.TIF", "A.png", "A.xmp", "A.TIF.xmp", "B.webp", "C.CR3", "C.HIF", "D.heic"] {
            fs::write(dir.join(f), b"x").unwrap();
        }
        let l = list(&dir, false, false, false).unwrap();
        let name = |p: &PathBuf| p.file_name().unwrap().to_string_lossy().into_owned();
        let got: Vec<_> =
            l.entries.iter().zip(&l.xmp).map(|(e, x)| (e.rel.clone(), e.sidecars.clone(), x.as_ref().map(name))).collect();
        let mut want = vec![
            ("A.NEF".to_string(), vec!["jpg".to_string()], Some("A.xmp".to_string())),
            ("A.TIF".into(), vec![], Some("A.TIF.xmp".into())),
            ("A.png".into(), vec![], None),
            ("B.webp".into(), vec![], None),
            ("C.CR3".into(), vec!["hif".into()], None),
        ];
        if cfg!(target_os = "macos") {
            want.push(("D.heic".into(), vec![], None));
        }
        assert_eq!(got, want);

        // Moving or deleting takes only what belongs to each.
        let bundle = |n: &str, pair: &[String]| {
            let b = crate::fileops::collect_bundle(&dir.join(n), pair);
            b.all_paths().iter().map(name).collect::<Vec<_>>()
        };
        assert_eq!(bundle("A.NEF", &["jpg".into()]), ["A.NEF", "A.JPG", "A.xmp"]);
        assert_eq!(bundle("A.TIF", &[]), ["A.TIF", "A.TIF.xmp"]);
        assert_eq!(bundle("A.png", &[]), ["A.png"]);

        assert_eq!(sidecar_path(Path::new("x/A.tif")), Path::new("x/A.tif.xmp"));
        assert_eq!(sidecar_path(Path::new("x/A.NEF")), Path::new("x/A.xmp"));

        // A collection of explicit files follows the same rules.
        let raws = ["A.TIF", "A.NEF"].map(|n| dir.join(n).to_string_lossy().into_owned());
        let (l, _) = list_paths(&raws);
        assert_eq!(l.xmp.iter().map(|x| x.as_ref().map(name)).collect::<Vec<_>>(), [Some("A.TIF.xmp".into()), Some("A.xmp".into())]);
        assert!(l.entries[0].sidecars.is_empty());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn pairs_raw_with_jpeg_and_orf_with_ori() {
        let dir = std::env::temp_dir().join(format!("bv-scan-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("sub")).unwrap();
        for f in ["A.NEF", "A.JPG", "A.XMP", "A.nef.DOP", "B.jpg", "C.orf", "C.ori", ".hidden.nef", "._A.NEF", "notes.txt", "sub/A.NEF", "lone.xmp"] {
            fs::write(dir.join(f), b"x").unwrap();
        }
        let l = list(&dir, true, false, false).unwrap();
        let got: Vec<_> = l.entries.iter().map(|e| (e.rel.as_str(), e.sidecars.clone(), e.has_dop)).collect();
        let xmp: Vec<_> = l.xmp.iter().map(|x| x.as_ref().map(|p| p.file_name().unwrap().to_string_lossy().into_owned())).collect();
        fs::remove_dir_all(&dir).unwrap();
        assert_eq!(xmp, vec![Some("A.XMP".to_string()), None, None, None]);
        assert_eq!(
            got,
            vec![
                ("A.NEF", vec!["jpg".to_string()], true),
                ("B.jpg", vec![], false),
                ("C.orf", vec!["ori".to_string()], false),
                ("sub/A.NEF", vec![], false),
            ]
        );
    }

    /// 双击一张：立刻列出它所在的那一项，结果要和列整个文件夹时一致。
    /// One double-clicked file lists as the same item the whole folder would show.
    #[test]
    fn one_file_lists_like_its_folder() {
        let dir = std::env::temp_dir().join(format!("bv-scan-one-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("folder.nef")).unwrap();
        for f in ["A.NEF", "A.JPG", "A.xmp", "A.NEF.dop", "A.tif", "C.orf", "C.ori", "D.CR3", "D.HIF", "鸟 # 1%.nef", "E.jpg", "notes.txt", "noext"] {
            fs::write(dir.join(f), b"x").unwrap();
        }
        let all = list(&dir, false, false, false).unwrap();
        let one = |n: &str| list_one(&dir.join(n));
        for (clicked, shown) in [
            ("A.NEF", "A.NEF"),
            ("A.JPG", "A.NEF"),
            ("A.tif", "A.tif"),
            ("C.orf", "C.orf"),
            ("C.ori", "C.orf"),
            ("D.HIF", "D.CR3"),
            ("D.CR3", "D.CR3"),
            ("鸟 # 1%.nef", "鸟 # 1%.nef"),
            ("E.jpg", "E.jpg"),
        ] {
            let got = one(clicked).unwrap();
            assert_eq!(got.entries.len(), 1, "{clicked}");
            let i = all.entries.iter().position(|e| e.rel == shown).unwrap();
            assert_eq!(format!("{:?}", got.entries[0]), format!("{:?}", all.entries[i]), "{clicked}");
            assert_eq!((&got.paths[0], &got.xmp[0]), (&all.paths[i], &all.xmp[i]), "{clicked}");
        }
        assert_eq!(one("gone.NEF").err(), Some(ERR_FILE_MISSING));
        assert_eq!(one("gone.txt").err(), Some(ERR_FILE_MISSING));
        for bad in ["notes.txt", "noext", "folder.nef"] {
            assert_eq!(one(bad).err(), Some(ERR_FILE_UNSUPPORTED), "{bad}");
        }
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn skips_hidden_folders_unless_asked() {
        let dir = std::env::temp_dir().join(format!("bv-scan-hidden-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join(".cache")).unwrap();
        fs::create_dir_all(dir.join("shown")).unwrap();
        fs::write(dir.join(".cache/A.NEF"), b"x").unwrap();
        fs::write(dir.join("shown/B.NEF"), b"x").unwrap();
        let rels = |show| -> Vec<String> { list(&dir, true, show, false).unwrap().entries.into_iter().map(|e| e.rel).collect() };
        let (hidden, all) = (rels(false), rels(true));
        // The opened folder itself is listed even when it is hidden.
        let inside = list(&dir.join(".cache"), false, false, false).unwrap().entries.len();
        fs::remove_dir_all(&dir).unwrap();
        assert_eq!(hidden, vec!["shown/B.NEF"]);
        assert_eq!(all, vec![".cache/A.NEF", "shown/B.NEF"]);
        assert_eq!(inside, 1);
    }

    #[test]
    fn leaves_export_folders_out_of_a_parent_listing() {
        let dir = std::env::temp_dir().join(format!("bv-scan-exports-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        for sub in ["Export", "鸟/darktable_exported", "鸟/Exports 2024"] {
            fs::create_dir_all(dir.join(sub)).unwrap();
        }
        for file in ["A.NEF", "Export/A.jpg", "鸟/B.NEF", "鸟/darktable_exported/B.jpg", "鸟/Exports 2024/C.jpg"] {
            fs::write(dir.join(file), b"x").unwrap();
        }
        let rels = |root: &Path| -> Vec<String> { list(root, true, false, false).unwrap().entries.into_iter().map(|e| e.rel).collect() };
        let parent = rels(&dir);
        // Opening an export folder itself still shows what is in it.
        let inside = rels(&dir.join("Export"));
        let asked = list(&dir, true, false, true).unwrap().entries.len();
        fs::remove_dir_all(&dir).unwrap();
        assert_eq!(asked, 5);
        assert_eq!(parent, vec!["A.NEF", "鸟/B.NEF", "鸟/Exports 2024/C.jpg"]);
        assert_eq!(inside, vec!["A.jpg"]);
    }

    #[test]
    fn stems() {
        assert_eq!(stem("a/b.c/name.NEF"), "a/b.c/name");
        assert_eq!(stem("a.b/noext"), "a.b/noext");
        assert_eq!(stem("x.jpg"), "x");
    }

    #[test]
    fn recognises_heif() {
        assert!(is_image_ext("hif"));
        assert!(is_image_ext("heif"));
        let dir = std::env::temp_dir().join(format!("bv-scan-heif-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("A.HIF"), b"x").unwrap();
        fs::write(dir.join("B.NEF"), b"x").unwrap();
        fs::write(dir.join("B.HIF"), b"x").unwrap();
        fs::write(dir.join("C.JPG"), b"x").unwrap();
        fs::write(dir.join("C.HIF"), b"x").unwrap();
        let l = list(&dir, false, false, false).unwrap();
        fs::remove_dir_all(&dir).unwrap();
        // On its own only where the OS can decode it.
        let alone = l.entries.iter().any(|e| e.rel == "A.HIF");
        assert_eq!(alone, cfg!(target_os = "macos"));
        let l = Listing { entries: l.entries.into_iter().filter(|e| e.rel != "A.HIF").collect(), ..l };
        assert_eq!(l.entries.len(), 2);
        assert_eq!(l.entries[0].rel, "B.NEF");
        assert_eq!(l.entries[0].sidecars, vec!["hif".to_string()]);
        assert_eq!(l.entries[1].rel, "C.JPG");
        assert_eq!(l.entries[1].sidecars, vec!["hif".to_string()]);
    }

    #[test]
    fn lists_videos_with_companions() {
        let dir = std::env::temp_dir().join(format!("bv-scan-vid-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        for f in ["C0001.MP4", "C0001.XML", "DJI_0001.MP4", "DJI_0001.LRF", "DJI_0001.SRT"] {
            fs::write(dir.join(f), b"x").unwrap();
        }
        let l = list(&dir, false, false, false).unwrap();
        let _ = fs::remove_dir_all(&dir);
        let got: Vec<_> = l
            .entries
            .iter()
            .map(|e| (e.rel.as_str(), e.is_video, e.sidecars.clone()))
            .collect();
        assert_eq!(
            got,
            vec![
                ("C0001.MP4", true, vec!["xml".to_string()]),
                ("DJI_0001.MP4", true, vec!["lrf".to_string(), "srt".to_string()]),
            ]
        );
    }

    #[test]
    fn video_and_photo_same_stem_not_paired() {
        let dir = std::env::temp_dir().join(format!("bv-scan-same-stem-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        for f in ["DSC_0001.NEF", "DSC_0001.MOV"] {
            fs::write(dir.join(f), b"x").unwrap();
        }
        let l = list(&dir, false, false, false).unwrap();
        let _ = fs::remove_dir_all(&dir);
        let got: Vec<_> = l
            .entries
            .iter()
            .map(|e| (e.rel.as_str(), e.is_video, e.sidecars.clone()))
            .collect();
        assert_eq!(
            got,
            vec![
                ("DSC_0001.MOV", true, vec![]),
                ("DSC_0001.NEF", false, vec![]),
            ]
        );
    }

    #[test]
    fn orphan_video_companion_not_listed() {
        let dir = std::env::temp_dir().join(format!("bv-scan-orphan-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        for f in ["X.LRF", "Y.SRT", "Z.THM", "W.XML"] {
            fs::write(dir.join(f), b"x").unwrap();
        }
        let l = list(&dir, false, false, false).unwrap();
        let _ = fs::remove_dir_all(&dir);
        assert!(l.entries.is_empty());
    }
}
