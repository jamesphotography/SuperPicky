import { describe, expect, it } from "vitest";
import {
  pageAfterReassign,
  upgradeTarget,
  atlasThumbUrl,
  attributionEntries,
  familyDisplayName,
  formatShortDate,
  orderDisplayName,
  regionDisplayName,
  sourcePreviewUrl,
  speciesName,
  toBase64Url,
  type RegionInfo,
} from "./atlasApi";

describe("atlasApi pure helpers", () => {
  it("formats species, order and family names per language", () => {
    const sp = { en: "Laughing Kookaburra", zh: "笑翠鸟", zhTw: "笑翠鳥" };
    expect(speciesName(sp, "zh-CN")).toBe("笑翠鸟");
    expect(speciesName(sp, "zh-TW")).toBe("笑翠鳥");
    expect(speciesName(sp, "en")).toBe("Laughing Kookaburra");

    expect(orderDisplayName("CORACIIFORMES", "佛法僧目", "zh-CN")).toBe("佛法僧目");
    expect(orderDisplayName("CORACIIFORMES", "佛法僧目", "en")).toBe("CORACIIFORMES");

    expect(familyDisplayName("Alcedinidae", "Kingfishers", "翠鸟科", "zh-CN")).toBe("翠鸟科");
    expect(familyDisplayName("Alcedinidae", "Kingfishers", "翠鸟科", "en")).toBe("Kingfishers");
  });

  it("builds birdthumb URLs for artworks, records and UTF-8 source paths", () => {
    expect(atlasThumbUrl("a", 42, "s")).toMatch(/\/a-42-s$/);
    expect(atlasThumbUrl("r", 9, "s")).toMatch(/\/r-9-s$/);
    const enc = toBase64Url("/Users/test/笑翠鸟.jpg");
    expect(enc).not.toMatch(/[+/=]/);
    expect(sourcePreviewUrl("/Users/test/笑翠鸟.jpg")).toContain(`/src-${enc}`);
  });

  it("resolves region display names and short dates", () => {
    const regions: RegionInfo[] = [
      { code: "AU-VIC", parent: "AU", nameEn: "Victoria", nameZh: "维多利亚州", hasChecklist: true },
    ];
    expect(regionDisplayName("AU-VIC", regions, "zh-CN")).toBe("维多利亚州");
    expect(regionDisplayName("AU-VIC", regions, "en")).toBe("Victoria");
    expect(formatShortDate("2026-10-26T08:30:00")).toBe("2026-10-26");
    expect(attributionEntries([{ key: "attribution_gbif", value: "GBIF" }, { key: "built_at", value: "now" }])).toHaveLength(1);
  });
});

describe("upgradeTarget", () => {
  const relation = {
    kind: "upgrade_existing" as const,
    existingArtworkId: 7,
    existingClassId: 102,
    peerSourcePath: null,
    peerFilename: "a.jpg",
    peerWidth: null,
    peerHeight: null,
    peerFileSize: 1,
  };

  it("replaces only an artwork of the chosen species", () => {
    expect(upgradeTarget(relation, 102)).toBe(7);
    expect(upgradeTarget(relation, 101)).toBeNull();
    expect(upgradeTarget(relation, null)).toBeNull();
    expect(upgradeTarget({ ...relation, kind: "smaller_than_existing" }, 102)).toBeNull();
    expect(upgradeTarget(null, 102)).toBeNull();
  });
});

describe("pageAfterReassign", () => {
  const page = { artworks: [{ id: 1 }, { id: 2 }], records: [] as unknown[] };

  it("follows the photo once the old species has nothing left", () => {
    expect(pageAfterReassign({ artworks: [{ id: 1 }], records: [] }, 1, 102, 103)).toBe(103);
  });

  it("stays while other photos or records remain", () => {
    expect(pageAfterReassign(page, 1, 102, 103)).toBe(102);
    expect(pageAfterReassign({ artworks: [{ id: 1 }], records: [{}] }, 1, 102, 103)).toBe(102);
  });
});
