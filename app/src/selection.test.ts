import { describe, expect, it, test } from "vitest";
import { buildStackedTiles, detectBurstStacks } from "./burstStack";
import { all, contextPick, EMPTY, extendTo, isMulti, markTargets, onlyActive, pickedInLoupe, pickModsOf, picksOn, prune, range, keepSelection, loupeItems, moveInLoupe, openInLoupe, selectionAfterRemoval, restoreKept, restorePos, setActive, single, targets, toggle } from "./selection";

const items = [10, 11, 12, 13, 14];

test("single", () => expect(targets(single(12))).toEqual([12]));

test("toggle adds and removes", () => {
  const s = toggle(single(10), 12, items);
  expect(targets(s)).toEqual([10, 12]);
  expect(s.active).toBe(12);
  const t = toggle(s, 12, items);
  expect(targets(t)).toEqual([10]);
  expect(t.active).toBe(10);
});

test("range follows item order, keeps anchor", () => {
  const s = range(single(13), 11, items);
  expect(targets(s)).toEqual([11, 12, 13]);
  expect(s.anchor).toBe(13);
  expect(s.active).toBe(11);
});

test("range without anchor", () => expect(targets(range(EMPTY, 12, items))).toEqual([12]));

test("extendTo grows and shrinks from the anchor", () => {
  const s = extendTo(single(11), 3, items);
  expect(targets(s)).toEqual([11, 12, 13]);
  expect(targets(extendTo(s, 2, items))).toEqual([11, 12]);
});

test("all keeps active", () => {
  const s = all(single(12), items);
  expect(s.set.size).toBe(5);
  expect(s.active).toBe(12);
  expect(all(single(99), items).active).toBe(10);
});

test("onlyActive", () => expect(targets(onlyActive(all(single(12), items)))).toEqual([12]));

test("prune drops hidden, replaces active", () => {
  const s = prune(toggle(single(10), 12, items), [11, 12]);
  expect(targets(s)).toEqual([12]);
  expect(prune(single(10), [11, 12]).active).toBe(11);
  expect(prune(single(10), []).active).toBeNull();
});

test("prune returns the same object when nothing changes", () => {
  const s = toggle(single(10), 12, items);
  expect(prune(s, items)).toBe(s);
});

test("prune selects the first photo when photos come back after an empty filter", () => {
  const none = prune(single(10), []);
  expect(targets(none)).toEqual([]);
  expect(targets(prune(none, items))).toEqual([10]);
  expect(prune(EMPTY, [])).toBe(EMPTY);
});

// issue #181：按 X 后当前照片从列表里消失，不能跳回第一张。
// Marking the current photo can hide it: stay where the user was, never jump to the first photo.
describe("prune keeps the place when the current photo is hidden (#181)", () => {
  test("a filter hides it: the next photo, or the one before at the end", () => {
    expect(prune(single(12), [10, 11, 13, 14], items).active).toBe(13);
    expect(prune(single(12), [10, 14], items).active).toBe(14);
    expect(prune(single(14), [10, 11, 12], items).active).toBe(12);
  });

  test("rejecting a collapsed burst's cover selects that burst's new cover", () => {
    const entries = Array.from({ length: 12 }, (_, i) => ({ rel: `P${10 + i}.ORF`, kind: "image" as const }));
    // 3 组连拍，每组 4 张 / Three bursts of four frames, 50 ms apart.
    const taken = entries.map((_, i) => `2026:12:20 10:00:${10 + Math.floor(i / 4) * 10}.${String((i % 4) * 50).padStart(3, "0")}`);
    const base = entries.map((_, i) => i);
    const listing = (flags: Record<number, number>) => {
      const stacks = detectBurstStacks(base, entries, taken, (i) => ({ rating: 0, pick: flags[i] ?? 0 }), { fps: 10, minCount: 4 });
      const coverOf = (i: number) => stacks.find((st) => st.members.includes(i))?.coverIndex;
      return { shown: buildStackedTiles(base, stacks, new Set()).map((t) => t.index), coverOf };
    };
    const before = listing({ 4: 1 });
    expect(before.shown).toEqual([0, 4, 8]);
    const after = listing({ 4: 1, 8: -1 });
    expect(after.shown).toEqual([0, 4, 9]);
    expect(prune(single(8), after.shown, before.shown, after.coverOf).active).toBe(9);
  });

  test("a cover that is not shown is ignored", () => {
    expect(prune(single(12), [10, 11, 13], items, () => 99).active).toBe(13);
  });
});

test("contextPick", () => {
  const s = toggle(single(10), 12, items);
  const kept = contextPick(s, 10);
  expect(targets(kept)).toEqual([10, 12]);
  expect(kept.active).toBe(10);
  expect(targets(contextPick(s, 13))).toEqual([13]);
});

