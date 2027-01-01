//! Uncached file reads for readback verification and drive speed probing.

use std::fs::File;
use std::io;
use std::path::Path;

/// Opens a file for reading, bypassing the OS page cache where possible.
///
/// - macOS: sets `F_NOCACHE` on the descriptor.
/// - Windows / others: falls back to normal `File::open` (Windows `FILE_FLAG_NO_BUFFERING`
///   requires sector-aligned buffers and is deferred).
pub(crate) fn open_uncached(path: &Path) -> io::Result<File> {
    let f = File::open(path)?;
    #[cfg(target_os = "macos")]
    {
        use std::os::fd::AsRawFd;
        // SAFETY: valid fd; F_NOCACHE only changes caching for this descriptor.
        unsafe { libc::fcntl(f.as_raw_fd(), libc::F_NOCACHE, 1) };
    }
    Ok(f)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::io::Read;

    #[test]
    fn open_uncached_reads_written_bytes() {
        let dir = std::env::temp_dir().join(format!("bv-uncached-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("sample.bin");
        let payload = b"hello uncached readback verification";
        fs::write(&path, payload).unwrap();

        let mut f = open_uncached(&path).unwrap();
        let mut got = Vec::new();
        f.read_to_end(&mut got).unwrap();
        assert_eq!(got, payload);

        let _ = fs::remove_dir_all(&dir);
    }
}
