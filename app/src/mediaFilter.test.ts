import { describe, expect, it } from "vitest";
import { matchesMedia } from "./mediaFilter";

describe("matchesMedia", () => {
  const photo = { isVideo: false };
  const video = { isVideo: true };

  it("matches both photos and videos when media is 'all'", () => {
    expect(matchesMedia(photo, "all")).toBe(true);
    expect(matchesMedia(video, "all")).toBe(true);
  });

  it("matches only photos when media is 'photos'", () => {
    expect(matchesMedia(photo, "photos")).toBe(true);
    expect(matchesMedia(video, "photos")).toBe(false);
  });

  it("matches only videos when media is 'videos'", () => {
    expect(matchesMedia(photo, "videos")).toBe(false);
    expect(matchesMedia(video, "videos")).toBe(true);
  });
});
