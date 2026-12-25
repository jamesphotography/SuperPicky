//! 应用的名称与地址，按版本集中在这里。
//! The app's name and addresses, kept in one place per edition.

pub use edition::*;

/// 检查更新的清单，两版共用 / Update manifest, shared by both editions.
pub const MANIFEST_URL: &str = "https://superpicky.app/downloads_github.json";
/// 官网下载页 / Download page.
pub const DOWNLOAD_PAGE: &str = "https://superpicky.app/#download";

#[cfg(feature = "culling")]
mod edition {
    /// 菜单、窗口和联网标识里的应用名 / App name in menus, windows and the user agent.
    pub const NAME: &str = "SuperPicky";
    /// 「图片」下的默认暂存文件夹 / Default staging folder inside Pictures.
    pub const PICTURES_DIR: &str = "SuperPicky";
    /// 「照片」App 里放导入相册的文件夹 / Folder for imported albums in Apple Photos.
    pub const PHOTOS_IMPORT_FOLDER: &str = "SuperPicky Imports";
    /// 系统目录不可用时的临时目录名 / Temp folder used when the app folders are unavailable.
    pub const TEMP_PREFIX: &str = "superpicky";
    /// 更新清单里本版安装包和更新说明所在的字段 / Manifest fields with this edition's packages and notes.
    pub const PACKAGES_KEY: &str = "update_packages";
    pub const NOTES_KEY: &str = "notes";
    /// 国界和地区名的数据库 / Database with borders and region names.
    pub const GEO_DATA: &str = "resources/species_ref.sqlite";
}

/// 纯净版：SuperPicky 去掉选鸟部分的一个版本。
/// The viewer: SuperPicky without the culling part.
#[cfg(not(feature = "culling"))]
mod edition {
    pub const NAME: &str = "SuperPicky Viewer";
    pub const PICTURES_DIR: &str = "SuperPicky Viewer";
    pub const TEMP_PREFIX: &str = "superpicky-viewer";
    pub const PACKAGES_KEY: &str = "viewer_packages";
    pub const NOTES_KEY: &str = "viewer_notes";
    pub const GEO_DATA: &str = "resources/geo_ref.sqlite";
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Both editions can be installed together: nothing on disk may be shared.
    #[cfg(not(feature = "culling"))]
    #[test]
    fn the_viewer_shares_no_folder_or_data_with_superpicky() {
        for (own, full) in [
            (NAME, "SuperPicky"),
            (PICTURES_DIR, "SuperPicky"),
            (TEMP_PREFIX, "superpicky"),
            (GEO_DATA, "resources/species_ref.sqlite"),
            (PACKAGES_KEY, "update_packages"),
        ] {
            assert!(!own.eq_ignore_ascii_case(full), "{own}");
        }
    }

    /// These values name existing folders on users' disks: changing one loses their data.
    #[cfg(feature = "culling")]
    #[test]
    fn superpicky_values_are_unchanged() {
        assert_eq!(NAME, "SuperPicky");
        assert_eq!(PICTURES_DIR, "SuperPicky");
        assert_eq!(PHOTOS_IMPORT_FOLDER, "SuperPicky Imports");
        assert_eq!(TEMP_PREFIX, "superpicky");
        assert_eq!((PACKAGES_KEY, NOTES_KEY), ("update_packages", "notes"));
        assert_eq!(MANIFEST_URL, "https://superpicky.app/downloads_github.json");
        assert_eq!(DOWNLOAD_PAGE, "https://superpicky.app/#download");
    }
}
