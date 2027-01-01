import { describe, expect, it } from "vitest";
import { previewLine, straightenFocus } from "./focusPreview";
import type { FocusInfo } from "../api";

const info: FocusInfo = {
  x: 0.7,
  y: 0.5,
  focused: true,
  boxes: [{ x: 0.7, y: 0.5, w: 0.1, h: 0.2, kind: "focus", focused: true }],
};

describe("straightenFocus", () => {
  it("leaves an unrotated preview alone", () => {
    expect(straightenFocus(info, 0, 1, 900, 600)).toBe(info);
  });

  it("turns the centre clockwise and keeps the box level", () => {
    const [b] = straightenFocus(info, 90, 2, 600, 600).boxes;
    expect(b.x).toBeCloseTo(0.5);
    expect(b.y).toBeCloseTo(0.9);
    expect(b.w).toBeCloseTo(0.2);
    expect(b.h).toBeCloseTo(0.4);
  });
});

describe("previewLine", () => {
  it("shrinks the exported width with the picture", () => {
    expect(previewLine(2048, 800)).toBeCloseTo(0.5);
    expect(previewLine(800, 800)).toBe(1);
  });
});
