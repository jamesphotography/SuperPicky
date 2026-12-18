import { describe, expect, it } from "vitest";
import type { RenameTokenItem, SuperPickyRecord } from "./api";
import {
  DEFAULT_RENAME_OPTIONS,
  buildRenamePreview,
  renderTemplateStem,
  sanitizeStem,
  type RenameRowInput,
} from "./batchRename";

const makeToken = (over: Partial<RenameTokenItem> = {}): RenameTokenItem => ({
  index: 0,
  dir: "/photos/trip",
  fileName: "DSC_0001.NEF",
  stem: "DSC_0001",
  ext: "NEF",
  companions: ["DSC_0001.JPG", "DSC_0001.xmp"],
  taken: "2026-06-14 08:23:11",
  camera: "NIKON Z 9",
  lens: "NIKKOR Z 600mm f/4 TC VR S",
  focalLength: 600,
  iso: 800,
  fNumber: 5.6,
  exposure: "1/3200",
  xmpTitle: null,
  ...over,
});

const makeSp = (over: Partial<SuperPickyRecord> = {}): SuperPickyRecord => ({
  batch: 0,
  hasBird: true,
  rating: 5,
  picked: true,
  isFlying: true,
  focusStatus: "BEST",
  headSharp: 92,
  adjSharpness: 88,
  nimaScore: 7.2,
  adjTopiq: 7.5,
  speciesCn: "紫冠细尾鹩莺",
  speciesEn: "Purple-crowned Fairywren",
  speciesConf: 0.98,
  altSpeciesCn: null,
  altSpeciesEn: null,
  altConf: null,
  iucn: "LC",
  rarity: null,
  aestheticIndex: null,
  exposureStatus: null,
  burstId: null,
  burstPos: null,
  caption: null,
  ...over,
});

describe("batchRename template engine", () => {
  it("renders EXIF + SuperPicky species + sequence tokens cleanly", () => {
    const row: RenameRowInput = {
      token: makeToken(),
      mtimeSec: 0,
      sp: makeSp(),
      rating: 5,
    };
    const stem = renderTemplateStem(row, 0, {
      ...DEFAULT_RENAME_OPTIONS,
      template: "{date}_{species}_{focal}_{shutter}_{aperture}_{iso}_{rating}_{seq:0001}",
    });
    expect(stem).toBe("20260614_紫冠细尾鹩莺_600mm_1-3200s_f5.6_ISO800_5star_0001");
  });

  it("collapses empty optional tokens without leaving ugly double underscores", () => {
    const row: RenameRowInput = {
      token: makeToken({ xmpTitle: null }),
      mtimeSec: 0,
      sp: null,
      rating: 0,
    };
    const stem = renderTemplateStem(row, 2, {
      ...DEFAULT_RENAME_OPTIONS,
      template: "{date}_{species}_{seq:0001}",
    });
    expect(stem).toBe("20260614_0003");
  });

  it("supports find/replace, space replacement, and illegal char sanitization", () => {
    expect(sanitizeStem('bird: "a/b" *test*', true)).toBe("bird-_a-b_test");
    const row: RenameRowInput = {
      token: makeToken({ stem: "DSC_0042" }),
      mtimeSec: 0,
      sp: null,
      rating: 0,
    };
    const stem = renderTemplateStem(row, 0, {
      ...DEFAULT_RENAME_OPTIONS,
      template: "{name}_{camera}",
      findText: "dsc_",
      replaceText: "Z9_",
      replaceSpaces: true,
    });
    expect(stem).toBe("Z9_0042_NIKON_Z_9");
  });

  it("detects on-disk and in-batch collisions and auto-suffixes or skips", () => {
    const rows: RenameRowInput[] = [
      { token: makeToken({ index: 0, fileName: "A.NEF", stem: "A" }), mtimeSec: 0, sp: makeSp(), rating: 0 },
      { token: makeToken({ index: 1, fileName: "B.NEF", stem: "B" }), mtimeSec: 0, sp: makeSp(), rating: 0 },
    ];
    const existing = { "/photos/trip": ["20260614_紫冠细尾鹩莺.nef"] };

    const autoRes = buildRenamePreview(rows, existing, {
      ...DEFAULT_RENAME_OPTIONS,
      template: "{date}_{species}",
      extCase: "lower",
      conflictMode: "autoSuffix",
    });
    expect(autoRes[0].newFileName).toBe("20260614_紫冠细尾鹩莺_2.nef");
    expect(autoRes[0].status).toBe("suffixed");
    expect(autoRes[1].newFileName).toBe("20260614_紫冠细尾鹩莺_3.nef");
    expect(autoRes[1].status).toBe("suffixed");

    const skipRes = buildRenamePreview(rows, existing, {
      ...DEFAULT_RENAME_OPTIONS,
      template: "{date}_{species}",
      extCase: "lower",
      conflictMode: "skip",
    });
    expect(skipRes[0].status).toBe("conflict");
    expect(skipRes[1].status).toBe("conflict");
  });
});
