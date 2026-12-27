//! The short sound played when a cull finishes: the built-in one, or the user's own file.
//!
//! Played by the system rather than the webview: a cull usually ends while the window is in
//! the background, where the webview may hold back or refuse media.
//!
//! 选片完成提示音：内置默认音，或用户自己选的音频（复制到应用数据目录，原文件移走也不受影响）。
//! 最多播放 [`MAX_SECONDS`] 秒；自定义音频丢失或放不出来时回退默认音；退出应用时 [`stop`]。

use std::io::Read;
use std::path::{Path, PathBuf};

/// Playback is cut off after this long. 最长播放时间。
pub const MAX_SECONDS: u32 = 10;
/// Largest file that can be chosen. 可选文件的大小上限。
pub const MAX_BYTES: u64 = 20 * 1024 * 1024;
const EXTENSIONS: [&str; 4] = ["wav", "mp3", "m4a", "flac"];

fn has_known_extension(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| EXTENSIONS.iter().any(|x| x.eq_ignore_ascii_case(e)))
}

/// The media type of an audio file, told by how it begins; `None` if it is none of the four.
/// 按文件开头判断音频类型（改了扩展名的非音频文件在这里就拒绝）。
fn audio_type(head: &[u8]) -> Option<&'static str> {
    match head {
        [b'R', b'I', b'F', b'F', _, _, _, _, b'W', b'A', b'V', b'E', ..] => Some("audio/wav"),
        [b'I', b'D', b'3', ..] => Some("audio/mpeg"),
        [0xFF, second, ..] if second & 0xE0 == 0xE0 => Some("audio/mpeg"),
        [_, _, _, _, b'f', b't', b'y', b'p', ..] => Some("audio/mp4"),
        [b'f', b'L', b'a', b'C', ..] => Some("audio/flac"),
        _ => None,
    }
}

/// The user's own sound in `store`, if one was chosen and is still there.
pub fn custom_sound(store: &Path) -> Option<PathBuf> {
    std::fs::read_dir(store)
        .ok()?
        .filter_map(|e| e.ok().map(|e| e.path()))
        .find(|p| p.is_file() && has_known_extension(p))
}

/// Copies `source` into `store` as the user's sound, replacing any earlier one, and returns
/// its file name. The error is a code the front end has a text for: `unsupported`,
/// `unreadable`, `tooLarge`, `notAudio`, or `saveFailed`. Nothing changes on error.
///
/// 把 `source` 复制为自定义提示音并返回文件名；出错时返回前端认得的错误码，原提示音不变。
pub fn import(store: &Path, source: &Path) -> Result<String, &'static str> {
    if !has_known_extension(source) {
        return Err("unsupported");
    }
    let name = source.file_name().ok_or("unreadable")?;
    let file = std::fs::File::open(source).map_err(|_| "unreadable")?;
    // Read before removing anything: the source may be the stored copy itself.
    let mut bytes = Vec::new();
    file.take(MAX_BYTES + 1).read_to_end(&mut bytes).map_err(|_| "unreadable")?;
    if bytes.len() as u64 > MAX_BYTES {
        return Err("tooLarge");
    }
    audio_type(&bytes).ok_or("notAudio")?;
    let save = || -> std::io::Result<()> {
        std::fs::create_dir_all(store)?;
        // Not an audio extension, so a half-written file is never picked up.
        let part = store.join("import.part");
        std::fs::write(&part, &bytes)?;
        while let Some(old) = custom_sound(store) {
            std::fs::remove_file(old)?;
        }
        std::fs::rename(&part, store.join(name))
    };
    save().map_err(|_| "saveFailed")?;
    Ok(name.to_string_lossy().into_owned())
}

/// Goes back to the built-in sound.
pub fn reset(store: &Path) -> std::io::Result<()> {
    while let Some(old) = custom_sound(store) {
        std::fs::remove_file(old)?;
    }
    Ok(())
}

pub use player::{play, stop};

