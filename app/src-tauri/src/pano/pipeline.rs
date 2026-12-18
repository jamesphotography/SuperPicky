//! The stitching pipeline: inputs -> pto_gen -> cpfind -> cpclean -> autooptimiser ->
//! pano_modify -> nona -> enblend -> crop -> write. Port of PhotoPicky `stitch()` with the
//! non-goals dropped (see docs/superpowers/specs/2026-12-09-panorama-stitch-design.md).
//! No Tauri dependency: progress is a callback, cancel an atomic flag.

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::mpsc;
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::pano::process::{is_frame_outside_output, run_tool_env, ToolError};
use crate::pano::toolchain::Toolchain;
use crate::pano::{dng, frame_meta, image16, pto};

/// Error string returned by [`run`] when the user cancelled.
pub const CANCELLED: &str = "cancelled";

// ---------------------------------------------------------------- types

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Preset {
    LandscapeOrDrone,
    DjiSphere360,
    DjiTinyPlanet,
    MilkyWayAstro,
    Architecture,
}

/// Hugin projection numbers: Equirectangular 2, Cylindrical 1, Rectilinear 0, Stereographic 4.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Projection {
    Auto,
    Equirectangular,
    Cylindrical,
    Rectilinear,
    Stereographic,
}

impl Projection {
    /// Number for `pano_modify --projection=`; `Auto` has none.
    fn hugin_number(self) -> Option<u8> {
        match self {
            Projection::Auto => None,
            Projection::Equirectangular => Some(2),
            Projection::Cylindrical => Some(1),
            Projection::Rectilinear => Some(0),
            Projection::Stereographic => Some(4),
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Resolution {
    Fast4K,
    Balanced8K,
    Full,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum OutFormat {
    Dng,
    Tiff,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Options {
    pub preset: Preset,
    pub projection: Projection,
    pub resolution: Resolution,
    pub multi_row: bool,
    pub full_scale: bool,
    pub ignore_clouds: bool,
    pub photometric: bool,
    pub straighten: bool,
    pub auto_crop: bool,
    pub format: OutFormat,
}

impl Preset {
    /// PhotoPicky `ScenePreset.defaultOptions()`. The 360 presets use Equirectangular
    /// (PhotoPicky's sphere360 / tinyPlanet projections are not in scope here).
    pub fn default_options(self) -> Options {
        let base = Options {
            preset: self,
            projection: Projection::Auto,
            resolution: Resolution::Balanced8K,
            multi_row: true,
            full_scale: false,
            ignore_clouds: false,
            photometric: true,
            straighten: true,
            auto_crop: true,
            format: OutFormat::Dng,
        };
        match self {
            Preset::LandscapeOrDrone => Options { ignore_clouds: true, ..base },
            Preset::DjiSphere360 | Preset::DjiTinyPlanet => Options {
                projection: Projection::Equirectangular,
                auto_crop: false,
                ..base
            },
            Preset::MilkyWayAstro => Options {
                projection: Projection::Stereographic,
                full_scale: true,
                straighten: false,
                ..base
            },
            Preset::Architecture => Options {
                projection: Projection::Rectilinear,
                multi_row: false,
                ..base
            },
        }
    }
}

#[derive(Clone, Debug)]
pub struct Frame {
    pub path: PathBuf,
    /// Final EXIF orientation 1..=8, already resolved by the caller (XMP before camera).
    pub orientation: u16,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mode {
    Preview,
    Final,
}

#[derive(Clone, Debug, Serialize)]
pub struct Progress {
    /// i18n key suffix (`pano.stage.<stage>`): copy decode match clean optimize project
    /// remap blend crop write.
    pub stage: &'static str,
    pub fraction: f32,
    pub detail: Option<String>,
}

pub enum Outcome {
    /// `jpeg` is the uncropped stitch (long side <= 2000); `crop` = (x, y, w, h) of the
    /// suggested inscribed crop as fractions of that image.
    Preview { jpeg: Vec<u8>, layout: pto::Layout, crop: (f32, f32, f32, f32) },
    Saved { path: PathBuf },
}

// ---------------------------------------------------------------- pure helpers

/// First non-existing `<dir>/<stem>.<ext>`, `<stem>-2.<ext>`, `<stem>-3.<ext>` ...
/// After 9999 candidates it returns the last one (which exists); the caller's
/// create-new write then fails instead of overwriting.
pub fn unique_output_path(dir: &Path, stem: &str, ext: &str) -> PathBuf {
    let first = dir.join(format!("{stem}.{ext}"));
    if !first.exists() {
        return first;
    }
    let mut last = first;
    for n in 2..=9999u32 {
        last = dir.join(format!("{stem}-{n}.{ext}"));
        if !last.exists() {
            return last;
        }
    }
    last
}

/// PhotoPicky's Auto mapping (`stitch()` ~540-555), applied after layout detection.
/// An explicit projection wins. Sphere360/MultiRow -> Equirectangular.
pub fn resolve_projection(
    requested: Projection,
    layout: pto::Layout,
    yaw_span: f64,
    pitch_span: f64,
) -> Projection {
    if requested != Projection::Auto {
        return requested;
    }
    match layout {
        pto::Layout::Sphere360 | pto::Layout::MultiRow => Projection::Equirectangular,
        pto::Layout::Vertical if pitch_span <= 95.0 => Projection::Rectilinear,
        pto::Layout::Vertical => Projection::Equirectangular,
        pto::Layout::Horizontal if yaw_span <= 160.0 => Projection::Cylindrical,
        pto::Layout::Horizontal => Projection::Equirectangular,
    }
}

fn layout_name(l: pto::Layout) -> &'static str {
    match l {
        pto::Layout::Horizontal => "horizontal",
        pto::Layout::Vertical => "vertical",
        pto::Layout::MultiRow => "multi-row",
        pto::Layout::Sphere360 => "360",
    }
}

fn projection_name(p: Projection) -> &'static str {
    match p {
        Projection::Auto => "auto",
        Projection::Equirectangular => "equirectangular",
        Projection::Cylindrical => "cylindrical",
        Projection::Rectilinear => "rectilinear",
        Projection::Stereographic => "stereographic",
    }
}

fn is_360_preset(opts: &Options) -> bool {
    matches!(opts.preset, Preset::DjiSphere360 | Preset::DjiTinyPlanet)
        && opts.projection == Projection::Equirectangular
}

/// Longest side of the full-size decode (PhotoPicky `effectiveMaxSide`).
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn effective_max_side(res: Resolution, large_sphere: bool) -> Option<u32> {
    match (res, large_sphere) {
        (Resolution::Fast4K, true) => Some(1200),
        (Resolution::Fast4K, false) => Some(2400),
        (Resolution::Balanced8K, true) => Some(1800),
        (Resolution::Balanced8K, false) => Some(4096),
        (Resolution::Full, true) => Some(2600),
        (Resolution::Full, false) => None,
    }
}

/// DNG stays below Apple's 16384 px texture limit; TIFF does not go through RawCamera.
fn canvas_cap(mode: Mode, res: Resolution, format: OutFormat) -> u32 {
    if mode == Mode::Preview {
        return 3200;
    }
    match res {
        Resolution::Fast4K => 4096,
        Resolution::Balanced8K => 8192,
        Resolution::Full => match format {
            OutFormat::Dng => 16000,
            OutFormat::Tiff => 24000,
        },
    }
}

fn cores() -> usize {
    std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4)
}

fn os<I, S>(items: I) -> Vec<OsString>
where
    I: IntoIterator<Item = S>,
    S: Into<OsString>,
{
    items.into_iter().map(Into::into).collect()
}

fn tool_err(e: ToolError) -> String {
    match e {
        ToolError::Cancelled => CANCELLED.to_string(),
        other => other.to_string(),
    }
}

fn check_cancel(cancel: &AtomicBool) -> Result<(), String> {
    if cancel.load(Ordering::Relaxed) { Err(CANCELLED.to_string()) } else { Ok(()) }
}

fn emit(progress: &mut dyn FnMut(Progress), stage: &'static str, fraction: f32, detail: Option<String>) {
    progress(Progress { stage, fraction, detail });
}

/// Temp work directory, removed on every exit path.
struct WorkDir(PathBuf);

impl WorkDir {
    fn create() -> Result<Self, String> {
        let nanos = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
        let dir = std::env::temp_dir().join(format!("birdsville-pano-{}-{nanos}", std::process::id()));
        std::fs::create_dir_all(&dir).map_err(|e| format!("cannot create work dir: {e}"))?;
        Ok(WorkDir(dir))
    }
}

impl Drop for WorkDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// Environment for the Hugin tools (PhotoPicky `runProcess`): tool dir first on PATH,
/// the celeste data dir, and a sibling `lib` dir for self-contained installs.
fn tool_env(tc: &Toolchain) -> Vec<(OsString, OsString)> {
    let mut env = Vec::new();
    let mut dirs = vec![tc.bin_dir.clone()];
    if let Some(p) = std::env::var_os("PATH") {
        dirs.extend(std::env::split_paths(&p));
    }
    if let Ok(joined) = std::env::join_paths(dirs) {
        env.push((OsString::from("PATH"), joined));
    }
    if let Some(dir) = tc.celeste.as_deref().and_then(Path::parent) {
        env.push((OsString::from("HUGIN_DATA_DIR"), dir.as_os_str().to_owned()));
    }
    // Homebrew's lib dir is already known to its binaries; forcing it could shadow system libs.
    let standard = tc.bin_dir == Path::new("/opt/homebrew/bin") || tc.bin_dir == Path::new("/usr/local/bin");
    if !standard
        && let Some(lib) = tc.bin_dir.parent().map(|p| p.join("lib"))
        && lib.is_dir()
    {
        env.push((OsString::from("DYLD_LIBRARY_PATH"), lib.into_os_string()));
    }
    env
}

/// Runs `job(0..count)` on up to `workers` scoped threads, reporting completions through
/// `on_done` (called on the calling thread). Stops handing out work after the first error
/// or on cancel. Results are returned in index order.
fn parallel_map<T: Send>(
    count: usize,
    workers: usize,
    cancel: &AtomicBool,
    job: &(dyn Fn(usize) -> Result<T, String> + Sync),
    mut on_done: impl FnMut(usize),
) -> Result<Vec<T>, String> {
    let next = AtomicUsize::new(0);
    let abort = AtomicBool::new(false);
    let (tx, rx) = mpsc::channel::<(usize, Result<T, String>)>();
    let mut results: Vec<Option<T>> = (0..count).map(|_| None).collect();
    let mut first_err: Option<String> = None;
    let mut done = 0usize;
    std::thread::scope(|s| {
        let (next, abort) = (&next, &abort);
        for _ in 0..workers.clamp(1, count.max(1)) {
            let tx = tx.clone();
            s.spawn(move || {
                loop {
                    if abort.load(Ordering::Relaxed) || cancel.load(Ordering::Relaxed) {
                        break;
                    }
                    let i = next.fetch_add(1, Ordering::Relaxed);
                    if i >= count {
                        break;
                    }
                    let r = job(i);
                    if r.is_err() {
                        abort.store(true, Ordering::Relaxed);
                    }
                    if tx.send((i, r)).is_err() {
                        break;
                    }
                }
            });
        }
        drop(tx);
        for (i, r) in rx {
            match r {
                Ok(v) => {
                    results[i] = Some(v);
                    done += 1;
                    on_done(done);
                }
                Err(e) => {
                    // a real failure is more useful than the cancel it may have caused
                    if first_err.is_none() || first_err.as_deref() == Some(CANCELLED) {
                        first_err = Some(e);
                    }
                }
            }
        }
    });
    if let Some(e) = first_err {
        return Err(e);
    }
    check_cancel(cancel)?;
    results.into_iter().map(|r| r.ok_or_else(|| "worker produced no result".to_string())).collect()
}

fn read_text(path: &Path) -> Result<String, String> {
    let bytes = std::fs::read(path).map_err(|e| format!("cannot read {}: {e}", path.display()))?;
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

fn write_text(path: &Path, text: &str) -> Result<(), String> {
    std::fs::write(path, text).map_err(|e| format!("cannot write {}: {e}", path.display()))
}

// ---------------------------------------------------------------- inputs

fn preview_one(frame: &Frame, long: u32, out: &Path) -> Result<(), String> {
    let name = frame.path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let mut why = String::from("no embedded JPEG");
    if let Ok(raw) = bv_preview::RawFile::open(&frame.path) {
        let info = raw.info();
        if let Some(img) = info.smallest_at_least(long).or_else(|| info.largest()) {
            match raw
                .read(img)
                .map_err(|e| e.to_string())
                .and_then(|bytes| {
                    bv_preview::thumb::make_preview_oriented(&bytes, long, 90, frame.orientation)
                        .map_err(|e| e.to_string())
                })
                .and_then(|t| std::fs::write(out, t.jpeg).map_err(|e| e.to_string()))
            {
                Ok(()) => return Ok(()),
                Err(e) => why = e,
            }
        }
    }
    #[cfg(target_os = "macos")]
    {
        let img = crate::pano::rawdecode_mac::decode_raw_16(&frame.path, Some(long), true, frame.orientation)
            .map_err(|e| format!("{name}: {e} ({why})"))?;
        image16::write_jpeg_proxy(&img, long, out).map_err(|e| format!("{name}: {e}"))?;
        Ok(())
    }
    #[cfg(not(target_os = "macos"))]
    Err(format!("{name}: cannot read a preview image ({why})"))
}

fn prepare_preview(
    frames: &[Frame],
    work: &Path,
    cancel: &AtomicBool,
    progress: &mut dyn FnMut(Progress),
) -> Result<Vec<PathBuf>, String> {
    let n = frames.len();
    let long = if n >= 16 { 512 } else { 1600 };
    let out: Vec<PathBuf> = (0..n).map(|i| work.join(format!("frame_{i:03}.jpg"))).collect();
    parallel_map(n, 4, cancel, &|i| preview_one(&frames[i], long, &out[i]), |done| {
        emit(progress, "decode", 0.28 * done as f32 / n as f32, Some(format!("{done}/{n}")));
    })?;
    Ok(out)
}

#[cfg(target_os = "macos")]
struct FinalInputs {
    /// Local copy or the original, per frame (used for metadata too).
    sources: Vec<PathBuf>,
    /// Proxies handed to cpfind.
    proxies: Vec<PathBuf>,
    swaps: Vec<pto::ProxySwap>,
}

#[cfg(target_os = "macos")]
fn prepare_final(
    frames: &[Frame],
    opts: &Options,
    large_sphere: bool,
    work: &Path,
    cancel: &AtomicBool,
    progress: &mut dyn FnMut(Progress),
) -> Result<FinalInputs, String> {
    use crate::pano::rawdecode_mac::decode_raw_16;
    let n = frames.len();

    // 1a. originals on NAS / external volumes: copy sequentially to local disk first.
    let mut sources: Vec<PathBuf> = frames.iter().map(|f| f.path.clone()).collect();
    if sources.iter().any(|p| p.starts_with("/Volumes/")) {
        let raws = work.join("raws");
        std::fs::create_dir_all(&raws).map_err(|e| format!("cannot create {}: {e}", raws.display()))?;
        for (i, frame) in frames.iter().enumerate() {
            check_cancel(cancel)?;
            if !frame.path.starts_with("/Volumes/") {
                continue;
            }
            emit(progress, "copy", 0.12 * i as f32 / n as f32, Some(format!("{}/{n}", i + 1)));
            let ext = frame.path.extension().map(|e| e.to_string_lossy().into_owned()).unwrap_or_default();
            let local = raws.join(format!("src_{i:03}.{ext}"));
            // on failure keep the original path
            if std::fs::copy(&frame.path, &local).is_ok() {
                sources[i] = local;
            }
        }
    }

    // 1b. 16-bit full decode (boost off) + a boosted proxy for matching.
    let max_side = effective_max_side(opts.resolution, large_sphere);
    let proxy_long: u32 = if opts.full_scale { 1200 } else if n >= 16 { 512 } else { 800 };
    let tifs: Vec<PathBuf> = (0..n).map(|i| work.join(format!("frame_{i:03}.tif"))).collect();
    let proxies: Vec<PathBuf> = (0..n).map(|i| work.join(format!("proxy_{i:03}.jpg"))).collect();
    let workers = cores().div_ceil(2).clamp(2, 4);
    let dims = parallel_map(
        n,
        workers,
        cancel,
        &|i| {
            let name = frames[i].path.file_name().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
            let orient = frames[i].orientation;
            let (fw, fh) = {
                let img = decode_raw_16(&sources[i], max_side, false, orient)
                    .map_err(|e| format!("cannot decode {name}: {e}"))?;
                image16::write_tiff_rgb16(&img, &tifs[i]).map_err(|e| format!("cannot write {name}: {e}"))?;
                (img.width, img.height)
            };
            let proxy = decode_raw_16(&sources[i], Some(proxy_long), true, orient)
                .map_err(|e| format!("cannot decode {name}: {e}"))?;
            let (pw, _ph) = image16::write_jpeg_proxy(&proxy, proxy_long, &proxies[i])
                .map_err(|e| format!("cannot write {name}: {e}"))?;
            Ok((fw, fh, pw))
        },
        |done| emit(progress, "decode", 0.12 + 0.16 * done as f32 / n as f32, Some(format!("{done}/{n}"))),
    )?;
    let swaps = dims
        .iter()
        .zip(&tifs)
        .map(|(&(fw, fh, pw), tif)| pto::ProxySwap {
            path: tif.to_string_lossy().into_owned(),
            full_w: fw,
            full_h: fh,
            proxy_w: pw,
        })
        .collect();
    Ok(FinalInputs { sources, proxies, swaps })
}

// ---------------------------------------------------------------- output

/// Moves the finished file next to the reference frame without ever overwriting:
/// a hard link (fails if the name is taken), else a `create_new` copy (other volume).
fn move_into_place(tmp: &Path, dir: &Path, stem: &str, ext: &str) -> Result<PathBuf, String> {
    for _ in 0..16 {
        let dest = unique_output_path(dir, stem, ext);
        match std::fs::hard_link(tmp, &dest) {
            Ok(()) => return Ok(dest),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(_) => {}
        }
        let mut src = std::fs::File::open(tmp).map_err(|e| format!("cannot read result: {e}"))?;
        let mut out = match std::fs::OpenOptions::new().write(true).create_new(true).open(&dest) {
            Ok(f) => f,
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(format!("cannot create {}: {e}", dest.display())),
        };
        let copied = std::io::copy(&mut src, &mut out).and_then(|_| out.sync_all());
        if let Err(e) = copied {
            drop(out);
            let _ = std::fs::remove_file(&dest);
            return Err(format!("cannot write {}: {e}", dest.display()));
        }
        return Ok(dest);
    }
    Err(format!("no free output name for {stem}.{ext} in {}", dir.display()))
}

fn rgba_to_rgb(img: &image16::Rgba16) -> image16::Rgb16 {
    let mut data = Vec::with_capacity(img.data.len() / 4 * 3);
    for px in img.data.as_chunks::<4>().0 {
        data.extend_from_slice(&px[..3]);
    }
    image16::Rgb16 { width: img.width, height: img.height, data }
}

// ---------------------------------------------------------------- run

pub fn run(
    tc: &Toolchain,
    frames: &[Frame],
    opts: &Options,
    mode: Mode,
    cancel: &AtomicBool,
    progress: &mut dyn FnMut(Progress),
) -> Result<Outcome, String> {
    if frames.len() < 2 {
        return Err("panorama needs at least 2 frames".to_string());
    }
    #[cfg(not(target_os = "macos"))]
    if mode == Mode::Final {
        return Err("panorama export is only supported on macOS".to_string());
    }
    check_cancel(cancel)?;
    let work = WorkDir::create()?;
    run_in(&work.0, tc, frames, opts, mode, cancel, progress)
}

#[allow(clippy::too_many_arguments)]
fn run_in(
    work: &Path,
    tc: &Toolchain,
    frames: &[Frame],
    opts: &Options,
    mode: Mode,
    cancel: &AtomicBool,
    progress: &mut dyn FnMut(Progress),
) -> Result<Outcome, String> {
    let t0 = Instant::now();
    let preview = mode == Mode::Preview;
    let mut frames = frames.to_vec();
    frames.sort_by(|a, b| a.path.file_name().cmp(&b.path.file_name()).then_with(|| a.path.cmp(&b.path)));
    let n = frames.len();
    let ref_idx = n / 2;
    let ref_path = frames[ref_idx].path.clone();
    #[allow(unused_variables)]
    let large_sphere = n >= 16 || is_360_preset(opts);

    let env = tool_env(tc);
    let run_hugin = |name: &str, args: Vec<OsString>| -> Result<(), String> {
        run_tool_env(&tc.tool(name), &args, work, cancel, &env).map_err(tool_err)
    };
    let pto_path = work.join("project.pto");

    // 1. inputs
    let (sources, match_inputs, swaps): (Vec<PathBuf>, Vec<PathBuf>, Vec<pto::ProxySwap>) = if preview {
        let imgs = prepare_preview(&frames, work, cancel, progress)?;
        (frames.iter().map(|f| f.path.clone()).collect(), imgs, Vec::new())
    } else {
        #[cfg(target_os = "macos")]
        {
            let f = prepare_final(&frames, opts, large_sphere, work, cancel, progress)?;
            (f.sources, f.proxies, f.swaps)
        }
        #[cfg(not(target_os = "macos"))]
        unreachable!("rejected in run()")
    };
    check_cancel(cancel)?;

    // 2. pto_gen
    emit(progress, "match", 0.30, Some("pto_gen".into()));
    let metas: Vec<frame_meta::FrameMeta> = sources.iter().map(|p| frame_meta::read_frame_meta(p)).collect();
    let hfov = frame_meta::hfov_deg(&metas[ref_idx]);
    let mut args = os(["-f".to_string(), format!("{hfov:.1}"), "-o".to_string()]);
    args.push(pto_path.clone().into_os_string());
    args.extend(match_inputs.iter().map(|p| p.clone().into_os_string()));
    run_hugin("pto_gen", args)?;

    // 3. DJI gimbal poses
    let gimbals: Vec<Option<pto::Pose>> = metas.iter().map(|m| m.gimbal).collect();
    let valid = gimbals.iter().flatten().count();
    let prealigned = valid >= 2.max((n as f64 * 0.8) as usize);
    if prealigned {
        let text = pto::inject_poses(&read_text(&pto_path)?, &gimbals);
        write_text(&pto_path, &text)?;
    }

    // 4. cpfind (retry without --celeste when it leaves no control points)
    let use_celeste = opts.ignore_clouds && tc.celeste.is_some();
    let cpfind_args = |celeste: bool| -> Vec<OsString> {
        let mut a: Vec<OsString> = Vec::new();
        if prealigned {
            a.push("--prealigned".into());
        } else if opts.multi_row {
            a.push("--multirow".into());
        }
        if opts.full_scale {
            a.push("--fullscale".into());
        }
        if celeste {
            a.push("--celeste".into());
        }
        a.push("-o".into());
        a.push(pto_path.clone().into_os_string());
        a.push(pto_path.clone().into_os_string());
        a
    };
    let detail = if prealigned { "gimbal" } else if opts.multi_row { "multirow" } else { "pairs" };
    emit(progress, "match", 0.40, Some(detail.into()));
    run_hugin("cpfind", cpfind_args(use_celeste))?;
    if use_celeste && !pto::has_control_points(&read_text(&pto_path)?) {
        emit(progress, "match", 0.46, Some("retry without celeste".into()));
        run_hugin("cpfind", cpfind_args(false))?;
    }
    check_cancel(cancel)?;
    if !prealigned && !pto::has_control_points(&read_text(&pto_path)?) {
        return Err("no matching features found: the frames do not overlap enough".to_string());
    }

    // 5. cpclean
    emit(progress, "clean", 0.55, None);
    run_hugin("cpclean", os(["-o".into(), pto_path.clone().into_os_string(), pto_path.clone().into_os_string()]))?;

    // 6. autooptimiser (never -l; -m only for a final of fewer than 16 frames)
    emit(progress, "optimize", 0.62, None);
    let mut opt_args = os(["-a", "-s"]);
    if opts.photometric && !preview && n < 16 {
        opt_args.push("-m".into());
    }
    opt_args.extend(os(["-o".into(), pto_path.clone().into_os_string(), pto_path.clone().into_os_string()]));
    run_hugin("autooptimiser", opt_args)?;
    if prealigned {
        let (text, _restored) = pto::restore_unreliable_gimbal_frames(&read_text(&pto_path)?, &gimbals, 3.0, 4.0);
        write_text(&pto_path, &text)?;
    }
    check_cancel(cancel)?;

    // 7. layout + projection
    let text = read_text(&pto_path)?;
    let (layout, yaw_span, pitch_span) = pto::detect_layout(&text);
    let mut projection = resolve_projection(opts.projection, layout, yaw_span, pitch_span);
    let sphere_family =
        (layout == pto::Layout::Sphere360 && opts.projection == Projection::Auto) || is_360_preset(opts);
    if sphere_family {
        projection = Projection::Equirectangular;
    }

    // 8. proxies -> full-size images
    if !preview {
        write_text(&pto_path, &pto::upgrade_from_proxies(&text, &swaps))?;
    }

    // 9. pano_modify
    emit(progress, "project", 0.70, Some(format!("{} ({})", layout_name(layout), projection_name(projection))));
    // A vertical set (e.g. a DJI vertical pano tilting from -30 deg to straight down) must be
    // turned so its mean direction faces the output centre first: `--center` only moves yaw,
    // and a rectilinear view still aimed at the horizon stretches frames near the nadir into
    // streaks (canvas in the 100 000s of px). Yaw is zeroed first so the pitch turn is about
    // the frames' own horizontal axis.
    if !sphere_family && layout == pto::Layout::Vertical
        && let Some((yaw, pitch)) = pto::mean_direction(&read_text(&pto_path)?)
    {
        for rot in [format!("--rotate={:.4},0,0", -yaw), format!("--rotate=0,{:.4},0", -pitch)] {
            run_hugin("pano_modify", os([rot, "-o".to_string(), pto_path.to_string_lossy().into_owned(), pto_path.to_string_lossy().into_owned()]))?;
        }
    }
    let mut mod_args: Vec<OsString>;
    let use_360_wrap = if sphere_family {
        let w: u32 = if preview {
            2000
        } else {
            match opts.resolution {
                Resolution::Fast4K => 4096,
                Resolution::Balanced8K => 8192,
                Resolution::Full => 12000,
            }
        };
        mod_args = os(["--projection=2".to_string(), "--fov=360x180".to_string(), format!("--canvas={w}x{}", w / 2)]);
        if opts.straighten {
            mod_args.push("--straighten".into());
        }
        true
    } else {
        let num = projection.hugin_number().unwrap_or(2);
        mod_args = os([format!("--projection={num}"), "--center".to_string(), "--fov=AUTO".to_string(), "--canvas=AUTO".to_string()]);
        if opts.straighten && layout != pto::Layout::Vertical {
            mod_args.push("--straighten".into());
        }
        yaw_span > 320.0
    };
    mod_args.extend(os(["-o".into(), pto_path.clone().into_os_string(), pto_path.clone().into_os_string()]));
    run_hugin("pano_modify", mod_args)?;

    let mut text = read_text(&pto_path)?;
    let cap = canvas_cap(mode, opts.resolution, opts.format);
    if let Some((clamped, from, to)) = pto::clamp_canvas(&text, cap) {
        text = clamped;
        write_text(&pto_path, &text)?;
        emit(progress, "project", 0.76, Some(format!("canvas {from}px -> {to}px")));
    }
    let canvas_pixels = pto::canvas_size(&text).map(|(w, h)| w as u64 * h as u64).unwrap_or(0);
    check_cancel(cancel)?;

    // 10. nona, one process per frame
    emit(progress, "remap", 0.78, None);
    let prefix = work.join("remapped");
    let workers = (cores() / 2).clamp(1, 6).max(2).min(n);
    parallel_map(
        n,
        workers,
        cancel,
        &|i| {
            let args = os([
                "-i".to_string(),
                i.to_string(),
                "-m".to_string(),
                "TIFF_m".to_string(),
                "-z".to_string(),
                "NONE".to_string(),
                "-o".to_string(),
                prefix.to_string_lossy().into_owned(),
                pto_path.to_string_lossy().into_owned(),
            ]);
            match run_tool_env(&tc.tool("nona"), &args, work, cancel, &env) {
                Ok(()) => Ok(()),
                // the frame lies entirely outside the output (e.g. behind the camera): skip it
                Err(ToolError::Failed { stderr_tail, .. }) if is_frame_outside_output(&stderr_tail) => Ok(()),
                Err(e) => Err(tool_err(e)),
            }
        },
        |done| emit(progress, "remap", 0.78 + 0.05 * done as f32 / n as f32, Some(format!("{done}/{n}"))),
    )?;
    let mut remapped: Vec<PathBuf> = std::fs::read_dir(work)
        .map_err(|e| e.to_string())?
        .filter_map(|e| e.ok().map(|e| e.path()))
        .filter(|p| {
            let name = p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
            name.starts_with("remapped") && name.to_lowercase().ends_with(".tif")
        })
        .collect();
    remapped.sort();
    if remapped.is_empty() {
        return Err("no stitched output: the frames may not overlap enough".to_string());
    }

    // 11. enblend
    emit(progress, "blend", 0.86, Some(format!("{} tiles", remapped.len())));
    let stitched = work.join("stitched.tif");
    let mut blend_args = os(["--compression=none"]);
    if use_360_wrap {
        blend_args.push("-w".into());
    }
    if preview || n >= 8 || canvas_pixels > 40_000_000 || opts.resolution == Resolution::Fast4K {
        blend_args.extend(os(["--primary-seam-generator=nearest-feature-transform", "--no-optimize"]));
    }
    blend_args.push("-o".into());
    blend_args.push(stitched.clone().into_os_string());
    blend_args.extend(remapped.iter().map(|p| p.clone().into_os_string()));
    run_hugin("enblend", blend_args)?;
    for p in &remapped {
        let _ = std::fs::remove_file(p);
    }
    check_cancel(cancel)?;

    // 12. crop
    emit(progress, "crop", 0.94, None);
    let img = image16::read_tiff_rgba16(&stitched, 400_000_000).map_err(|e| format!("cannot read stitched image: {e}"))?;
    let _ = std::fs::remove_file(&stitched);
    let rect = image16::inscribed_crop(&img);

    if preview {
        let jpeg = image16::rgba16_to_jpeg(&img, 2000, 85).map_err(|e| format!("cannot encode preview: {e}"))?;
        let (w, h) = (img.width.max(1) as f32, img.height.max(1) as f32);
        let crop = (rect.0 as f32 / w, rect.1 as f32 / h, rect.2 as f32 / w, rect.3 as f32 / h);
        emit(progress, "write", 1.0, None);
        return Ok(Outcome::Preview { jpeg, layout, crop });
    }

    // 13. write
    let img = if opts.auto_crop { image16::crop(&img, rect) } else { img };
    emit(progress, "write", 0.97, None);
    let desc = format!(
        "Birdsville panorama | {n} frames | {} ({}) | {:.1}s",
        layout_name(layout),
        projection_name(projection),
        t0.elapsed().as_secs_f32()
    );
    let (ext, tmp) = match opts.format {
        OutFormat::Dng => ("dng", work.join("pano_out.dng")),
        OutFormat::Tiff => ("tif", work.join("pano_out.tif")),
    };
    match opts.format {
        OutFormat::Dng => {
            let ref_meta = bv_preview::RawFile::open(&ref_path).map(|r| r.info().meta.clone()).unwrap_or_default();
            dng::write_linear_dng(&img, &dng::dng_meta_from(&ref_meta, "Birdsville", &desc), &tmp)
        }
        OutFormat::Tiff => image16::write_tiff_rgb16(&rgba_to_rgb(&img), &tmp),
    }
    .map_err(|e| format!("cannot write result: {e}"))?;
    check_cancel(cancel)?;
    let dir = ref_path.parent().unwrap_or_else(|| Path::new("."));
    let stem = ref_path.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_else(|| "pano".into());
    let path = move_into_place(&tmp, dir, &format!("{stem}-Pano"), ext)?;
    emit(progress, "write", 1.0, None);
    Ok(Outcome::Saved { path })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("bv-pipe-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn unique_output_path_never_overwrites() {
        let d = scratch("unique");
        assert_eq!(unique_output_path(&d, "X-Pano", "dng"), d.join("X-Pano.dng"));
        std::fs::write(d.join("X-Pano.dng"), b"a").unwrap();
        assert_eq!(unique_output_path(&d, "X-Pano", "dng"), d.join("X-Pano-2.dng"));
        std::fs::write(d.join("X-Pano-2.dng"), b"a").unwrap();
        assert_eq!(unique_output_path(&d, "X-Pano", "dng"), d.join("X-Pano-3.dng"));
        // other extension is independent
        assert_eq!(unique_output_path(&d, "X-Pano", "tif"), d.join("X-Pano.tif"));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn auto_projection_mapping() {
        use pto::Layout::*;
        use Projection::*;
        assert_eq!(resolve_projection(Auto, Horizontal, 100.0, 5.0), Cylindrical);
        assert_eq!(resolve_projection(Auto, Horizontal, 200.0, 5.0), Equirectangular);
        assert_eq!(resolve_projection(Auto, Vertical, 5.0, 80.0), Rectilinear);
        assert_eq!(resolve_projection(Auto, Vertical, 5.0, 120.0), Equirectangular);
        assert_eq!(resolve_projection(Auto, MultiRow, 90.0, 60.0), Equirectangular);
        assert_eq!(resolve_projection(Auto, Sphere360, 300.0, 90.0), Equirectangular);
        assert_eq!(resolve_projection(Stereographic, Horizontal, 100.0, 5.0), Stereographic);
    }

    #[test]
    fn preset_defaults_match_photopicky() {
        let o = Preset::LandscapeOrDrone.default_options();
        assert_eq!(o.projection, Projection::Auto);
        assert_eq!(o.resolution, Resolution::Balanced8K);
        assert_eq!(o.format, OutFormat::Dng);
        assert!(o.multi_row && !o.full_scale && o.ignore_clouds && o.straighten && o.auto_crop && o.photometric);

        for p in [Preset::DjiSphere360, Preset::DjiTinyPlanet] {
            let o = p.default_options();
            assert_eq!(o.preset, p);
            assert_eq!(o.projection, Projection::Equirectangular);
            assert!(o.multi_row && !o.full_scale && !o.ignore_clouds && o.straighten && !o.auto_crop && o.photometric);
        }

        let o = Preset::MilkyWayAstro.default_options();
        assert_eq!(o.projection, Projection::Stereographic);
        assert!(o.multi_row && o.full_scale && !o.ignore_clouds && !o.straighten && o.auto_crop && o.photometric);

        let o = Preset::Architecture.default_options();
        assert_eq!(o.projection, Projection::Rectilinear);
        assert!(!o.multi_row && !o.full_scale && !o.ignore_clouds && o.straighten && o.auto_crop && o.photometric);
    }

    #[test]
    fn options_round_trip_camel_case() {
        let o = Preset::MilkyWayAstro.default_options();
        let json = serde_json::to_string(&o).unwrap();
        assert!(json.contains("\"multiRow\":true") && json.contains("\"milkyWayAstro\""), "{json}");
        let back: Options = serde_json::from_str(&json).unwrap();
        assert_eq!(back, o);
    }

    /// Copies the committed fixtures to a scratch dir: the pipeline never writes next to them.
    fn fixture_frames(name: &str) -> (PathBuf, Vec<Frame>) {
        let dir = scratch(name);
        let src = Path::new(env!("CARGO_MANIFEST_DIR")).join("src/pano/testdata");
        let frames = (1..=3)
            .map(|i| {
                let dst = dir.join(format!("pano_{i}.jpg"));
                std::fs::copy(src.join(format!("pano_{i}.jpg")), &dst).unwrap();
                Frame { path: dst, orientation: 1 }
            })
            .collect();
        (dir, frames)
    }

    #[test]
    #[ignore = "needs Hugin"]
    fn stitch_three_jpegs_preview() {
        let Ok(tc) = crate::pano::toolchain::locate(None) else {
            eprintln!("skipped: no Hugin toolchain");
            return;
        };
        let (dir, frames) = fixture_frames("preview");
        let opts = Preset::LandscapeOrDrone.default_options();
        let cancel = AtomicBool::new(false);
        let t = Instant::now();
        let mut stages = Vec::new();
        let out = run(&tc, &frames, &opts, Mode::Preview, &cancel, &mut |p| stages.push((p.stage, p.fraction)))
            .expect("preview stitch");
        eprintln!("preview took {:?}, stages {:?}", t.elapsed(), stages);
        match out {
            Outcome::Preview { jpeg, layout, crop } => {
                eprintln!("layout {layout:?}, crop {crop:?}, jpeg {} bytes", jpeg.len());
                assert_eq!(layout, pto::Layout::Horizontal);
                assert!(jpeg.len() > 1000 && jpeg.starts_with(&[0xFF, 0xD8]));
                assert!(crop.2 > 0.0 && crop.3 > 0.0 && crop.0 + crop.2 <= 1.001 && crop.1 + crop.3 <= 1.001);
            }
            Outcome::Saved { .. } => panic!("expected a preview"),
        }
        // nothing but the three inputs next to them
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 3);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(target_os = "macos")]
    #[test]
    #[ignore = "needs Hugin"]
    fn stitch_three_jpegs_final() {
        let Ok(tc) = crate::pano::toolchain::locate(None) else {
            eprintln!("skipped: no Hugin toolchain");
            return;
        };
        let (dir, frames) = fixture_frames("final");
        let opts = Options { format: OutFormat::Tiff, resolution: Resolution::Fast4K, ..Preset::LandscapeOrDrone.default_options() };
        let cancel = AtomicBool::new(false);
        for expected in ["pano_2-Pano.tif", "pano_2-Pano-2.tif"] {
            let t = Instant::now();
            let out = run(&tc, &frames, &opts, Mode::Final, &cancel, &mut |_| {}).expect("final stitch");
            eprintln!("final took {:?}", t.elapsed());
            let Outcome::Saved { path } = out else { panic!("expected Saved") };
            assert_eq!(path, dir.join(expected));
            assert!(std::fs::metadata(&path).unwrap().len() > 10_000);
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn pure_helpers() {
        assert_eq!(effective_max_side(Resolution::Fast4K, false), Some(2400));
        assert_eq!(effective_max_side(Resolution::Balanced8K, true), Some(1800));
        assert_eq!(effective_max_side(Resolution::Full, false), None);
        assert_eq!(canvas_cap(Mode::Preview, Resolution::Full, OutFormat::Dng), 3200);
        assert_eq!(canvas_cap(Mode::Final, Resolution::Full, OutFormat::Dng), 16000);
        assert_eq!(canvas_cap(Mode::Final, Resolution::Full, OutFormat::Tiff), 24000);
        assert_eq!(canvas_cap(Mode::Final, Resolution::Fast4K, OutFormat::Tiff), 4096);
    }

    #[test]
    fn move_into_place_never_overwrites() {
        let d = scratch("move");
        let tmp = d.join("t.bin");
        std::fs::write(&tmp, b"new").unwrap();
        std::fs::write(d.join("a-Pano.tif"), b"old").unwrap();
        let p = move_into_place(&tmp, &d, "a-Pano", "tif").unwrap();
        assert_eq!(p, d.join("a-Pano-2.tif"));
        assert_eq!(std::fs::read(d.join("a-Pano.tif")).unwrap(), b"old");
        assert_eq!(std::fs::read(&p).unwrap(), b"new");
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn parallel_map_stops_on_error_and_cancel() {
        let cancel = AtomicBool::new(false);
        let r = parallel_map(10, 3, &cancel, &|i| if i == 4 { Err("bad".to_string()) } else { Ok(i) }, |_| {});
        assert_eq!(r.unwrap_err(), "bad");
        let ok = parallel_map(5, 2, &cancel, &|i| Ok(i * 2), |_| {}).unwrap();
        assert_eq!(ok, vec![0, 2, 4, 6, 8]);
        cancel.store(true, Ordering::Relaxed);
        assert_eq!(parallel_map(5, 2, &cancel, &|i| Ok(i), |_| {}).unwrap_err(), CANCELLED);
    }
}
