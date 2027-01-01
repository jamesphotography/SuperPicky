//! Atomic in-place replacement of a user's file (XMP sidecars, JPEGs with an
//! embedded packet): the one implementation every writer uses.
//!
//! The new bytes go to a hidden sibling created with `create_new` (never follows
//! or truncates an existing entry), are `sync_all`ed, optionally checked, and
//! renamed over the original. What the user attached to the old file carries
//! over: its permissions and, on macOS, its extended attributes and ACL (Finder
//! tags and colour labels, comments, quarantine). The modification time changes
//! (editors such as Lightroom rely on it to notice new metadata) unless the
//! caller asks to keep it.

use std::fs::{self, File};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

static SEQ: AtomicU64 = AtomicU64::new(0);

fn temp_sibling(path: &Path) -> io::Result<PathBuf> {
    let name = path
        .file_name()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "no file name"))?
        .to_string_lossy();
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_nanos() as u64);
    Ok(path.with_file_name(format!(
        ".{name}.{}-{nanos:x}-{}.birdsville-tmp",
        std::process::id(),
        SEQ.fetch_add(1, Ordering::Relaxed)
    )))
}

/// Copies extended attributes and ACL of `from` onto `to` (macOS; no-op elsewhere).
fn copy_xattrs(from: &Path, to: &Path) -> io::Result<()> {
    #[cfg(target_os = "macos")]
    {
        use std::ffi::CString;
        use std::os::unix::ffi::OsStrExt;
        let c = |p: &Path| CString::new(p.as_os_str().as_bytes()).map_err(io::Error::other);
        let (f, t) = (c(from)?, c(to)?);
        // SAFETY: valid NUL-terminated paths; a null state is allowed by copyfile(3).
        let rc = unsafe {
            libc::copyfile(f.as_ptr(), t.as_ptr(), std::ptr::null_mut(), libc::COPYFILE_XATTR | libc::COPYFILE_ACL)
        };
        if rc != 0 {
            return Err(io::Error::last_os_error());
        }
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (from, to);
    Ok(())
}

/// Writes `bytes` to `path` atomically (creating it if absent). `check` runs on the
/// finished temp file before it replaces anything; an error leaves `path` untouched.
/// `keep_mtime`: give the new file the old one's modification time.
pub fn replace_file(
    path: &Path,
    bytes: &[u8],
    keep_mtime: bool,
    check: impl FnOnce(&Path) -> io::Result<()>,
) -> io::Result<()> {
    let old = fs::metadata(path).ok();
    let tmp = temp_sibling(path)?;
    let res = (|| {
        let mut f = fs::OpenOptions::new().write(true).create_new(true).open(&tmp)?;
        f.write_all(bytes)?;
        f.sync_all()?;
        drop(f);
        check(&tmp)?;
        if let Some(m) = &old {
            // Extended attributes are best effort (some network shares have none);
            // set mtime before restoring permissions so read-only permissions never
            // block `set_modified`.
            let _ = copy_xattrs(path, &tmp);
            if keep_mtime && let Ok(t) = m.modified() {
                File::options().write(true).open(&tmp)?.set_modified(t)?;
            }
            fs::set_permissions(&tmp, m.permissions())?;
        }
        #[cfg(windows)]
        if let Some(m) = &old
            && m.permissions().readonly()
        {
            let mut perms = m.permissions();
            // Windows only: this just clears the read-only attribute (the lint is about Unix modes).
            #[allow(clippy::permissions_set_readonly_false)]
            perms.set_readonly(false);
            let _ = fs::set_permissions(path, perms);
        }
        let rename_res = fs::rename(&tmp, path);
        #[cfg(windows)]
        if rename_res.is_err()
            && let Some(m) = &old
            && m.permissions().readonly()
        {
            let _ = fs::set_permissions(path, m.permissions());
        }
        rename_res
    })();
    if res.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    res
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, SystemTime};

    fn dir(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("bv-replace-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    fn entries(d: &Path) -> usize {
        fs::read_dir(d).unwrap().count()
    }

    #[test]
    fn replaces_content_and_creates_new_files() {
        let d = dir("basic");
        let p = d.join("a.xmp");
        replace_file(&p, b"one", false, |_| Ok(())).unwrap();
        assert_eq!(fs::read(&p).unwrap(), b"one");
        replace_file(&p, b"two", false, |_| Ok(())).unwrap();
        assert_eq!(fs::read(&p).unwrap(), b"two");
        assert_eq!(entries(&d), 1, "no temp files left");
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn failed_check_leaves_the_original_untouched() {
        let d = dir("check");
        let p = d.join("a.jpg");
        fs::write(&p, b"original").unwrap();
        let e = replace_file(&p, b"broken", false, |_| Err(io::Error::other("bad"))).unwrap_err();
        assert_eq!(e.to_string(), "bad");
        assert_eq!(fs::read(&p).unwrap(), b"original");
        assert_eq!(entries(&d), 1, "temp removed");
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn mtime_changes_unless_kept() {
        let d = dir("mtime");
        let p = d.join("a.jpg");
        fs::write(&p, b"x").unwrap();
        let old = SystemTime::now() - Duration::from_secs(86_400);
        File::options().write(true).open(&p).unwrap().set_modified(old).unwrap();

        replace_file(&p, b"kept", true, |_| Ok(())).unwrap();
        assert_eq!(fs::metadata(&p).unwrap().modified().unwrap(), old);
        replace_file(&p, b"new", false, |_| Ok(())).unwrap();
        assert!(fs::metadata(&p).unwrap().modified().unwrap() > old + Duration::from_secs(3600));
        let _ = fs::remove_dir_all(&d);
    }

    #[cfg(unix)]
    #[test]
    fn keeps_permissions() {
        use std::os::unix::fs::PermissionsExt;
        let d = dir("perm");
        let p = d.join("a.xmp");
        fs::write(&p, b"x").unwrap();
        fs::set_permissions(&p, fs::Permissions::from_mode(0o600)).unwrap();
        replace_file(&p, b"y", false, |_| Ok(())).unwrap();
        assert_eq!(fs::metadata(&p).unwrap().permissions().mode() & 0o777, 0o600);
        let _ = fs::remove_dir_all(&d);
    }

    /// Finder tags and colour labels live in extended attributes: a rewrite keeps them.
    #[cfg(target_os = "macos")]
    #[test]
    fn keeps_extended_attributes() {
        use std::ffi::CString;
        use std::os::unix::ffi::OsStrExt;
        let d = dir("xattr");
        let p = d.join("a.jpg");
        fs::write(&p, b"x").unwrap();
        let cp = CString::new(p.as_os_str().as_bytes()).unwrap();
        let name = CString::new("com.apple.metadata:_kMDItemUserTags").unwrap();
        let value = b"bplist-tags";
        // SAFETY: valid C strings and buffer for the duration of each call.
        let rc = unsafe { libc::setxattr(cp.as_ptr(), name.as_ptr(), value.as_ptr().cast(), value.len(), 0, 0) };
        assert_eq!(rc, 0, "setxattr: {}", io::Error::last_os_error());

        replace_file(&p, b"rewritten", false, |_| Ok(())).unwrap();

        let mut buf = [0u8; 64];
        let cp = CString::new(p.as_os_str().as_bytes()).unwrap();
        let n = unsafe { libc::getxattr(cp.as_ptr(), name.as_ptr(), buf.as_mut_ptr().cast(), buf.len(), 0, 0) };
        assert!(n >= 0, "tag lost: {}", io::Error::last_os_error());
        assert_eq!(&buf[..n as usize], value);
        assert_eq!(fs::read(&p).unwrap(), b"rewritten");
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn replaces_readonly_file_preserving_mtime_and_readonly() {
        let d = dir("readonly-mtime");
        let p = d.join("ro.jpg");
        fs::write(&p, b"original-ro").unwrap();
        let old = SystemTime::now() - Duration::from_secs(7200);
        File::options().write(true).open(&p).unwrap().set_modified(old).unwrap();
        let mut perms = fs::metadata(&p).unwrap().permissions();
        perms.set_readonly(true);
        fs::set_permissions(&p, perms).unwrap();

        replace_file(&p, b"updated-ro", true, |_| Ok(())).unwrap();
        assert_eq!(fs::read(&p).unwrap(), b"updated-ro");
        let meta = fs::metadata(&p).unwrap();
        assert!(meta.permissions().readonly(), "readonly bit should be preserved");
        assert_eq!(meta.modified().unwrap(), old, "mtime should be preserved");

        // Clear readonly before cleanup so Windows CI can remove the temp dir.
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&p, fs::Permissions::from_mode(0o644));
        }
        #[cfg(windows)]
        {
            let mut cleanup = meta.permissions();
            #[allow(clippy::permissions_set_readonly_false)]
            cleanup.set_readonly(false);
            let _ = fs::set_permissions(&p, cleanup);
        }
        let _ = fs::remove_dir_all(&d);
    }
}
