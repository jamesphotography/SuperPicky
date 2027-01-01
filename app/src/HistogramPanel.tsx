import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Triangle } from "lucide-react";
import clsx from "clsx";
import { thumbUrl } from "./api";
import {
  CLIP_INDICATOR_MIN_PCT,
  computeHistogram,
  computeHistogramScaleMax,
  loadHistogramChannels,
  saveHistogramChannels,
  toggleHistogramChannel,
  toggleRgbChannels,
  type HistogramChannels,
  type HistogramData,
} from "./histogram";
import { ICON } from "./ui";

export type ClippingHover = "shadows" | "highlights" | null;

interface Props {
  generation: number;
  idx: number;
  rotVersion?: number;
  clippingEnabled: boolean;
  onToggleClipping: () => void;
  onHoverClipping?: (mode: ClippingHover) => void;
}

const SAMPLE_MAX_W = 256;
const SAMPLE_MAX_H = 192;
const HIST_CACHE_LIMIT = 64;
const histCache = new Map<string, HistogramData>();

function cacheGet(key: string): HistogramData | null {
  const v = histCache.get(key);
  if (!v) return null;
  histCache.delete(key);
  histCache.set(key, v);
  return v;
}

function cacheSet(key: string, data: HistogramData) {
  if (histCache.size >= HIST_CACHE_LIMIT) {
    const oldest = histCache.keys().next().value;
    if (oldest !== undefined) histCache.delete(oldest);
  }
  histCache.set(key, data);
}

