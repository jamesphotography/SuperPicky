import { describe, expect, it } from "vitest";
import type { SuperPickyFolder } from "./api";
import { buildStackedTiles, type BurstStack } from "./burstStack";
import { compareCulling, matchesCulling, NO_AE_FILTER, NO_SP_FILTER, type CullingView } from "./culling/filter";
import { originalsOf, placeEdited } from "./edited";

const list = (...rels: string[]) =>
  rels.map((rel) => ({ rel, ext: rel.slice(rel.lastIndexOf(".") + 1).toLowerCase(), isVideo: /\.mp4$/i.test(rel) }));
/** 每个文件的原片名，没有为 null / Each file's original by name. */
const originals = (...rels: string[]) => [...originalsOf(list(...rels))].map((i) => (i < 0 ? null : rels[i]));

describe("which photo an edited version comes from", () => {
  it("finds the RAW behind DxO, Lightroom and plain exports", () => {
    expect(originals("b/_Z9W3333.NEF", "b/_Z9W3333_DxO.dng", "b/_Z9W3333-已增强-降噪.dng", "b/_Z9W3333.tif", "b/_Z9W3334.NEF")).toEqual([
      null, "b/_Z9W3333.NEF", "b/_Z9W3333.NEF", "b/_Z9W3333.NEF", null,
    ]);
  });
  // Darktable 的 AI 降噪存成 `原名_restore.dng`，重名时加 `_1`（issue #216）。
  // 再导出的同名 JPG 由 scanner.rs 并进 DNG 那一格，不单独出现。
  // Darktable's neural restore; a JPG exported from it under the same name joins the DNG's cell.
  it("finds the RAW behind Darktable's neural restore", () => {
    expect(originals("_T3A6505.CR3", "_T3A6505_restore.dng", "_T3A6505_restore_1.dng", "_T3A6506.CR3")).toEqual([
      null, "_T3A6505.CR3", "_T3A6505.CR3", null,
    ]);
  });
  it("leaves other photos alone: numbers, RAWs, videos, other folders", () => {
    expect(originals("A.NEF", "A-2.dng", "A (1).jpg", "A_DxO.NEF", "A_x.mp4", "b/A_DxO.dng", "DSC_1.NEF", "DSC_12.dng")).toEqual(Array(8).fill(null));
    expect(originals("A_x.dng", "A.mp4")).toEqual([null, null]);
  });
  it("prefers the nearest RAW, so that A-2 keeps its own edit", () => {
    expect(originals("A.NEF", "A-2.NEF", "A-2-DxO.dng")).toEqual([null, null, "A-2.NEF"]);
    expect(originals("A.jpg", "A-x.jpg", "A-x-2.jpg")).toEqual([null, "A.jpg", "A.jpg"]);
  });
  it("follows an edit of an edit to the first original", () => {
    expect(originals("A.NEF", "A_DxO.dng", "A_DxO.tif", "A-HDR.dng", "A-HDR-Edit.tif")).toEqual([null, "A.NEF", "A.NEF", "A.NEF", "A.NEF"]);
  });
  it("works without an original, and for an original that is a DNG", () => {
    expect(originals("A_DxO.dng")).toEqual([null]);
    expect(originals("A.dng", "A_DxO.dng")).toEqual([null, "A.dng"]);
  });
});

const entries = list("A-edit.dng", "A.NEF", "A_DxO.dng", "B.NEF", "C.NEF");
const from = originalsOf(entries);
const id = (i: number) => i;

describe("where an edited version is shown", () => {
  it("is right behind its original in any order", () => {
    expect(placeEdited([0, 1, 2, 3, 4], id, from)).toEqual([1, 0, 2, 3, 4]);
    expect(placeEdited([4, 3, 1, 0, 2], id, from)).toEqual([4, 3, 1, 0, 2]);
    expect(placeEdited([1, 3, 4, 2], id, from)).toEqual([1, 2, 3, 4]);
  });
  it("stays when its original is not shown", () => {
    expect(placeEdited([3, 2, 4], id, from)).toEqual([3, 2, 4]);
  });
  it("follows its original into an open burst, and the cover of a closed one", () => {
    const stack: BurstStack = { id: "A.NEF", members: [1, 3, 4], coverIndex: 3, durationMs: 1, approxFps: 10 };
    const shown = (open: string[]) =>
      placeEdited(buildStackedTiles([1, 2, 3, 4], [stack], new Set(open)), (t) => t.index, from, () => stack.coverIndex).map((t) => t.index);
    expect(shown([])).toEqual([3, 2]);
    expect(shown(["A.NEF"])).toEqual([1, 2, 3, 4]);
  });
});

describe("culling results of an edited version", () => {
  const rec = (speciesCn: string, adjSharpness: number) => ({ speciesCn, speciesEn: null, hasBird: true, isFlying: true, adjSharpness });
  const view = (spFilter: object): CullingView => ({
    sp: { records: [null, rec("红耳绿鹦鹉", 320), null, rec("麻雀", 500), null] } as unknown as SuperPickyFolder,
    aesthetics: null,
    spFilter: { ...NO_SP_FILTER, ...spFilter },
    aeFilter: NO_AE_FILTER,
    english: false,
    originals: from,
  });
  it("passes the filters its original passes", () => {
    const v = view({ species: "红耳绿鹦鹉", flying: "flying" });
    expect([0, 1, 2, 3, 4].filter((i) => matchesCulling(v, i, false))).toEqual([0, 1, 2]);
  });
  it("sorts with its original, not last", () => {
    const sorted = [0, 1, 2, 3, 4].sort(compareCulling(view({ sort: "sharpness" }), () => false, () => 0)!);
    expect(placeEdited(sorted, id, from)).toEqual([3, 1, 0, 2, 4]);
  });
});
