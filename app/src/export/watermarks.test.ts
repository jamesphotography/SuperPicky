import { beforeEach, describe, expect, it } from "vitest";
import {
  DEFAULT_EXPORT_PREFS,
  deleteWatermarkPreset,
  hasPerPhotoTokens,
  loadWatermarkPresets,
  newWatermarkPreset,
  reloadWatermarkPresets,
  resolveTargetLongEdge,
  resolveWatermarkText,
  saveWatermarkPreset,
  watermarkFontFamily,
} from "./watermarks";

describe("watermark presets & export helpers", () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => store.set(k, v),
        removeItem: (k: string) => store.delete(k),
        clear: () => store.clear(),
      },
    });
    reloadWatermarkPresets();
  });

  it("defaults to keepAll metadata and seeds James + Copyright presets with full CRUD", () => {
    expect(DEFAULT_EXPORT_PREFS.metadataMode).toBe("keepAll");
    const initial = loadWatermarkPresets();
    expect(initial).toHaveLength(2);
    expect(initial[0].name).toBe("James");
    expect(initial[0].customFont).toBe("MuktaMahee");
    expect(initial[1].name).toBe("© Copyright");

    const custom = {
      ...newWatermarkPreset("鸟网签名"),
      text: "© {year} James Zhen Yu",
      position: "bottomLeft" as const,
      customFont: "Optima",
      scaleX: 1.25,
      scaleY: 0.9,
      letterSpacing: 0.2,
      sizePct: 3.2,
    };
    saveWatermarkPreset(custom);
    expect(loadWatermarkPresets()).toHaveLength(3);

    const loaded = loadWatermarkPresets().find((p) => p.id === custom.id);
    expect(loaded?.customFont).toBe("Optima");
    expect(loaded?.scaleX).toBe(1.25);
    expect(loaded?.scaleY).toBe(0.9);
    expect(loaded?.letterSpacing).toBe(0.2);

    deleteWatermarkPreset(custom.id);
    expect(loadWatermarkPresets()).toHaveLength(2);
  });

  it("expands EXIF and species tokens and cleans empty separators", () => {
    expect(hasPerPhotoTokens("© {year} James")).toBe(false);
    expect(hasPerPhotoTokens("© {year} · {camera} · {focal}")).toBe(true);

    const rendered = resolveWatermarkText(
      "© {year} James\n{camera} · {focal} · {exposure} · {species}",
      {
        year: 2026,
        camera: "NIKON Z 9",
        focalLength: 600,
        exposure: "1/3200",
        fNumber: 5.6,
        iso: 800,
        species: "紫冠细尾鹩莺",
      },
    );
    expect(rendered).toBe("© 2026 James\nNIKON Z 9 · 600mm · 1/3200s · f/5.6 · ISO 800 · 紫冠细尾鹩莺");

    // Empty species cleanly stripped without trailing separator
    const noSpecies = resolveWatermarkText("{camera} · {species} · {focal}", {
      camera: "NIKON Z 9",
      focalLength: 600,
      species: null,
    });
    expect(noSpecies).toBe("NIKON Z 9 · 600mm");

    expect(watermarkFontFamily("serif", "Optima")).toContain('"Optima"');
    expect(resolveTargetLongEdge({ ...DEFAULT_EXPORT_PREFS, sizePreset: "original" })).toBeNull();
    expect(resolveTargetLongEdge({ ...DEFAULT_EXPORT_PREFS, sizePreset: "2048" })).toBe(2048);
  });
});