function drawFilledBins(
  ctx: CanvasRenderingContext2D,
  bins: Uint32Array,
  w: number,
  h: number,
  scaleMax: number,
  fill: string,
  stroke?: string,
) {
  ctx.beginPath();
  ctx.moveTo(0, h);
  for (let i = 0; i < 256; i++) {
    const x = (i / 255) * w;
    const norm = Math.min(1, bins[i] / scaleMax);
    const y = h - norm * (h - 2);
    ctx.lineTo(x, y);
  }
  ctx.lineTo(w, h);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();

  if (stroke) {
    ctx.beginPath();
    for (let i = 0; i < 256; i++) {
      const x = (i / 255) * w;
      const norm = Math.min(1, bins[i] / scaleMax);
      const y = h - norm * (h - 2);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 1.25;
    ctx.stroke();
  }
}

export function Histogram({
  generation,
  idx,
  rotVersion = 0,
  clippingEnabled,
  onToggleClipping,
  onHoverClipping,
}: Props) {
  const { t } = useTranslation();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [data, setData] = useState<HistogramData | null>(null);
  const [channels, setChannels] = useState<HistogramChannels>(() => loadHistogramChannels());

  const updateChannels = (next: HistogramChannels) => {
    setChannels(next);
    saveHistogramChannels(next);
  };

  useEffect(() => {
    const key = `${generation}:${idx}:${rotVersion}`;
    const cached = cacheGet(key);
    if (cached) {
      setData(cached);
      return;
    }

    let live = true;
    const timer = window.setTimeout(() => {
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () => {
        if (!live || img.naturalWidth <= 0 || img.naturalHeight <= 0) return;
        const scale = Math.min(1, SAMPLE_MAX_W / img.naturalWidth, SAMPLE_MAX_H / img.naturalHeight);
        const w = Math.max(1, Math.round(img.naturalWidth * scale));
        const h = Math.max(1, Math.round(img.naturalHeight * scale));
        const off = document.createElement("canvas");
        off.width = w;
        off.height = h;
        const ctx = off.getContext("2d", { willReadFrequently: true });
        if (!ctx) return;
        ctx.drawImage(img, 0, 0, w, h);
        try {
          const pixels = ctx.getImageData(0, 0, w, h).data;
          const computed = computeHistogram(pixels);
          cacheSet(key, computed);
          if (live) setData(computed);
        } catch {
          // Canvas tainted or unavailable: ignore silently.
        }
      };
      img.src = thumbUrl(generation, idx, rotVersion);
    }, 35);

    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [generation, idx, rotVersion]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const cssW = canvas.clientWidth || 256;
    const cssH = canvas.clientHeight || 72;
    const targetW = Math.round(cssW * dpr);
    const targetH = Math.round(cssH * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, cssW, cssH);

    // Subtle 5-zone exposure dividers (Blacks / Shadows / Exposure / Highlights / Whites).
    ctx.strokeStyle = "rgba(255, 255, 255, 0.08)";
    ctx.lineWidth = 1;
    for (let i = 1; i <= 4; i++) {
      const x = Math.round((cssW * i) / 5) + 0.5;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, cssH);
      ctx.stroke();
    }

    if (data) {
      const scaleMax = computeHistogramScaleMax(data, channels);
      const anyRgb = channels.r || channels.g || channels.b;

      if (anyRgb) {
        ctx.save();
        ctx.globalCompositeOperation = "screen";
        if (channels.r) {
          drawFilledBins(ctx, data.r, cssW, cssH, scaleMax, "rgba(239, 68, 68, 0.72)");
        }
        if (channels.g) {
          drawFilledBins(ctx, data.g, cssW, cssH, scaleMax, "rgba(34, 197, 94, 0.72)");
        }
        if (channels.b) {
          drawFilledBins(ctx, data.b, cssW, cssH, scaleMax, "rgba(59, 130, 246, 0.78)");
        }
        ctx.restore();
      }

      if (channels.l) {
        drawFilledBins(
          ctx,
          data.l,
          cssW,
          cssH,
          scaleMax,
          anyRgb ? "rgba(226, 232, 240, 0.22)" : "rgba(226, 232, 240, 0.58)",
          anyRgb ? "rgba(241, 245, 249, 0.85)" : "rgba(248, 250, 252, 0.92)",
        );
      }
    }
    ctx.restore();
  }, [data, channels]);

  const hasShadowClip = Boolean(
    data &&
      (data.shadowClipPct >= CLIP_INDICATOR_MIN_PCT ||
        data.shadowChannels.r ||
        data.shadowChannels.g ||
        data.shadowChannels.b),
  );
  const hasHighlightClip = Boolean(
    data &&
      (data.highlightClipPct >= CLIP_INDICATOR_MIN_PCT ||
        data.highlightChannels.r ||
        data.highlightChannels.g ||
        data.highlightChannels.b),
  );
  const allRgbOn = channels.r && channels.g && channels.b;

  const shadowTitle = data
    ? t("histogram.shadowTip", { pct: data.shadowClipPct.toFixed(1) })
    : t("histogram.shadowTipEmpty");
  const highlightTitle = data
    ? t("histogram.highlightTip", { pct: data.highlightClipPct.toFixed(1) })
    : t("histogram.highlightTipEmpty");

  return (
    <section className="space-y-1.5 border-b border-border-color pb-3">
      <div className="flex items-center justify-between gap-1">
        <button
          type="button"
          title={shadowTitle}
          aria-label={shadowTitle}
          aria-pressed={clippingEnabled}
          onClick={onToggleClipping}
          onMouseEnter={() => onHoverClipping?.("shadows")}
          onMouseLeave={() => onHoverClipping?.(null)}
          className={clsx(
            "flex h-5 items-center gap-1 rounded px-1 text-2xs transition-colors",
            clippingEnabled
              ? "bg-info/20 text-info"
              : hasShadowClip
                ? "text-info hover:bg-surface"
                : "text-text-tertiary hover:bg-surface hover:text-text-secondary",
          )}
        >
          <Triangle size={ICON.xs} className={hasShadowClip || clippingEnabled ? "fill-current" : undefined} />
          {data && data.shadowClipPct >= CLIP_INDICATOR_MIN_PCT && (
            <span className="tabular">{data.shadowClipPct.toFixed(1)}%</span>
          )}
        </button>

        <div className="flex items-center gap-0.5 rounded bg-bg-primary p-0.5 text-2xs font-medium">
          <button
            type="button"
            title={t("histogram.toggleRgb")}
            aria-pressed={allRgbOn}
            onClick={() => updateChannels(toggleRgbChannels(channels))}
            className={clsx(
              "rounded-sm px-1.5 py-0.5 transition-colors",
              allRgbOn ? "bg-card-active text-text-primary" : "text-text-tertiary hover:text-text-primary",
            )}
          >
            RGB
          </button>
          <button
            type="button"
            title={t("histogram.toggleLuma")}
            aria-pressed={channels.l}
            onClick={() => updateChannels(toggleHistogramChannel(channels, "l"))}
            className={clsx(
              "rounded-sm px-1.5 py-0.5 transition-colors",
              channels.l ? "bg-card-active text-text-primary" : "text-text-tertiary hover:text-text-primary",
            )}
          >
            {t("histogram.lumaShort")}
          </button>
          <button
            type="button"
            title={t("histogram.toggleR")}
            aria-pressed={channels.r}
            onClick={() => updateChannels(toggleHistogramChannel(channels, "r"))}
            className={clsx(
              "rounded-sm px-1 py-0.5 transition-colors",
              channels.r ? "bg-reject/20 text-reject" : "text-text-tertiary hover:text-text-primary",
            )}
          >
            R
          </button>
          <button
            type="button"
            title={t("histogram.toggleG")}
            aria-pressed={channels.g}
            onClick={() => updateChannels(toggleHistogramChannel(channels, "g"))}
            className={clsx(
              "rounded-sm px-1 py-0.5 transition-colors",
              channels.g ? "bg-success/20 text-success" : "text-text-tertiary hover:text-text-primary",
            )}
          >
            G
          </button>
          <button
            type="button"
            title={t("histogram.toggleB")}
            aria-pressed={channels.b}
            onClick={() => updateChannels(toggleHistogramChannel(channels, "b"))}
            className={clsx(
              "rounded-sm px-1 py-0.5 transition-colors",
              channels.b ? "bg-info/20 text-info" : "text-text-tertiary hover:text-text-primary",
            )}
          >
            B
          </button>
        </div>

        <button
          type="button"
          title={highlightTitle}
          aria-label={highlightTitle}
          aria-pressed={clippingEnabled}
          onClick={onToggleClipping}
          onMouseEnter={() => onHoverClipping?.("highlights")}
          onMouseLeave={() => onHoverClipping?.(null)}
          className={clsx(
            "flex h-5 items-center gap-1 rounded px-1 text-2xs transition-colors",
            clippingEnabled
              ? "bg-reject/20 text-reject"
              : hasHighlightClip
                ? "text-reject hover:bg-surface"
                : "text-text-tertiary hover:bg-surface hover:text-text-secondary",
          )}
        >
          {data && data.highlightClipPct >= CLIP_INDICATOR_MIN_PCT && (
            <span className="tabular">{data.highlightClipPct.toFixed(1)}%</span>
          )}
          <Triangle size={ICON.xs} className={hasHighlightClip || clippingEnabled ? "fill-current" : undefined} />
        </button>
      </div>

      <div className="relative h-18 w-full overflow-hidden rounded border border-border-color bg-bg-primary">
        <canvas ref={canvasRef} className="block h-full w-full" />
      </div>
    </section>
  );
}
