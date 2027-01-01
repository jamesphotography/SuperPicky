import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Opened } from "./api";

const reviewSeen = vi.hoisted(() => vi.fn(async (_paths: string[]) => {}));
vi.mock("./api", () => ({ reviewSeen, reviewBatches: vi.fn(async () => []) }));

import {
  batchName, commonDir, countSeen, firstUnseen, folderRoots, insideFolder, isSeen, markSeen, reviewIdOfRoot, reviewOpened, seenKeys,
} from "./review";
import { entryPath } from "./entryPath";
import { fullPathOfEntry, isVirtualRoot } from "./collections";

const DAYS = ["/p/2026-12-26", "/p/2026-12-27"];
function opened(files: string[], seen: boolean[] = [], id = 3, dirs = DAYS): Opened {
  return {
    generation: 1,
    root: `batch://${id}`,
    kind: null,
    entries: files.map((rel) => ({ rel, size: 1, mtime: 1, ext: "nef", sidecars: [], hasDop: false, isVideo: rel.endsWith(".MP4") })),
    listMs: 0,
    review: { id, dirs, seen: files.map((_, i) => seen[i] ?? false) },
  };
}

beforeEach(() => {
  reviewSeen.mockClear();
  reviewOpened(null);
});

describe("batch roots", () => {
  it("knows its id and its folders", () => {
    expect(reviewIdOfRoot("batch://12")).toBe(12);
    expect(reviewIdOfRoot("/photos")).toBeNull();
    expect(folderRoots(opened([]))).toEqual(DAYS);
    expect(folderRoots({ ...opened([]), root: "/p", review: undefined })).toEqual(["/p"]);
    expect(isVirtualRoot("batch://1")).toBe(true);
    expect(isVirtualRoot("collection://quick")).toBe(true);
    expect(isVirtualRoot("/p")).toBe(false);
  });

  it("gives the real path of a photo", () => {
    const cur = opened(["/p/2026-12-27/A.NEF", "C:/p/B.NEF"]);
    expect(entryPath(cur, 0)).toBe("/p/2026-12-27/A.NEF");
    expect(entryPath(cur, 1)).toBe("C:/p/B.NEF");
    expect(fullPathOfEntry("batch://3", "/p/A.NEF")).toBe("/p/A.NEF");
    expect(entryPath({ ...cur, root: "C:\\p\\day", review: undefined, entries: [{ ...cur.entries[0], rel: "sub/A.NEF" }] }, 0)).toBe(
      "C:\\p\\day\\sub/A.NEF",
    );
  });

  it("tells what lies inside the open folder", () => {
    const batch = opened([]);
    expect(insideFolder("/p/2026-12-27/Robin", batch, false)).toBe(true);
    expect(insideFolder("/p", batch, true)).toBe(false);
    const plain = { ...batch, root: "/p", review: undefined };
    expect(insideFolder("/p", plain, false)).toBe(true);
    expect(insideFolder("/p/sub", plain, false)).toBe(false);
    expect(insideFolder("/p/sub", plain, true)).toBe(true);
  });

  it("finds the folder all days share", () => {
    expect(commonDir(DAYS)).toBe("/p");
    expect(commonDir(["/p/2026-12-26"])).toBe("/p/2026-12-26");
    expect(commonDir(["/p/a", "/p/ab"])).toBe("/p");
    expect(commonDir(["D:\\p\\a", "D:\\p\\b"])).toBe("D:\\p");
    expect(commonDir(["D:\\a", "E:\\b"])).toBe("");
  });

  it("is named after its days", () => {
    expect(batchName(["/p/2026-12-27"])).toBe("2026-12-27");
    expect(batchName(["/p/2026-12-27", "/p/2026-12-25", "/p/2026-12-26"])).toBe("12-25 ~ 12-27");
    expect(batchName(["/p/2025-12-31", "/p/2026-01-01"])).toBe("2025-12-31 ~ 2026-01-01");
    expect(batchName(["D:\\p\\Robins", "D:\\p\\2026-01-01"])).toBe("2026-01-01 +1");
  });

  it("reads the date from YYYY/MM/DD folders", () => {
    expect(batchName(["/p/2026/12/27"])).toBe("2026-12-27");
    expect(batchName(["D:\\p\\2026\\12\\27", "D:\\p\\2026\\12\\25"])).toBe("12-25 ~ 12-27");
    expect(batchName(["/p/2026/01/01", "/p/2025/12/31"])).toBe("2025-12-31 ~ 2026-01-01");
    // A folder that merely has a two-digit name keeps it.
    expect(batchName(["/p/trip/27"])).toBe("27");
  });
});

describe("what was seen", () => {
  it("starts from what the backend knows and grows", () => {
    const cur = opened(["/p/2026-12-26/A.NEF", "/p/2026-12-27/A.NEF", "/p/2026-12-27/V.MP4"], [true, false]);
    reviewOpened(cur);
    expect(countSeen(cur)).toEqual({ seen: 1, total: 2 });
    markSeen(cur, 1);
    markSeen(cur, 1);
    markSeen(cur, 2);
    expect(countSeen(cur)).toEqual({ seen: 2, total: 2 });
    expect(reviewSeen.mock.calls).toEqual([[["/p/2026-12-27/A.NEF"]]]);
  });

  it("keeps a photo seen after it moved to a subfolder, before the backend has caught up", () => {
    const before = opened(["/p/2026-12-27/A.NEF"]);
    reviewOpened(before);
    markSeen(before, 0);
    const after = opened(["/p/2026-12-27/Robin/a.nef"], [false]);
    reviewOpened(after);
    expect(isSeen(after, 0)).toBe(true);
    // Another batch starts from its own list.
    const other = opened(["/p/2026-12-27/A.NEF"], [false], 4);
    reviewOpened(other);
    expect(isSeen(other, 0)).toBe(false);
  });

  it("reports photos seen in an ordinary folder too, once each", () => {
    const plain = { ...opened(["A.NEF"]), root: "/p/2026-12-27", review: undefined };
    reviewOpened(plain);
    markSeen(plain, 0);
    markSeen(plain, 0);
    expect(reviewSeen.mock.calls).toEqual([[["/p/2026-12-27/A.NEF"]]]);
  });

  it("goes to the first photo not seen", () => {
    const cur = opened(["/p/2026-12-26/A.NEF", "/p/2026-12-26/B.MP4", "/p/2026-12-26/C.NEF", "/p/2026-12-26/D.NEF"], [true]);
    reviewOpened(cur);
    expect(firstUnseen(cur, [0, 1, 3, 2])).toBe(3);
    expect(firstUnseen(cur, [0])).toBe(0);
    expect(firstUnseen(cur, [])).toBeNull();
  });

  it("the unseen filter works from a snapshot, so photos do not vanish while being looked at", () => {
    const cur = opened(["/p/2026-12-26/A.NEF", "/p/2026-12-26/B.NEF"], [true]);
    reviewOpened(cur);
    const snapshot = seenKeys();
    markSeen(cur, 1);
    expect(snapshot.size).toBe(1);
    expect(seenKeys().size).toBe(2);
  });
});
