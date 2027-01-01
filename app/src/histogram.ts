export const HIGHLIGHT_CLIP_LEVEL = 253;
export const SHADOW_CLIP_LEVEL = 2;
/** Minimum fraction of clipped pixels (0.05%) to light up a clipping warning triangle. */
export const CLIP_INDICATOR_MIN_PCT = 0.05;

export interface HistogramChannels {
  l: boolean;
  r: boolean;
  g: boolean;
  b: boolean;
}

export const DEFAULT_HISTOGRAM_CHANNELS: HistogramChannels = {
  l: true,
  r: true,
  g: true,
  b: true,
};

const CHANNELS_KEY = "bv.histChannels";

export function loadHistogramChannels(): HistogramChannels {
  try {
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem(CHANNELS_KEY) : null;
    if (!raw) return DEFAULT_HISTOGRAM_CHANNELS;
    const parsed = JSON.parse(raw) as Partial<HistogramChannels>;
    const next: HistogramChannels = {
      l: typeof parsed.l === "boolean" ? parsed.l : true,
      r: typeof parsed.r === "boolean" ? parsed.r : true,
      g: typeof parsed.g === "boolean" ? parsed.g : true,
      b: typeof parsed.b === "boolean" ? parsed.b : true,
    };
    return next.l || next.r || next.g || next.b ? next : DEFAULT_HISTOGRAM_CHANNELS;
  } catch {
    return DEFAULT_HISTOGRAM_CHANNELS;
  }
}

export function saveHistogramChannels(ch: HistogramChannels): void {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(CHANNELS_KEY, JSON.stringify(ch));
    }
  } catch {
    // ignore storage errors
  }
}

export function toggleHistogramChannel(
  ch: HistogramChannels,
  key: keyof HistogramChannels,
): HistogramChannels {
  const next = { ...ch, [key]: !ch[key] };
  if (!next.l && !next.r && !next.g && !next.b) {
    return DEFAULT_HISTOGRAM_CHANNELS;
  }
  return next;
}

export function toggleRgbChannels(ch: HistogramChannels): HistogramChannels {
  const allRgb = ch.r && ch.g && ch.b;
  if (allRgb) {
    // Switch to Luminance-only if RGB was fully on.
    return { l: true, r: false, g: false, b: false };
  }
  return { ...ch, r: true, g: true, b: true };
}

export interface HistogramData {
  r: Uint32Array;
  g: Uint32Array;
  b: Uint32Array;
  /** Rec.709 luminance (grayscale) histogram. */
  l: Uint32Array;
  total: number;
  /** Percentage (0..100) of pixels clipped to pure white (R,G,B >= 253). */
  highlightClipPct: number;
  /** Percentage (0..100) of pixels clipped to pure black (R,G,B <= 2). */
  shadowClipPct: number;
  /** Per-channel highlight clipping flags (>= CLIP_INDICATOR_MIN_PCT at >= 253). */
  highlightChannels: { r: boolean; g: boolean; b: boolean };
  /** Per-channel shadow clipping flags (>= CLIP_INDICATOR_MIN_PCT at <= 2). */
  shadowChannels: { r: boolean; g: boolean; b: boolean };
}

/**
 * Computes 256-bin R, G, B, and Rec.709 Luminance histograms plus clipping stats
 * from an RGBA ImageData buffer.
 */
