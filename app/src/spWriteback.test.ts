import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRatingWriteback, speciesLabel, type WritebackOutcome, type WritebackReport } from "./spWriteback";

const ok = (paths: string[], moved = 0): WritebackOutcome => ({
  status: "ok",
  items: paths.map((p, i) => ({ file: p, ok: true, moved: i < moved, path: p, error: null })),
  moved,
  failed: 0,
  unmanaged: [],
  detail: null,
});

describe("createRatingWriteback", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("waits for a pause, keeps the last rating per file and groups by rating", async () => {
    const calls: [string[], number][] = [];
    const order: string[] = [];
    const reports: WritebackReport[] = [];
    const wb = createRatingWriteback({
      delayMs: 800,
      beforeRun: async () => {
        order.push("flush");
      },
      run: async (paths, rating) => {
        order.push(`run${rating}`);
        calls.push([paths, rating]);
        return ok(paths, rating === 4 ? 1 : 0);
      },
      onReport: (r) => reports.push(r),
    });
    wb.enqueue("/a/1.NEF", 3);
    await vi.advanceTimersByTimeAsync(500);
    wb.enqueue("/a/1.NEF", 4); // the same file again: last rating wins
    wb.enqueue("/a/2.NEF", 2);
    await vi.advanceTimersByTimeAsync(500);
    expect(calls).toEqual([]); // the pause restarted on each change
    await vi.advanceTimersByTimeAsync(400);
    expect(calls).toEqual([
      [["/a/1.NEF"], 4],
      [["/a/2.NEF"], 2],
    ]);
    expect(order[0]).toBe("flush"); // Birdsville's XMP writes finish first
    expect(reports).toEqual([{ sent: 2, moved: 1, failed: [], unsupported: null, error: null }]);
  });

  it("runs batches one at a time", async () => {
    let active = 0;
    let maxActive = 0;
    const wb = createRatingWriteback({
      delayMs: 10,
      beforeRun: async () => {},
      run: async (paths) => {
        active++;
        maxActive = Math.max(maxActive, active);
        await new Promise((r) => setTimeout(r, 100));
        active--;
        return ok(paths);
      },
      onReport: () => {},
    });
    wb.enqueue("/a/1.NEF", 1);
    await vi.advanceTimersByTimeAsync(20); // first batch running
    wb.enqueue("/a/2.NEF", 2);
    await vi.advanceTimersByTimeAsync(20); // second batch queued behind it
    await vi.advanceTimersByTimeAsync(300);
    expect(maxActive).toBe(1);
  });

  it("reports an old SuperPicky once and stops sending that batch", async () => {
    const reports: WritebackReport[] = [];
    const run = vi.fn(async (): Promise<WritebackOutcome> => ({
      status: "unsupported",
      items: [],
      moved: 0,
      failed: 0,
      unmanaged: [],
      detail: "please upgrade",
    }));
    const wb = createRatingWriteback({ delayMs: 10, beforeRun: async () => {}, run, onReport: (r) => reports.push(r) });
    wb.enqueue("/a/1.NEF", 1);
    wb.enqueue("/a/2.NEF", 2);
    await wb.flush();
    expect(run).toHaveBeenCalledTimes(1);
    expect(reports[0].unsupported).toBe("please upgrade");
  });

  it("collects per-photo failures and outright errors", async () => {
    const reports: WritebackReport[] = [];
    const wb = createRatingWriteback({
      delayMs: 10,
      beforeRun: async () => {},
      run: async (_paths, rating) => {
        if (rating === 5) throw new Error("spawn failed");
        return {
          status: "partial",
          items: [{ file: "1", ok: false, moved: false, path: null, error: "file_missing" }],
          moved: 0,
          failed: 1,
          unmanaged: [],
          detail: null,
        };
      },
      onReport: (r) => reports.push(r),
    });
    wb.enqueue("/a/1.NEF", 3);
    wb.enqueue("/a/2.NEF", 5);
    await wb.flush();
    expect(reports[0].failed.map((f) => f.error)).toEqual(["file_missing"]);
    expect(reports[0].error).toContain("spawn failed");
  });

  it("files outside SuperPicky results report nothing", async () => {
    const reports: WritebackReport[] = [];
    const wb = createRatingWriteback({
      delayMs: 10,
      beforeRun: async () => {},
      run: async (paths) => ({ ...ok([]), unmanaged: paths }),
      onReport: (r) => reports.push(r),
    });
    wb.enqueue("/loose/1.JPG", 3);
    await wb.flush();
    expect(reports).toEqual([]);
  });

  it("dispose drops queued changes", async () => {
    const run = vi.fn(async (paths: string[]) => ok(paths));
    const wb = createRatingWriteback({ delayMs: 10, beforeRun: async () => {}, run, onReport: () => {} });
    wb.enqueue("/a/1.NEF", 3);
    wb.dispose();
    await vi.advanceTimersByTimeAsync(50);
    expect(run).not.toHaveBeenCalled();
  });
});

describe("speciesLabel", () => {
  it("uses the UI language and falls back to the other name", () => {
    expect(speciesLabel("en", "家燕", "Barn Swallow")).toBe("Barn Swallow");
    expect(speciesLabel("zh-CN", "家燕", "Barn Swallow")).toBe("家燕");
    expect(speciesLabel("zh-TW", "家燕", "Barn Swallow", "家燕（台）")).toBe("家燕（台）");
    expect(speciesLabel("zh-TW", "家燕", "Barn Swallow", null)).toBe("家燕");
    expect(speciesLabel("zh-CN", "", "Barn Swallow")).toBe("Barn Swallow");
    expect(speciesLabel("en", "家燕", "")).toBe("家燕");
  });
});
