import { describe, expect, it } from "vitest";
import type { Opened, ReviewFinishCheck } from "./api";
import { finishPlan, nextGroups } from "./reviewFinish";

const check: ReviewFinishCheck = {
  total: 10,
  unseen: 2,
  rejected: { paths: ["/p/A.NEF", "/p/B.NEF"], bytes: 200 },
  noBird: { paths: ["/p/C.NEF"], bytes: 50 },
  rescued: 1,
  unreadable: [],
};

describe("finishPlan", () => {
  it("cleans up only the groups that are ticked and counts the rest", () => {
    expect(finishPlan(check, { rejected: true, noBird: false })).toEqual({
      rejected: check.rejected.paths, noBird: [], count: 2, stay: 8,
    });
    expect(finishPlan(check, { rejected: true, noBird: true })).toMatchObject({ noBird: ["/p/C.NEF"], count: 3, stay: 7 });
    expect(finishPlan(check, { rejected: false, noBird: false })).toEqual({ rejected: [], noBird: [], count: 0, stay: 10 });
  });
});

describe("nextGroups", () => {
  const cur = {
    generation: 1,
    root: "batch://1",
    review: { id: 1, dirs: ["/p"], seen: [] },
    entries: ["/p/A.NEF", "/p/B.NEF", "/p/C.MOV", "/p/D.NEF"].map((rel) => ({ rel, isVideo: rel.endsWith("MOV") })),
  } as unknown as Opened;

  it("finds picks, the engine's among them, and this batch's part of the Quick Collection", () => {
    const flag = (i: number) => (i === 3 ? null : ("pick" as const));
    const got = nextGroups(cur, flag, (i) => i === 1, ["/p/D.NEF", "/elsewhere/X.NEF", "/p/C.MOV"]);
    expect(got).toEqual({ kept: [0, 1], enginePicks: 1, quick: [3] });
  });
});
