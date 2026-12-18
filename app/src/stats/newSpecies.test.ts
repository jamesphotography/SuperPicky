import { describe, expect, it } from "vitest";
import { moveFocus, removeCard } from "./newSpecies";
import type { NewSpecies } from "./statsApi";

const card = (k: string): NewSpecies => ({
  spKey: k,
  classId: null,
  spSpeciesEn: null,
  spSpeciesCn: null,
  photos: 1,
  days: 1,
  firstShotAt: null,
  firstCountry: null,
  firstRegion: null,
  avgConf: null,
  altSpeciesEn: null,
  altClassId: null,
  altConf: null,
  bestPhotoId: 1,
  samplePhotoIds: [],
});

describe("moveFocus", () => {
  it("moves by one horizontally and by a row vertically", () => {
    expect(moveFocus(3, 10, 4, "ArrowRight")).toBe(4);
    expect(moveFocus(4, 10, 4, "ArrowLeft")).toBe(3);
    expect(moveFocus(1, 10, 4, "ArrowDown")).toBe(5);
    expect(moveFocus(5, 10, 4, "ArrowUp")).toBe(1);
  });
  it("clamps at the edges", () => {
    expect(moveFocus(0, 10, 4, "ArrowUp")).toBe(0);
    expect(moveFocus(0, 10, 4, "ArrowLeft")).toBe(0);
    expect(moveFocus(9, 10, 4, "ArrowRight")).toBe(9);
    expect(moveFocus(5, 7, 4, "ArrowDown")).toBe(6);
  });
  it("is 0 for an empty list and tolerates cols < 1", () => {
    expect(moveFocus(0, 0, 4, "ArrowDown")).toBe(0);
    expect(moveFocus(2, 5, 0, "ArrowDown")).toBe(3);
  });
});

describe("removeCard", () => {
  const list = [card("1"), card("2"), card("3")];
  it("keeps the focus index, so the next card takes over", () => {
    const r = removeCard(list, "2");
    expect(r.list.map((c) => c.spKey)).toEqual(["1", "3"]);
    expect(r.focus).toBe(1);
  });
  it("moves the focus to the new last card when the last one goes", () => {
    const r = removeCard(list, "3");
    expect(r.list.map((c) => c.spKey)).toEqual(["1", "2"]);
    expect(r.focus).toBe(1);
  });
  it("handles the only card and unknown keys", () => {
    expect(removeCard([card("1")], "1")).toEqual({ list: [], focus: 0 });
    expect(removeCard(list, "x")).toEqual({ list, focus: 0 });
  });
});
