import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { attributionEntries, birdThumbUrl, statsErrorKey, formatShotDate, speciesName, type SpeciesInfo } from "./statsApi";

function info(p: Partial<SpeciesInfo>): SpeciesInfo {
  return {
    classId: 1,
    en: "Eurasian Magpie",
    zh: null,
    zhTw: null,
    sci: null,
    familySci: null,
    familyZh: null,
    familyEn: null,
    genus: null,
    iocSort: null,
    iucn: null,
    gbifRarity: null,
    chinaProtection: null,
    ...p,
  };
}

describe("birdThumbUrl", () => {
  const g = globalThis as unknown as { window?: unknown };
  beforeEach(() => {
    g.window = { __TAURI_INTERNALS__: { convertFileSrc: (p: string, proto: string) => `${proto}://localhost/${p}` } };
  });
  afterEach(() => {
    delete g.window;
  });

  it("uses the custom scheme on macOS", () => {
    expect(birdThumbUrl(42, "s")).toBe("birdthumb://localhost/42-s");
    expect(birdThumbUrl(7, "m")).toBe("birdthumb://localhost/7-m");
  });

  it("adds an attempt query only for retries", () => {
    expect(birdThumbUrl(42, "s", 0)).toBe("birdthumb://localhost/42-s");
    expect(birdThumbUrl(42, "s", 2)).toBe("birdthumb://localhost/42-s?attempt=2");
  });

  it("uses the http form on Windows", () => {
    g.window = { __TAURI_INTERNALS__: { convertFileSrc: (p: string, proto: string) => `http://${proto}.localhost/${p}` } };
    expect(birdThumbUrl(42, "m")).toBe("http://birdthumb.localhost/42-m");
  });
});

describe("speciesName", () => {
  const full = info({ zh: "喜鹊", zhTw: "喜鵲" });
  it("zh-CN prefers zh, falls back to en", () => {
    expect(speciesName(full, "zh-CN")).toBe("喜鹊");
    expect(speciesName(info({}), "zh-CN")).toBe("Eurasian Magpie");
  });
  it("zh-TW prefers zh_tw, then zh, then en", () => {
    expect(speciesName(full, "zh-TW")).toBe("喜鵲");
    expect(speciesName(info({ zh: "喜鹊" }), "zh-TW")).toBe("喜鹊");
    expect(speciesName(info({}), "zh-TW")).toBe("Eurasian Magpie");
  });
  it("en uses en", () => {
    expect(speciesName(full, "en")).toBe("Eurasian Magpie");
  });
});

describe("formatShotDate", () => {
  it("shows a dash when unknown", () => {
    expect(formatShotDate(null, "zh-CN")).toBe("—");
    expect(formatShotDate("", "en")).toBe("—");
  });
  it("formats the date part of an ISO local time", () => {
    expect(formatShotDate("2026-10-26T08:15:30", "zh-CN")).toBe("2026-10-26");
    expect(formatShotDate("2026-10-26T08:15:30", "en")).toBe("2026-10-26");
  });
  it("returns unparsable text unchanged", () => {
    expect(formatShotDate("garbage", "en")).toBe("garbage");
  });
});

describe("statsErrorKey", () => {
  it("maps stable codes and leaves other text alone", () => {
    expect(statsErrorKey("unmatched:3")).toEqual({ key: "stats.errors.unmatched", params: { count: 3 } });
    expect(statsErrorKey("unknown_species:9")?.key).toBe("stats.errors.unknownSpecies");
    expect(statsErrorKey("catalog_unavailable")?.key).toBe("stats.errors.catalogUnavailable");
    expect(statsErrorKey("bad_key")?.key).toBe("stats.errors.badKey");
    expect(statsErrorKey("busy")?.key).toBe("stats.busy");
    expect(statsErrorKey("some raw failure")).toBeNull();
  });
});

describe("attributionEntries", () => {
  it("keeps attribution and licence lines only", () => {
    const meta = [
      { key: "built_at", value: "2026" },
      { key: "attribution_gbif", value: "GBIF (CC-BY)" },
      { key: "ebird_attribution", value: "eBird" },
      { key: "attribution_empty", value: " " },
      { key: "data_licence", value: "CC0" },
    ];
    expect(attributionEntries(meta).map((m) => m.key)).toEqual(["attribution_gbif", "ebird_attribution", "data_licence"]);
  });
});
