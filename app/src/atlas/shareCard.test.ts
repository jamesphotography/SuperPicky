import { describe, expect, it } from "vitest";
import type { ArtworkItem, Recap, RegionInfo, SpeciesInfo } from "./atlasApi";
import {
  cardFileName,
  coverCrop,
  DEFAULT_OPTIONS,
  fitText,
  gridCells,
  cardLanguage,
  faceAlias,
  fontsFor,
  parseOptions,
  pickWorks,
  plumageOf,
  rankCandidates,
  singleWords,
  swapWork,
  wrapName,
  yearWords,
  type CardShow,
} from "./shareCard";

const pitta = {
  classId: 7780, en: "Rainbow Pitta", zh: "彩虹八色鸫", zhTw: "彩虹八色鶇", sci: "Pitta iris",
  orderSci: "PASSERIFORMES", orderZh: "雀形目", familySci: "Pittidae", familyZh: "八色鸫科", familyEn: "Pittas",
} as SpeciesInfo;
const regions = [
  { code: "AU", parent: null, nameEn: "Australia", nameZh: "澳大利亚" },
  { code: "AU-NT", parent: "AU", nameEn: "Northern Territory", nameZh: "北领地" },
] as RegionInfo[];
const art = (over: Partial<ArtworkItem>) =>
  ({
    id: 1, classId: 7780, species: pitta, shotAt: null, archivedAt: "2026-12-01T00:00:00Z", lat: null, lon: null,
    country: null, region: null, placeNote: null, camera: null, lens: null, focalMm: null, aperture: null,
    shutter: null, iso: null, rating: 0, isCover: false, caption: null, tags: [], ...over,
  }) as ArtworkItem;
const all: CardShow = { otherName: true, sci: true, date: true, place: true, gear: true };

describe("singleWords", () => {
  const full = art({
    shotAt: "2026-09-05T08:34:01", country: "AU", region: "AU-NT", camera: "NIKON Z 9", focalMm: 600,
    aperture: "f/4", shutter: "1/500s", iso: 3200,
  });
  it("writes what is known", () => {
    expect(singleWords(full, regions, "zh-CN", all)).toEqual({
      name: "彩虹八色鸫", otherName: "Rainbow Pitta", sci: "Pitta iris", taxon: "雀形目 · 八色鸫科",
      date: "2026-09-05", place: "北领地", gear: "NIKON Z 9 · 600mm", exposure: "f/4 · 1/500s · ISO 3200",
    });
  });
  it("swaps the two names in English", () => {
    const w = singleWords(full, regions, "en", all);
    expect([w.name, w.otherName, w.taxon]).toEqual(["Rainbow Pitta", "彩虹八色鸫", "Passeriformes · Pittas"]);
  });
  it("leaves unknown and hidden things blank", () => {
    expect(singleWords(art({}), regions, "zh-CN", all)).toMatchObject({ date: "", place: "", gear: "", exposure: "" });
    const none: CardShow = { otherName: false, sci: false, date: false, place: false, gear: false };
    expect(singleWords(full, regions, "zh-CN", none)).toEqual({
      name: "彩虹八色鸫", otherName: "", sci: "", taxon: "", date: "", place: "", gear: "", exposure: "",
    });
  });
  it("does not print the same name twice when there is no translation", () => {
    const w = singleWords(art({ species: { ...pitta, zh: null, zhTw: null } }), regions, "zh-CN", all);
    expect([w.name, w.otherName]).toEqual(["Rainbow Pitta", ""]);
  });
  it("never gives away the spot", () => {
    const secret = art({ ...full, lat: -12.3456, lon: 130.9876, placeNote: "秘密鸟点", caption: "私密说明", tags: ["私密标签"] });
    const w = singleWords(secret, regions, "zh-CN", all);
    expect(JSON.stringify(w) + cardFileName([w.name, w.date])).not.toMatch(/12\.3|130\.9|秘密|私密/);
  });
});

describe("yearWords", () => {
  const recap = {
    year: "2026", species: 2, newSpecies: 1, artworks: 3, records: 0, places: [{ code: "AU-NT", species: 2 }],
    bars: [{ key: "08", species: 2, photos: 3 }], fresh: [{ species: pitta }], seen: [pitta, { ...pitta, classId: 9, zh: "冠鸠" }],
  } as unknown as Recap;
  const t = ((key: string, o?: { count?: number; year?: string }) => `${key}:${o?.count ?? o?.year ?? ""}`) as never;
  it("uses the numbers of the page and marks the new birds", () => {
    const w = yearWords(recap, "zh-CN", t, "");
    expect([w.title, w.species, w.fresh]).toEqual(["atlas.share.yearTitle:2026", "2", "atlas.recap.newSpecies:1"]);
    expect(w.stats).toEqual(["atlas.opening.artworks:3", "atlas.opening.places:1"]);
    expect(w.names).toEqual([{ name: "彩虹八色鸫", isNew: true }, { name: "冠鸠", isNew: false }]);
  });
  it("has no new birds over all years, and takes the user's own title", () => {
    const w = yearWords({ ...recap, year: null, newSpecies: null, fresh: [] }, "zh-CN", t, "  我的十年 ");
    expect([w.title, w.fresh]).toEqual(["我的十年", ""]);
    expect(w.names.some((n) => n.isNew)).toBe(false);
  });
});

