import { describe, expect, it } from "vitest";
import { applyEngineValues, DEFAULT_PARAMS, quickPair } from "./quickParams";
// The page's own source, to check that every quick setting is saved through `quickPair`.
import workbench from "./SuperPickyWorkbench.tsx?raw";

describe("quickPair", () => {
  it("sends the folder layout without quotes, as the engine expects for a choice", () => {
    // 回归：曾经发出带引号的 "flat"，引擎报「folder_layout 的值不合法」，三个选项都存不进去。
    // Regression: the value went out quoted and the engine refused all three choices.
    for (const v of ["flat", "rating-first", "species-first"] as const) {
      expect(quickPair("folder_layout", v)).toEqual(["folder_layout", v]);
    }
  });

  it("sends switches as true / false", () => {
    expect(quickPair("flight_check", true)).toEqual(["flight_check", "true"]);
    expect(quickPair("burst_check", false)).toEqual(["burst_check", "false"]);
  });

  it("is what the culling page uses: no JSON-encoded value reaches the engine", () => {
    expect(workbench).not.toMatch(/saver\.(save|edit)\([^;]*JSON\.stringify/);
  });
});

describe("applyEngineValues", () => {
  it("takes the stored layout over", () => {
    expect(applyEngineValues(DEFAULT_PARAMS, { folder_layout: "flat" }).folderLayout).toBe("flat");
  });

  it("reads and clears birdid_location", () => {
    const withLoc = applyEngineValues(DEFAULT_PARAMS, {
      birdid_location: { country: "CN", region: "CN-53" },
    });
    expect(withLoc.birdidCountry).toBe("CN");
    expect(withLoc.birdidRegion).toBe("CN-53");

    const cleared = applyEngineValues(withLoc, {
      birdid_location: { country: null, region: null },
    });
    expect(cleared.birdidCountry).toBeNull();
    expect(cleared.birdidRegion).toBeNull();
  });
});
