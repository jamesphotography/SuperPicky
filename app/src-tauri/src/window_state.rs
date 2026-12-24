//! 记住主窗口的大小、位置和是否最大化，下次打开时恢复。第一次打开（没有记录）时最大化。
//! 全屏和最小化时的尺寸不记；原来的显示器不在了，就缩放并居中到主显示器。
//!
//! Remembers the main window's size, position and maximized state across launches. The first
//! launch (nothing saved) is maximized. Full-screen and minimized geometry is never recorded, and
//! a window whose display is gone is fitted and centred on the primary one.
//!
//! 坐标用各系统的桌面坐标：macOS 是点（逻辑像素），Windows 是物理像素；大小一律存逻辑像素，
//! 这样在缩放比例不同的显示器之间也能还原。
//! Positions are in the OS's desktop units (points on macOS, physical pixels on Windows); sizes
//! are always logical, so they survive displays with different scale factors.

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, Monitor, PhysicalPosition, WebviewWindow, Window, WindowEvent};

const MAIN: &str = "main";
const FILE: &str = "window-state.json";
/// Resizing and maximizing report many sizes on the way; only the one they settle on counts.
const SETTLE: Duration = Duration::from_millis(400);
/// How much of the title bar must stay on a display, so the window can always be dragged.
const GRAB_WIDTH: f64 = 120.0;
const GRAB_HEIGHT: f64 = 30.0;

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
struct Saved {
    /// Top-left corner, in desktop units.
    x: f64,
    y: f64,
    /// Logical content size while not maximized.
    width: f64,
    height: f64,
    maximized: bool,
}

/// A display's work area in desktop units; `unit` = desktop units per logical pixel.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Area {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    unit: f64,
}

impl Area {
    fn of(m: &Monitor) -> Self {
        let r = m.work_area();
        // macOS reports points multiplied by the display's own scale factor; undo that.
        let (div, unit) = if cfg!(target_os = "macos") { (m.scale_factor(), 1.0) } else { (1.0, m.scale_factor()) };
        Self {
            x: f64::from(r.position.x) / div,
            y: f64::from(r.position.y) / div,
            width: f64::from(r.size.width) / div,
            height: f64::from(r.size.height) / div,
            unit,
        }
    }

    /// The part of the title bar on this display is big enough to grab.
    fn can_grab(&self, s: &Saved) -> bool {
        let shown = (s.x + s.width * self.unit).min(self.x + self.width) - s.x.max(self.x);
        shown >= GRAB_WIDTH * self.unit
            && s.y >= self.y - GRAB_HEIGHT * self.unit / 2.0
            && s.y + GRAB_HEIGHT * self.unit <= self.y + self.height
    }

    fn contains(&self, x: f64, y: f64) -> bool {
        x >= self.x && x < self.x + self.width && y >= self.y && y < self.y + self.height
    }
}

/// Where to put a saved window on the displays there are now (`areas[0]` is the primary one).
fn fit(s: Saved, areas: &[Area]) -> Saved {
    let Some(primary) = areas.first() else { return s };
    let kept = areas.iter().find(|a| a.can_grab(&s));
    let area = kept.unwrap_or(primary);
    let width = s.width.min(area.width / area.unit);
    let height = s.height.min(area.height / area.unit);
    let (x, y) = if kept.is_some() {
        (s.x, s.y)
    } else {
        (area.x + (area.width - width * area.unit) / 2.0, area.y + (area.height - height * area.unit) / 2.0)
    };
    Saved { x, y, width, height, ..s }
}

/// `None` for a missing, damaged or nonsensical file: the window then opens as on first launch.
fn load(path: &Path) -> Option<Saved> {
    let s: Saved = serde_json::from_slice(&std::fs::read(path).ok()?).ok()?;
    let ok = [s.x, s.y, s.width, s.height].iter().all(|v| v.is_finite()) && s.width >= 100.0 && s.height >= 100.0;
    ok.then_some(s)
}

fn store(path: &Path, s: &Saved) -> std::io::Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, serde_json::to_vec_pretty(s)?)?;
    std::fs::rename(&tmp, path)
}

pub struct WindowMemory {
    path: PathBuf,
    /// Last known state, and what is on disk.
    current: Mutex<(Option<Saved>, Option<Saved>)>,
    /// Time of the last move or resize while a sampling thread is waiting for them to stop.
    pending: Mutex<Option<Instant>>,
}

/// The window's own geometry, or `None` when it is full screen, minimized or hidden.
fn read(win: &Window) -> tauri::Result<Option<Saved>> {
    if win.is_fullscreen()? || win.is_minimized()? || !win.is_visible()? {
        return Ok(None);
    }
    geometry(win).map(Some)
}

