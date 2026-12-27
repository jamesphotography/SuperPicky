import photo from "./assets/splash/blue-sea-blossoms.webp";

/**
 * 启动画面：每个版本（5.1、5.2……）固定一张，补丁版（5.1.1）不换，看画面就知道换了新版。
 * 换图时改下面的 import、`release`、`title` 和 `place`；候选照片和三种语言的名字见 `assets/splash/README.md`。
 * 只有这里 import 的那一张会打进安装包。
 *
 * The splash photo: one per release (5.1, 5.2, …), kept by patch releases, so a new picture means a
 * new version. To change it, edit the import, `release`, `title` and `place`; candidates and their names are
 * in `assets/splash/README.md`. Only the photo imported here is bundled.
 */
export const SPLASH_PHOTO = {
  release: "5.0",
  src: photo,
  title: { "zh-CN": "《碧海繁花》", "zh-TW": "《碧海繁花》", en: "Blue Sea Blossoms" },
  place: { "zh-CN": "澳大利亚", "zh-TW": "澳洲", en: "Australia" },
} as const;
