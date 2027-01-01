import { describe, expect, it } from "vitest";
import {
  buildClippingMask,
  computeHistogram,
  computeHistogramScaleMax,
  DEFAULT_HISTOGRAM_CHANNELS,
  toggleHistogramChannel,
  toggleRgbChannels,
} from "./histogram";

describe("computeHistogram", () => {
  it("computes RGB, Rec.709 luminance, and clipping percentages", () => {
    // 4 pixels: pure white, pure black, pure red, mid gray (100,100,100)
    const rgba = new Uint8ClampedArray([
      255, 255, 255, 255,
      0, 0, 0, 255,
      255, 0, 0, 255,
      100, 100, 100, 255,
    ]);
    const h = computeHistogram(rgba);
    expect(h.total).toBe(4);
    expect(h.r[255]).toBe(2);
    expect(h.g[255]).toBe(1);
    expect(h.b[0]).toBe(2);
    // Pure red luminance = round(0.2126 * 255) = 54
    expect(h.l[54]).toBe(1);
    expect(h.l[100]).toBe(1);
    expect(h.highlightClipPct).toBeCloseTo(25, 4);
    expect(h.shadowClipPct).toBeCloseTo(25, 4);
    expect(h.highlightChannels).toEqual({ r: true, g: true, b: true });
    expect(h.shadowChannels).toEqual({ r: true, g: true, b: true });
  });

  it("ignores edge spikes when computing scale max if midtones exist", () => {
    // 10 pure white pixels + 2 midtone pixels at 128
    const rgba = new Uint8ClampedArray(12 * 4);
    for (let i = 0; i < 10; i++) {
      rgba[i * 4] = 255;
      rgba[i * 4 + 1] = 255;
      rgba[i * 4 + 2] = 255;
      rgba[i * 4 + 3] = 255;
    }
    for (let i = 10; i < 12; i++) {
      rgba[i * 4] = 128;
      rgba[i * 4 + 1] = 128;
      rgba[i * 4 + 2] = 128;
      rgba[i * 4 + 3] = 255;
    }
    const h = computeHistogram(rgba);
    expect(computeHistogramScaleMax(h, DEFAULT_HISTOGRAM_CHANNELS)).toBe(2);
  });
});

describe("buildClippingMask", () => {
  it("marks blown highlights red and crushed shadows blue", () => {
    const rgba = new Uint8ClampedArray([
      254, 254, 255, 255, // highlight
      1, 2, 0, 255,       // shadow
      120, 120, 120, 255, // normal
    ]);
    const out = new Uint8ClampedArray(rgba.length);
    const marked = buildClippingMask(rgba, out, { highlights: true, shadows: true });
    expect(marked).toBe(2);
    expect(out[0]).toBe(239); // red R
    expect(out[3]).toBeGreaterThan(0);
    expect(out[4]).toBe(59);  // blue R
    expect(out[6]).toBe(246); // blue B
    expect(out[11]).toBe(0);  // normal transparent
  });
});

describe("channel toggles", () => {
  it("never leaves all channels disabled and toggles RGB cleanly", () => {
    const lOnly = toggleRgbChannels(DEFAULT_HISTOGRAM_CHANNELS);
    expect(lOnly).toEqual({ l: true, r: false, g: false, b: false });
    // Toggling off the last remaining channel resets to all on.
    expect(toggleHistogramChannel(lOnly, "l")).toEqual(DEFAULT_HISTOGRAM_CHANNELS);
    // Toggling RGB back on enables R, G, B while keeping L.
    expect(toggleRgbChannels(lOnly)).toEqual(DEFAULT_HISTOGRAM_CHANNELS);
  });
});
