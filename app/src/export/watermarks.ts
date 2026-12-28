import { HAS_CULLING } from "../edition";
import { useSyncExternalStore } from "react";
import type {
  ExportConflictMode,
  ExportMetadataMode,
  WatermarkPosition,
  WatermarkStampPayload,
} from "../api";

export type WatermarkFont = "sans" | "serif" | "mono" | "handwriting";
export type WatermarkColor = "white" | "black";

export interface WatermarkPreset {
  id: string;
  name: string;
  text: string;
  position: WatermarkPosition;
  font: WatermarkFont;
  /** Optional custom system font family name (e.g. "Optima", "Didot", "STKaiti"). */
  customFont: string;
  bold: boolean;
  italic: boolean;
  /** Font height as percentage of image long edge (1.0–8.0). */
  sizePct: number;
  /** Horizontal character width scale (0.6–1.6, default 1.0). */
  scaleX: number;
  /** Vertical character height scale (0.6–1.6, default 1.0). */
  scaleY: number;
  /** Letter spacing in em units (-0.05–0.6, default 0.05). */
  letterSpacing: number;
  /** Opacity 0.1–1.0. */
  opacity: number;
  color: WatermarkColor;
  shadow: boolean;
  /** Edge margin as percentage of image short edge (1.0–10.0). */
  marginPct: number;
}

export interface QuickExportPrefs {
  sizePreset: "original" | "3840" | "2560" | "2048" | "1440" | "1080" | "custom";
  customLongEdge: number;
  quality: number;
  metadataMode: ExportMetadataMode;
  conflictMode: ExportConflictMode;
  useCustomDir: boolean;
  customDir: string;
  watermarkEnabled: boolean;
  watermarkId: string;
  /** 把相机对焦框画进照片 / burn the camera focus boxes into the photo */
  focusBox: boolean;
}

export interface WatermarkContext {
  year?: number;
  taken?: string | null;
  camera?: string | null;
  lens?: string | null;
  focalLength?: number | null;
  exposure?: string | null;
  fNumber?: number | null;
  iso?: number | null;
  species?: string | null;
  speciesEn?: string | null;
  name?: string | null;
}

const ALL_WATERMARK_TOKENS = [
  "{year}",
  "{date}",
  "{camera}",
  "{lens}",
  "{focal}",
  "{exposure}",
  "{shutter}",
  "{aperture}",
  "{iso}",
  "{species}",
  "{speciesEn}",
  "{name}",
];

/** 看图版没有鸟种变量 / The viewer has no species tokens. */
export const WATERMARK_TOKENS = ALL_WATERMARK_TOKENS.filter((t) => HAS_CULLING || !t.startsWith("{species"));

const PER_PHOTO_TOKEN_RE =
  /\{(date|camera|lens|focal|exposure|shutter|aperture|iso|species|speciesEn|name)\}/i;

export function hasPerPhotoTokens(text: string): boolean {
  return PER_PHOTO_TOKEN_RE.test(text);
}

const WM_KEY = "bv.watermarkPresets";
const PREFS_KEY = "bv.quickExportPrefs";

export const DEFAULT_EXPORT_PREFS: QuickExportPrefs = {
  sizePreset: "2048",
  customLongEdge: 2048,
  quality: 88,
  metadataMode: "keepAll",
  conflictMode: "autoSuffix",
  useCustomDir: false,
  customDir: "",
  watermarkEnabled: false,
  watermarkId: HAS_CULLING ? "james-signature" : "default-copyright",
  focusBox: false,
};

const VALID_POSITIONS = new Set<WatermarkPosition>([
  "topLeft",
  "topCenter",
  "topRight",
  "midLeft",
  "center",
  "midRight",
  "bottomLeft",
  "bottomCenter",
  "bottomRight",
]);

const VALID_FONTS = new Set<WatermarkFont>(["sans", "serif", "mono", "handwriting"]);

export function jamesWatermarkPreset(
  id = "james-signature",
  name = "James",
): WatermarkPreset {
  return {
    id,
    name,
    text: "JAMES PHOTOGRAPHY",
    position: "bottomRight",
    font: "sans",
    customFont: "MuktaMahee",
    bold: false,
    italic: false,
    sizePct: 1.4,
    scaleX: 0.75,
    scaleY: 1.1,
    letterSpacing: 1.5,
    opacity: 0.78,
    color: "white",
    shadow: true,
    marginPct: 3.0,
  };
}

