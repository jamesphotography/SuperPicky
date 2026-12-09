import { describe, expect, it } from "vitest";
import type { Entry } from "./api";
import { canStitch } from "./pano";

const e = (rel: string, isVideo = false): Entry => ({ rel, size: 1, mtime: 0, ext: isVideo ? "mp4" : "nef", sidecars: [], hasDop: false, isVideo });

describe("canStitch", () => {
  const entries = [e("a.nef"), e("b.nef"), e("c.mp4", true)];
  it("needs at least two photos", () => {
    expect(canStitch(entries, [0])).toBe(false);
    expect(canStitch(entries, [])).toBe(false);
  });
  it("accepts two photos", () => {
    expect(canStitch(entries, [0, 1])).toBe(true);
  });
  it("rejects a selection containing a video", () => {
    expect(canStitch(entries, [0, 1, 2])).toBe(false);
  });
});
