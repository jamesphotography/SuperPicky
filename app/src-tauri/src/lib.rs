mod scanner;
mod thumbs;

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Instant;

use serde::Serialize;
use tauri::State;

use thumbs::{Stats, Thumbs};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Opened {
    generation: u64,
    root: String,
    entries: Vec<scanner::Entry>,
    list_ms: f64,
}

/// Lists a folder and returns immediately; thumbnails come later via `thumb://`.
#[tauri::command]
async fn open_folder(path: String, recursive: bool, thumbs: State<'_, Arc<Thumbs>>) -> Result<Opened, String> {
    let t = Instant::now();
    let root = PathBuf::from(&path);
    let listing = tauri::async_runtime::spawn_blocking(move || scanner::list(&root, recursive))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| format!("{path}: {e}"))?;
    let generation = thumbs.set_folder(listing.paths);
    Ok(Opened { generation, root: path, entries: listing.entries, list_ms: t.elapsed().as_secs_f64() * 1000.0 })
}

/// The grid reports which item indices are mounted (including overscan).
#[tauri::command]
fn set_visible(generation: u64, first: u32, last: u32, thumbs: State<'_, Arc<Thumbs>>) {
    thumbs.set_wanted(generation, first, last);
}

#[tauri::command]
fn thumb_stats(thumbs: State<'_, Arc<Thumbs>>) -> Stats {
    thumbs.stats()
}

#[derive(Serialize)]
struct Initial {
    path: String,
    recursive: bool,
    /// `BV_BENCH=1`: run the scroll test once the first screen is filled.
    bench: bool,
}

/// Folder to open at launch, from `BV_OPEN` (+ `BV_RECURSIVE=1`), for
/// repeatable benchmarks.
#[tauri::command]
fn initial_folder() -> Option<Initial> {
    let path = std::env::var("BV_OPEN").ok().filter(|s| !s.is_empty())?;
    let recursive = std::env::var("BV_RECURSIVE").is_ok_and(|v| v == "1");
    let bench = std::env::var("BV_BENCH").is_ok_and(|v| v == "1");
    Some(Initial { path, recursive, bench })
}

/// Prints a benchmark line from the front end to the terminal.
#[tauri::command]
fn report(line: String) {
    eprintln!("[bv] {line}");
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let thumbs = Thumbs::new();
    thumbs.start_workers();
    let for_protocol = Arc::clone(&thumbs);

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(thumbs)
        .register_asynchronous_uri_scheme_protocol("thumb", move |_ctx, request, responder| {
            for_protocol.handle(request, responder);
        })
        .invoke_handler(tauri::generate_handler![open_folder, set_visible, thumb_stats, initial_folder, report])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
