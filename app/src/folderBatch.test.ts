import { describe, expect, it, vi } from "vitest";
import type { FolderCopyVerifyReport, FolderMovePreflight } from "./api";
import {
  canMoveInto,
  hasNameClash,
  moveFolders,
  NO_FOLDERS,
  rangeFolders,
  removeCopied,
  toggleFolder,
  topmostFolders,
  visibleSelection,
  type BatchMoveDeps,
  type TreeRow,
} from "./folderBatch";

const row = (path: string, movable = true): TreeRow => ({ key: `k:${path}`, path, movable });
const ROWS = [row("/d", false), row("/d/a"), row("/d/a/x"), row("/d/b"), row("/d/c")];
const paths = (s: { paths: ReadonlySet<string> }) => [...s.paths].sort();

const item = (src: string, over: Partial<FolderMovePreflight> = {}): FolderMovePreflight => ({
  src,
  dest: `/to/${src.split("/").pop()}`,
  sameVolume: true,
  fileCount: 1,
  dirCount: 0,
  totalBytes: 1,
  targetExists: false,
  targetIsDir: false,
  targetFileCount: 0,
  suggestedRenameDest: null,
  ...over,
});
const report = (src: string): FolderCopyVerifyReport => ({
  src, dest: `/to${src}`, verifiedFiles: 1, skippedFiles: 0, verifiedDirs: 0, totalBytes: 1, verified: [],
});
const deps = (over: Partial<BatchMoveDeps> = {}): BatchMoveDeps => ({
  assertFree: () => {},
  moveSame: async (src) => ({ dest: `/to${src}`, movedFiles: 1, skippedFiles: 0, sourceRemoved: true }),
  copyVerify: async (src) => report(src),
  cancelled: () => false,
  onItem: () => {},
  errorText: (e) => (e as Error).message,
  ...over,
});

describe("selecting folders", () => {
  it("toggles folders and ignores drives", () => {
    let s = toggleFolder(NO_FOLDERS, ROWS, "k:/d/a", null);
    s = toggleFolder(s, ROWS, "k:/d/c", null);
    expect(paths(s)).toEqual(["/d/a", "/d/c"]);
    expect(toggleFolder(s, ROWS, "k:/d", null)).toBe(s);
    expect(paths(toggleFolder(s, ROWS, "k:/d/a", null))).toEqual(["/d/c"]);
  });

  it("starts with the open folder when it is a sibling, never with a parent", () => {
    expect(paths(toggleFolder(NO_FOLDERS, ROWS, "k:/d/b", "/d/a"))).toEqual(["/d/a", "/d/b"]);
    expect(paths(toggleFolder(NO_FOLDERS, ROWS, "k:/d/a/x", "/d/a"))).toEqual(["/d/a/x"]);
  });

  it("selects a range and keeps its start", () => {
    const s = rangeFolders(NO_FOLDERS, ROWS, "k:/d/c", "/d/b");
    expect(paths(s)).toEqual(["/d/b", "/d/c"]);
    expect(paths(rangeFolders(s, ROWS, "k:/d/a", null))).toEqual(["/d/a", "/d/a/x", "/d/b"]);
  });

  it("drops folders that are no longer visible", () => {
    const s = { paths: new Set(["/d/a", "/d/a/x"]), anchor: null };
    expect(visibleSelection(s, ROWS.filter((r) => r.path !== "/d/a/x"))).toEqual(["/d/a"]);
  });

  it("keeps only the outermost folders", () => {
    expect(topmostFolders(["/d/a", "/d/a/x", "/d/ab"])).toEqual(["/d/a", "/d/ab"]);
    expect(topmostFolders(["D:\\a\\x", "D:\\a"])).toEqual(["D:\\a"]);
  });
});

describe("where folders can go", () => {
  it("refuses a selected folder, its inside, and where all of them already are", () => {
    expect(canMoveInto(["/d/a", "/d/b"], "/d/a/x")).toBe(false);
    expect(canMoveInto(["/d/a", "/d/b"], "/d/b")).toBe(false);
    expect(canMoveInto(["/d/a", "/d/b"], "/d")).toBe(false);
    expect(canMoveInto(["/d/a/x", "/d/b"], "/d")).toBe(true);
  });

  it("notices names that clash with the destination or each other", () => {
    expect(hasNameClash([item("/1/a"), item("/2/b")])).toBe(false);
    expect(hasNameClash([item("/1/a"), item("/2/A")])).toBe(true);
    expect(hasNameClash([item("/1/a", { targetExists: true })])).toBe(true);
  });
});

describe("moveFolders", () => {
  it("goes on after a failure and reports it", async () => {
    const r = await moveFolders([item("/a"), item("/b"), item("/c")], "rename", deps({
      assertFree: (p) => { if (p === "/b") throw new Error("in use"); },
    }));
    expect(r.outcomes.map((o) => [o.src, o.status, o.message])).toEqual([
      ["/a", "moved", undefined], ["/b", "failed", "in use"], ["/c", "moved", undefined],
    ]);
  });

  it("only copies across drives and leaves the originals", async () => {
    const r = await moveFolders([item("/a", { sameVolume: false }), item("/b")], "rename", deps());
    expect(r.copied.map((c) => c.src)).toEqual(["/a"]);
    expect(r.outcomes.map((o) => o.src)).toEqual(["/b"]);
  });

  it("stops on cancel but keeps what was copied", async () => {
    let cancelled = false;
    const copyVerify = vi.fn(async (src: string) => {
      if (src === "/b") { cancelled = true; throw new Error("cancelled"); }
      return report(src);
    });
    const items = ["/a", "/b", "/c"].map((p) => item(p, { sameVolume: false }));
    const r = await moveFolders(items, "rename", deps({ copyVerify, cancelled: () => cancelled }));
    expect(r.copied.map((c) => c.src)).toEqual(["/a"]);
    expect(r.outcomes.map((o) => [o.src, o.status])).toEqual([["/b", "cancelled"], ["/c", "cancelled"]]);
    expect(copyVerify).toHaveBeenCalledTimes(2);
  });

  it("never merges into a file", async () => {
    const moveSame = vi.fn(deps().moveSame);
    await moveFolders(
      [item("/a", { targetExists: true }), item("/b", { targetExists: true, targetIsDir: true })],
      "merge",
      deps({ moveSame }),
    );
    expect(moveSame.mock.calls).toEqual([["/a", "rename"], ["/b", "merge"]]);
  });
});

describe("removeCopied", () => {
  it("keeps an original that cannot be removed", async () => {
    const out = await removeCopied([report("/a"), report("/b"), report("/c")], {
      assertFree: () => {},
      errorText: (e) => (e as Error).message,
      remove: async (r) => {
        if (r.src === "/a") throw new Error("no trash");
        return { removed: 1, changed: r.src === "/b" ? 1 : 0, sourceRemoved: r.src === "/c" };
      },
    });
    expect(out.map((o) => o.status)).toEqual(["kept", "partial", "moved"]);
  });
});
