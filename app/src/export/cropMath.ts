export interface CropSpec {
  /** Left edge in normalized safe-frame coordinates (0..1). */
  x: number;
  /** Top edge in normalized safe-frame coordinates (0..1). */
  y: number;
  /** Width in normalized safe-frame coordinates (0..1). */
  w: number;
  /** Height in normalized safe-frame coordinates (0..1). */
  h: number;
  /** Clockwise straighten angle in degrees (-15..+15). */
  angleDeg: number;
}

export const IDENTITY_CROP: CropSpec = Object.freeze({
  x: 0,
  y: 0,
  w: 1,
  h: 1,
  angleDeg: 0,
});

export const MIN_CROP_FRAC = 0.05;
export const MAX_STRAIGHTEN_DEG = 15;

export type AspectRatioId =
  | "original"
  | "free"
  | "3:2"
  | "4:3"
  | "16:10"
  | "16:9"
  | "2:1"
  | "4:5"
  | "1:1";

export interface AspectRatioPreset {
  id: AspectRatioId;
  /** Landscape width/height ratio; null = free, 0 = original photo aspect. */
  ratio: number | null;
}

export const ASPECT_RATIO_PRESETS: readonly AspectRatioPreset[] = [
  { id: "original", ratio: 0 },
  { id: "free", ratio: null },
  { id: "3:2", ratio: 3 / 2 },
  { id: "4:3", ratio: 4 / 3 },
  { id: "16:10", ratio: 16 / 10 },
  { id: "16:9", ratio: 16 / 9 },
  { id: "2:1", ratio: 2 / 1 },
  { id: "4:5", ratio: 4 / 5 },
  { id: "1:1", ratio: 1 },
];

export type CropHandle = "move" | "nw" | "ne" | "sw" | "se" | "n" | "s" | "e" | "w";

export function clampStraightenDeg(deg: number): number {
  if (!Number.isFinite(deg)) return 0;
  const clamped = Math.max(-MAX_STRAIGHTEN_DEG, Math.min(MAX_STRAIGHTEN_DEG, deg));
  return Math.round(clamped * 10) / 10;
}

export function isIdentityCrop(c: CropSpec | null | undefined): boolean {
  if (!c) return true;
  return (
    Math.abs(c.x) < 1e-4 &&
    Math.abs(c.y) < 1e-4 &&
    Math.abs(c.w - 1) < 1e-4 &&
    Math.abs(c.h - 1) < 1e-4 &&
    Math.abs(c.angleDeg) < 0.05
  );
}

/**
 * Exact scale factor `k` (0 < k <= 1) of the largest concentric rectangle with the
 * same aspect ratio as `(photoW, photoH)` that fits completely inside the rotated
 * photo without any black corners.
 *
 * Mirrors `inscribed_scale` in `src-tauri/src/quick_export.rs`.
 */
export function inscribedScale(photoW: number, photoH: number, angleDeg: number): number {
  const a = (Math.abs(angleDeg) * Math.PI) / 180;
  if (a < 1e-6 || photoW <= 0 || photoH <= 0) return 1;
  const cos = Math.cos(a);
  const sin = Math.sin(a);
  const kw = photoW / (photoW * cos + photoH * sin);
  const kh = photoH / (photoW * sin + photoH * cos);
  return Math.min(1, Math.max(0.05, Math.min(kw, kh)));
}

/** Pixel dimensions of the cropped output before final long-edge downscaling. */
export function croppedDimensions(
  photoW: number,
  photoH: number,
  crop: CropSpec,
): { w: number; h: number } {
  if (photoW <= 0 || photoH <= 0) return { w: 0, h: 0 };
  const k = inscribedScale(photoW, photoH, crop.angleDeg);
  const safeW = photoW * k;
  const safeH = photoH * k;
  return {
    w: Math.max(1, Math.round(safeW * crop.w)),
    h: Math.max(1, Math.round(safeH * crop.h)),
  };
}

/** Resolves a preset ID to a pixel width/height aspect ratio (null = free). */
export function resolveAspectRatio(
  id: AspectRatioId,
  photoW: number,
  photoH: number,
  flipped: boolean,
): number | null {
  if (id === "free") return null;
  let r: number;
  if (id === "original") {
    r = photoW > 0 && photoH > 0 ? photoW / photoH : 3 / 2;
  } else {
    const preset = ASPECT_RATIO_PRESETS.find((p) => p.id === id);
    r = preset?.ratio ?? 3 / 2;
  }
  if (flipped && r > 0 && Math.abs(r - 1) > 1e-4) {
    return 1 / r;
  }
  return r;
}

/**
 * Fits a crop rectangle with `targetRatio` (pixel width/height) centered on `current`'s
 * center, maximizing size within `[0, 1] × [0, 1]`.
 */
