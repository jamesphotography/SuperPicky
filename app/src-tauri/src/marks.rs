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

use std::fs::{self, File};
use std::io::{BufReader, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use bv_xmp::{Marks, Update};
use serde::{Deserialize, Serialize};

/// A JPEG larger than this is not rewritten (real ones are < 100 MB).
const MAX_JPEG: u64 = 512 << 20;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Mark {
    pub rating: u8,
    /// "pick" | "reject" | null
    pub flag: Option<String>,
    /// Colour id ("red", …) or null.
    pub label: Option<String>,
}

/// The current folder's sidecar paths, by entry index.
#[derive(Default)]
pub struct Store {
    folder: Mutex<Option<Folder>>,
    /// One write at a time: a read-merge-write must not interleave.
    write: Mutex<()>,
}

struct Folder {
    generation: u64,
    paths: Vec<PathBuf>,
    xmp: Vec<Option<PathBuf>>,
    orientations: Vec<Option<u16>>,
}

fn is_jpeg(p: &Path) -> bool {
    p.extension().is_some_and(|e| e.eq_ignore_ascii_case("jpg") || e.eq_ignore_ascii_case("jpeg"))
}

impl Store {
    pub fn set_folder(&self, generation: u64, paths: Vec<PathBuf>, xmp: Vec<Option<PathBuf>>) {
        let orientations = vec![None; paths.len()];
        *self.folder.lock().unwrap() = Some(Folder { generation, paths, xmp, orientations });
    }

    pub fn xmp_path(&self, generation: u64, idx: usize) -> Option<PathBuf> {
        let f = self.folder.lock().unwrap();
        let f = f.as_ref().filter(|f| f.generation == generation)?;
        f.xmp.get(idx)?.clone()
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
        std::thread::scope(|sc| {
            for (((ps, xs), slots), oslots) in paths
                .chunks(chunk)
                .zip(xmp.chunks(chunk))
                .zip(out.chunks_mut(chunk))
                .zip(oris.chunks_mut(chunk))
            {
                sc.spawn(move || {
                    for (((p, x), slot), oslot) in ps.iter().zip(xs).zip(slots).zip(oslots) {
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
        }
        Some(out)
    }

    /// Rotates one entry by `delta_cw` (+1 = 90° CW, -1 = 90° CCW), persisting `tiff:Orientation` in XMP.
    pub fn rotate(&self, generation: u64, index: usize, delta_cw: i8) -> Result<u16, String> {
        let (path, xmp, cur_override) = {
            let f = self.folder.lock().unwrap();
            let f = f.as_ref().filter(|f| f.generation == generation).ok_or("folder changed")?;
            (
                f.paths.get(index).cloned().ok_or("bad index")?,
                f.xmp.get(index).cloned().flatten(),
                f.orientations.get(index).copied().flatten(),
            )
        };
        let _w = self.write.lock().unwrap();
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
        } else {
            let sidecar = xmp.unwrap_or_else(|| path.with_extension("xmp"));
            save_sidecar_with_orientation(&sidecar, &mark, Some(next_ori)).map_err(err)?;
            let mut f = self.folder.lock().unwrap();
            if let Some(f) = f.as_mut().filter(|f| f.generation == generation) {
                if let Some(slot) = f.xmp.get_mut(index) {
                    *slot = Some(sidecar);
                }
                if let Some(oslot) = f.orientations.get_mut(index) {
                    *oslot = Some(next_ori);
                }
            }
            return Ok(next_ori);
        }
        let mut f = self.folder.lock().unwrap();
        if let Some(f) = f.as_mut().filter(|f| f.generation == generation)
            && let Some(oslot) = f.orientations.get_mut(index)
        {
            *oslot = Some(next_ori);
        }
        Ok(next_ori)
    }

    pub fn save(&self, generation: u64, index: usize, mark: &Mark) -> Result<(), String> {
        let (path, xmp) = {
            let f = self.folder.lock().unwrap();
            let f = f.as_ref().filter(|f| f.generation == generation).ok_or("folder changed")?;
            (f.paths.get(index).cloned().ok_or("bad index")?, f.xmp.get(index).cloned().flatten())
        };
        let _w = self.write.lock().unwrap();
        let err = |e: std::io::Error| format!("{}: {e}", path.display());
        if is_jpeg(&path) {
            return save_embedded(&path, mark).map_err(err);
        }
        let sidecar = xmp.unwrap_or_else(|| path.with_extension("xmp"));
        save_sidecar(&sidecar, mark).map_err(err)?;
        let mut f = self.folder.lock().unwrap();
        if let Some(f) = f.as_mut().filter(|f| f.generation == generation)
            && let Some(slot) = f.xmp.get_mut(index)
        {
            *slot = Some(sidecar);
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

fn to_update(mark: &Mark, existing: &Marks, orientation: Option<u16>) -> Update {
    let label = match mark.label.as_deref().and_then(bv_xmp::label_text) {
        Some(t) => Some(t.to_string()),
        None => existing.label.clone().filter(|l| bv_xmp::label_id(l).is_none()),
    };
    let pick = match mark.flag.as_deref() {
        Some("pick") => 1,
        Some("reject") => -1,
        _ => 0,
    };
    Update { rating: mark.rating.min(5), pick, label, orientation }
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
    let out = bv_xmp::merge(existing.as_deref(), &to_update(mark, &current, orientation)).map_err(other)?;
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
    let merged = bv_xmp::merge(packet.as_deref(), &to_update(mark, &current, orientation)).map_err(other)?;
    let out = bv_xmp::embed_in_jpeg(&data, &merged).map_err(other)?;
    replace(path, &out)
}

fn other(e: impl ToString) -> std::io::Error {
    std::io::Error::other(e.to_string())
}

/// Writes `bytes` to `path` atomically, keeping the old file's permissions.
fn replace(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::sync::atomic::{AtomicU64, Ordering};
    static SEQ: AtomicU64 = AtomicU64::new(0);
    let name = path.file_name().ok_or_else(|| other("no file name"))?.to_string_lossy();
    let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_nanos() as u64);
    let tmp = path.with_file_name(format!(
        ".{name}.{}-{nanos:x}-{}.birdsville-tmp",
        std::process::id(),
        SEQ.fetch_add(1, Ordering::Relaxed)
    ));
    // create_new (O_EXCL) never follows or truncates an existing entry,
    // including a symlink planted at this name.
    let mut f = fs::OpenOptions::new().write(true).create_new(true).open(&tmp)?;
    let result = (|| {
        f.write_all(bytes)?;
        f.sync_all()?;
        if let Ok(m) = fs::metadata(path) {
            fs::set_permissions(&tmp, m.permissions())?;
        }
        fs::rename(&tmp, path)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mark(rating: u8, flag: Option<&str>, label: Option<&str>) -> Mark {
        Mark { rating, flag: flag.map(String::from), label: label.map(String::from) }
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
        assert_eq!(to_update(&mark(1, None, None), &existing, None).label.as_deref(), Some("Second"));
        assert_eq!(to_update(&mark(1, None, Some("red")), &existing, None).label.as_deref(), Some("Red"));
        let chinese = Marks { label: Some("蓝色".into()), ..Default::default() };
        assert_eq!(to_update(&mark(1, None, None), &chinese, None).label, None, "a known colour can be cleared");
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
}
