import { describe, expect, it } from "vitest";
import { cardOf, chainAngles, dominoScene, project, SPREAD } from "./domino";
import { reelAt, reelSeconds, stillAt } from "./reel";

const FLAT = Math.PI / 2;
const sizes = Array.from({ length: 6 }, (_, i) => (i % 2 ? { width: 1365, height: 2048 } : { width: 2048, height: 1365 }));
const cards = sizes.map(cardOf);

describe("a row of dominoes", () => {
  it("falls one after another and never through the next", () => {
    const gap = 0.45;
    let before = cards.map(() => 0);
    for (let t = 0; t < 4; t += 1 / 60) {
      const now = chainAngles(cards, gap, t, 0.1);
      now.forEach((a, i) => {
        expect(a).toBeGreaterThanOrEqual(before[i] - 1e-9);
        expect(a).toBeLessThanOrEqual(FLAT + 1e-9);
        // 顶端不能穿过下一张 / The top edge stays on this side of the next card.
        const b = now[i + 1];
        if (b !== undefined) {
          const [y, z] = [cards[i].h * Math.cos(a), cards[i].h * Math.sin(a) - gap];
          expect(z * Math.cos(b) - y * Math.sin(b)).toBeLessThanOrEqual(1e-6);
        }
      });
      before = now;
    }
    expect(before[before.length - 1]).toBeCloseTo(FLAT);
  });

  const frames = [[1080, 1920], [1080, 1440], [1920, 1080]] as const;
  it.each(frames)("shows each photo upright, whole and undistorted in %i×%i", (w, h) => {
    const area = { x: w * 0.1, y: h * 0.2, w: w * 0.8, h: h * 0.4 };
    for (let i = 0; i < 6; i++) {
      const scene = dominoScene(reelAt(stillAt(i, "domino"), 6, "domino"), cards, w, h, area);
      const c = scene.cards[i];
      expect(c.angle).toBeCloseTo(0, 1);
      const corner = (x: number, y: number) => project(scene.camera, [x, y, c.z]);
      const [a, b, d] = [corner(-c.w / 2, c.h), corner(c.w / 2, c.h), corner(-c.w / 2, 0)];
      expect(a[1]).toBeCloseTo(b[1]);
      expect((b[0] - a[0]) / (d[1] - a[1])).toBeCloseTo(c.w / c.h);
      expect(a[0] >= area.x - 1 && b[0] <= area.x + area.w + 1 && a[1] >= area.y - 1 && d[1] <= area.y + area.h + 1).toBe(true);
    }
  });
  it.each(frames)("takes in the standing row at both ends in %i×%i", (w, h) => {
    const area = { x: w * 0.1, y: h * 0.1, w: w * 0.8, h: h * 0.6 };
    // 片头，和片尾推倒之前 / At the title, and at the end just before the push.
    for (const t of [0.3, reelSeconds(6, "domino") - 5 + 1.3]) {
      const { camera, cards: row } = dominoScene(reelAt(t, 6, "domino"), cards, w, h, area);
      for (const c of row) {
        for (const x of [-c.w / 2, c.w / 2]) {
          const [foot, top] = [project(camera, [x, 0, c.z]), project(camera, [x, c.h, c.z])];
          expect(top[1]).toBeLessThan(foot[1]);
          expect(top[0] > -0.06 * w && top[0] < w * 1.06 && top[1] > 0 && foot[1] < h * 0.95, `${t}: ${top} ${foot}`).toBe(true);
        }
      }
      // 远的在上面 / The far end is higher up.
      expect(project(camera, [0, 0, row[5].z])[1]).toBeLessThan(project(camera, [0, 0, row[0].z])[1]);
    }
  });
  it("moves without jumps", () => {
    const scene = (t: number) => dominoScene(reelAt(t, 6, "domino"), cards, 1080, 1920, { x: 90, y: 400, w: 900, h: 800 });
    let before = scene(0);
    for (let t = 1 / 30; t < reelSeconds(6, "domino"); t += 1 / 30) {
      const now = scene(t);
      const step = Math.hypot(...now.camera.eye.map((v, i) => v - before.camera.eye[i]));
      expect(step, `eye at ${t}`).toBeLessThan(0.55);
      now.cards.forEach((c, i) => expect(Math.abs(c.angle - before.cards[i].angle), `card ${i} at ${t}`).toBeLessThan(0.45));
      before = now;
    }
  });
  it("leaves room for a card to lie flat before the next", () => {
    for (const c of cards) expect(c.h).toBeLessThan(SPREAD);
  });
});
