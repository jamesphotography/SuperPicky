import { describe, expect, it } from "vitest";
import { CARD_SIZES, faceAlias, type Rect, type SingleWords } from "./shareCard";
import { CARD_SIZE, inkOn, paintCard, yearCells, type Card, type CardLook, type Picture } from "./shareCardPaint";

interface Word extends Rect {
  text: string;
  font: string;
}

/** 记下画了什么的假画布：每个字符宽 0.6 个字号 / A canvas that only takes notes; each character is 0.6 em wide. */
function notebook() {
  const words: Word[] = [];
  const pictures: Rect[] = [];
  const size = () => Number(/([\d.]+)px/.exec(state.font)![1]);
  const state = {
    font: "10px x",
    measureText: (s: string) => ({ width: [...s].length * size() * 0.6 }),
    fillText: (text: string, x: number, y: number) =>
      void words.push({ text, x, y: y - size() * 0.8, w: [...text].length * size() * 0.6, h: size(), font: state.font }),
    drawImage: (_: unknown, ...a: number[]) => void pictures.push({ x: a[4], y: a[5], w: a[6], h: a[7] }),
    getTransform: () => ({ a: 1 }),
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
  };
  const g = new Proxy(state, { get: (o, k) => (k in o ? o[k as keyof typeof o] : () => {}), set: (o, k, v) => Reflect.set(o, k, v) });
  const canvas = { width: 0, height: 0, getContext: () => g } as unknown as HTMLCanvasElement;
  return { canvas, words, pictures };
}

const photo = { width: 2048, height: 1365 } as Picture;
const look = (over: Partial<CardLook> = {}): CardLook => ({ shape: "portrait", tone: "dark", author: "", appName: "", font: "sans", han: "auto", latin: "auto", size: "standard", ...over });
const shapes = ["portrait", "landscape"] as const;
const long: SingleWords = {
  name: "Chestnut-backed Buttonquail of the Northern Escarpment Woodlands", otherName: "A rather long second name for the very same bird",
  sci: "Turnix castanotus longissimus nominatus", taxon: "Charadriiformes · Buttonquail and allies", date: "2026-09-05",
  place: "Newfoundland and Labrador", gear: "Canon EOS R5 Mark II · 1200mm", exposure: "f/11 · 1/12800s · ISO 102400",
};
const blank: SingleWords = { name: "冠鸠", otherName: "", sci: "", taxon: "", date: "", place: "", gear: "", exposure: "" };
const single = (style: (Card & { kind: "single" })["style"], words: SingleWords): Card =>
  ({ kind: "single", style, photo, focus: { x: 0.5, y: 0.5 }, swatches: ["#112233", "#ffeedd", "#aa0000"], ground: 0, words });
const year = (style: (Card & { kind: "year" })["style"], n: number, names = 45): Card => ({
  kind: "year", style, photos: Array.from({ length: n }, () => photo),
  words: {
    title: "A decade of birds in the far north of Australia", species: "1,045", unit: "species", fresh: "1,044 new", stats: ["12,077 artworks", "1 records", "37 places"],
    names: Array.from({ length: names }, (_, i) => ({ name: `White-throated Treecreeper ${i}`, isNew: i % 2 === 0 })),
    bars: Array.from({ length: 12 }, (_, i) => ({ label: `M${i}`, species: i })),
  },
});
const inside = (r: Rect, [w, h]: readonly [number, number]) => r.x >= -0.5 && r.y >= -0.5 && r.x + r.w <= w + 0.5 && r.y + r.h <= h + 0.5;
const meet = (a: Rect, b: Rect) => a.x < b.x + b.w - 0.5 && b.x < a.x + a.w - 0.5 && a.y < b.y + b.h - 0.5 && b.y < a.y + a.h - 0.5;

const AUTHOR = "Photographed by Somebody With An Extremely Long Name Indeed";
const cards: [string, Card][] = [
  ...(["gallery", "cover", "plate", "plumage"] as const).map((s): [string, Card] => [s, single(s, long)]),
  ...(["mosaic", "rings", "checklist"] as const).map((s): [string, Card] => [s, year(s, 9)]),
];

describe.each(shapes)("%s cards", (shape) => {
  it.each(cards.flatMap(([name, card]) => CARD_SIZES.map((size) => [name, size, card] as const)))(
    "%s keeps long words on the card and apart (%s)", (_, size, card) => {
    const { canvas, words } = notebook();
    paintCard(canvas, card, look({ shape, size, author: AUTHOR, appName: "SuperPicky" }), 1);
    for (const w of words) expect(inside(w, CARD_SIZE[shape]), w.text).toBe(true);
    words.forEach((a, i) => words.slice(i + 1).forEach((b) => expect(meet(a, b), `${a.text} × ${b.text}`).toBe(false)));
  });

  it.each(["mosaic", "rings", "checklist"] as const)("%s never cuts the number of species short", (style) => {
    const { canvas, words } = notebook();
    paintCard(canvas, year(style, 9), look({ shape }), 1);
    expect(words.map((w) => w.text)).toContain("1,045");
  });

  it.each(["gallery", "cover", "plate", "plumage"] as const)("%s draws nothing for what is missing", (style) => {
    const { canvas, words } = notebook();
    paintCard(canvas, single(style, blank), look({ shape }), 1);
    expect(words.map((w) => w.text).join("")).toBe("冠鸠");
  });

  it.each(["mosaic", "rings", "checklist"] as const)("%s shows each photo in its own frame, clear of the words", (style) => {
    for (let n = 1; n <= 9; n++) {
      const { canvas, words, pictures } = notebook();
      paintCard(canvas, year(style, n), look({ shape }), 1);
      const cells = yearCells(style, n, shape);
      expect(pictures).toEqual(cells);
      cells.forEach((c, i) => {
        expect(inside(c, CARD_SIZE[shape])).toBe(true);
        if (style !== "rings") cells.slice(i + 1).forEach((d) => expect(meet(c, d)).toBe(false));
        words.forEach((w) => expect(meet(w, c), `${n}: ${w.text}`).toBe(false));
      });
    }
  });
});