/// macOS: one `afplay` child at a time, killed by [`stop`] (also called when the app quits).
#[cfg(target_os = "macos")]
mod player {
    use super::MAX_SECONDS;
    use std::path::{Path, PathBuf};
    use std::process::{Child, Command};
    use std::sync::{Mutex, MutexGuard};
    use std::time::Duration;

    /// The playback in progress and its number, which every `play` and `stop` moves on.
    static CURRENT: Mutex<(u64, Option<Child>)> = Mutex::new((0, None));

    fn current() -> MutexGuard<'static, (u64, Option<Child>)> {
        CURRENT.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn afplay(file: &Path) -> std::io::Result<Child> {
        Command::new("afplay").arg("-t").arg(MAX_SECONDS.to_string()).arg(file).spawn()
    }

    fn end(state: &mut (u64, Option<Child>)) {
        state.0 += 1;
        if let Some(mut child) = state.1.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }

    /// Stops whatever is playing.
    pub fn stop() {
        end(&mut current());
    }

    /// Starts `custom`, or `default_wav` without one, and returns at once. A custom file that
    /// `afplay` gives up on is followed by the default sound.
    pub fn play(custom: Option<&Path>, default_wav: &Path) -> std::io::Result<()> {
        let mut state = current();
        end(&mut state);
        let number = state.0;
        state.1 = Some(afplay(custom.unwrap_or(default_wav))?);
        drop(state);
        let fallback: Option<PathBuf> = custom.map(|_| default_wav.to_path_buf());
        std::thread::spawn(move || watch(number, fallback));
        Ok(())
    }

    /// Reaps the child when it ends, so no zombie stays behind.
    fn watch(number: u64, mut fallback: Option<PathBuf>) {
        loop {
            std::thread::sleep(Duration::from_millis(100));
            let mut state = current();
            if state.0 != number {
                return;
            }
            let Some(child) = state.1.as_mut() else { return };
            let status = match child.try_wait() {
                Ok(None) => continue,
                Ok(Some(status)) => status,
                Err(_) => return,
            };
            state.1 = None;
            match fallback.take() {
                Some(wav) if !status.success() => state.1 = afplay(&wav).ok(),
                _ => return,
            }
        }
    }
}

/// Windows: the built-in sound through `PlaySoundW`, the user's own through the system
/// `MediaPlayer` (MP3, M4A and FLAC too). Both play inside this process and end with it.
#[cfg(target_os = "windows")]
mod player {
    use super::{MAX_SECONDS, audio_type};
    use std::path::Path;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::mpsc::{Receiver, Sender, TryRecvError, channel};
    use std::sync::{Arc, Mutex, MutexGuard};
    use std::time::{Duration, Instant};
    use windows::Foundation::TypedEventHandler;
    use windows::Media::Core::MediaSource;
    use windows::Media::Playback::{MediaPlayer, MediaPlayerFailedEventArgs};
    use windows::Storage::Streams::{DataWriter, InMemoryRandomAccessStream};
    use windows::core::{HSTRING, IInspectable};

    /// Tells the thread playing the user's sound to stop, by being dropped.
    static CURRENT: Mutex<Option<Sender<()>>> = Mutex::new(None);

