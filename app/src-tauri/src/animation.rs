//! 连拍动图：把网格序号换成文件路径，转给常驻引擎。看图版不编译。
//! Burst animations: grid indices become file paths and go to the resident engine.
//! Not built into the viewer edition.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use tauri::{AppHandle, Emitter, State};

use crate::engine_worker::EngineWorker;
use crate::marks::Store;
use crate::superpicky_run::{engine_supports, resolve_config};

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
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let cfg = resolve_config(None);
        let reply = worker.animate(&cfg, request, |done, total| {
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

#[tauri::command]
pub(crate) async fn animation_analyze(
    req: AnimationRequest,
    app: AppHandle,
    store: State<'_, Arc<Store>>,
    worker: State<'_, Arc<EngineWorker>>,
) -> Result<Value, String> {
    let request = engine_request("animate_analyze", &req, &paths_of(&store, &req)?);
    run(app, Arc::clone(&worker), request).await.map(|mut r| r["result"].take())
}

/// 写 GIF 到快速导出的默认目录（首张照片旁的 Export）/ writes into quick export's default folder.
#[tauri::command]
pub(crate) async fn animation_render(
    req: AnimationRequest,
    options: RenderOptions,
    app: AppHandle,
    store: State<'_, Arc<Store>>,
    worker: State<'_, Arc<EngineWorker>>,
) -> Result<String, String> {
    let paths = paths_of(&store, &req)?;
    let out_dir = paths.first().and_then(|p| p.parent()).map(|p| p.join("Export"))
        .ok_or("bad_request")?;
    let mut request = engine_request("animate_render", &req, &paths);
    request["out_dir"] = json!(out_dir.to_string_lossy());
    request["long_edge"] = json!(options.long_edge);
    request["fps"] = json!(options.fps);
    let reply = run(app, Arc::clone(&worker), request).await?;
    Ok(reply["path"].as_str().unwrap_or_default().to_string())
}

#[tauri::command]
pub(crate) fn animation_cancel(worker: State<'_, Arc<EngineWorker>>) {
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
}
