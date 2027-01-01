import type { SuperPickyRecord } from "./api";
import type { SpSort } from "./culling/filter";

/** What a photo is sorted by: its SuperPicky record and the stars it shows now. */
export interface SpSortKey {
  record: SuperPickyRecord | null;
  rating: number;
}

const desc = (a: number | null | undefined, b: number | null | undefined): number => {
  const x = a ?? -Infinity;
  const y = b ?? -Infinity;
  return x === y ? 0 : y > x ? 1 : -1;
};

/**
 * 选片结果排序（都是从高到低）；返回 0 时由调用方按文件名 / 时间排。按星级时同星按锐度。
 * 综合分就是题注里「同种第几名」的依据；没有分数的排在后面，按星级和锐度排。颜值是鸟种的分数，
 * 同种照片都一样，所以再按综合分排（issue #210）。
 *
 * Sorts by a culling result, highest first; 0 leaves it to the base order. Same stars: by sharpness.
 * The overall score is what the caption's "#1 of 14" comes from; photos without one follow, by stars
 * and sharpness. Beauty belongs to the species, so its photos tie and go by overall score.
 */
export function compareSp(sort: SpSort, a: SpSortKey, b: SpSortKey): number {
  const by = (get: (r: SuperPickyRecord) => number | null | undefined) =>
    desc(a.record && get(a.record), b.record && get(b.record));
  const sharpness = () => by((r) => r.adjSharpness ?? r.headSharp);
  const stars = () => desc(a.rating, b.rating) || sharpness();
  const overall = () => by((r) => r.overallScore) || stars();
  switch (sort) {
    case "overall": return overall();
    case "rating": return stars();
    case "sharpness": return sharpness();
    case "aesthetic": return by((r) => r.adjTopiq ?? r.nimaScore);
    case "rarity": return by((r) => r.rarity);
    case "beauty": return by((r) => r.aestheticIndex) || overall();
    default: return 0;
  }
}
