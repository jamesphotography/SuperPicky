import { describe, expect, it } from "vitest";
import type { SuperPickyRunOutcome, SuperPickyRunOptions } from "./api";
import {
  folderAction,
  planStart,
  rerunsEverything,
  shareChange,
  type SpStartEntry,
  folderKey,
  folderState,
  folderWasTouched,
  foldersOverlap,
  mergeFolders,
  overallProgress,
  runOptionsFor,
  sharedOptionsFrom,
  toFolderLayout,
  runQueue,
  validateNewFolder,
} from "./spQueue";
import type { SpFolderResult, SpQueueItem } from "./spQueue";

describe("folderKey", () => {
  it("unifies separators and strips trailing slashes", () => {
    expect(folderKey("/p/a/", "linux")).toBe("/p/a");
    expect(folderKey("D:\\Photos\\Trip\\", "windows")).toBe("d:/photos/trip");
  });

  it("keeps root paths", () => {
    expect(folderKey("/", "linux")).toBe("/");
    expect(folderKey("C:/", "windows")).toBe("c:/");
  });

  it("lowercases only on Windows and mac", () => {
    expect(folderKey("/Photos/A", "mac")).toBe("/photos/a");
    expect(folderKey("/Photos/A", "linux")).toBe("/Photos/A");
  });
});

describe("foldersOverlap", () => {
  it("matches equal, parent and child folders", () => {
    expect(foldersOverlap("/p/a", "/p/a", "linux")).toBe(true);
    expect(foldersOverlap("/p/a", "/p/a/sub", "linux")).toBe(true);
    expect(foldersOverlap("/p/a/sub", "/p/a", "linux")).toBe(true);
  });

  it("does not match sibling prefixes", () => {
    expect(foldersOverlap("/p/ab", "/p/a", "linux")).toBe(false);
  });

  it("ignores trailing separators", () => {
    expect(foldersOverlap("/p/a/", "/p/a", "linux")).toBe(true);
  });

  it("is case-insensitive on Windows and mac but not on Linux", () => {
    expect(foldersOverlap("D:\\Photos\\Trip", "d:\\photos\\trip\\Sub", "windows")).toBe(true);
    expect(foldersOverlap("/Volumes/A", "/volumes/a", "mac")).toBe(true);
    expect(foldersOverlap("/Volumes/A", "/volumes/a", "linux")).toBe(false);
  });

  it("never matches across different Windows drives", () => {
    expect(foldersOverlap("C:\\x", "D:\\x", "windows")).toBe(false);
    expect(foldersOverlap("C:\\", "D:\\x", "windows")).toBe(false);
  });

  it("treats root folders as overlapping any descendant", () => {
    expect(foldersOverlap("/", "/p/a", "linux")).toBe(true);
    expect(foldersOverlap("/p/a", "/", "mac")).toBe(true);
    expect(foldersOverlap("C:/", "C:/Photos/Day1", "windows")).toBe(true);
    expect(foldersOverlap("c:\\photos", "C:\\", "windows")).toBe(true);
  });
});

describe("validateNewFolder", () => {
  it("rejects a folder already in the list", () => {
    expect(validateNewFolder(["/p/a"], "/p/a/", "linux")).toEqual({ code: "duplicate" });
  });

  it("rejects an overlap and names the existing folder as given", () => {
    expect(validateNewFolder(["/p/a", "/p/b"], "/p/a/sub", "linux")).toEqual({
      code: "overlap",
      with: "/p/a",
    });
  });

  it("checks duplicates before overlaps", () => {
    expect(validateNewFolder(["/p/a/sub", "/p/a"], "/p/a", "linux")).toEqual({ code: "duplicate" });
  });

  it("accepts a new folder", () => {
    expect(validateNewFolder(["/p/a"], "/p/b", "linux")).toBeNull();
  });
});

