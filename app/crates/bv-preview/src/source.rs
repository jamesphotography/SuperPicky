//! Positioned, read-only access to a file with the first chunk cached in memory.
//!
//! RAW containers keep almost all of their directory structures near the start
//! of the file, so caching the head turns dozens of tiny reads into one.
//! Everything else goes through positioned reads (`pread`), which never move a
//! shared cursor and are safe to use from several threads.

use std::fs::File;
use std::io;
use std::path::Path;

/// How much of the file to read up-front.
const HEAD_LEN: usize = 128 * 1024;

pub struct Source {
    file: File,
    len: u64,
    head: Vec<u8>,
}

impl Source {
    pub fn open(path: &Path) -> io::Result<Self> {
        let file = File::open(path)?;
        let len = file.metadata()?.len();
        let n = HEAD_LEN.min(usize::try_from(len).unwrap_or(HEAD_LEN));
        let mut head = vec![0; n];
        read_exact_at(&file, &mut head, 0)?;
        Ok(Self { file, len, head })
    }

    pub fn len(&self) -> u64 {
        self.len
    }

    pub fn head(&self) -> &[u8] {
        &self.head
    }

    /// Fill `buf` from absolute offset `off`. Fails if the range runs past EOF.
    pub fn read_at(&self, off: u64, buf: &mut [u8]) -> io::Result<()> {
        let end = off
            .checked_add(buf.len() as u64)
            .filter(|&end| end <= self.len)
            .ok_or_else(|| io::Error::from(io::ErrorKind::UnexpectedEof))?;
        if end <= self.head.len() as u64 {
            buf.copy_from_slice(&self.head[off as usize..end as usize]);
            return Ok(());
        }
        read_exact_at(&self.file, buf, off)
    }

    pub fn read_vec(&self, off: u64, len: u64) -> io::Result<Vec<u8>> {
        let _end = off
            .checked_add(len)
            .filter(|&end| end <= self.len)
            .ok_or_else(|| io::Error::from(io::ErrorKind::UnexpectedEof))?;
        let len = usize::try_from(len).map_err(|_| io::Error::from(io::ErrorKind::InvalidInput))?;
        let mut buf = vec![0; len];
        self.read_at(off, &mut buf)?;
        Ok(buf)
    }

    pub fn u16_be(&self, off: u64) -> io::Result<u16> {
        let mut b = [0; 2];
        self.read_at(off, &mut b)?;
        Ok(u16::from_be_bytes(b))
    }
}

#[cfg(unix)]
fn read_exact_at(file: &File, buf: &mut [u8], off: u64) -> io::Result<()> {
    use std::os::unix::fs::FileExt;
    file.read_exact_at(buf, off)
}

#[cfg(windows)]
fn read_exact_at(file: &File, mut buf: &mut [u8], mut off: u64) -> io::Result<()> {
    use std::os::windows::fs::FileExt;
    while !buf.is_empty() {
        match file.seek_read(buf, off) {
            Ok(0) => return Err(io::Error::from(io::ErrorKind::UnexpectedEof)),
            Ok(n) => {
                buf = &mut buf[n..];
                off += n as u64;
            }
            Err(e) if e.kind() == io::ErrorKind::Interrupted => {}
            Err(e) => return Err(e),
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn read_vec_rejects_out_of_bounds_before_allocation() {
        let p = std::env::temp_dir().join(format!("bv-source-oob-{}.bin", std::process::id()));
        std::fs::write(&p, [1u8; 16]).unwrap();
        let src = Source::open(&p).unwrap();

        let err1 = src.read_vec(0, u64::MAX / 2).unwrap_err();
        assert_eq!(err1.kind(), io::ErrorKind::UnexpectedEof);

        let err2 = src.read_vec(10, 10).unwrap_err();
        assert_eq!(err2.kind(), io::ErrorKind::UnexpectedEof);

        let err3 = src.read_vec(u64::MAX - 2, 10).unwrap_err();
        assert_eq!(err3.kind(), io::ErrorKind::UnexpectedEof);

        assert_eq!(src.read_vec(4, 4).unwrap(), vec![1u8; 4]);
        let _ = std::fs::remove_file(&p);
    }
}
