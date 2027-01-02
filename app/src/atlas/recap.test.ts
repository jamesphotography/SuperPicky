import { describe, expect, it } from "vitest";
import type { RecapBar, RecapPlace, RegionInfo, RegionNeedsSnapshot, RegionSpeciesEntry, RegionTaxonGroup } from "./atlasApi";
import { barHeights, mapPanel, mapStart, placeKind, splitPlaces } from "./recap";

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
    vagrants: [],
  } as unknown as RegionNeedsSnapshot;
  // 那一年只拍了 102 / Only 102 was photographed that year.
  const ofYear = {
    families: [family("A", 1), family("B", 0), family("C", 0)],
    missingByRarity: [entry(101, "missing"), entry(103, "missing"), entry(104, "missing")],
    upgradeList: [],
    masteredCount: 1,
    recordOnlyCount: 0,
    vagrants: [entry(200, "vagrant")],
  } as unknown as RegionNeedsSnapshot;

  it("never lists a bird from an earlier year as missing", () => {
    const p = mapPanel(all, ofYear);
    expect(p.lit).toBe(ofYear);
    expect(ids(p.missing)).toEqual([103]);
    expect(ids(p.upgrade)).toEqual([104]);
    expect(p.unexplored.map((f) => f.id)).toEqual(["B"]);
  });
  it("counts birds outside the regional checklist, as the map does", () => {
    const p = mapPanel(all, ofYear);
    expect(ids(p.offList)).toEqual([200]);
    expect(p.litCount).toBe(2);
  });
  it("is the plain snapshot for all years", () => {
    expect(mapPanel(all, null).lit).toBe(all);
  });
});

describe("placeKind", () => {
  const regions = [{ code: "AU" }, { code: "AU-NT", parent: "AU" }, { code: "JP" }] as RegionInfo[];
  it("marks a country whose photos lack the province", () => {
    expect(placeKind("AU", regions)).toBe("countryOnly");
    expect(placeKind("AU-NT", regions)).toBe("place");
    expect(placeKind("JP", regions)).toBe("place");
  });
});

describe("mapStart", () => {
  it("opens on the place that was clicked, showing what was photographed", () => {
    expect(mapStart({ region: "AU-NT", world: false }, "CN")).toEqual({ region: "AU-NT", world: false, tab: "lit" });
  });
  it("needs no remembered region", () => {
    expect(mapStart({ region: "JP", world: true }, null)).toEqual({ region: "JP", world: true, tab: "lit" });
  });
  it("is unchanged when opened from its own tab", () => {
    expect(mapStart(null, "CN")).toEqual({ region: "CN", world: false, tab: "easy" });
    expect(mapStart(null, null)).toEqual({ region: null, world: true, tab: "easy" });
  });
});
