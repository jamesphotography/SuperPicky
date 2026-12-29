import { describe, expect, it } from "vitest";
import { IDENTITY_CROP, type CropSpec } from "./cropMath";
import {
  BIRD_CROP_FRAMINGS,
  BIRD_CROP_RATIOS,
  cropFor,
  cropsToExport,
  dropResets,
  resolveBirdCropAspect,
  resolveBirdCropRoom,
} from "./birdCrop";

const bird: CropSpec = { x: 0.3, y: 0.2, w: 0.4, h: 0.4, angleDeg: 0 };
const mine: CropSpec = { x: 0, y: 0, w: 0.5, h: 0.5, angleDeg: 2 };

describe("birdCrop", () => {
  it("uses the bird crop unless the user cropped that photo", () => {
    expect(cropFor(1, {}, { 1: bird })).toBe(bird);
    expect(cropFor(1, { 1: mine }, { 1: bird })).toBe(mine);
    expect(cropFor(2, {}, { 1: bird })).toEqual(IDENTITY_CROP);
    expect(cropFor(1, {}, null)).toEqual(IDENTITY_CROP);
  });

  it("a photo reset by hand is exported whole", () => {
    expect(cropFor(1, { 1: IDENTITY_CROP }, { 1: bird })).toEqual(IDENTITY_CROP);
    expect(cropsToExport([1, 2, 3], { 1: IDENTITY_CROP, 2: mine }, { 1: bird, 2: bird, 3: bird })).toEqual({ 2: mine, 3: bird });
  });

  it("turning bird crops back on forgets resets, not hand-made crops", () => {
    expect(dropResets({ 1: IDENTITY_CROP, 2: mine })).toEqual({ 2: mine });
  });

  it("resolves batch bird-crop aspect ratio and framing presets", () => {
    expect(BIRD_CROP_RATIOS[0].id).toBe("original");
    expect(resolveBirdCropAspect("original")).toBeNull();
    expect(resolveBirdCropAspect("1:1")).toBe(1);
    expect(resolveBirdCropAspect("4:5")).toBeCloseTo(0.8);
    expect(resolveBirdCropAspect("9:16")).toBeCloseTo(9 / 16);

    expect(BIRD_CROP_FRAMINGS.map((f) => f.id)).toEqual(["tight", "standard", "loose"]);
    expect(resolveBirdCropRoom("tight")).toBeLessThan(resolveBirdCropRoom("standard"));
    expect(resolveBirdCropRoom("standard")).toBeLessThan(resolveBirdCropRoom("loose"));
    expect(resolveBirdCropRoom("standard")).toBeCloseTo(0.35);
  });
});
