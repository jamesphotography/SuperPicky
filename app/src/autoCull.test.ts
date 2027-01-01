import { describe, expect, it, vi } from "vitest";
import type { SuperPickyPlan } from "./api";
import { importVerdict, planAutoCull, startAutoCull, type AutoCullDeps } from "./autoCull";

function plan(dir: string, over: Partial<SuperPickyPlan> = {}): SuperPickyPlan {
  return {
    dir,
    blocked: null,
    photos: { total: 10, byFormat: {}, filteredOut: 0 },
    subfoldersWithPhotos: 0,
    removable: false,
    resumeAvailable: false,
    processed: null,
    unrecorded: null,
    resetScope: null,
    previousAestheticsWeight: null,
    olderRatingFormula: false,
    movesFiles: true,
    folders: [],
    settings: {},
    notes: [],
    ...over,
  };
}

describe("importVerdict", () => {
  const ok = { cancelled: false, failed: [] };

  it("does nothing without new photos, even after a cancelled import", () => {
    expect(importVerdict(ok, [])).toBe("none");
    expect(importVerdict({ cancelled: true, failed: [] }, [])).toBe("none");
  });

  it("asks when the import was cancelled or a file failed", () => {
    expect(importVerdict({ cancelled: true, failed: [] }, ["/d"])).toBe("ask");
    expect(importVerdict({ cancelled: false, failed: [["A.NEF", "io"]] }, ["/d"])).toBe("ask");
  });

  it("goes ahead after a complete import", () => {
    expect(importVerdict(ok, ["/d"])).toBe("go");
  });
});

describe("planAutoCull", () => {
  const actions = (p: SuperPickyPlan, share: number | null = 35) => {
    const r = planAutoCull([p], share);
    return "items" in r ? r.items.map((i) => [i.action, i.photos]) : r.reason;
  };

  it("culls a new folder completely", () => {
    expect(actions(plan("/a"))).toEqual([["process", 10]]);
  });

  it("continues from a checkpoint", () => {
    expect(actions(plan("/a", { resumeAvailable: true, processed: { existing: 4, new: 6 } }))).toEqual([["resume", 10]]);
  });

  it("culls only the new photos of a folder that has results", () => {
    expect(actions(plan("/a", { processed: { existing: 7, new: 3, manual: 2 } }))).toEqual([["incremental", 3]]);
  });

  it("leaves a finished folder alone, also when it is the only one", () => {
    expect(actions(plan("/a", { processed: { existing: 10, new: 0 } }))).toEqual([["skip", 0]]);
  });

  it("skips a folder without photos to cull, but stops at any other refusal", () => {
    expect(actions(plan("/a", { blocked: { code: "no_photos", message: "" } }))).toEqual([["skip", 0]]);
    expect(actions(plan("/a", { blocked: { code: "dangerous_dir", message: "" } }))).toBe("folder");
  });

  it("leaves it to the user when the older stars follow another standard", () => {
    const processed = { existing: 7, new: 3 };
    expect(actions(plan("/a", { processed, previousAestheticsWeight: 50 }))).toBe("standards");
    expect(actions(plan("/a", { processed, olderRatingFormula: true }))).toBe("standards");
    // V1 rating does not use the share.
    expect(actions(plan("/a", { processed, previousAestheticsWeight: 50 }), null)).toEqual([["incremental", 3]]);
  });

  /** 自动流程绝不清掉已有结果 / Never clears results, whatever the engine reports. */
  it("never plans a rerun", () => {
    for (const resumeAvailable of [true, false])
      for (const processed of [null, { existing: 5, new: 0 }, { existing: 5, new: 5, manual: 5 }, { existing: 0, new: 0 }])
        for (const previousAestheticsWeight of [null, 35, 50])
          for (const olderRatingFormula of [true, false])
            for (const total of [0, 10])
              for (const share of [35, 100, null]) {
                const p = plan("/a", {
                  resumeAvailable, processed, previousAestheticsWeight, olderRatingFormula,
                  photos: { total, byFormat: {}, filteredOut: 0 },
                });
                const r = planAutoCull([p, { ...p, dir: "/b" }], share);
                if ("items" in r) for (const i of r.items) expect(["process", "resume", "incremental", "skip"]).toContain(i.action);
              }
  });
});

