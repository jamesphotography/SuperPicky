/**
 * 看图版自己的文案：不提选鸟的说法，覆盖公共文案里的同名键。
 * The viewer's own texts: wording without bird culling, replacing shared texts of the same key.
 */
import en from "./locales/viewer/en.json";
import zhCN from "./locales/viewer/zh-CN.json";
import zhTW from "./locales/viewer/zh-TW.json";

export const EDITION_TEXTS = { en, "zh-CN": zhCN, "zh-TW": zhTW };
