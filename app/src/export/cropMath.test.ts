import { describe, expect, it } from "vitest";
import {
  croppedDimensions,
  dragCropHandle,
  fitRectToAspect,
  IDENTITY_CROP,
  inscribedScale,
  isIdentityCrop,
  resolveAspectRatio,
} from "./cropMath";

describe("cropMath", () => {
  it("computes exact inscribed scale for straighten angles with zero black corners", () => {
    expect(inscribedScale(3000, 2000, 0)).toBe(1);
    const k5 = inscribedScale(3000, 2000, 5);
    expect(k5).toBeGreaterThan(0.85);
    expect(k5).toBeLessThan(0.95);
    // Symmetric for clockwise and counter-clockwise
    expect(inscribedScale(3000, 2000, -5)).toBeCloseTo(k5, 6);
  });

  it("computes cropped pixel dimensions including straighten reduction", () => {
    expect(croppedDimensions(6000, 4000, IDENTITY_CROP)).toEqual({ w: 6000, h: 4000 });
    expect(isIdentityCrop(IDENTITY_CROP)).toBe(true);
    const half = { x: 0.25, y: 0.25, w: 0.5, h: 0.5, angleDeg: 0 };
    expect(isIdentityCrop(half)).toBe(false);
    expect(croppedDimensions(6000, 4000, half)).toEqual({ w: 3000, h: 2000 });
    const tilted = { ...IDENTITY_CROP, angleDeg: 5 };
    const dims = croppedDimensions(6000, 4000, tilted);
    expect(dims.w).toBeLessThan(6000);
    expect(dims.w / dims.h).toBeCloseTo(1.5, 2);
  });

  it("supports 16:10, 2:1, and portrait flip", () => {
    expect(resolveAspectRatio("16:10", 6000, 4000, false)).toBeCloseTo(1.6, 4);
    expect(resolveAspectRatio("16:10", 6000, 4000, true)).toBeCloseTo(10 / 16, 4);
    expect(resolveAspectRatio("2:1", 6000, 4000, false)).toBeCloseTo(2, 4);
    expect(resolveAspectRatio("2:1", 6000, 4000, true)).toBeCloseTo(0.5, 4);
    expect(resolveAspectRatio("1:1", 6000, 4000, true)).toBe(1);
  });

  it("fits aspect ratio cleanly and preserves ratio during corner drag", () => {
    const fitted = fitRectToAspect(IDENTITY_CROP, 2 / 1, 6000, 4000);
    expect(fitted.w).toBeCloseTo(1, 4);
    expect(fitted.h).toBeCloseTo(0.75, 4);
    expect(fitted.y).toBeCloseTo(0.125, 4);

    const dragged = dragCropHandle(fitted, "se", -0.2, -0.1, 2 / 1, 6000, 4000);
    const dims = croppedDimensions(6000, 4000, dragged);
    expect(dims.w / dims.h).toBeCloseTo(2, 2);
    expect(dragged.x).toBeGreaterThanOrEqual(0);
    expect(dragged.y).toBeGreaterThanOrEqual(0);
    expect(dragged.x + dragged.w).toBeLessThanOrEqual(1.0001);
    expect(dragged.y + dragged.h).toBeLessThanOrEqual(1.0001);
  });
});
