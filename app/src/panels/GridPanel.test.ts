import { describe, expect, it } from "vitest";
import type { SuperPickyFolder, SuperPickyRecord } from "../api";
import { defaultSpViewState, hasBirdCrops, NO_SP_FILTER } from "../culling/filter";

function makeRecord(overrides: Partial<SuperPickyRecord> = {}): SuperPickyRecord {
  return {
    hasBird: true,
    rating: 0,
    picked: false,
    isFlying: false,
    focusStatus: null,
    headSharp: null,
    adjSharpness: null,
    nimaScore: null,
    adjTopiq: null,
    speciesCn: null,
    speciesEn: null,
    speciesConf: null,
    altSpeciesCn: null,
    altSpeciesEn: null,
    altConf: null,
    iucn: null,
    rarity: null,
    aestheticIndex: null,
    exposureStatus: null,
    burstId: null,
    burstPos: null,
    caption: null,
    batch: 0,
    ...overrides,
  };
}

function makeSp(records: (SuperPickyRecord | null)[]): SuperPickyFolder {
  return {
    dbPath: "mock/report.db",
    records,
    matched: records.filter(Boolean).length,
    recorded: records.filter(Boolean).length,
    unreadable: [],
  };
}

describe("hasBirdCrops", () => {
  it("is true only when some photo has a bird to crop to", () => {
    expect(hasBirdCrops(null)).toBe(false);
    expect(hasBirdCrops(makeSp([null, makeRecord({ birdCrop: null })]))).toBe(false);
    expect(hasBirdCrops(makeSp([null, makeRecord({ birdCrop: "00ff" })]))).toBe(true);
  });
});

describe("defaultSpViewState", () => {
  it("returns unfiltered name sort when there are no SuperPicky results", () => {
    expect(defaultSpViewState(null)).toEqual({ spFilter: NO_SP_FILTER, minRating: 0 });
    expect(defaultSpViewState(makeSp([]))).toEqual({ spFilter: NO_SP_FILTER, minRating: 0 });
  });

  it("defaults to sharpness sort and 2-star+ filter when sharpness and 2★+ records exist", () => {
    const sp = makeSp([
      makeRecord({ rating: 1, adjSharpness: 42 }),
      makeRecord({ rating: 3, adjSharpness: 88 }),
      null,
    ]);
    expect(defaultSpViewState(sp)).toEqual({
      spFilter: { ...NO_SP_FILTER, sort: "sharpness" },
      minRating: 2,
    });
  });

  it("recognizes headSharp as valid sharpness data", () => {
    const sp = makeSp([makeRecord({ rating: 2, headSharp: 75 })]);
    expect(defaultSpViewState(sp)).toEqual({
      spFilter: { ...NO_SP_FILTER, sort: "sharpness" },
      minRating: 2,
    });
  });

  it("falls back to unfiltered when no 2★+ photos exist so the grid is never empty", () => {
    const sp = makeSp([
      makeRecord({ rating: 0, adjSharpness: 30 }),
      makeRecord({ rating: 1, adjSharpness: 50 }),
    ]);
    expect(defaultSpViewState(sp)).toEqual({
      spFilter: { ...NO_SP_FILTER, sort: "sharpness" },
      minRating: 0,
    });
  });

  it("keeps name sort when sharpness scores are absent", () => {
    const sp = makeSp([makeRecord({ rating: 3 })]);
    expect(defaultSpViewState(sp)).toEqual({
      spFilter: NO_SP_FILTER,
      minRating: 2,
    });
  });
});
