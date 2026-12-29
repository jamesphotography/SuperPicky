import { describe, expect, it } from "vitest";
import {
  DEFAULT_LEFT_REM,
  DEFAULT_RIGHT_REM,
  MAX_LEFT_REM,
  MAX_RIGHT_REM,
  MIN_CENTER_REM,
  MIN_LEFT_REM,
  MIN_RIGHT_REM,
  clampPanelWidth,
  exitFocus,
  inFocus,
  initialLayout,
  isNarrow,
  parseStoredPanelWidth,
  savedSides,
  setNarrow,
  showSides,
  toggleFocus,
  togglePane,
  toggleSides,
} from "./panelLayout";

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

describe("panel widths", () => {
  it("clamps left and right widths within bounds and snaps to 1/16 rem", () => {
    expect(clampPanelWidth("left", 5)).toBe(MIN_LEFT_REM);
    expect(clampPanelWidth("left", 99)).toBe(MAX_LEFT_REM);
    expect(clampPanelWidth("right", 5)).toBe(MIN_RIGHT_REM);
    expect(clampPanelWidth("right", 99)).toBe(MAX_RIGHT_REM);
    expect(clampPanelWidth("left", 20.13)).toBe(20.125);
    expect(clampPanelWidth("right", Number.NaN)).toBe(DEFAULT_RIGHT_REM);
  });

  it("reserves at least MIN_CENTER_REM for the center pane when container width is given", () => {
    // Container 60rem, right panel 18rem -> left max is 60 - 18 - 24 = 18rem
    expect(clampPanelWidth("left", 30, 60, 18)).toBe(60 - 18 - MIN_CENTER_REM);
    // Very narrow container still respects MIN_LEFT_REM
    expect(clampPanelWidth("left", 20, 30, 18)).toBe(MIN_LEFT_REM);
  });

  it("parses stored widths safely, falling back to defaults for invalid values", () => {
    expect(parseStoredPanelWidth("left", undefined)).toBe(DEFAULT_LEFT_REM);
    expect(parseStoredPanelWidth("right", "wide")).toBe(DEFAULT_RIGHT_REM);
    expect(parseStoredPanelWidth("left", Number.POSITIVE_INFINITY)).toBe(DEFAULT_LEFT_REM);
    expect(parseStoredPanelWidth("left", 22.5)).toBe(22.5);
    expect(parseStoredPanelWidth("right", 100)).toBe(MAX_RIGHT_REM);
  });
});
