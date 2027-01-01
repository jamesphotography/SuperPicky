import { describe, expect, it } from "vitest";
import { isStrip, skimFrame, stripPosition } from "./skim";

describe("skimFrame", () => {
  it("maps the pointer across 12 frames", () => {
    expect(skimFrame(0, 120)).toBe(0);
    expect(skimFrame(60, 120)).toBe(6);
    expect(skimFrame(119.9, 120)).toBe(11);
  });
  it("clamps outside the box and bad widths", () => {
    expect(skimFrame(-5, 120)).toBe(0);
    expect(skimFrame(500, 120)).toBe(11);
    expect(skimFrame(10, 0)).toBe(0);
    expect(skimFrame(Number.NaN, 120)).toBe(0);
  });
});

describe("stripPosition", () => {
  it("first and last tiles", () => {
    expect(stripPosition(0)).toBe("0% 0%");
    expect(stripPosition(11)).toBe("100% 0%");
  });
});

describe("isStrip", () => {
  it("accepts a 12-wide strip, rejects the placeholder", () => {
    expect(isStrip(3840, 180)).toBe(true);
    expect(isStrip(300, 200)).toBe(false);
    expect(isStrip(0, 0)).toBe(false);
  });
});
