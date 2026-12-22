import { describe, expect, it } from "vitest";
import { platformKeys } from "./platformText";

describe("platformKeys", () => {
  it("writes shortcuts the Windows way", () => {
    expect(platformKeys("按 ⌘⇧R 改名（⌥S）", false)).toBe("按 Ctrl+Shift+R 改名（Alt+S）");
    expect(platformKeys("⌘/", false)).toBe("Ctrl+/");
    expect(platformKeys("⌘ 单击", false)).toBe("Ctrl 单击");
    expect(platformKeys("⇧Tab", false)).toBe("Shift+Tab");
  });
  it("walks nested texts and changes nothing on macOS", () => {
    expect(platformKeys({ a: { b: "⌘I" } }, false)).toEqual({ a: { b: "Ctrl+I" } });
    expect(platformKeys({ a: "⌘I" }, true)).toEqual({ a: "⌘I" });
  });
});
