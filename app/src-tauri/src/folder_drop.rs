//! Folders dropped on the main window from Finder / Explorer.
//!
//! The window runs with `dragDropEnabled: false`, because Tauri's own drop handler would
//! swallow the page's drag and drop (photos onto folders). The page then sees an ordinary
//! HTML5 drop, which never tells where the files are. The paths come from the system instead:
//! - macOS: the drag pasteboard still holds the last drop; the page asks for it.
//! - Windows: the page posts the dropped `File`s to WebView2, which knows their paths; they
//!   go back to the page as a [`EVENT`] with the id the page gave.

use std::path::PathBuf;

/// Windows only: answer to a drop the page posted.
#[cfg(target_os = "windows")]
const EVENT: &str = "dropped-folders";

/// Keeps the folders; dropped photos and vanished paths are left out.
#[cfg(any(target_os = "macos", target_os = "windows"))]
fn folders_only(paths: Vec<PathBuf>) -> Vec<String> {
    paths.into_iter().filter(|p| p.is_dir()).map(|p| p.to_string_lossy().into_owned()).collect()
}

/// 页面拖放消息里的编号；页面的其他消息返回 None。
///
/// The id of a drop message; None for the page's other messages. The message has to be a
/// string: wry's own handler, registered before ours, fails on anything else, and WebView2
/// then calls no later handler.
#[cfg(any(target_os = "windows", test))]
fn drop_id(message: &str) -> Option<u32> {
    message.strip_prefix("folderDrop:")?.parse().ok()
}

/// Folders of the drop that just happened (macOS). Runs on the main thread, as AppKit wants.
#[cfg(target_os = "macos")]
pub fn last_dropped() -> Vec<String> {
    use objc2_app_kit::{NSPasteboard, NSPasteboardNameDrag};
    // SAFETY: an immutable string constant exported by AppKit.
    let name = unsafe { NSPasteboardNameDrag };
    folders_only(file_paths(&NSPasteboard::pasteboardWithName(name)))
}

#[cfg(not(target_os = "macos"))]
pub fn last_dropped() -> Vec<String> {
    Vec::new()
}

#[cfg(target_os = "macos")]
fn file_paths(pb: &objc2_app_kit::NSPasteboard) -> Vec<PathBuf> {
    use objc2::ClassType;
    use objc2_foundation::{NSArray, NSURL};
    let classes = NSArray::from_slice(&[NSURL::class()]);
    // SAFETY: NSURL can be read from a pasteboard, and no options are passed.
    let Some(items) = (unsafe { pb.readObjectsForClasses_options(&classes, None) }) else {
        return Vec::new();
    };
    items
        .iter()
        .filter_map(|item| item.downcast::<NSURL>().ok())
        .filter(|url| url.isFileURL())
        // Finder may hand out file reference URLs (file:///.file/id=…): resolve them.
        .filter_map(|url| url.filePathURL()?.path())
        .map(|p| PathBuf::from(p.to_string()))
        .collect()
}

/// Listens for the drops the page posts as `"folderDrop:<id>"` plus the dropped files.
#[cfg(target_os = "windows")]
pub fn attach(window: &tauri::WebviewWindow) {
    let target = window.clone();
    let attached = window.with_webview(move |webview| {
        if let Err(e) = win::listen(&webview.controller(), target) {
            eprintln!("folder drop: WebView2 message handler: {e}");
        }
    });
    if let Err(e) = attached {
        eprintln!("folder drop: {e}");
    }
}

#[cfg(target_os = "windows")]
mod win {
    use std::path::PathBuf;

