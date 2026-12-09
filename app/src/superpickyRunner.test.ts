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
  it("returns null when unset and defaults prefixArgs to --cli when custom path is set", () => {
    expect(getSuperPickyConfig({ superpickyProgram: null, superpickyPrefixArgs: null })).toBeNull();
    expect(getSuperPickyConfig({ superpickyProgram: "  ", superpickyPrefixArgs: null })).toBeNull();
    expect(
      getSuperPickyConfig({
        superpickyProgram: "/Applications/SuperPicky.app",
        superpickyPrefixArgs: null,
      }),
    ).toEqual({ program: "/Applications/SuperPicky.app", prefixArgs: ["--cli"] });
    expect(
      getSuperPickyConfig({
        superpickyProgram: "/usr/bin/python3",
        superpickyPrefixArgs: ["/repo/superpicky_cli.py"],
      }),
    ).toEqual({ program: "/usr/bin/python3", prefixArgs: ["/repo/superpicky_cli.py"] });
  });
});
