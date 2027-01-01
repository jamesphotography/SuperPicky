import { describe, expect, it } from "vitest";
import type { FamilyNode, OpeningPhoto, OrderNode, SpeciesInfo } from "./atlasApi";
import { autoPlays, buildFlock, buildOpeningTree, countUp, LAST_EFFECT, localDay, MIN_FLOCK, TIME } from "./openingPlan";

const ORDERS = ["O1", "O2", "OTHER"];
const orders = ORDERS.map((orderSci) => ({ orderSci, orderZh: null })) as OrderNode[];
// 同一个科在「未归目」下也有一份，真实数据里就是这样 / As in the real data, one family is also listed without an order.
const families = [
  ["O1", "F1"],
  ["O1", "F2"],
  ["O2", "F3"],
  ["OTHER", "F1"],
].map(([orderSci, familySci]) => ({ orderSci, familySci })) as FamilyNode[];

const photo = (id: number, classId: number, isNew = false): OpeningPhoto => ({
  kind: "a",
  id,
  species: {
    classId,
    orderSci: classId % 3 === 2 ? "O2" : "O1",
    familySci: ["F1", "F2", "F3"][classId % 3],
  } as SpeciesInfo,
  shotAt: null,
  country: null,
  region: null,
  isNew,
});
// 竖屏视频靠它 / The portrait video relies on this.
it("grows a tall tree for a portrait picture and a wide one otherwise", () => {
  const photos = Array.from({ length: 60 }, (_, i) => photo(i, i));
  const tall = buildOpeningTree(photos, orders, families, 9 / 16);
  const wide = buildOpeningTree(photos, orders, families, 16 / 9);
  expect(tall.halfHeight).toBeGreaterThan(tall.halfWidth);
  expect(wide.halfWidth).toBeGreaterThan(wide.halfHeight);
});

const scene = (photos: OpeningPhoto[]) => {
  const tree = buildOpeningTree(photos, orders, families, 1.6);
  return { tree, ...buildFlock(photos, tree) };
};

describe("when the opening plays", () => {
  const now = new Date(2027, 0, 2, 0, 30);
  const seen = (day: string) => ({ day, at: "" });
  it("once per local day", () => {
    expect(localDay(now)).toBe("2027-01-02");
    expect(autoPlays(true, false, null, now)).toBe(true);
    expect(autoPlays(true, false, seen("2027-01-01"), now)).toBe(true);
    expect(autoPlays(true, false, seen("2027-01-02"), now)).toBe(false);
  });
  it("never when switched off or with reduced motion", () => {
    expect(autoPlays(false, false, null, now)).toBe(false);
    expect(autoPlays(true, true, null, now)).toBe(false);
  });
});

describe("the opening's tree and flock", () => {
  it("gives each species one spot on its own family's branch", () => {
    const { tree, birds } = scene([photo(1, 0), photo(2, 0), photo(3, 1), photo(4, 2)]);
    expect(tree.spots.map((s) => s.classId).sort()).toEqual([0, 1, 2]);
    expect(tree.orders.filter((o) => o.lit).map((o) => o.sci)).toEqual(["O1", "O2"]);
    expect(birds.filter((b) => b.top).map((b) => b.photo.id)).toEqual([1, 3, 4]);
  });

  it("keeps discs apart, up to the most photos shown", () => {
    for (const n of [12, 49, 150]) {
      const { tree } = scene(Array.from({ length: n }, (_, i) => photo(i, i)));
      let nearest = Infinity;
      tree.spots.forEach((a, i) =>
        tree.spots.slice(0, i).forEach((b) => (nearest = Math.min(nearest, Math.hypot(a.x - b.x, a.y - b.y)))),
      );
      expect(nearest / (2 * tree.r), `${n}`).toBeGreaterThan(0.8);
    }
  });

  it("lands the lead after the others, and new species last of all", () => {
    const plain = scene(Array.from({ length: 30 }, (_, i) => photo(i, i)));
    const hit = (b: { go: number; dur: number }) => b.go + b.dur;
    expect(Math.max(...plain.birds.map(hit))).toBe(TIME.heroLand + TIME.heroFly);

    const news = scene(Array.from({ length: 30 }, (_, i) => photo(i, i, i === 0 || i === 5 || i === 9)));
    const order = [...news.birds].sort((a, b) => hit(a) - hit(b)).map((b) => b.photo.id);
    expect(order.slice(-3)).toEqual([...order.slice(-3, -1), 0]);
    expect(new Set(order.slice(-3))).toEqual(new Set([0, 5, 9]));
    // 停下前最后的光环要散完 / The last ring has faded before the picture stops.
    expect(news.end).toBeCloseTo(hit(news.birds[0]) + LAST_EFFECT);
  });

  it("stays short however many species are new", () => {
    expect(scene(Array.from({ length: 150 }, (_, i) => photo(i, i, true))).end).toBeLessThan(13);
    expect(scene(Array.from({ length: MIN_FLOCK - 1 }, (_, i) => photo(i, i))).end).toBeLessThan(4);
  });
});

it("numbers end on the true totals", () => {
  expect([0, 75, 149, 150].map((n) => countUp(1000, n, 150))).toEqual([0, 500, 993, 1000]);
  expect(countUp(3, 0, 0)).toBe(3);
});
