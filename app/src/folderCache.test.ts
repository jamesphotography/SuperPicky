import { expect, test } from "vitest";
import { folderCacheState } from "./folderCache";

test("fast drives get no mark", () => {
  expect(folderCacheState(false, { cached: 10, total: 20 })).toBe(null);
});

test("slow folders are cached once any thumbnail is", () => {
  expect(folderCacheState(true, { cached: 1, total: 338 })).toBe("cached");
  expect(folderCacheState(true, { cached: 0, total: 338 })).toBe("uncached");
  expect(folderCacheState(true, { cached: 0, total: null })).toBe("uncached");
});

test("no mark until the counts have arrived", () => {
  expect(folderCacheState(true, undefined)).toBe(null);
});
