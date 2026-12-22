//! The short sound played when a cull finishes (the 4.x completion sound).
//!
//! Played by the system rather than the webview: a cull usually ends while the window is in
//! the background, where the webview may hold back or refuse media.

use std::path::Path;

/// Starts playing a WAV file and returns at once.
#[cfg(target_os = "macos")]
pub fn play(wav: &Path) -> std::io::Result<()> {
    let mut child = std::process::Command::new("afplay").arg(wav).spawn()?;
    // Reap it when it ends, so no zombie stays behind.
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

/// Starts playing the sound and returns at once. Plays the copy built into the program:
/// `PlaySoundW` does not take the `\\?\` paths that resource files resolve to.
#[cfg(target_os = "windows")]
pub fn play(_wav: &Path) -> std::io::Result<()> {
    static WAV: &[u8] = include_bytes!("../resources/sounds/done.wav");

    #[link(name = "winmm")]
    unsafe extern "system" {
        fn PlaySoundW(name: *const u16, module: *mut core::ffi::c_void, flags: u32) -> i32;
    }
    const SND_ASYNC: u32 = 0x0001;
    const SND_NODEFAULT: u32 = 0x0002;
    const SND_MEMORY: u32 = 0x0004;

    // SAFETY: with SND_MEMORY the pointer is a WAV image, not a string; it is `'static`, so
    // it outlives the asynchronous playback.
    let ok = unsafe { PlaySoundW(WAV.as_ptr().cast(), std::ptr::null_mut(), SND_MEMORY | SND_ASYNC | SND_NODEFAULT) };
    if ok == 0 { Err(std::io::Error::other("PlaySoundW failed")) } else { Ok(()) }
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
pub fn play(_wav: &Path) -> std::io::Result<()> {
    Ok(())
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
}
