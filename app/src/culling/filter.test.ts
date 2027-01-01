import { describe, expect, it } from "vitest";
import type { AestheticsFolder, SuperPickyFolder, SuperPickyRecord } from "../api";
import {
  buildSpeciesList,
  compareCulling,
  cullingActive,
  cullingReady,
  defaultSpViewState,
  loadSpSort,
  saveSpSort,
  SP_SORT_KEY,
  hasSpeciesInFolder,
  isOtherBird,
  matchesCulling,
  NO_AE_FILTER,
  NO_SP_FILTER,
  OTHER_BIRDS_SPECIES,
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

describe("other birds species filter", () => {
  const mixedRecords = [
    rec({ speciesCn: "白鹭", speciesEn: "Egret", picked: true, isFlying: false, focusStatus: "BEST", hasBird: true }),
    rec({ speciesCn: "白鹭", speciesEn: "Egret", picked: false, isFlying: true, focusStatus: "GOOD", hasBird: true }),
    rec({ speciesCn: "翠鸟", speciesEn: "Kingfisher", picked: false, isFlying: false, focusStatus: "BEST", hasBird: true }),
    // 有鸟但未识别出鸟种（含低置信度疑似候选）/ Detected bird without confirmed species (low-confidence candidate)
    rec({ speciesCn: null, speciesEn: null, altSpeciesCn: "红隼", altSpeciesEn: "Kestrel", picked: false, isFlying: true, focusStatus: "GOOD", hasBird: true }),
    // 有鸟且无任何候选（如关闭自动识鸟或低星未识鸟）/ Detected bird with no species or candidate
    rec({ speciesCn: null, speciesEn: null, picked: false, isFlying: false, focusStatus: "BAD", hasBird: true }),
    // 无鸟照片不应归入「其他鸟类」/ No-bird photo must not be matched as Other birds
    rec({ speciesCn: null, speciesEn: null, picked: false, isFlying: false, focusStatus: "GOOD", hasBird: false }),
    null, // 未选片记录 / unculled
    null, // 视频 / video
  ];
  const mixedSp = { records: mixedRecords } as unknown as SuperPickyFolder;
  const isMixedVideo = (i: number) => i === 7;
  const allIdx = mixedRecords.map((_, i) => i);
  const mixedView = (s: Partial<SpFilter> = {}, over: Partial<CullingView> = {}): CullingView => ({
    sp: mixedSp,
    aesthetics: null,
    spFilter: { ...NO_SP_FILTER, ...s },
    aeFilter: NO_AE_FILTER,
    english: false,
    ...over,
  });

  it("matches only detected birds without confirmed species, regardless of UI language", () => {
    expect(isOtherBird(mixedRecords[3]!, false)).toBe(true);
    expect(isOtherBird(mixedRecords[4]!, true)).toBe(true);
    expect(isOtherBird(mixedRecords[5]!, false)).toBe(false);
    expect(isOtherBird(mixedRecords[0]!, false)).toBe(false);

    const zhMatched = allIdx.filter((i) => matchesCulling(mixedView({ species: OTHER_BIRDS_SPECIES }), i, isMixedVideo(i)));
    const enMatched = allIdx.filter((i) =>
      matchesCulling(mixedView({ species: OTHER_BIRDS_SPECIES }, { english: true }), i, isMixedVideo(i)),
    );
    expect(zhMatched).toEqual([3, 4]);
    expect(enMatched).toEqual([3, 4]);
  });

  it("appends Other birds at the end of the species list and follows candidate indices", () => {
    // 全量候选：白鹭 2，翠鸟 1，其他鸟类 2（不含索引 5 的无鸟）
    expect(buildSpeciesList(mixedView(), isMixedVideo, allIdx)).toEqual([
      ["白鹭", 2],
      ["翠鸟", 1],
      [OTHER_BIRDS_SPECIES, 2],
    ]);

    // 模拟星级筛选（例如 ≥2★ 只保留索引 0, 2, 3）：其他鸟类只计 1 张而非 2 张
    expect(buildSpeciesList(mixedView(), isMixedVideo, [0, 2, 3])).toEqual([
      ["白鹭", 1],
      ["翠鸟", 1],
      [OTHER_BIRDS_SPECIES, 1],
    ]);

    // 仅含已识别鸟种的候选集合（索引 0, 1, 2）：未选中其他鸟类时不显示空项
    expect(buildSpeciesList(mixedView(), isMixedVideo, [0, 1, 2])).toEqual([
      ["白鹭", 2],
      ["翠鸟", 1],
    ]);
  });

  it("applies non-species culling filters when counting species options", () => {
    // 开启「飞版」后只剩索引 1（白鹭）和 3（未识别飞鸟）
    expect(buildSpeciesList(mixedView({ flying: "flying" }), isMixedVideo, allIdx)).toEqual([
      ["白鹭", 1],
      [OTHER_BIRDS_SPECIES, 1],
    ]);
  });

  it("keeps an active Other birds selection at count 0 while the folder still has unidentified birds", () => {
    // 选中「其他鸟类」时切到只有已识别鸟的星级档（索引 0, 2）：保留 (0) 避免丢选中
    expect(buildSpeciesList(mixedView({ species: OTHER_BIRDS_SPECIES }), isMixedVideo, [0, 2])).toEqual([
      ["白鹭", 1],
      ["翠鸟", 1],
      [OTHER_BIRDS_SPECIES, 0],
    ]);

    // 全目录彻底没有未识别鸟时（例如全部改名完毕），不再保留
    const identifiedOnlySp = { records: mixedRecords.slice(0, 3) } as unknown as SuperPickyFolder;
    expect(hasSpeciesInFolder(identifiedOnlySp, OTHER_BIRDS_SPECIES, false)).toBe(false);
    expect(
      buildSpeciesList(
        mixedView({ species: OTHER_BIRDS_SPECIES }, { sp: identifiedOnlySp }),
        () => false,
        [0, 1, 2],
      ),
    ).toEqual([
      ["白鹭", 2],
      ["翠鸟", 1],
    ]);
  });

  it("still renders Other birds when the folder has only unidentified birds", () => {
    const unidentifiedOnlySp = { records: [mixedRecords[3], mixedRecords[4], mixedRecords[5]] } as unknown as SuperPickyFolder;
    expect(buildSpeciesList(mixedView({}, { sp: unidentifiedOnlySp }), () => false, [0, 1, 2])).toEqual([
      [OTHER_BIRDS_SPECIES, 2],
    ]);
  });
});

describe("记住上次选的排序 / remembered sort order", () => {
  const memory = () => {
    const data = new Map<string, string>();
    return {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
    };
  };
  const sp = { records: [{ headSharp: 500, rating: 3 }] } as unknown as Parameters<typeof defaultSpViewState>[0];

  it("没选过时默认锐度 / defaults to sharpness before any pick", () => {
    expect(defaultSpViewState(sp, loadSpSort(memory())).spFilter.sort).toBe("sharpness");
  });

  it("选过之后沿用，含文件名和时间 / a pick wins over the default, including name/time", () => {
    const storage = memory();
    saveSpSort("name", storage);
    expect(defaultSpViewState(sp, loadSpSort(storage))).toEqual({ spFilter: NO_SP_FILTER, minRating: 2 });
    saveSpSort("rating", storage);
    expect(defaultSpViewState(sp, loadSpSort(storage)).spFilter.sort).toBe("rating");
  });

  it("忽略认不出的存值 / ignores unknown stored values", () => {
    const storage = memory();
    storage.setItem(SP_SORT_KEY, "bogus");
    expect(loadSpSort(storage)).toBeNull();
  });
});
