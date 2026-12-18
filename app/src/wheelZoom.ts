/**
 * Pinch / mouse-wheel zoom and trackpad pan for the loupe and compare views.
 * On macOS a mouse wheel and a two-finger trackpad scroll are both `wheel`
 * events; a pinch arrives with `ctrlKey` (Chromium) or as WebKit `gesture*`
 * events. Ratios are relative to 1:1 physical pixels, as in `ZOOM_STEPS`.
 */
export type WheelKind = "pinch" | "mouse" | "trackpad";

export const MAX_RATIO = 3;
/** One mouse-wheel notch. */
const NOTCH_FACTOR = 1.2;
const PINCH_RATE = 0.01;
/** After a trackpad-looking event, the rest of the swipe (and its momentum) stays trackpad. */
export const TRACKPAD_LATCH_MS = 300;

/** `sinceTrackpadMs`: time since the last event classified as trackpad. */
export function classifyWheel(
  e: { ctrlKey: boolean; deltaMode: number; deltaX: number; deltaY: number; wheelDeltaY?: number },
  sinceTrackpadMs = Infinity,
): WheelKind {
  if (e.ctrlKey) return "pinch";
  if (sinceTrackpadMs < TRACKPAD_LATCH_MS) return "trackpad";
  if (e.deltaMode !== 0) return "mouse";
  const legacy = e.wheelDeltaY ?? 0;
  if (e.deltaX === 0 && legacy !== 0 && legacy % 120 === 0) return "mouse";
  return "trackpad";
}

/** Multiplier for one zoom event: a fixed step per mouse notch, continuous for a pinch. */
export function wheelFactor(kind: "pinch" | "mouse", deltaY: number, wheelDeltaY?: number): number {
  if (kind === "pinch") return Math.exp(-deltaY * PINCH_RATE);
  const notches = wheelDeltaY ? wheelDeltaY / 120 : -Math.sign(deltaY);
  return NOTCH_FACTOR ** notches;
}

/**
 * Ratio after multiplying by `factor`; "fit" once it reaches or drops below the
 * fit ratio. Zooming in never shrinks (Z's smart zoom can already exceed 300%).
 */
export function applyZoom(ratio: number, factor: number, fitRatio: number): number | "fit" {
  const next = ratio * factor;
  const cap = Math.max(MAX_RATIO, fitRatio, factor > 1 ? ratio : 0);
  const capped = Math.min(next, cap);
  return capped <= fitRatio + 1e-6 ? "fit" : capped;
}

/**
 * Centre (fraction of the image along one axis) that keeps image point `n`
 * under the pointer at `p` px in a view `view` px wide, for an image `size`
 * image-px long drawn at `s` view-px per image-px.
 */
export function anchorCenter(n: number, p: number, view: number, size: number, s: number): number {
  return (view / 2 - p) / (size * s) + n;
}
