import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ superpickyConfigGet: vi.fn(), playCompletionSound: vi.fn() }));
vi.mock("./api", () => api);
vi.mock("./superpickyRunner", () => ({ getSuperPickyConfig: () => null }));

import { announceCompletion, queueDeservesSound } from "./completionSound";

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
