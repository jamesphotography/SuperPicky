//! Writes metadata presets / per-day place into the destination copy of an
//! ingested photo: RAW and HEIF get an XMP sidecar, JPEG gets an embedded
//! packet. Card originals are never touched; only destination files.

use std::fs::{self, File};
use std::io::{self, Cursor, Read, Write};
use std::path::{Path, PathBuf};

use bv_xmp::meta::{MetaUpdate, PlaceUpdate, has_gps, merge_meta};

fn err(e: impl std::fmt::Display) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, e.to_string())
}

/// Whether a merge with `place` actually set GPS (place given and none present before).
fn gps_added(existing: Option<&str>, place: Option<&PlaceUpdate>) -> bool {
    place.is_some() && !existing.is_some_and(has_gps)
}

fn write_tmp_then<F: FnOnce(&Path) -> io::Result<()>>(dst: &Path, data: &[u8], check: F) -> io::Result<()> {
    let tmp = crate::ingest::temp_sibling_for(dst)?;
    let res = (|| {
        let mut f = File::create(&tmp)?;
        f.write_all(data)?;
        f.sync_all()?;
        drop(f);
        check(&tmp)?;
        fs::rename(&tmp, dst)
    })();
    if res.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    res
}

/// Merges into `<raw_dst stem>.xmp` next to the file (creating it if absent).
/// Returns whether GPS was written.
pub fn write_sidecar(raw_dst: &Path, meta: Option<&MetaUpdate>, place: Option<&PlaceUpdate>) -> io::Result<bool> {
    let xmp: PathBuf = raw_dst.with_extension("xmp");
    let existing = match fs::metadata(&xmp) {
        Ok(m) => {
            if m.len() > bv_xmp::MAX_PACKET as u64 {
                return Err(err("existing XMP sidecar too large"));
            }
            let mut s = String::new();
            File::open(&xmp)?.take(bv_xmp::MAX_PACKET as u64 + 1).read_to_string(&mut s)?;
            Some(s)
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => None,
        Err(e) => return Err(e),
    };
    let merged = merge_meta(existing.as_deref(), meta, place).map_err(err)?;
    let wrote_gps = gps_added(existing.as_deref(), place);
    write_tmp_then(&xmp, merged.as_bytes(), |_| Ok(()))?;
    Ok(wrote_gps)
}

/// Embeds the metadata into the JPEG itself, re-validating before replacing it.
/// Returns whether GPS was written.
pub fn embed_jpeg(jpg_dst: &Path, meta: Option<&MetaUpdate>, place: Option<&PlaceUpdate>) -> io::Result<bool> {
    let bytes = fs::read(jpg_dst)?;
    let existing = bv_xmp::jpeg_xmp_packet(&mut Cursor::new(&bytes)).map_err(err)?;
    let merged = merge_meta(existing.as_deref(), meta, place).map_err(err)?;
    let wrote_gps = gps_added(existing.as_deref(), place);
    let out = bv_xmp::embed_in_jpeg(&bytes, &merged).map_err(err)?;
    let mtime = fs::metadata(jpg_dst).and_then(|m| m.modified()).ok();
    write_tmp_then(jpg_dst, &out, |tmp| {
        match bv_preview::RawFile::open(tmp) {
            Ok(r) if r.info().format == bv_preview::Format::Jpeg => {}
            Ok(_) => return Err(err("rewritten file is not a JPEG")),
            Err(e) => return Err(err(format!("rewritten JPEG failed to parse: {e}"))),
        }
        if let Some(t) = mtime {
            let _ = File::options().write(true).open(tmp).and_then(|f| f.set_modified(t));
        }
        Ok(())
    })?;
    Ok(wrote_gps)
}
