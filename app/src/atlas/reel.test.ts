import { describe, expect, it } from "vitest";
import type { ArtworkItem, RegionInfo } from "./atlasApi";
import { byTime, DEFAULT_REEL, moveWork, parseReelOptions, placeShot, REEL_MAX, reelAt, reelSeconds, reelTitle, REEL_STYLES, splitTitle, stillAt, toggleWork, wallTiles } from "./reel";

const regions = [
  { code: "AU", parent: null, nameEn: "Australia", nameZh: "澳大利亚" },
  { code: "AU-NT", parent: "AU", nameEn: "Northern Territory", nameZh: "北领地" },
] as RegionInfo[];
const art = (id: number, shotAt: string | null, region: string | null = "AU-NT") =>
  ({ id, shotAt, region, country: "AU", placeNote: "Secret hide" }) as ArtworkItem;
const t = ((key: string) => key) as never;

describe("the timeline of a reel", () => {
  it("runs for about a minute with twenty photos, or half that in quick cuts", () => {
    expect(reelSeconds(5, "cinema")).toBeCloseTo(18.1);
    expect(reelSeconds(20, "cinema")).toBeCloseTo(60.1);
    expect(reelSeconds(20, "quick")).toBeLessThan(31);
  });
  const all = REEL_STYLES.flatMap((style) => [5, 20].map((n) => [style, n] as const));
  it.each(all)("never goes blank and never goes back (%s, %i photos)", (style, n) => {
    let last = 0;
    for (let f = 0; f < Math.ceil(reelSeconds(n, style) * 30); f++) {
      const { shots, caption, title, end } = reelAt(f / 30, n, style);
      expect(shots[0].alpha).toBe(1);
      expect(shots.length).toBeLessThanOrEqual(2);
      for (const s of shots) {
        expect(s.index).toBeGreaterThanOrEqual(last);
        expect(s.index).toBeLessThan(n);
        expect(s.into).toBeGreaterThanOrEqual(0);
        expect(s.into).toBeLessThanOrEqual(1);
      }
      last = shots[0].index;
      // 换照片时没有字，字也不会和片头片尾叠在一起 / No words while photos change or beside the title and the end.
      if (caption) expect([shots.length, shots[0].index, title, end]).toEqual([1, caption.index, 0, 0]);
    }
    expect(last).toBe(n - 1);
  });
  it.each(REEL_STYLES)("%s opens on the title, gives every photo its words and ends on the signature", (style) => {
    expect(reelAt(0, 5, style)).toMatchObject({ shots: [{ index: 0, alpha: 1 }], title: 1, caption: null, end: 0 });
    for (let i = 0; i < 5; i++) expect(reelAt(stillAt(i, style), 5, style)).toMatchObject({ caption: { index: i, alpha: 1 } });
    expect(reelAt((Math.ceil(reelSeconds(5, style) * 30) - 1) / 30, 5, style)).toMatchObject({ title: 0, caption: null, end: 1 });
  });
});

describe("placing a photo", () => {
  const [wide, tall] = [[1920, 1080], [1080, 1920]] as const;
  it.each([[2048, 1365, wide], [1365, 2048, tall]])("%i×%i fills a frame of its own way round", (pw, ph, [w, h]) => {
    for (const into of [0, 0.5, 1]) {
      const { rect: r, whole } = placeShot(pw, ph, w, h, into);
      expect(whole).toBe(false);
      expect(r.x).toBeLessThanOrEqual(0.001);
      expect(r.y).toBeLessThanOrEqual(0.001);
      expect(r.x + r.w).toBeGreaterThanOrEqual(w - 0.001);
      expect(r.y + r.h).toBeGreaterThanOrEqual(h - 0.001);
      expect(r.w / r.h).toBeCloseTo(pw / ph);
    }
  });
  it.each([[2048, 1365, tall], [1365, 2048, wide], [2048, 2048, wide], [2048, 300, wide]])("%i×%i is never cut in the other", (pw, ph, [w, h]) => {
    let size = 0;
    for (const into of [0, 0.5, 1]) {
      const { rect: r, whole } = placeShot(pw, ph, w, h, into);
      expect(whole).toBe(true);
      expect(r.x).toBeGreaterThanOrEqual(-0.001);
      expect(r.y).toBeGreaterThanOrEqual(-0.001);
      expect(r.x + r.w).toBeLessThanOrEqual(w + 0.001);
      expect(r.y + r.h).toBeLessThanOrEqual(h + 0.001);
      expect(r.w / r.h).toBeCloseTo(pw / ph);
      expect(r.w).toBeGreaterThan(size);
      size = r.w;
    }
  });
});

