/** 「最佳照片」页的纯逻辑 / Pure logic of the Best Photos page. */
import type { Language } from "../i18n";
import type { BestPhoto, LibrarySpecies } from "./libraryApi";

export const BEST_SORTS = ["score", "sharpness", "aesthetics", "rating", "newest", "oldest"] as const;
export type BestSort = (typeof BEST_SORTS)[number];

/** 先看前十，每次多看二十 / Ten to start with, then twenty more at a time. */
export const FIRST = 10;
export const MORE = 20;

const SORT_KEY = "bestPhotosSort";

export function savedSort(): BestSort {
  const saved = localStorage.getItem(SORT_KEY);
  return BEST_SORTS.find((s) => s === saved) ?? "score";
}

export const saveSort = (sort: BestSort) => localStorage.setItem(SORT_KEY, sort);

/** 没认出鸟种的返回空串 / Empty for birds without a name. */
export function librarySpeciesName(s: Pick<LibrarySpecies, "cn" | "zhTw" | "en">, lang: Language): string {
  const names = lang === "en" ? [s.en, s.cn] : lang === "zh-TW" ? [s.zhTw, s.cn, s.en] : [s.cn, s.en];
  return names.find(Boolean) ?? "";
}

/** 中文名、英文名里含有要找的字 / Species whose Chinese or English name holds the query. */
export function findSpecies(all: readonly LibrarySpecies[], query: string): LibrarySpecies[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...all];
  return all.filter((s) => [s.cn, s.zhTw, s.en].some((n) => n?.toLowerCase().includes(q)));
}

/** 认得没把握的提醒用户核对；用户改过的不提醒 / Ask the user to check an unsure name, unless they set it. */
export const isUnsure = (p: Pick<BestPhoto, "speciesConf" | "speciesLocked">) =>
  !p.speciesLocked && p.speciesConf !== null && p.speciesConf < 80;

/** 卡片上突出显示的数字，跟着排序走；缺数据时为空 / The figure a card shows, following the sort; empty when missing. */
export function figure(p: Pick<BestPhoto, "score" | "sharpness" | "aesthetics">, sort: BestSort): string {
  if (sort === "sharpness") return p.sharpness === null ? "" : String(Math.round(p.sharpness));
  if (sort === "aesthetics") return p.aesthetics === null ? "" : p.aesthetics.toFixed(1);
  // 加减分会让分数略微越界 / Bonuses may push the score slightly out of range.
  return String(Math.round(Math.min(1, Math.max(0, p.score)) * 100));
}

/** 显示星级而不是分数：按星级排时，以及用户自己给的 4、5 星，它们因此排在分数更高的前面。
 *  Stars instead of the score: when sorted by stars, and for the user's own 4 and 5, which lead for that reason. */
export const ownStars = (p: Pick<BestPhoto, "rating">, sort: BestSort) =>
  sort === "rating" || (sort === "score" && p.rating >= 4);

export function splitPath(path: string): { dir: string; name: string } {
  const at = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return { dir: path.slice(0, at), name: path.slice(at + 1) };
}
