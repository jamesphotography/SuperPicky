import { describe, expect, it } from "vitest";
import { chooseFit, fitTokens, MAX_FIT_LEVEL } from "./toolbarFit";

describe("toolbar fit", () => {
  it("keeps everything when there is room", () => expect(chooseFit(() => false)).toBe(0));
  it("stops at the first level that fits", () => expect(chooseFit((l) => l < 2)).toBe(2));
  it("ends at the highest level when nothing fits", () => expect(chooseFit(() => true)).toBe(MAX_FIT_LEVEL));
  it("writes cumulative tokens", () => {
    expect(fitTokens(0)).toBe("");
    expect(fitTokens(3)).toBe("1 2 3");
  });
});
