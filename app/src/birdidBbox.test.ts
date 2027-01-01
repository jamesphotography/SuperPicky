import { describe, expect, it } from "vitest";
import { isBirdIdImagePath, mapBboxToDisplay } from "./birdidBbox";

describe("isBirdIdImagePath", () => {
  it("accepts common images and RAW extensions case-insensitively", () => {
    expect(isBirdIdImagePath("/photos/bird.JPG")).toBe(true);
    expect(isBirdIdImagePath("C:\\Photos\\clip.nef")).toBe(true);
    expect(isBirdIdImagePath("/tmp/paste.png")).toBe(true);
    expect(isBirdIdImagePath("/tmp/shot.CR3")).toBe(true);
    expect(isBirdIdImagePath("/tmp/shot.arw")).toBe(true);
    expect(isBirdIdImagePath("/tmp/shot.heic")).toBe(true);
  });

  it("rejects videos, text files and extensionless paths", () => {
    expect(isBirdIdImagePath("/photos/clip.mp4")).toBe(false);
    expect(isBirdIdImagePath("/photos/notes.txt")).toBe(false);
    expect(isBirdIdImagePath("/photos/noext")).toBe(false);
  });
});

describe("mapBboxToDisplay", () => {
  it("maps landscape bbox inside a square container with vertical letterboxing", () => {
    // 2000x1000 image in 400x400 container -> rendered 400x200 at offset (0, 100)
    const box = mapBboxToDisplay([500, 250, 1500, 750], [2000, 1000], 400, 400, 2000, 1000);
    expect(box).toEqual({ x: 100, y: 150, width: 200, height: 100 });
  });

  it("maps portrait bbox inside a wider container with horizontal letterboxing", () => {
    // 1000x2000 portrait image in 400x400 container -> rendered 200x400 at offset (100, 0)
    const box = mapBboxToDisplay([250, 500, 750, 1500], [1000, 2000], 400, 400, 1000, 2000);
    expect(box).toEqual({ x: 150, y: 100, width: 100, height: 200 });
  });

  it("clamps out-of-range coordinates and returns null for invalid inputs", () => {
    const clamped = mapBboxToDisplay([-50, 0, 1200, 500], [1000, 1000], 200, 200);
    expect(clamped).toEqual({ x: 0, y: 0, width: 200, height: 100 });

    expect(mapBboxToDisplay(null, [1000, 1000], 200, 200)).toBeNull();
    expect(mapBboxToDisplay([10, 10, 10, 50], [1000, 1000], 200, 200)).toBeNull();
    expect(mapBboxToDisplay([10, 10, 50, 50], [0, 1000], 200, 200)).toBeNull();
    expect(mapBboxToDisplay([10, 10, 50, 50], [1000, 1000], 0, 200)).toBeNull();
  });
});
