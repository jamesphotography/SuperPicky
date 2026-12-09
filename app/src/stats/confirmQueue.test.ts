import { describe, expect, it } from "vitest";
import { confFilterMatches, groupKind, groupLabel, removeGroup, removePhotos, nextIndex } from "./confirmQueue";
import type { PendingGroup } from "./statsApi";

function g(p: Partial<PendingGroup>): PendingGroup {
  return {
    groupId: "1|5",
    folder: "/x/2026-10-26",
    folderRel: "2026-10-26",
    spSpeciesEn: "Eurasian Magpie",
    spSpeciesCn: "喜鹊",
    classId: 5,
    count: 10,
    avgConf: 0.93,
    altSpeciesEn: null,
    samplePhotoIds: [1],
    earliest: null,
    ...p,
  };
}

describe("confFilterMatches", () => {
  it("all matches everything including unknown confidence", () => {
    expect(confFilterMatches(0.99, "all")).toBe(true);
    expect(confFilterMatches(null, "all")).toBe(true);
  });
  it("thresholds are strict less-than", () => {
    expect(confFilterMatches(0.85, "lt90")).toBe(true);
    expect(confFilterMatches(0.9, "lt90")).toBe(false);
    expect(confFilterMatches(0.79, "lt80")).toBe(true);
    expect(confFilterMatches(0.8, "lt80")).toBe(false);
    expect(confFilterMatches(0.59, "lt60")).toBe(true);
    expect(confFilterMatches(0.6, "lt60")).toBe(false);
  });
  it("unknown confidence passes threshold filters (needs a look)", () => {
    expect(confFilterMatches(null, "lt60")).toBe(true);
  });
});

describe("groupKind / groupLabel", () => {
  it("normal group shows the SP species in the language", () => {
    expect(groupKind(g({}))).toBe("normal");
    expect(groupLabel(g({}), "zh-CN")).toEqual({ kind: "normal", name: "喜鹊", sub: "Eurasian Magpie" });
    expect(groupLabel(g({}), "en")).toEqual({ kind: "normal", name: "Eurasian Magpie", sub: null });
  });
  it("falls back to English when there is no Chinese name", () => {
    expect(groupLabel(g({ spSpeciesCn: null }), "zh-CN").name).toBe("Eurasian Magpie");
  });
  it("unknown group", () => {
    const u = g({ groupId: "1|unknown", spSpeciesEn: null, spSpeciesCn: null, classId: null });
    expect(groupKind(u)).toBe("unknown");
    expect(groupLabel(u, "zh-CN")).toEqual({ kind: "unknown", name: "", sub: null });
  });
  it("unmatched group carries the original name", () => {
    const m = g({ groupId: "1|unmatched:Foo bar", spSpeciesEn: "Foo bar", spSpeciesCn: null, classId: null });
    expect(groupKind(m)).toBe("unmatched");
    expect(groupLabel(m, "zh-CN")).toEqual({ kind: "unmatched", name: "Foo bar", sub: null });
  });
});

describe("removeGroup / removePhotos / nextIndex", () => {
  const list = [g({ groupId: "a" }), g({ groupId: "b" }), g({ groupId: "c" })];
  it("removes by id without mutating", () => {
    expect(removeGroup(list, "b").map((x) => x.groupId)).toEqual(["a", "c"]);
    expect(list).toHaveLength(3);
    expect(removeGroup(list, "zz")).toHaveLength(3);
  });
  it("removePhotos drops ids", () => {
    const ps = [1, 2, 3].map((photoId) => ({ photoId }));
    expect(removePhotos(ps, new Set([2])).map((p) => p.photoId)).toEqual([1, 3]);
  });
  it("nextIndex clamps after removal", () => {
    expect(nextIndex(3, 1)).toBe(1);
    expect(nextIndex(2, 1)).toBe(1);
    expect(nextIndex(1, 1)).toBe(0);
    expect(nextIndex(0, 0)).toBe(-1);
  });
});