describe("mergeFolders", () => {
  it("preserves order and deduplicates incoming folders", () => {
    const res = mergeFolders(["/p/a"], ["/p/b", "/p/a/", "/p/c", "/p/b"], "linux");
    expect(res.next).toEqual(["/p/a", "/p/b", "/p/c"]);
    expect(res.accepted).toEqual(["/p/b", "/p/c"]);
    expect(res.rejected).toEqual([
      { code: "duplicate", dir: "/p/a/" },
      { code: "duplicate", dir: "/p/b" },
    ]);
  });

  it("replaces an empty parent folder with its subfolders in order", () => {
    const res = mergeFolders(
      ["/trip"],
      ["/trip/day1", "/trip/day2", "/trip/day1/sub"],
      "linux",
      "/trip",
    );
    expect(res.next).toEqual(["/trip/day1", "/trip/day2"]);
    expect(res.accepted).toEqual(["/trip/day1", "/trip/day2"]);
    expect(res.rejected).toEqual([{ code: "overlap", with: "/trip/day1", dir: "/trip/day1/sub" }]);
  });

  it("turns a single subfolder replacement into a single-folder list", () => {
    const res = mergeFolders(["/trip"], ["/trip/only"], "mac", "/trip");
    expect(res.next).toEqual(["/trip/only"]);
    expect(res.accepted).toEqual(["/trip/only"]);
    expect(res.rejected).toEqual([]);
  });

  it("keeps existing list if nothing is accepted when removing a parent", () => {
    const res = mergeFolders(["/trip"], [], "linux", "/trip");
    expect(res.next).toEqual(["/trip"]);
    expect(res.accepted).toEqual([]);
  });

  it("lets a new folder take the place of one that cannot be culled", () => {
    // 磁盘根目录不能选片，不该挡住它下面的照片文件夹 / a drive root must not shut out the folders under it
    const res = mergeFolders(["C:\\", "D:\\a"], ["C:\\Photos\\trip", "C:\\Photos\\day2"], "windows", undefined, ["C:\\"]);
    expect(res.next).toEqual(["D:\\a", "C:\\Photos\\trip", "C:\\Photos\\day2"]);
    expect(res.rejected).toEqual([]);
    // 反过来，空的子文件夹也不挡上级；再加一次同一个文件夹等于重新扫描
    // An empty subfolder does not shut out its parent; adding the same folder again rescans it
    expect(mergeFolders(["/p/empty"], ["/p"], "linux", undefined, ["/p/empty"]).next).toEqual(["/p"]);
    expect(mergeFolders(["/p/empty"], ["/p/empty"], "linux", undefined, ["/p/empty"]).accepted).toEqual(["/p/empty"]);
  });

  it("keeps the unusable folder when the new one is rejected because of another", () => {
    const res = mergeFolders(["/p", "/p/a"], ["/p/a/sub"], "linux", undefined, ["/p"]);
    expect(res.next).toEqual(["/p", "/p/a"]);
    expect(res.rejected).toEqual([{ code: "overlap", with: "/p/a", dir: "/p/a/sub" }]);
  });
});

describe("folderState", () => {
  it("maps the four engine-status combinations", () => {
    expect(folderState({ hasReportDb: false, hasCheckpoint: false })).toBe("fresh");
    expect(folderState({ hasReportDb: true, hasCheckpoint: false })).toBe("processed");
    expect(folderState({ hasReportDb: false, hasCheckpoint: true })).toBe("resume");
    expect(folderState({ hasReportDb: true, hasCheckpoint: true })).toBe("resume");
  });
});

describe("folderAction", () => {
  it("maps every state with and without reprocessAll", () => {
    expect(folderAction("fresh", false)).toBe("process");
    expect(folderAction("fresh", true)).toBe("process");
    expect(folderAction("resume", false)).toBe("resume");
    expect(folderAction("resume", true)).toBe("resume");
    expect(folderAction("processed", false)).toBe("skip");
    expect(folderAction("processed", true)).toBe("reprocess");
  });

  it("culls only the new photos of a processed folder unless a full rerun was chosen", () => {
    expect(folderAction("processed", false, 3)).toBe("incremental");
    expect(folderAction("processed", true, 3)).toBe("reprocess");
    expect(folderAction("resume", false, 3)).toBe("resume");
  });
});

