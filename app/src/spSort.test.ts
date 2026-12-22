import { expect, test } from "vitest";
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
