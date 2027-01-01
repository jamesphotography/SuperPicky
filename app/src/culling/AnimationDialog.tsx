/**
 * 连拍动图导出：预览对齐结果、点一下改鸟眼、删帧，导出 GIF。
 * Burst animation export: preview the alignment, click to fix an eye, drop frames, write a GIF.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import clsx from "clsx";
import { Film } from "lucide-react";
import {
  captureTimes,
  fileInfo,
  previewUrl,
  reveal,
  setPreviewWanted,
  type Entry,
  type FileInfo,
  type SuperPickyRecord,
  type WatermarkPosition,
  type WatermarkStampPayload,
} from "../api";
import { errorText } from "../errorText";
import { DialogShell } from "../FileOpsDialogs";
import { useFocusPoint } from "../focus";
import { useEscape } from "../metadata/shared";
import { IS_MAC } from "../platform";
import { Button, ICON, Kbd } from "../ui";
import { shouldRetryProbe, useEngineCapabilities } from "../useEngineCapabilities";
import {
  animationOutputSize,
  clickToPhoto,
  mapFocusToCrop,
  playbackOrder,
  sortByCapture,
  viewRect,
  viewStyle,
  type Rect,
} from "../export/animation";
import { ExportFocusOverlay } from "../export/ExportFocusOverlay";
import { previewLine } from "../export/focusPreview";
import {
  loadQuickExportPrefs,
  renderWatermarkStamp,
  useWatermarkPresets,
  type WatermarkContext,
} from "../export/watermarks";

const ASPECTS = ["1:1", "4:5", "16:9"] as const;
const SIZES = [1080, 720];
const RATES = [6, 8, 12];
const FORMAT_KEY = "sp_animation_format";
type AnimFormat = "gif" | "mp4";

function loadSavedFormat(): AnimFormat {
  try {
    return window.localStorage.getItem(FORMAT_KEY) === "mp4" ? "mp4" : "gif";
  } catch {
    return "gif";
  }
}

function saveFormat(fmt: AnimFormat): void {
  try {
    window.localStorage.setItem(FORMAT_KEY, fmt);
  } catch {
    // ignore storage errors
  }
}
/** 与引擎一致的上限 / same limit as the engine. */
const MAX_FRAMES = 100;
/** 1 = 整只鸟刚好装下；与引擎默认一致 / 1 just fits the bird; same default as the engine. */
const FRAMING = 1.15;
/** 两张大图限高，缩略图条和设置不必滚动 / cap the two large views so the rest stays on screen. */
const BIG = "w-full max-w-[42vh] self-center";

interface Frame {
  status: "ok" | "no_bird" | "no_eye" | "removed" | "error";
  eye: [number, number] | null;
  rect: Rect | null;
  manual: boolean;
}
interface Analysis {
  frames: Frame[];
  usable: number;
  width: number;
  height: number;
  crop_long: number;
}

interface ButtonProps {
  generation: number;
  indices: number[];
  entries: Entry[];
  spRecords?: (SuperPickyRecord | null)[] | null;
  onOpenChange: (open: boolean) => void;
}

/**
 * 当前引擎是否具备动图能力。启动时没问到不算定论：`retryKey`（打开的文件夹）变了会再问一次。
 * Whether the engine supports burst animations. A failed query is not final: it is asked again
 * when `retryKey` (the open folder) changes.
 */
export function useAnimationAvailable(retryKey?: string | null): boolean {
  const { has, retry, probed, ready } = useEngineCapabilities(true);
  const state = useRef({ probed, ready });
  state.current = { probed, ready };
  useEffect(() => {
    if (shouldRetryProbe({ capabilities: [], ...state.current })) retry();
  }, [retryKey, retry]);
  return has("animate");
}

/** 右键菜单里的动图入口，放在快速导出旁 / Context-menu entry placed next to Quick Export. */
export function AnimationMenuItem({ onAnimation, onClose }: { onAnimation?: () => void; onClose: () => void }) {
  const { t } = useTranslation();
  if (!onAnimation) return null;
  const mod = IS_MAC ? "⌘" : "Ctrl+";
  return (
    <button
      type="button"
      onClick={() => {
        onClose();
        onAnimation();
      }}
      className="flex w-full items-center justify-between gap-3 rounded-md px-2.5 py-1.5 text-left text-sm text-text-primary hover:bg-bg-tertiary"
    >
      <span className="flex items-center gap-2">
        <Film size={ICON.sm} className="text-text-secondary" />
        <span>{t("animation.entry")}</span>
      </span>
      <Kbd>{`${mod}⇧G`}</Kbd>
    </button>
  );
}

