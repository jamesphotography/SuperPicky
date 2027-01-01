import { describe, expect, it } from "vitest";
import { buildResources } from "./i18n/resources";
import { ERROR_KEYS, errorKey } from "./errorText";

const { en, "zh-CN": zhCN, "zh-TW": zhTW } = buildResources();

describe("errorKey", () => {
  it.each([
    ["camera disconnected", "error.cameraGone"],
    ["camera device is not connected", "error.cameraGone"],
    ["timed out waiting for camera device", "error.cameraTimeout"],
    ["Bird identification timed out", "error.birdIdTimeout"],
    ["resident engine timed out waiting for ready handshake", "error.engineStart"],
    ["The culling engine is already running", "error.cullRunning"],
    ["outside_folder", "error.outsideFolder"],
    ["unexpected_layout", "error.unexpectedLayout"],
    ["file_missing", "error.fileMissing"],
    ["reviewGone", "error.fileMissing"],
    ["target_exists", "error.nameExists"],
    ["stale", "error.folderChanged"],
    ["folder changed", "error.folderChanged"],
    ["destination already exists: /a/b", "error.nameExists"],
    ["failed to run exiftool: No such file or directory (os error 2)", "error.exiftoolUnavailable"],
    ["write failed: No space left on device (os error 28)", "error.diskFull"],
  ])("%s", (raw, key) => expect(errorKey(raw, true)).toBe(key));

  it("reads system error numbers for the right platform", () => {
    expect(errorKey("write failed: 磁盘空间不足。 (os error 112)", false)).toBe("error.diskFull");
    expect(errorKey("open: 拒绝访问。 (os error 5)", false)).toBe("error.noPermission");
    expect(errorKey("read: Input/output error (os error 5)", true)).toBeNull();
    expect(errorKey("open: Permission denied (os error 13)", true)).toBe("error.noPermission");
  });

  it("leaves unknown errors alone", () => {
    expect(errorKey("something odd", true)).toBeNull();
  });

  it("has a text in every language", () => {
    for (const l of [en, zhCN, zhTW]) {
      const texts = l.error as Record<string, string>;
      for (const k of ERROR_KEYS) expect(texts[k.replace("error.", "")], k).toBeTruthy();
    }
  });
});
