import { describe, expect, it } from "vitest";
import { anchorCenter, applyZoom, classifyWheel, MAX_RATIO, TRACKPAD_LATCH_MS, wheelFactor } from "./wheelZoom";

const ev = (o: Partial<{ ctrlKey: boolean; deltaMode: number; deltaX: number; deltaY: number; wheelDeltaY: number }>) => ({
  ctrlKey: false,
  deltaMode: 0,
  deltaX: 0,
  deltaY: 0,
  ...o,
});

describe("classifyWheel", () => {
  it("pinch, mouse wheel, trackpad", () => {
    expect(classifyWheel(ev({ ctrlKey: true, deltaY: 3 }))).toBe("pinch");
    expect(classifyWheel(ev({ deltaMode: 1, deltaY: 3 }))).toBe("mouse");
    expect(classifyWheel(ev({ deltaY: -4, wheelDeltaY: 120 }))).toBe("mouse");
    expect(classifyWheel(ev({ deltaX: 1.5, deltaY: -3, wheelDeltaY: 9 }))).toBe("trackpad");
    expect(classifyWheel(ev({ deltaY: -3, wheelDeltaY: 9 }))).toBe("trackpad");
  });
  it("stays trackpad for the rest of a swipe even when a delta looks like a wheel notch", () => {
    expect(classifyWheel(ev({ deltaY: -40, wheelDeltaY: 120 }), 50)).toBe("trackpad");
    expect(classifyWheel(ev({ deltaY: -40, wheelDeltaY: 120 }), TRACKPAD_LATCH_MS + 1)).toBe("mouse");
  });
});

describe("wheelFactor", () => {
  it("one mouse notch is a fixed, noticeable step whatever the pixel delta", () => {
    const a = wheelFactor("mouse", -4, 120);
    const b = wheelFactor("mouse", -100, 120);
    expect(a).toBeCloseTo(b);
    expect(a).toBeGreaterThan(1.1);
    expect(wheelFactor("mouse", 4, -120)).toBeCloseTo(1 / a);
    expect(wheelFactor("mouse", -3, undefined)).toBeCloseTo(a);
  });
  it("pinch is continuous", () => {
    expect(wheelFactor("pinch", -10)).toBeGreaterThan(1);
    expect(wheelFactor("pinch", 10)).toBeLessThan(1);
  });
});

describe("applyZoom", () => {
  it("caps at 300% for normal images", () => {
    expect(applyZoom(2.9, 100, 0.3)).toBe(MAX_RATIO);
  });
  it("falls back to fit at or below the fit ratio", () => {
    expect(applyZoom(0.31, 0.01, 0.3)).toBe("fit");
  });
  it("zooms in from fit", () => {
    expect(applyZoom(0.3, 1.1, 0.3) as number).toBeGreaterThan(0.3);
  });
  it("zooming in never shrinks: from Z's smart zoom on a small image", () => {
    expect(applyZoom(4, 1.2, 2) as number).toBeGreaterThanOrEqual(4);
    expect(applyZoom(7, 1.2, 3.5)).not.toBe("fit");
    expect(applyZoom(7, 1.2, 3.5) as number).toBeGreaterThanOrEqual(7);
  });
  it("small image: never a number below the fit ratio", () => {
    const r = applyZoom(4, 1.2, 4);
    expect(r === "fit" || r >= 4).toBe(true);
    expect(applyZoom(4, 0.8, 4)).toBe("fit");
  });
});

describe("anchorCenter", () => {
  it("keeps the image point under the pointer", () => {
    expect(anchorCenter(0.5, 500, 1000, 2000, 1)).toBe(0.5);
    expect(anchorCenter(0.25, 250, 1000, 2000, 1)).toBe(0.375);
    expect(anchorCenter(0.25, 0, 1000, 2000, 1)).toBe(0.5);
  });
});
