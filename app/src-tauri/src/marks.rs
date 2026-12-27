//! Culling marks on disk, via `bv-xmp`.
//!
//! - RAW (and anything not JPEG): the `NAME.xmp` sidecar, as Lightroom and
//!   DxO PhotoLab read it. A RAW+JPEG pair is one item; only the RAW's
//!   sidecar is written.
//! - JPEG without a RAW: XMP embedded in the JPEG, because Lightroom and
//!   PhotoLab ignore sidecars for JPEGs. Only the XMP segment changes; the
//!   image data is copied byte for byte.
//!
//! Writes go to a temporary file in the same folder, then rename over the
//! original, so a crash never leaves a half-written file.

use std::collections::HashMap;
use std::fs::{self, File};
use std::io::BufReader;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, RwLock};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::SystemTime;

use bv_xmp::{LabelLang, Marks, Update};
use serde::{Deserialize, Serialize};

/// A JPEG larger than this is not rewritten (real ones are < 100 MB).
const MAX_JPEG: u64 = 512 << 20;

/// 手动打的色标用哪种语言写，跟界面语言 / The language new labels are written in: the app's.
static LABEL_LANG: RwLock<LabelLang> = RwLock::new(LabelLang::English);

/// The front end calls this at start and when the language changes.
#[tauri::command]
pub fn set_label_language(lang: String) {
    *LABEL_LANG.write().unwrap() = LabelLang::of_tag(&lang);
}