test("isMulti", () => {
  expect(isMulti(single(1))).toBe(false);
  expect(isMulti(toggle(single(10), 12, items))).toBe(true);
});

test("setActive keeps the set when the photo is in it", () => {
  const s = toggle(single(10), 12, items);
  const a = setActive(s, 10);
  expect(targets(a)).toEqual([10, 12]);
  expect(a.active).toBe(10);
  expect(targets(setActive(s, 13))).toEqual([13]);
});

test("toggle never removes the last selected photo", () => {
  const s = single(10);
  expect(toggle(s, 10, items)).toBe(s);
});

test("pickModsOf: Mac ctrl-click is a right click, not a toggle", () => {
  const ev = (o: Partial<{ metaKey: boolean; ctrlKey: boolean; shiftKey: boolean }>) => ({ metaKey: false, ctrlKey: false, shiftKey: false, ...o });
  expect(pickModsOf(ev({ ctrlKey: true }), true)).toBeNull();
  expect(pickModsOf(ev({ metaKey: true }), true)).toEqual({ meta: true, shift: false });
  expect(pickModsOf(ev({ ctrlKey: true }), false)).toEqual({ meta: true, shift: false });
  expect(pickModsOf(ev({ metaKey: true }), false)).toEqual({ meta: false, shift: false });
});

test("restorePos picks next item in filtered list after deletion", () => {
  // Filtered view had entries [2, 5, 9]; user deleted pos 1 (entry 5).
  // After reload, filtered items become [2, 8] (old entry 9 shifted to index 8).
  const after = restorePos([2, 8], 1);
  expect(after.active).toBe(8);
  expect(targets(after)).toEqual([8]);

  // Deleting the last filtered item falls back to the previous one.
  expect(restorePos([2], 1).active).toBe(2);

  // Empty filtered list yields EMPTY.
  expect(restorePos([], 0)).toBe(EMPTY);
});

describe("keepSelection / restoreKept", () => {
  const before = [{ rel: "b.nef" }, { rel: "c.nef" }, { rel: "d.nef" }];
  const kept = keepSelection({ active: 1, anchor: 1, set: new Set([1, 2]) }, before);

  it("follows the photos when a new file sorts in before them", () => {
    const after = [{ rel: "a.nef" }, ...before];
    expect(restoreKept(kept, after, [0, 1, 2, 3], 1)).toEqual({ active: 2, anchor: 2, set: new Set([2, 3]) });
  });

  it("falls back to the position when the current photo is gone", () => {
    expect(restoreKept(kept, [before[0], before[2]], [0, 1], 1)).toEqual(single(1));
  });
});

describe("the single view stays within a burst or a selection", () => {
  const burst = [11, 12, 13];
  const opened = openInLoupe(single(12), 12, burst);

  it("limits ←/→ to the burst, while actions apply to one photo", () => {
    expect(loupeItems(opened, items)).toEqual(burst);
    expect(markTargets(opened, "loupe")).toEqual([12]);
    expect(targets(opened)).toEqual([12]);
  });

  it("limits ←/→ to a multi-selection brought in from the grid, and keeps it while moving", () => {
    const s = openInLoupe({ active: 10, anchor: 10, set: new Set([10, 13]) }, 10, burst);
    expect(loupeItems(s, items)).toEqual([10, 13]);
    expect(targets(moveInLoupe(s, 13))).toEqual([10, 13]);
    expect(markTargets(moveInLoupe(s, 13), "loupe")).toEqual([13]);
  });

  it("is over once a photo outside is clicked", () => {
    expect(loupeItems(moveInLoupe(opened, 13), items)).toEqual(burst);
    expect(moveInLoupe(opened, 14)).toEqual(single(14));
    expect(loupeItems(moveInLoupe(opened, 14), items)).toBe(items);
  });

  it("covers the whole list when there is nothing to move to inside", () => {
    expect(loupeItems(single(12), items)).toBe(items);
    expect(loupeItems(EMPTY, items)).toBe(items);
    // The burst was collapsed again: only its cover is listed.
    expect(loupeItems(opened, [10, 12, 14])).toEqual([10, 12, 14]);
  });

  it("does not limit a selection made in the single view, whose end returns to the burst", () => {
    const s = { ...pickedInLoupe(extendTo(opened, 3, items)), scope: opened.scope };
    expect(loupeItems(s, items)).toEqual(burst);
    expect(targets(moveInLoupe(s, 11))).toEqual([11]);
    expect(loupeItems(moveInLoupe(s, 11), items)).toEqual(burst);
  });
});

