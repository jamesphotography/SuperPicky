import { describe, expect, it } from "vitest";
import { confFilterMatches, decisionAction, groupKind, groupLabel, removeGroup, removePhotos, nextIndex } from "./confirmQueue";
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

import { shouldHandleKey } from "./confirmQueue";

describe("shouldHandleKey", () => {
  const ok = { pendingView: true, editable: false, targetOk: true, blocked: false };
  it("handles normal keys", () => {
    expect(shouldHandleKey({ key: "Enter", repeat: false }, ok)).toBe("handle");
    expect(shouldHandleKey({ key: "ArrowDown", repeat: true }, ok)).toBe("handle");
  });
  it("swallows auto-repeat of decision keys", () => {
    for (const key of ["Enter", "x", "X", "r", " "]) {
      expect(shouldHandleKey({ key, repeat: true }, ok)).toBe("swallow");
    }
  });
  it("lets an open popover take Esc", () => {
    expect(shouldHandleKey({ key: "Escape", repeat: false }, { ...ok, popoverOpen: true })).toBe("pass");
    expect(shouldHandleKey({ key: "ArrowDown", repeat: false }, { ...ok, popoverOpen: true })).toBe("handle");
  });
  it("passes when not ours", () => {
    expect(shouldHandleKey({ key: "x", repeat: false }, { ...ok, editable: true })).toBe("pass");
    expect(shouldHandleKey({ key: "x", repeat: false }, { ...ok, blocked: true })).toBe("pass");
    expect(shouldHandleKey({ key: "x", repeat: false }, { ...ok, targetOk: false })).toBe("pass");
    expect(shouldHandleKey({ key: "x", repeat: false }, { ...ok, pendingView: false })).toBe("pass");
    expect(shouldHandleKey({ key: "x", repeat: true }, { ...ok, blocked: true })).toBe("pass");
  });
});

describe("decisionAction", () => {
  it("acts on the whole group without a selection", () => {
    expect(decisionAction("enter", "normal", false)).toBe("acceptGroup");
    expect(decisionAction("enter", "unmatched", false)).toBe("pickGroup");
    expect(decisionAction("enter", "unknown", false)).toBe("pickGroup");
    expect(decisionAction("x", "normal", false)).toBe("excludeGroup");
    expect(decisionAction("r", "normal", false)).toBe("pickGroup");
  });
  it("acts on the selection when photos are selected", () => {
    expect(decisionAction("enter", "normal", true)).toBe("acceptSelected");
    expect(decisionAction("x", "unknown", true)).toBe("excludeSelected");
    expect(decisionAction("r", "unmatched", true)).toBe("pickSelected");
  });
  it("Enter does nothing for a selection in an unmatched or unknown group", () => {
    expect(decisionAction("enter", "unmatched", true)).toBe("none");
    expect(decisionAction("enter", "unknown", true)).toBe("none");
  });
});
