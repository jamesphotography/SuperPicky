import { describe, expect, it } from "vitest";
import { classifyQuality, formatDimensions, formatMegapixels, printSizeCm } from "./quality";

describe("atlas quality (1x print standards)", () => {
  it("classifies HD master, print-ready, and web-only dimensions", () => {
    expect(classifyQuality(6000, 4000)).toBe("hd"); // 24 MP
    expect(classifyQuality(4000, 3000)).toBe("hd"); // 12 MP exact floor
    expect(classifyQuality(3600, 2400)).toBe("print"); // 8.64 MP
    expect(classifyQuality(3000, 2000)).toBe("print"); // 6 MP 1x Print Store floor
    expect(classifyQuality(2500, 1667)).toBe("web_only"); // 4.17 MP (1x web display)
    expect(classifyQuality(2048, 1365)).toBe("web_only"); // 2.8 MP social export
    expect(classifyQuality(null, null)).toBeNull();
  });

  it("formats megapixels, dimensions, and 300 DPI print size", () => {
    expect(formatDimensions(6000, 4000)).toBe("6000×4000");
    expect(formatMegapixels(6000, 4000)).toBe("24.0 MP");
    expect(printSizeCm(6000, 4000, 300)?.label).toBe("50.8×33.9 cm");
    expect(printSizeCm(2048, 1365, 300)?.label).toBe("17.3×11.6 cm");
  });
});