export function fitRectToAspect(
  current: CropSpec,
  targetRatio: number,
  photoW: number,
  photoH: number,
): CropSpec {
  const photoRatio = photoW > 0 && photoH > 0 ? photoW / photoH : 3 / 2;
  // In normalized [0,1] coords: (w * photoW) / (h * photoH) = targetRatio => w / h = targetRatio / photoRatio
  const normRatio = targetRatio / photoRatio;

  const cx = current.x + current.w / 2;
  const cy = current.y + current.h / 2;

  let w = current.w;
  let h = w / normRatio;
  if (h > current.h) {
    h = current.h;
    w = h * normRatio;
  }
  // If current was full frame, maximize to the full inscribed bounds.
  if (Math.abs(current.w - 1) < 1e-3 && Math.abs(current.h - 1) < 1e-3) {
    if (normRatio >= 1) {
      w = 1;
      h = 1 / normRatio;
    } else {
      h = 1;
      w = normRatio;
    }
  }
  if (w > 1) {
    w = 1;
    h = w / normRatio;
  }
  if (h > 1) {
    h = 1;
    w = h * normRatio;
  }
  w = Math.max(MIN_CROP_FRAC, Math.min(1, w));
  h = Math.max(MIN_CROP_FRAC, Math.min(1, h));

  const x = Math.max(0, Math.min(1 - w, cx - w / 2));
  const y = Math.max(0, Math.min(1 - h, cy - h / 2));
  return { ...current, x, y, w, h };
}

/**
 * Applies a pointer drag delta (in normalized 0..1 coordinates) to a crop handle,
 * clamping strictly within `[0, 1] × [0, 1]` and maintaining `aspectRatio` when locked.
 */
export function dragCropHandle(
  start: CropSpec,
  handle: CropHandle,
  dx: number,
  dy: number,
  aspectRatio: number | null,
  photoW: number,
  photoH: number,
): CropSpec {
  if (handle === "move") {
    const x = Math.max(0, Math.min(1 - start.w, start.x + dx));
    const y = Math.max(0, Math.min(1 - start.h, start.y + dy));
    return { ...start, x, y };
  }

  let left = start.x;
  let top = start.y;
  let right = start.x + start.w;
  let bottom = start.y + start.h;

  if (handle.includes("w")) left = Math.max(0, Math.min(right - MIN_CROP_FRAC, start.x + dx));
  if (handle.includes("e")) right = Math.min(1, Math.max(left + MIN_CROP_FRAC, start.x + start.w + dx));
  if (handle.includes("n")) top = Math.max(0, Math.min(bottom - MIN_CROP_FRAC, start.y + dy));
  if (handle.includes("s")) bottom = Math.min(1, Math.max(top + MIN_CROP_FRAC, start.y + start.h + dy));

  if (aspectRatio === null || aspectRatio <= 0) {
    return { ...start, x: left, y: top, w: right - left, h: bottom - top };
  }

  const photoRatio = photoW > 0 && photoH > 0 ? photoW / photoH : 3 / 2;
  const normRatio = aspectRatio / photoRatio; // w / h

  let w = right - left;
  let h = bottom - top;

  if (handle === "n" || handle === "s") {
    w = h * normRatio;
    const cx = start.x + start.w / 2;
    const maxW = Math.min(1, 2 * Math.min(cx, 1 - cx));
    if (w > maxW) {
      w = maxW;
      h = w / normRatio;
    }
    if (handle === "n") top = bottom - h;
    else bottom = top + h;
    left = cx - w / 2;
    right = cx + w / 2;
  } else if (handle === "e" || handle === "w") {
    h = w / normRatio;
    const cy = start.y + start.h / 2;
    const maxH = Math.min(1, 2 * Math.min(cy, 1 - cy));
    if (h > maxH) {
      h = maxH;
      w = h * normRatio;
    }
    if (handle === "w") left = right - w;
    else right = left + w;
    top = cy - h / 2;
    bottom = cy + h / 2;
  } else {
    // Corner handle: drive from the axis with larger proportional change, anchored on opposite corner.
    const anchorX = handle.includes("w") ? right : left;
    const anchorY = handle.includes("n") ? bottom : top;
    const maxW = handle.includes("w") ? anchorX : 1 - anchorX;
    const maxH = handle.includes("n") ? anchorY : 1 - anchorY;

    if (Math.abs(dx) >= Math.abs(dy)) {
      w = Math.min(maxW, Math.max(MIN_CROP_FRAC, w));
      h = w / normRatio;
      if (h > maxH) {
        h = maxH;
        w = h * normRatio;
      }
    } else {
      h = Math.min(maxH, Math.max(MIN_CROP_FRAC, h));
      w = h * normRatio;
      if (w > maxW) {
        w = maxW;
        h = w / normRatio;
      }
    }
    left = handle.includes("w") ? anchorX - w : anchorX;
    right = handle.includes("w") ? anchorX : anchorX + w;
    top = handle.includes("n") ? anchorY - h : anchorY;
    bottom = handle.includes("n") ? anchorY : anchorY + h;
  }

  return {
    ...start,
    x: Math.max(0, Math.min(1 - MIN_CROP_FRAC, left)),
    y: Math.max(0, Math.min(1 - MIN_CROP_FRAC, top)),
    w: Math.max(MIN_CROP_FRAC, Math.min(1, right - left)),
    h: Math.max(MIN_CROP_FRAC, Math.min(1, bottom - top)),
  };
}
