import { describe, expect, it } from "vitest";
import {
  filterLifeList,
  lifeNewInMonth,
  monthBars,
  recordPlaceLabel,
  regionLabel,
  sortLifeList,
} from "./statsView";
import type { LifeEntry, SpeciesInfo } from "./statsApi";

const entry = (number: number, classId: number, photos = 1, firstShotAt: string | null = null): LifeEntry => ({
  number,
  classId,
  firstShotAt,
  firstCountry: null,
  firstRegion: null,
  photos,
  bestRating: null,
  bestPhotoId: 1,
  flying: 0,
});
const info = (classId: number, over: Partial<SpeciesInfo> = {}): SpeciesInfo => ({
  classId,
  en: `Bird ${classId}`,
  zh: null,
  zhTw: null,
  sci: null,
  familySci: null,
  familyZh: null,
  familyEn: null,
  genus: null,
  iocSort: null,
  iucn: null,
  gbifRarity: null,
  chinaProtection: null,
  ...over,
});

const entries = [entry(1, 10, 5), entry(2, 20, 50), entry(3, 30, 20), entry(4, 40, 1)];
const infos = new Map<number, SpeciesInfo>([
  [10, info(10, { iocSort: 300, gbifRarity: 0.2, zh: "白鹭", sci: "Egretta garzetta" })],
  [20, info(20, { iocSort: 100, gbifRarity: null, zh: "苍鹭", en: "Grey Heron" })],
  [30, info(30, { iocSort: null, gbifRarity: 0.9, zhTw: "蒼鷺" })],
  [40, info(40, { iocSort: 200, gbifRarity: 0.5 })],
]);
const ids = (l: LifeEntry[]) => l.map((e) => e.classId);

describe("sortLifeList", () => {
  it("by number ascending", () => {
    expect(ids(sortLifeList([entries[2], entries[0], entries[1]], infos, "number"))).toEqual([10, 20, 30]);
  });
  it("by family: ioc_sort ascending, missing last", () => {
    expect(ids(sortLifeList(entries, infos, "family"))).toEqual([20, 40, 10, 30]);
  });
  it("by rarity: gbif_rarity descending, null last", () => {
    expect(ids(sortLifeList(entries, infos, "rarity"))).toEqual([30, 40, 10, 20]);
  });
  it("by photo count descending", () => {
    expect(ids(sortLifeList(entries, infos, "photos"))).toEqual([20, 30, 10, 40]);
  });
  it("does not mutate the input", () => {
    const copy = [...entries];
    sortLifeList(entries, infos, "photos");
    expect(entries).toEqual(copy);
  });
});

describe("filterLifeList", () => {
  it("empty query keeps everything", () => {
    expect(filterLifeList(entries, infos, "  ", "zh-CN")).toHaveLength(4);
  });
  it("matches zh, en and scientific names case-insensitively", () => {
    expect(ids(filterLifeList(entries, infos, "白", "zh-CN"))).toEqual([10]);
    expect(ids(filterLifeList(entries, infos, "grey", "en"))).toEqual([20]);
    expect(ids(filterLifeList(entries, infos, "EGRETTA", "zh-CN"))).toEqual([10]);
    expect(ids(filterLifeList(entries, infos, "蒼", "zh-TW"))).toEqual([30]);
  });
  it("drops entries whose info is unknown when a query is set", () => {
    expect(filterLifeList(entries, new Map(), "x", "en")).toEqual([]);
  });
});

describe("monthBars", () => {
  it("always returns 12 months, filling gaps", () => {
    const b = monthBars([{ month: 3, lifeNew: 2, yearNew: 4, photos: 9 }]);
    expect(b).toHaveLength(12);
    expect(b[2]).toMatchObject({ month: 3, life: 0.5, year: 1 });
    expect(b[0]).toMatchObject({ month: 1, life: 0, year: 0 });
  });
  it("normalizes to the tallest bar", () => {
    const b = monthBars([
      { month: 1, lifeNew: 1, yearNew: 2, photos: 1 },
      { month: 2, lifeNew: 4, yearNew: 8, photos: 1 },
    ]);
    expect(b[0].year).toBeCloseTo(0.25);
    expect(b[1].year).toBe(1);
    expect(b[1].life).toBe(0.5);
  });
  it("does not divide by zero when all are 0", () => {
    const b = monthBars([]);
    expect(b.every((x) => x.life === 0 && x.year === 0)).toBe(true);
  });
});

describe("lifeNewInMonth", () => {
  it("lists life-first species of that year and month, in shot order", () => {
    const l = [
      entry(1, 1, 1, "2026-03-05T10:00:00"),
      entry(2, 2, 1, "2026-03-01T10:00:00"),
      entry(3, 3, 1, "2025-03-01T10:00:00"),
      entry(4, 4, 1, null),
      entry(5, 5, 1, "2026-04-01T10:00:00"),
    ];
    expect(lifeNewInMonth(l, 2026, 3).map((e) => e.classId)).toEqual([2, 1]);
  });
});

describe("regionLabel", () => {
  const names = new Map([["CN", { code: "CN", nameEn: "China", nameZh: "中国" }]]);
  it("picks by language, falls back to the code, null is unknown", () => {
    expect(regionLabel("CN", names, "zh-CN", "未知")).toBe("中国");
    expect(regionLabel("CN", names, "en", "未知")).toBe("China");
    expect(regionLabel("XX", names, "en", "未知")).toBe("XX");
    expect(regionLabel(null, names, "en", "未知")).toBe("未知");
  });
});

describe("recordPlaceLabel", () => {
  const names = new Map([
    ["AU", { code: "AU", nameEn: "Australia", nameZh: "澳大利亚" }],
    ["AU-VIC", { code: "AU-VIC", nameEn: "Victoria", nameZh: "维多利亚" }],
  ]);
  it("joins country and region", () => {
    expect(recordPlaceLabel("AU", "AU-VIC", names, "zh-CN", "未知")).toBe("澳大利亚 · 维多利亚");
    expect(recordPlaceLabel("AU", "AU-VIC", names, "en", "未知")).toBe("Australia · Victoria");
  });
  it("shows only the country when there is no region", () => {
    expect(recordPlaceLabel("AU", null, names, "en", "未知")).toBe("Australia");
  });
  it("falls back to codes and to the unknown label", () => {
    expect(recordPlaceLabel("XX", null, names, "en", "未知")).toBe("XX");
    expect(recordPlaceLabel(null, null, names, "en", "未知")).toBe("未知");
  });
});
