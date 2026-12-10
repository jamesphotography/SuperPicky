/**
 * Pinch / mouse-wheel zoom and trackpad pan for the loupe and compare views.
 * On macOS a mouse wheel and a two-finger trackpad scroll are both `wheel`
 * events; a pinch arrives with `ctrlKey`. Ratios are relative to 1:1 physical
 * pixels, as in `ZOOM_STEPS`.
 */
export type WheelKind = "pinch" | "mouse" | "trackpad";

export const MAX_RATIO = 3;
const MOUSE_RATE = 0.002;
const PINCH_RATE = 0.01;

export function classifyWheel(e: {
  ctrlKey: boolean;
  deltaMode: number;
  deltaX: number;
  deltaY: number;
  wheelDeltaY?: number;
}): WheelKind {
  if (e.ctrlKey) return "pinch";
  if (e.deltaMode !== 0) return "mouse";
  const legacy = e.wheelDeltaY ?? 0;
  if (e.deltaX === 0 && legacy !== 0 && legacy % 120 === 0) return "mouse";
  return "trackpad";
}

/** New ratio after one wheel event; "fit" once it reaches or drops below the fit ratio. */
export function wheelRatio(ratio: number, deltaY: number, kind: "pinch" | "mouse", fitRatio: number): number | "fit" {
  const next = ratio * Math.exp(-deltaY * (kind === "pinch" ? PINCH_RATE : MOUSE_RATE));
  const capped = Math.min(next, Math.max(MAX_RATIO, fitRatio));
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
