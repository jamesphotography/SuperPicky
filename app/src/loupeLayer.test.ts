import { describe, expect, it } from "vitest";
import { pictureLayerStyle } from "./loupeLayer";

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
