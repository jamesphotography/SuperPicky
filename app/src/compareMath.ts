import type { FocusInfo } from "./api";
import type { Center } from "./Loupe";

export const MAX_COMPARE = 6;
export const DEFAULT_ANCHOR: Center = { x: 0.5, y: 0.5 };

export interface CompareState {
  /** 2 to 6 photo entry indices being compared simultaneously. */
  indices: number[];
  /** Active pane slot (`0 .. indices.length - 1`). */
  active: number;
}

function clamp01(v: number): number {
  return Math.min(1, Math.max(0, v));
}

/** Returns the focus anchor for one pane (falls back to image center when no AF point is available). */
export function focusAnchor(focus: FocusInfo | null | undefined): Center {
  if (focus && Number.isFinite(focus.x) && Number.isFinite(focus.y)) {
    return { x: clamp01(focus.x), y: clamp01(focus.y) };
  }
  return DEFAULT_ANCHOR;
}

/**
 * Computes a pane's viewport center from its focus anchor and the shared relative offset.
 * When `alignFocus` is false, all panes share the same absolute `fallbackCenter`.
 */
export function paneCenter(
  anchor: Center,
  offset: Center,
  alignFocus: boolean,
  fallbackCenter: Center,
): Center {
  if (!alignFocus) return fallbackCenter;
  return {
    x: clamp01(anchor.x + offset.x),
    y: clamp01(anchor.y + offset.y),
  };
}

/**
 * Given a user pan/drag on one pane to `nextCenter`, derives the updated shared
 * relative offset from that pane's focus anchor so all other panes pan in lockstep.
 */
export function offsetFromPaneCenter(anchor: Center, nextCenter: Center): Center {
  return {
    x: nextCenter.x - anchor.x,
    y: nextCenter.y - anchor.y,
  };
}

/** Picks the initial photo indices for Compare from the current selection & view order. */
export function buildCompareIndices(
  viewPhotos: number[],
  selectedSet: ReadonlySet<number>,
  activeSelected: number | null,
  stepFn: (from: number, dir: 1 | -1) => number | undefined,
): number[] | null {
  if (viewPhotos.length < 2) return null;

  // Preserve view order for multi-selection of 2..MAX_COMPARE photos
  const selectedInOrder = viewPhotos.filter((i) => selectedSet.has(i));
  if (selectedInOrder.length >= 2) {
    return selectedInOrder.slice(0, MAX_COMPARE);
  }

  const first =
    activeSelected !== null && viewPhotos.includes(activeSelected)
      ? activeSelected
      : viewPhotos[0];
  const cand = stepFn(first, 1) ?? stepFn(first, -1);
  if (cand === undefined || cand === first) return null;
  return [first, cand];
}

/** Tailwind grid layout class for 2..6 simultaneous compare panes. */
export function compareGridClass(count: number): string {
  if (count <= 2) return "grid-cols-2 grid-rows-1";
  if (count === 3) return "grid-cols-3 grid-rows-1";
  if (count === 4) return "grid-cols-2 grid-rows-2";
  return "grid-cols-3 grid-rows-2";
}

/** Removes a pane slot from CompareState (only when more than 2 panes remain). */
export function removeCompareSlot(state: CompareState, slot: number): CompareState {
  if (state.indices.length <= 2 || slot < 0 || slot >= state.indices.length) return state;
  const nextIndices = state.indices.filter((_, i) => i !== slot);
  const nextActive = Math.min(state.active > slot ? state.active - 1 : state.active, nextIndices.length - 1);
  return { indices: nextIndices, active: Math.max(0, nextActive) };
}
