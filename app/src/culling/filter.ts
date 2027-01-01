/**
 * 按选片结果和风光美学分筛选、排序照片的规则（纯函数，不碰界面）。
 * The rules for filtering and sorting photos by culling results and aesthetics scores (pure).
 */
import { recordOrOriginal } from "../edited";
import type { AestheticsFolder, SuperPickyFolder } from "../api";
import { compareSp, type SpSortKey } from "../spSort";

export type SpFocusFilter = "all" | "BEST" | "GOOD" | "BAD";
export type SpFlyingFilter = "all" | "flying" | "perched";
export type SpBirdFilter = "all" | "bird" | "nobird";
export type SpSort = "name" | "overall" | "rating" | "sharpness" | "aesthetic" | "rarity" | "beauty";

export interface SpFilter {
  species: string | null;
  pickedOnly: boolean;
  flying: SpFlyingFilter;
  focus: SpFocusFilter;
  bird: SpBirdFilter;
  sort: SpSort;
}

export const NO_SP_FILTER: SpFilter = {
  species: null,
  pickedOnly: false,
  flying: "all",
  focus: "all",
  bird: "all",
  sort: "name",
};

/** The folder has culled photos the grid can crop to the bird (toolbar button, Z). */
export const hasBirdCrops = (sp: SuperPickyFolder | null | undefined): boolean =>
  Boolean(sp?.records.some((r) => r?.birdCrop));

export function isSpFiltering(s: SpFilter) {
  return s.species !== null || s.pickedOnly || s.flying !== "all" || s.focus !== "all" || s.bird !== "all";
}

export const SP_SORT_KEY = "bv.spSort";

const SP_SORTS: readonly SpSort[] = ["name", "overall", "rating", "sharpness", "aesthetic", "rarity", "beauty"];

type SortStorage = Pick<Storage, "getItem" | "setItem">;

function sortStorage(): SortStorage | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

/**
 * 读取用户上次在排序菜单里选的方式，没选过返回 null。
 * "name" 表示选的是文件名或时间，具体哪个由 sortOrder 记录。
 *
 * The order the user last picked in the sort menu, or null if never picked.
 * "name" means filename or capture time; sortOrder remembers which.
 */
export function loadSpSort(storage: SortStorage | null = sortStorage()): SpSort | null {
  try {
    const raw = storage?.getItem(SP_SORT_KEY);
    return SP_SORTS.find((s) => s === raw) ?? null;
  } catch {
    return null;
  }
}

/** 记下用户选的排序方式 / Remember the order the user picked. */
export function saveSpSort(sort: SpSort, storage: SortStorage | null = sortStorage()): void {
  try {
    storage?.setItem(SP_SORT_KEY, sort);
  } catch {
    // 存储不可用时只是记不住 / Without storage the pick is simply not remembered.
  }
}

/**
 * 根据 SuperPicky 选片结果计算默认的排序与星级筛选：
 * - 用户选过排序时沿用 remembered；
 * - 否则存在锐度分（adjSharpness 或 headSharp）时，默认按锐度降序排列；
 * - 存在 2 星及以上照片时，默认筛选 2★+（否则保持不过滤，避免落入空列表）。
 *
 * Compute the default sort and star filter for a folder with SuperPicky culling results:
 * - Keep the order the user last picked (`remembered`);
 * - Otherwise default to sharpness sort when any record has sharpness data (adjSharpness or headSharp);
 * - Default to 2★+ filter when any record has rating >= 2 (otherwise unfiltered to avoid an empty grid).
 */
export function defaultSpViewState(
  sp: SuperPickyFolder | null,
  remembered: SpSort | null = loadSpSort(),
): {
  spFilter: SpFilter;
  minRating: number;
} {
  if (!sp || sp.records.length === 0) {
    return { spFilter: NO_SP_FILTER, minRating: 0 };
  }
  const hasSharpness = sp.records.some(
    (r) => r != null && (r.adjSharpness != null || r.headSharp != null),
  );
  const hasTwoStarPlus = sp.records.some((r) => r != null && (r.rating ?? 0) >= 2);
  return {
    spFilter: { ...NO_SP_FILTER, sort: remembered ?? (hasSharpness ? "sharpness" : "name") },
    minRating: hasTwoStarPlus ? 2 : 0,
  };
}

export type AeSort = "none" | "iaa" | "iqa";

export interface AestheticsFilter {
  minIaa: number | null;
  unscoredOnly: boolean;
  sort: AeSort;
}

export const NO_AE_FILTER: AestheticsFilter = {
  minIaa: null,
  unscoredOnly: false,
  sort: "none",
};

export function isAeFiltering(f: AestheticsFilter) {
  return f.minIaa !== null || f.unscoredOnly;
}