    fn current() -> MutexGuard<'static, Option<Sender<()>>> {
        CURRENT.lock().unwrap_or_else(|e| e.into_inner())
    }

    // The copy built into the program: `PlaySoundW` does not take the `\\?\` paths that
    // resource files resolve to.
    static WAV: &[u8] = include_bytes!("../resources/sounds/done.wav");

    #[link(name = "winmm")]
    unsafe extern "system" {
        fn PlaySoundW(name: *const u16, module: *mut core::ffi::c_void, flags: u32) -> i32;
    }
    const SND_ASYNC: u32 = 0x0001;
    const SND_NODEFAULT: u32 = 0x0002;
    const SND_MEMORY: u32 = 0x0004;

    fn play_default() -> std::io::Result<()> {
        // SAFETY: with SND_MEMORY the pointer is a WAV image, not a string; it is `'static`,
        // so it outlives the asynchronous playback.
        let ok = unsafe { PlaySoundW(WAV.as_ptr().cast(), std::ptr::null_mut(), SND_MEMORY | SND_ASYNC | SND_NODEFAULT) };
        if ok == 0 { Err(std::io::Error::other("PlaySoundW failed")) } else { Ok(()) }
    }

    fn end(state: &mut Option<Sender<()>>) {
        *state = None;
        // SAFETY: a null name stops the sound `PlaySoundW` is playing.
        unsafe { PlaySoundW(std::ptr::null(), std::ptr::null_mut(), 0) };
    }

    /// Stops whatever is playing.
    pub fn stop() {
        end(&mut current());
    }

    /// Starts `custom`, or the default without one, and returns at once. A custom file the
    /// player cannot open is followed by the default sound.
    pub fn play(custom: Option<&Path>, _default_wav: &Path) -> std::io::Result<()> {
        let mut state = current();
        end(&mut state);
        let Some(file) = custom.map(Path::to_path_buf) else {
            return play_default();
        };
        let (keep, stopped) = channel();
        *state = Some(keep);
        drop(state);
        std::thread::spawn(move || {
            if !matches!(play_file(&file, &stopped), Ok(true)) {
                // Held while checking, so a `stop` cannot slip in before the default starts.
                let _state = current();
                if matches!(stopped.try_recv(), Err(TryRecvError::Empty)) {
                    let _ = play_default();
                }
            }
        });
        Ok(())
    }

    /// Plays the file until it ends, is stopped or has run `MAX_SECONDS`; `false` if the
    /// player cannot play it. The bytes are handed over in memory, so no path or URI
    /// escaping is involved (Chinese folder names included).
    fn play_file(file: &Path, stopped: &Receiver<()>) -> Result<bool, Box<dyn std::error::Error>> {
        let bytes = std::fs::read(file)?;
        let content_type = audio_type(&bytes).ok_or("not audio")?;
        let stream = InMemoryRandomAccessStream::new()?;
        let writer = DataWriter::CreateDataWriter(&stream)?;
        writer.WriteBytes(&bytes)?;
        writer.StoreAsync()?.join()?;
        writer.DetachStream()?;
        stream.Seek(0)?;
        let source = MediaSource::CreateFromStream(&stream, &HSTRING::from(content_type))?;

        let player = MediaPlayer::new()?;
        // No entry in the system's media controls for a notification sound.
        player.CommandManager()?.SetIsEnabled(false)?;
        let failed = Arc::new(AtomicBool::new(false));
        let ended = Arc::new(AtomicBool::new(false));
        let flag = failed.clone();
        player.MediaFailed(&TypedEventHandler::<MediaPlayer, MediaPlayerFailedEventArgs>::new(move |_, _| {
            flag.store(true, Ordering::Relaxed);
            Ok(())
        }))?;
        let flag = ended.clone();
        player.MediaEnded(&TypedEventHandler::<MediaPlayer, IInspectable>::new(move |_, _| {
            flag.store(true, Ordering::Relaxed);
            Ok(())
        }))?;
        player.SetSource(&source)?;
        player.Play()?;

        let deadline = Instant::now() + Duration::from_secs(MAX_SECONDS.into());
        while Instant::now() < deadline
            && !failed.load(Ordering::Relaxed)
            && !ended.load(Ordering::Relaxed)
            && matches!(stopped.try_recv(), Err(TryRecvError::Empty))
        {
            std::thread::sleep(Duration::from_millis(100));
        }
        player.Close()?;
        Ok(!failed.load(Ordering::Relaxed))
    }
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
mod player {
    use std::path::Path;

    pub fn stop() {}

    pub fn play(_custom: Option<&Path>, _default_wav: &Path) -> std::io::Result<()> {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    /// PlaySoundW only plays PCM WAV, and the bundle must really carry the file.
    #[test]
    fn bundled_sound_is_pcm_wav() {
        let wav = include_bytes!("../resources/sounds/done.wav");
        assert_eq!(&wav[..4], b"RIFF");
        assert_eq!(&wav[8..12], b"WAVE");
        let fmt = wav.windows(4).position(|w| w == b"fmt ").expect("fmt chunk");
        assert_eq!(u16::from_le_bytes([wav[fmt + 8], wav[fmt + 9]]), 1);
        let conf = include_str!("../tauri.conf.json");
        assert!(conf.contains("\"resources/sounds/done.wav\""));
    }

    use super::*;

    fn wav() -> &'static [u8] {
        include_bytes!("../resources/sounds/done.wav")
    }