fn geometry(win: &Window) -> tauri::Result<Saved> {
    let scale = win.scale_factor()?;
    let pos = win.outer_position()?;
    let (x, y) = if cfg!(target_os = "macos") {
        (f64::from(pos.x) / scale, f64::from(pos.y) / scale)
    } else {
        (f64::from(pos.x), f64::from(pos.y))
    };
    // macOS: `set_size` sets the frame without the title bar, but `inner_size` includes the title
    // bar with `titleBarStyle: Overlay`; saving that would grow the window on every launch.
    let size = if cfg!(target_os = "macos") {
        let mut size = win.outer_size()?;
        size.height = size.height.saturating_sub((win.inner_position()?.y - pos.y).max(0).unsigned_abs());
        size
    } else {
        win.inner_size()?
    };
    let size = size.to_logical::<f64>(scale);
    Ok(Saved { x, y, width: size.width, height: size.height, maximized: win.is_maximized()? })
}

/// What to remember after seeing `now`: a maximized window keeps its earlier normal size, and only
/// follows to the display it is on now (`area`).
fn merge(old: Option<Saved>, now: Saved, area: Option<Area>) -> Saved {
    let (true, Some(old)) = (now.maximized, old) else { return now };
    match area {
        Some(a) if !a.contains(old.x, old.y) => Saved { x: a.x + 40.0 * a.unit, y: a.y + 40.0 * a.unit, maximized: true, ..old },
        _ => Saved { maximized: true, ..old },
    }
}

/// Places the main window (created hidden) and shows it.
pub fn restore(app: &AppHandle) {
    let Some(win) = app.get_webview_window(MAIN) else { return };
    let path = app.path().app_config_dir().map(|d| d.join(FILE)).unwrap_or_default();
    let saved = load(&path);
    let placed = saved.map(|s| fit(s, &areas(&win)));
    if let Err(e) = place(&win, placed) {
        eprintln!("window state not restored: {e}");
    }
    let normal = placed.or_else(|| geometry(&win.as_ref().window()).ok());
    app.manage(WindowMemory { path, current: Mutex::new((normal, saved)), pending: Mutex::new(None) });
    // Maximized only after its normal size has been read, so un-maximizing has one to go back to.
    if placed.is_none_or(|s| s.maximized) {
        let _ = win.maximize();
    }
    let _ = win.show();
    let _ = win.set_focus();
}

fn place(win: &WebviewWindow, placed: Option<Saved>) -> tauri::Result<()> {
    let Some(s) = placed else { return Ok(()) };
    // Position first: on Windows the size is converted with the scale of the display it is on.
    if cfg!(target_os = "macos") {
        win.set_position(LogicalPosition::new(s.x, s.y))?;
    } else {
        win.set_position(PhysicalPosition::new(s.x.round() as i32, s.y.round() as i32))?;
    }
    win.set_size(LogicalSize::new(s.width, s.height))
}

fn areas(win: &WebviewWindow) -> Vec<Area> {
    let primary = win.primary_monitor().ok().flatten().map(|m| Area::of(&m));
    let all = win.available_monitors().unwrap_or_default();
    primary.into_iter().chain(all.iter().map(Area::of).filter(|a| Some(*a) != primary)).collect()
}

impl WindowMemory {
    fn sample(&self, win: &Window) {
        let Ok(Some(now)) = read(win) else { return };
        let area = win.current_monitor().ok().flatten().map(|m| Area::of(&m));
        let mut current = self.current.lock().unwrap();
        let next = merge(current.0, now, area);
        current.0 = Some(next);
        if current.1 != Some(next) {
            match store(&self.path, &next) {
                Ok(()) => current.1 = Some(next),
                Err(e) => eprintln!("window state not saved: {e}"),
            }
        }
    }
}

/// Samples the main window once it stops moving or resizing, and right before it closes.
pub fn on_window_event(win: &Window, event: &WindowEvent) {
    if win.label() != MAIN {
        return;
    }
    let Some(memory) = win.try_state::<WindowMemory>() else { return };
    match event {
        WindowEvent::CloseRequested { .. } => memory.sample(win),
        WindowEvent::Moved(_) | WindowEvent::Resized(_) => {
            // One waiting thread at a time; later events only push its deadline back.
            if memory.pending.lock().unwrap().replace(Instant::now()).is_some() {
                return;
            }
            let win = win.clone();
            std::thread::spawn(move || {
                let memory = win.state::<WindowMemory>();
                loop {
                    std::thread::sleep(SETTLE);
                    let mut pending = memory.pending.lock().unwrap();
                    if pending.is_none_or(|t| t.elapsed() >= SETTLE) {
                        *pending = None;
                        break;
                    }
                }
                let on_main = win.clone();
                let _ = win.run_on_main_thread(move || on_main.state::<WindowMemory>().sample(&on_main));
            });
        }
        _ => {}
    }
}

/// Quitting with Cmd+Q sends no close request.
pub fn on_exit(app: &AppHandle) {
    if let (Some(win), Some(memory)) = (app.get_webview_window(MAIN), app.try_state::<WindowMemory>()) {
        memory.sample(&win.as_ref().window());
    }
}

