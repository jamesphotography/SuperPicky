//! 双显示器：在另一台显示器上全屏显示当前照片；只有一台显示器时开一个普通窗口。
//! The second screen: a window showing the current photo, full screen on another display when
//! there is one. It loads the same page with `?window=second`.

use tauri::{AppHandle, Emitter, Manager, Monitor, Runtime, WebviewUrl, WebviewWindowBuilder, WindowEvent};

pub const LABEL: &str = "second";

/// The first display the main window is not on.
fn other<'a>(all: &'a [Monitor], main: Option<&Monitor>) -> Option<&'a Monitor> {
    let main = main?;
    all.iter().find(|m| m.position() != main.position())
}

/// Async on purpose: creating a window from a synchronous command deadlocks on Windows.
#[tauri::command]
pub async fn set_second_screen(app: AppHandle, open: bool) -> Result<(), String> {
    let err = |e: tauri::Error| e.to_string();
    if let Some(win) = app.get_webview_window(LABEL) {
        return if open { win.set_focus() } else { win.close() }.map_err(err);
    }
    if !open {
        return Ok(());
    }
    let main = app.get_webview_window("main").ok_or("no main window")?;
    let all = main.available_monitors().map_err(err)?;
    let current = main.current_monitor().map_err(err)?;
    let mut builder = WebviewWindowBuilder::new(&app, LABEL, WebviewUrl::App("index.html?window=second".into()))
        .title(crate::brand::NAME)
        .inner_size(1000.0, 700.0)
        // Dark from the first frame: no white flash in a dim room.
        .background_color(tauri::window::Color(17, 17, 17, 255))
        .disable_drag_drop_handler();
    let target = other(&all, current.as_ref());
    if let Some(m) = target {
        let at = m.position().to_logical::<f64>(m.scale_factor());
        builder = builder.position(at.x + 40.0, at.y + 40.0);
    }
    let win = builder.build().map_err(err)?;
    if target.is_some() {
        // Not the OS "space" full screen on macOS: that would black out the other display.
        #[cfg(target_os = "macos")]
        win.set_simple_fullscreen(true).map_err(err)?;
        #[cfg(not(target_os = "macos"))]
        win.set_fullscreen(true).map_err(err)?;
        let _ = main.set_focus();
    }
    Ok(())
}

/// Closes with the main window (it cannot work alone), and tells it when closed by the user.
pub fn on_window_event<R: Runtime>(window: &tauri::Window<R>, event: &WindowEvent) {
    if !matches!(event, WindowEvent::Destroyed) {
        return;
    }
    if window.label() == LABEL {
        let _ = window.app_handle().emit_to("main", "second-screen-closed", ());
    } else if window.label() == "main"
        && let Some(second) = window.app_handle().get_webview_window(LABEL)
    {
        let _ = second.close();
    }
}
