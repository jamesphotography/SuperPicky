import { describe, expect, it } from "vitest";
import type { RecordCandidate, SpeciesInfo } from "./atlasApi";
import { batchItems, batchRows, checkNewOnly, resetChecks, speciesSummary, withSpecies } from "./recordBatch";

const sp = (classId: number) => ({ classId, en: `S${classId}`, zh: "", zhTw: "" }) as unknown as SpeciesInfo;
const item = (classId: number, over: Partial<RecordCandidate> = {}): RecordCandidate => ({
  photoPath: `/p/${classId}.NEF`,
  fileName: `${classId}.NEF`,
  species: sp(classId),
  confidence: 0.95,
  rating: 3,
  shotAt: null,
  country: null,
  region: null,
  isFlying: false,
  photos: 1,
  alreadyRecorded: false,
  ...over,
});
const ticked = (rows: { checked: boolean; species: SpeciesInfo }[]) => rows.filter((r) => r.checked).map((r) => r.species.classId);

describe("batch record list", () => {
  const rows = batchRows([
    item(1),
    item(2, { confidence: 0.62 }),
    item(3, { alreadyRecorded: true }),
    item(4, { confidence: null }),
    item(5, { confidence: 1 }),
  ]);

  it("leaves out unsure and recorded ones by default", () => {
    expect(ticked(rows)).toEqual([1, 4, 5]);
    expect(rows.map((r) => r.doubtful)).toEqual([false, true, false, false, false]);
    expect(ticked(resetChecks(rows.map((r) => ({ ...r, checked: true }))))).toEqual([1, 4, 5]);
  });

  it("new species only", () => {
    expect(ticked(checkNewOnly(rows, new Set([3, 4])))).toEqual([1, 5]);
  });

  it("counts species once, and the new ones among them", () => {
    expect(speciesSummary([...rows, ...rows], new Set([3, 4]))).toEqual({ species: 5, fresh: 3 });
  });

  it("a species the user picked counts as checked", () => {
    const fixed = withSpecies(rows[1], sp(9));
    expect(fixed).toMatchObject({ checked: true, doubtful: false, species: { classId: 9 } });
    expect(ticked(resetChecks([fixed]))).toEqual([9]);
  });

  it("the chosen region goes only to photos without a place", () => {
    const list = batchRows([item(1), item(2, { country: "US", region: "US-CA" }), item(3, { country: "CN" })]);
    const places = (region: string) => batchItems(list, region).map((i) => [i.country, i.region]);
    expect(places("AU-VIC")).toEqual([["AU", "AU-VIC"], ["US", "US-CA"], ["CN", null]]);
    expect(places("AU")[0]).toEqual(["AU", null]);
    expect(places("")[0]).toEqual([null, null]);
  });
});
