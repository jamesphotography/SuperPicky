import { beforeEach, expect, test } from "vitest";
import {
  addFavorite,
  clearFavorites,
  getFavorites,
  isFavorite,
  moveFavorite,
  removeFavorite,
  renameFavoritePrefix,
} from "./favorites";

beforeEach(() => clearFavorites());

test("add, dedupe, reorder, and remove favorites", () => {
  addFavorite("/Volumes/SSD/2026");
  addFavorite("/Volumes/SSD/2026"); // deduped
  addFavorite("/Volumes/NAS/Birds", "NAS 鸟库");
  expect(getFavorites()).toEqual([
    { path: "/Volumes/SSD/2026", name: "2026" },
    { path: "/Volumes/NAS/Birds", name: "NAS 鸟库" },
  ]);
  expect(isFavorite("/Volumes/SSD/2026")).toBe(true);

  moveFavorite("/Volumes/NAS/Birds", -1);
  expect(getFavorites().map((f) => f.path)).toEqual(["/Volumes/NAS/Birds", "/Volumes/SSD/2026"]);

  removeFavorite("/Volumes/SSD/2026");
  expect(isFavorite("/Volumes/SSD/2026")).toBe(false);
  expect(getFavorites().length).toBe(1);
});

test("renameFavoritePrefix updates exact and descendant paths without touching siblings", () => {
  addFavorite("/a/birds");
  addFavorite("/a/birds/plover");
  addFavorite("/a/birds2");

  renameFavoritePrefix("/a/birds", "/a/shorebirds");
  expect(getFavorites()).toEqual([
    { path: "/a/shorebirds", name: "shorebirds" },
    { path: "/a/shorebirds/plover", name: "plover" },
    { path: "/a/birds2", name: "birds2" },
  ]);
});