describe("planStart", () => {
  const entry = (dir: string, over: Partial<SpStartEntry> = {}): SpStartEntry => ({
    dir,
    resumable: false,
    processed: null,
    total: 10,
    rerun: false,
    ...over,
  });
  const culled = (n: number, manual = 0) => ({ existing: 10 - n, new: n, manual });

  it("starts a fresh folder and an incremental one without asking", () => {
    const plan = planStart([entry("/a"), entry("/b", { processed: culled(2, 5) })]);
    expect(plan.items).toEqual([
      { dir: "/a", action: "process", photos: 10 },
      { dir: "/b", action: "incremental", photos: 2 },
    ]);
    expect(plan.confirm).toBeNull();
  });

  it("asks before clearing results, counting the manual ratings that would be lost", () => {
    const plan = planStart([
      entry("/a", { processed: culled(0, 4), rerun: true }),
      entry("/b", { processed: culled(1, 2), rerun: true }),
      entry("/c"),
    ]);
    expect(plan.items.map((i) => i.action)).toEqual(["reprocess", "reprocess", "process"]);
    expect(plan.confirm).toEqual({ folders: 2, photos: 20, manual: 6, unrecorded: [] });
  });

  it("resets folders without records first, and always asks", () => {
    const plan = planStart([
      entry("/a", { unrecorded: ["3星_优选", "2星_良好"] }),
      entry("/b", { unrecorded: ["3星_优选"] }),
      entry("/c"),
    ]);
    expect(plan.items.map((i) => i.action)).toEqual(["reprocess", "reprocess", "process"]);
    expect(plan.confirm).toEqual({ folders: 2, photos: 20, manual: 0, unrecorded: ["3星_优选", "2星_良好"] });
  });

  it("offers a confirmed full rerun when every folder is already done", () => {
    const plan = planStart([entry("/a", { processed: culled(0, 1) })]);
    expect(plan.items).toEqual([{ dir: "/a", action: "reprocess", photos: 10 }]);
    expect(plan.confirm).toEqual({ folders: 1, photos: 10, manual: 1, unrecorded: [] });
  });

  it("skips finished folders when others still have work", () => {
    const plan = planStart([entry("/a", { processed: culled(0) }), entry("/b")]);
    expect(plan.items.map((i) => [i.action, i.photos])).toEqual([["skip", 0], ["process", 10]]);
    expect(plan.confirm).toBeNull();
  });

  it("resumes a stopped folder without asking", () => {
    const plan = planStart([entry("/a", { resumable: true, processed: culled(3) })]);
    expect(plan.items[0].action).toBe("resume");
    expect(plan.confirm).toBeNull();
  });

  it("starts over, after asking, when the user chose a full rerun of a stopped folder", () => {
    const plan = planStart([
      entry("/a", { resumable: true, processed: culled(3, 2), rerun: true }),
      entry("/b", { resumable: true, rerun: true }),
      entry("/c", { resumable: true }),
    ]);
    expect(plan.items.map((i) => i.action)).toEqual(["reprocess", "reprocess", "resume"]);
    expect(plan.confirm).toEqual({ folders: 2, photos: 20, manual: 2, unrecorded: [] });
  });
});

describe("shareChange", () => {
  const entry = (dir: string, over: Partial<SpStartEntry> = {}): SpStartEntry => ({
    dir,
    resumable: false,
    processed: { existing: 8, new: 2 },
    total: 10,
    rerun: false,
    previousShare: 35,
    ...over,
  });

  it("reports folders where only new photos would be culled with another share", () => {
    const entries = [entry("/a"), entry("/b", { previousShare: 50 }), entry("/c", { previousShare: 75 })];
    expect(shareChange(entries, 75)).toEqual({ dirs: ["/a", "/b"], previous: [35, 50], shareFolders: 2, now: 75, formulaDirs: [] });
  });

  it("treats 0% as a real share", () => {
    expect(shareChange([entry("/a", { previousShare: 0 })], 35)?.previous).toEqual([0]);
    expect(shareChange([entry("/a")], 0)?.now).toBe(0);
  });

  it("stays silent when nothing is mixed: same share, unknown share, full rerun, resume, all done, V1", () => {
    expect(shareChange([entry("/a")], 35)).toBeNull();
    expect(shareChange([entry("/a", { previousShare: null }), entry("/b", { previousShare: undefined })], 75)).toBeNull();
    expect(shareChange([entry("/a", { rerun: true })], 75)).toBeNull();
    expect(shareChange([entry("/a", { resumable: true })], 75)).toBeNull();
    expect(shareChange([entry("/a", { processed: { existing: 10, new: 0 } })], 75)).toBeNull();
    expect(shareChange([entry("/a")], null)).toBeNull();
  });

  it("reports folders rated with the older ranking formula, with or without a share change", () => {
    const old = { olderFormula: true };
    expect(shareChange([entry("/a", old), entry("/b")], 35)).toEqual({
      dirs: ["/a"], previous: [], shareFolders: 0, now: 35, formulaDirs: ["/a"],
    });
    expect(shareChange([entry("/a", old), entry("/b")], 75)).toEqual({
      dirs: ["/a", "/b"], previous: [35], shareFolders: 2, now: 75, formulaDirs: ["/a"],
    });
  });

  it("ignores the formula when it cannot mix stars: aesthetics only both times, full rerun, V1", () => {
    const old = { olderFormula: true };
    expect(shareChange([entry("/a", { ...old, previousShare: 100 })], 100)).toBeNull();
    expect(shareChange([entry("/a", { ...old, rerun: true })], 35)).toBeNull();
    expect(shareChange([entry("/a", old)], null)).toBeNull();
  });
});

