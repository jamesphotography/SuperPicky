import { describe, expect, it } from "vitest";
import { exitFocus, inFocus, initialLayout, isNarrow, savedSides, setNarrow, showSides, toggleFocus, togglePane, toggleSides } from "./panelLayout";

describe("panelLayout", () => {
  it("starts with the filmstrip on and no focus", () => {
    expect(initialLayout(true, false)).toEqual({ left: true, right: false, filmstrip: true, focus: null, wideRight: null });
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

describe("narrow windows", () => {
  const both = initialLayout(true, true);

  it("is narrow below 64rem, so larger text counts as a smaller window", () => {
    expect([isNarrow(1023, 1), isNarrow(1024, 1)]).toEqual([true, false]);
    expect([isNarrow(1279, 1.25), isNarrow(1280, 1.25)]).toEqual([true, false]);
  });

  it("hides the right panel and brings it back, without changing what is saved", () => {
    const n = setNarrow(both, true);
    expect(n).toMatchObject({ left: true, right: false });
    expect(savedSides(n)).toEqual({ left: true, right: true });
    expect(setNarrow(n, false)).toEqual(both);
    expect(setNarrow(n, true)).toBe(n);
    expect(setNarrow(both, false)).toBe(both);
  });

  it("does not open a right panel the user had closed", () => {
    const closed = initialLayout(true, false);
    expect(setNarrow(setNarrow(closed, true), false)).toEqual(closed);
  });

  it("opening or closing the right panel while narrow is temporary", () => {
    const opened = togglePane(setNarrow(both, true), "right");
    expect(opened.right).toBe(true);
    const closed = togglePane(opened, "right");
    expect(savedSides(closed).right).toBe(true);
    expect(setNarrow(closed, false).right).toBe(true);
    const wasClosed = togglePane(setNarrow(initialLayout(true, false), true), "right");
    expect(savedSides(wasClosed).right).toBe(false);
    expect(setNarrow(wasClosed, false).right).toBe(false);
  });

  it("Tab hides both sides for good, and only brings back the left while narrow", () => {
    const hidden = toggleSides(setNarrow(both, true));
    expect(hidden).toMatchObject({ left: false, right: false });
    expect(setNarrow(hidden, false)).toMatchObject({ left: false, right: false });
    const shown = toggleSides(hidden);
    expect(shown).toMatchObject({ left: true, right: false });
    expect(setNarrow(shown, false)).toMatchObject({ left: true, right: true });
  });

  it("focus mode survives a resize in either direction", () => {
    const shrunk = setNarrow(toggleFocus(both), true);
    expect(shrunk).toMatchObject({ left: false, right: false, filmstrip: false });
    expect(exitFocus(shrunk)).toMatchObject({ left: true, right: false });
    expect(exitFocus(setNarrow(shrunk, false))).toEqual(both);
    const grown = setNarrow(toggleFocus(setNarrow(both, true)), false);
    expect(grown.right).toBe(false);
    expect(exitFocus(grown)).toEqual(both);
  });

  it("showSides opens both, narrow or not", () => {
    const n = showSides(setNarrow(initialLayout(false, false), true));
    expect(n).toMatchObject({ left: true, right: true });
    expect(savedSides(n)).toEqual({ left: true, right: true });
  });
});
