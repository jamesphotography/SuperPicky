import { describe, expect, it } from "vitest";
import type { AestheticsFolder, SuperPickyFolder, SuperPickyRecord } from "../api";
import {
  compareCulling,
  cullingActive,
  cullingReady,
  matchesCulling,
  NO_AE_FILTER,
  NO_SP_FILTER,
  type AestheticsFilter,
  type CullingView,
  type SpFilter,
} from "./filter";

const rec = (r: Partial<SuperPickyRecord>) => r as SuperPickyRecord;
const records = [
  rec({ speciesCn: "翠鸟", speciesEn: "Kingfisher", picked: true, isFlying: true, focusStatus: "BEST", hasBird: true, adjSharpness: 100 }),
  rec({ speciesCn: "麻雀", speciesEn: null, picked: false, isFlying: false, focusStatus: "WORST", hasBird: true, adjSharpness: 300 }),
  rec({ speciesCn: null, speciesEn: null, picked: false, isFlying: false, focusStatus: "GOOD", hasBird: false }),
  null,
  null, // a video
];
const isVideo = (i: number) => i === 4;
const sp = { records } as unknown as SuperPickyFolder;
const ae = {
  records: [{ iaaScore: 0.6, iqaScore: 0.1 }, { iaaScore: 0.496, iqaScore: 0.9 }, null, null, null],
} as unknown as AestheticsFolder;

const view = (s: Partial<SpFilter>, a: Partial<AestheticsFilter> = {}, over: Partial<CullingView> = {}): CullingView => ({
  sp,
  aesthetics: ae,
  spFilter: { ...NO_SP_FILTER, ...s },
  aeFilter: { ...NO_AE_FILTER, ...a },
  english: false,
  ...over,
});
const shown = (v: CullingView) => [0, 1, 2, 3, 4].filter((i) => matchesCulling(v, i, isVideo(i)));

describe("culling filters", () => {
  it("shows everything when no filter is set", () => {
    expect(shown(view({}))).toEqual([0, 1, 2, 3, 4]);
    expect(cullingActive(view({}))).toBe(false);
  });

  it.each<[string, Partial<SpFilter>, number[]]>([
    ["species", { species: "翠鸟" }, [0]],
    ["picked", { pickedOnly: true }, [0]],
    ["flying", { flying: "flying" }, [0]],
    ["perched", { flying: "perched" }, [1, 2]],
    ["best focus", { focus: "BEST" }, [0]],
    ["good focus", { focus: "GOOD" }, [2]],
    ["bad focus includes the worst", { focus: "BAD" }, [1]],
    ["with a bird", { bird: "bird" }, [0, 1]],
    ["without a bird", { bird: "nobird" }, [2]],
  ])("%s: photos without a record and videos are hidden", (_name, filter, expected) => {
    expect(shown(view(filter))).toEqual(expected);
    expect(cullingActive(view(filter))).toBe(true);
  });

  it("matches species by the name of the UI language, falling back to the other one", () => {
    expect(shown(view({ species: "Kingfisher" }, {}, { english: true }))).toEqual([0]);
    expect(shown(view({ species: "麻雀" }, {}, { english: true }))).toEqual([1]);
  });

  it("aesthetics: minimum score is rounded to a whole percent, unscored only", () => {
    expect(shown(view({}, { minIaa: 50 }))).toEqual([0, 1]);
    expect(shown(view({}, { minIaa: 51 }))).toEqual([0]);
    expect(shown(view({}, { unscoredOnly: true }))).toEqual([2, 3]);
  });

  it("ignores filters left over when the folder has no results", () => {
    const v = view({ pickedOnly: true }, { minIaa: 50 }, { sp: null, aesthetics: null });
    expect(shown(v)).toEqual([0, 1, 2, 3, 4]);
    expect(cullingActive(v)).toBe(false);
  });
});

describe("culling sort", () => {
  const sorted = (v: CullingView) => {
    const cmp = compareCulling(v, isVideo, () => 0);
    return cmp && [0, 1, 2, 3, 4].sort(cmp);
  };

  it("has no order of its own by default", () => {
    expect(sorted(view({}))).toBeNull();
  });

  it("sorts by the culling value first, then by aesthetics score", () => {
    expect(sorted(view({ sort: "sharpness" }))!.slice(0, 2)).toEqual([1, 0]);
    expect(sorted(view({}, { sort: "iaa" }))!.slice(0, 2)).toEqual([0, 1]);
    expect(sorted(view({}, { sort: "iqa" }))!.slice(0, 2)).toEqual([1, 0]);
    expect(sorted(view({ sort: "sharpness" }, { sort: "iaa" }))!.slice(0, 2)).toEqual([1, 0]);
  });
});

describe("cullingReady", () => {
  it("waits for the results a set filter needs", () => {
    const v = view({ pickedOnly: true }, { minIaa: 50 });
    expect(cullingReady(v, 7, 6, 7)).toBe(false);
    expect(cullingReady(v, 7, 7, 6)).toBe(false);
    expect(cullingReady(v, 7, 7, 7)).toBe(true);
    expect(cullingReady(view({}), 7, 0, 0)).toBe(true);
  });
});
