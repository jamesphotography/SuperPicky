/**
 * SuperPicky 自己的文案，用 `@edition-texts` 导入；看图版换成 `editionTexts.viewer.ts`。
 * SuperPicky's own texts, imported as `@edition-texts`; the viewer uses `editionTexts.viewer.ts` instead.
 */
import en from "./locales/culling/en.json";
import zhCN from "./locales/culling/zh-CN.json";
import zhTW from "./locales/culling/zh-TW.json";

export const EDITION_TEXTS = { en, "zh-CN": zhCN, "zh-TW": zhTW };
