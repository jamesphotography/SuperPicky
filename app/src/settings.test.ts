import { afterEach, describe, expect, it, vi } from "vitest";
import { UI_SCALE, getSettings, loadSettings, uiScale, uiScaleOf, updateSettings, startPage } from "./settings";

describe("uiSize", () => {
  it("has the three scales", () => {
    expect(UI_SCALE).toEqual({ standard: 1, large: 1.125, xlarge: 1.25 });
  });
  it("maps sizes, falling back to 1 for invalid values", () => {
    expect(uiScaleOf("large")).toBe(1.125);
    expect(uiScaleOf(undefined)).toBe(1);
    expect(uiScaleOf("huge")).toBe(1);
  });
  it("defaults to standard", () => {
    expect(getSettings().uiSize).toBe("standard");
  });
  it("updates the current scale", () => {
    updateSettings({ uiSize: "xlarge" });
    expect(uiScale()).toBe(1.25);
    updateSettings({ uiSize: "standard" });
  });
});

describe("panel defaults", () => {
  it("shows both side panels by default", () => {
    expect(getSettings().panelLeft).toBe(true);
    expect(getSettings().panelRight).toBe(true);
  });
});

describe("review list", () => {
  it("is off by default, also for settings saved before the switch existed", () => {
    expect(getSettings().reviewEnabled).toBe(false);
    vi.stubGlobal("localStorage", { getItem: () => JSON.stringify({ theme: "grey" }), setItem: () => {} });
    expect(loadSettings().reviewEnabled).toBe(false);
    vi.unstubAllGlobals();
  });
});

describe("loadSettings", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("drops legacy superpickyProgram and superpickyPrefixArgs keys from localStorage", () => {
    const stored = JSON.stringify({
      theme: "grey",
      superpickyProgram: "/Applications/SuperPicky.app/Contents/MacOS/SuperPicky",
      superpickyPrefixArgs: ["--cli"],
    });
    vi.stubGlobal("localStorage", {
      getItem: () => stored,
      setItem: () => {},
    });
    const loaded = loadSettings() as unknown as Record<string, unknown>;
    expect(loaded.theme).toBe("grey");
    expect("superpickyProgram" in loaded).toBe(false);
    expect("superpickyPrefixArgs" in loaded).toBe(false);
  });

  it("turns grid bird crops on, also when RC1 saved its Labs switch as off", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => JSON.stringify({ labGridBirdCrop: false }),
      setItem: () => {},
    });
    const loaded = loadSettings();
    expect(loaded.gridBirdCrop).toBe(true);
    expect("labGridBirdCrop" in loaded).toBe(false);
  });

  it("keeps grid bird crops off once the user turned them off", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => JSON.stringify({ gridBirdCrop: false }),
      setItem: () => {},
    });
    expect(loadSettings().gridBirdCrop).toBe(false);
  });

  // 5.0.8 没动过开关也会存成 false / 5.0.8 saved the switch as false even if never touched.
  it("turns the atlas on once after an update, and keeps it off when switched off later", () => {
    const load = (stored: object) => {
      vi.stubGlobal("localStorage", { getItem: () => JSON.stringify(stored), setItem: () => {} });
      return loadSettings();
    };
    const updated = load({ onboardingCompleted: true, labBirdStats: false, labVideoAnalysis: false });
    expect([updated.labBirdStats, updated.labsIntroSeen, updated.labVideoAnalysis]).toEqual([true, false, false]);
    expect(load({ ...updated, labBirdStats: false }).labBirdStats).toBe(false);
    expect(load({ ...updated, labsIntroSeen: true, labBirdStats: false }).labBirdStats).toBe(false);
  });

  it.each(["atlas", "cull", "browse"] as const)("remembers the start page the user chose (%s)", (startupMode) => {
    let stored: string | null = null;
    vi.stubGlobal("localStorage", { getItem: () => stored, setItem: (_: string, v: string) => (stored = v) });
    updateSettings({ startupMode, startPageChosen: true });
    expect(loadSettings()).toMatchObject({ startupMode, startPageChosen: true });
  });

  // 5.1 之前默认选鸟，没动过也会存下来 / Before 5.1 culling was the default, saved even if never touched.
  it("starts with the atlas, unless the user chose another page", () => {
    const load = (stored: object | null) => {
      vi.stubGlobal("localStorage", { getItem: () => stored && JSON.stringify(stored), setItem: () => {} });
      return loadSettings();
    };
    expect(load(null).startupMode).toBe("atlas");
    const updated = load({ startupMode: "cull" });
    expect([updated.startupMode, updated.startPageChosen]).toEqual(["atlas", false]);
    expect(load({ startupMode: "browse" }).startupMode).toBe("browse");
    expect(load({ startupMode: "cull", startPageChosen: true }).startupMode).toBe("cull");
    expect(startPage({ ...updated, labBirdStats: false })).toBe("cull");
  });

  it("defaults labReportExport and labEbirdExport to false when missing from stored settings", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => JSON.stringify({ theme: "dark", showHidden: true }),
      setItem: () => {},
    });
    const loaded = loadSettings();
    expect(loaded.labReportExport).toBe(false);
    expect(loaded.labEbirdExport).toBe(false);
  });

  it("persists and clamps custom side panel widths", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => JSON.stringify({ panelLeftWidth: 24, panelRightWidth: 26.5 }),
      setItem: () => {},
    });
    const valid = loadSettings();
    expect(valid.panelLeftWidth).toBe(24);
    expect(valid.panelRightWidth).toBe(26.5);

    vi.stubGlobal("localStorage", {
      getItem: () => JSON.stringify({ panelLeftWidth: "bad", panelRightWidth: 999 }),
      setItem: () => {},
    });
    const sanitized = loadSettings();
    expect(sanitized.panelLeftWidth).toBe(16);
    expect(sanitized.panelRightWidth).toBe(36);
  });
});