/** 快速导出对话框里的入口；引擎不支持或少于两张时不显示 / the entry inside quick export. */
export function AnimationButton({ generation, indices, entries, spRecords, onOpenChange }: ButtonProps) {
  const { t } = useTranslation();
  const available = useAnimationAvailable();
  const [open, setOpen] = useState(false);
  if (!available || indices.length < 2) return null;
  const toggle = (next: boolean) => {
    setOpen(next);
    onOpenChange(next);
  };
  return (
    <>
      <Button variant="secondary" className="mr-auto" onClick={() => toggle(true)}>
        <Film size={ICON.sm} />
        {t("animation.entry")}
      </Button>
      {open &&
        createPortal(
          <AnimationDialog
            generation={generation}
            indices={indices}
            entries={entries}
            spRecords={spRecords}
            onClose={() => toggle(false)}
          />,
          document.body,
        )}
    </>
  );
}

/** 只露出照片里某一块的框 / a box showing one part of a photo. */
function Crop({ src, view, size, overlay, className, children }: {
  src: string;
  view: Rect;
  size: { width: number; height: number };
  /** 叠在前一张上 / stacked over its sibling. `relative` would win over `absolute`, so only one is set. */
  overlay?: boolean;
  className?: string;
  children?: React.ReactNode;
}) {
  return (
    <div
      className={clsx("overflow-hidden bg-black", overlay ? "absolute inset-0" : "relative", className)}
      style={{ aspectRatio: `${view[2] * size.width} / ${view[3] * size.height}` }}
    >
      <img src={src} alt="" draggable={false} className="absolute max-w-none" style={viewStyle(view)} />
      {children}
    </div>
  );
}

function Cross({ at, view }: { at: [number, number]; view: Rect }) {
  return (
    <span
      aria-hidden
      className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 text-lg leading-none text-danger"
      style={{ left: `${((at[0] - view[0]) / view[2]) * 100}%`, top: `${((at[1] - view[1]) / view[3]) * 100}%` }}
    >
      ＋
    </span>
  );
}