/** 筛选和排序要看的全部内容 / Everything the filters and sort orders look at. */
export interface CullingView {
  sp: SuperPickyFolder | null;
  aesthetics: AestheticsFolder | null;
  spFilter: SpFilter;
  aeFilter: AestheticsFilter;
  /** 界面是英文时按英文鸟名筛选 / The UI is in English: species are matched by English name. */
  english: boolean;
  /** 修后版本的原片下标（见 edited.ts）：没有自己的记录时用原片的 / Originals of edited versions, whose records they borrow. */
  originals?: Int32Array;
}

/**
 * 「其他鸟类」（有鸟但未识别出鸟种）的筛选哨兵值。
 * 使用语言无关的常量而非展示文案，避免切换中/英文或自定义标签撞名。
 *
 * Sentinel value for the "Other birds" (detected bird, unidentified species) filter.
 * Language-independent so switching locales or adding custom tags never collides.
 */
export const OTHER_BIRDS_SPECIES = "__superpicky_other_birds__";

/** 鸟名：优先界面语言，没有就用另一种 / Species name in the UI language, else the other one. */
export function speciesLabel(
  r: { speciesCn: string | null; speciesEn: string | null },
  english: boolean,
): string | null {
  return english ? r.speciesEn || r.speciesCn : r.speciesCn || r.speciesEn;
}

/**
 * 判断单条选片记录是否属于「其他鸟类」：检测到鸟但未识别出确认鸟种
 * （含低置信度候选与未开自动识鸟的鸟照，不含无鸟照片）。
 *
 * Returns true when a culling record has a detected bird without a confirmed
 * species name (includes low-confidence candidates and runs with bird ID off;
 * excludes no-bird shots).
 */
export function isOtherBird(
  r: { hasBird: boolean; speciesCn: string | null; speciesEn: string | null },
  english: boolean,
): boolean {
  return r.hasBird && speciesLabel(r, english) === null;
}

/**
 * 判断单条选片记录是否命中鸟种筛选条件（支持具体鸟名与「其他鸟类」哨兵）。
 *
 * Checks whether a culling record satisfies the active species filter
 * (either a concrete species label or the OTHER_BIRDS_SPECIES sentinel).
 */
export function matchesSpecies(
  r: { hasBird: boolean; speciesCn: string | null; speciesEn: string | null },
  species: string,
  english: boolean,
): boolean {
  return species === OTHER_BIRDS_SPECIES ? isOtherBird(r, english) : speciesLabel(r, english) === species;
}

/**
 * 检查全目录的选片记录中是否还存在指定鸟种（含「其他鸟类」）。
 * 用于刷新后判断当前选中的鸟种是否已被全部改名/移除。
 *
 * Checks whether any record in the folder still matches `species`
 * (including OTHER_BIRDS_SPECIES). Used after refreshes to detect when
 * the selected bucket has been completely emptied (e.g., batch rename).
 */
export function hasSpeciesInFolder(
  sp: SuperPickyFolder | null,
  species: string,
  english: boolean,
): boolean {
  if (!sp) return false;
  return sp.records.some((r) => r != null && matchesSpecies(r, species, english));
}

/**
 * 构建「选片结果」栏鸟种下拉列表，返回 `[value, count][]`：
 * - 仅统计 `indices`（已通过星级、旗标等主筛选的候选）且满足除 `species` 外全部选片/美学条件的照片；
 * - 已识别鸟种按张数降序、同名按字典序排列；
 * - 「其他鸟类」（`OTHER_BIRDS_SPECIES`）有匹配照片时固定排在末尾；
 * - 若当前已选中某项、在当前筛选档下为 0 张但目录中仍有记录，保留 `(0)` 选项避免切换星级时丢失选择。
 *
 * Build `[value, count][]` entries for the ResultsBar species dropdown:
 * - Counts photos within `indices` (base-filtered candidates) passing all non-species
 *   culling/aesthetics filters so dropdown counts match visible results;
 * - Sorts identified species by count descending, then alphabetically;
 * - Appends `OTHER_BIRDS_SPECIES` at the end when unidentified birds are present;
 * - Keeps an active `spFilter.species` at count 0 while the folder still has records
 *   for it, so star-filter toggles do not drop the user's selection.
 */