export function defaultWatermarkPreset(
  id = "default-copyright",
  name = "© Copyright",
): WatermarkPreset {
  return {
    id,
    name,
    text: HAS_CULLING ? "© {year} SuperPicky" : "© {year}",
    position: "bottomRight",
    font: "sans",
    customFont: "",
    bold: false,
    italic: false,
    sizePct: 2.4,
    scaleX: 1.0,
    scaleY: 1.0,
    letterSpacing: 0.05,
    opacity: 0.78,
    color: "white",
    shadow: true,
    marginPct: 3.0,
  };
}

export function defaultWatermarkPresets(): WatermarkPreset[] {
  // 签名水印是作者自用的，看图版不带 / The signature is the author's own; the viewer leaves it out.
  return HAS_CULLING ? [jamesWatermarkPreset(), defaultWatermarkPreset()] : [defaultWatermarkPreset()];
}

function clamp(n: number, min: number, max: number, fallback: number): number {
  return typeof n === "number" && Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

function parsePreset(raw: unknown): WatermarkPreset | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  if (typeof o.id !== "string" || !o.id) return null;
  const base = defaultWatermarkPreset(o.id, typeof o.name === "string" ? o.name : "");
  return {
    ...base,
    text: typeof o.text === "string" ? o.text : base.text,
    position:
      typeof o.position === "string" && VALID_POSITIONS.has(o.position as WatermarkPosition)
        ? (o.position as WatermarkPosition)
        : base.position,
    font:
      typeof o.font === "string" && VALID_FONTS.has(o.font as WatermarkFont)
        ? (o.font as WatermarkFont)
        : base.font,
    customFont: typeof o.customFont === "string" ? o.customFont : base.customFont,
    bold: typeof o.bold === "boolean" ? o.bold : base.bold,
    italic: typeof o.italic === "boolean" ? o.italic : base.italic,
    sizePct: clamp(o.sizePct as number, 0.4, 8.0, base.sizePct),
    scaleX: clamp(o.scaleX as number, 0.6, 1.6, base.scaleX),
    scaleY: clamp(o.scaleY as number, 0.6, 1.6, base.scaleY),
    letterSpacing: clamp(o.letterSpacing as number, -0.1, 1.5, base.letterSpacing),
    opacity: clamp(o.opacity as number, 0.1, 1.0, base.opacity),
    color: o.color === "black" ? "black" : "white",
    shadow: typeof o.shadow === "boolean" ? o.shadow : base.shadow,
    marginPct: clamp(o.marginPct as number, 0.5, 12.0, base.marginPct),
  };
}

export function loadWatermarkPresets(): WatermarkPreset[] {
  if (typeof localStorage === "undefined") return defaultWatermarkPresets();
  try {
    const raw = localStorage.getItem(WM_KEY);
    if (!raw) return defaultWatermarkPresets();
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return defaultWatermarkPresets();
    const parsed = arr.map(parsePreset).filter((p): p is WatermarkPreset => p !== null);
    return parsed.length > 0 ? parsed : defaultWatermarkPresets();
  } catch {
    return defaultWatermarkPresets();
  }
}

let presets: WatermarkPreset[] = loadWatermarkPresets();
const listeners = new Set<() => void>();

function emit() {
  listeners.forEach((l) => l());
}

function persist() {
  if (typeof localStorage !== "undefined") {
    localStorage.setItem(WM_KEY, JSON.stringify(presets));
  }
}

export function reloadWatermarkPresets(): void {
  presets = loadWatermarkPresets();
  emit();
}

export function useWatermarkPresets(): WatermarkPreset[] {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => presets,
  );
}

