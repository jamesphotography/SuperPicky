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
  it("leaves program empty when unset so the backend uses its default, keeping the language", () => {
    expect(getSuperPickyConfig({ superpickyProgram: null, superpickyPrefixArgs: null }, "zh-CN")).toEqual({
      program: "",
      prefixArgs: [],
      lang: "zh-CN",
    });
    expect(getSuperPickyConfig({ superpickyProgram: "  ", superpickyPrefixArgs: null }, "en").program).toBe("");
  });

  it("defaults prefixArgs to --cli when a custom path is set and passes the language", () => {
    expect(
      getSuperPickyConfig({ superpickyProgram: "/Applications/SuperPicky.app", superpickyPrefixArgs: null }, "zh-TW"),
    ).toEqual({ program: "/Applications/SuperPicky.app", prefixArgs: ["--cli"], lang: "zh-TW" });
    expect(
      getSuperPickyConfig({ superpickyProgram: "/usr/bin/python3", superpickyPrefixArgs: ["/repo/main.py", "--cli"] }, "en"),
    ).toEqual({ program: "/usr/bin/python3", prefixArgs: ["/repo/main.py", "--cli"], lang: "en" });
  });

  it("has no language outside a browser unless one is given", () => {
    expect(getSuperPickyConfig({ superpickyProgram: "/x", superpickyPrefixArgs: null }).lang).toBeNull();
  });
});