fn label_lang() -> LabelLang {
    *LABEL_LANG.read().unwrap()
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Mark {
    pub rating: u8,
    /// "pick" | "reject" | null
    pub flag: Option<String>,
    /// Colour id ("red", …) or null.
    pub label: Option<String>,
    /// The file has no `xmp:Rating` (never rated, unlike a cleared 0). The front end
    /// then shows SuperPicky's rating, and saving keeps the file's rating as it is
    /// at that moment instead of writing `rating`. Missing in a request = false.
    #[serde(default)]
    pub no_rating: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct FileStamp {
    mtime: Option<SystemTime>,
    len: u64,
}

fn file_stamp(path: &Path) -> Option<FileStamp> {
    let meta = fs::metadata(path).ok()?;
    Some(FileStamp { mtime: meta.modified().ok(), len: meta.len() })
}

fn find_sidecar(primary: &Path, known: Option<&Path>) -> Option<(PathBuf, FileStamp)> {
    if let Some(p) = known
        && let Some(st) = file_stamp(p)
    {
        return Some((p.to_path_buf(), st));
    }
    let found = crate::scanner::existing_sidecar(primary)?;
    let stamp = file_stamp(&found)?;
    Some((found, stamp))
}

fn empty_mark() -> Mark {
    Mark { rating: 0, flag: None, label: None, no_rating: true }
}

struct RefreshGuard<'a>(&'a AtomicBool);
impl Drop for RefreshGuard<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

/// The current folder's sidecar paths, by entry index.
#[derive(Default)]
pub struct Store {
    folder: Mutex<Option<Folder>>,
    /// 上一个列表，只供还没写完的标记使用；和 `folder` 同时要锁时先锁 `folder`。
    /// The listing before, for saves still on their way. Lock `folder` first when taking both.
    previous: Mutex<Option<Folder>>,
    /// One write at a time: a read-merge-write must not interleave.
    write: Mutex<()>,
    /// Prevents overlapping background refresh scans.
    refreshing: AtomicBool,
}

struct Folder {
    generation: u64,
    paths: Vec<PathBuf>,
    xmp: Vec<Option<PathBuf>>,
    orientations: Vec<Option<u16>>,
    stamps: Vec<Option<FileStamp>>,
    written: Vec<bool>,
    loaded: bool,
}

fn is_jpeg(p: &Path) -> bool {
    p.extension().is_some_and(|e| e.eq_ignore_ascii_case("jpg") || e.eq_ignore_ascii_case("jpeg"))
}

impl Store {
    /// Replaces the listing. Sidecars written for the old one are carried over: the new
    /// listing may have been read before they existed.
    pub fn set_folder(&self, generation: u64, paths: Vec<PathBuf>, mut xmp: Vec<Option<PathBuf>>) {
        let len = paths.len();
        let orientations = vec![None; len];
        let stamps = vec![None; len];
        let written = vec![false; len];
        let mut folder = self.folder.lock().unwrap();
        if let Some(old) = folder.as_ref() {
            let new_sidecars: HashMap<&PathBuf, &PathBuf> = old
                .paths
                .iter()
                .zip(&old.xmp)
                .zip(&old.written)
                .filter_map(|((p, x), w)| if *w { Some((p, x.as_ref()?)) } else { None })
                .collect();
            if !new_sidecars.is_empty() {
                for (path, slot) in paths.iter().zip(xmp.iter_mut()).filter(|(_, slot)| slot.is_none()) {
                    *slot = new_sidecars.get(path).map(|x| x.to_path_buf());
                }
            }
        }
        let new = Folder { generation, paths, xmp, orientations, stamps, written, loaded: false };
        *self.previous.lock().unwrap() = folder.replace(new);
    }

    pub fn xmp_path(&self, generation: u64, idx: usize) -> Option<PathBuf> {
        let f = self.folder.lock().unwrap();
        let f = f.as_ref().filter(|f| f.generation == generation)?;
        f.xmp.get(idx)?.clone()
    }

    /// Snapshot `(index, primary_path, known_xmp)` for a batch of indices in `generation`.
    pub fn entries_snapshot(
        &self,
        generation: u64,
        indices: &[u32],
    ) -> Result<Vec<(usize, PathBuf, Option<PathBuf>)>, String> {
        let f = self.folder.lock().unwrap();
        let f = f.as_ref().filter(|f| f.generation == generation).ok_or("folder changed")?;
        let mut out = Vec::with_capacity(indices.len());
        for &raw_idx in indices {
            let idx = raw_idx as usize;
            let path = f.paths.get(idx).cloned().ok_or("bad index")?;
            let xmp = f.xmp.get(idx).cloned().flatten();
            out.push((idx, path, xmp));
        }
        Ok(out)
    }

    /// Serializes XMP writes with mark/orientation saves so read-modify-write never interleaves.
    pub fn with_write_lock<T>(&self, f: impl FnOnce() -> T) -> T {
        let _w = self.write.lock().unwrap();
        f()
    }

    /// 改名期间一直持有写锁，成功后在放锁前把路径表换成新名字：排在后面的星级写入
    /// 会落到新文件名上，不会丢，也不会在旧名字下留下孤儿 `.xmp`。`rename` 返回实际改掉的
    /// `(旧, 新)`；失败时路径表不变。
    ///
    /// Holds the write lock for the whole rename and moves the path table to the new names
    /// before releasing it, so a star written right after lands on the renamed file instead
    /// of being lost or leaving an orphan `.xmp` under the old name. `rename` returns the
    /// `(old, new)` pairs it applied; on failure the table is untouched.
    pub fn rename_files<E>(
        &self,
        rename: impl FnOnce() -> Result<Vec<(PathBuf, PathBuf)>, E>,
    ) -> Result<Vec<(PathBuf, PathBuf)>, E> {
        let _w = self.write.lock().unwrap();
        let done = rename()?;
        let moved: std::collections::HashMap<&Path, &PathBuf> = done.iter().map(|(a, b)| (a.as_path(), b)).collect();
        if let Some(f) = self.folder.lock().unwrap().as_mut() {
            for slot in f.paths.iter_mut().chain(f.xmp.iter_mut().flatten()) {
                if let Some(&new) = moved.get(slot.as_path()) {
                    *slot = new.clone();
                }
            }
        }
        Ok(done)
    }

    /// Updates cached sidecar path and file stamp after an external XMP write.
    pub fn record_xmp_write(&self, generation: u64, index: usize, sidecar: Option<PathBuf>, stamp_path: &Path) {
        let new_stamp = file_stamp(stamp_path);
        let mut f = self.folder.lock().unwrap();
        if let Some(f) = f.as_mut().filter(|f| f.generation == generation) {
            if let Some(sc) = sidecar
                && let Some(slot) = f.xmp.get_mut(index)
            {
                *slot = Some(sc);
            }
            if let Some(sslot) = f.stamps.get_mut(index) {
                *sslot = new_stamp;
            }
            if let Some(wslot) = f.written.get_mut(index) {
                *wslot = true;
            }
        }
    }

    pub fn orientation(&self, generation: u64, idx: usize) -> Option<u16> {
        let f = self.folder.lock().unwrap();
        let f = f.as_ref().filter(|f| f.generation == generation)?;
        f.orientations.get(idx).copied().flatten()
    }

    fn files(&self, generation: u64) -> Option<(Vec<PathBuf>, Vec<Option<PathBuf>>)> {
        let f = self.folder.lock().unwrap();
        let f = f.as_ref().filter(|f| f.generation == generation)?;
        Some((f.paths.clone(), f.xmp.clone()))
    }

    /// Marks for every entry; `None` where a file carries no marks.
    pub fn load(&self, generation: u64) -> Option<Vec<Option<Mark>>> {
        let (paths, xmp) = self.files(generation)?;
        // Mostly small file opens: spread them over a few threads.
        let threads = std::thread::available_parallelism().map_or(4, |n| n.get()).clamp(1, 8);
        let chunk = paths.len().div_ceil(threads).max(64);
        let mut out = vec![None; paths.len()];
        let mut oris = vec![None; paths.len()];
        let mut stamps = vec![None; paths.len()];
        std::thread::scope(|sc| {
            for ((((ps, xs), slots), oslots), sslots) in paths
                .chunks(chunk)
                .zip(xmp.chunks(chunk))
                .zip(out.chunks_mut(chunk))
                .zip(oris.chunks_mut(chunk))
                .zip(stamps.chunks_mut(chunk))
            {
                sc.spawn(move || {
                    for ((((p, x), slot), oslot), sslot) in
                        ps.iter().zip(xs).zip(slots).zip(oslots).zip(sslots)
                    {
                        if crate::scanner::is_video_path(p) {
                            continue;
                        }
                        *sslot = if is_jpeg(p) {
                            file_stamp(p)
                        } else {
                            x.as_deref().and_then(file_stamp)
                        };
                        if let Some(m) = read_marks(p, x.as_deref()) {
                            *oslot = m.orientation;
                            *slot = Some(to_mark(&m));
                        }
                    }
                });
            }
        });
        let mut f = self.folder.lock().unwrap();
        if let Some(f) = f.as_mut().filter(|f| f.generation == generation) {
            for (dst, src) in f.orientations.iter_mut().zip(oris) {
                if dst.is_none() {
                    *dst = src;
                }
            }
            for ((dst, was_written), src) in f.stamps.iter_mut().zip(f.written.iter()).zip(stamps) {
                if !*was_written {
                    *dst = src;
                }
            }
            f.loaded = true;
        }
        Some(out)
    }

    /// Stats each entry's XMP source (sidecar for RAW, file itself for standalone JPEG)
    /// and re-reads only entries whose mtime or size changed since last load/write.
    pub fn refresh_changed(&self, generation: u64) -> Vec<(u32, Mark)> {
        if self.refreshing.compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire).is_err() {
            return Vec::new();
        }
        let _guard = RefreshGuard(&self.refreshing);

        // Wait for any in-flight write to complete before snapshotting stamps.
        let (paths, xmp, old_stamps) = {
            let _w = self.write.lock().unwrap();
            let f = self.folder.lock().unwrap();
            let Some(f) = f.as_ref().filter(|f| f.generation == generation && f.loaded) else {
                return Vec::new();
            };
            (f.paths.clone(), f.xmp.clone(), f.stamps.clone())
        };

        let threads = std::thread::available_parallelism().map_or(4, |n| n.get()).clamp(1, 8);
        let chunk = paths.len().div_ceil(threads).max(64);
        type ChangeItem = (usize, Mark, Option<PathBuf>, Option<FileStamp>, Option<FileStamp>, Option<u16>);
        let mut per_chunk: Vec<Vec<ChangeItem>> = vec![Vec::new(); paths.len().div_ceil(chunk)];

        std::thread::scope(|sc| {
            for (chunk_idx, (((ps, xs), old_ss), out)) in paths
                .chunks(chunk)
                .zip(xmp.chunks(chunk))
                .zip(old_stamps.chunks(chunk))
                .zip(per_chunk.iter_mut())
                .enumerate()
            {
                let base = chunk_idx * chunk;
                sc.spawn(move || {
                    for (offset, ((p, known_xmp), &old_stamp)) in
                        ps.iter().zip(xs).zip(old_ss).enumerate()
                    {
                        if crate::scanner::is_video_path(p) {
                            continue;
                        }
                        let (cur_xmp, cur_stamp) = if is_jpeg(p) {
                            (known_xmp.clone(), file_stamp(p))
                        } else {
                            match find_sidecar(p, known_xmp.as_deref()) {
                                Some((found, st)) => (Some(found), Some(st)),
                                None => (None, None),
                            }
                        };
                        if cur_stamp == old_stamp {
                            continue;
                        }
                        let (mark, ori) = if cur_stamp.is_none() {
                            (empty_mark(), None)
                        } else {
                            match read_marks(p, cur_xmp.as_deref()) {
                                Some(m) => (to_mark(&m), m.orientation),
                                None => (empty_mark(), None),
                            }
                        };
                        out.push((base + offset, mark, cur_xmp, old_stamp, cur_stamp, ori));
                    }
                });
            }
        });

        let mut changed = Vec::new();
        let _w = self.write.lock().unwrap();
        let mut f = self.folder.lock().unwrap();
        if let Some(f) = f.as_mut().filter(|f| f.generation == generation) {
            for chunk_items in per_chunk {
                for (idx, mark, cur_xmp, old_stamp, cur_stamp, ori) in chunk_items {
                    // Skip if Birdsville wrote to this entry while we were scanning.
                    if f.stamps.get(idx).copied().flatten() != old_stamp {
                        continue;
                    }
                    if let Some(slot) = f.xmp.get_mut(idx) {
                        *slot = cur_xmp;
                    }
                    if let Some(slot) = f.stamps.get_mut(idx) {
                        *slot = cur_stamp;
                    }
                    if let Some(slot) = f.orientations.get_mut(idx) {
                        *slot = ori;
                    }
                    changed.push((idx as u32, mark));
                }
            }
        }
        changed
    }

    /// Rotates one entry by `delta_cw` (+1 = 90° CW, -1 = 90° CCW), persisting `tiff:Orientation` in XMP.
    pub fn rotate(&self, generation: u64, index: usize, delta_cw: i8) -> Result<u16, String> {
        // Locked before the path is read: a rename in progress is about to change it.
        let _w = self.write.lock().unwrap();
        let (path, xmp, cur_override) = {
            let f = self.folder.lock().unwrap();
            let f = f.as_ref().filter(|f| f.generation == generation).ok_or("folder changed")?;
            (
                f.paths.get(index).cloned().ok_or("bad index")?,
                f.xmp.get(index).cloned().flatten(),
                f.orientations.get(index).copied().flatten(),
            )
        };
        if crate::scanner::is_video_path(&path) {
            return Ok(1);
        }
        let existing_marks = read_marks(&path, xmp.as_deref()).unwrap_or_default();
        let base_ori = cur_override
            .or(existing_marks.orientation)
            .or_else(|| bv_preview::RawFile::open(&path).ok().and_then(|r| r.info().orientation))
            .unwrap_or(1);
        let next_ori = step_orientation(base_ori, delta_cw);

        let err = |e: std::io::Error| format!("{}: {e}", path.display());
        let mark = to_mark(&existing_marks);
        if is_jpeg(&path) {
            save_embedded_with_orientation(&path, &mark, Some(next_ori)).map_err(err)?;
            let new_stamp = file_stamp(&path);
            let mut f = self.folder.lock().unwrap();
            if let Some(f) = f.as_mut().filter(|f| f.generation == generation) {
                if let Some(oslot) = f.orientations.get_mut(index) {
                    *oslot = Some(next_ori);
                }
                if let Some(sslot) = f.stamps.get_mut(index) {
                    *sslot = new_stamp;
                }
                if let Some(wslot) = f.written.get_mut(index) {
                    *wslot = true;
                }
            }
            return Ok(next_ori);
        }
        let sidecar = xmp.unwrap_or_else(|| crate::scanner::sidecar_path(&path));
        save_sidecar_with_orientation(&sidecar, &mark, Some(next_ori)).map_err(err)?;
        let new_stamp = file_stamp(&sidecar);
        let mut f = self.folder.lock().unwrap();
        if let Some(f) = f.as_mut().filter(|f| f.generation == generation) {
            if let Some(slot) = f.xmp.get_mut(index) {
                *slot = Some(sidecar);
            }
            if let Some(oslot) = f.orientations.get_mut(index) {
                *oslot = Some(next_ori);
            }
            if let Some(sslot) = f.stamps.get_mut(index) {
                *sslot = new_stamp;
            }
            if let Some(wslot) = f.written.get_mut(index) {
                *wslot = true;
            }
        }
        Ok(next_ori)
    }

    pub fn save(&self, generation: u64, index: usize, mark: &Mark) -> Result<(), String> {
        // Locked before the path is read: a rename in progress is about to change it.
        let _w = self.write.lock().unwrap();
        let (path, xmp) = {
            let current = self.folder.lock().unwrap();
            let previous = self.previous.lock().unwrap();
            let f = [&*current, &*previous].into_iter().flatten().find(|f| f.generation == generation);
            let f = f.ok_or("folder changed")?;
            (f.paths.get(index).cloned().ok_or("bad index")?, f.xmp.get(index).cloned().flatten())
        };
        if crate::scanner::is_video_path(&path) {
            return Ok(());
        }
        // The photo was moved or deleted behind our back (e.g. SuperPicky moved it to
        // another rating folder): writing now would leave an orphan sidecar where it was.
        if !path.exists() {
            return Err(format!("{}: file is no longer there (moved or deleted); reload the folder", path.display()));
        }
        let err = |e: std::io::Error| format!("{}: {e}", path.display());
        if is_jpeg(&path) {
            save_embedded(&path, mark).map_err(err)?;
            let new_stamp = file_stamp(&path);
            let mut f = self.folder.lock().unwrap();
            if let Some(f) = f.as_mut().filter(|f| f.generation == generation) {
                if let Some(sslot) = f.stamps.get_mut(index) {
                    *sslot = new_stamp;
                }
                if let Some(wslot) = f.written.get_mut(index) {
                    *wslot = true;
                }
            }
            return Ok(());
        }
        let sidecar = xmp.unwrap_or_else(|| crate::scanner::sidecar_path(&path));
        save_sidecar(&sidecar, mark).map_err(err)?;
        let new_stamp = file_stamp(&sidecar);
        let mut f = self.folder.lock().unwrap();
        if let Some(f) = f.as_mut() {
            // Saved for the previous listing: the same photo has another index now, if any.
            let index = if f.generation == generation { Some(index) } else { f.paths.iter().position(|p| *p == path) };
            let Some(index) = index else { return Ok(()) };
            if let Some(slot) = f.xmp.get_mut(index) {
                *slot = Some(sidecar);
            }
            if let Some(sslot) = f.stamps.get_mut(index) {
                *sslot = new_stamp;
            }
            if let Some(wslot) = f.written.get_mut(index) {
                *wslot = true;
            }
        }
        Ok(())
    }
}

