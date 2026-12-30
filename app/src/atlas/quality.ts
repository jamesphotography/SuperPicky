/**
 * Print & image quality classification inspired by 1x.com's Print Store standards.
 *
 * - `hd`: >= 12 MP and long edge >= 4000 px (large fine-art / exhibition print master)
 * - `print`: >= 6 MP and long edge >= 3000 px (1x.com 6 MP Print Store floor; A4 / mid-format)
 * - `web_only`: < 6 MP or long edge < 3000 px (social / screen sharing; not suitable for print)
 */

export type QualityTier = "hd" | "print" | "web_only";

export const HD_MIN_PIXELS = 12_000_000;
export const HD_MIN_LONG_EDGE = 4000;
export const PRINT_MIN_PIXELS = 6_000_000;
export const PRINT_MIN_LONG_EDGE = 3000;

export function classifyQuality(width: number | null | undefined, height: number | null | undefined): QualityTier | null {
  if (!width || !height || width <= 0 || height <= 0) return null;
  const pixels = width * height;
  const longEdge = Math.max(width, height);
  if (pixels >= HD_MIN_PIXELS && longEdge >= HD_MIN_LONG_EDGE) {
    return "hd";
  }
  if (pixels >= PRINT_MIN_PIXELS && longEdge >= PRINT_MIN_LONG_EDGE) {
    return "print";
  }
  return "web_only";
}

export function formatMegapixels(width: number | null | undefined, height: number | null | undefined): string | null {
  if (!width || !height || width <= 0 || height <= 0) return null;
  const mp = (width * height) / 1_000_000;
  return mp >= 10 ? `${mp.toFixed(1)} MP` : `${mp.toFixed(1)} MP`;
}

export function formatDimensions(width: number | null | undefined, height: number | null | undefined): string | null {
  if (!width || !height || width <= 0 || height <= 0) return null;
  return `${width}×${height}`;
}

/**
 * Computes physical print dimensions in centimeters at a given DPI (default 300 DPI).
 */
export function printSizeCm(
  width: number | null | undefined,
  height: number | null | undefined,
  dpi = 300,
): { widthCm: number; heightCm: number; label: string } | null {
  if (!width || !height || width <= 0 || height <= 0 || dpi <= 0) return null;
  const widthCm = (width / dpi) * 2.54;
  const heightCm = (height / dpi) * 2.54;
  return {
    widthCm,
    heightCm,
    label: `${widthCm.toFixed(1)}×${heightCm.toFixed(1)} cm`,
  };
}