export function computeHistogram(rgba: Uint8ClampedArray): HistogramData {
  const r = new Uint32Array(256);
  const g = new Uint32Array(256);
  const b = new Uint32Array(256);
  const l = new Uint32Array(256);
  const total = Math.floor(rgba.length / 4);

  let hiAll = 0;
  let shAll = 0;
  let hiR = 0;
  let hiG = 0;
  let hiB = 0;
  let shR = 0;
  let shG = 0;
  let shB = 0;

  for (let i = 0; i < rgba.length; i += 4) {
    const rv = rgba[i];
    const gv = rgba[i + 1];
    const bv = rgba[i + 2];
    const lv = Math.min(255, Math.round(0.2126 * rv + 0.7152 * gv + 0.0722 * bv));

    r[rv]++;
    g[gv]++;
    b[bv]++;
    l[lv]++;

    if (rv >= HIGHLIGHT_CLIP_LEVEL) hiR++;
    if (gv >= HIGHLIGHT_CLIP_LEVEL) hiG++;
    if (bv >= HIGHLIGHT_CLIP_LEVEL) hiB++;
    if (rv >= HIGHLIGHT_CLIP_LEVEL && gv >= HIGHLIGHT_CLIP_LEVEL && bv >= HIGHLIGHT_CLIP_LEVEL) hiAll++;

    if (rv <= SHADOW_CLIP_LEVEL) shR++;
    if (gv <= SHADOW_CLIP_LEVEL) shG++;
    if (bv <= SHADOW_CLIP_LEVEL) shB++;
    if (rv <= SHADOW_CLIP_LEVEL && gv <= SHADOW_CLIP_LEVEL && bv <= SHADOW_CLIP_LEVEL) shAll++;
  }

  const pct = (count: number) => (total > 0 ? (count * 100) / total : 0);
  return {
    r,
    g,
    b,
    l,
    total,
    highlightClipPct: pct(hiAll),
    shadowClipPct: pct(shAll),
    highlightChannels: {
      r: pct(hiR) >= CLIP_INDICATOR_MIN_PCT,
      g: pct(hiG) >= CLIP_INDICATOR_MIN_PCT,
      b: pct(hiB) >= CLIP_INDICATOR_MIN_PCT,
    },
    shadowChannels: {
      r: pct(shR) >= CLIP_INDICATOR_MIN_PCT,
      g: pct(shG) >= CLIP_INDICATOR_MIN_PCT,
      b: pct(shB) >= CLIP_INDICATOR_MIN_PCT,
    },
  };
}

/**
 * Computes the vertical scale max across active channels, ignoring extreme edge spikes
 * (bins 0..1 and 254..255) so clipped backgrounds do not flatten midtone curves.
 */
export function computeHistogramScaleMax(hist: HistogramData, ch: HistogramChannels): number {
  const active: Uint32Array[] = [];
  if (ch.l) active.push(hist.l);
  if (ch.r) active.push(hist.r);
  if (ch.g) active.push(hist.g);
  if (ch.b) active.push(hist.b);
  if (active.length === 0) return 1;

  let midMax = 0;
  for (const bins of active) {
    for (let i = 2; i <= 253; i++) {
      if (bins[i] > midMax) midMax = bins[i];
    }
  }
  if (midMax > 0) return midMax;

  let fullMax = 0;
  for (const bins of active) {
    for (let i = 0; i < 256; i++) {
      if (bins[i] > fullMax) fullMax = bins[i];
    }
  }
  return Math.max(1, fullMax);
}

/**
 * Paints an RGBA clipping overlay buffer:
 * - Clipped highlights (R,G,B >= 253): translucent red
 * - Clipped shadows (R,G,B <= 2): translucent blue
 * Returns the number of marked pixels.
 */
export function buildClippingMask(
  rgba: Uint8ClampedArray,
  out: Uint8ClampedArray,
  opts: { highlights: boolean; shadows: boolean },
): number {
  let marked = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    const rv = rgba[i];
    const gv = rgba[i + 1];
    const bv = rgba[i + 2];
    if (opts.highlights && rv >= HIGHLIGHT_CLIP_LEVEL && gv >= HIGHLIGHT_CLIP_LEVEL && bv >= HIGHLIGHT_CLIP_LEVEL) {
      out[i] = 239;
      out[i + 1] = 68;
      out[i + 2] = 68;
      out[i + 3] = 205;
      marked++;
    } else if (opts.shadows && rv <= SHADOW_CLIP_LEVEL && gv <= SHADOW_CLIP_LEVEL && bv <= SHADOW_CLIP_LEVEL) {
      out[i] = 59;
      out[i + 1] = 130;
      out[i + 2] = 246;
      out[i + 3] = 205;
      marked++;
    } else {
      out[i] = 0;
      out[i + 1] = 0;
      out[i + 2] = 0;
      out[i + 3] = 0;
    }
  }
  return marked;
}