    /// A folder under the system temp dir, removed when the test ends.
    struct TempDir(std::path::PathBuf);

    impl TempDir {
        fn new(tag: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("bv-sound-{tag}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }
        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    /// A source file and a data folder, both under Chinese names with spaces.
    fn setup(tag: &str, name: &str, bytes: &[u8]) -> (TempDir, std::path::PathBuf, std::path::PathBuf) {
        let tmp = TempDir::new(tag);
        let source = tmp.path().join("我的 音乐").join(name);
        std::fs::create_dir_all(source.parent().unwrap()).unwrap();
        std::fs::write(&source, bytes).unwrap();
        let store = tmp.path().join("应用 数据").join("completion-sound");
        (tmp, source, store)
    }

    #[test]
    fn imports_a_copy_that_outlives_the_original() {
        let (_tmp, source, store) = setup("copy", "鸟叫 提示.wav", wav());
        assert_eq!(custom_sound(&store), None);
        assert_eq!(import(&store, &source).unwrap(), "鸟叫 提示.wav");
        std::fs::remove_file(&source).unwrap();
        let copy = custom_sound(&store).unwrap();
        assert_eq!(std::fs::read(copy).unwrap(), wav());
    }

    #[test]
    fn a_new_choice_replaces_the_old_one_and_reset_restores_the_default() {
        let (tmp, source, store) = setup("replace", "一.wav", wav());
        import(&store, &source).unwrap();
        let second = tmp.path().join("二.MP3");
        std::fs::write(&second, b"ID3\x04\0\0\0\0\0\0").unwrap();
        import(&store, &second).unwrap();
        assert_eq!(std::fs::read_dir(&store).unwrap().count(), 1);
        assert!(custom_sound(&store).unwrap().ends_with("二.MP3"));
        // Choosing the stored copy again keeps it.
        let copy = custom_sound(&store).unwrap();
        import(&store, &copy).unwrap();
        assert!(copy.exists());
        reset(&store).unwrap();
        assert_eq!(custom_sound(&store), None);
        reset(&store).unwrap();
    }

    #[test]
    fn rejects_what_cannot_be_played_and_keeps_the_current_sound() {
        let (tmp, source, store) = setup("reject", "好.wav", wav());
        import(&store, &source).unwrap();
        let check = |name: &str, bytes: &[u8], code: &str| {
            let file = tmp.path().join(name);
            std::fs::write(&file, bytes).unwrap();
            assert_eq!(import(&store, &file).unwrap_err(), code);
        };
        check("歌.ogg", b"OggS", "unsupported");
        check("假的.mp3", b"not audio at all", "notAudio");
        check("空.wav", b"", "notAudio");
        let big = tmp.path().join("大.wav");
        std::fs::File::create(&big).unwrap().set_len(MAX_BYTES + 1).unwrap();
        assert_eq!(import(&store, &big).unwrap_err(), "tooLarge");
        assert_eq!(import(&store, &tmp.path().join("没有.wav")).unwrap_err(), "unreadable");
        assert!(custom_sound(&store).unwrap().ends_with("好.wav"));
    }

    #[test]
    fn knows_the_four_formats_by_their_content() {
        assert_eq!(audio_type(wav()), Some("audio/wav"));
        assert_eq!(audio_type(b"ID3\x03"), Some("audio/mpeg"));
        assert_eq!(audio_type(&[0xFF, 0xFB, 0x90, 0x00]), Some("audio/mpeg"));
        assert_eq!(audio_type(b"\0\0\0\x20ftypM4A "), Some("audio/mp4"));
        assert_eq!(audio_type(b"fLaC\0"), Some("audio/flac"));
        assert_eq!(audio_type(b"OggS"), None);
    }
}