describe("startAutoCull", () => {
  function setup(over: Partial<AutoCullDeps> = {}) {
    const start = vi.fn();
    const deps = {
      isBusy: vi.fn(() => false),
      engineReady: vi.fn(async () => true),
      readParams: vi.fn(async () => ({ shared: { organize: true, autoIdentify: true, flight: true }, aesShare: 35 })),
      plan: vi.fn(async (dir: string): Promise<SuperPickyPlan | null> => plan(dir)),
      openWorkbench: vi.fn(),
      ...over,
      start,
    };
    return deps;
  }
  const workbench = (deps: ReturnType<typeof setup>, dirs: string[]) => {
    expect(deps.start).not.toHaveBeenCalled();
    expect(deps.openWorkbench).toHaveBeenCalledWith(dirs);
  };

  it("starts every folder with the workbench's options", async () => {
    const deps = setup();
    expect(await startAutoCull(["/a", "/b"], false, deps)).toEqual({ kind: "started", photos: 20 });
    expect(deps.start).toHaveBeenCalledWith(
      [
        { dir: "/a", action: "process", photos: 10 },
        { dir: "/b", action: "process", photos: 10 },
      ],
      { organize: true, autoIdentify: true, flight: true },
    );
    expect(deps.openWorkbench).not.toHaveBeenCalled();
  });

  it("does not hand skipped folders to the queue, and starts nothing when all are done", async () => {
    const done = (dir: string) => plan(dir, { processed: { existing: 10, new: 0 } });
    const mixed = setup({ plan: async (d) => (d === "/a" ? done(d) : plan(d)) });
    expect(await startAutoCull(["/a", "/b"], false, mixed)).toEqual({ kind: "started", photos: 10 });
    expect(mixed.start.mock.calls[0][0]).toEqual([{ dir: "/b", action: "process", photos: 10 }]);

    const all = setup({ plan: async (d) => done(d) });
    expect(await startAutoCull(["/a", "/b"], false, all)).toEqual({ kind: "nothing" });
    expect(all.start).not.toHaveBeenCalled();
    expect(all.openWorkbench).not.toHaveBeenCalled();
  });

  it("does not start by itself without date folders: the root may hold many older photos", async () => {
    const deps = setup();
    expect(await startAutoCull(["/root"], true, deps)).toEqual({ kind: "workbench", reason: "flat" });
    workbench(deps, ["/root"]);
  });

  it("waits for the user while another cull runs, also one started during planning", async () => {
    const deps = setup({ isBusy: () => true });
    expect(await startAutoCull(["/a"], false, deps)).toEqual({ kind: "workbench", reason: "busy" });
    workbench(deps, ["/a"]);

    let busy = false;
    const late = setup({ isBusy: () => busy, plan: async (d) => ((busy = true), plan(d)) });
    expect(await startAutoCull(["/a"], false, late)).toEqual({ kind: "workbench", reason: "busy" });
    workbench(late, ["/a"]);
  });

  it.each([
    ["engine not ready", { engineReady: async () => false }],
    ["probe fails", { engineReady: async () => Promise.reject(new Error("x")) }],
    ["settings unreadable", { readParams: async () => Promise.reject(new Error("x")) }],
    ["plan fails", { plan: async () => Promise.reject(new Error("x")) }],
    ["engine cannot plan", { plan: async () => null }],
  ] as [string, Partial<AutoCullDeps>][])("%s: leaves it to the workbench", async (_, over) => {
    const deps = setup(over);
    expect(await startAutoCull(["/a"], false, deps)).toEqual({ kind: "workbench", reason: "engine" });
    workbench(deps, ["/a"]);
  });

  it("starts none of the folders when one needs a decision", async () => {
    const deps = setup({
      plan: async (d) =>
        d === "/b" ? plan(d, { processed: { existing: 1, new: 9 }, previousAestheticsWeight: 80 }) : plan(d),
    });
    expect(await startAutoCull(["/a", "/b"], false, deps)).toEqual({ kind: "workbench", reason: "standards" });
    workbench(deps, ["/a", "/b"]);
  });
});
