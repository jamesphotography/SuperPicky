import { describe, expect, it } from "vitest";
import { isTrashShortcut, shortcutKey } from "./shortcutKey";

describe("shortcutKey", () => {
  it("keeps standard ASCII keys and named navigation keys", () => {
    expect(shortcutKey({ key: "F", code: "KeyF" })).toBe("f");
    expect(shortcutKey({ key: "5", code: "Digit5" })).toBe("5");
    expect(shortcutKey({ key: " ", code: "Space" })).toBe(" ");
    expect(shortcutKey({ key: "ArrowRight", code: "ArrowRight" })).toBe("arrowright");
    expect(shortcutKey({ key: "Escape", code: "Escape" })).toBe("escape");
  });

  it("falls back to physical e.code under Chinese IME (Process / full-width)", () => {
    expect(shortcutKey({ key: "Process", code: "KeyJ" })).toBe("j");
    expect(shortcutKey({ key: "Process", code: "KeyP" })).toBe("p");
    expect(shortcutKey({ key: "Process", code: "KeyZ" })).toBe("z");
    expect(shortcutKey({ key: "Process", code: "Digit3" })).toBe("3");
    expect(shortcutKey({ key: "Process", code: "Space" })).toBe(" ");
    expect(shortcutKey({ key: "【", code: "BracketLeft" })).toBe("[");
    expect(shortcutKey({ key: "】", code: "BracketRight" })).toBe("]");
    expect(shortcutKey({ key: "「", code: "BracketLeft" })).toBe("[");
    expect(shortcutKey({ key: "Dead", code: "Equal" })).toBe("=");
    expect(shortcutKey({ key: "Unidentified", code: "Minus" })).toBe("-");
  });
});

describe("isTrashShortcut", () => {
  const ev = (key: string, mods: Partial<Record<"metaKey" | "ctrlKey" | "altKey" | "shiftKey", boolean>> = {}) => ({
    key, code: key, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...mods,
  });
  it("is ⌘⌫ on macOS and Delete elsewhere", () => {
    expect(isTrashShortcut(ev("Backspace", { metaKey: true }), true)).toBe(true);
    expect(isTrashShortcut(ev("Backspace"), true)).toBe(false);
    expect(isTrashShortcut(ev("Delete"), true)).toBe(false);
    expect(isTrashShortcut(ev("Delete"), false)).toBe(true);
    expect(isTrashShortcut(ev("Delete", { shiftKey: true }), false)).toBe(false);
    expect(isTrashShortcut(ev("Backspace", { ctrlKey: true }), false)).toBe(false);
  });
});