/** 将预渲染 RGBA 水印转为预览用 data URL，保证预览与成片一致 / Converts a pre-rendered RGBA stamp to a data URL for 1:1 preview. */
function stampToDataUrl(stamp: WatermarkStampPayload | null): string | null {
  if (!stamp || stamp.width <= 0 || stamp.height <= 0) return null;
  const bin = atob(stamp.rgbaBase64);
  const bytes = new Uint8ClampedArray(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const canvas = document.createElement("canvas");
  canvas.width = stamp.width;
  canvas.height = stamp.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.putImageData(new ImageData(bytes, stamp.width, stamp.height), 0, 0);
  return canvas.toDataURL("image/png");
}

/** 与 Rust `apply_watermark_rgba` / `watermark_origin` 一致的水印定位 / Watermark placement matching Rust `apply_watermark_rgba`. */
function watermarkBoxStyle(
  stamp: WatermarkStampPayload,
  outW: number,
  outH: number,
): React.CSSProperties {
  const long = Math.max(outW, outH);
  let scale = long / Math.max(1, stamp.baseLongEdge);
  const margin = Math.round(Math.min(outW, outH) * (stamp.marginPct / 100));
  const availW = Math.max(16, outW - margin * 2);
  const availH = Math.max(16, outH - margin * 2);
  if (stamp.width * scale > availW) scale = availW / stamp.width;
  if (stamp.height * scale > availH) scale = availH / stamp.height;
  const wmW = Math.max(1, Math.round(stamp.width * scale));
  const wmH = Math.max(1, Math.round(stamp.height * scale));
  const maxX = Math.max(0, outW - wmW);
  const maxY = Math.max(0, outH - wmH);
  const pos: WatermarkPosition = stamp.position;
  const ox =
    pos === "topLeft" || pos === "midLeft" || pos === "bottomLeft"
      ? Math.min(margin, maxX)
      : pos === "topCenter" || pos === "center" || pos === "bottomCenter"
        ? maxX / 2
        : Math.max(0, maxX - margin);
  const oy =
    pos === "topLeft" || pos === "topCenter" || pos === "topRight"
      ? Math.min(margin, maxY)
      : pos === "midLeft" || pos === "center" || pos === "midRight"
        ? maxY / 2
        : Math.max(0, maxY - margin);
  return {
    left: `${(ox / outW) * 100}%`,
    top: `${(oy / outH) * 100}%`,
    width: `${(wmW / outW) * 100}%`,
    height: `${(wmH / outH) * 100}%`,
  };
}

export function AnimationDialog({ generation, indices, entries, spRecords, onClose }: {
  generation: number;
  indices: number[];
  entries: Entry[];
  spRecords?: (SuperPickyRecord | null)[] | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const initialPrefs = useMemo(() => loadQuickExportPrefs(), []);
  const wmPresets = useWatermarkPresets();
  const activeWatermark = useMemo(
    () => wmPresets.find((p) => p.id === initialPrefs.watermarkId) ?? wmPresets[0] ?? null,
    [wmPresets, initialPrefs.watermarkId],
  );
  const [order, setOrder] = useState<number[] | null>(null);
  const [edits, setEdits] = useState<Record<number, [number, number]>>({});
  const [removed, setRemoved] = useState<number[]>([]);
  const [aspect, setAspect] = useState<(typeof ASPECTS)[number]>("1:1");
  const [framing, setFraming] = useState(FRAMING);
  const [framingDraft, setFramingDraft] = useState(FRAMING);
  const [longEdge, setLongEdge] = useState(SIZES[0]);
  const [fps, setFps] = useState(8);
  const mp4Available = useEngineCapabilities(true).has("animate-mp4");
  const [format, setFormat] = useState<AnimFormat>(loadSavedFormat);
  const [watermarkOn, setWatermarkOn] = useState(initialPrefs.watermarkEnabled);
  const [focusBoxOn, setFocusBoxOn] = useState(initialPrefs.focusBox);
  const [firstInfo, setFirstInfo] = useState<FileInfo | null>(null);
  const previewBoxRef = useRef<HTMLDivElement | null>(null);
  const [previewSize, setPreviewSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const [current, setCurrent] = useState(0);
  const [tick, setTick] = useState(0);
  const [result, setResult] = useState<Analysis | null>(null);
  const [busy, setBusy] = useState<"analyze" | "render" | null>("analyze");
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  useEscape(onClose);
  /** 去掉的帧沿用原取景框，缩略图不变形 / a dropped frame keeps its last crop so its thumbnail keeps its shape. */
  const lastRects = useRef<Record<number, Rect>>({});

  const tooMany = indices.length > MAX_FRAMES;

  const effectiveFormat: AnimFormat = mp4Available ? format : "gif";

  useEffect(() => {
    const unlisten = listen<{ done: number; total: number }>("animation-progress", (e) => setProgress(e.payload));
    return () => {
      void invoke("animation_cancel");
      void unlisten.then((f) => f());
    };
  }, []);

  useEffect(() => {
    void captureTimes(generation, true)
      .then((times) => sortByCapture(indices, times, (i) => entries[i]?.rel ?? ""))
      .catch(() => indices)
      // 预览服务只解码声明过的照片，须在显示前声明 / the preview server only decodes declared photos
      .then(async (sorted) => {
        await setPreviewWanted(generation, sorted).catch(() => {});
        setOrder(sorted);
      });
  }, [generation, indices, entries]);

  const request = useMemo(
    () => order && { generation, indices: order, edits, removed, aspect, framing },
    [generation, order, edits, removed, aspect, framing],
  );

  // 忙时控件全部停用，所以这里不会叠发请求 / controls are disabled while busy, so requests never overlap
  useEffect(() => {
    if (!request || tooMany) return;
    let stale = false;
    setBusy("analyze");
    setError(null);
    setSaved(null);
    invoke<Analysis>("animation_analyze", { req: request }).then(
      (r) => {
        if (stale) return;
        r.frames.forEach((f, i) => {
          if (f.rect) lastRects.current[request.indices[i]] = f.rect;
        });
        setResult(r);
        setBusy(null);
        setProgress(null);
      },
      (e) => {
        if (stale) return;
        setError(errorText(e));
        setBusy(null);
        setProgress(null);
      },
    );
    return () => {
      stale = true;
    };
  }, [request, tooMany]);

  const playing = useMemo(() => (result ? playbackOrder(result.frames) : []), [result]);
  useEffect(() => {
    const timer = window.setInterval(() => setTick((n) => n + 1), 1000 / fps);
    return () => window.clearInterval(timer);
  }, [fps]);

  // 读取第一帧元数据：水印含拍摄参数或鸟种变量时，整段统一用第一帧内容，避免逐帧闪动
  // Read first frame's EXIF: dynamic watermark tokens use the first frame across the whole clip to avoid flicker.
  const firstIdx = order?.[playing[0] ?? 0] ?? order?.[0] ?? null;
  useEffect(() => {
    if (firstIdx === null) {
      setFirstInfo(null);
      return;
    }
    let stale = false;
    void fileInfo(generation, firstIdx).then(
      (info) => {
        if (!stale) setFirstInfo(info);
      },
      () => {
        if (!stale) setFirstInfo(null);
      },
    );
    return () => {
      stale = true;
    };
  }, [generation, firstIdx]);

  const firstWatermarkCtx = useMemo<WatermarkContext>(() => {
    if (firstIdx === null) return {};
    const rel = entries[firstIdx]?.rel ?? "";
    const fileName = rel.slice(rel.lastIndexOf("/") + 1);
    const stem = fileName.includes(".") ? fileName.slice(0, fileName.lastIndexOf(".")) : fileName;
    const sp = spRecords?.[firstIdx] ?? null;
    const camera = [
      firstInfo?.make && !firstInfo.model?.startsWith(firstInfo.make.split(" ")[0])
        ? firstInfo.make.split(" ")[0]
        : null,
      firstInfo?.model,
    ]
      .filter(Boolean)
      .join(" ");
    return {
      taken: firstInfo?.taken,
      camera: camera || null,
      lens: firstInfo?.lens,
      focalLength: firstInfo?.focalLength,
      exposure: firstInfo?.exposure,
      fNumber: firstInfo?.fNumber,
      iso: firstInfo?.iso,
      species: sp?.speciesCn ?? sp?.speciesEn ?? null,
      speciesEn: sp?.speciesEn ?? null,
      name: stem,
    };
  }, [firstIdx, entries, spRecords, firstInfo]);

  const watermarkStamp = useMemo(
    () => (watermarkOn && activeWatermark ? renderWatermarkStamp(activeWatermark, longEdge, firstWatermarkCtx) : null),
    [watermarkOn, activeWatermark, longEdge, firstWatermarkCtx],
  );
  const watermarkUrl = useMemo(() => stampToDataUrl(watermarkStamp), [watermarkStamp]);

  const playingPos = playing.length ? playing[tick % playing.length] : null;
  const playingIdx = playingPos !== null && order ? order[playingPos] : null;
  const playingFocus = useFocusPoint(generation, playingIdx, focusBoxOn);

  // 跟踪预览框像素尺寸，确保对焦框线宽与成片同比例 / Track preview box size so focus line width matches export.
  useEffect(() => {
    const el = previewBoxRef.current;
    if (!el) return;
    const measure = () => setPreviewSize({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [result, aspect]);

  const firstUsableRect = playing.length > 0 && result ? result.frames[playing[0]]?.rect ?? null : null;
  const outSize = useMemo(
    () =>
      firstUsableRect && result
        ? animationOutputSize(firstUsableRect, result.width, result.height, longEdge, effectiveFormat === "mp4")
        : null,
    [firstUsableRect, result, longEdge, effectiveFormat],
  );

  const exportAnimation = () => {
    if (!request || !result) return;
    const rects: Record<number, Rect> = {};
    result.frames.forEach((f, i) => {
      if (f.rect) rects[request.indices[i]] = f.rect;
    });
    setBusy("render");
    setError(null);
    setSaved(null);
    invoke<string>("animation_render", {
      req: request,
      options: {
        longEdge,
        fps,
        format: effectiveFormat,
        watermark: watermarkStamp,
        focusBox: focusBoxOn,
        rects,
        photoSize: result.width > 0 && result.height > 0 ? [result.width, result.height] : null,
      },
    }).then(
      (path) => {
        setSaved(path);
        setBusy(null);
        setProgress(null);
      },
      (e) => {
        if (errorText(e) !== "cancelled") setError(errorText(e));
        setBusy(null);
        setProgress(null);
      },
    );
  };

  const size = result && { width: result.width, height: result.height };
  const frame = result?.frames[current];
  const idx = order?.[current];
  const view = viewRect(frame?.rect ?? null, 1.6);
  const playingRect = playingPos !== null && result ? result.frames[playingPos]?.rect ?? null : null;
  const previewFocusMapped =
    focusBoxOn && playingFocus && playingRect ? mapFocusToCrop(playingFocus, playingRect) : null;
  const previewLong = Math.max(previewSize.w, previewSize.h);
  const upscale = result && result.crop_long > 0 ? longEdge / result.crop_long : 0;
  const message = tooMany
    ? t("animation.error.too_many", { max: MAX_FRAMES })
    : error && t(`animation.error.${error}`, { max: MAX_FRAMES, defaultValue: error });
  const select = "rounded border border-white/10 bg-bg-primary px-2 py-1 text-sm";

  return (
    <DialogShell title={t("animation.title")} onClose={onClose} widthClass="max-w-5xl" expandable>
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto p-4">
        <div className="grid grid-cols-2 gap-4">
          <figure className="flex flex-col gap-1">
            <figcaption className="text-sm text-text-secondary">{t("animation.preview")}</figcaption>
            {result && size && order && playing.length > 0 && (
              <div ref={previewBoxRef} className={clsx("relative overflow-hidden", BIG)}>
                {playing.map((p) => (
                  <Crop
                    key={order[p]}
                    src={previewUrl(generation, order[p], 2048)}
                    view={result.frames[p].rect!}
                    size={size}
                    overlay={p !== playing[0]}
                    className={clsx(p !== playingPos && "opacity-0")}
                  />
                ))}
                {previewFocusMapped && previewSize.w > 0 && previewSize.h > 0 && (
                  <div className="pointer-events-none absolute inset-0">
                    <ExportFocusOverlay
                      info={previewFocusMapped}
                      width={previewSize.w}
                      height={previewSize.h}
                      line={previewLine(longEdge, previewLong)}
                      long={previewLong}
                    />
                  </div>
                )}
                {watermarkOn && watermarkStamp && watermarkUrl && outSize && (
                  <img
                    src={watermarkUrl}
                    alt=""
                    draggable={false}
                    className="pointer-events-none absolute select-none"
                    style={watermarkBoxStyle(watermarkStamp, outSize.width, outSize.height)}
                  />
                )}
              </div>
            )}
          </figure>
          <figure className="flex flex-col gap-1">
            <figcaption className="text-sm text-text-secondary">{t("animation.clickEye")}</figcaption>
            {frame && size && idx !== undefined && frame.status !== "removed" && frame.status !== "error" && (
              <button
                type="button"
                aria-label={t("animation.clickEye")}
                disabled={busy !== null}
                className={clsx("cursor-crosshair", BIG)}
                onClick={(e) => {
                  const box = e.currentTarget.getBoundingClientRect();
                  const eye = clickToPhoto(view, (e.clientX - box.left) / box.width, (e.clientY - box.top) / box.height);
                  setEdits((m) => ({ ...m, [idx]: eye }));
                }}
              >
                <Crop src={previewUrl(generation, idx, 0)} view={view} size={size}>
                  {frame.eye && <Cross at={frame.eye} view={view} />}
                </Crop>
              </button>
            )}
            {frame && idx !== undefined && (
              <div className="flex items-center gap-2 text-sm">
                <span className="truncate text-text-secondary">
                  {entries[idx]?.rel} · {t(`animation.status.${frame.manual && frame.status === "ok" ? "manual" : frame.status}`)}
                </span>
                {edits[idx] && (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy !== null}
                    onClick={() => setEdits(({ [idx]: _, ...rest }) => rest)}
                  >
                    {t("animation.resetEye")}
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={busy !== null}
                  onClick={() => setRemoved((r) => (r.includes(idx) ? r.filter((i) => i !== idx) : [...r, idx]))}
                >
                  {t(removed.includes(idx) ? "animation.restore" : "animation.remove")}
                </Button>
              </div>
            )}
          </figure>
        </div>

        {result && size && order && (
          <div className="flex shrink-0 gap-2 overflow-x-auto pb-1">
            {result.frames.map((f, i) => (
              <button
                type="button"
                key={order[i]}
                aria-label={entries[order[i]]?.rel}
                aria-pressed={i === current}
                onClick={() => setCurrent(i)}
                className={clsx(
                  "relative w-20 shrink-0 self-start rounded border-2",
                  i === current ? "border-accent" : "border-transparent",
                  f.status === "removed" && "opacity-30",
                )}
              >
                <Crop src={previewUrl(generation, order[i], 1024)} view={viewRect(f.rect ?? lastRects.current[order[i]] ?? null, 1)} size={size}>
                  {f.eye && f.rect && <Cross at={f.eye} view={f.rect} />}
                </Crop>
                {f.status !== "ok" && (
                  <span className="absolute top-0 right-0 bg-black/70 px-1 text-xs text-warning">
                    {f.status === "removed" ? "✕" : "⚠"}
                  </span>
                )}
              </button>
            ))}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-4 text-sm">
          {mp4Available ? (
            <label className="flex items-center gap-1">
              {t("animation.format")}
              <select
                className={select}
                value={effectiveFormat}
                disabled={busy !== null}
                onChange={(e) => {
                  const next = e.target.value === "mp4" ? "mp4" : "gif";
                  setFormat(next);
                  saveFormat(next);
                }}
              >
                <option value="gif">GIF</option>
                <option value="mp4">MP4</option>
              </select>
            </label>
          ) : (
            <span>GIF</span>
          )}
          <label className="flex items-center gap-1">
            {t("animation.aspect")}
            <select className={select} value={aspect} disabled={busy !== null} onChange={(e) => setAspect(e.target.value as typeof aspect)}>
              {ASPECTS.map((a) => <option key={a}>{a}</option>)}
            </select>
          </label>
          <label className="flex items-center gap-1">
            {t("animation.longEdge")}
            <select className={select} value={longEdge} onChange={(e) => setLongEdge(Number(e.target.value))}>
              {SIZES.map((s) => <option key={s} value={s}>{s}px</option>)}
            </select>
          </label>
          <label className="flex items-center gap-1">
            {t("animation.fps")}
            <select className={select} value={fps} onChange={(e) => setFps(Number(e.target.value))}>
              {RATES.map((r) => <option key={r}>{r}</option>)}
            </select>
          </label>
          <label className="flex items-center gap-2">
            {t("animation.framing")}
            <input
              type="range"
              min={0.6}
              max={2}
              step={0.05}
              value={framingDraft}
              disabled={busy !== null}
              onChange={(e) => setFramingDraft(Number(e.target.value))}
              onPointerUp={() => setFraming(framingDraft)}
              onKeyUp={() => setFraming(framingDraft)}
            />
          </label>
          <label className="flex cursor-pointer items-center gap-1.5">
            <input
              type="checkbox"
              checked={watermarkOn}
              disabled={busy !== null || !activeWatermark}
              onChange={(e) => setWatermarkOn(e.target.checked)}
            />
            {t("animation.watermark")}
          </label>
          <label className="flex cursor-pointer items-center gap-1.5">
            <input
              type="checkbox"
              checked={focusBoxOn}
              disabled={busy !== null}
              onChange={(e) => setFocusBoxOn(e.target.checked)}
            />
            {t("animation.focusBox")}
          </label>
        </div>

        {upscale > 1.5 && <p className="text-sm text-warning">{t("animation.upscaled")}</p>}
        {message && <p role="alert" className="text-sm text-danger">{message}</p>}
        {busy && !tooMany && (
          <p role="status" className="text-sm text-text-secondary">
            {t(busy === "render" ? (effectiveFormat === "mp4" ? "animation.renderingMp4" : "animation.rendering") : "animation.analyzing")}
            {progress && ` ${progress.done}/${progress.total}`}
          </p>
        )}
        {saved && (
          <p className="flex items-center gap-2 text-sm">
            <span className="truncate">{t("animation.saved", { path: saved })}</span>
            <Button size="sm" onClick={() => void reveal(saved)}>{t("animation.reveal")}</Button>
          </p>
        )}
      </div>
      <div className="flex shrink-0 justify-end gap-2 border-t border-border-color px-4 py-3">
        {busy === "render" ? (
          <Button onClick={() => void invoke("animation_cancel")}>{t("animation.cancel")}</Button>
        ) : (
          <Button variant="ghost" onClick={onClose}>{t("common.close")}</Button>
        )}
        <Button variant="primary" onClick={exportAnimation} disabled={busy !== null || (result?.usable ?? 0) < 2}>
          {t(effectiveFormat === "mp4" ? "animation.exportMp4" : "animation.export")}
        </Button>
      </div>
    </DialogShell>
  );
}
