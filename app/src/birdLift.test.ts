import { describe, expect, it } from "vitest";
import { birdMedian, LIFT_MAX, liftFactor, nextHeld, type HoldEvent } from "./birdLift";

/** `bird` grey inside the box's ellipse, `sky` grey elsewhere. */
function picture(w: number, h: number, box: [number, number, number, number], bird: number, sky: number) {
  const px = new Uint8ClampedArray(w * h * 4).fill(255);
  const [bx, by, bw, bh] = box;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dx = ((x + 0.5) / w - bx - bw / 2) / (bw / 2);
      const dy = ((y + 0.5) / h - by - bh / 2) / (bh / 2);
      px.fill(dx * dx + dy * dy <= 1 ? bird : sky, (y * w + x) * 4, (y * w + x) * 4 + 3);
    }
  }
  return px;
}

describe("birdMedian", () => {
  const box: [number, number, number, number] = [0.5, 0.25, 0.25, 0.5];

  it("reads the bird, not the sky in the box's corners", () => {
    expect(birdMedian(picture(80, 60, box, 40, 250), 80, 60, box)).toBeCloseTo(40, 0);
  });

  it("weighs the channels as luminance", () => {
    const px = new Uint8ClampedArray(40 * 40 * 4);
    for (let i = 0; i < px.length; i += 4) px[i + 2] = 255; // pure blue is dark
    expect(birdMedian(px, 40, 40, [0, 0, 1, 1])).toBeCloseTo(76, 0);
  });

  it("stays inside the picture and gives up on tiny or empty boxes", () => {
    const px = picture(80, 60, box, 40, 250);
    expect(birdMedian(px, 80, 60, [0.9, 0.9, 0.2, 0.2])).toBeCloseTo(250, 0);
    expect(birdMedian(px, 80, 60, [0.5, 0.5, 0.01, 0.01])).toBeNull();
    expect(birdMedian(px, 80, 60, [0.5, 0.5, 0, 0.2])).toBeNull();
  });
});

describe("liftFactor", () => {
  it("brings the median to mid grey, up to the limit", () => {
    expect(liftFactor(70)).toBeCloseTo(118 / 70);
    expect(liftFactor(30)).toBe(LIFT_MAX);
    expect(liftFactor(0)).toBe(LIFT_MAX);
  });

  it("leaves bright birds alone and never darkens", () => {
    for (const m of [110, 118, 200, 255, Number.NaN]) expect(liftFactor(m)).toBe(1);
  });
});

describe("nextHeld", () => {
  const ev = (over: Partial<HoldEvent>): HoldEvent => ({ type: "keydown", key: "l", repeat: false, shift: false, mod: false, typing: false, ...over });

  it("holds from keydown to keyup", () => {
    expect(nextHeld(false, ev({}))).toBe(true);
    expect(nextHeld(true, ev({ repeat: true }))).toBe(true);
    expect(nextHeld(true, ev({ type: "keyup" }))).toBe(false);
  });

  it("keeps holding while other keys flip or rate", () => {
    expect(nextHeld(true, ev({ key: "arrowright" }))).toBe(true);
    expect(nextHeld(true, ev({ key: "arrowright", type: "keyup" }))).toBe(true);
    expect(nextHeld(true, ev({ key: "arrowright", shift: true }))).toBe(true);
  });

  it("lets go when a modifier goes down, and a repeat does not start it again", () => {
    expect(nextHeld(true, ev({ key: "meta", mod: true }))).toBe(false);
    expect(nextHeld(false, ev({ repeat: true }))).toBe(false);
  });

  it("does not start in a text field or with a modifier", () => {
    expect(nextHeld(false, ev({ typing: true }))).toBe(false);
    expect(nextHeld(false, ev({ mod: true }))).toBe(false);
    expect(nextHeld(false, ev({ shift: true }))).toBe(false);
  });
});
