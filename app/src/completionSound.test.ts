import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ superpickyConfigGet: vi.fn(), playCompletionSound: vi.fn() }));
vi.mock("./api", () => api);
vi.mock("./superpickyRunner", () => ({ getSuperPickyConfig: () => null }));

import en from "./i18n/locales/culling/en.json";
import zhCN from "./i18n/locales/culling/zh-CN.json";
import zhTW from "./i18n/locales/culling/zh-TW.json";
import { announceCompletion, queueDeservesSound, soundErrorKey } from "./completionSound";

const sections = (value: unknown) => [{ fields: [{ key: "completion_sound_enabled", value }] }];

describe("completion sound", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.playCompletionSound.mockResolvedValue(undefined);
  });

  it("follows the setting", async () => {
    api.superpickyConfigGet.mockResolvedValue(sections(true));
    await announceCompletion();
    expect(api.playCompletionSound).toHaveBeenCalledTimes(1);
    api.superpickyConfigGet.mockResolvedValue(sections(false));
    await announceCompletion();
    expect(api.playCompletionSound).toHaveBeenCalledTimes(1);
  });

  it("a playback failure stays quiet", async () => {
    api.superpickyConfigGet.mockResolvedValue(sections(true));
    api.playCompletionSound.mockRejectedValue(new Error("no device"));
    await expect(announceCompletion()).resolves.toBeUndefined();
  });

  it("a queue needs a finished folder and no stop", () => {
    expect(queueDeservesSound([{ result: "failed" }, { result: "done" }], false)).toBe(true);
    expect(queueDeservesSound([{ result: "failed" }], false)).toBe(false);
    expect(queueDeservesSound([{ result: "done" }], true)).toBe(false);
  });
});

describe("choosing a sound file", () => {
  // The codes `sound::import` in the shell can return.
  const codes = ["unsupported", "unreadable", "tooLarge", "notAudio", "saveFailed"];

  it.each(codes)("has a text in all three languages for %s", (code) => {
    expect(soundErrorKey(code)).toBe(`engineSettings.sound.error.${code}`);
    for (const texts of [en, zhCN, zhTW]) {
      expect((texts.engineSettings.sound.error as Record<string, string>)[code]).toBeTruthy();
    }
  });

  it("leaves other errors as they are", () => {
    expect(soundErrorKey("disk on fire")).toBeNull();
  });
});
