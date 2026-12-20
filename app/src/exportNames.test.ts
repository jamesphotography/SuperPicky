import { describe, expect, it } from "vitest";
import { ebirdFileName, reportFileName, safeFileStem } from "./exportNames";

describe("safeFileStem", () => {
  it("keeps Chinese folder names intact", () => {
    expect(safeFileStem("2026-12 卡卡杜观鸟")).toBe("2026-12 卡卡杜观鸟");
  });

  it("replaces forbidden and control characters with underscores and trims trailing dots", () => {
    expect(safeFileStem('a:b?c*d"e<f>g|h\\i/j')).toBe("a_b_c_d_e_f_g_h_i_j");
    expect(safeFileStem("  trip\tname...  ")).toBe("trip_name");
  });

  it("falls back to SuperPicky when empty or only invalid characters", () => {
    expect(safeFileStem("")).toBe("SuperPicky");
    expect(safeFileStem("   ")).toBe("SuperPicky");
    expect(safeFileStem("...")).toBe("SuperPicky");
    expect(safeFileStem(':*?"<>|/\\')).toBe("SuperPicky");
  });
});

describe("reportFileName / ebirdFileName", () => {
  it("builds Chinese and English report filenames", () => {
    expect(reportFileName("卡卡杜观鸟", true)).toBe("卡卡杜观鸟-SuperPicky报告.html");
    expect(reportFileName("Kakadu Trip", false)).toBe("Kakadu Trip-SuperPicky-report.html");
    expect(reportFileName(":*?", true)).toBe("SuperPicky-SuperPicky报告.html");
    expect(reportFileName(":*?", false)).toBe("SuperPicky-SuperPicky-report.html");
  });

  it("builds eBird CSV filenames", () => {
    expect(ebirdFileName("卡卡杜观鸟")).toBe("卡卡杜观鸟-eBird.csv");
    expect(ebirdFileName("a:b?")).toBe("a_b_-eBird.csv");
    expect(ebirdFileName("///")).toBe("SuperPicky-eBird.csv");
  });
});
