import { describe, expect, it } from "vitest";
import type { FileInfo, SuperPickyRecord } from "../api";
import type { RegionInfo, SpeciesInfo } from "./atlasApi";
import { byTime } from "./reel";
import { singleWords } from "./shareCard";
import { cropPlan, shareItem, sourceEdge, speciesNames, unlistedSpecies } from "./sharePhotos";

const info = {
  width: 8256, height: 5504, make: "NIKON CORPORATION", model: "NIKON Z 9", lens: "NIKKOR Z 600mm f/4",
  exposure: "1/2000", fNumber: 5.6, focalLength: 600, iso: 3200, taken: "2026-09-05 08:34:01.52",
} as FileInfo;
const pitta = { classId: 7780, en: "Rainbow Pitta", zh: "彩虹八色鸫", sci: "Pitta iris" } as SpeciesInfo;
const regions = [{ code: "AU-NT", parent: "AU", nameEn: "Northern Territory", nameZh: "北领地" }] as RegionInfo[];
const all = { otherName: true, sci: true, date: true, place: true, gear: true };
const record = (o: Partial<SuperPickyRecord>) => ({ speciesCn: null, speciesEn: null, ...o }) as SuperPickyRecord;

describe("shareItem", () => {
  it("gives a card everything it writes, without a work in the tree", () => {
    const item = shareItem(4, "a/b/_Z9W0001.NEF", info, pitta, { countryCode: "AU", stateCode: "AU-NT" });
    expect(item).toMatchObject({ id: 4, origFilename: "_Z9W0001.NEF" });
    expect(singleWords(item, regions, "zh-CN", all)).toMatchObject({
      name: "彩虹八色鸫", date: "2026-09-05", place: "北领地", gear: "NIKON Z 9 · 600mm", exposure: "f/5.6 · 1/2000s · ISO 3200",
    });
  });
  it("leaves out what is not known", () => {
    const item = shareItem(0, "C:\\x\\a.jpg", null, null, null);
    expect(item.origFilename).toBe("a.jpg");
    expect(Object.values(singleWords(item, regions, "en", all)).join("")).toBe("");
  });
  it("writes whole apertures and long exposures plainly, and skips unusable ones", () => {
    const of = (o: Partial<FileInfo>) => singleWords(shareItem(0, "a", { ...info, iso: null, ...o }, null, null), regions, "en", all).exposure;
    expect(of({ fNumber: 4, exposure: "1.3" })).toBe("f/4 · 1.3s");
    expect(of({ fNumber: 0, exposure: "0" })).toBe("");
  });
  it("keeps burst frames in the order they were taken", () => {
    const at = (id: number, taken: string) => shareItem(id, "a", { ...info, taken }, null, null);
    expect(byTime([at(1, "2026-09-05 08:34:01.90"), at(2, "2026-09-05 08:34:01.10")]).map((a) => a.id)).toEqual([2, 1]);
  });
});

describe("species", () => {
  it("is looked up by the culling record, then by the title", () => {
    expect(speciesNames(record({ speciesCn: "彩虹八色鸫", speciesEn: "Rainbow Pitta" }), "x")).toEqual(["Rainbow Pitta", "彩虹八色鸫"]);
    expect(speciesNames(null, " 彩虹八色鸫 ")).toEqual(["彩虹八色鸫"]);
    expect(speciesNames(record({}), null)).toEqual([]);
  });
  it("keeps a recorded name the atlas does not list, but not a stray title", () => {
    expect(unlistedSpecies(record({ speciesCn: "某种鸟" }))).toMatchObject({ en: "某种鸟", zh: "某种鸟", sci: null });
    expect(unlistedSpecies(null)).toBeNull();
  });
});

describe("crops", () => {
  const whole = { x: 0, y: 0, w: 1, h: 1, angleDeg: 0 };
  it("keeps the whole photo inside the long edge, never enlarged", () => {
    expect(cropPlan(4000, 3000, whole, 2000)).toMatchObject({ w: 2000, h: 1500, scale: 0.5, left: 0, top: 0 });
    expect(cropPlan(800, 600, whole, 2000)).toMatchObject({ w: 800, h: 600, scale: 1 });
  });
  it("cuts out the same part as the export", () => {
    expect(cropPlan(4000, 3000, { x: 0.25, y: 0.5, w: 0.5, h: 0.5, angleDeg: 0 }, 2000)).toMatchObject({ w: 2000, h: 1500, scale: 1, left: 1000, top: 1500 });
  });
  it("stays inside a straightened photo", () => {
    const p = cropPlan(4000, 3000, { ...whole, angleDeg: 5 }, 8000);
    expect(p.w).toBeLessThan(4000);
    expect(p.left).toBeCloseTo((4000 - p.w) / 2, 0);
    expect(p.top).toBeCloseTo((3000 - p.h) / 2, 0);
  });
  it("asks for a larger picture when only a part is kept", () => {
    expect(sourceEdge(4000, 3000, whole)).toBe(2048);
    expect(sourceEdge(4000, 3000, { ...whole, w: 0.5, h: 0.4 })).toBe(4096);
    // 横片裁成竖幅时按高算 / A tall cut of a wide photo goes by its height.
    expect(sourceEdge(4000, 2000, { ...whole, w: 0.2 })).toBe(4096);
    expect(sourceEdge(4000, 3000, { ...whole, w: 0.05, h: 0.05 })).toBe(8192);
  });
});
