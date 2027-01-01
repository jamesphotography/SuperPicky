//! Lightroom Classic 插件（`SuperBirdIDPlugin.lrplugin`）支持：监听它固定访问的
//! 127.0.0.1:5156，识鸟请求转给常驻引擎；并负责把插件装进 Lightroom。
//!
//! Support for the Lightroom Classic plug-in: listens on the fixed 127.0.0.1:5156 it calls,
//! forwards recognition to the resident engine, and installs the plug-in into Lightroom.
//!
//! `/health` is answered here, so the engine only starts (and uses memory) once a photo is
//! actually sent. The protocol is unchanged since 4.x.

use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Serialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Manager, State};
use tiny_http::{Header, Method, Request, Response, Server};

use crate::engine_worker::EngineWorker;
use crate::superpicky_run::{resolve_config, SuperPickyConfig};

const PORT: u16 = 5156;
const HANDLER_THREADS: usize = 4;
/// 端口被占（例如 4.x 还开着）时隔一会儿再试 / Retry while the port is taken, e.g. by 4.x.
const BIND_RETRY: Duration = Duration::from_secs(10);
/// `image_base64` 请求可以很大，但要有上限 / Requests may carry a base64 image, within reason.
const MAX_BODY: u64 = 64 * 1024 * 1024;
const PLUGIN_DIR: &str = "SuperBirdIDPlugin.lrplugin";
const PRESET: &str = "SuperPicky.lrtemplate";

type Recognize = dyn Fn(Value) -> Result<(u16, Value), String> + Send + Sync;

/// UI language for bird names; set by the front end at startup and on every change.
#[derive(Default)]
pub struct LightroomState {
    lang: Mutex<Option<String>>,
}

pub fn start(state: Arc<LightroomState>, worker: Arc<EngineWorker>) {
    let recognize: Arc<Recognize> = Arc::new(move |body| {
        let lang = state.lang.lock().unwrap().clone();
        let cfg = resolve_config(Some(SuperPickyConfig { program: String::new(), prefix_args: vec![], lang }));
        worker.recognize(&cfg, body)
    });
    std::thread::Builder::new()
        .name("lightroom-bind".into())
        .spawn(move || {
            loop {
                match Server::http(("127.0.0.1", PORT)) {
                    Ok(server) => return serve(Arc::new(server), recognize),
                    Err(_) => std::thread::sleep(BIND_RETRY),
                }
            }
        })
        .ok();
}

/// A few threads, so `/health` still answers while a photo is being identified.
fn serve(server: Arc<Server>, recognize: Arc<Recognize>) {
    for _ in 0..HANDLER_THREADS {
        let (server, recognize) = (Arc::clone(&server), Arc::clone(&recognize));
        std::thread::Builder::new()
            .name("lightroom-http".into())
            .spawn(move || {
                while let Ok(request) = server.recv() {
                    handle(request, &*recognize);
                }
            })
            .ok();
    }
}

fn header<'a>(request: &'a Request, name: &'static str) -> Option<&'a str> {
    request.headers().iter().find(|h| h.field.equiv(name)).map(|h| h.value.as_str())
}

fn handle(mut request: Request, recognize: &Recognize) {
    let (status, body) = answer(&mut request, recognize);
    let json_type = Header::from_bytes("Content-Type", "application/json").expect("static header");
    let _ = request.respond(Response::from_string(body.to_string()).with_status_code(status).with_header(json_type));
}

fn answer(request: &mut Request, recognize: &Recognize) -> (u16, Value) {
    let fail = |status: u16, error: &str| (status, json!({ "success": false, "error": error }));
    // 浏览器里的网页也能访问本机端口：网页请求带 Origin，域名重绑定时 Host 不是本机。插件两者都没有。
    // Web pages can reach local ports too: their requests carry an Origin, and with DNS
    // rebinding a foreign Host. The plug-in sends neither.
    let local = header(request, "Host")
        .and_then(|h| h.split(':').next())
        .is_some_and(|h| h == "127.0.0.1" || h.eq_ignore_ascii_case("localhost"));
    if !local || header(request, "Origin").is_some() {
        return fail(403, "Only local programs may use this service");
    }
    let path = request.url().split('?').next().unwrap_or_default().to_string();
    match (request.method(), path.as_str()) {
        (Method::Get, "/health") => (
            200,
            json!({ "status": "ok", "service": "SuperPicky BirdID API", "version": env!("CARGO_PKG_VERSION") }),
        ),
        (Method::Post, "/recognize") => {
            let mut raw = Vec::new();
            if request.as_reader().take(MAX_BODY + 1).read_to_end(&mut raw).is_err() {
                return fail(400, "Could not read the request");
            }
            if raw.len() as u64 > MAX_BODY {
                return fail(413, "The request is too large");
            }
            match serde_json::from_slice::<Value>(&raw) {
                Ok(body) if body.is_object() => recognize(body).unwrap_or_else(|e| fail(503, &e)),
                _ => fail(400, "The request is not a JSON object"),
            }
        }
        _ => fail(404, "Not found"),
    }
}

