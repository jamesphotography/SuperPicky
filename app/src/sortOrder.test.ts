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
