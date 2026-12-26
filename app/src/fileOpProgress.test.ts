import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { beginFileOp, endFileOp, fileOpState, finishFileOp, reportFileOp } from "./fileOpProgress";

const at = (done: number, total: number) => ({ done, total, currentFile: `DSC_${done}.NEF` });

describe("file operation progress", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    endFileOp();
    vi.useRealTimers();
  });

  it("shows a large job at once, with the file it is at", () => {
    beginFileOp("move");
    reportFileOp(at(0, 51));
    expect(fileOpState()).toEqual({ kind: "move", done: 0, total: 51, currentFile: "DSC_0.NEF", finishing: false });
    reportFileOp(at(7, 51));
    expect(fileOpState()?.currentFile).toBe("DSC_7.NEF");
  });

  it("shows a small job only when it is slow, even if one file takes all the time", () => {
    beginFileOp("copy");
    reportFileOp(at(0, 1));
    vi.advanceTimersByTime(999);
    expect(fileOpState()).toBeNull();
    vi.advanceTimersByTime(1);
    expect(fileOpState()).toMatchObject({ kind: "copy", done: 0, total: 1 });
  });

  it("stays, full, until the list is up to date", () => {
    beginFileOp("delete");
    reportFileOp(at(90, 100));
    finishFileOp();
    expect(fileOpState()).toMatchObject({ done: 100, total: 100, finishing: true });
    reportFileOp(at(95, 100));
    expect(fileOpState()?.finishing).toBe(true);
    endFileOp();
    expect(fileOpState()).toBeNull();
  });

  it("does not flash up for a quick small job, nor after the end", () => {
    beginFileOp("delete");
    reportFileOp(at(0, 3));
    finishFileOp();
    vi.advanceTimersByTime(5000);
    expect(fileOpState()).toBeNull();
    endFileOp();
    reportFileOp(at(1, 100));
    expect(fileOpState()).toBeNull();
  });
});
