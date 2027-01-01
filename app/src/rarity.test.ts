import { describe, expect, it } from "vitest";
import { rarityNumbers, rarityTier } from "./rarity";

describe("rarity", () => {
  it("splits the score where the engine does", () => {
    expect([0, 7.9, 8, 24.9, 25, 49.9, 50, 74.9, 75, 100].map(rarityTier)).toEqual([
      "common", "common", "occasional", "occasional", "uncommon", "uncommon", "rare", "rare", "legendary", "legendary",
    ]);
  });
  it("shows whichever numbers there are", () => {
    expect(rarityNumbers(21.7, 8.48)).toBe("21.7 · 8.48");
    expect(rarityNumbers(0, null)).toBe("0.0");
    expect(rarityNumbers(null, 9.8)).toBe("9.80");
    expect(rarityNumbers(null, null)).toBe("");
  });
});