export function buildSpeciesList(
  v: CullingView,
  isVideo: (idx: number) => boolean,
  indices?: readonly number[],
): [string, number][] {
  const { sp, spFilter, english } = v;
  if (!sp) return [];

  const withoutSpecies: CullingView =
    spFilter.species === null ? v : { ...v, spFilter: { ...spFilter, species: null } };
  const map = new Map<string, number>();
  let otherCount = 0;

  const visit = (idx: number) => {
    if (isVideo(idx)) return;
    const r = sp.records[idx];
    if (!r) return;
    if (!matchesCulling(withoutSpecies, idx, false)) return;
    const name = speciesLabel(r, english);
    if (name) {
      map.set(name, (map.get(name) ?? 0) + 1);
    } else if (r.hasBird) {
      otherCount += 1;
    }
  };

  if (indices) {
    for (const idx of indices) visit(idx);
  } else {
    for (let i = 0; i < sp.records.length; i += 1) visit(i);
  }

  const list: [string, number][] = [...map.entries()].sort(
    (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
  );

  const active = spFilter.species;
  if (
    active !== null &&
    active !== OTHER_BIRDS_SPECIES &&
    !map.has(active) &&
    hasSpeciesInFolder(sp, active, english)
  ) {
    list.push([active, 0]);
  }

  if (
    otherCount > 0 ||
    (active === OTHER_BIRDS_SPECIES && hasSpeciesInFolder(sp, OTHER_BIRDS_SPECIES, english))
  ) {
    list.push([OTHER_BIRDS_SPECIES, otherCount]);
  }

  return list;
}

/** 有筛选或排序在起作用 / Some filter or sort order here changes the list. */
export function cullingActive({ sp, aesthetics, spFilter, aeFilter }: CullingView): boolean {
  return (
    (!!sp && (isSpFiltering(spFilter) || spFilter.sort !== "name")) ||
    (!!aesthetics && (isAeFiltering(aeFilter) || aeFilter.sort !== "none"))
  );
}

/** 照片是否通过筛选；视频和没有记录的照片在筛选开启时不通过 / Videos and photos without a record fail a set filter. */
export function matchesCulling(v: CullingView, idx: number, isVideo: boolean): boolean {
  const { sp, aesthetics, spFilter, aeFilter } = v;
  if (sp && isSpFiltering(spFilter)) {
    if (isVideo) return false;
    const r = recordOrOriginal(sp.records, v.originals, idx);
    if (!r) return false;
    if (spFilter.species !== null && !matchesSpecies(r, spFilter.species, v.english)) return false;
    if (spFilter.pickedOnly && !r.picked) return false;
    if (spFilter.flying === "flying" && !r.isFlying) return false;
    if (spFilter.flying === "perched" && r.isFlying) return false;
    if (spFilter.focus === "BEST" && r.focusStatus !== "BEST") return false;
    if (spFilter.focus === "GOOD" && r.focusStatus !== "GOOD") return false;
    if (spFilter.focus === "BAD" && r.focusStatus !== "BAD" && r.focusStatus !== "WORST") return false;
    if (spFilter.bird === "bird" && !r.hasBird) return false;
    if (spFilter.bird === "nobird" && r.hasBird) return false;
  }
  if (aesthetics && isAeFiltering(aeFilter)) {
    if (isVideo) return false;
    const ar = recordOrOriginal(aesthetics.records, v.originals, idx);
    if (aeFilter.unscoredOnly) {
      if (ar) return false;
    } else if (aeFilter.minIaa !== null) {
      if (!ar || Math.round(ar.iaaScore * 100) < aeFilter.minIaa) return false;
    }
  }
  return true;
}

/**
 * 按选片结果或美学分排序的比较函数；`null` 表示用普通排序。相同时返回 0，由调用方按文件名 / 时间排。
 * The order by culling result or score, or `null` for the ordinary one. Ties are 0: the caller breaks them.
 */
export function compareCulling(
  { sp, aesthetics, spFilter, aeFilter, originals }: CullingView,
  isVideo: (idx: number) => boolean,
  rating: (idx: number) => number,
): ((a: number, b: number) => number) | null {
  if (sp && spFilter.sort !== "name") {
    const key = (idx: number): SpSortKey =>
      isVideo(idx) ? { record: null, rating: -Infinity } : { record: recordOrOriginal(sp.records, originals, idx), rating: rating(idx) };
    return (a, b) => compareSp(spFilter.sort, key(a), key(b));
  }
  if (aesthetics && aeFilter.sort !== "none") {
    const score = (idx: number): number => {
      const ar = isVideo(idx) ? null : recordOrOriginal(aesthetics.records, originals, idx);
      if (!ar) return -Infinity;
      return aeFilter.sort === "iaa" ? ar.iaaScore : ar.iqaScore;
    };
    // Two photos without a score: -Infinity minus itself is NaN, which falls through to the base order.
    return (a, b) => score(b) - score(a) || 0;
  }
  return null;
}

/** 筛选要用的结果是否已读完（刷新后据此恢复选中位置）/ The results a set filter needs have been read. */
export function cullingReady(
  { spFilter, aeFilter }: Pick<CullingView, "spFilter" | "aeFilter">,
  generation: number,
  spReadyGen: number,
  aeReadyGen: number,
): boolean {
  return (
    (!isSpFiltering(spFilter) || spReadyGen === generation) && (!isAeFiltering(aeFilter) || aeReadyGen === generation)
  );
}
