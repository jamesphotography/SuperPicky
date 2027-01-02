import { describe, expect, it, vi } from "vitest";
import { ReelPainter, type ReelLook } from "./reelPaint";
import { reelSeconds } from "./reel";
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
  title: "Ten years of birds in the far north of Australia", author: "Photographed by Somebody With An Extremely Long Name Indeed",
  appName: "SuperPicky", font: "sans", han: "auto", latin: "auto", size: "standard", ...over,
});
const meet = (a: Rect, b: Rect) => a.x < b.x + b.w - 0.5 && b.x < a.x + a.w - 0.5 && a.y < b.y + b.h - 0.5 && b.y < a.y + a.h - 0.5;

describe.each(["landscape", "portrait"] as const)("%s", (shape) => {
  const [w, h] = VIDEO_SIZE[shape];
  it.each(CARD_SIZES)("keeps every word in the frame and apart (%s)", (size) => {
    const note = notebook();
    const painter = new ReelPainter(note.canvas, shots, shape, look({ size }));
    expect(painter.seconds).toBe(reelSeconds(5));
    const seen = new Set<string>();
    for (let t = 0; t < painter.seconds; t += 0.1) {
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
    for (const part of ["Ten year", "Chestnut", "A rather", "2026-09-", "Photogra", "SuperPic"]) expect(seen).toContain(part);
  });
  it("puts a soft copy behind a photo that does not fill the frame", () => {
    const note = notebook();
    const painter = new ReelPainter(note.canvas, shots, shape, look());
    note.sources.length = note.pictures.length = 0;
    painter.draw(3);
    // 第一张是横图：横屏铺满，竖屏要垫底 / The first is a landscape photo.
    expect(note.sources).toHaveLength(shape === "landscape" ? 1 : 2);
    expect(note.sources[note.sources.length - 1]).toBe(shots[0].photo);
    if (shape === "portrait") {
      const [back, front] = note.pictures;
      expect(back.x <= 0 && back.y <= 0 && back.x + back.w >= w && back.y + back.h >= h).toBe(true);
      expect(front.x >= 0 && front.y >= 0 && front.x + front.w <= w && front.y + front.h <= h).toBe(true);
    }
  });
  it("writes nothing for what is missing", () => {
    const note = notebook();
    const painter = new ReelPainter(note.canvas, shots.map((s) => ({ ...s, words: blank })), shape, look({ title: "", author: "", appName: "" }));
    for (let t = 0; t < painter.seconds; t += 0.25) painter.draw(t);
    expect(note.words).toEqual([]);
    // 没有署名就不压暗，最后仍是照片 / Without a signature nothing darkens the last photo.
    note.fills.length = 0;
    painter.draw(painter.seconds);
    const last = note.fills.length;
    note.fills.length = 0;
    painter.draw(painter.seconds - 2.7);
    expect(last).toBe(note.fills.length);
  });
  it("draws the same moment the same way, whatever came before", () => {
    const note = notebook();
    const painter = new ReelPainter(note.canvas, shots, shape, look());
    const at = (t: number) => {
      note.words.length = note.pictures.length = 0;
      painter.draw(t);
      return structuredClone([note.words, note.pictures]);
    };
    const first = at(4.4);
    at(17);
    expect(at(4.4)).toEqual(first);
  });
});
