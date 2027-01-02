/** 「按鸟种看」页的纯逻辑 / Pure logic of the By Species page. */
import type { Language } from "../i18n";
import type { BestPhoto, LibrarySpecies } from "./libraryApi";

export const BEST_SORTS = ["newest", "oldest", "score", "sharpness", "aesthetics", "rating"] as const;
export type BestSort = (typeof BEST_SORTS)[number];

const SORT_KEY = "bySpeciesSort";

export function savedSort(): BestSort {
  const saved = localStorage.getItem(SORT_KEY);
  return BEST_SORTS.find((s) => s === saved) ?? "newest";
}

export const saveSort = (sort: BestSort) => localStorage.setItem(SORT_KEY, sort);

/** 每列约多宽 / About how wide a column is. */
export const TILE = { min: 140, max: 520, step: 20, usual: 260 };
const TILE_KEY = "bySpeciesTile";

export function savedTile(): number {
  const saved = Number(localStorage.getItem(TILE_KEY));
  return saved >= TILE.min && saved <= TILE.max ? saved : TILE.usual;
}

export const saveTile = (width: number) => localStorage.setItem(TILE_KEY, String(width));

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
  if (sort !== "score") return "";
  // 加减分会让分数略微越界 / Bonuses may push the score slightly out of range.
  return String(Math.round(Math.min(1, Math.max(0, p.score)) * 100));
}

/** 裁到鸟的画面用什么宽高比：跟着鸟的身形，只取几档；没有鸟的位置时为 null，显示整张。
 *  The ratio of a bird's crop: one of a few, by the shape of the bird. Null without a box: the whole photo. */
export function birdRatio(bbox: string | null): number | null {
  const [, , w, h, fw = 3, fh = 2] = (bbox ?? "").split(",").map(Number);
  const shape = (w * fw) / (h * fh);
  if (!Number.isFinite(shape) || shape <= 0) return null;
  if (shape < 0.75) return 3 / 4;
  if (shape < 1.05) return 1;
  return shape < 1.5 ? 4 / 3 : 3 / 2;
}

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 瀑布流：每张放进当前最短的一列 / A waterfall: each photo goes to the shortest column. */
export function waterfall(ratios: readonly number[], width: number, target: number, gap: number): { boxes: Box[]; height: number } {
  const columns = Math.max(2, Math.round((width + gap) / (target + gap)));
  const w = Math.max(1, (width - gap * (columns - 1)) / columns);
  const ends = Array.from({ length: columns }, () => 0);
  const boxes = ratios.map((ratio) => {
    const end = Math.min(...ends);
    const column = ends.indexOf(end);
    const h = w / ratio;
    ends[column] = end + h + gap;
    return { x: column * (w + gap), y: end, w, h };
  });
  return { boxes, height: Math.max(0, Math.max(...ends) - gap) };
}

export function splitPath(path: string): { dir: string; name: string } {
  const at = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return { dir: path.slice(0, at), name: path.slice(at + 1) };
}
