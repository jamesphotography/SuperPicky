import { describe, expect, it } from "vitest";
import {
  isRatingFiltering,
  isUnratedOnlyFilter,
  matchesRating,
  toggleStarRating,
  type RatingFilterState,
} from "./ratingFilter";

const ALL_RATINGS = [0, 1, 2, 3, 4, 5];

function matched(f: RatingFilterState): number[] {
  return ALL_RATINGS.filter((r) => matchesRating(r, f));
}

describe("ratingFilter", () => {
  it("treats gte + 0 as unfiltered and activates on 1–5★ or eq/lte + 0★", () => {
    expect(isRatingFiltering({ ratingOp: "gte", rating: 0 })).toBe(false);
    expect(isUnratedOnlyFilter({ ratingOp: "gte", rating: 0 })).toBe(false);

    expect(isRatingFiltering({ ratingOp: "gte", rating: 2 })).toBe(true);
    expect(isUnratedOnlyFilter({ ratingOp: "gte", rating: 2 })).toBe(false);

    // 只换比较符、还没点星时不能筛掉照片 / Picking an operator before a star must not hide anything.
    expect(isRatingFiltering({ ratingOp: "eq", rating: 0 })).toBe(false);
    expect(isRatingFiltering({ ratingOp: "lte", rating: 0 })).toBe(false);
    expect(isRatingFiltering({ ratingOp: "unrated", rating: 0 })).toBe(true);
    expect(isUnratedOnlyFilter({ ratingOp: "unrated", rating: 0 })).toBe(true);
    expect(isUnratedOnlyFilter({ ratingOp: "eq", rating: 0 })).toBe(false);

    expect(isRatingFiltering({ ratingOp: "eq", rating: 1 })).toBe(true);
    expect(isUnratedOnlyFilter({ ratingOp: "eq", rating: 1 })).toBe(false);
  });

  it("matches >=, =, and <= across 0–5 stars including unrated (0★)", () => {
    expect(matched({ ratingOp: "gte", rating: 0 })).toEqual([0, 1, 2, 3, 4, 5]);
    expect(matched({ ratingOp: "gte", rating: 2 })).toEqual([2, 3, 4, 5]);
    expect(matched({ ratingOp: "gte", rating: 5 })).toEqual([5]);

    expect(matched({ ratingOp: "eq", rating: 0 })).toEqual(ALL_RATINGS);
    expect(matched({ ratingOp: "unrated", rating: 0 })).toEqual([0]);
    expect(matched({ ratingOp: "eq", rating: 1 })).toEqual([1]);
    expect(matched({ ratingOp: "eq", rating: 2 })).toEqual([2]);

    expect(matched({ ratingOp: "lte", rating: 0 })).toEqual(ALL_RATINGS);
    expect(matched({ ratingOp: "lte", rating: 2 })).toEqual([0, 1, 2]);
    expect(matched({ ratingOp: "lte", rating: 5 })).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it("keeps the active operator when selecting a star and resets to gte 0 when toggling the active star off", () => {
    const base = { ratingOp: "eq" as const, rating: 0, flag: "all" };
    // Selecting 2★ under `=` gives `= 2★`
    const eq2 = toggleStarRating(base, 2);
    expect(eq2).toEqual({ ratingOp: "eq", rating: 2, flag: "all" });

    // Switching to 3★ keeps `=`
    const eq3 = toggleStarRating(eq2, 3);
    expect(eq3).toEqual({ ratingOp: "eq", rating: 3, flag: "all" });

    // Clicking the active 3★ resets back to unfiltered (`gte` + 0)
    const cleared = toggleStarRating(eq3, 3);
    expect(cleared).toEqual({ ratingOp: "gte", rating: 0, flag: "all" });
    expect(isRatingFiltering(cleared)).toBe(false);
  });

  it("leaves the unrated-only filter for '=' when a star is clicked", () => {
    expect(toggleStarRating({ ratingOp: "unrated" as const, rating: 0 }, 3)).toEqual({ ratingOp: "eq", rating: 3 });
  });
});