fn read_marks(path: &Path, xmp: Option<&Path>) -> Option<Marks> {
    let sidecar = || -> Option<Marks> {
        let x = xmp?;
        if fs::metadata(x).ok()?.len() > bv_xmp::MAX_PACKET as u64 {
            return None;
        }
        Some(bv_xmp::read(&fs::read_to_string(x).ok()?))
    };
    if is_jpeg(path) {
        let mut r = BufReader::new(File::open(path).ok()?);
        let embedded = bv_xmp::jpeg_xmp_packet(&mut r).ok().flatten().map(|p| bv_xmp::read(&p));
        // Embedded wins; a stray sidecar fills gaps.
        return match (embedded, sidecar()) {
            (Some(e), Some(s)) => Some(e.or(s)),
            (e, s) => e.or(s),
        };
    }
    sidecar()
}

/// File marks → app marks. `xmp:Rating -1` (Bridge, FastRawViewer) reads as
/// a reject; unknown label names (custom label sets) read as no label.
fn to_mark(m: &Marks) -> Mark {
    let reject = m.pick == Some(-1) || m.rating == Some(-1);
    Mark {
        rating: m.rating.unwrap_or(0).clamp(0, 5) as u8,
        flag: if reject {
            Some("reject".into())
        } else if m.pick == Some(1) {
            Some("pick".into())
        } else {
            None
        },
        label: m.label.as_deref().and_then(bv_xmp::label_id).map(String::from),
        no_rating: m.rating.is_none(),
    }
}

