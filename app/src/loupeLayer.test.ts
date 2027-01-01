import { describe, expect, it } from "vitest";
import { pictureTransition, pictureLayerStyle } from "./loupeLayer";
import loupe from "./Loupe.tsx?raw";

describe("pictureLayerStyle", () => {
  const style = pictureLayerStyle(8192, 5464, 0.2, 12, -7);

  it("lays the picture out at its own size, centred, then moved and scaled", () => {
    expect(style).toMatchObject({ width: 8192, height: 5464, marginLeft: -4096, marginTop: -2732 });
    expect(style.transform).toBe("translate(12px, -7px) scale(0.2)");
  });

  // Chromium keeps a fixed full-size bitmap for a `will-change: transform` layer,
  // and a 3D transform forces such a layer too: parts of the window stop being
  // painted on Windows (issues #203, #204).
  it("does not pin the full-size picture to its own compositor layer", () => {
    expect(style.willChange).toBeUndefined();
    expect(style.transform).not.toMatch(/3d|translateZ/i);
  });
});

describe("pictureTransition", () => {
  // A running transform transition gives the full-size picture its own compositor
  // layer again; short of GPU memory, Chromium then paints no picture (issue #203).
  it("never animates the picture on Windows", () => {
    expect(pictureTransition(true, true)).toBeUndefined();
    expect(pictureTransition(false, true)).toBeUndefined();
  });

  it("keeps the click-zoom animation elsewhere, and only while zooming", () => {
    expect(pictureTransition(true, false)).toMatch(/^transform 160ms /);
    expect(pictureTransition(false, false)).toBeUndefined();
  });

  it("is what the loupe uses, with the real platform", () => {
    expect(loupe).toContain("transition: pictureTransition(animate, IS_WINDOWS)");
    expect(loupe).not.toMatch(/transition: [^\n]*`transform/);
  });
});