describe("runOptionsFor", () => {
  const shared = { organize: true, autoIdentify: false, flight: true };

  it("passes the deep-folder confirmation only to a reset", () => {
    expect(runOptionsFor("reprocess", shared, true)?.allowDeepReset).toBe(true);
    expect(runOptionsFor("reprocess", shared)).not.toHaveProperty("allowDeepReset");
    expect(runOptionsFor("process", shared, true)).not.toHaveProperty("allowDeepReset");
  });

  it("returns null for skip", () => {
    expect(runOptionsFor("skip", shared)).toBeNull();
  });

  it("carries shared options and sets resume for resume", () => {
    expect(runOptionsFor("resume", shared)).toEqual({
      organize: true,
      autoIdentify: false,
      flight: true,
      resume: true,
    });
  });

  it("asks the engine for new photos only for incremental, never a reset", () => {
    expect(runOptionsFor("incremental", shared)).toEqual({
      organize: true,
      autoIdentify: false,
      flight: true,
      resume: false,
      incremental: true,
    });
  });

  it("sets resetFirst and clears resume for reprocess", () => {
    expect(runOptionsFor("reprocess", shared)).toEqual({
      organize: true,
      autoIdentify: false,
      flight: true,
      resume: false,
      resetFirst: true,
    });
  });

  it("clears resume for process and keeps a null flight value", () => {
    expect(runOptionsFor("process", shared)).toEqual({
      organize: true,
      autoIdentify: false,
      flight: true,
      resume: false,
    });
    expect(runOptionsFor("process", { ...shared, flight: null })).toEqual({
      organize: true,
      autoIdentify: false,
      flight: null,
      resume: false,
    });
  });
});

describe("overallProgress", () => {
  it("returns 0 when the total is 0", () => {
    expect(overallProgress(0, 0, 0)).toBe(0);
    expect(overallProgress(5, 5, 0)).toBe(0);
  });

  it("computes (doneBefore + currentDone) / total", () => {
    expect(overallProgress(10, 5, 20)).toBe(0.75);
    expect(overallProgress(0, 0, 10)).toBe(0);
  });

  it("clamps the result to 0..1", () => {
    expect(overallProgress(30, 5, 20)).toBe(1);
    expect(overallProgress(-5, -5, 20)).toBe(0);
  });
});

/** 构造假的引擎回执（仅测试用，绝不调用真引擎）。Build a fake engine outcome (test helper, never calls the real engine). */
function fakeOutcome(
  status: SuperPickyRunOutcome["status"],
  overrides: Partial<SuperPickyRunOutcome> = {},
): SuperPickyRunOutcome {
  return { status, reportDb: null, summary: null, stderrTail: "", forceKilled: false, ...overrides };
}

/** 构造一个队列项（仅测试用）。Build one queue entry (test helper). */
function queueItem(dir: string, action: SpQueueItem["action"], photos = 10): SpQueueItem {
  return { dir, action, photos };
}

