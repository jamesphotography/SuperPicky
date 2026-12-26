import { describe, expect, it } from "vitest";
import { birdFitScale, rectCenter } from "./birdFit";

describe("birdFitScale", () => {
  const image = { w: 8000, h: 5000 };
  const box = { w: 1000, h: 800 };

  it("fits the rectangle in the view", () => {
    // 4000 × 2500 of the picture into 1000 × 800: the width decides
    expect(birdFitScale([0.2, 0.2, 0.5, 0.5], image, box, 0.5)).toBeCloseTo(0.25);
  });
  it("stops at 1:1 for a tiny bird", () => {
    expect(birdFitScale([0.5, 0.5, 0.05, 0.05], image, box, 0.5)).toBe(0.5);
  });
  it("is never smaller than the whole picture, even one with few pixels", () => {
    expect(birdFitScale([0, 0, 1, 1], image, box, 0.5)).toBeCloseTo(0.125);
    expect(birdFitScale([0.4, 0.4, 0.2, 0.2], { w: 400, h: 300 }, box, 0.5)).toBeCloseTo(2.5);
  });
  it("centres on the rectangle", () => {
    expect(rectCenter([0.2, 0.4, 0.5, 0.2])).toEqual({ x: 0.45, y: 0.5 });
  });
});