/// THROWAWAY test driver (never on sp5): SP_WINTEST=step,step… drives the real window, then exits.
pub fn drive(app: &AppHandle) {
    let Ok(steps) = std::env::var("SP_WINTEST") else { return };
    let win = app.get_webview_window(MAIN).unwrap();
    let app = app.clone();
    std::thread::spawn(move || {
        let wait = |ms| std::thread::sleep(Duration::from_millis(ms));
        wait(2500);
        let show = |tag: &str| {
            let w = win.as_ref().window();
            println!("WINTEST {tag} {:?} fullscreen={:?}", geometry(&w).unwrap(), w.is_fullscreen());
        };
        show("start");
        for step in steps.split(',').filter(|s| !s.is_empty()) {
            match step {
                "move" => place(&win, Some(Saved { x: 60.0, y: 70.0, width: 950.0, height: 640.0, maximized: false })).unwrap(),
                "max" => win.maximize().unwrap(),
                "unmax" => win.unmaximize().unwrap(),
                "min" => win.minimize().unwrap(),
                "full" => win.set_fullscreen(true).unwrap(),
                "unfull" => win.set_fullscreen(false).unwrap(),
                "close" => win.close().unwrap(),
                other => panic!("{other}"),
            }
            wait(2500);
            if step != "close" { show(step); }
        }
        app.exit(0);
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    const LAPTOP: Area = Area { x: 0.0, y: 30.0, width: 1500.0, height: 900.0, unit: 1.0 };
    const RIGHT: Area = Area { x: 1500.0, y: 0.0, width: 2560.0, height: 1400.0, unit: 1.0 };

    fn at(x: f64, y: f64, width: f64, height: f64) -> Saved {
        Saved { x, y, width, height, maximized: false }
    }

    #[test]
    fn keeps_a_window_that_is_still_on_a_display() {
        for s in [at(100.0, 80.0, 1200.0, 700.0), at(1600.0, 50.0, 2000.0, 1200.0), at(-300.0, 80.0, 1200.0, 700.0)] {
            assert_eq!(fit(s, &[LAPTOP, RIGHT]), s);
        }
    }

    #[test]
    fn a_window_from_an_unplugged_display_is_fitted_and_centred_on_the_primary_one() {
        let s = fit(at(1600.0, 50.0, 2000.0, 1200.0), &[LAPTOP]);
        assert_eq!(s, at(0.0, 30.0, 1500.0, 900.0));
        let s = fit(at(1600.0, 50.0, 1000.0, 700.0), &[LAPTOP]);
        assert_eq!(s, at(250.0, 130.0, 1000.0, 700.0));
    }

    #[test]
    fn a_window_without_a_reachable_title_bar_is_brought_back() {
        for s in [at(1450.0, 80.0, 1000.0, 700.0), at(100.0, -500.0, 1000.0, 700.0), at(100.0, 925.0, 1000.0, 700.0)] {
            assert_eq!(fit(s, &[LAPTOP]), at(250.0, 130.0, 1000.0, 700.0));
        }
    }

    #[test]
    fn logical_size_is_compared_in_the_display_s_own_units() {
        // Windows at 150 %: 1000x700 logical is 1500x1050 physical.
        let hidpi = Area { x: 0.0, y: 0.0, width: 1920.0, height: 1040.0, unit: 1.5 };
        let s = fit(at(5000.0, 0.0, 1000.0, 600.0), &[hidpi]);
        assert_eq!(s, at(210.0, 70.0, 1000.0, 600.0));
        assert_eq!(fit(at(100.0, 0.0, 1400.0, 900.0), &[hidpi]).width, 1280.0);
        // A snapped or edge-aligned window starts a few pixels outside: its invisible border.
        let snapped = at(-8.0, 0.0, 640.0, 680.0);
        assert_eq!(fit(snapped, &[hidpi]), snapped);
    }

    #[test]
    fn maximizing_keeps_the_normal_size_and_follows_to_the_new_display() {
        let normal = at(100.0, 80.0, 1200.0, 700.0);
        let max = |a: Area| Saved { maximized: true, ..at(a.x, a.y, a.width, a.height) };
        assert_eq!(merge(Some(normal), max(LAPTOP), Some(LAPTOP)), Saved { maximized: true, ..normal });
        assert_eq!(merge(Some(normal), max(RIGHT), Some(RIGHT)), Saved { maximized: true, ..at(1540.0, 40.0, 1200.0, 700.0) });
        // Back to normal: the size seen now is the one to remember.
        assert_eq!(merge(Some(Saved { maximized: true, ..normal }), normal, Some(LAPTOP)), normal);
    }

    #[test]
    fn a_missing_or_damaged_file_counts_as_first_launch() {
        let dir = std::env::temp_dir().join(format!("sp-window-state-{}", std::process::id()));
        let path = dir.join("配置").join(FILE);
        assert_eq!(load(&path), None);
        let s = at(100.5, -20.0, 1200.0, 700.0);
        store(&path, &s).unwrap();
        assert_eq!(load(&path), Some(s));
        store(&path, &Saved { maximized: true, ..s }).unwrap();
        assert_eq!(load(&path), Some(Saved { maximized: true, ..s }));
        for bad in ["", "{", "{}", r#"{"x":0,"y":0,"width":0,"height":0,"maximized":false}"#] {
            std::fs::write(&path, bad).unwrap();
            assert_eq!(load(&path), None, "{bad}");
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