describe("unusual cards", () => {
  it.each([2.6, 4])("gallery keeps its words apart beside a %s:1 panorama", (ratio) => {
    const { canvas, words } = notebook();
    const card = { ...single("gallery", long), photo: { width: 1000 * ratio, height: 1000 } } as Card;
    paintCard(canvas, card, look({ shape: "landscape", author: AUTHOR, appName: "SuperPicky" }), 1);
    words.forEach((a, i) => words.slice(i + 1).forEach((b) => expect(meet(a, b), `${a.text} × ${b.text}`).toBe(false)));
  });
  it("rings keeps the labels apart over many years", () => {
    const { canvas, words } = notebook();
    const card = year("rings", 9) as Card & { kind: "year" };
    card.words.bars = Array.from({ length: 40 }, (_, i) => ({ label: String(1988 + i), species: i }));
    paintCard(canvas, card, look(), 1);
    words.forEach((a, i) => words.slice(i + 1).forEach((b) => expect(meet(a, b), `${a.text} × ${b.text}`).toBe(false)));
  });
});

describe("checklist", () => {
  it.each(shapes)("never prints a name too small to read (%s)", (shape) => {
    for (const names of [45, 200, 500]) {
      const { canvas, words } = notebook();
      paintCard(canvas, year("checklist", 3, names), look({ shape }), 1);
      for (const w of words.filter((x) => x.text.startsWith("White"))) expect(w.h).toBeGreaterThanOrEqual(16.9);
    }
  });
  const listed = (names: number) => {
    const { canvas, words } = notebook();
    paintCard(canvas, year("checklist", 3, names), look(), 1);
    return words.map((w) => w.text);
  };
  it("names every bird when they fit", () => {
    expect(listed(45).filter((t) => t.startsWith("White-throated"))).toHaveLength(45);
  });
  it("says how many more there are when they do not", () => {
    const words = listed(1200);
    const shown = words.filter((t) => t.startsWith("White")).length;
    expect(shown).toBeGreaterThan(40);
    expect(words).toContain(`+${1200 - shown}`);
  });
});

describe("type", () => {
  const short: SingleWords = { ...blank, otherName: "Crested Pigeon", date: "2026-09-05", place: "北领地" };
  const drawn = (style: (Card & { kind: "single" })["style"], over: Partial<CardLook>) => {
    const { canvas, words } = notebook();
    paintCard(canvas, single(style, short), look(over), 1);
    return words;
  };
  it.each(["gallery", "cover", "plate", "plumage"] as const)("%s prints its details larger or smaller", (style) => {
    const height = (size: CardLook["size"]) => drawn(style, { size }).find((w) => w.text.startsWith("2026"))!.h;
    expect(height("small")).toBeLessThan(height("standard"));
    expect(height("large")).toBeGreaterThan(height("standard"));
  });
  it("sets Latin letters and Chinese in the faces chosen, on every line", () => {
    for (const w of drawn("plate", { han: "kai", latin: "georgia" })) {
      expect(w.font.indexOf("Georgia")).toBeGreaterThan(0);
      expect(w.font.indexOf("Georgia")).toBeLessThan(w.font.indexOf("Kaiti"));
    }
  });
  it("puts the user's own fonts first, and the style's behind them for what they lack", () => {
    const name = drawn("gallery", { han: "font:Brush", latin: "font:Gill" })[0].font;
    const at = [faceAlias("Gill"), "Palatino", faceAlias("Brush"), "Songti"].map((f) => name.indexOf(f));
    expect(Math.min(...at)).toBeGreaterThan(0);
    expect(at).toEqual([...at].sort((a, b) => a - b));
  });
  it("keeps the style's own Latin face when only the Chinese one is chosen", () => {
    const name = drawn("gallery", { han: "sans" })[0].font;
    expect(name.indexOf("Palatino")).toBeLessThan(name.indexOf("PingFang"));
    expect(name).not.toContain("Songti");
  });
});

describe("paintCard", () => {
  it("draws the preview exactly like the export, only smaller", () => {
    const [big, small] = [notebook(), notebook()];
    const card = single("plate", long);
    paintCard(big.canvas, card, look(), 1);
    paintCard(small.canvas, card, look(), 0.4);
    expect([small.canvas.width, small.canvas.height]).toEqual([600, 800]);
    expect(small.words).toEqual(big.words);
  });
  it("picks ink that can be read", () => {
    expect(inkOn("#f0c020").ink).toBe("#14130f");
    expect(inkOn("#0d5068").ink).toBe("#ffffff");
  });
});
