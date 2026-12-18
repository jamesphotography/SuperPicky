import { describe, expect, it } from "vitest";
import { exitFocus, inFocus, initialLayout, toggleFocus, togglePane, toggleSides } from "./panelLayout";

describe("panelLayout", () => {
  it("starts with the filmstrip on and no focus", () => {
    expect(initialLayout(true, false)).toEqual({ left: true, right: false, filmstrip: true, focus: null });
  });
  it("toggleSides closes both when any is open, opens both when none", () => {
    expect(toggleSides(initialLayout(true, false))).toMatchObject({ left: false, right: false });
    expect(toggleSides(initialLayout(false, false))).toMatchObject({ left: true, right: true });
    expect(toggleSides(initialLayout(true, true))).toMatchObject({ left: false, right: false });
  });
  it("focus hides everything and restores the previous state", () => {
    const before = initialLayout(true, false);
    const f = toggleFocus(before);
    expect(f).toMatchObject({ left: false, right: false, filmstrip: false });
    expect(inFocus(f)).toBe(true);
    const f2 = togglePane(f, "right");
    expect(f2.right).toBe(true);
    expect(inFocus(f2)).toBe(true);
    expect(toggleFocus(f2)).toEqual(before);
  });
  it("toggleSides in focus mode exits focus", () => {
    const before = initialLayout(true, false);
    expect(toggleSides(toggleFocus(before))).toEqual(before);
  });
  it("exitFocus is a no-op outside focus", () => {
    const s = initialLayout(true, true);
    expect(exitFocus(s)).toEqual(s);
    expect(inFocus(s)).toBe(false);
  });
  it("togglePane flips one pane only", () => {
    expect(togglePane(initialLayout(true, true), "left")).toMatchObject({ left: false, right: true, filmstrip: true });
  });
});
