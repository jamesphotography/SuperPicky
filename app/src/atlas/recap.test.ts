import { describe, expect, it } from "vitest";
import type { RecapBar, RecapPlace, RegionNeedsSnapshot, RegionSpeciesEntry, RegionTaxonGroup } from "./atlasApi";
import { barHeights, mapPanel, splitPlaces } from "./recap";

const places = (n: number): RecapPlace[] => Array.from({ length: n }, (_, i) => ({ code: `P${i}`, species: n - i }));
const bars = (species: number[]): RecapBar[] => species.map((s, i) => ({ key: String(i), species: s, photos: s }));

describe("splitPlaces", () => {
  it("shows eight and keeps the rest behind a button", () => {
    const nine = places(9);
    expect(splitPlaces(nine)).toEqual({ shown: nine.slice(0, 8), more: nine.slice(8) });
    expect(splitPlaces(places(8)).more).toEqual([]);
    expect(splitPlaces([])).toEqual({ shown: [], more: [] });
  });
});

describe("barHeights", () => {
  it("scales to the busiest month and keeps small ones visible", () => {
    expect(barHeights(bars([0, 1, 50, 100]))).toEqual([0, 4, 50, 100]);
  });
  it("copes with a year without any", () => {
    expect(barHeights(bars([0, 0]))).toEqual([0, 0]);
    expect(barHeights([])).toEqual([]);
  });
});

describe("mapPanel", () => {
  const entry = (classId: number, state: string) => ({ species: { classId }, state }) as unknown as RegionSpeciesEntry;
  const ids = (list: RegionSpeciesEntry[]) => list.map((e) => e.species.classId);
  const family = (id: string, masteredCount: number, recordOnlyCount = 0) =>
    ({ id, masteredCount, recordOnlyCount }) as RegionTaxonGroup;
  const all = {
    families: [family("A", 2), family("B", 0), family("C", 0, 1)],
    missingByRarity: [entry(103, "missing")],
    upgradeList: [entry(104, "record_only")],
  } as RegionNeedsSnapshot;
  // 那一年只拍了 102 / Only 102 was photographed that year.
  const ofYear = {
    families: [family("A", 1), family("B", 0), family("C", 0)],
    missingByRarity: [entry(101, "missing"), entry(103, "missing"), entry(104, "missing")],
    upgradeList: [],
  } as unknown as RegionNeedsSnapshot;

  it("never lists a bird from an earlier year as missing", () => {
    const p = mapPanel(all, ofYear);
    expect(p.lit).toBe(ofYear);
    expect(ids(p.missing)).toEqual([103]);
    expect(ids(p.upgrade)).toEqual([104]);
    expect(p.unexplored.map((f) => f.id)).toEqual(["B"]);
  });
  it("is the plain snapshot for all years", () => {
    expect(mapPanel(all, null).lit).toBe(all);
  });
});
