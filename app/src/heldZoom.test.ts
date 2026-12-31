import { describe, expect, it } from "vitest";
import { holdZoom, type HeldZoom } from "./heldZoom";
import loupe from "./Loupe.tsx?raw";

const PHOTO = { w: 5000, h: 3000 };
/** `fit` 是「适合窗口」的比例 / `fit` is the ratio that fits the window. */
const at = (prev: HeldZoom | null, zoom: "fit" | "full" | number, fit: number, image = PHOTO, dpr = 1) =>
  holdZoom(prev, { zoom, image, dpr, fitRatio: fit });

describe("holdZoom (issue #203: the percentage changed with the window)", () => {
  it("keeps a wheel zoom when the window or a panel changes size", () => {
    const a = at(null, 0.16, 0.12);
    expect(a?.ratio).toBe(0.16);
    expect(at(a, 0.16, 0.25)?.ratio).toBe(0.16); // window larger than the picture now
    expect(at(a, 0.16, 0.05)?.ratio).toBe(0.16);
  });

  it("keeps a click zoom too, whatever it started at", () => {
    const a = at(null, "full", 0.8);
    expect(a?.ratio).toBe(1.6);
    expect(at(a, "full", 0.4)?.ratio).toBe(1.6);
    expect(at(a, "full", 1.2)?.ratio).toBe(1.6);
  });

  it("a click zoom is at least 1:1 and at least twice the fitted size", () => {
    expect(at(null, "full", 0.2)?.ratio).toBe(1);
    expect(at(null, "full", 2)?.ratio).toBe(4);
  });

  it("fit follows the window, and forgets the zoom before it", () => {
    const a = at(null, "full", 0.8);
    expect(at(a, "fit", 0.4)).toBeNull();
    expect(at(null, "full", 0.4)?.ratio).toBe(1);
  });

  it("a ratio carried over from another photo never draws this one below fit", () => {
    expect(at(null, 0.16, 0.3)?.ratio).toBe(0.3);
  });

  it("works the ratio out again once the photo's real size is known, or on another screen", () => {
    const thumb = at(null, "full", 2.5, { w: 400, h: 240 });
    expect(at(thumb, "full", 0.2)?.ratio).toBe(1);
    const a = at(null, "full", 0.8);
    expect(at(a, "full", 0.4, PHOTO, 2)?.ratio).toBe(1);
  });

  it("zooming out in a window that has grown does not enlarge the picture", () => {
    const a = at(at(null, 0.3, 0.2), 0.3, 0.4);
    expect(at(a, 0.25, 0.4)?.ratio).toBe(0.3);
    expect(at(a, 0.5, 0.4)?.ratio).toBe(0.5);
  });
});

describe("Loupe", () => {
  it("draws, reports and pans with the one held ratio", () => {
    expect(loupe).toContain("holdZoom(");
    expect(loupe).not.toMatch(/Math\.max\([a-zA-Z]+, zoom \* oneToOneScale\)/);
  });
});
