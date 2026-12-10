import { describe, expect, it } from "vitest";
import { anchorCenter, classifyWheel, MAX_RATIO, wheelRatio } from "./wheelZoom";

describe("classifyWheel", () => {
  it("pinch, mouse wheel, trackpad", () => {
    expect(classifyWheel({ ctrlKey: true, deltaMode: 0, deltaX: 0, deltaY: 3 })).toBe("pinch");
    expect(classifyWheel({ ctrlKey: false, deltaMode: 1, deltaX: 0, deltaY: 3 })).toBe("mouse");
    expect(classifyWheel({ ctrlKey: false, deltaMode: 0, deltaX: 0, deltaY: -4, wheelDeltaY: 120 })).toBe("mouse");
    expect(classifyWheel({ ctrlKey: false, deltaMode: 0, deltaX: 1.5, deltaY: -3, wheelDeltaY: 9 })).toBe("trackpad");
    expect(classifyWheel({ ctrlKey: false, deltaMode: 0, deltaX: 0, deltaY: -3, wheelDeltaY: 9 })).toBe("trackpad");
  });
});

describe("wheelRatio", () => {
  it("scrolling up zooms in, down zooms out", () => {
    expect(wheelRatio(1, -100, "mouse", 0.3) as number).toBeGreaterThan(1);
    expect(wheelRatio(1, 100, "mouse", 0.3) as number).toBeLessThan(1);
  });
  it("caps at 300%", () => {
    expect(wheelRatio(2.9, -10000, "pinch", 0.3)).toBe(MAX_RATIO);
  });
  it("falls back to fit at or below the fit ratio", () => {
    expect(wheelRatio(0.31, 10000, "pinch", 0.3)).toBe("fit");
  });
  it("zooms in from fit", () => {
    expect(wheelRatio(0.3, -10, "pinch", 0.3) as number).toBeGreaterThan(0.3);
  });
  it("small image: never a number below the fit ratio", () => {
    const r = wheelRatio(4, -100, "mouse", 4);
    expect(r === "fit" || r >= 4).toBe(true);
    expect(wheelRatio(4, 100, "mouse", 4)).toBe("fit");
  });
});

describe("anchorCenter", () => {
  it("keeps the image point under the pointer", () => {
    expect(anchorCenter(0.5, 500, 1000, 2000, 1)).toBe(0.5);
    expect(anchorCenter(0.25, 250, 1000, 2000, 1)).toBe(0.375);
    expect(anchorCenter(0.25, 0, 1000, 2000, 1)).toBe(0.5);
  });
});
