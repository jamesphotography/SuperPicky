//! 应用的名称与地址，按版本集中在这里。
//! The app's name and addresses, kept in one place per edition.

/// 菜单、窗口和联网标识里的应用名 / App name in menus, windows and the user agent.
pub const NAME: &str = "SuperPicky";
/// 「图片」下的默认暂存文件夹 / Default staging folder inside Pictures.
pub const PICTURES_DIR: &str = "SuperPicky";
/// 「照片」App 里放导入相册的文件夹 / Folder for imported albums in Apple Photos.
pub const PHOTOS_IMPORT_FOLDER: &str = "SuperPicky Imports";
/// 系统目录不可用时的临时目录名 / Temp folder used when the app folders are unavailable.
pub const TEMP_PREFIX: &str = "superpicky";
/// 检查更新的清单；`None` 表示不检查更新 / Update manifest; `None` turns update checks off.
pub const MANIFEST_URL: Option<&str> = Some("https://superpicky.app/downloads_github.json");
/// 官网下载页 / Download page.
pub const DOWNLOAD_PAGE: Option<&str> = Some("https://superpicky.app/#download");

#[cfg(test)]
mod tests {
    use super::*;

    /// These values name existing folders on users' disks: changing one loses their data.
    #[test]
    fn superpicky_values_are_unchanged() {
        assert_eq!(NAME, "SuperPicky");
        assert_eq!(PICTURES_DIR, "SuperPicky");
        assert_eq!(PHOTOS_IMPORT_FOLDER, "SuperPicky Imports");
        assert_eq!(TEMP_PREFIX, "superpicky");
        assert_eq!(MANIFEST_URL, Some("https://superpicky.app/downloads_github.json"));
        assert_eq!(DOWNLOAD_PAGE, Some("https://superpicky.app/#download"));
    }
}
