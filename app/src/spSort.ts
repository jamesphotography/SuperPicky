import type { SuperPickyRecord } from "./api";
import type { SpSort } from "./panels/GridPanel";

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
 * Sorts by a culling result, highest first; 0 leaves it to the base order. Same stars: by sharpness.
 */
export function compareSp(sort: SpSort, a: SpSortKey, b: SpSortKey): number {
  const by = (get: (r: SuperPickyRecord) => number | null | undefined) =>
    desc(a.record && get(a.record), b.record && get(b.record));
  const sharpness = () => by((r) => r.adjSharpness ?? r.headSharp);
  switch (sort) {
    case "rating": return desc(a.rating, b.rating) || sharpness();
    case "sharpness": return sharpness();
    case "aesthetic": return by((r) => r.adjTopiq ?? r.nimaScore);
    case "rarity": return by((r) => r.rarity);
    case "beauty": return by((r) => r.aestheticIndex);
    default: return 0;
  }
}