export function newWatermarkPreset(name: string): WatermarkPreset {
  const id = `wm-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  return defaultWatermarkPreset(id, name);
}

export function saveWatermarkPreset(preset: WatermarkPreset): void {
  const idx = presets.findIndex((p) => p.id === preset.id);
  presets =
    idx >= 0
      ? [...presets.slice(0, idx), preset, ...presets.slice(idx + 1)]
      : [...presets, preset];
  persist();
  emit();
}

export function deleteWatermarkPreset(id: string): void {
  presets = presets.filter((p) => p.id !== id);
  persist();
  emit();
}

export function loadQuickExportPrefs(): QuickExportPrefs {
  if (typeof localStorage === "undefined") return DEFAULT_EXPORT_PREFS;
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return DEFAULT_EXPORT_PREFS;
    return { ...DEFAULT_EXPORT_PREFS, ...JSON.parse(raw) };
  } catch {
    return DEFAULT_EXPORT_PREFS;
  }
}

export function saveQuickExportPrefs(prefs: QuickExportPrefs): void {
  if (typeof localStorage !== "undefined") {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  }
}

/** Resolves template placeholders (`{year}`, `{camera}`, `{focal}`, `{exposure}`, `{species}`, etc.). */
export function resolveWatermarkText(
  text: string,
  ctx?: WatermarkContext | number,
): string {
  const c: WatermarkContext = typeof ctx === "number" ? { year: ctx } : (ctx ?? {});
  const year = c.year ?? new Date().getFullYear();
  const dateStr = c.taken ? c.taken.slice(0, 10).replace(/:/g, "-") : "";
  const shutter = c.exposure ? `${c.exposure}s` : "";
  const aperture = c.fNumber != null ? `f/${+c.fNumber.toFixed(1)}` : "";
  const iso = c.iso != null ? `ISO ${c.iso}` : "";
  const exposure = [shutter, aperture, iso].filter(Boolean).join(" · ");
  const focal = c.focalLength != null ? `${Math.round(c.focalLength)}mm` : "";

  const values: Record<string, string> = {
    year: String(year),
    date: dateStr,
    camera: c.camera?.trim() ?? "",
    lens: c.lens?.trim() ?? "",
    focal,
    exposure,
    shutter,
    aperture,
    iso,
    species: c.species?.trim() ?? "",
    speciesen: c.speciesEn?.trim() ?? "",
    name: c.name?.trim() ?? "",
  };

  return text
    .split(/\r?\n/)
    .map((line) =>
      line
        .replace(/\{([a-zA-Z]+)\}/g, (match, key: string) => {
          const k = key.toLowerCase();
          return Object.prototype.hasOwnProperty.call(values, k) ? values[k] : match;
        })
        // Clean dangling separators when an optional EXIF/species token was empty
        .replace(/(\s*[·|•]\s*){2,}/g, " · ")
        .replace(/^\s*[·|•]\s*|\s*[·|•]\s*$/g, "")
        .trim(),
    )
    .filter(Boolean)
    .join("\n");
}

export function watermarkFontFamily(font: WatermarkFont, customFont = ""): string {
  const base = (() => {
    switch (font) {
      case "serif":
        return '"Georgia", "Songti SC", "STSong", "SimSun", serif';
      case "mono":
        return '"SF Mono", Menlo, Consolas, "PingFang SC", monospace';
      case "handwriting":
        return '"Snell Roundhand", "Bradley Hand", "Kaiti SC", "STKaiti", "KaiTi", cursive';
      case "sans":
      default:
        return '"Poppins", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif';
    }
  })();
  const custom = customFont.trim().replace(/["';]/g, "");
  return custom ? `"${custom}", ${base}` : base;
}

export function resolveTargetLongEdge(prefs: QuickExportPrefs): number | null {
  if (prefs.sizePreset === "original") return null;
  if (prefs.sizePreset === "custom") {
    return Math.max(256, Math.min(20000, Math.round(prefs.customLongEdge || 2048)));
  }
  return Number(prefs.sizePreset);
}

function uint8ToBase64(bytes: Uint8ClampedArray): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function measureTrackedLine(
  ctx: CanvasRenderingContext2D,
  line: string,
  extraPx: number,
): number {
  const chars = Array.from(line);
  if (chars.length === 0) return 0;
  if (Math.abs(extraPx) < 0.05) return ctx.measureText(line).width;
  let total = 0;
  for (let i = 0; i < chars.length; i++) {
    total += ctx.measureText(chars[i]).width;
    if (i < chars.length - 1) total += extraPx;
  }
  return total;
}

function drawTrackedLine(
  ctx: CanvasRenderingContext2D,
  line: string,
  x: number,
  y: number,
  align: "left" | "center" | "right",
  extraPx: number,
) {
  if (Math.abs(extraPx) < 0.05) {
    ctx.textAlign = align;
    ctx.fillText(line, x, y);
    return;
  }
  const chars = Array.from(line);
  const totalW = measureTrackedLine(ctx, line, extraPx);
  let curX = align === "right" ? x - totalW : align === "center" ? x - totalW / 2 : x;
  ctx.textAlign = "left";
  for (let i = 0; i < chars.length; i++) {
    ctx.fillText(chars[i], curX, y);
    curX += ctx.measureText(chars[i]).width + extraPx;
  }
}

/**
 * Renders a text watermark preset into a tightly cropped straight-alpha RGBA stamp
 * at `baseLongEdge` px, applying custom font, horizontal/vertical scale, and letter spacing.
 */
export function renderWatermarkStamp(
  preset: WatermarkPreset,
  baseLongEdge: number,
  ctxData?: WatermarkContext,
): WatermarkStampPayload | null {
  const resolved = resolveWatermarkText(preset.text, ctxData);
  if (!resolved) return null;

  const lines = resolved.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length === 0) return null;

  const fontSize = Math.max(8, Math.round((baseLongEdge * preset.sizePct) / 100));
  const scaleX = clamp(preset.scaleX, 0.6, 1.6, 1.0);
  const scaleY = clamp(preset.scaleY, 0.6, 1.6, 1.0);
  const extraPx = fontSize * clamp(preset.letterSpacing, -0.1, 1.5, 0.05);
  const lineHeight = Math.round(fontSize * 1.28);
  const weight = preset.bold ? "700" : "500";
  const style = preset.italic ? "italic" : "normal";
  const fontCss = `${style} ${weight} ${fontSize}px ${watermarkFontFamily(preset.font, preset.customFont)}`;
  const pad = preset.shadow ? Math.max(10, Math.round(fontSize * 0.4)) : Math.max(6, Math.round(fontSize * 0.2));

  const measureCanvas = document.createElement("canvas");
  const mctx = measureCanvas.getContext("2d");
  if (!mctx) return null;
  mctx.font = fontCss;
  let maxLineW = 0;
  for (const line of lines) {
    maxLineW = Math.max(maxLineW, Math.ceil(measureTrackedLine(mctx, line, extraPx)));
  }
  if (maxLineW <= 0) return null;

  const width = Math.min(4096, Math.ceil(maxLineW * scaleX) + pad * 2);
  const height = Math.min(2048, Math.ceil(lines.length * lineHeight * scaleY) + pad * 2);

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  ctx.clearRect(0, 0, width, height);
  ctx.font = fontCss;
  ctx.textBaseline = "middle";
  ctx.globalAlpha = clamp(preset.opacity, 0.1, 1.0, 0.78);
  ctx.fillStyle = preset.color === "black" ? "#000000" : "#ffffff";

  if (preset.shadow) {
    ctx.shadowColor = preset.color === "black" ? "rgba(255,255,255,0.65)" : "rgba(0,0,0,0.72)";
    ctx.shadowBlur = Math.max(3, Math.round(fontSize * 0.18));
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = Math.max(1, Math.round(fontSize * 0.06));
  }

  const alignRight =
    preset.position === "topRight" ||
    preset.position === "midRight" ||
    preset.position === "bottomRight";
  const alignCenter =
    preset.position === "topCenter" ||
    preset.position === "center" ||
    preset.position === "bottomCenter";
  const align: "left" | "center" | "right" = alignRight ? "right" : alignCenter ? "center" : "left";

  ctx.save();
  ctx.scale(scaleX, scaleY);
  const drawX = alignRight
    ? (width - pad) / scaleX
    : alignCenter
      ? width / (2 * scaleX)
      : pad / scaleX;

  lines.forEach((line, i) => {
    const y = (pad + (lineHeight * (i + 0.5)) * scaleY) / scaleY;
    drawTrackedLine(ctx, line, drawX, y, align, extraPx);
  });
  ctx.restore();

  const imgData = ctx.getImageData(0, 0, width, height);
  return {
    width,
    height,
    baseLongEdge,
    position: preset.position,
    marginPct: preset.marginPct,
    rgbaBase64: uint8ToBase64(imgData.data),
  };
}