/// 照片在磁盘上的标记，不经界面缓存 / A photo's marks as they are on disk, not as the app remembers them.
pub fn mark_on_disk(path: &Path) -> Option<Mark> {
    read_marks(path, crate::scanner::existing_sidecar(path).as_deref()).map(|m| to_mark(&m))
}

/// The flag a photo carries on disk, as SuperPicky takes it: 1 pick, -1 reject, 0 none.
#[cfg(feature = "culling")]
pub fn flag_on_disk(path: &Path) -> i8 {
    match mark_on_disk(path).and_then(|m| m.flag).as_deref() {
        Some("pick") => 1,
        Some("reject") => -1,
        _ => 0,
    }
}

/// App mark → what to write. A label the app cannot show (custom set name)
/// is kept unless the user chose a colour.
/// Rotates an EXIF orientation code by 90° CW (`delta_cw > 0`) or 90° CCW (`delta_cw < 0`).
pub fn step_orientation(ori: u16, delta_cw: i8) -> u16 {
    const NORMAL: [u16; 4] = [1, 6, 3, 8];
    const MIRROR: [u16; 4] = [2, 7, 4, 5];
    let step = if delta_cw >= 0 { 1 } else { 3 };
    if let Some(i) = NORMAL.iter().position(|&v| v == ori) {
        NORMAL[(i + step) % 4]
    } else if let Some(i) = MIRROR.iter().position(|&v| v == ori) {
        MIRROR[(i + step) % 4]
    } else {
        NORMAL[step % 4]
    }
}

