import cullingEn from "./locales/culling/en.json";
import cullingZhCN from "./locales/culling/zh-CN.json";
import cullingZhTW from "./locales/culling/zh-TW.json";
import en from "./locales/en.json";
import zhCN from "./locales/zh-CN.json";
import zhTW from "./locales/zh-TW.json";
import type { Edition } from "../edition";
import type { Language } from "./index";

/** 两个版本共用的文案 / Texts both editions use. */
export const SHARED_TEXTS = { en, "zh-CN": zhCN, "zh-TW": zhTW };
/** 只有选鸟功能用到的文案 / Texts only the culling features use. */
export const CULLING_TEXTS = { en: cullingEn, "zh-CN": cullingZhCN, "zh-TW": cullingZhTW };

type Texts = typeof en & typeof cullingEn;
type Node = { [key: string]: unknown };

const isGroup = (v: unknown): v is Node => typeof v === "object" && v !== null && !Array.isArray(v);

/** 逐层合并，不改动参数；同一个键以后者为准 / Merges level by level into a new object; `over` wins. */
function merge(base: Node, over: Node): Node {
  const out: Node = { ...base };
  for (const [key, value] of Object.entries(over)) {
    const old = out[key];
    out[key] = isGroup(old) && isGroup(value) ? merge(old, value) : value;
  }
  return out;
}

/**
 * 某个版本要用的全部文案：公共文案加上该版本自己的。
 * All texts an edition shows: the shared ones plus its own.
 */
export function buildResources(edition: Edition): Record<Language, Texts> {
  const own = (lang: Language): Node => (edition === "superpicky" ? CULLING_TEXTS[lang] : {});
  const all = (lang: Language) => merge(SHARED_TEXTS[lang], own(lang)) as Texts;
  return { en: all("en"), "zh-CN": all("zh-CN"), "zh-TW": all("zh-TW") };
}