describe("the photos of a reel", () => {
  it("go by the time they were taken, undated ones last", () => {
    const list = [art(4, null), art(3, "2026-05-01"), art(2, "2025-01-01"), art(1, "2026-05-01")];
    expect(byTime(list).map((a) => a.id)).toEqual([2, 1, 3, 4]);
  });
  it("move where they are dropped", () => {
    const list = ["a", "b", "c"];
    expect(moveWork(list, 0, 2)).toEqual(["b", "c", "a"]);
    expect(moveWork(list, 2, 0)).toEqual(["c", "a", "b"]);
    for (const [from, to] of [[0, 3], [0, -1], [5, 0], [1, 1]]) expect(moveWork(list, from, to)).toEqual(list);
  });
  it("are chosen and dropped one by one, up to the limit", () => {
    const a = art(1, null);
    expect(toggleWork([], a)).toEqual([a]);
    // 筛选后重新读来的是另一个对象 / After a new query the same photo is another object.
    expect(toggleWork([a, art(2, null)], { ...a }).map((w) => w.id)).toEqual([2]);
    const full = Array.from({ length: REEL_MAX }, (_, i) => art(i + 10, null));
    expect(toggleWork(full, a)).toBe(full);
    expect(toggleWork(full, full[3])).toHaveLength(REEL_MAX - 1);
  });
  it("give the reel its title", () => {
    const title = (...list: ArtworkItem[]) => reelTitle(list, regions, "zh-CN", t);
    expect(title(art(1, "2026-01-01"), art(2, "2026-09-01"))).toBe("2026 · 北领地");
    expect(title(art(1, "2025-01-01"), art(2, "2026-09-01"), art(3, null))).toBe("2025–2026 · 北领地");
    expect(title(art(1, "2026-01-01"), art(2, "2026-09-01", null))).toBe("2026");
    expect(title(art(1, null))).toBe("北领地");
    expect(title(art(1, null), art(2, null, null))).toBe("atlas.share.myTree");
  });
});

it("remembers the choices of a reel, and mends what makes no sense", () => {
  const mine = { ...DEFAULT_REEL, style: "quick", shape: "landscape", lang: "en", han: "font:方正清刻本", size: "large", credit: false, show: { otherName: false, date: true, place: false } } as const;
  expect(parseReelOptions(JSON.stringify(mine))).toEqual(mine);
  for (const bad of [null, "{", "3", "null"]) expect(parseReelOptions(bad)).toEqual(DEFAULT_REEL);
  expect(parseReelOptions('{"style":"opera","shape":"round","size":"small","show":{"date":"no"}}')).toEqual({ ...DEFAULT_REEL, size: "small" });
});

describe("a wall of photos", () => {
  const sizes = Array.from({ length: 20 }, (_, i) => (i % 3 ? { width: 2048, height: 1365 } : { width: 1365, height: 2048 }));
  it.each([5, 12, 20])("holds all %i photos whole, apart and filling the frame well", (n) => {
    for (const [w, h] of [[1080, 1920], [1080, 1440], [1920, 1080]]) {
      const { tiles, height } = wallTiles(sizes.slice(0, n), w, h, 12);
      expect(tiles).toHaveLength(n);
      tiles.forEach((a, i) => {
        expect(a.w / a.h).toBeCloseTo(sizes[i].width / sizes[i].height);
        expect(a.x >= -0.01 && a.y >= -0.01 && a.x + a.w <= w + 0.01 && a.y + a.h <= height + 0.01).toBe(true);
        tiles.slice(i + 1).forEach((b) => expect(a.x + a.w <= b.x + 0.01 || b.x + b.w <= a.x + 0.01 || a.y + a.h <= b.y + 0.01 || b.y + b.h <= a.y + 0.01).toBe(true));
      });
      const k = Math.min(1, h / height);
      expect((w * k * height * k) / (w * h)).toBeGreaterThan(0.5);
    }
  });
  it("puts each photo next to the one shown before it", () => {
    const { tiles } = wallTiles(Array.from({ length: 12 }, () => ({ width: 3, height: 2 })), 1080, 1920, 12);
    tiles.slice(1).forEach((b, i) => {
      const a = tiles[i];
      // 换行时就在正下方，不用横穿整面墙 / A new row starts right below, not across the whole wall.
      expect(Math.abs(b.x - a.x) + Math.abs(b.y - a.y)).toBeLessThan(a.w + a.h + 20);
    });
  });
});

it.each([
  ["2026 年拍鸟回顾", "2026", "拍鸟回顾"],
  ["2026 in birds", "2026", "in birds"],
  ["2024–2026 · 北领地", "2024–2026", "北领地"],
  ["2026", "2026", ""],
  ["我的生命树", "", "我的生命树"],
  ["20260101 晨拍", "", "20260101 晨拍"],
])("sets the year of %s apart", (title, figure, rest) => expect(splitTitle(title)).toEqual({ figure, rest }));