/// The same colour keeps the text the file has, in whatever language: only a new colour is
/// written in the app's.
fn to_update(mark: &Mark, existing: &Marks, orientation: Option<u16>, lang: LabelLang) -> Update {
    let in_file = existing.label.as_deref().and_then(bv_xmp::label_id);
    let label = match mark.label.as_deref() {
        Some(id) if in_file == Some(id) => existing.label.clone(),
        Some(id) if bv_xmp::label_text(id, lang).is_some() => bv_xmp::label_text(id, lang).map(String::from),
        _ => existing.label.clone().filter(|l| bv_xmp::label_id(l).is_none()),
    };
    let pick = match mark.flag.as_deref() {
        Some("pick") => 1,
        Some("reject") => -1,
        _ => 0,
    };
    // Rating not set by the user: keep what the file holds now (absent stays absent,
    // a rating another app wrote since the folder opened is kept).
    let rating = if mark.no_rating {
        existing.rating.map(|r| r.clamp(0, 5) as u8)
    } else {
        Some(mark.rating.min(5))
    };
    Update { rating, pick, label, orientation }
}

fn save_sidecar(path: &Path, mark: &Mark) -> std::io::Result<()> {
    save_sidecar_with_orientation(path, mark, None)
}

fn save_sidecar_with_orientation(path: &Path, mark: &Mark, orientation: Option<u16>) -> std::io::Result<()> {
    let existing = match fs::metadata(path) {
        Ok(m) if m.len() > bv_xmp::MAX_PACKET as u64 => return Err(other("sidecar too large")),
        Ok(_) => Some(fs::read_to_string(path)?),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(e) => return Err(e),
    };
    let current = existing.as_deref().map(bv_xmp::read).unwrap_or_default();
    let out = bv_xmp::merge(existing.as_deref(), &to_update(mark, &current, orientation, label_lang())).map_err(other)?;
    replace(path, out.as_bytes())
}

fn save_embedded(path: &Path, mark: &Mark) -> std::io::Result<()> {
    save_embedded_with_orientation(path, mark, None)
}

fn save_embedded_with_orientation(path: &Path, mark: &Mark, orientation: Option<u16>) -> std::io::Result<()> {
    if fs::metadata(path)?.len() > MAX_JPEG {
        return Err(other("JPEG too large"));
    }
    let data = fs::read(path)?;
    let packet = bv_xmp::jpeg_xmp_packet(&mut std::io::Cursor::new(&data)).map_err(other)?;
    let current = packet.as_deref().map(bv_xmp::read).unwrap_or_default();
    let merged = bv_xmp::merge(packet.as_deref(), &to_update(mark, &current, orientation, label_lang())).map_err(other)?;
    let out = bv_xmp::embed_in_jpeg(&data, &merged).map_err(other)?;
    replace(path, &out)
}

fn other(e: impl ToString) -> std::io::Error {
    std::io::Error::other(e.to_string())
}