describe("runQueue", () => {
  const shared = { organize: true, autoIdentify: false, flight: null };
  const three = [queueItem("/p/a", "process"), queueItem("/p/b", "process"), queueItem("/p/c", "process")];

  it("processes folders in order and continues after a failed one", async () => {
    const started: string[] = [];
    const start = async (dir: string) => {
      started.push(dir);
      return dir === "/p/b"
        ? fakeOutcome("failed", { stderrTail: "first line\nlast line\n" })
        : fakeOutcome("ok");
    };
    const results = await runQueue(three, shared, { start, isCancelled: () => false, onItem: () => {} });
    expect(started).toEqual(["/p/a", "/p/b", "/p/c"]);
    expect(results.map((r) => r.result)).toEqual(["done", "failed", "done"]);
    expect(results[1].error).toBe("last line");
    expect(results[0].outcome?.status).toBe("ok");
  });

  it("stops the whole queue when start throws", async () => {
    let startCount = 0;
    const start = async (dir: string) => {
      startCount += 1;
      if (dir === "/p/b") throw new Error("engine missing");
      return fakeOutcome("ok");
    };
    const results = await runQueue(three, shared, { start, isCancelled: () => false, onItem: () => {} });
    expect(startCount).toBe(2);
    expect(results.map((r) => r.result)).toEqual(["done", "failed", "not_started"]);
    expect(results[1].error).toBe("Error: engine missing");
  });

  it("marks the running folder stopped and the rest not_started when cancelled mid-run", async () => {
    let cancelled = false;
    let startCount = 0;
    const fired: SpQueueItem[] = [];
    const start = async () => {
      startCount += 1;
      if (startCount === 2) cancelled = true;
      // 第 1 项正常完成；第 2 项运行中被取消，引擎留断点返回 paused。
      // Entry 1 completes; entry 2 is cancelled mid-run and the engine returns paused.
      return startCount === 2 ? fakeOutcome("paused") : fakeOutcome("ok");
    };
    const results = await runQueue(three, shared, {
      start,
      isCancelled: () => cancelled,
      onItem: (_i, item) => {
        fired.push(item);
      },
    });
    expect(startCount).toBe(2);
    expect(results.map((r) => r.result)).toEqual(["done", "stopped", "not_started"]);
    // 未开始的项不触发 onItem：只有第 1、2 项的开始与结束共四次回调。
    // Never-started entries never fire onItem: only the two processed entries, start + end each.
    expect(fired.map((item) => item.dir)).toEqual(["/p/a", "/p/a", "/p/b", "/p/b"]);
    expect(fired[3].result).toBe("stopped");
  });

  it("records stopped even when the outcome is failed after cancellation (force-killed)", async () => {
    let cancelled = false;
    const start = async (dir: string) => {
      if (dir === "/p/b") {
        cancelled = true;
        return fakeOutcome("failed", { forceKilled: true, stderrTail: "killed by watchdog" });
      }
      return fakeOutcome("ok");
    };
    const results = await runQueue(three, shared, { start, isCancelled: () => cancelled, onItem: () => {} });
    expect(results.map((r) => r.result)).toEqual(["done", "stopped", "not_started"]);
    expect(results[1].error).toBeUndefined();
  });

  it("marks everything not_started when cancelled before the first entry", async () => {
    const start = async () => fakeOutcome("ok");
    const items = [queueItem("/p/a", "process"), queueItem("/p/b", "skip", 0)];
    const results = await runQueue(items, shared, { start, isCancelled: () => true, onItem: () => {} });
    expect(results.map((r) => r.result)).toEqual(["not_started", "not_started"]);
  });

  it("marks a skip folder without calling start", async () => {
    const started: string[] = [];
    const start = async (dir: string) => {
      started.push(dir);
      return fakeOutcome("ok");
    };
    const items = [queueItem("/p/a", "process"), queueItem("/p/b", "skip", 0), queueItem("/p/c", "resume")];
    const results = await runQueue(items, shared, { start, isCancelled: () => false, onItem: () => {} });
    expect(started).toEqual(["/p/a", "/p/c"]);
    expect(results.map((r) => r.result)).toEqual(["done", "skipped", "done"]);
    expect(results[1].photos).toBe(0);
  });

  it("runs at most one start at a time", async () => {
    let active = 0;
    let maxActive = 0;
    const start = async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 0));
      active -= 1;
      return fakeOutcome("ok");
    };
    await runQueue(three, shared, { start, isCancelled: () => false, onItem: () => {} });
    expect(maxActive).toBe(1);
  });

  it("passes resume / resetFirst options derived from each action", async () => {
    const seen: SuperPickyRunOptions[] = [];
    const start = async (_dir: string, options: SuperPickyRunOptions) => {
      seen.push(options);
      return fakeOutcome("ok");
    };
    const items = [
      queueItem("/p/a", "process"),
      queueItem("/p/b", "resume"),
      queueItem("/p/c", "reprocess"),
      queueItem("/p/d", "skip", 0),
    ];
    await runQueue(items, shared, { start, isCancelled: () => false, onItem: () => {} });
    expect(seen.map((o) => o.resume)).toEqual([false, true, false]);
    expect(seen.map((o) => o.resetFirst)).toEqual([undefined, undefined, true]);
    for (const options of seen) {
      expect(options.organize).toBe(true);
      expect(options.autoIdentify).toBe(false);
      expect(options.flight).toBeNull();
    }
  });

  it("fires onItem at the start and the end of every processed folder", async () => {
    const calls: Array<{ index: number; dir: string; result: SpFolderResult | undefined }> = [];
    const onItem = (index: number, item: SpQueueItem) => {
      calls.push({ index, dir: item.dir, result: item.result });
    };
    const items = [queueItem("/p/a", "process"), queueItem("/p/b", "skip", 0)];
    await runQueue(items, shared, { start: async () => fakeOutcome("ok"), isCancelled: () => false, onItem });
    expect(calls).toEqual([
      { index: 0, dir: "/p/a", result: undefined },
      { index: 0, dir: "/p/a", result: "done" },
      { index: 1, dir: "/p/b", result: undefined },
      { index: 1, dir: "/p/b", result: "skipped" },
    ]);
  });

  it("returns new items without mutating the input", async () => {
    const items = [queueItem("/p/a", "process")];
    const results = await runQueue(items, shared, {
      start: async () => fakeOutcome("ok"),
      isCancelled: () => false,
      onItem: () => {},
    });
    expect(results).not.toBe(items);
    expect(results[0]).not.toBe(items[0]);
    expect(items[0].result).toBeUndefined();
    expect(results[0].result).toBe("done");
  });
});

