import { describe, expect, it } from "vitest";
import { forwardsToMain, isSecondScreen } from "./secondScreen";

const key = (k: string, mod = {}) => ({ key: k, code: "", metaKey: false, ctrlKey: false, altKey: false, ...mod });

describe("second screen", () => {
  it("is recognised by its address only", () => {
    expect(isSecondScreen("?window=second")).toBe(true);
    expect(isSecondScreen("")).toBe(false);
  });

  it("hands navigation and marks to the main window, not zoom or shortcuts", () => {
    for (const k of ["ArrowRight", "ArrowLeft", "Home", "5", "p", "X"]) expect(forwardsToMain(key(k))).toBe(true);
    for (const k of ["z", " ", "Escape", "Delete", "g"]) expect(forwardsToMain(key(k))).toBe(false);
    expect(forwardsToMain(key("0", { metaKey: true }))).toBe(false);
  });
});
