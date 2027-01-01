import type { TFunction } from "i18next";
import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve()) }));
import {
  pageAfterReassign,
  atlasErrorText,
  keepsBothByDefault,
  litRegions,
  replacedSpecies,
  upgradeTarget,
  atlasThumbUrl,
  atlasDeleteArtwork,
  batchRegionRows,
  culledConfidence,
  needsSpeciesCheck,
  artworkUpdate,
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
    expect(atlasThumbUrl("a", 42, "s")).toMatch(/\/a-42-s\?v=\d+$/);
    expect(atlasThumbUrl("r", 9, "s")).toMatch(/\/r-9-s\?v=\d+$/);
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
    certain: true,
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

  it("keeps both when the user says so", () => {
    expect(upgradeTarget(relation, 102, true)).toBeNull();
  });

  it("keeps both by default unless it is proven to be one exposure", () => {
    expect(keepsBothByDefault(relation)).toBe(false);
    expect(keepsBothByDefault({ ...relation, certain: false })).toBe(true);
    expect(keepsBothByDefault(null)).toBe(false);
  });
});

describe("atlasErrorText", () => {
  const t = ((key: string, args?: { path?: string }) => `${key}:${args?.path ?? ""}`) as unknown as TFunction;

  it("translates a file that could not be trashed", () => {
    expect(atlasErrorText("trash_failed|/照片/a|b.jpg", t)).toBe("atlas.errors.trashFailed:/照片/a|b.jpg");
    expect(atlasErrorText("/照片/a.jpg: file not found", t)).toBe("atlas.errors.fileNotFound:/照片/a.jpg");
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

describe("thumbnail addresses", () => {
  it("change after an edit, so a replaced or reused id is not served from cache", async () => {
    const before = atlasThumbUrl("a", 1);
    expect(atlasThumbUrl("a", 1)).toBe(before);
    await atlasDeleteArtwork(1, false);
    expect(atlasThumbUrl("a", 1)).not.toBe(before);
  });
});

describe("batchRegionRows", () => {
  const row = (country: string | null, region: string | null, batchRegion = false) => ({
    country,
    region,
    batchRegion,
  });

  it("lets a second choice replace the first and leaves GPS regions alone", () => {
    const rows = [row(null, null), row("AU", "AU-VIC")];
    const once = batchRegionRows(rows, "AU-NSW");
    const twice = batchRegionRows(once, "NZ");
    expect(twice[0]).toEqual(row("NZ", null, true));
    expect(twice[1]).toEqual(rows[1]);
    expect(batchRegionRows(twice, "")[0]).toEqual(row(null, null));
  });
});

describe("artworkUpdate", () => {
  it("keeps what the form does not edit and splits tags on either comma", () => {
    const art = { id: 3, isFlying: true, placeNote: "公园", country: "AU", region: "AU-VIC" };
    expect(artworkUpdate(art, { rating: 4, caption: "  ", tags: "飞版， 晨光,,飞版 " })).toEqual({
      ...art,
      rating: 4,
      caption: null,
      tags: ["飞版", "晨光"],
    });
  });
});

describe("species found while culling", () => {
  it("asks for a second look when Bird ID was unsure", () => {
    expect(needsSpeciesCheck(true, "culled", 0.6)).toBe(true);
    expect(needsSpeciesCheck(true, "ai", 0.6)).toBe(true);
    expect(needsSpeciesCheck(true, "culled", 0.95)).toBe(false);
    expect(needsSpeciesCheck(true, "culled", null)).toBe(false);
    expect(needsSpeciesCheck(true, "filename", null)).toBe(false);
    expect(needsSpeciesCheck(false, "culled", 1)).toBe(true);
  });

  it("shows a confidence only when Bird ID gave one", () => {
    expect(culledConfidence(0.899)).toBe(" 90%");
    expect(culledConfidence(1)).toBe("");
    expect(culledConfidence(null)).toBe("");
  });
});

describe("species changed while importing", () => {
  const suggestedSpecies = { classId: 102 } as never;
  it("only what the file itself names is taken out", () => {
    expect(replacedSpecies({ guessSource: "xmp", suggestedSpecies }, 101)).toBe(102);
    expect(replacedSpecies({ guessSource: "xmp", suggestedSpecies }, 102)).toBeNull();
    expect(replacedSpecies({ guessSource: "ai", suggestedSpecies }, 101)).toBeNull();
    expect(replacedSpecies({ guessSource: "none", suggestedSpecies: null }, 101)).toBeNull();
  });
});

describe("regions of the tree", () => {
  const region = (code: string, parent: string | null = null): RegionInfo => ({ code, parent, nameEn: code, nameZh: code, hasChecklist: true });
  const count = (code: string, masteredSpecies: number, recordOnlySpecies: number) => ({ code, masteredSpecies, recordOnlySpecies, artworkCount: 0 });
  const all = [region("AU"), region("AU-VIC", "AU"), region("CN"), region("US")];
  const counts = [count("AU-VIC", 0, 3), count("AU", 2, 5), count("US", 0, 0)];
  const shown = (scope: "all" | "artwork_only", current = "") =>
    litRegions(all, counts, scope, current).map((r) => [r.region.code, r.species]);

  it("lists those with birds, and the current one", () => {
    expect(shown("all")).toEqual([["AU", 7], ["AU-VIC", 3]]);
    expect(shown("artwork_only")).toEqual([["AU", 2]]);
    expect(shown("artwork_only", "AU-VIC")).toEqual([["AU", 2], ["AU-VIC", 0]]);
  });
});