    use tauri::Emitter;
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2Controller, ICoreWebView2File, ICoreWebView2WebMessageReceivedEventArgs,
        ICoreWebView2WebMessageReceivedEventArgs2,
    };
    use webview2_com::{take_pwstr, WebMessageReceivedEventHandler};
    use windows::core::{Interface, PWSTR};

    #[derive(Clone, serde::Serialize)]
    struct Dropped {
        id: u32,
        folders: Vec<String>,
    }

    pub fn listen(controller: &ICoreWebView2Controller, window: tauri::WebviewWindow) -> windows::core::Result<()> {
        let handler = WebMessageReceivedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else { return Ok(()) };
            // Every IPC message of the page passes here too: ignore all but ours.
            let Some(id) = message(&args).and_then(|m| super::drop_id(&m)) else { return Ok(()) };
            let folders = super::folders_only(file_paths(&args).unwrap_or_else(|e| {
                eprintln!("folder drop: reading paths: {e}");
                Vec::new()
            }));
            if let Err(e) = window.emit_to(window.label(), super::EVENT, Dropped { id, folders }) {
                eprintln!("folder drop: {e}");
            }
            Ok(())
        }));
        let mut token = Default::default();
        // SAFETY: called on the thread that owns the WebView2 controller (`with_webview`).
        unsafe { controller.CoreWebView2()?.add_WebMessageReceived(&handler, &mut token) }
    }

    /// The message as posted, when it is a string.
    fn message(args: &ICoreWebView2WebMessageReceivedEventArgs) -> Option<String> {
        let mut text = PWSTR::null();
        // SAFETY: WebView2 fills `text` with a string that `take_pwstr` frees.
        unsafe {
            args.TryGetWebMessageAsString(&mut text).ok()?;
            Some(take_pwstr(text))
        }
    }

    fn file_paths(args: &ICoreWebView2WebMessageReceivedEventArgs) -> windows::core::Result<Vec<PathBuf>> {
        let mut paths = Vec::new();
        // SAFETY: plain COM calls on objects that live as long as `args`.
        unsafe {
            let objects = args.cast::<ICoreWebView2WebMessageReceivedEventArgs2>()?.AdditionalObjects()?;
            let mut count = 0;
            objects.Count(&mut count)?;
            for i in 0..count {
                let Ok(file) = objects.GetValueAtIndex(i).and_then(|o| o.cast::<ICoreWebView2File>()) else {
                    continue;
                };
                let mut path = PWSTR::null();
                file.Path(&mut path)?;
                paths.push(PathBuf::from(take_pwstr(path)));
            }
        }
        Ok(paths)
    }
}

#[cfg(test)]
mod message_tests {
    #[test]
    fn takes_only_drop_messages() {
        assert_eq!(super::drop_id("folderDrop:7"), Some(7));
        assert_eq!(super::drop_id(r#"{"cmd":"x"}"#), None);
        assert_eq!(super::drop_id("folderDrop:"), None);
    }
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use objc2::runtime::ProtocolObject;
    use objc2_app_kit::{NSPasteboard, NSPasteboardWriting};
    use objc2_foundation::{NSArray, NSString, NSURL};

    use super::*;

    #[test]
    fn reads_dropped_folders_and_leaves_files_out() {
        let root = std::env::temp_dir().join(format!("sp-folder-drop-{}", std::process::id()));
        let (a, b, photo) = (root.join("白鹭 100%"), root.join("b"), root.join("x.jpg"));
        std::fs::create_dir_all(&a).unwrap();
        std::fs::create_dir_all(&b).unwrap();
        std::fs::write(&photo, b"x").unwrap();

        let pb = NSPasteboard::pasteboardWithUniqueName();
        let urls: Vec<_> = [&a, &photo, &b]
            .iter()
            .map(|p| ProtocolObject::<dyn NSPasteboardWriting>::from_retained(NSURL::fileURLWithPath(&NSString::from_str(p.to_str().unwrap()))))
            .collect();
        pb.clearContents();
        assert!(pb.writeObjects(&NSArray::from_retained_slice(&urls)));

        let got = folders_only(file_paths(&pb));
        std::fs::remove_dir_all(&root).unwrap();
        assert_eq!(got, [a.to_str().unwrap(), b.to_str().unwrap()]);
    }
}
