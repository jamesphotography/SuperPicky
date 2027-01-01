import { describe, expect, it } from "vitest";
import {
  buildCompareIndices,
  compareGridClass,
  focusAnchor,
  offsetFromPaneCenter,
  paneCenter,
  removeCompareSlot,
} from "./compareMath";

describe("compareMath focus-aligned multi-compare", () => {
  it("centers each pane on its own AF focus point and pans all panes by relative offset", () => {
    const a1 = focusAnchor({ x: 0.25, y: 0.4, focused: true, boxes: [] });
    const a2 = focusAnchor({ x: 0.78, y: 0.35, focused: true, boxes: [] });
    const a3 = focusAnchor(null);

    // At offset (0, 0), every pane centers on its own focus point
    expect(paneCenter(a1, { x: 0, y: 0 }, true, { x: 0.5, y: 0.5 })).toEqual({ x: 0.25, y: 0.4 });
    expect(paneCenter(a2, { x: 0, y: 0 }, true, { x: 0.5, y: 0.5 })).toEqual({ x: 0.78, y: 0.35 });
    expect(paneCenter(a3, { x: 0, y: 0 }, true, { x: 0.5, y: 0.5 })).toEqual({ x: 0.5, y: 0.5 });

    // User drags pane 1 slightly right & down (+0.10, +0.05)
    const offset = offsetFromPaneCenter(a1, { x: 0.35, y: 0.45 });
    const p2 = paneCenter(a2, offset, true, { x: 0.5, y: 0.5 });
    expect(p2.x).toBeCloseTo(0.88, 5);
    expect(p2.y).toBeCloseTo(0.4, 5);

    // When focus alignment is disabled, all panes share the same absolute center
    expect(paneCenter(a2, offset, false, { x: 0.5, y: 0.5 })).toEqual({ x: 0.5, y: 0.5 });
  });

  it("picks 2..6 selected photos in view order, or falls back to active + neighbour", () => {
    const view = [10, 11, 12, 13, 14, 15, 16];
    const step = (from: number, dir: 1 | -1) => view[view.indexOf(from) + dir];

    // 5 selected photos -> all 5 in view order
    expect(buildCompareIndices(view, new Set([15, 11, 13, 10, 14]), 11, step)).toEqual([
      10, 11, 13, 14, 15,
    ]);
    // 7 selected photos -> capped at 6
    expect(buildCompareIndices(view, new Set(view), 10, step)).toEqual([10, 11, 12, 13, 14, 15]);
    // 1 selected photo -> active + next neighbour
    expect(buildCompareIndices(view, new Set([12]), 12, step)).toEqual([12, 13]);
  });

  it("picks adaptive grid classes and removes slots safely down to 2 panes", () => {
    expect(compareGridClass(2)).toBe("grid-cols-2 grid-rows-1");
    expect(compareGridClass(3)).toBe("grid-cols-3 grid-rows-1");
    expect(compareGridClass(4)).toBe("grid-cols-2 grid-rows-2");
    expect(compareGridClass(5)).toBe("grid-cols-3 grid-rows-2");
    expect(compareGridClass(6)).toBe("grid-cols-3 grid-rows-2");

    const s1 = removeCompareSlot({ indices: [1, 2, 3, 4], active: 2 }, 1);
    expect(s1).toEqual({ indices: [1, 3, 4], active: 1 });
    // Cannot drop below 2
    const s2 = removeCompareSlot({ indices: [1, 3], active: 0 }, 0);
    expect(s2).toEqual({ indices: [1, 3], active: 0 });
  });
});
