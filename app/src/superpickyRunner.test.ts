import { describe, expect, it } from "vitest";
import { getSuperPickyConfig, isPathUnderRunningSuperPicky } from "./superpickyRunner";

describe("isPathUnderRunningSuperPicky", () => {
  it("matches exact folder and descendant subfolders", () => {
    expect(isPathUnderRunningSuperPicky("/Volumes/SSD/2026-12-03", "/Volumes/SSD/2026-12-03")).toBe(true);
    expect(isPathUnderRunningSuperPicky("/Volumes/SSD/2026-12-03/", "/Volumes/SSD/2026-12-03")).toBe(true);
    expect(isPathUnderRunningSuperPicky("/Volumes/SSD/2026-12-03/3星_优选/翠鸟", "/Volumes/SSD/2026-12-03")).toBe(true);
    expect(isPathUnderRunningSuperPicky("D:\\Photos\\Trip\\Sub", "D:\\Photos\\Trip")).toBe(true);
  });

  it("does not match sibling prefixes, parent folders, or nulls", () => {
    expect(isPathUnderRunningSuperPicky("/Volumes/SSD/2026-12-03-copy", "/Volumes/SSD/2026-12-03")).toBe(false);
    expect(isPathUnderRunningSuperPicky("/Volumes/SSD", "/Volumes/SSD/2026-12-03")).toBe(false);
    expect(isPathUnderRunningSuperPicky("/Volumes/SSD/2026-12-04", "/Volumes/SSD/2026-12-03")).toBe(false);
    expect(isPathUnderRunningSuperPicky(null, "/Volumes/SSD/2026-12-03")).toBe(false);
    expect(isPathUnderRunningSuperPicky("/Volumes/SSD/2026-12-03", null)).toBe(false);
  });
});

describe("getSuperPickyConfig", () => {
  it("always returns empty program and prefixArgs while keeping the language", () => {
    expect(getSuperPickyConfig("zh-CN")).toEqual({
      program: "",
      prefixArgs: [],
      lang: "zh-CN",
    });
    expect(getSuperPickyConfig("en")).toEqual({
      program: "",
      prefixArgs: [],
      lang: "en",
    });
    expect(getSuperPickyConfig("zh-TW")).toEqual({
      program: "",
      prefixArgs: [],
      lang: "zh-TW",
    });
  });

  it("has no language outside a browser unless one is given", () => {
    expect(getSuperPickyConfig()).toEqual({
      program: "",
      prefixArgs: [],
      lang: null,
    });
  });
});
