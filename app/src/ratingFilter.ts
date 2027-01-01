/**
 * 星级筛选比较符与纯匹配规则（与 Lightroom Classic 的 ≥ / = / ≤ 行为一致）。
 * Pure star-rating filter operators and matching rules (Lightroom Classic >= / = / <= semantics).
 */

/**
 * 星级比较符：大于等于 / 等于 / 小于等于；`unrated` 是单独的「仅未评星」。
 * Star rating comparison operator; `unrated` is the separate "unrated only" choice.
 */
export type RatingOp = "gte" | "eq" | "lte" | "unrated";

export const RATING_OPS: ReadonlyArray<{ op: RatingOp; symbol: string }> = [
  { op: "gte", symbol: "≥" },
  { op: "eq", symbol: "=" },
  { op: "lte", symbol: "≤" },
];

export interface RatingFilterState {
  /** 星级比较符（默认 ≥）/ Rating comparison operator (defaults to >=). */
  ratingOp: RatingOp;
  /** 目标星级 0–5；0 表示还没点星（`unrated` 除外），不筛选。/ Target rating 0–5; 0 means no star picked yet (except `unrated`), so unfiltered. */
  rating: number;
}

/**
 * 星级筛选是否生效：点了 1–5★，或选了「仅未评星」。只换比较符不算。
 * Whether the star-rating filter is active: a star picked, or "unrated only". An operator alone is not.
 */
export function isRatingFiltering(f: RatingFilterState): boolean {
  return f.rating > 0 || f.ratingOp === "unrated";
}

/**
 * 是否处于「仅未评星（0 星）」状态。
 * Whether the filter specifically targets unrated (0-star) photos.
 */
export function isUnratedOnlyFilter(f: RatingFilterState): boolean {
  return f.ratingOp === "unrated";
}

/**
 * 判断某张照片的星级是否满足当前星级筛选条件。
 * Return true when a photo's rating satisfies the active rating filter.
 */
export function matchesRating(photoRating: number, f: RatingFilterState): boolean {
  if (!isRatingFiltering(f)) return true;
  if (f.ratingOp === "unrated") return photoRating === 0;
  if (f.ratingOp === "eq") return photoRating === f.rating;
  if (f.ratingOp === "lte") return photoRating <= f.rating;
  return photoRating >= f.rating;
}

/**
 * 点击第 n 颗星（1–5）：再次点击当前已选星时恢复不限星级（≥ 0），否则保持当前比较符并切换到 n 星。
 * Toggle star n (1–5): clicking the active star resets to unfiltered (gte 0); otherwise selects star n keeping the operator.
 */
export function toggleStarRating<T extends RatingFilterState>(f: T, star: number): T {
  if (f.rating === star) {
    return { ...f, rating: 0, ratingOp: "gte" };
  }
  return { ...f, rating: star, ratingOp: f.ratingOp === "unrated" ? "eq" : f.ratingOp };
}
