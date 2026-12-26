import { describe, expect, it } from "vitest";
import type { SpeciesRefInfo, SuperPickyRecord } from "./api";
import {
  DEFAULT_SP_SYNC_OPTIONS,
  buildSuperPickyPatch,
  buildSuperPickyPerItemPatches,
  countSyncableSuperPicky,
  filterInspectFields,
  isPatchEmpty,
  mergeEditorPatches,
  parseKeywordsInput,
  speciesToKeywords,
  speciesToTitle,
} from "./exifEditor";

const makeSp = (over: Partial<SuperPickyRecord> = {}): SuperPickyRecord => ({
  batch: 0,
  hasBird: true,
  rating: 4,
  picked: true,
  isFlying: true,
  focusStatus: "sharp",
  headSharp: 90,
  adjSharpness: 85,
  nimaScore: 6.5,
  adjTopiq: 7.1,
  speciesCn: "紫冠细尾鹩莺",
  speciesEn: "Purple-crowned Fairywren",
  speciesConf: 0.96,
  altSpeciesCn: null,
  altSpeciesEn: null,
  altConf: null,
  iucn: "LC",
  rarity: null,
  aestheticIndex: null,
  exposureStatus: null,
  burstId: null,
  burstPos: null,
  caption: "Morning perch near creek",
  ...over,
});

describe("exifEditor pure helpers", () => {
  it("parses mixed English and Chinese separators and deduplicates keywords", () => {
    expect(parseKeywordsInput("翠鸟，Kingfisher; Flight\n翠鸟,  ")).toEqual([
      "翠鸟",
      "Kingfisher",
      "Flight",
    ]);
  });

  it("extracts species keywords and titles respecting Traditional Chinese preference", () => {
    const sp: SpeciesRefInfo = {
      classId: 42,
      en: "Common Kingfisher",
      zh: "普通翠鸟",
      zhTw: "普通翠鳥",
      sci: "Alcedo atthis",
      familySci: "Alcedinidae",
      familyZh: "翠鸟科",
      familyEn: "Kingfishers",
      genus: "Alcedo", gbifRarity: null,
    };
    expect(speciesToKeywords(sp, false)).toEqual(["普通翠鸟", "Common Kingfisher", "Alcedo atthis"]);
    expect(speciesToKeywords(sp, true)).toEqual(["普通翠鳥", "Common Kingfisher", "Alcedo atthis"]);
    expect(speciesToTitle(sp, false)).toBe("普通翠鸟 (Common Kingfisher)");
    expect(speciesToTitle(sp, true)).toBe("普通翠鳥 (Common Kingfisher)");
  });

  it("builds per-photo SuperPicky patch with configurable title and keyword options", () => {
    const p = buildSuperPickyPatch(makeSp(), {
      ...DEFAULT_SP_SYNC_OPTIONS,
      writeCaptionToDescription: true,
      includePickedKeyword: true,
    });
    expect(p).toEqual({
      title: "紫冠细尾鹩莺 (Purple-crowned Fairywren)",
      description: "Morning perch near creek",
      keywords: {
        mode: "append",
        items: ["紫冠细尾鹩莺", "Purple-crowned Fairywren", "Flight", "SuperPicky"],
      },
    });

    expect(
      buildSuperPickyPatch(makeSp({ speciesCn: null, speciesEn: null, isFlying: false, picked: false, caption: null }), DEFAULT_SP_SYNC_OPTIONS),
    ).toBeNull();
  });

  it("builds per-item patches combining shared base patch and per-photo SuperPicky records", () => {
    const recs: (SuperPickyRecord | null)[] = [
      makeSp({ speciesCn: "黑天鹅", speciesEn: "Black Swan", isFlying: false }),
      null,
      makeSp({ speciesCn: "笑翠鸟", speciesEn: "Laughing Kookaburra", isFlying: true }),
    ];
    expect(countSyncableSuperPicky([0, 1, 2], recs)).toBe(2);

    const items = buildSuperPickyPerItemPatches([0, 1, 2], recs, DEFAULT_SP_SYNC_OPTIONS, {
      keywords: { mode: "append", items: ["Australia"] },
    });
    expect(items).toHaveLength(3);
    expect(items[0].patch.title).toBe("黑天鹅 (Black Swan)");
    expect(items[0].patch.keywords).toEqual({
      mode: "append",
      items: ["Australia", "黑天鹅", "Black Swan"],
    });
    expect(items[1].patch).toEqual({
      keywords: { mode: "append", items: ["Australia"] },
    });
    expect(items[2].patch.keywords).toEqual({
      mode: "append",
      items: ["Australia", "笑翠鸟", "Laughing Kookaburra", "Flight"],
    });
  });

  it("detects empty vs non-empty patches and merges cleanly", () => {
    expect(isPatchEmpty({})).toBe(true);
    expect(isPatchEmpty({ place: { mode: "keep" } })).toBe(true);
    expect(isPatchEmpty({ place: { mode: "clear" } })).toBe(false);
    expect(isPatchEmpty({ title: "" })).toBe(false);
    expect(mergeEditorPatches({ title: "A" }, { description: "B" })).toEqual({
      title: "A",
      description: "B",
      keywords: undefined,
      preset: undefined,
      overwritePreset: undefined,
      place: undefined,
    });
  });

  it("filters ExifTool inspect fields by group and case-insensitive search query", () => {
    const groups = [
      {
        name: "EXIF",
        fields: [
          { group: "EXIF", tag: "Model", value: "NIKON Z 9" },
          { group: "EXIF", tag: "ISO", value: "800" },
        ],
      },
      {
        name: "MakerNotes",
        fields: [
          { group: "MakerNotes", tag: "ShutterCount", value: "42190" },
          { group: "MakerNotes", tag: "FocusDistance", value: "14.20 m" },
        ],
      },
    ];
    expect(filterInspectFields(groups, "ALL", "")).toHaveLength(4);
    expect(filterInspectFields(groups, "MakerNotes", "")).toHaveLength(2);
    expect(filterInspectFields(groups, "ALL", "shutter")).toEqual([
      { group: "MakerNotes", tag: "ShutterCount", value: "42190" },
    ]);
    expect(filterInspectFields(groups, "EXIF", "z 9")).toEqual([
      { group: "EXIF", tag: "Model", value: "NIKON Z 9" },
    ]);
  });
});
