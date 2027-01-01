import { describe, expect, test } from "vitest";
import type { SuperPickyRecord } from "./api";
import { compareSp, type SpSortKey } from "./spSort";

const key = (rating: number, sharp: number | null): SpSortKey => ({
  rating,
  record: { adjSharpness: sharp, headSharp: null } as SuperPickyRecord,
});
const none: SpSortKey = { rating: 0, record: null };

test("stars first, then sharpness; the stars shown now count, not the culled ones", () => {
  const list = [key(2, 900), none, key(5, null), key(3, 100), key(3, 400)];
  const sorted = [...list].sort((a, b) => compareSp("rating", a, b));
  expect(sorted.map((k) => [k.rating, k.record?.adjSharpness])).toEqual([[5, null], [3, 400], [3, 100], [2, 900], [0, undefined]]);
});

test("photos without the value go last and tie among themselves", () => {
  expect(compareSp("sharpness", key(0, 1), none)).toBe(-1);
  expect(compareSp("sharpness", none, key(0, 1))).toBe(1);
  expect(compareSp("rarity", none, none)).toBe(0);
});

describe("overall score (issue #210)", () => {
  const shot = (overallScore: number | null, rating: number, sharp: number, beauty = 64.8): SpSortKey => ({
    rating,
    record: { overallScore, adjSharpness: sharp, headSharp: null, aestheticIndex: beauty } as SuperPickyRecord,
  });
  const order = (sort: "overall" | "beauty", list: SpSortKey[]) =>
    list.map((_, i) => i).sort((a, b) => compareSp(sort, list[a], list[b]));

  test("follows the score even where sharpness says otherwise", () => {
    expect(order("overall", [shot(0.4, 2, 900), shot(0.9, 3, 300), shot(0.7, 3, 800)])).toEqual([1, 2, 0]);
  });
  test("photos without a score come after, by stars then sharpness", () => {
    expect(order("overall", [none, shot(null, 2, 100), shot(null, 3, 50), shot(null, 2, 200), shot(0.1, 1, 10)])).toEqual([4, 2, 3, 1, 0]);
  });
  test("beauty is the same for a whole species, so the best shot leads within it", () => {
    expect(order("beauty", [shot(0.4, 2, 900), shot(0.9, 3, 300), shot(0.1, 1, 1, 90)])).toEqual([2, 1, 0]);
  });
});