#[derive(Serialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PluginStatus {
    lightroom_found: bool,
    installed: bool,
}

/// `<data dir>/Adobe/Lightroom`: `~/Library/Application Support` on macOS, `%APPDATA%` on Windows.
fn lightroom_dir(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().data_dir().map_err(|e| e.to_string())?.join("Adobe").join("Lightroom"))
}

fn plugin_status(lightroom: &Path) -> PluginStatus {
    PluginStatus {
        lightroom_found: lightroom.is_dir(),
        installed: lightroom.join("Modules").join(PLUGIN_DIR).join("Info.lua").is_file(),
    }
}

/// 把插件与导出预设复制到用户目录；重装即覆盖为当前版本。
/// Copies the plug-in and its export preset into the user's folder, replacing older files.
fn install_plugin(source: &Path, lightroom: &Path) -> Result<(), String> {
    let copy = |from: &Path, to: &Path| {
        std::fs::copy(from, to).map(|_| ()).map_err(|e| format!("{}: {e}", to.display()))
    };
    let make = |dir: &Path| std::fs::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()));
    let target = lightroom.join("Modules").join(PLUGIN_DIR);
    // 开发者把它链接到源码目录时不要复制到自己身上 / A link to the sources must not be copied onto itself.
    if !target.is_symlink() {
        make(&target)?;
        // 先删旧的语言文件：磁盘不分大小写时，直接覆盖会留下 Lightroom 认不出的旧名字 zh_CN。
        // Remove old language files first: on a case-insensitive disk, copying over them would
        // keep the old zh_CN name, which Lightroom does not recognise.
        for old in std::fs::read_dir(&target).map_err(|e| format!("{}: {e}", target.display()))?.flatten() {
            if old.file_name().to_string_lossy().starts_with("TranslatedStrings_") {
                std::fs::remove_file(old.path()).map_err(|e| format!("{}: {e}", old.path().display()))?;
            }
        }
        for entry in std::fs::read_dir(source).map_err(|e| format!("{}: {e}", source.display()))? {
            let entry = entry.map_err(|e| e.to_string())?;
            if entry.path().is_file() {
                copy(&entry.path(), &target.join(entry.file_name()))?;
            }
        }
    }
    let presets = lightroom.join("Export Presets").join("User Presets");
    make(&presets)?;
    copy(&source.join(PRESET), &presets.join(PRESET))
}

#[tauri::command]
pub fn lightroom_set_language(lang: String, state: State<'_, Arc<LightroomState>>) {
    *state.lang.lock().unwrap() = Some(lang);
}

#[tauri::command]
pub fn lightroom_plugin_status(app: AppHandle) -> Result<PluginStatus, String> {
    Ok(plugin_status(&lightroom_dir(&app)?))
}

