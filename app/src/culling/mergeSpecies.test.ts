import { describe, expect, it } from "vitest";
import type { SuperPickyRecord } from "../api";
import type { WritebackOutcome } from "../spWriteback";
import { joinOutcomes, onePerFolder } from "./mergeSpecies";

const rec = (batch: number, speciesEn: string | null, speciesCn: string | null = null) =>
  ({ batch, speciesEn, speciesCn }) as SuperPickyRecord;
const out = (over: Partial<WritebackOutcome>): WritebackOutcome => ({
  status: "ok", items: [], moved: 0, failed: 0, unmanaged: [], detail: null, ...over,
});

describe("changing a whole species in a batch", () => {
  it("starts with the photo asked about, then one photo of each other day with that species", () => {
    const records = [rec(0, "Robin"), rec(0, "Robin"), rec(1, "Wren"), null, rec(1, "Robin"), rec(1, "Robin"), rec(2, "Wren")];
    expect(onePerFolder(records, 1)).toEqual([1, 4]);
    expect(onePerFolder([rec(0, null)], 0)).toEqual([0]);
  });

  it("adds up what each day answered", () => {
    const item = { file: "A", ok: true, moved: true, path: null, error: null };
    expect(joinOutcomes([out({ items: [item], moved: 1 }), out({ moved: 2 })])).toMatchObject({ status: "ok", moved: 3, items: [item] });
    expect(joinOutcomes([out({ items: [item] }), out({ status: "failed", detail: "locked" })])).toMatchObject({ status: "partial", detail: "locked" });
    expect(joinOutcomes([out({ status: "failed", detail: "x" }), out({ status: "failed" })])).toMatchObject({ status: "failed", detail: "x" });
    expect(joinOutcomes([out({ status: "unsupported" })]).status).toBe("unsupported");
  });
});
