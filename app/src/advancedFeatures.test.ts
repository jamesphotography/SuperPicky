import { afterEach, describe, expect, it, vi } from "vitest";
import {
  NO_TAPS,
  UNLOCK_GAP_MS,
  UNLOCK_TAPS,
  aestheticsOn,
  nextUnlockTap,
  panoramaOn,
  tipKeys,
  videoCopyKeys,
  visibleAesthetics,
} from "./advancedFeatures";
import en from "./i18n/locales/en.json";
import zhCN from "./i18n/locales/zh-CN.json";
import zhTW from "./i18n/locales/zh-TW.json";
import { NO_AE_FILTER } from "./panels/GridPanel";
import { getSettings, loadSettings } from "./settings";

const LOCALES = [
  ["en", en],
  ["zh-CN", zhCN],
  ["zh-TW", zhTW],
] as const;

describe("hidden features", () => {
  afterEach(() => vi.unstubAllGlobals());

  const s = getSettings();

  it("are off by default", () => {
    expect(panoramaOn(s)).toBe(false);
    expect(aestheticsOn(s)).toBe(false);
  });

  it("stay off while locked, whatever their own switch says", () => {
    expect(panoramaOn({ ...s, labPanorama: true })).toBe(false);
    expect(aestheticsOn({ ...s, labAesthetics: true })).toBe(false);
  });

  it("need their own switch once unlocked", () => {
    const unlocked = { ...s, advancedUnlocked: true };
    expect([panoramaOn(unlocked), aestheticsOn(unlocked)]).toEqual([false, false]);
    expect(panoramaOn({ ...unlocked, labPanorama: true })).toBe(true);
    expect(aestheticsOn({ ...unlocked, labAesthetics: true })).toBe(true);
  });

  it("are off for settings saved by an older version", () => {
    vi.stubGlobal("localStorage", { getItem: () => JSON.stringify({ omlxBaseUrl: "http://10.0.0.2:1" }) });
    const old = loadSettings();
    expect(old.omlxBaseUrl).toBe("http://10.0.0.2:1");
    expect([old.advancedUnlocked, old.labPanorama, old.labAesthetics]).toEqual([false, false, false]);
  });
});

describe("unlock taps", () => {
  const tap = (gap: number, times: number) => {
    let state = NO_TAPS;
    for (let i = 0; i < times; i++) state = nextUnlockTap(state, 10_000 + i * gap);
    return state.count;
  };

  it("counts taps up to the allowed gap", () => {
    expect([UNLOCK_TAPS, UNLOCK_GAP_MS]).toEqual([7, 1500]);
    expect(tap(1500, 7)).toBe(7);
  });

  it("starts over after a longer pause", () => {
    expect(tap(1501, 7)).toBe(1);
  });
});

describe("visibleAesthetics", () => {
  const data = { matched: 3 };
  const filter = { ...NO_AE_FILTER, minIaa: 75 };

  it("drops scores and filter when the feature is off, so no photo stays hidden", () => {
    expect(visibleAesthetics(false, data, filter)).toEqual({ data: null, filter: NO_AE_FILTER });
  });

  it("passes both through when it is on", () => {
    expect(visibleAesthetics(true, data, filter)).toEqual({ data, filter });
  });
});

describe("home tips", () => {
  it("leave out tips for features that are off", () => {
    const keys = tipKeys({ panorama: false, videoSkim: false });
    expect(keys).not.toContain("tips.panoStitch");
    expect(keys).not.toContain("tips.videoSkim");
    expect(keys).toHaveLength(6);
  });

  it("are all shown, in order, when everything is on", () => {
    expect(tipKeys({ panorama: true, videoSkim: true })).toEqual([
      "tips.fastBrowser",
      "tips.compare",
      "tips.doubleClickCopy",
      "tips.videoSkim",
      "tips.speciesLock",
      "tips.panoStitch",
      "tips.afPoint",
      "tips.helpShortcut",
    ]);
  });
});

describe("video copy", () => {
  it("is unchanged on macOS", () => {
    expect(videoCopyKeys(true)).toEqual({
      browsePoint1: "onboarding.browsePoint1",
      featBrowseDesc: "help.featBrowseDesc",
    });
  });

  for (const [name, l] of LOCALES) {
    it(`promises no 12-frame preview elsewhere in ${name}`, () => {
      const keys = videoCopyKeys(false);
      for (const key of [keys.browsePoint1, keys.featBrowseDesc]) {
        const [group, leaf] = key.split(".") as ["onboarding" | "help", string];
        const text = (l[group] as Record<string, unknown>)[leaf];
        expect(typeof text, key).toBe("string");
        expect(text).not.toMatch(/12/);
      }
    });
  }
});

describe("copy shown to everyone", () => {
  for (const [name, l] of LOCALES) {
    it(`does not mention panoramas in ${name}`, () => {
      for (const text of [l.tour.step3Body, l.help.trackBrowseStep3, l.onboarding.browsePoint3]) {
        expect(text).not.toMatch(/接片|panorama|⌘⇧P/i);
      }
    });
  }
});
