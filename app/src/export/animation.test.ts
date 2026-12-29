import { describe, expect, it } from "vitest";
import { animationCandidates, animationOutputSize, clickToPhoto, mapFocusToCrop, playbackOrder, sortByCapture, viewRect, viewStyle } from "./animation";

describe("animation view maths", () => {
  it("zooms out around the crop and maps a click back to the photo", () => {
    const view = viewRect([0.4, 0.4, 0.2, 0.2], 2);
    expect(view.map((v) => +v.toFixed(3))).toEqual([0.3, 0.3, 0.4, 0.4]);
    expect(clickToPhoto(view, 0.5, 0.25).map((v) => +v.toFixed(3))).toEqual([0.5, 0.4]);
  });

  it("shows the whole photo when there is no crop", () => {
    expect(viewRect(null, 2)).toEqual([0, 0, 1, 1]);
  });

  it("clamps clicks to the photo", () => {
    expect(clickToPhoto([-0.1, 0.9, 0.4, 0.4], 0, 1)).toEqual([0, 1]);
  });

  it("positions the image so that only the view shows", () => {
    expect(viewStyle([0.25, 0.5, 0.5, 0.25])).toEqual({ width: "200%", height: "400%", left: "-50%", top: "-200%" });
  });

  it("orders by capture time, then file name, unknown times last", () => {
    const rels = ["c.nef", "a.nef", "b.nef", "d.nef"];
    const times = ["2026:01:01 10:00:00", "2026:01:01 10:00:01", "2026:01:01 10:00:00", null];
    expect(sortByCapture([0, 1, 2, 3], times, (i) => rels[i])).toEqual([2, 0, 1, 3]);
  });

  it("plays only the frames that take part", () => {
    expect(playbackOrder([{ rect: null }, { rect: [0, 0, 1, 1] }, { rect: [0, 0, 1, 1] }])).toEqual([1, 2]);
  });

  it("excludes videos when counting photos for animation", () => {
    const entries = [{ isVideo: false }, { isVideo: true }, { isVideo: false }, {}];
    expect(animationCandidates([0, 1, 2, 3], entries)).toEqual([0, 2, 3]);
    expect(animationCandidates([1], entries)).toEqual([]);
  });

  it("maps focus boxes into an unclamped animation crop rectangle", () => {
    // 裁剪框左越界（黑边）: x=-0.1, y=0.2, w=0.5, h=0.5
    const mapped = mapFocusToCrop(
      { x: 0.15, y: 0.45, focused: true, boxes: [{ x: 0.15, y: 0.45, w: 0.1, h: 0.05, kind: "focus", focused: true }] },
      [-0.1, 0.2, 0.5, 0.5],
    );
    expect(mapped.boxes[0].x).toBeCloseTo(0.5, 6);
    expect(mapped.boxes[0].y).toBeCloseTo(0.5, 6);
    expect(mapped.boxes[0].w).toBeCloseTo(0.2, 6);
    expect(mapped.boxes[0].h).toBeCloseTo(0.1, 6);
  });

  it("computes animation output dimensions matching the engine", () => {
    expect(animationOutputSize([0, 0, 0.4, 0.5], 1000, 1000, 1080)).toEqual({ width: 864, height: 1080 });
    expect(animationOutputSize([0, 0, 0.4, 0.5], 1000, 1000, 251, true)).toEqual({ width: 200, height: 250 });
  });
});
