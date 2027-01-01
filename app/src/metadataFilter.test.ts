import { describe, expect, it } from "vitest";
import type { Entry, FilterMetaItem, SuperPickyRecord } from "./api";
import {
  EMPTY_META_FILTER,
  buildFacetOptions,
  distanceBucket,
  isMetaFilterActive,
  matchesMetaFilter,
  parseDistanceStops,
  toggleFacetValue,
} from "./metadataFilter";

const makeEntry = (rel: string, ext = "nef"): Entry => ({
  rel,
  size: 1000,
  mtime: 0,
  ext,
  sidecars: [],
  hasDop: false,
  isVideo: false,
});

const makeMeta = (over: Partial<FilterMetaItem> = {}): FilterMetaItem => ({
  camera: "NIKON Z 9",
  lens: "NIKKOR Z 600mm f/4 TC VR S",
  focalLength: 600,
  fNumber: 4.0,
  iso: 800,
  focusDistanceM: 14.2,
  hasGps: true,
  title: null,
  keywords: [],
  ...over,
});

const makeSp = (cn: string | null, en: string | null): SuperPickyRecord => ({
  batch: 0,
  hasBird: true,
  rating: 4,
  picked: true,
  isFlying: false,
  focusStatus: "BEST",
  headSharp: 90,
  adjSharpness: 88,
  nimaScore: 7,
  adjTopiq: 7,
  speciesCn: cn,
  speciesEn: en,
  speciesConf: 0.95,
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
});

describe("metadataFilter 4-column faceted engine", () => {
  it("buckets focus distances with default and custom breakpoints", () => {
    expect(distanceBucket(3.2)).toBe("< 5 m");
    expect(distanceBucket(8.5)).toBe("5–10 m");
    expect(distanceBucket(14.2)).toBe("10–20 m");
    expect(distanceBucket(35)).toBe("20–50 m");
    expect(distanceBucket(75)).toBe("> 50 m");
    expect(distanceBucket(null)).toBe("");

    const custom = parseDistanceStops("30， 3, 12, 3, -5");
    expect(custom).toEqual([3, 12, 30]);
    expect(distanceBucket(2.5, custom)).toBe("< 3 m");
    expect(distanceBucket(9.0, custom)).toBe("3–12 m");
    expect(distanceBucket(25, custom)).toBe("12–30 m");
    expect(distanceBucket(40, custom)).toBe("> 30 m");
  });

  it("cross-facets counts across camera, lens, focal, distance, and species", () => {
    const entries = [
      makeEntry("DSC_0001.NEF"),
      makeEntry("DSC_0002.NEF"),
      makeEntry("DSC_0003.ARW", "arw"),
    ];
    const metas = [
      makeMeta({ camera: "NIKON Z 9", focalLength: 600, focusDistanceM: 14.2 }),
      makeMeta({ camera: "NIKON Z 9", focalLength: 840, focusDistanceM: 28.0 }),
      makeMeta({ camera: "SONY ILCE-1", lens: "FE 600mm F4 GM OSS", focalLength: 600, focusDistanceM: 7.5 }),
    ];
    const sps = [makeSp("普通翠鸟", "Common Kingfisher"), makeSp("黑天鹅", "Black Swan"), null];

    expect(isMetaFilterActive(EMPTY_META_FILTER)).toBe(false);

    // Filter by camera = NIKON Z 9
    const s1 = toggleFacetValue(EMPTY_META_FILTER, "camera", "NIKON Z 9", false);
    expect(isMetaFilterActive(s1)).toBe(true);
    expect(matchesMetaFilter(s1, entries[0], metas[0], sps[0], false)).toBe(true);
    expect(matchesMetaFilter(s1, entries[2], metas[2], sps[2], false)).toBe(false);

    // Focal column reflects only NIKON Z 9 photos (600mm: 1, 840mm: 1)
    const focalFacets = buildFacetOptions("focal", entries, metas, sps, s1, false);
    expect(focalFacets.total).toBe(2);
    expect(focalFacets.options).toEqual([
      { value: "600 mm", count: 1 },
      { value: "840 mm", count: 1 },
    ]);

    // Multi-select distance buckets
    const s2 = toggleFacetValue(
      toggleFacetValue(EMPTY_META_FILTER, "distance", "10–20 m", false),
      "distance",
      "5–10 m",
      true,
    );
    expect(matchesMetaFilter(s2, entries[0], metas[0], sps[0], false)).toBe(true);
    expect(matchesMetaFilter(s2, entries[1], metas[1], sps[1], false)).toBe(false);
    expect(matchesMetaFilter(s2, entries[2], metas[2], sps[2], false)).toBe(true);

    // Text search matches species name
    const s3 = { ...EMPTY_META_FILTER, query: "翠鸟" };
    expect(matchesMetaFilter(s3, entries[0], metas[0], sps[0], false)).toBe(true);
    expect(matchesMetaFilter(s3, entries[1], metas[1], sps[1], false)).toBe(false);
  });
});