describe("rankCandidates", () => {
  const ids = (list: readonly ArtworkItem[]) => list.map((a) => a.id);
  it("counts a year by the time of the shot alone, as the recap does", () => {
    const undated = [art({ id: 1, archivedAt: "2026-09-01" })];
    expect(rankCandidates(undated, "2026")).toEqual([]);
    expect(rankCandidates(undated, null)).toHaveLength(1);
  });
  it("takes one of each species before any second, best first", () => {
    const list = [
      art({ id: 1, classId: 1, rating: 3 }), art({ id: 2, classId: 1, rating: 5 }),
      art({ id: 3, classId: 2, rating: 4, isCover: true }), art({ id: 4, classId: 2, rating: 4 }),
    ];
    expect(ids(rankCandidates(list, null))).toEqual([2, 3, 4, 1]);
  });
  it("shows two exports of one shot only once", () => {
    const shotAt = "2026-09-05T08:34:01";
    expect(rankCandidates([art({ id: 1, shotAt }), art({ id: 2, shotAt })], null)).toHaveLength(1);
  });
  const list = Array.from({ length: 11 }, (_, i) => art({ id: i + 1, classId: i + 1, rating: 12 - i }));
  it("swaps one place and leaves the others where they are", () => {
    const nine = pickWorks(list);
    expect(ids(nine)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    const once = swapWork(nine, 1, list, new Set());
    expect(ids(once)).toEqual([1, 10, 3, 4, 5, 6, 7, 8, 9]);
    // 再点继续往下，到头后从最前面没用上的接着来 / Goes on down the list, then around to the first unused one.
    const twice = swapWork(once, 1, list, new Set());
    expect(ids(twice)).toEqual([1, 11, 3, 4, 5, 6, 7, 8, 9]);
    expect(ids(swapWork(twice, 1, list, new Set()))).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });
  it("passes over photos that cannot be read, and keeps the photo when there is no other", () => {
    expect(ids(swapWork(pickWorks(list), 0, list, new Set([10])))).toEqual([11, 2, 3, 4, 5, 6, 7, 8, 9]);
    const five = list.slice(0, 5);
    expect(swapWork(five, 2, five, new Set())).toBe(five);
  });
});

describe("layout", () => {
  it("fills the area with one to nine cells that never overlap", () => {
    for (const area of [{ x: 0, y: 640, w: 1500, h: 1360 }, { x: 680, y: 0, w: 1320, h: 1500 }])
      for (let n = 1; n <= 9; n++) {
        const cells = gridCells(n, area, 10);
        expect(cells).toHaveLength(n);
        cells.forEach((a, i) => {
          expect(a.x).toBeGreaterThanOrEqual(area.x - 0.01);
          expect(a.y).toBeGreaterThanOrEqual(area.y - 0.01);
          expect(a.x + a.w).toBeLessThanOrEqual(area.x + area.w + 0.01);
          expect(a.y + a.h).toBeLessThanOrEqual(area.y + area.h + 0.01);
          for (const b of cells.slice(i + 1))
            expect(a.x + a.w <= b.x + 0.01 || b.x + b.w <= a.x + 0.01 || a.y + a.h <= b.y + 0.01 || b.y + b.h <= a.y + 0.01).toBe(true);
        });
      }
  });
  it("crops inside the picture at any focus", () => {
    const cell = { x: 0, y: 0, w: 300, h: 400 };
    expect(coverCrop(2000, 1000, cell, { x: 0, y: 0 })).toEqual({ x: 0, y: 0, w: 750, h: 1000 });
    expect(coverCrop(2000, 1000, cell, { x: 1, y: 1 })).toEqual({ x: 1250, y: 0, w: 750, h: 1000 });
  });
  it("shrinks a long line, then cuts it", () => {
    const measure = (s: string, size: number) => [...s].length * size;
    expect(fitText("abcd", 10, 5, 40, measure)).toEqual({ text: "abcd", size: 10 });
    expect(fitText("abcd", 10, 5, 20, measure)).toEqual({ text: "abcd", size: 5 });
    expect(fitText("abcdefgh", 10, 5, 20, measure)).toEqual({ text: "abc…", size: 5 });
  });
  it("breaks names between words, or between characters in Chinese", () => {
    const fits = (n: number) => (s: string) => [...s].length <= n;
    expect(wrapName("Rose-crowned Fruit Dove", 2, fits(13))).toEqual(["Rose-crowned", "Fruit Dove"]);
    expect(wrapName("娇美细尾鹩莺", 2, fits(4))).toEqual(["娇美细", "尾鹩莺"]);
    expect(wrapName("A B", 2, fits(9))).toEqual(["A B"]);
  });
});

describe("plumageOf", () => {
  const paint = (at: (x: number, y: number) => number[]) => {
    const px = new Uint8ClampedArray(60 * 60 * 4);
    for (let y = 0; y < 60; y++) for (let x = 0; x < 60; x++) px.set([...at(x, y), 255], (y * 60 + x) * 4);
    return px;
  };
  it("takes the colours of the middle, not of the background around it", () => {
    const red = (x: number, y: number) => (Math.hypot(x - 30, y - 30) < 11 ? [200, 20, 20] : [30, 160, 40]);
    expect(plumageOf(paint(red), 60, 60)[0]).toBe("#c81414");
  });
  it("always gives at least one colour", () => {
    expect(plumageOf(paint(() => [90, 90, 90]), 60, 60)).toEqual(["#5a5a5a"]);
  });
});

describe("options and file names", () => {
  it("reads back what was saved and replaces what makes no sense", () => {
    const mine = { ...DEFAULT_OPTIONS, shape: "landscape", single: "plate", show: { ...DEFAULT_OPTIONS.show, place: false } };
    expect(parseOptions(JSON.stringify(mine))).toEqual(mine);
    for (const bad of [null, "", "{", "3", "null"]) expect(parseOptions(bad)).toEqual(DEFAULT_OPTIONS);
    expect(parseOptions('{"shape":"round","tone":"light","show":{"place":"no","date":false}}')).toEqual({
      ...DEFAULT_OPTIONS, tone: "light", show: { ...DEFAULT_OPTIONS.show, date: false },
    });
  });
  it("remembers the language, faces and size of the words", () => {
    const mine = { ...DEFAULT_OPTIONS, lang: "en", size: "large", han: "kai", latin: "georgia" } as const;
    expect(parseOptions(JSON.stringify(mine))).toEqual(mine);
    expect(parseOptions('{"lang":"fr","size":9,"han":"x","latin":null}')).toEqual(DEFAULT_OPTIONS);
  });
  it("remembers a font of the user's own", () => {
    const mine = { ...DEFAULT_OPTIONS, han: "font:方正 清刻本\"悦宋", latin: "font:Gill Sans" } as const;
    expect(parseOptions(JSON.stringify(mine))).toEqual(mine);
    expect(parseOptions('{"han":"font:"}').han).toBe("auto");
  });
  it("offers each language the fonts that can write it, under the name its reader knows", () => {
    const font = (name: string, over: object) => ({ name, zh: null, hans: false, hant: false, latin: true, ...over });
    const all = [
      font("FZQingKe", { zh: "方正清刻本", hans: true }), font("Ming TC", { hant: true }),
      font("Gill Sans", {}), font("Dingbats", { latin: false }), font("Odd", { zh: "Regular", hans: true }), font("Both", { hans: true, hant: true }),
    ];
    expect(fontsFor("han", all, "zh-CN", "zh-CN")).toEqual([{ name: "FZQingKe", label: "方正清刻本" }, { name: "Both", label: "Both" }, { name: "Odd", label: "Odd" }]);
    expect(fontsFor("han", all, "zh-TW", "zh-TW").map((f) => f.name)).toEqual(["Both", "Ming TC"]);
    expect(fontsFor("han", all, "en", "en").map((f) => f.label)).toEqual(["Both", "FZQingKe", "Odd"]);
    // 有汉字的字体排在最前会把中文也接管 / One with Chinese in it would take over the Chinese as well.
    expect(fontsFor("latin", all, "zh-CN", "zh-CN").map((f) => f.name)).toEqual(["Gill Sans"]);
  });
  it("gives a font an alias that is safe in a style sheet", () => {
    expect(faceAlias('A "b"; 字')).toMatch(/^[a-z0-9-]+$/);
    expect(faceAlias("ab")).not.toBe(faceAlias("a b"));
  });
  it("follows the interface until a language is chosen", () => {
    expect(cardLanguage(null, "zh-TW")).toBe("zh-TW");
    expect(cardLanguage("zh", "zh-TW")).toBe("zh-TW");
    expect(cardLanguage("zh", "en")).toBe("zh-CN");
    expect(cardLanguage("en", "zh-CN")).toBe("en");
  });
  it("makes names every system accepts", () => {
    expect(cardFileName(["Pitta: a/b?", "", "2026-08-03"])).toBe("Pitta_ a_b_-2026-08-03.jpg");
    expect(cardFileName(["", ""])).toBe("SuperPicky.jpg");
  });
});

it("never breaks inside a Latin word of a mixed name", () => {
  const lines = wrapName("2026 年我的 Kakadu 观鸟之旅", 2, (s) => s.length <= 12);
  expect(lines).toHaveLength(2);
  expect(lines.some((l) => l.includes("Kakadu"))).toBe(true);
});
