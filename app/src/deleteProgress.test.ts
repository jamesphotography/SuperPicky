import { beforeEach, describe, expect, it } from "vitest";
import { beginDelete, deleteState, endDelete, finishDelete, reportDelete } from "./deleteProgress";

const at = (done: number, total: number) => ({ done, total, currentFile: `DSC_${done}.NEF` });

describe("delete progress", () => {
  beforeEach(() => endDelete());

  it("shows a large deletion at once, with the file it is at", () => {
    beginDelete(0);
    reportDelete(at(0, 51), 5);
    expect(deleteState()).toEqual({ done: 0, total: 51, currentFile: "DSC_0.NEF", finishing: false });
    reportDelete(at(7, 51), 100);
    expect(deleteState()?.currentFile).toBe("DSC_7.NEF");
  });

  it("shows a small deletion only when it is slow", () => {
    beginDelete(0);
    reportDelete(at(3, 50), 900);
    expect(deleteState()).toBeNull();
    reportDelete(at(4, 50), 1000);
    expect(deleteState()?.done).toBe(4);
  });

  it("stays, full, until the list is up to date", () => {
    beginDelete(0);
    reportDelete(at(90, 100), 5);
    finishDelete();
    expect(deleteState()).toMatchObject({ done: 100, total: 100, finishing: true });
    reportDelete(at(95, 100), 6);
    expect(deleteState()?.finishing).toBe(true);
    endDelete();
    expect(deleteState()).toBeNull();
  });

  it("does not flash up for a quick small deletion, nor after the end", () => {
    beginDelete(0);
    finishDelete();
    expect(deleteState()).toBeNull();
    endDelete();
    reportDelete(at(1, 100), 9999);
    expect(deleteState()).toBeNull();
  });
});
