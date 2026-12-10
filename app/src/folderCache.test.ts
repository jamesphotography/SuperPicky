import { expect, test } from "vitest";
import { folderCacheState } from "./folderCache";

test("fast drives are marked fast whatever the cache holds", () => {
  expect(folderCacheState("fast", { cached: 10, total: 20 })).toBe("fast");
  expect(folderCacheState("fast", undefined)).toBe("fast");
});

test("slow folders are cached once any thumbnail is", () => {
  expect(folderCacheState("slow", { cached: 1, total: 338 })).toBe("cached");
  expect(folderCacheState("slow", { cached: 0, total: 338 })).toBe("uncached");
  expect(folderCacheState("slow", { cached: 0, total: null })).toBe("uncached");
});

test("no mark until the drive and the counts are known", () => {
  expect(folderCacheState("slow", undefined)).toBe(null);
  expect(folderCacheState(null, { cached: 3, total: 3 })).toBe(null);
});
