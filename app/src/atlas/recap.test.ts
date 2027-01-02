import { describe, expect, it } from "vitest";
import type { RecapBar, RecapPlace } from "./atlasApi";
import { barHeights, splitPlaces } from "./recap";

const places = (n: number): RecapPlace[] => Array.from({ length: n }, (_, i) => ({ code: `P${i}`, species: n - i }));
const bars = (species: number[]): RecapBar[] => species.map((s, i) => ({ key: String(i), species: s, photos: s }));

describe("splitPlaces", () => {
  it("shows eight and keeps the rest behind a button", () => {
    const nine = places(9);
    expect(splitPlaces(nine)).toEqual({ shown: nine.slice(0, 8), more: nine.slice(8) });
    expect(splitPlaces(places(8)).more).toEqual([]);
    expect(splitPlaces([])).toEqual({ shown: [], more: [] });
  });
});

describe("barHeights", () => {
  it("scales to the busiest month and keeps small ones visible", () => {
    expect(barHeights(bars([0, 1, 50, 100]))).toEqual([0, 4, 50, 100]);
  });
  it("copes with a year without any", () => {
    expect(barHeights(bars([0, 0]))).toEqual([0, 0]);
    expect(barHeights([])).toEqual([]);
  });
});