describe("sharedOptionsFrom", () => {
  const base = { birdidAuto: true, flightCheck: false };

  it("lets the layout setting decide whether photos are moved", () => {
    for (const layout of ["species-first", "rating-first"] as const) {
      const shared = sharedOptionsFrom({ ...base, folderLayout: layout });
      expect(shared).toEqual({ organize: true, autoIdentify: true, flight: false });
      expect(runOptionsFor("process", shared)?.organize).toBe(true);
    }
    expect(sharedOptionsFrom({ ...base, folderLayout: "flat" }).organize).toBe(false);
  });

  it("falls back to the engine's default layout for unknown values", () => {
    expect(["flat", "rating-first", "species-first", "x", null].map(toFolderLayout)).toEqual([
      "flat", "rating-first", "species-first", "species-first", "species-first",
    ]);
  });
});

describe("folderWasTouched", () => {
  // 停止或失败前可能已经打了一部分星级、搬了一部分照片，目录和照片都要刷新。
  // A stopped or failed run may already have rated or moved photos, so the views must reload.
  it("is true for every folder the engine ran on", () => {
    expect((["done", "stopped", "failed"] as const).map(folderWasTouched)).toEqual([true, true, true]);
    expect((["skipped", "not_started", undefined] as const).map(folderWasTouched)).toEqual([false, false, false]);
  });
});

describe("rerunsEverything", () => {
  const entry = (over: Partial<SpStartEntry> = {}): SpStartEntry => ({ dir: "/a", resumable: false, processed: null, total: 10, rerun: false, ...over });
  const done = { existing: 10, new: 0, manual: 0 };

  it("is true when Start would only cull finished folders again (#221)", () => {
    expect(rerunsEverything([entry({ processed: done })])).toBe(true);
    expect(rerunsEverything([entry({ processed: { ...done, new: 2 }, rerun: true })])).toBe(true);
  });

  it("is false while there is anything new to cull or resume, or nothing listed", () => {
    expect(rerunsEverything([])).toBe(false);
    expect(rerunsEverything([entry()])).toBe(false);
    expect(rerunsEverything([entry({ processed: { ...done, new: 2 } })])).toBe(false);
    expect(rerunsEverything([entry({ processed: done }), entry({ dir: "/b" })])).toBe(false);
    expect(rerunsEverything([entry({ processed: done, resumable: true })])).toBe(false);
  });
});
