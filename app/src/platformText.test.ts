import { describe, expect, it } from "vitest";
import { buildResources } from "./i18n/resources";
import { platformKeys } from "./platformText";

describe("platformKeys", () => {
  it("writes shortcuts the Windows way", () => {
    expect(platformKeys("按 ⌘⇧R 改名（⌥S）", false)).toBe("按 Ctrl+Shift+R 改名（Alt+S）");
    expect(platformKeys("⌘/", false)).toBe("Ctrl+/");
    expect(platformKeys("⌘ 单击", false)).toBe("Ctrl 单击");
    expect(platformKeys("⇧Tab", false)).toBe("Shift+Tab");
  });
  it("calls the Trash the Recycle Bin on Windows", () => {
    expect(platformKeys("移入废纸篓", false)).toBe("移入回收站");
    expect(platformKeys("释放空间需清倒废纸篓", false)).toBe("释放空间需清空回收站");
    expect(platformKeys("丟到垃圾桶", false)).toBe("丟到資源回收筒");
    expect(platformKeys("Empty the Trash", false)).toBe("Empty the Recycle Bin");
    expect(platformKeys("移入废纸篓", true)).toBe("移入废纸篓");
  });
  it("leaves no text of the other system in any language file", () => {
    const all = buildResources();
    expect(JSON.stringify(platformKeys(all, false))).not.toMatch(/废纸篓|垃圾桶|\bTrash\b/);
    expect(JSON.stringify(all)).not.toMatch(/回收站|資源回收筒|Recycle Bin/);
  });
  it("walks nested texts and changes nothing on macOS", () => {
    expect(platformKeys({ a: { b: "⌘I" } }, false)).toEqual({ a: { b: "Ctrl+I" } });
    expect(platformKeys({ a: "⌘I" }, true)).toEqual({ a: "⌘I" });
  });
});
