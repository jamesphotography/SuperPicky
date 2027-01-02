import { describe, expect, it, vi } from "vitest";
import { ReelPainter, type ReelLook } from "./reelPaint";
import { REEL_STYLES, reelAt, reelSeconds, stillAt } from "./reel";
import { CARD_SIZES, type Rect, type SingleWords } from "./shareCard";
import type { Picture } from "./shareCardPaint";
import { notebook } from "./testCanvas";
import { VIDEO_SIZE } from "./videoEncode";

vi.stubGlobal("document", { createElement: () => notebook().canvas });

const words: SingleWords = {
  name: "Chestnut-backed Buttonquail of the Northern Escarpment Woodlands", otherName: "A rather long second name for the very same bird",
  sci: "", taxon: "", date: "2026-09-05", place: "Newfoundland and Labrador", gear: "", exposure: "",
};
const blank: SingleWords = { name: "", otherName: "", sci: "", taxon: "", date: "", place: "", gear: "", exposure: "" };
const shots = Array.from({ length: 5 }, (_, i) => ({
  photo: (i % 2 ? { width: 1365, height: 2048 } : { width: 2048, height: 1365 }) as Picture, words,
}));
const look = (over: Partial<ReelLook> = {}): ReelLook => ({
  style: "cinema", subtitle: "45 species", title: "Ten years of birds in the far north of Australia", author: "Photographed by Somebody With An Extremely Long Name Indeed",
  appName: "SuperPicky", font: "sans", han: "auto", latin: "auto", size: "standard", ...over,
});
const meet = (a: Rect, b: Rect) => a.x < b.x + b.w - 0.5 && b.x < a.x + a.w - 0.5 && a.y < b.y + b.h - 0.5 && b.y < a.y + a.h - 0.5;

const frames = (["landscape", "portrait", "threeFour"] as const).flatMap((shape) => REEL_STYLES.map((style) => [style, shape] as const));

describe.each(frames)("%s, %s", (style, shape) => {
  const [w, h] = VIDEO_SIZE[shape];
  it.each(CARD_SIZES)("keeps every word in the frame and apart (%s)", (size) => {
    const note = notebook();
    const painter = new ReelPainter(note.canvas, shots, shape, look({ style, size }));
    expect(painter.seconds).toBe(reelSeconds(5, style));
    const seen = new Set<string>();
    for (let t = 0; t < painter.seconds; t += 0.1) {
      // 画展换照片时整面墙在移动，字会移出画面 / The gallery wall moves between photos and takes its words along.
      if (style === "gallery" && reelAt(t, 5, style).shots.length > 1) continue;
      note.words.length = 0;
      painter.draw(t);
      for (const a of note.words) {
        seen.add(a.text.slice(0, 8));
        expect(a.x >= 0 && a.x + a.w <= w + 0.5 && a.y >= 0, a.text).toBe(true);
        // 竖屏的最下面会被平台的按钮盖住 / In portrait the platforms cover the lowest part with buttons.
        expect(a.y + a.h, a.text).toBeLessThanOrEqual(shape === "portrait" ? h * 0.86 : h);
      }
      note.words.forEach((a, i) => note.words.slice(i + 1).forEach((b) => expect(meet(a, b), `${a.text} × ${b.text}`).toBe(false)));
    }
    for (const part of ["Ten year", "45 speci", "Chestnut", "A rather", "Photogra", "SuperPic"]) expect(seen).toContain(part);
    // 图鉴横屏把日期并在别名后面 / The landscape guide puts the date after the other name.
    expect(seen.has("2026-09-")).toBe(!(style === "guide" && shape === "landscape"));
  });
  it("shows the whole photo unless it nearly fills the frame", () => {
    const note = notebook();
    const painter = new ReelPainter(note.canvas, shots, shape, look({ style }));
    for (let i = 0; i < 5; i++) {
      note.sources.length = note.pictures.length = note.words.length = 0;
      painter.draw(stillAt(i, style));
      const last = note.sources.lastIndexOf(shots[i].photo);
      expect(last).toBeGreaterThanOrEqual(0);
      const r = note.pictures[last];
      const fills = ["cinema", "quick"].includes(style) && (shape === "landscape") === !(i % 2);
      expect(r.x >= 0 && r.y >= 0 && r.x + r.w <= w && r.y + r.h <= h).toBe(!fills);
      expect(r.w / r.h).toBeCloseTo((shots[i].photo.width as number) / shots[i].photo.height);
      // 除了铺满的两种，字都不压照片 / Only the two full-frame styles put words on the photo.
      if (style !== "cinema" && style !== "quick") note.words.forEach((a) => expect(meet(a, r), a.text).toBe(false));
    }
  });
  it("writes nothing for what is missing", () => {
    const note = notebook();
    const none = look({ style, title: "", subtitle: "", author: "", appName: "" });
    const painter = new ReelPainter(note.canvas, shots.map((s) => ({ ...s, words: blank })), shape, none);
    for (let t = 0; t < painter.seconds; t += 0.25) painter.draw(t);
    expect(note.words.filter((a) => !/^No\. /.test(a.text))).toEqual([]);
  });
  it("draws the same moment the same way, whatever came before", () => {
    const note = notebook();
    const painter = new ReelPainter(note.canvas, shots, shape, look({ style }));
    const at = (t: number) => {
      note.words.length = note.pictures.length = 0;
      painter.draw(t);
      return structuredClone([note.words, note.pictures]);
    };
    const first = at(4.4);
    at(painter.seconds - 1);
    expect(at(4.4)).toEqual(first);
  });
});

it("keeps the gallery's labels on the wall while it moves", () => {
  const note = notebook();
  const painter = new ReelPainter(note.canvas, shots, "portrait", look({ style: "gallery" }));
  for (let t = stillAt(0, "gallery"); t < stillAt(4, "gallery"); t += 0.05) {
    note.words.length = 0;
    painter.draw(t);
    expect(note.words.length && Math.min(...note.words.map((a) => a.alpha)), String(t)).toBe(1);
  }
});

it.each(frames)("sets a year apart, with room for it (%s, %s)", (style, shape) => {
  const [w, h] = VIDEO_SIZE[shape];
  for (const photos of [shots, [...shots].reverse().slice(1)]) {
    const note = notebook();
    new ReelPainter(note.canvas, photos, shape, look({ style, size: "large", title: "2026 年在北领地拍到的鸟和它们的故事" })).draw(0.3);
    const inline = style === "guide" && shape === "landscape";
    expect(note.words.some((a) => a.text === "2026")).toBe(!inline);
    for (const a of note.words) expect(a.x >= 0 && a.y >= 0 && a.x + a.w <= w + 0.5 && a.y + a.h <= (shape === "portrait" ? h * 0.86 : h), a.text).toBe(true);
    note.words.forEach((a, i) => note.words.slice(i + 1).forEach((b) => expect(meet(a, b), `${a.text} × ${b.text}`).toBe(false)));
  }
});
