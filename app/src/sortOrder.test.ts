import { describe, expect, it } from "vitest";
import {
  SORT_ORDER_KEY,
  compareEntryIndices,
  loadSortOrder,
  saveSortOrder,
  sortEntryIndices,
  type SortableEntry,
} from "./sortOrder";

describe("sortOrder", () => {
  it("sorts by mtime ascending and breaks ties by filename", () => {
    const entries: SortableEntry[] = [
      { rel: "DSC_0001.NEF", mtime: 2000 },
      { rel: "DSC_0002.NEF", mtime: 1000 },
      { rel: "DSC_0003.NEF", mtime: 1000 },
      { rel: "DSC_0004.MOV", mtime: 1500 },
    ];
    expect(sortEntryIndices([0, 1, 2, 3], entries, "time")).toEqual([1, 2, 3, 0]);
    expect(sortEntryIndices([0, 1, 2, 3], entries, "name")).toEqual([0, 1, 2, 3]);
    expect(compareEntryIndices(entries, 1, 2, "time")).toBeLessThan(0);
  });

  it("places unknown mtime (0) at the end and orders them by filename", () => {
    const entries: SortableEntry[] = [
      { rel: "A.NEF", mtime: 0 },
      { rel: "B.NEF", mtime: 5000 },
      { rel: "C.NEF", mtime: 0 },
      { rel: "D.NEF", mtime: 1000 },
    ];
    expect(sortEntryIndices([0, 1, 2, 3], entries, "time")).toEqual([3, 1, 0, 2]);
  });

  it("interleaves files across subfolders by mtime in recursive mode", () => {
    const entries: SortableEntry[] = [
      { rel: "camA/DSC_0001.NEF", mtime: 1000 },
      { rel: "camA/DSC_0002.NEF", mtime: 3000 },
      { rel: "camB/IMG_0001.CR3", mtime: 2000 },
      { rel: "camB/IMG_0002.CR3", mtime: 2000 },
    ];
    expect(sortEntryIndices([0, 1, 2, 3], entries, "time")).toEqual([0, 2, 3, 1]);
  });

  it("persists sortOrder in storage under bv.sortOrder", () => {
    const map = new Map<string, string>();
    const storage = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => {
        map.set(k, v);
      },
    };
    expect(loadSortOrder(storage)).toBe("name");
    saveSortOrder("time", storage);
    expect(map.get(SORT_ORDER_KEY)).toBe("time");
    expect(loadSortOrder(storage)).toBe("time");
    map.set(SORT_ORDER_KEY, "invalid");
    expect(loadSortOrder(storage)).toBe("name");
  });
});

import { buildTimeKeys, compareEntryIndices as cmp, parseTaken } from "./sortOrder";

const order = (entries: { rel: string; mtime: number }[], taken?: (string | null)[], subset?: number[]) => {
  const keys = buildTimeKeys(entries, taken);
  const idx = subset ?? entries.map((_, i) => i);
  return [...idx].sort((a, b) => cmp(entries, a, b, "time", keys)).map((i) => entries[i].rel);
};

describe("time order with exports", () => {
  it("groups exports after their original", () => {
    const e = [
      { rel: "Z8A_8564-已增强-降噪.dng", mtime: 999 },
      { rel: "Z8A_8565.NEF", mtime: 2 },
      { rel: "Z8A_8564.NEF", mtime: 1 },
    ];
    expect(order(e)).toEqual(["Z8A_8564.NEF", "Z8A_8564-已增强-降噪.dng", "Z8A_8565.NEF"]);
  });
  it("shortest original wins", () => {
    const e = [
      { rel: "A-x-2.dng", mtime: 900 },
      { rel: "A-x.dng", mtime: 800 },
      { rel: "B.NEF", mtime: 5 },
      { rel: "A.NEF", mtime: 1 },
    ];
    expect(order(e)).toEqual(["A.NEF", "A-x-2.dng", "A-x.dng", "B.NEF"]);
  });
  it("a digit is not a separator", () => {
    const e = [
      { rel: "DSC_12.NEF", mtime: 1 },
      { rel: "DSC_1.NEF", mtime: 5 },
    ];
    expect(order(e)).toEqual(["DSC_12.NEF", "DSC_1.NEF"]);
  });
  it("no pairing across folders", () => {
    const e = [
      { rel: "b/X-edit.jpg", mtime: 900 },
      { rel: "a/X.NEF", mtime: 1 },
      { rel: "a/Y.NEF", mtime: 2 },
    ];
    expect(order(e)).toEqual(["a/X.NEF", "a/Y.NEF", "b/X-edit.jpg"]);
  });
  it("an export whose original is filtered out keeps the original's time", () => {
    const e = [
      { rel: "A.NEF", mtime: 1 },
      { rel: "B.NEF", mtime: 2 },
      { rel: "A-pano.dng", mtime: 900 },
    ];
    expect(order(e, undefined, [1, 2])).toEqual(["A-pano.dng", "B.NEF"]);
  });
  it("capture time overrides mtime", () => {
    const e = [
      { rel: "renamed.jpg", mtime: 9_000_000_000_000 },
      { rel: "A.NEF", mtime: 1 },
      { rel: "B.NEF", mtime: 2 },
    ];
    const taken = ["2025:02:25 07:00:01", "2025:02:25 07:00:00", "2025:02:25 07:00:02"];
    expect(order(e, taken)).toEqual(["A.NEF", "renamed.jpg", "B.NEF"]);
  });
  it("parseTaken reads local time and rejects junk", () => {
    expect(parseTaken("2025:02:25 07:08:09")).toBe(new Date(2025, 1, 25, 7, 8, 9).getTime());
    expect(parseTaken("0000:00:00 00:00:00")).toBeNull();
    expect(parseTaken("garbage")).toBeNull();
    expect(parseTaken(null)).toBeNull();
  });
});
