import { describe, expect, it } from "vitest";
import { isVariable } from "./cardFonts";

const sfnt = (...tags: string[]) => {
  const bytes = new Uint8Array(12 + 16 * tags.length);
  bytes[5] = tags.length;
  tags.forEach((tag, i) => bytes.set([...tag].map((c) => c.charCodeAt(0)), 12 + 16 * i));
  return bytes.buffer;
};

describe("isVariable", () => {
  it("tells a font that carries every weight from one that has a single weight", () => {
    expect(isVariable(sfnt("cmap", "fvar", "glyf"))).toBe(true);
    expect(isVariable(sfnt("cmap", "glyf"))).toBe(false);
  });
  it("copes with a file that stops short", () => {
    expect(isVariable(new ArrayBuffer(3))).toBe(false);
    expect(isVariable(sfnt("cmap", "fvar").slice(0, 20))).toBe(false);
  });
});
