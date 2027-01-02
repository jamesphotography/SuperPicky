//! 分享卡：存成文件、放进剪贴板、记住署名。卡片由界面画好，这里只收 JPEG。
//!
//! Share cards: saving to a file, copying to the clipboard, remembering the signature. The front end
//! paints the card; only the JPEG arrives here.

use std::path::PathBuf;

use super::db::{AtlasDb, get_kv, set_kv};

const AUTHOR_KEY: &str = "share_author";

/// 写完整了才换上去，返回实际路径。扩展名不在 `extensions` 里就补上第一个。
/// Put in place only once complete; returns the path written. A name without one of `extensions` gets the first.
pub(super) fn save_checked(path: &str, data: &[u8], extensions: &[&str], valid: bool) -> Result<String, String> {
    let mut path = PathBuf::from(path);
    if !path.extension().is_some_and(|e| extensions.iter().any(|x| e.eq_ignore_ascii_case(x))) {
        // 用户删掉了扩展名：补上；同名的已经存在就不覆盖，对话框没有问过 / The dialog never asked about this name.
        path.as_mut_os_string().push(format!(".{}", extensions[0]));
        if path.exists() {
            return Err(format!("file exists: {}", path.display()));
        }
    }
    if !path.is_absolute() || !valid {
        return Err("bad_request".into());
    }
    crate::quick_export::write_atomic(&path, data).map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().into_owned())
}

pub fn save_image(path: &str, jpeg: &[u8]) -> Result<String, String> {
    save_checked(path, jpeg, &["jpg", "jpeg"], jpeg.starts_with(b"\xFF\xD8\xFF"))
}

/// 剪贴板要的是 RGBA：像素、宽、高 / The clipboard takes RGBA: pixels, width, height.
pub fn decode_image(jpeg: &[u8]) -> Result<(Vec<u8>, u32, u32), String> {
    let img = turbojpeg::decompress(jpeg, turbojpeg::PixelFormat::RGBA).map_err(|e| e.to_string())?;
    Ok((img.pixels, img.width as u32, img.height as u32))
}

/// 卡上的署名，没填为 `None` / The signature on the cards, `None` when not given.
pub fn share_author(db: &AtlasDb) -> Option<String> {
    get_kv(&db.lock(), AUTHOR_KEY)
}

pub fn set_share_author(db: &AtlasDb, author: Option<&str>) -> Result<(), String> {
    set_kv(&db.lock(), AUTHOR_KEY, author).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testutil::TempDir;

    #[test]
    fn an_image_is_saved_whole_and_only_as_jpeg() {
        let dir = TempDir::new("atlas-share");
        let at = |name: &str| dir.path().join(name).to_string_lossy().into_owned();
        let jpeg = b"\xFF\xD8\xFF\xE0rest";
        assert_eq!(std::fs::read(save_image(&at("卡.jpg"), jpeg).unwrap()).unwrap(), jpeg);
        // 对话框已经问过要不要替换 / The dialog has asked about replacing.
        save_image(&at("卡.jpg"), b"\xFF\xD8\xFFnew").unwrap();
        // 补上扩展名后撞上已有文件，不覆盖 / An added extension never replaces a file.
        assert!(save_image(&at("卡"), jpeg).is_err());
        assert!(save_image(&at("b"), jpeg).unwrap().ends_with("b.jpg"));
        assert!(save_image(&at("d.JPEG"), jpeg).unwrap().ends_with("d.JPEG"));
        assert!(save_image(&at("c.jpg"), b"\x89PNG").is_err());
        assert!(save_image("relative.jpg", jpeg).is_err());
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 3);
    }

    #[test]
    fn a_copied_image_keeps_its_size_and_is_opaque() {
        let grey = [200u8; 4 * 2 * 3];
        let img =
            turbojpeg::Image { pixels: &grey[..], width: 4, pitch: 12, height: 2, format: turbojpeg::PixelFormat::RGB };
        let jpeg = turbojpeg::compress(img, 90, turbojpeg::Subsamp::None).unwrap();
        let (rgba, w, h) = decode_image(&jpeg).unwrap();
        assert_eq!((w, h, rgba.len()), (4, 2, 32));
        assert!(rgba.chunks(4).all(|p| p[3] == 255));
        assert!(decode_image(b"junk").is_err());
    }

    #[test]
    fn the_author_is_kept_and_blank_clears_it() {
        let dir = TempDir::new("atlas-share");
        let db = AtlasDb::open_test(dir.path().join("rec"));
        assert_eq!(share_author(&db), None);
        set_share_author(&db, Some(" 詹姆斯 ")).unwrap();
        assert_eq!(share_author(&db).as_deref(), Some("詹姆斯"));
        set_share_author(&db, Some("  ")).unwrap();
        assert_eq!(share_author(&db), None);
    }
}
