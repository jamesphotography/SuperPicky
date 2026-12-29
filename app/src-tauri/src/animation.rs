//! 连拍动图：把网格序号换成文件路径，转给常驻引擎。看图版不编译。
//! Burst animations: grid indices become file paths and go to the resident engine.
//! Not built into the viewer edition.

use std::collections::HashMap;
use std::fs;
use std::io::BufWriter;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use tauri::{AppHandle, Emitter, State};

use crate::engine_worker::EngineWorker;
use crate::focus::{FocusBox, FocusStore};
use crate::focus_draw::{draw_focus_rgba, map_box_rect};
use crate::marks::Store;
use crate::quick_export::{DecodedStamp, WatermarkStamp, apply_watermark_rgba};
use crate::superpicky_run::{engine_supports, resolve_config};
use crate::thumbs::Thumbs;

static OVERLAY_SEQ: AtomicU64 = AtomicU64::new(1);
/// 叠加层准备阶段与发引擎前的取消标志 / Cancellation flag for overlay preparation and pre-dispatch.
static ANIMATION_CANCEL: AtomicBool = AtomicBool::new(false);

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnimationRequest {
    pub generation: u64,
    /// 按播放顺序 / in playback order.
    pub indices: Vec<u32>,
    /// 手动点的眼：序号 → 归一化坐标 / clicked eyes by index, normalised.
    #[serde(default)]
    pub edits: HashMap<u32, [f64; 2]>,
    #[serde(default)]
    pub removed: Vec<u32>,
    pub aspect: String,
    /// 裁剪短边 = 鸟长边 × framing / short side of the crop in bird lengths.
    pub framing: f64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenderOptions {
    pub long_edge: u32,
    pub fps: u32,
    /// 输出格式 `"gif"` 或 `"mp4"`（省略时默认 `"gif"`）/ Output format `"gif"` or `"mp4"`.
    #[serde(default)]
    pub format: Option<String>,
    /// 可选预渲染水印（第一帧元数据渲染，全段共用）/ Optional pre-rendered watermark shared across all frames.
    #[serde(default)]
    pub watermark: Option<WatermarkStamp>,
    /// 是否叠加相机对焦框 / Whether to burn camera focus boxes into each frame.
    #[serde(default)]
    pub focus_box: bool,
    /// 每帧裁剪框（归一化，来自 `animation_analyze`）/ Per-frame normalized crop rects from `animation_analyze`.
    #[serde(default)]
    pub rects: HashMap<u32, [f64; 4]>,
    /// 原图旋正后的像素尺寸 `[width, height]` / Oriented source photo dimensions `[width, height]`.
    #[serde(default)]
    pub photo_size: Option<[u32; 2]>,
}

#[derive(Debug, Clone, Serialize)]
struct Progress {
    done: u64,
    total: u64,
}

/// 引擎请求；`paths` 与 `req.indices` 一一对应 / the engine request; `paths` match `req.indices`.
fn engine_request(cmd: &str, req: &AnimationRequest, paths: &[PathBuf]) -> Value {
    let text = |p: &Path| p.to_string_lossy().into_owned();
    let path_of: HashMap<u32, String> =
        req.indices.iter().copied().zip(paths.iter().map(|p| text(p))).collect();
    let edits: Map<String, Value> =
        req.edits.iter().filter_map(|(i, eye)| Some((path_of.get(i)?.clone(), json!(eye)))).collect();
    let removed: Vec<&String> = req.removed.iter().filter_map(|i| path_of.get(i)).collect();
    json!({
        "cmd": cmd,
        "paths": paths.iter().map(|p| text(p)).collect::<Vec<_>>(),
        "edits": edits,
        "removed": removed,
        "aspect": req.aspect,
        "framing": req.framing,
    })
}

/// 软件里看到的方向与文件自身方向不同的照片 `{路径: [文件方向, 显示方向]}`，引擎据此换算。
/// Photos shown differently from their file's own orientation, `{path: [file, shown]}`, so the
/// engine analyses and writes what the user sees.
fn orientation_table(
    paths: &[PathBuf],
    shown: &[Option<u16>],
    file_orientation: impl Fn(&Path) -> Option<u16>,
) -> Map<String, Value> {
    paths
        .iter()
        .zip(shown)
        .filter_map(|(path, shown)| {
            let shown = (*shown).filter(|o| (1..=8).contains(o))?;
            let own = file_orientation(path).filter(|o| (1..=8).contains(o)).unwrap_or(1);
            (own != shown).then(|| (path.to_string_lossy().into_owned(), json!([own, shown])))
        })
        .collect()
}

/// 读出文件自身的方向（与预览用的是同一个值）/ the file's own orientation, the one previews use.
fn file_orientation(path: &Path) -> Option<u16> {
    bv_preview::RawFile::open(path).ok()?.info().orientation
}

/// 给请求补上旋转过的照片的方向；要打开文件，须在阻塞线程里调用。
/// Adds the orientations of rotated photos to a request; opens files, so call off the async runtime.
fn add_orientations(request: &mut Value, store: &Store, req: &AnimationRequest, paths: &[PathBuf]) {
    let shown: Vec<_> = req.indices.iter().map(|i| store.orientation(req.generation, *i as usize)).collect();
    let table = orientation_table(paths, &shown, file_orientation);
    if !table.is_empty() {
        request["orientations"] = Value::Object(table);
    }
}

fn paths_of(store: &Store, req: &AnimationRequest) -> Result<Vec<PathBuf>, String> {
    let snap = store.entries_snapshot(req.generation, &req.indices)?;
    if snap.len() != req.indices.len() {
        return Err("bad_request".into());
    }
    Ok(snap.into_iter().map(|(_, path, _)| path).collect())
}

async fn run(
    app: AppHandle,
    worker: Arc<EngineWorker>,
    request: Value,
    export: bool,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let cfg = resolve_config(None);
        // 只有导出能取消；分析不看这个标志，免得沿用上次导出留下的取消
        // Only an export can be cancelled; analysis ignores the flag a past export may have left set
        let cancelled = || export && ANIMATION_CANCEL.load(Ordering::SeqCst);
        let reply = worker.animate(&cfg, request, cancelled, |done, total| {
            let _ = app.emit("animation-progress", Progress { done, total });
        })?;
        if reply["ok"].as_bool() == Some(true) {
            Ok(reply)
        } else {
            Err(reply["error"].as_str().unwrap_or("failed").to_string())
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 引擎是否支持动图 / whether the engine offers animations.
#[tauri::command]
pub(crate) async fn animation_available() -> bool {
    tauri::async_runtime::spawn_blocking(|| engine_supports(&resolve_config(None), "animate"))
        .await
        .unwrap_or(false)
}

/// 引擎是否支持 MP4 动图 / whether the engine offers MP4 animations.
#[tauri::command]
pub(crate) async fn animation_mp4_available() -> bool {
    tauri::async_runtime::spawn_blocking(|| engine_supports(&resolve_config(None), "animate-mp4"))
        .await
        .unwrap_or(false)
}

#[tauri::command]
pub(crate) async fn animation_analyze(
    req: AnimationRequest,
    app: AppHandle,
    store: State<'_, Arc<Store>>,
    worker: State<'_, Arc<EngineWorker>>,
) -> Result<Value, String> {
    let paths = paths_of(&store, &req)?;
    let store = Arc::clone(&store);
    let request = tauri::async_runtime::spawn_blocking(move || {
        let mut request = engine_request("animate_analyze", &req, &paths);
        add_orientations(&mut request, &store, &req, &paths);
        request
    })
    .await
    .map_err(|e| e.to_string())?;
    run(app, Arc::clone(&worker), request, false).await.map(|mut r| r["result"].take())
}

/// 临时叠加层目录守卫：无论导出成功、失败还是取消，离开作用域自动删除。
/// RAII guard for temporary overlay PNGs: removes the directory on success, failure, or cancellation.
struct TempDirGuard(PathBuf);

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn write_rgba_png(path: &Path, width: u32, height: u32, rgba: &[u8]) -> Result<(), String> {
    let file = fs::File::create(path).map_err(|e| format!("create overlay png: {e}"))?;
    let mut encoder = png::Encoder::new(BufWriter::new(file), width, height);
    encoder.set_color(png::ColorType::Rgba);
    encoder.set_depth(png::BitDepth::Eight);
    let mut writer = encoder.write_header().map_err(|e| format!("overlay png header: {e}"))?;
    writer.write_image_data(rgba).map_err(|e| format!("overlay png data: {e}"))
}

/// 按引擎同一套公式计算输出像素尺寸（MP4 强制偶数宽高）/ Compute output pixel size matching the engine (even for MP4).
fn output_dimensions(photo_size: [u32; 2], rect: [f64; 4], long_edge: u32, even: bool) -> (u32, u32) {
    let long = f64::from(long_edge.clamp(64, 2160));
    let w = rect[2] * f64::from(photo_size[0]);
    let h = rect[3] * f64::from(photo_size[1]);
    let scale = long / w.max(h).max(1.0);
    let raw_w = (w * scale).round().max(1.0) as u32;
    let raw_h = (h * scale).round().max(1.0) as u32;
    if even {
        ((raw_w / 2 * 2).max(2), (raw_h / 2 * 2).max(2))
    } else {
        (raw_w, raw_h)
    }
}

/// 生成每帧透明 RGBA PNG 叠加层（对焦框在下、水印在上），支持中途取消与逐帧进度回调。
/// Generates transparent RGBA PNG overlays (focus boxes under watermark) with cancellation and per-frame progress.
fn build_overlays_with<F, C, P>(
    req: &AnimationRequest,
    options: &RenderOptions,
    paths: &[PathBuf],
    mut detect_focus: F,
    is_cancelled: C,
    mut on_progress: P,
) -> Result<(Option<TempDirGuard>, Map<String, Value>), String>
where
    F: FnMut(u32, &Path) -> Vec<FocusBox>,
    C: Fn() -> bool,
    P: FnMut(u64, u64),
{
    if is_cancelled() {
        return Err("cancelled".into());
    }
    if !options.focus_box && options.watermark.is_none() {
        return Ok((None, Map::new()));
    }
    let Some(photo_size) = options.photo_size.filter(|s| s[0] > 0 && s[1] > 0) else {
        return Ok((None, Map::new()));
    };
    let first_rect = req
        .indices
        .iter()
        .find_map(|idx| options.rects.get(idx).copied());
    let Some(first_rect) = first_rect else {
        return Ok((None, Map::new()));
    };
    let even = options.format.as_deref().is_some_and(|f| f.eq_ignore_ascii_case("mp4"));
    let (out_w, out_h) = output_dimensions(photo_size, first_rect, options.long_edge, even);
    let stamp = match options.watermark.as_ref() {
        Some(w) => Some(DecodedStamp::from_req(w)?),
        None => None,
    };

    let seq = OVERLAY_SEQ.fetch_add(1, Ordering::Relaxed);
    let dir = std::env::temp_dir().join(format!("sp-anim-ov-{}-{seq}", std::process::id()));
    fs::create_dir_all(&dir).map_err(|e| format!("create overlay temp dir: {e}"))?;
    let guard = TempDirGuard(dir.clone());
    let mut overlays = Map::new();

    // 仅水印、无对焦框：只生成 1 张透明 PNG，所有帧共用 / Watermark only: one shared PNG for every frame.
    if !options.focus_box {
        if is_cancelled() {
            return Err("cancelled".into());
        }
        if let Some(st) = stamp.as_ref() {
            let mut rgba = vec![0u8; out_w as usize * out_h as usize * 4];
            apply_watermark_rgba(&mut rgba, out_w, out_h, st);
            let wm_path = dir.join("watermark.png");
            write_rgba_png(&wm_path, out_w, out_h, &rgba)?;
            let wm_str = wm_path.to_string_lossy().into_owned();
            for (idx, path) in req.indices.iter().zip(paths.iter()) {
                if options.rects.contains_key(idx) {
                    overlays.insert(path.to_string_lossy().into_owned(), json!(wm_str));
                }
            }
        }
        return Ok((Some(guard), overlays));
    }

    // 含对焦框：逐帧画对焦框，再叠水印（水印在框之上），每帧检查取消并发进度
    // With focus boxes: per-frame boxes then watermark on top, checking cancel and emitting progress each frame
    let active_frames: Vec<(u32, &PathBuf, [f64; 4])> = req
        .indices
        .iter()
        .zip(paths.iter())
        .filter_map(|(idx, path)| options.rects.get(idx).copied().map(|r| (*idx, path, r)))
        .collect();
    let total = active_frames.len() as u64;
    for (n, (idx, path, rect)) in active_frames.into_iter().enumerate() {
        if is_cancelled() {
            return Err("cancelled".into());
        }
        let boxes = detect_focus(idx, path);
        if !boxes.is_empty() || stamp.is_some() {
            let mut rgba = vec![0u8; out_w as usize * out_h as usize * 4];
            if !boxes.is_empty() {
                let mapped: Vec<_> = boxes.iter().map(|b| map_box_rect(b, rect)).collect();
                draw_focus_rgba(&mut rgba, out_w, out_h, &mapped);
            }
            if let Some(st) = stamp.as_ref() {
                apply_watermark_rgba(&mut rgba, out_w, out_h, st);
            }
            let ov_path = dir.join(format!("frame_{idx}.png"));
            write_rgba_png(&ov_path, out_w, out_h, &rgba)?;
            overlays.insert(
                path.to_string_lossy().into_owned(),
                json!(ov_path.to_string_lossy().into_owned()),
            );
        }
        on_progress((n + 1) as u64, total);
    }

    if is_cancelled() {
        return Err("cancelled".into());
    }
    Ok((Some(guard), overlays))
}

fn build_overlays(
    req: &AnimationRequest,
    options: &RenderOptions,
    paths: &[PathBuf],
    thumbs: &Thumbs,
    focus: &FocusStore,
    on_progress: impl FnMut(u64, u64),
) -> Result<(Option<TempDirGuard>, Map<String, Value>), String> {
    build_overlays_with(
        req,
        options,
        paths,
        |idx, path| {
            let xmp_ori = thumbs.orientation(req.generation, idx);
            focus.detect(path, xmp_ori).map(|i| i.boxes).unwrap_or_default()
        },
        || ANIMATION_CANCEL.load(Ordering::SeqCst),
        on_progress,
    )
}

/// 写动图到快速导出的默认目录（首张照片旁的 Export）/ writes into quick export's default folder.
#[tauri::command]
pub(crate) async fn animation_render(
    req: AnimationRequest,
    options: RenderOptions,
    app: AppHandle,
    store: State<'_, Arc<Store>>,
    thumbs: State<'_, Arc<Thumbs>>,
    focus: State<'_, Arc<FocusStore>>,
    worker: State<'_, Arc<EngineWorker>>,
) -> Result<String, String> {
    ANIMATION_CANCEL.store(false, Ordering::SeqCst);
    let paths = paths_of(&store, &req)?;
    let out_dir = paths.first().and_then(|p| p.parent()).map(|p| p.join("Export"))
        .ok_or("bad_request")?;
    let mut request = engine_request("animate_render", &req, &paths);
    request["out_dir"] = json!(out_dir.to_string_lossy());
    request["long_edge"] = json!(options.long_edge);
    request["fps"] = json!(options.fps);
    if let Some(fmt) = options.format.as_deref() {
        request["format"] = json!(fmt);
    }

    let store = Arc::clone(&store);
    let (thumbs, focus, paths_for_ov) = (Arc::clone(&thumbs), Arc::clone(&focus), paths.clone());
    let req_for_ov = req.clone();
    let app_for_ov = app.clone();
    let (mut request, _guard, overlays) = tauri::async_runtime::spawn_blocking(move || {
        add_orientations(&mut request, &store, &req_for_ov, &paths_for_ov);
        let (guard, overlays) =
            build_overlays(&req_for_ov, &options, &paths_for_ov, &thumbs, &focus, |done, total| {
                let _ = app_for_ov.emit("animation-progress", Progress { done, total });
            })?;
        Ok::<_, String>((request, guard, overlays))
    })
    .await
    .map_err(|e| e.to_string())??;
    if ANIMATION_CANCEL.load(Ordering::SeqCst) {
        return Err("cancelled".into());
    }
    if !overlays.is_empty() {
        request["overlays"] = Value::Object(overlays);
    }

    let reply = run(app, Arc::clone(&worker), request, true).await?;
    Ok(reply["path"].as_str().unwrap_or_default().to_string())
}

#[tauri::command]
pub(crate) fn animation_cancel(worker: State<'_, Arc<EngineWorker>>) {
    ANIMATION_CANCEL.store(true, Ordering::SeqCst);
    worker.cancel_animate();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn indices_become_paths_in_order_with_edits_and_removals() {
        let req: AnimationRequest = serde_json::from_value(json!({
            "generation": 1, "indices": [7, 3], "edits": { "3": [0.25, 0.5] },
            "removed": [7, 99], "aspect": "4:5", "framing": 1.5
        }))
        .unwrap();
        let paths = [PathBuf::from("/照片/a.NEF"), PathBuf::from("/照片/b.NEF")];
        let out = engine_request("animate_analyze", &req, &paths);
        assert_eq!(out["paths"], json!(["/照片/a.NEF", "/照片/b.NEF"]));
        assert_eq!(out["edits"], json!({ "/照片/b.NEF": [0.25, 0.5] }));
        assert_eq!(out["removed"], json!(["/照片/a.NEF"]));
        assert_eq!(out["aspect"], "4:5");
        assert_eq!(out["framing"], 1.5);
    }

    #[test]
    fn orientations_list_only_photos_shown_differently_from_their_file() {
        let paths = [PathBuf::from("/照片/a.NEF"), PathBuf::from("/照片/b.NEF"), PathBuf::from("/照片/c.NEF"), PathBuf::from("/照片/d.NEF")];
        // a 旋转过，b 边车与文件一致，c 没有边车，d 文件没记方向 / rotated, same, untouched, unrecorded
        let shown = [Some(6), Some(8), None, Some(3)];
        let table = orientation_table(&paths, &shown, |p| {
            (!p.ends_with("d.NEF")).then_some(if p.ends_with("b.NEF") { 8 } else { 1 })
        });
        assert_eq!(Value::Object(table), json!({ "/照片/a.NEF": [1, 6], "/照片/d.NEF": [1, 3] }));
    }

    #[test]
    fn output_dimensions_matches_engine_rounding() {
        assert_eq!(output_dimensions([1000, 1000], [0.0, 0.0, 0.4, 0.5], 1080, false), (864, 1080));
        assert_eq!(output_dimensions([6000, 4000], [0.1, 0.1, 0.5, 0.5], 720, false), (720, 480));
        assert_eq!(output_dimensions([1000, 1000], [0.0, 0.0, 0.4, 0.5], 251, true), (200, 250));
    }

    #[test]
    fn temp_dir_guard_cleans_up_on_drop() {
        let dir = std::env::temp_dir().join(format!("sp-anim-guard-test-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("ov.png");
        write_rgba_png(&file, 2, 2, &[255, 0, 0, 255, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]).unwrap();
        assert!(file.is_file());
        {
            let _guard = TempDirGuard(dir.clone());
        }
        assert!(!dir.exists());
    }

    #[test]
    fn build_overlays_cancels_midway_and_emits_progress() {
        use std::sync::atomic::AtomicBool;
        use crate::focus::{BoxKind, FocusBox};

        let req: AnimationRequest = serde_json::from_value(json!({
            "generation": 1, "indices": [0, 1, 2], "aspect": "1:1", "framing": 1.15
        }))
        .unwrap();
        let mut rects = HashMap::new();
        for i in 0..3 {
            rects.insert(i, [0.1, 0.1, 0.5, 0.5]);
        }
        let options = RenderOptions {
            long_edge: 120,
            fps: 8,
            format: Some("gif".into()),
            watermark: None,
            focus_box: true,
            rects,
            photo_size: Some([1000, 1000]),
        };
        let paths = [PathBuf::from("/p/0.jpg"), PathBuf::from("/p/1.jpg"), PathBuf::from("/p/2.jpg")];
        let cancelled = AtomicBool::new(false);
        let mut progress: Vec<(u64, u64)> = Vec::new();
        let mut detect_calls = 0usize;
        let res = build_overlays_with(
            &req,
            &options,
            &paths,
            |_idx, _path| {
                detect_calls += 1;
                if detect_calls == 1 {
                    cancelled.store(true, Ordering::SeqCst);
                }
                vec![FocusBox { x: 0.35, y: 0.35, w: 0.1, h: 0.1, kind: BoxKind::Focus, focused: true }]
            },
            || cancelled.load(Ordering::SeqCst),
            |done, total| progress.push((done, total)),
        );
        assert_eq!(res.err().as_deref(), Some("cancelled"));
        assert_eq!(detect_calls, 1);
        assert_eq!(progress, vec![(1, 3)]);
    }

    #[test]
    fn build_overlays_reports_progress_for_all_frames() {
        use crate::focus::{BoxKind, FocusBox};

        let req: AnimationRequest = serde_json::from_value(json!({
            "generation": 1, "indices": [0, 1], "aspect": "1:1", "framing": 1.15
        }))
        .unwrap();
        let mut rects = HashMap::new();
        rects.insert(0, [0.1, 0.1, 0.5, 0.5]);
        rects.insert(1, [0.1, 0.1, 0.5, 0.5]);
        let options = RenderOptions {
            long_edge: 100,
            fps: 8,
            format: Some("gif".into()),
            watermark: None,
            focus_box: true,
            rects,
            photo_size: Some([1000, 1000]),
        };
        let paths = [PathBuf::from("/p/0.jpg"), PathBuf::from("/p/1.jpg")];
        let mut progress: Vec<(u64, u64)> = Vec::new();
        let (guard, overlays) = build_overlays_with(
            &req,
            &options,
            &paths,
            |_idx, _path| vec![FocusBox { x: 0.35, y: 0.35, w: 0.1, h: 0.1, kind: BoxKind::Focus, focused: true }],
            || false,
            |done, total| progress.push((done, total)),
        )
        .unwrap();
        assert_eq!(progress, vec![(1, 2), (2, 2)]);
        assert_eq!(overlays.len(), 2);
        let dir = guard.as_ref().unwrap().0.clone();
        assert!(dir.exists());
        drop(guard);
        assert!(!dir.exists());
    }
}
