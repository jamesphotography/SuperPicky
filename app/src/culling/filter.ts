/**
 * 按选片结果和风光美学分筛选、排序照片的规则（纯函数，不碰界面）。
 * The rules for filtering and sorting photos by culling results and aesthetics scores (pure).
 */
import type { AestheticsFolder, SuperPickyFolder } from "../api";
import { compareSp, type SpSortKey } from "../spSort";

export type SpFocusFilter = "all" | "BEST" | "GOOD" | "BAD";
export type SpFlyingFilter = "all" | "flying" | "perched";
export type SpBirdFilter = "all" | "bird" | "nobird";
export type SpSort = "name" | "rating" | "sharpness" | "aesthetic" | "rarity" | "beauty";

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

/**
 * 根据 SuperPicky 选片结果计算默认的排序与星级筛选：
 * - 存在锐度分（adjSharpness 或 headSharp）时，默认按锐度降序排列；
 * - 存在 2 星及以上照片时，默认筛选 2★+（否则保持不过滤，避免落入空列表）。
 *
 * Compute the default sort and star filter for a folder with SuperPicky culling results:
 * - Default to sharpness sort when any record has sharpness data (adjSharpness or headSharp);
 * - Default to 2★+ filter when any record has rating >= 2 (otherwise unfiltered to avoid an empty grid).
 */
export function defaultSpViewState(sp: SuperPickyFolder | null): {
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
    spFilter: hasSharpness ? { ...NO_SP_FILTER, sort: "sharpness" } : NO_SP_FILTER,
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
}

/** 鸟名：优先界面语言，没有就用另一种 / Species name in the UI language, else the other one. */
export function speciesLabel(
  r: { speciesCn: string | null; speciesEn: string | null },
  english: boolean,
): string | null {
  return english ? r.speciesEn || r.speciesCn : r.speciesCn || r.speciesEn;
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
    const r = sp.records[idx];
    if (!r) return false;
    if (spFilter.species !== null && speciesLabel(r, v.english) !== spFilter.species) return false;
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
    const ar = aesthetics.records[idx];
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
  { sp, aesthetics, spFilter, aeFilter }: CullingView,
  isVideo: (idx: number) => boolean,
  rating: (idx: number) => number,
): ((a: number, b: number) => number) | null {
  if (sp && spFilter.sort !== "name") {
    const key = (idx: number): SpSortKey =>
      isVideo(idx) ? { record: null, rating: -Infinity } : { record: sp.records[idx], rating: rating(idx) };
    return (a, b) => compareSp(spFilter.sort, key(a), key(b));
  }
  if (aesthetics && aeFilter.sort !== "none") {
    const score = (idx: number): number => {
      const ar = isVideo(idx) ? null : aesthetics.records[idx];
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