describe("selectionAfterRemoval", () => {
  const burst = [11, 12, 13];
  const at = (idx: number) => openInLoupe(single(idx), idx, burst);
  const after = (s: ReturnType<typeof single>, removed: number[], collapsed?: number[]) =>
    selectionAfterRemoval(s, new Set(removed), items, loupeItems(s, items), collapsed);

  it("goes to the next photo of the burst, at its end to the one before, never out of it", () => {
    expect(after(at(12), [12]).active).toBe(13);
    expect(after(at(13), [13]).active).toBe(12);
    expect(loupeItems(after(at(13), [13]), [10, 11, 12, 14])).toEqual([11, 12]);
  });

  it("leaves the burst only when nothing of it is left", () => {
    expect(after(at(12), burst).active).toBe(14);
  });

  it("stays on a collapsed burst whose cover was deleted, moves on when all of it was", () => {
    const tiles = [10, 12, 14];
    const s = single(12);
    expect(selectionAfterRemoval(s, new Set([12]), tiles, tiles, burst).active).toBe(11);
    expect(selectionAfterRemoval(s, new Set(burst), tiles, tiles, burst).active).toBe(14);
  });

  it("keeps the current photo when others are removed, and copes with none left", () => {
    expect(after(single(12), [10]).active).toBe(12);
    expect(after(single(12), items)).toBe(EMPTY);
    expect(after(EMPTY, [10])).toBe(EMPTY);
  });

  it("keeps the rest of a selection", () => {
    const s = after({ active: 11, anchor: 11, set: new Set(burst) }, [11]);
    expect(s.active).toBe(12);
    expect(targets(s)).toEqual([12, 13]);
  });

  it("finds the photo again after the refresh: in its burst, or as the new cover", () => {
    const entries = items.map((i) => ({ rel: `${i}.nef` }));
    const byPos = [0, 1, 2, 3, 4];
    const s = openInLoupe(single(2), 2, [1, 2, 3]);
    const kept = keepSelection(selectionAfterRemoval(s, new Set([2]), byPos, loupeItems(s, byPos)), entries);
    const listed = entries.filter((_, i) => i !== 2);
    const back = restoreKept(kept, listed, [0, 1, 2, 3], 2);
    expect(back.active).toBe(2);
    expect(loupeItems(back, [0, 1, 2, 3])).toEqual([1, 2]);
    // Collapsed: 13.nef (2) sits under the new cover 11.nef (1).
    expect(restoreKept(kept, listed, [0, 1, 3], 2, (i) => (i === 2 ? 1 : undefined))).toEqual(single(1));
  });
});

describe("markTargets (#189)", () => {
  const picked = pickedInLoupe(extendTo(single(11), 3, items));

  it("marks every photo of a multi-selection made in the single view", () => {
    expect(markTargets(picked, "loupe")).toEqual([11, 12, 13]);
    expect(markTargets(pickedInLoupe(toggle(single(10), 13, items)), "loupe")).toEqual([10, 13]);
  });

  it("marks only the current photo when the selection came from the grid", () => {
    expect(markTargets(all(single(12), items), "loupe")).toEqual([12]);
  });

  it("marks the whole selection in the grid, one photo in compare", () => {
    expect(markTargets(all(single(12), items), "grid")).toEqual(items);
    expect(markTargets(picked, "compare")).toEqual([13]);
    expect(markTargets(EMPTY, "loupe")).toEqual([]);
  });

  it("is over after a plain move, or a new selection in the grid", () => {
    expect(markTargets(single(12), "loupe")).toEqual([12]);
    expect(markTargets(range(picked, 14, items), "loupe")).toEqual([14]);
    expect(markTargets(onlyActive(picked), "loupe")).toEqual([13]);
  });

  it("survives a filter change and a folder refresh", () => {
    expect(markTargets(prune(picked, [10, 12, 13]), "loupe")).toEqual([12, 13]);
    const entries = items.map((i) => ({ rel: `${i}.nef` }));
    const s = pickedInLoupe(extendTo(single(1), 3, [0, 1, 2, 3, 4]));
    expect(markTargets(restoreKept(keepSelection(s, entries), entries, [0, 1, 2, 3, 4], 0), "loupe")).toEqual([1, 2, 3]);
  });
});

describe("picking in the grid", () => {
  const plain = { meta: false, shift: false };

  // Pressing is also how a drag starts, so it must not drop the selection (issue #189).
  it("keeps a multi-selection when one of its photos is pressed, and picks it on click", () => {
    expect(picksOn("press", plain, true)).toBe(false);
    expect(picksOn("click", plain, true)).toBe(true);
  });

  it("picks on press everywhere else, and only once", () => {
    for (const [mods, inMulti] of [
      [plain, false],
      [{ meta: true, shift: false }, true],
      [{ meta: false, shift: true }, true],
      [{ meta: true, shift: false }, false],
    ] as const) {
      expect(picksOn("press", mods, inMulti)).toBe(true);
      expect(picksOn("click", mods, inMulti)).toBe(false);
    }
  });
});