#[tauri::command]
pub fn lightroom_install_plugin(app: AppHandle) -> Result<PluginStatus, String> {
    let source = app.path().resource_dir().map_err(|e| e.to_string())?.join(PLUGIN_DIR);
    let lightroom = lightroom_dir(&app)?;
    install_plugin(&source, &lightroom)?;
    Ok(plugin_status(&lightroom))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use std::net::TcpStream;

    fn send(port: u16, raw: &str) -> (u16, Value) {
        let mut s = TcpStream::connect(("127.0.0.1", port)).unwrap();
        s.write_all(raw.as_bytes()).unwrap();
        let mut text = String::new();
        s.read_to_string(&mut text).unwrap();
        let status = text.split(' ').nth(1).unwrap().parse().unwrap();
        (status, serde_json::from_str(text.split("\r\n\r\n").nth(1).unwrap()).unwrap())
    }

    fn request(line: &str, extra: &str, body: &str) -> String {
        format!("{line} HTTP/1.1\r\nHost: 127.0.0.1:5156\r\nConnection: close\r\n{extra}Content-Length: {}\r\n\r\n{body}", body.len())
    }

    fn test_server() -> u16 {
        let server = Arc::new(Server::http("127.0.0.1:0").unwrap());
        let port = server.server_addr().to_ip().unwrap().port();
        serve(server, Arc::new(|body: Value| match body["image_path"].as_str() {
            Some("dead") => Err("engine gone".into()),
            path => Ok((200, json!({ "success": true, "echo": path }))),
        }));
        port
    }

    #[test]
    fn answers_the_plugin() {
        let port = test_server();
        let (status, health) = send(port, &request("GET /health", "", ""));
        assert_eq!((status, health["status"].as_str()), (200, Some("ok")));
        let (status, reply) = send(port, &request("POST /recognize", "", r#"{"image_path":"/照片/鸟.NEF"}"#));
        assert_eq!((status, reply["echo"].as_str()), (200, Some("/照片/鸟.NEF")));
    }

    #[test]
    fn failures_are_json_the_plugin_can_show() {
        let port = test_server();
        for (line, body, want) in [
            ("POST /recognize", r#"{"image_path":"dead"}"#, 503),
            ("POST /recognize", "not json", 400),
            ("GET /nothing", "", 404),
        ] {
            let (status, reply) = send(port, &request(line, "", body));
            assert_eq!((status, reply["success"].as_bool()), (want, Some(false)));
            assert!(!reply["error"].as_str().unwrap().is_empty());
        }
    }

    #[test]
    fn web_pages_are_refused() {
        let port = test_server();
        assert_eq!(send(port, &request("POST /recognize", "Origin: https://example.com\r\n", "{}")).0, 403);
        let rebound = request("GET /health", "", "").replace("127.0.0.1:5156", "evil.example:5156");
        assert_eq!(send(port, &rebound).0, 403);
    }

    /// 真实引擎全链路 / The whole path with a real engine:
    /// `SUPERPICKY_ENGINE=python3 SUPERPICKY_ENGINE_ARGS=<repo>/engine_main.py cargo test real_engine -- --ignored`
    #[test]
    #[ignore = "needs a real engine"]
    fn real_engine_answers_the_plugin() {
        let worker = Arc::new(EngineWorker::with_slot(Arc::default()));
        let server = Arc::new(Server::http("127.0.0.1:0").unwrap());
        let port = server.server_addr().to_ip().unwrap().port();
        let for_requests = Arc::clone(&worker);
        serve(server, Arc::new(move |body| for_requests.recognize(&resolve_config(None), body)));
        let photo = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../img/_Z9W0960.jpg").canonicalize().unwrap();
        let (status, reply) = send(port, &request("POST /recognize", "", &json!({ "image_path": photo }).to_string()));
        assert_eq!((status, reply["results"][0]["en_name"].as_str()), (200, Some("Cockatiel")), "{reply}");
        let (status, reply) = send(port, &request("POST /recognize", "", r#"{"image_path":"/no/such.jpg"}"#));
        assert_eq!((status, reply["success"].as_bool()), (404, Some(false)));
        worker.shutdown_on_exit();
    }

    #[test]
    fn installs_the_bundled_plugin_over_an_old_one() {
        let root = crate::superpicky_run::tests::tmp("lightroom-install");
        let source = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..").join(PLUGIN_DIR);
        assert_eq!(plugin_status(&root.join("none")), PluginStatus { lightroom_found: false, installed: false });
        let target = root.join("Modules").join(PLUGIN_DIR);
        std::fs::create_dir_all(&target).unwrap();
        std::fs::write(target.join("Info.lua"), "old").unwrap();
        std::fs::write(target.join("TranslatedStrings_zh_CN.txt"), "old").unwrap();
        install_plugin(&source, &root).unwrap();
        assert_eq!(std::fs::read(target.join("Info.lua")).unwrap(), std::fs::read(source.join("Info.lua")).unwrap());
        let names = |dir: &Path| {
            let mut v: Vec<_> = std::fs::read_dir(dir).unwrap().map(|e| e.unwrap().file_name()).collect();
            v.sort();
            v
        };
        assert_eq!(names(&target), names(&source));
        assert!(root.join("Export Presets/User Presets").join(PRESET).is_file());
        assert_eq!(plugin_status(&root), PluginStatus { lightroom_found: true, installed: true });
        let _ = std::fs::remove_dir_all(&root);
    }
}