/// Writes `bytes` to `path` atomically (see `crate::replace`): permissions and
/// Finder tags kept; the modification time updates so editors notice the change.
fn replace(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    crate::replace::replace_file(path, bytes, false, |_| Ok(()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mark(rating: u8, flag: Option<&str>, label: Option<&str>) -> Mark {
        Mark { rating, flag: flag.map(String::from), label: label.map(String::from), no_rating: false }
    }

    /// 文件夹刚换成新列表时，还没写完的星级照样写进原来那张。
    /// A star still on its way when the listing is replaced is written to the photo it was for.
    #[test]
    fn a_late_save_for_the_previous_listing_is_written() {
        let dir = std::env::temp_dir().join(format!("bv-marks-late-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let (a, b) = (dir.join("A.NEF"), dir.join("B.NEF"));
        fs::write(&a, b"a").unwrap();
        fs::write(&b, b"b").unwrap();
        let store = Store::default();
        store.set_folder(1, vec![b.clone()], vec![None]);
        store.set_folder(2, vec![a.clone(), b.clone()], vec![None, None]);
        store.save(1, 0, &mark(3, None, None)).unwrap();
        let loaded = store.load(2).unwrap();
        assert!(loaded[0].is_none());
        assert_eq!(loaded[1].as_ref().unwrap().rating, 3);
        // Two listings ago is gone for good.
        store.set_folder(3, vec![a], vec![None]);
        assert!(store.save(1, 0, &mark(4, None, None)).is_err());
        let _ = fs::remove_dir_all(&dir);
    }

    /// 列文件夹时打的星会新建 .xmp，而列表是在那之前读的：换上列表后星级不能消失。
    /// A star set while the folder was being read creates an .xmp the listing does not know of.
    #[test]
    fn a_sidecar_created_during_the_listing_is_found() {
        let dir = std::env::temp_dir().join(format!("bv-marks-during-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let (a, b) = (dir.join("A.NEF"), dir.join("B.NEF"));
        fs::write(&a, b"a").unwrap();
        fs::write(&b, b"b").unwrap();
        let store = Store::default();
        store.set_folder(1, vec![b.clone()], vec![None]);
        store.save(1, 0, &mark(3, None, None)).unwrap();
        store.set_folder(2, vec![a, b], vec![None, None]); // read before the save
        let loaded = store.load(2).unwrap();
        assert!(loaded[0].is_none());
        assert_eq!(loaded[1].as_ref().unwrap().rating, 3);
        let _ = fs::remove_dir_all(&dir);
    }

    /// A star set while the photo is being renamed ends up on the renamed file.
    #[test]
    fn a_rating_saved_during_a_rename_follows_the_new_name() {
        let dir = std::env::temp_dir().join(format!("bv-rename-mark-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let (old, new) = (dir.join("A.NEF"), dir.join("T.NEF"));
        fs::write(&old, b"raw").unwrap();
        let store = Store::default();
        store.set_folder(1, vec![old.clone()], vec![None]);
        std::thread::scope(|sc| {
            store
                .rename_files(|| -> std::io::Result<_> {
                    // The save starts while the rename is under way, and has to wait for it.
                    let (tx, rx) = std::sync::mpsc::channel();
                    let store = &store;
                    sc.spawn(move || {
                        tx.send(()).unwrap();
                        store.save(1, 0, &mark(4, None, None)).unwrap();
                    });
                    rx.recv().unwrap();
                    std::thread::sleep(std::time::Duration::from_millis(100));
                    fs::rename(&old, &new)?;
                    Ok(vec![(old.clone(), new.clone())])
                })
                .unwrap();
        });
        assert!(!dir.join("A.xmp").exists());
        assert_eq!(bv_xmp::read(&fs::read_to_string(dir.join("T.xmp")).unwrap()).rating, Some(4));

        // A failed rename leaves the table alone.
        assert!(store.rename_files(|| Err::<Vec<_>, _>("no")).is_err());
        store.save(1, 0, &mark(2, None, None)).unwrap();
        assert_eq!(bv_xmp::read(&fs::read_to_string(dir.join("T.xmp")).unwrap()).rating, Some(2));
        let _ = fs::remove_dir_all(&dir);
    }

    /// SuperPicky with "write rating" off leaves sidecars without `xmp:Rating`:
    /// they read as unrated, and saving a label or flag keeps them unrated, keeps a
    /// rating written by another app since, and writes a rating the user set.
    #[test]
    fn unrated_sidecar_stays_unrated_until_the_user_rates() {
        let dir = std::env::temp_dir().join(format!("bv-norating-{}-{:?}", std::process::id(), std::thread::current().id()));
        fs::create_dir_all(&dir).unwrap();
        let x = dir.join("_Z9W1480.xmp");
        let sp = "<x:xmpmeta xmlns:x='adobe:ns:meta/'><rdf:RDF xmlns:rdf='http://www.w3.org/1999/02/22-rdf-syntax-ns#'>\
<rdf:Description rdf:about='' xmlns:xmp='http://ns.adobe.com/xap/1.0/'><xmp:Label>红色</xmp:Label></rdf:Description></rdf:RDF></x:xmpmeta>";
        fs::write(&x, sp).unwrap();
        let read_back = || bv_xmp::read(&fs::read_to_string(&x).unwrap());

        let loaded = to_mark(&read_back());
        assert!(loaded.no_rating);
        assert_eq!(loaded.label.as_deref(), Some("red"));

        // Change the label only: still no rating in the file.
        let relabel = Mark { label: Some("green".into()), rating: 3, ..loaded.clone() };
        save_sidecar(&x, &relabel).unwrap();
        assert_eq!(read_back().rating, None);
        assert_eq!(read_back().label.as_deref(), Some("Green"));

        // Another app writes a rating; a stale unrated mark must not remove it.
        let rated = bv_xmp::merge(Some(&fs::read_to_string(&x).unwrap()), &Update { rating: Some(4), pick: 0, label: Some("Green".into()), orientation: None }).unwrap();
        fs::write(&x, rated).unwrap();
        save_sidecar(&x, &Mark { flag: Some("pick".into()), ..relabel.clone() }).unwrap();
        assert_eq!(read_back().rating, Some(4));

        // The user sets a rating (0 included): it is written.
        save_sidecar(&x, &Mark { rating: 0, no_rating: false, ..relabel }).unwrap();
        assert_eq!(read_back().rating, Some(0));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn missing_no_rating_in_a_request_means_rated() {
        let m: Mark = serde_json::from_str(r#"{"rating":2,"flag":null,"label":null}"#).unwrap();
        assert!(!m.no_rating);
        let m: Mark = serde_json::from_str(r#"{"rating":0,"flag":null,"label":null,"noRating":true}"#).unwrap();
        assert!(m.no_rating);
    }

    #[test]
    fn file_marks_map_to_app_marks() {
        let m = |rating, pick, label: Option<&str>| Marks { rating, pick, label: label.map(String::from), orientation: None };
        assert_eq!(to_mark(&m(Some(3), Some(0), Some("蓝色"))), mark(3, None, Some("blue")));
        assert_eq!(to_mark(&m(Some(-1), None, None)), mark(0, Some("reject"), None));
        assert_eq!(to_mark(&m(Some(2), Some(1), Some("Second"))), mark(2, Some("pick"), None));
    }

    #[test]
    fn custom_labels_survive_unless_replaced() {
        let existing = Marks { label: Some("Second".into()), ..Default::default() };
        let en = LabelLang::English;
        assert_eq!(to_update(&mark(1, None, None), &existing, None, en).label.as_deref(), Some("Second"));
        assert_eq!(to_update(&mark(1, None, Some("red")), &existing, None, en).label.as_deref(), Some("Red"));
        let chinese = Marks { label: Some("蓝色".into()), ..Default::default() };
        assert_eq!(to_update(&mark(1, None, None), &chinese, None, en).label, None, "a known colour can be cleared");
    }

    /// 新打的色标跟界面语言；只改星级时，文件里同色的文字不改写成另一种语言。
    /// A new label is in the app's language; changing only the star keeps the text the file has.
    #[test]
    fn labels_are_written_in_the_app_language() {
        let text = |file: Option<&str>, label, lang| {
            let existing = Marks { label: file.map(String::from), ..Default::default() };
            to_update(&mark(1, None, Some(label)), &existing, None, lang).label.unwrap()
        };
        assert_eq!(text(None, "red", LabelLang::Simplified), "红色");
        assert_eq!(text(None, "red", LabelLang::Traditional), "紅色");
        assert_eq!(text(Some("绿色"), "red", LabelLang::English), "Red");
        assert_eq!(text(Some("绿色"), "green", LabelLang::English), "绿色");
        assert_eq!(text(Some("Green"), "green", LabelLang::Simplified), "Green");
    }

    #[test]
    fn step_orientation_cycles() {
        assert_eq!(step_orientation(1, 1), 6);
        assert_eq!(step_orientation(6, 1), 3);
        assert_eq!(step_orientation(3, 1), 8);
        assert_eq!(step_orientation(8, 1), 1);
        assert_eq!(step_orientation(1, -1), 8);
        assert_eq!(step_orientation(8, -1), 3);
    }

    #[test]
    fn save_never_leaves_an_orphan_sidecar_for_a_moved_photo() {
        let dir = std::env::temp_dir().join(format!("bv-marks-moved-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("3")).unwrap();
        let nef = dir.join("3").join("b.NEF");
        fs::write(&nef, b"raw").unwrap();
        let s = Store::default();
        s.set_folder(3, vec![nef.clone()], vec![None]);
        // Another app moves the photo away (SuperPicky: 3-star folder to 4-star folder).
        fs::create_dir_all(dir.join("4")).unwrap();
        fs::rename(&nef, dir.join("4").join("b.NEF")).unwrap();
        assert!(s.save(3, 0, &mark(4, None, Some("red"))).is_err());
        assert!(!dir.join("3").join("b.xmp").exists(), "no orphan sidecar");
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn sidecar_and_jpeg_round_trip() {
        let dir = std::env::temp_dir().join(format!("bv-marks-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        // Minimal JPEG: SOI, APP0, SOS, 2 bytes, EOI.
        let jpg = dir.join("a.JPG");
        fs::write(&jpg, [0xFF, 0xD8, 0xFF, 0xE0, 0, 4, 0, 0, 0xFF, 0xDA, 0, 2, 1, 2, 0xFF, 0xD9]).unwrap();
        let nef = dir.join("b.NEF");
        fs::write(&nef, b"raw").unwrap();

        let s = Store::default();
        s.set_folder(7, vec![jpg.clone(), nef.clone()], vec![None, None]);
        assert_eq!(s.load(7).unwrap(), vec![None, None]);
        s.save(7, 0, &mark(4, Some("pick"), Some("green"))).unwrap();
        s.save(7, 1, &mark(2, Some("reject"), None)).unwrap();
        assert!(s.save(8, 0, &mark(1, None, None)).is_err(), "stale generation");

        let loaded = s.load(7).unwrap();
        let names: Vec<_> = fs::read_dir(&dir).unwrap().map(|e| e.unwrap().file_name().into_string().unwrap()).collect();
        assert_eq!(fs::read(&nef).unwrap(), b"raw", "RAW untouched");
        fs::remove_dir_all(&dir).unwrap();
        assert_eq!(loaded, vec![Some(mark(4, Some("pick"), Some("green"))), Some(mark(2, Some("reject"), None))]);
        assert_eq!(names.len(), 3, "a.JPG, b.NEF, b.xmp and no temp files: {names:?}");
    }

    /// Rating an edited TIFF must not touch the RAW of the same name.
    #[test]
    fn finished_picture_has_its_own_sidecar() {
        let dir = std::env::temp_dir().join(format!("bv-marks-tif-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let (nef, tif) = (dir.join("a.NEF"), dir.join("a.tif"));
        fs::write(&nef, b"raw").unwrap();
        fs::write(&tif, b"tif").unwrap();
        let s = Store::default();
        s.set_folder(1, vec![nef, tif.clone()], vec![None, None]);
        s.load(1).unwrap();
        s.save(1, 0, &mark(2, None, None)).unwrap();
        s.save(1, 1, &mark(5, None, None)).unwrap();
        let rating = |n: &str| bv_xmp::read(&fs::read_to_string(dir.join(n)).unwrap()).rating;
        assert_eq!((rating("a.xmp"), rating("a.tif.xmp")), (Some(2), Some(5)));
        assert_eq!(fs::read(&tif).unwrap(), b"tif", "picture untouched");
        fs::remove_dir_all(&dir).unwrap();
    }

    /// Real files from samples/xmp-test, copied to a temp dir first.
    #[test]
    fn real_files_round_trip() {
        let src = Path::new(env!("CARGO_MANIFEST_DIR")).join("../samples/xmp-test/superpicky");
        if !src.exists() {
            return;
        }
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../target/tmp/marks-real");
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        for f in ["_Z9W2539.NEF", "_Z9W2539.xmp"] {
            fs::copy(src.join(f), dir.join(f)).unwrap();
        }
        fs::copy(src.join("../lightroom/_Z9W1451.JPG"), dir.join("solo.JPG")).unwrap();
        let (nef, jpg) = (dir.join("_Z9W2539.NEF"), dir.join("solo.JPG"));
        let s = Store::default();
        s.set_folder(1, vec![nef.clone(), jpg.clone()], vec![Some(dir.join("_Z9W2539.xmp")), None]);
        let before = s.load(1).unwrap();
        assert_eq!(before[0].as_ref().and_then(|m| m.label.as_deref()), Some("blue"), "SuperPicky 蓝色");
        s.save(1, 0, &mark(5, Some("pick"), Some("blue"))).unwrap();
        s.save(1, 1, &mark(3, Some("reject"), Some("purple"))).unwrap();
        assert_eq!(
            s.load(1).unwrap(),
            vec![Some(mark(5, Some("pick"), Some("blue"))), Some(mark(3, Some("reject"), Some("purple")))]
        );
        eprintln!("outputs in {}", dir.display());
    }

    #[test]
    fn refresh_detects_external_change() {
        let dir = std::env::temp_dir().join(format!("bv-marks-ext-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let nef = dir.join("a.NEF");
        let xmp = dir.join("a.xmp");
        fs::write(&nef, b"raw").unwrap();
        let initial = bv_xmp::merge(None, &Update { rating: Some(2), pick: 0, label: None, orientation: None }).unwrap();
        fs::write(&xmp, &initial).unwrap();

        let s = Store::default();
        s.set_folder(1, vec![nef.clone()], vec![Some(xmp.clone())]);
        assert_eq!(s.load(1).unwrap(), vec![Some(mark(2, None, None))]);
        assert!(s.refresh_changed(1).is_empty());

        // Simulate external Lightroom edit: rating=4, pick=1, mtime +2s.
        let updated = bv_xmp::merge(Some(&initial), &Update { rating: Some(4), pick: 1, label: None, orientation: None }).unwrap();
        fs::write(&xmp, &updated).unwrap();
        let future = SystemTime::now() + std::time::Duration::from_secs(2);
        File::options().write(true).open(&xmp).unwrap().set_modified(future).unwrap();

        let changed = s.refresh_changed(1);
        assert_eq!(changed, vec![(0, mark(4, Some("pick"), None))]);
        // Second refresh without further external edits returns empty.
        assert!(s.refresh_changed(1).is_empty());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn refresh_ignores_own_write() {
        let dir = std::env::temp_dir().join(format!("bv-marks-own-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let nef = dir.join("a.NEF");
        let jpg = dir.join("b.JPG");
        fs::write(&nef, b"raw").unwrap();
        fs::write(&jpg, [0xFF, 0xD8, 0xFF, 0xE0, 0, 4, 0, 0, 0xFF, 0xDA, 0, 2, 1, 2, 0xFF, 0xD9]).unwrap();

        let s = Store::default();
        s.set_folder(2, vec![nef.clone(), jpg.clone()], vec![None, None]);
        assert_eq!(s.load(2).unwrap(), vec![None, None]);

        s.save(2, 0, &mark(3, Some("pick"), None)).unwrap();
        s.save(2, 1, &mark(5, None, Some("red"))).unwrap();
        assert!(s.refresh_changed(2).is_empty());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn refresh_handles_new_and_deleted_sidecar() {
        let dir = std::env::temp_dir().join(format!("bv-marks-newdel-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let nef = dir.join("a.NEF");
        let xmp = dir.join("a.xmp");
        fs::write(&nef, b"raw").unwrap();

        let s = Store::default();
        s.set_folder(3, vec![nef.clone()], vec![None]);
        assert_eq!(s.load(3).unwrap(), vec![None]);
        assert!(s.refresh_changed(3).is_empty());

        // External app creates a brand-new sidecar.
        let xml = bv_xmp::merge(None, &Update { rating: Some(5), pick: 1, label: Some("Green".into()), orientation: None }).unwrap();
        fs::write(&xmp, &xml).unwrap();
        assert_eq!(s.refresh_changed(3), vec![(0, mark(5, Some("pick"), Some("green")))]);
        assert!(s.refresh_changed(3).is_empty());

        // External app deletes the sidecar: the file is unrated again.
        fs::remove_file(&xmp).unwrap();
        assert_eq!(s.refresh_changed(3), vec![(0, empty_mark())]);
        assert!(s.refresh_changed(3).is_empty());
        let _ = fs::remove_dir_all(&dir);
    }
}
