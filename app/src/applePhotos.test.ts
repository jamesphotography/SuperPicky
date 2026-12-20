import { describe, expect, it } from "vitest";
import type { SuperPickyRecord } from "./api";
import { buildPhotosCandidate, defaultAlbumName, sanitizeAlbumName } from "./applePhotos";

const sampleSp: SuperPickyRecord = {
  hasBird: true,
  rating: 3,
  picked: true,
  isFlying: true,
  focusStatus: "sharp",
  headSharp: 420,
  adjSharpness: 410.2,
  nimaScore: 5.45,
  adjTopiq: 6.1,
  speciesCn: "鸡尾鹦鹉",
  speciesEn: "Cockatiel",
  speciesConf: 99.8,
  altSpeciesCn: null,
  altSpeciesEn: null,
  altConf: null,
  iucn: "LC",
  rarity: 12,
  aestheticIndex: 80,
  exposureStatus: "ok",
  burstId: null,
  burstPos: null,
  caption: null,
  batch: 0,
};

describe("applePhotos helpers", () => {
  it("sanitizes album names and builds default date + folder name", () => {
    expect(sanitizeAlbumName("  2026\n\tDarwin  ")).toBe("2026 Darwin");
    expect(defaultAlbumName("/Photos/2026/Darwin/", new Date(2026, 11, 20))).toBe("2026-12-20 Darwin");
    expect(defaultAlbumName("/", new Date(2026, 11, 20))).toBe("SuperPicky 2026-12-20");
  });

  it("builds localized title, description and deduplicated keywords", () => {
    const zh = buildPhotosCandidate(
      { path: "/a/1.NEF", sp: sampleSp, mark: null },
      { includeMetadata: true, isEnglish: false },
    );
    expect(zh.title).toBe("鸡尾鹦鹉");
    expect(zh.keywords).toEqual(["鸡尾鹦鹉", "Cockatiel", "SuperPicky Rating 3★", "SuperPicky Picked"]);
    expect(zh.description).toContain("Flying");

    const en = buildPhotosCandidate(
      { path: "/a/1.NEF", sp: sampleSp, mark: null },
      { includeMetadata: true, isEnglish: true },
    );
    expect(en.title).toBe("Cockatiel");
  });

  it("omits metadata when includeMetadata is false", () => {
    const res = buildPhotosCandidate(
      { path: "/a/1.NEF", sp: sampleSp, mark: null },
      { includeMetadata: false, isEnglish: false },
    );
    expect(res).toEqual({ path: "/a/1.NEF", title: null, description: null, keywords: [] });
  });
});
