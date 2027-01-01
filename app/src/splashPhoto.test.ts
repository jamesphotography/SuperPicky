import { describe, expect, it } from "vitest";
import pkg from "../package.json";
import { SPLASH_PHOTO } from "./splashPhoto";

const release = (v: string) => {
  const [major, minor] = v.split(".").map(Number);
  return major * 1000 + minor;
};

describe("splash photo", () => {
  it("is changed when a new release starts", () => {
    expect(SPLASH_PHOTO.release).toMatch(/^\d+\.\d+$/);
    // 失败说明版本号升了、启动画面还是上一版的：到 src/splashPhoto.ts 换一张。
    // Failing here: the version moved on but not the photo. Pick the next one in src/splashPhoto.ts.
    expect(release(SPLASH_PHOTO.release)).toBeGreaterThanOrEqual(release(pkg.version));
  });

  it("names the photo and its place in every language", () => {
    for (const text of [SPLASH_PHOTO.title, SPLASH_PHOTO.place].flatMap((o) => Object.values(o))) expect(text.trim()).not.toBe("");
  });
});
