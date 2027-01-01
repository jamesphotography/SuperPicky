import { describe, expect, it } from "vitest";
import type { SpeciesInfo } from "./atlasApi";
import { buildDemo, demoFiles } from "./openingDemo";
import { MIN_FLOCK } from "./openingPlan";

const species = (ids: number[]) => ids.map((classId) => ({ classId, familySci: `F${classId % 2}` }) as SpeciesInfo);

describe("opening demo", () => {
  it("starts with the lead, then one of each species, then the rest", () => {
    const found = demoFiles({
      "../assets/openingDemo/5-2.webp": "5b",
      "../assets/openingDemo/5-1.webp": "5a",
      "../assets/openingDemo/3-1.webp": "3a",
      "../assets/openingDemo/9-1.webp": "9a",
      "../assets/openingDemo/9-2.webp": "9b",
      "../assets/openingDemo/lead-9.webp": "big",
      "../assets/openingDemo/7-1.webp": "unknown",
      "../assets/openingDemo/README.md": "no",
    });
    const demo = buildDemo(found, species([3, 5, 9]));
    expect(demo.photos.map((p) => p.demo)).toEqual([
      { s: "9a", l: "big" },
      { s: "3a", l: undefined },
      { s: "5a", l: undefined },
      { s: "5b", l: undefined },
      { s: "9b", l: undefined },
    ]);
    expect(demo).toMatchObject({ artworks: 5, records: 0, species: 3, families: 1, newSpecies: 0 });
  });

  it("bundles enough photos for the full animation, with one lead", () => {
    const all = demoFiles();
    const ids = [...new Set(all.map((f) => f.classId))];
    const demo = buildDemo(all, species(ids));
    expect(demo.photos.length).toBeGreaterThanOrEqual(MIN_FLOCK);
    expect(demo.photos.filter((p) => p.demo?.l)).toEqual([demo.photos[0]]);
    // 每种鸟都要有 `-1`，枝头才有最上面那张 / Every species needs a `-1` for the top of its branch.
    expect(all.filter((f) => f.nth === 1)).toHaveLength(ids.length);
  });
});
