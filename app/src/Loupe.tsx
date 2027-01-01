import { EditedBadge } from "./EditedBadge";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ExternalLink, Flag as FlagIcon, X } from "lucide-react";
import clsx from "clsx";
import { fileInfo, imageVersion, previewUrl, setPreviewWanted, setVisible, thumbUrl, type Entry, type FileInfo, type FocusInfo, type SuperPickyRecord } from "./api";
import { FocusOverlay } from "./FocusOverlay";
import { ClippingOverlay } from "./ClippingOverlay";
import { prefetchFocus, useFocusPoint } from "./focus";
import type { Mark } from "./marks";
import { updateSettings, useSettings, type InfoOverlayMode, type LoupeFit } from "./settings";
import { anchorCenter, applyZoom, classifyWheel, wheelFactor } from "./wheelZoom";
import { holdZoom, type HeldZoom } from "./heldZoom";
import { ANIM_MS, pictureLayerStyle, pictureTransition } from "./loupeLayer";
import { IS_WINDOWS } from "./platform";
import { shortcutKey } from "./shortcutKey";
import { ICON } from "./ui";
import { FitBirdButton, useBirdFrames, useBirdLift, type BirdRectOf, type BirdTokenOf } from "@culling";
import { birdFitScale, rectCenter } from "./birdFit";
import type { Rect } from "./birdLift";

/**
 * Single-image view (Lightroom's Loupe, E), and the pieces the compare view
 * (C) reuses: `Viewer` (one zoomable image) and `useZoom` (shared zoom state).
 *
 * Three layers stacked in one box: the grid thumbnail (usually cached, shows
 * at once), a screen-sized preview, and — at 100% — the full-size embedded
 * JPEG. Each covers the one below once it has loaded.
 *
 * Fit: click zooms to 100% keeping the clicked point under the cursor.
 * 100%: drag pans, a click without dragging goes back to fit. Z or Space
 * toggles around the current centre. Zoom and the centre (as a fraction of
 * the image) carry over when flipping, so a burst can be checked at 100%.
 * Fit, held down: a magnifier follows the pointer until the button is released.
 */

export type Zoom = "fit" | "full" | number;

/** Normalized `[0, 1]` visible slice of the image, for the bird's-eye navigator. */
export interface ViewportRect {
  x: number;
  y: number;
  w: number;
  h: number;
  canPan: boolean;
}

export const FULL_VIEWPORT: ViewportRect = Object.freeze({ x: 0, y: 0, w: 1, h: 1, canPan: false });

/** Explicit zoom steps (relative to 1:1 physical pixels): 25% .. 300%. */
export const ZOOM_STEPS = [0.25, 0.5, 1, 1.5, 2, 3] as const;

export function stepZoom(currentRatio: number, dir: 1 | -1): number {
  const eps = 0.01;
  if (dir > 0) {
    return ZOOM_STEPS.find((s) => s > currentRatio + eps) ?? ZOOM_STEPS[ZOOM_STEPS.length - 1];
  }
  for (let i = ZOOM_STEPS.length - 1; i >= 0; i--) {
    if (ZOOM_STEPS[i] < currentRatio - eps) return ZOOM_STEPS[i];
  }
  return ZOOM_STEPS[0];
}

export interface Center {
  x: number;
  y: number;
}

/** Neighbours to prefetch, nearest first; forward is the usual direction. */
const PREFETCH = [1, -1, 2, -2];
const RETRY_MS = 150;
const DRAG_THRESHOLD = 3;
/** Holding the button this long shows the magnifier instead of zooming on release. */
const LENS_HOLD_MS = 220;
/** 「适合鸟」停留这么久才读原尺寸，快速翻页时不为路过的照片解码 / Fitted to the bird, the full size waits this long, so flipping fast decodes none of the photos passed. */
const BIRD_FULL_MS = 150;
/** Magnifier diameter, CSS px. */
const LENS_SIZE = 360;
/** How long a flip waits for the sharp preview before showing the thumbnail. */
const THUMB_REVEAL_MS = 120;

/** One photo as listed before and after its folder was read (see `openPhotos` in App). */
export interface SamePhoto {
  from: { generation: number; idx: number };
  to: { generation: number; idx: number };
}
/** Longest the old picture of the {@link SamePhoto} stays while the new full-size one loads. */
const SAME_PHOTO_WAIT_MS = 5000;

interface Shown {
  key: string;
  generation: number;
  idx: number;
}

/** Centre on one axis kept so the image covers the view (or centred when it is smaller). */
function clampAxisAt(c: number, view: number, size: number, s: number) {
  const half = view / (2 * size * s);
  return half >= 0.5 ? 0.5 : Math.min(1 - half, Math.max(half, c));
}

/** Screen previews come in 512 px steps so a small window resize reuses them. */
function previewSize(box: { w: number; h: number }, dpr: number) {
  return Math.min(16384, Math.max(1024, Math.ceil((Math.max(box.w, box.h) * dpr) / 512) * 512));
}

/** Resolves once the image is decoded (or decoding failed: show it anyway). */
function decoded(img: HTMLImageElement): Promise<void> {
  return img.decode().catch(() => {});
}

/** How many immediate neighbours (+1, -1) to pre-decode into bitmaps during prefetch. */
const DECODE_WARM = 2;

/** Starts loading previews into the WebView/backend caches. Keep the result alive. */
export function warm(urls: string[]): HTMLImageElement[] {
  return urls.map((url, i) => {
    const img = new Image();
    img.decoding = "async";
    img.src = url;
    // Pre-decode the immediate next/prev frames so flipping paints in 0 ms
    // without waiting for JPEG decoding on the critical path.
    if (i < DECODE_WARM) void img.decode().catch(() => {});
    return img;
  });
}

/**
 * Zoom level (owned by the app, so it survives view switches), the centre
 * and the toggle animation; Z / Space toggle. One instance drives every pane
 * of a view, which is what keeps compare panes in sync. With `keys` false
 * (a dialog is open) the shortcuts are left to the dialog.
 */
export function useZoom(zoom: Zoom, onZoom: (z: Zoom) => void, smartCenter?: () => Center | null, onShiftZ?: () => void, keys = true) {
  const [center, setCenter] = useState<Center>({ x: 0.5, y: 0.5 });
  const [animate, setAnimate] = useState(false);
  const smartRef = useRef(smartCenter);
  smartRef.current = smartCenter;
  /** Latest effective ratio (relative to 1:1 physical pixels), reported by active Viewer. */
  const ratioRef = useRef<number>(1);
  const [effectiveRatio, setEffectiveRatio] = useState<number>(1);
  const reportRatio = useCallback((r: number) => {
    ratioRef.current = r;
    setEffectiveRatio((prev) => (Math.abs(prev - r) < 0.005 ? prev : r));
  }, []);

  const ratio = useCallback(() => ratioRef.current, []);

  const changeZoom = useCallback(
    (z: Zoom, c?: Center, opts?: { animate?: boolean }) => {
      if (opts?.animate !== false) {
        setAnimate(true);
        window.setTimeout(() => setAnimate(false), ANIM_MS + 40);
      }
      if (c) setCenter(c);
      onZoom(z);
    },
    [onZoom],
  );
  useEffect(() => {
    if (!keys) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest("input, textarea, select, [contenteditable]")) return;
      const key = shortcutKey(e);
      const mod = e.metaKey || e.ctrlKey;
      if (mod && !e.altKey) {
        if (key === "=" || key === "+") {
          e.preventDefault();
          const target = stepZoom(ratioRef.current, 1);
          changeZoom(target, zoom === "fit" ? (smartRef.current?.() ?? { x: 0.5, y: 0.5 }) : undefined);
          return;
        }
        if (key === "-" || key === "_") {
          e.preventDefault();
          const target = stepZoom(ratioRef.current, -1);
          changeZoom(target, zoom === "fit" ? (smartRef.current?.() ?? { x: 0.5, y: 0.5 }) : undefined);
          return;
        }
        if (key === "0") {
          e.preventDefault();
          changeZoom("fit");
          return;
        }
        if (key === "1") {
          e.preventDefault();
          changeZoom(1, zoom === "fit" ? (smartRef.current?.() ?? { x: 0.5, y: 0.5 }) : undefined);
          return;
        }
        return;
      }
      if (e.altKey) return;
      if (key === "z" && e.shiftKey && onShiftZ) {
        e.preventDefault();
        if (!e.repeat) onShiftZ();
        return;
      }
      if (key === "z" || key === " ") {
        e.preventDefault();
        if (zoom === "fit") {
          changeZoom("full", smartRef.current?.() ?? { x: 0.5, y: 0.5 });
        } else {
          changeZoom("fit");
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [zoom, changeZoom, onShiftZ, keys]);
  return { zoom, center, setCenter, animate, changeZoom, effectiveRatio, reportRatio, ratio };
}

export type ZoomState = ReturnType<typeof useZoom>;

interface ViewerProps {
  generation: number;
  idx: number;
  z: ZoomState;
  /** Called with the preview size used, so the caller can prefetch at it. */
  onScreenLoaded?: (idx: number, size: number) => void;
  /** Called once the full-res (`size = 0`) layer finishes loading, for lazy full-res prefetch. */
  onFullLoaded?: (idx: number) => void;
  /** Overlay (name, marks), bottom left. */
  children?: ReactNode;
  className?: string;
  samePhoto?: SamePhoto | null;
  onContext?: (idx: number, x: number, y: number) => void;
  /** Optional autofocus overlay drawn aligned to the image. */
  focus?: FocusInfo | null;
  /** Reports the cursor's normalized image coordinates while hovering (for smart Z/Space zoom). */
  onHoverImage?: (c: Center | null) => void;
  /** Whether this Viewer reports its effective zoom ratio to `z` (default true). */
  reportRatio?: boolean;
  /** Reports the normalized visible viewport rect (for the bird's-eye navigator). */
  onViewport?: (vp: ViewportRect) => void;
  /** Optional floating overlay inside the viewer (e.g. floating navigator). */
  topRight?: ReactNode;
  /** 底部文字放不下时换到第二行；对比的小格子不用 / Bottom label may take a second line; not for small compare panes. */
  wrapLabel?: boolean;
  /** Optional floating overlay at top-left (e.g. EXIF info HUD). */
  topLeft?: ReactNode;
  /** Highlight (red) clipping overlay (J). */
  clipHighlights?: boolean;
  /** Shadow (blue) clipping overlay (J). */
  clipShadows?: boolean;
  /** 某个画面只在显示上的调亮倍数（`generation-idx-version`）/ View-only brightness factor of a frame. */
  brightnessOf?: (frameKey: string) => number;
  /** 「适合鸟」时每个画面要对准的矩形；不给就是适合窗口 / The rectangle "fit" shows in each frame; without it, the whole picture. */
  birdRectOf?: BirdRectOf;
  /** 缩小到了整张画面 / Zoomed out to the whole picture. */
  onFitWindow?: () => void;
}

/** One zoomable image filling its box. */
export function Viewer({ generation, idx, z, onScreenLoaded, onFullLoaded, children, className, samePhoto, onContext, focus, onHoverImage, reportRatio = true, onViewport, topRight, topLeft, wrapLabel = false, clipHighlights = false, clipShadows = false, brightnessOf, birdRectOf, onFitWindow }: ViewerProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ w: 0, h: 0 });
  const dpr = window.devicePixelRatio || 1;
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setBox({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setBox({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);
  const wantedSize = previewSize(box, dpr);
  // Keep `size` stable during rapid window/panel resizes (Tab / macOS fullscreen animation)
  // so we never fetch 3-4 intermediate resolutions or flash while the layout animates.
  const [size, setSize] = useState(wantedSize);
  useEffect(() => {
    if (size === 0 || wantedSize === size) {
      if (wantedSize !== size) setSize(wantedSize);
      return;
    }
    const id = window.setTimeout(() => setSize(wantedSize), 140);
    return () => window.clearTimeout(id);
  }, [wantedSize, size]);
  const loaded = useCallback((i: number) => onScreenLoaded?.(i, size), [onScreenLoaded, size]);

  // Double buffering: when the image changes, the last frame that was on
  // screen stays visible underneath until the new one can paint without a
  // blank or a blurry step, so flipping never flashes the background.
  const key = `${generation}-${idx}-${imageVersion(generation, idx)}`;
  const [cur, setCur] = useState<Shown>({ key, generation, idx });
  const [held, setHeld] = useState<Shown | null>(null);
  /** Key of the frame that is (or may be) visible. */
  const [shownKey, setShownKey] = useState<string | null>(null);
  /** When the held frame started covering for newer ones. */
  const heldSince = useRef(0);
  if (cur.key !== key) {
    const leaving = shownKey === cur.key ? cur : held;
    if (leaving !== held) heldSince.current = performance.now();
    setHeld(leaving);
    setCur({ key, generation, idx });
  }
  /** 还不知道鸟在哪：先不露出来，免得整张闪一下再跳到鸟 / Hidden until its bird is found, so it never shows whole and then jumps. */
  const finding = z.zoom === "fit" && birdRectOf?.(key, idx) === undefined && birdRectOf !== undefined;
  const covering = held !== null && held.key !== key && (shownKey !== key || finding);
  if (held !== null && !covering) setHeld(null);
  // The frame underneath is this very photo, zoomed in: a screen-sized picture would blur it for a moment.
  const waitFull =
    covering && z.zoom !== "fit" && !!samePhoto &&
    held.generation === samePhoto.from.generation && held.idx === samePhoto.from.idx &&
    generation === samePhoto.to.generation && idx === samePhoto.to.idx;
  const waitFullRef = useRef(waitFull);
  waitFullRef.current = waitFull;
  const revealTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(revealTimer.current), [key]);
  const onPaintable = useCallback(
    (level: "thumb" | "screen" | "full") => {
      if (waitFullRef.current && level !== "full") {
        window.clearTimeout(revealTimer.current);
        revealTimer.current = window.setTimeout(() => setShownKey(key), SAME_PHOTO_WAIT_MS);
        return;
      }
      if (level !== "thumb") {
        setShownKey(key);
        return;
      }
      // Only the thumbnail so far: wait briefly for the sharp preview (usually
      // prefetched), but while a key is held down the thumbnails must show.
      const wait = THUMB_REVEAL_MS - (performance.now() - heldSince.current);
      if (wait <= 0) setShownKey(key);
      else {
        window.clearTimeout(revealTimer.current);
        revealTimer.current = window.setTimeout(() => setShownKey(key), wait);
      }
    },
    [key],
  );
  const noop = useCallback(() => {}, []);
  return (
    <div
      ref={ref}
      className={clsx("relative h-full w-full overflow-hidden bg-bg-primary select-none", className)}
      onContextMenu={
        onContext
          ? (e) => {
              e.preventDefault();
              onContext(idx, e.clientX, e.clientY);
            }
          : undefined
      }
    >
      {box.w > 0 &&
        (covering && held ? [held, cur] : [cur]).map((f) => {
          const live = f.key === key;
          // Keyed siblings in one list, so the outgoing frame keeps its loaded
          // images when it moves from "current" to "held".
          return (
            <div key={f.key} className={clsx("absolute inset-0", live && (covering || finding) && "opacity-0")}>
              <Frame
                generation={f.generation}
                idx={f.idx}
                size={size}
                box={box}
                dpr={dpr}
                zoom={z.zoom}
                center={z.center}
                animate={live && z.animate}
                onCenter={live ? z.setCenter : noop}
                onZoom={live ? z.changeZoom : noop}
                onScreenLoaded={live ? loaded : noop}
                onFullLoaded={live ? onFullLoaded : undefined}
                onPaintable={live ? onPaintable : undefined}
                focus={live ? focus : null}
                clipHighlights={live && clipHighlights}
                clipShadows={live && clipShadows}
                brightness={brightnessOf?.(f.key)}
                birdRect={birdRectOf?.(f.key, f.idx)}
                onFitWindow={live ? onFitWindow : undefined}
                onHoverImage={live ? onHoverImage : undefined}
                onRatio={live && reportRatio ? z.reportRatio : undefined}
                onViewport={live && reportRatio ? onViewport : undefined}
              />
            </div>
          );
        })}
      {topLeft}
      {topRight}
      {children && (
        <div className={clsx("tabular pointer-events-none absolute bottom-2.5 left-2.5 flex max-w-[calc(100%-1.25rem)] items-center gap-x-2 gap-y-1 whitespace-nowrap rounded-md bg-black/55 px-2.5 py-1 text-xs text-white/90", wrapLabel && "flex-wrap")}>
          {children}
        </div>
      )}
    </div>
  );
}

/** Stars, label, flag for a viewer overlay. */
export function MarkBadges({ mark }: { mark: Mark }) {
  return (
    <>
      {mark.rating > 0 && <span className="text-star">{"★".repeat(mark.rating)}</span>}
      {mark.label && <span className={`label-dot label-${mark.label}`} />}
      {mark.flag === "pick" && <FlagIcon size={ICON.sm} className="fill-pick text-pick" />}
      {mark.flag === "reject" && <X size={ICON.sm} strokeWidth={2.5} className="text-reject" />}
    </>
  );
}

/** Quick Fit / 50% / 1:1 zoom switcher + live % badge for the viewer overlay. */
export function ZoomControls({ z, smartCenter, fit = "window", onFit }: {
  z: ZoomState;
  smartCenter?: () => Center | null;
  fit?: LoupeFit;
  /** 给了才有「适合鸟」/ Offers "fit bird" when given. */
  onFit?: (fit: LoupeFit) => void;
}) {
  const { t } = useTranslation();
  const pick = (target: Zoom) => {
    if (target === "fit") {
      z.changeZoom("fit");
    } else {
      z.changeZoom(target, z.zoom === "fit" ? (smartCenter?.() ?? { x: 0.5, y: 0.5 }) : undefined);
    }
  };
  const pct = Math.round(z.effectiveRatio * 100);
  const isFit = z.zoom === "fit";
  const is50 = z.zoom === 0.5;
  const is100 = z.zoom === 1 || (z.zoom === "full" && Math.abs(z.effectiveRatio - 1) < 0.02);
  const showCustomPct = !isFit && !is50 && !is100;
  const btnCls = (active: boolean) =>
    clsx(
      "whitespace-nowrap rounded px-1.5 py-0.5 text-xs leading-none transition-colors",
      active ? "bg-white/25 font-semibold text-white" : "text-white/60 hover:bg-white/10 hover:text-white",
    );
  return (
    <span
      className="pointer-events-auto inline-flex shrink-0 items-center gap-0.5 rounded bg-white/10 p-0.5"
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        className={btnCls(isFit && fit === "window")}
        onClick={() => {
          onFit?.("window");
          pick("fit");
        }}
      >
        {t("loupe.fit")}
      </button>
      {onFit && (
        <FitBirdButton
          className={btnCls(isFit && fit === "bird")}
          onClick={() => {
            onFit("bird");
            pick("fit");
          }}
        />
      )}
      <button type="button" className={btnCls(is50)} onClick={() => pick(0.5)}>
        50%
      </button>
      <button type="button" className={btnCls(is100)} onClick={() => pick(1)}>
        1:1
      </button>
      {showCustomPct && <span className="px-1 text-xs font-semibold text-white">{pct}%</span>}
    </span>
  );
}

export function fileName(entry: Entry) {
  return entry.rel.slice(entry.rel.lastIndexOf("/") + 1);
}

interface Props {
  generation: number;
  entries: Entry[];
  /** Entry indices in view order (the filtered list). */
  items: number[];
  pos: number;
  mark: Mark;
  zoom: Zoom;
  onZoom: (z: Zoom) => void;
  /** Report the thumbnail range ourselves (the filmstrip does it when shown). */
  ownsThumbRange: boolean;
  /** The screen preview of `idx` is on screen (bench timing). */
  onShown?: (idx: number, generation: number) => void;
  samePhoto?: SamePhoto | null;
  onContext?: (idx: number, x: number, y: number) => void;
  showFocusPoint: boolean;
  clipHighlights?: boolean;
  clipShadows?: boolean;
  /** Bumped when an entry is rotated so Frame and focus point reload. */
  rotVersion?: number;
  /** Opens a video entry with the OS default player. */
  onOpenVideo?: (idx: number) => void;
  /** Exposes `setCenter` so an external Navigator can pan this viewer directly. */
  panRef?: React.MutableRefObject<((c: Center) => void) | null>;
  /** Exposes `changeZoom` so an external Navigator can jump zoom presets. */
  zoomRef?: React.MutableRefObject<((z: Zoom, c?: Center) => void) | null>;
  onViewport?: (vp: ViewportRect) => void;
  floatingNav?: ReactNode;
  /** Top-left EXIF info HUD mode (cycled with I). */
  infoOverlay?: InfoOverlayMode;
  /** Optional SuperPicky record for the current photo (shown in info HUD when present). */
  sp?: SuperPickyRecord | null;
  /** 记录里的鸟框标识；文件夹没选过鸟时不给 / The record's bird box token; not given for folders without culling results. */
  birdTokenOf?: BirdTokenOf;
  /** 幻灯片总是整张、原亮度 / Slideshows show the whole picture as it is. */
  slideshow?: boolean;
  /** 代替「第 x / y 张」，说明在哪组连拍或选中的照片里 / Shown instead of "x of y": where in a burst or a selection this is. */
  position?: string;
  /** 有对话框时 L 键不起作用 / The L key does nothing under a dialog. */
  dialogOpen?: boolean;
}

const NO_TOKEN: BirdTokenOf = () => null;

const hudInfoCache = new Map<string, FileInfo>();
const HUD_CACHE_MAX = 64;

function formatHudBytes(bytes: number | null | undefined): string | null {
  if (bytes == null || !Number.isFinite(bytes) || bytes <= 0) return null;
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

function formatHudEv(ev: number | null | undefined): string | null {
  if (ev == null || !Number.isFinite(ev)) return null;
  const r = Math.round(ev * 10) / 10;
  if (r === 0) return null;
  return `${r > 0 ? "+" : ""}${r.toFixed(1)} EV`;
}

function LoupeInfoHud({
  generation,
  idx,
  entry,
  mode,
  sp,
}: {
  generation: number;
  idx: number;
  entry: Entry;
  mode: Exclude<InfoOverlayMode, "off">;
  sp?: SuperPickyRecord | null;
}) {
  const { t, i18n } = useTranslation();
  const key = `${generation}-${idx}`;
  const [info, setInfo] = useState<FileInfo | null>(() => hudInfoCache.get(key) ?? null);

  useEffect(() => {
    const cached = hudInfoCache.get(key);
    if (cached) {
      setInfo(cached);
      return;
    }
    let live = true;
    const timer = window.setTimeout(() => {
      void fileInfo(generation, idx)
        .then((res) => {
          if (hudInfoCache.size >= HUD_CACHE_MAX) {
            const first = hudInfoCache.keys().next().value;
            if (first !== undefined) hudInfoCache.delete(first);
          }
          hudInfoCache.set(key, res);
          if (live) setInfo(res);
        })
        .catch(() => {});
    }, 40);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [generation, idx, key]);

  const name = fileName(entry);
  const sizeText = formatHudBytes(info?.fileSize ?? entry.size);
  const formatText = [entry.ext, ...entry.sidecars].map((e) => e.toUpperCase()).join(" + ");
  const dimsText =
    info?.width && info?.height
      ? `${info.width}×${info.height} (${((info.width * info.height) / 1_000_000).toFixed(1)} MP)`
      : null;

  const evText = formatHudEv(info?.exposureBias);
  const focalText = info?.focalLength
    ? (() => {
        const fl = Math.round(info.focalLength);
        return info.focal35mm && info.focal35mm !== fl
          ? `${fl} mm (${t("info.eq35", { mm: info.focal35mm })})`
          : `${fl} mm`;
      })()
    : null;

  const expParts = [
    info?.exposure && `${info.exposure} s`,
    info?.fNumber && `f/${+info.fNumber.toFixed(1)}`,
    info?.iso && `ISO ${info.iso}`,
    evText,
  ].filter(Boolean);

  const camera = [
    info?.make && !info.model?.startsWith(info.make.split(" ")[0]) ? info.make.split(" ")[0] : null,
    info?.model,
  ]
    .filter(Boolean)
    .join(" ");

  const species = sp
    ? (i18n.language === "en" ? sp.speciesEn || sp.speciesCn : sp.speciesCn || sp.speciesEn)
    : null;

  const expProgramMap: Record<number, string> = {
    1: t("info.expProg.manual"),
    2: t("info.expProg.program"),
    3: t("info.expProg.aperture"),
    4: t("info.expProg.shutter"),
    5: t("info.expProg.creative"),
    6: t("info.expProg.action"),
    7: t("info.expProg.portrait"),
    8: t("info.expProg.landscape"),
  };
  const meteringMap: Record<number, string> = {
    1: t("info.metering.average"),
    2: t("info.metering.center"),
    3: t("info.metering.spot"),
    4: t("info.metering.multiSpot"),
    5: t("info.metering.pattern"),
    6: t("info.metering.partial"),
  };
  const modeText = [
    info?.exposureProgram != null ? expProgramMap[info.exposureProgram] : null,
    info?.meteringMode != null ? meteringMap[info.meteringMode] : null,
  ]
    .filter(Boolean)
    .join(" · ");

  const dot = <span className="text-white/35">·</span>;

  return (
    <div className="tabular pointer-events-none absolute top-3 left-3 z-10 flex max-w-[calc(100%-1.5rem)] flex-col gap-1 rounded-lg bg-black/65 px-3.5 py-2 text-base leading-snug text-white/95 backdrop-blur-sm">
      {mode === "compact" ? (
        <div className="flex items-center gap-2 whitespace-nowrap truncate">
          <span className="font-semibold text-white">{name}</span>
          {expParts.length > 0 && (
            <>
              {dot}
              <span>{expParts.join(" · ")}</span>
            </>
          )}
          {focalText && (
            <>
              {dot}
              <span className="text-white/85">{focalText}</span>
            </>
          )}
          {dimsText && (
            <>
              {dot}
              <span className="text-white/75">{dimsText}</span>
            </>
          )}
          {sizeText && (
            <>
              {dot}
              <span className="text-white/75">{sizeText}</span>
            </>
          )}
          {species && (
            <>
              {dot}
              <span className="font-medium text-star">{species}</span>
            </>
          )}
        </div>
      ) : (
        <>
          <div className="flex items-center gap-2 whitespace-nowrap truncate">
            <span className="font-semibold text-white">{name}</span>
            {dimsText && (
              <>
                {dot}
                <span className="text-white/85">{dimsText}</span>
              </>
            )}
            {sizeText && (
              <>
                {dot}
                <span className="text-white/85">{sizeText}</span>
              </>
            )}
            {dot}
            <span className="text-white/65">{formatText}</span>
            {info?.taken && (
              <>
                {dot}
                <span className="text-white/75">{info.taken}</span>
              </>
            )}
          </div>
          <div className="flex items-center gap-2 whitespace-nowrap truncate text-sm text-white/85">
            {camera && <span className="text-white/90">{camera}</span>}
            {info?.lens && (
              <>
                {camera && dot}
                <span>{info.lens}</span>
              </>
            )}
            {focalText && (
              <>
                {(camera || info?.lens) && dot}
                <span className="text-white">{focalText}</span>
              </>
            )}
            {expParts.length > 0 && (
              <>
                {(camera || info?.lens || focalText) && dot}
                <span className="text-white">{expParts.join(" · ")}</span>
              </>
            )}
            {modeText && (
              <>
                {dot}
                <span className="text-white/70">{modeText}</span>
              </>
            )}
            {species && (
              <>
                {dot}
                <span className="font-medium text-star">
                  {species}
                  {sp?.isFlying ? ` · ${t("sp.flying")}` : ""}
                </span>
              </>
            )}
          </div>
        </>
      )}
    </div>
  );
}

export function Loupe({ generation, entries, items, pos, mark, zoom, onZoom, ownsThumbRange, onShown, samePhoto, onContext, showFocusPoint, clipHighlights = false, clipShadows = false, rotVersion = 0, onOpenVideo, panRef, zoomRef, onViewport, floatingNav, infoOverlay = "off", sp = null, birdTokenOf, slideshow = false, position, dialogOpen = false }: Props) {
  const { t } = useTranslation();
  const idx = pos >= 0 ? items[pos] : null;
  const isVideo = idx !== null && !!entries[idx]?.isVideo;
  const focus = useFocusPoint(generation, isVideo ? null : idx, showFocusPoint && !isVideo, rotVersion);
  const { loupeFit, birdLiftAuto } = useSettings();
  const near = [items[pos + 1], items[pos - 1], items[pos + 2]].filter((i): i is number => i !== undefined && !entries[i]?.isVideo);
  const photo = isVideo ? null : idx;
  const fitsBird = !!birdTokenOf && !slideshow && loupeFit === "bird";
  const tokenOf = birdTokenOf ?? NO_TOKEN;
  const birdRectOf = useBirdFrames(generation, photo === null ? [] : [photo, ...near], tokenOf, fitsBird);
  const birdRect = photo !== null && fitsBird && zoom === "fit" ? birdRectOf(`${generation}-${photo}-${imageVersion(generation, photo)}`, photo) : null;
  const birdRectRef = useRef(birdRect);
  birdRectRef.current = birdRect;
  const lift = useBirdLift(generation, photo, near, tokenOf, {
    enabled: !slideshow && !dialogOpen,
    auto: fitsBird && zoom === "fit" && birdLiftAuto,
  });
  const setFit = useCallback((fit: LoupeFit) => updateSettings({ loupeFit: fit }), []);
  const fitWindow = useCallback(() => setFit("window"), [setFit]);
  const shiftZ = useRef(() => {});
  const onShiftZ = useCallback(() => shiftZ.current(), []);
  const hoverRef = useRef<Center | null>(null);
  const focusRef = useRef<FocusInfo | null>(null);
  focusRef.current = focus;
  const smartCenter = () => {
    const f = focusRef.current;
    if (f) return { x: f.x, y: f.y };
    return hoverRef.current ?? (birdRectRef.current ? rectCenter(birdRectRef.current) : { x: 0.5, y: 0.5 });
  };
  const z = useZoom(zoom, onZoom, smartCenter, birdTokenOf ? onShiftZ : undefined, !dialogOpen);
  shiftZ.current = () => {
    setFit(zoom === "fit" && loupeFit === "bird" ? "window" : "bird");
    z.changeZoom("fit");
  };
  useEffect(() => {
    if (panRef) {
      panRef.current = (c) => {
        // Fitted to the bird: moving away from it is ordinary zoom at the same size.
        if (birdRectRef.current) z.changeZoom(z.ratio(), c, { animate: false });
        else z.setCenter(c);
      };
    }
    if (zoomRef) zoomRef.current = (nz, c) => z.changeZoom(nz, c);
    return () => {
      if (panRef) panRef.current = null;
      if (zoomRef) zoomRef.current = null;
    };
  }, [panRef, zoomRef, z.setCenter, z.changeZoom, z.ratio]);

  // Tell the preview pool what we want (the filmstrip keeps the thumbnail
  // pool's range, neighbours included), then warm the neighbours.
  const prefetched = useRef<HTMLImageElement[]>([]);
  const prefetchedFull = useRef<HTMLImageElement[]>([]);
  const prevPosRef = useRef<number>(pos);
  const dirRef = useRef<1 | -1>(1);
  if (pos !== prevPosRef.current) {
    dirRef.current = pos < prevPosRef.current ? -1 : 1;
    prevPosRef.current = pos;
  }
  useEffect(() => {
    if (idx === null) return;
    const near = PREFETCH.map((d) => items[pos + d]).filter((i): i is number => i !== undefined);
    const all = [idx, ...near];
    const photoWanted = all.filter((i) => !entries[i]?.isVideo);
    if (photoWanted.length > 0) void setPreviewWanted(generation, photoWanted);
    if (ownsThumbRange) void setVisible(generation, Math.min(...all), Math.max(...all));
    if (showFocusPoint) prefetchFocus(generation, near.filter((i) => !entries[i]?.isVideo).slice(0, 2));
  }, [generation, entries, items, pos, idx, ownsThumbRange, showFocusPoint]);

  const onScreenLoaded = useCallback(
    (shown: number, size: number) => {
      onShown?.(shown, generation);
      if (shown !== idx) return;
      // Prefetch screen previews of neighbours after the current image is on screen.
      prefetched.current = warm(
        PREFETCH.map((d) => items[pos + d])
          .filter((i): i is number => i !== undefined && !entries[i]?.isVideo)
          .map((i) => previewUrl(generation, i, size)),
      );
    },
    [generation, entries, items, pos, idx, onShown],
  );

  const onFullLoaded = useCallback(
    (shown: number) => {
      if (shown !== idx || (zoom === "fit" && !fitsBird)) return;
      // Only warm the next photo's full-res layer (in the current navigation direction)
      // AFTER the current photo's full-res is displayed.
      const next = items[pos + dirRef.current];
      prefetchedFull.current = next !== undefined && !entries[next]?.isVideo ? warm([previewUrl(generation, next, 0)]) : [];
    },
    [generation, entries, items, pos, idx, zoom, fitsBird],
  );

  if (idx === null) {
    return <div className="flex h-full items-center justify-center text-sm text-text-tertiary">{t("info.none")}</div>;
  }
  if (isVideo) {
    return (
      <div
        className="relative flex h-full w-full flex-col items-center justify-center gap-4 bg-bg-primary select-none"
        onContextMenu={
          onContext
            ? (e) => {
                e.preventDefault();
                onContext(idx, e.clientX, e.clientY);
              }
            : undefined
        }
      >
        <img
          src={thumbUrl(generation, idx, 0)}
          alt=""
          draggable={false}
          className="max-h-[45%] max-w-[60%] rounded-lg shadow-lg"
        />
        <div className="flex flex-col items-center gap-2">
          <span className="text-sm font-medium text-text-primary">{fileName(entries[idx])}</span>
          {onOpenVideo && (
            <button
              type="button"
              onClick={() => onOpenVideo(idx)}
              className="inline-flex items-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-xs font-medium text-bg-primary transition-opacity hover:opacity-90"
            >
              <ExternalLink size={ICON.sm} />
              <span>{t("video.openExternal")}</span>
            </button>
          )}
        </div>
        <div className="tabular pointer-events-none absolute bottom-2.5 left-2.5 flex items-center gap-2 rounded-md bg-black/55 px-2.5 py-1 text-xs text-white/90">
          <span className="min-w-0 truncate">{fileName(entries[idx])}</span>
          <span className="shrink-0 whitespace-nowrap text-white/50">{position ?? t("status.position", { pos: pos + 1, total: items.length })}</span>
        </div>
      </div>
    );
  }
  return (
    <Viewer
      generation={generation}
      idx={idx}
      z={z}
      onScreenLoaded={onScreenLoaded}
      onFullLoaded={onFullLoaded}
      samePhoto={samePhoto}
      onContext={onContext}
      focus={showFocusPoint ? focus : null}
      clipHighlights={clipHighlights}
      clipShadows={clipShadows}
      brightnessOf={lift.factorOf}
      birdRectOf={fitsBird ? birdRectOf : undefined}
      onFitWindow={fitWindow}
      onHoverImage={(c) => {
        hoverRef.current = c;
      }}
      onViewport={onViewport}
      topLeft={
        infoOverlay !== "off" ? (
          <LoupeInfoHud
            generation={generation}
            idx={idx}
            entry={entries[idx]}
            mode={infoOverlay}
            sp={sp}
          />
        ) : null
      }
      topRight={floatingNav}
      wrapLabel
    >
      <span className="min-w-0 truncate">{fileName(entries[idx])}</span>
      <EditedBadge entries={entries} idx={idx} className="bg-success/30 text-success" />
      {entries[idx].hasDop && (
        <span className="rounded bg-info/30 px-1 py-px text-2xs font-semibold leading-tight text-info">
          DOP
        </span>
      )}
      <span className="shrink-0 whitespace-nowrap text-white/50">{position ?? t("status.position", { pos: pos + 1, total: items.length })}</span>
      <ZoomControls
        z={z}
        smartCenter={smartCenter}
        fit={fitsBird ? "bird" : "window"}
        onFit={birdTokenOf ? setFit : undefined}
      />
      <MarkBadges mark={mark} />
      {lift.note && <span className="font-medium text-star">{lift.note}</span>}
    </Viewer>
  );
}

interface FrameProps {
  generation: number;
  idx: number;
  size: number;
  box: { w: number; h: number };
  dpr: number;
  zoom: Zoom;
  center: Center;
  animate: boolean;
  onCenter: (c: Center) => void;
  onZoom: (z: Zoom, c?: Center, opts?: { animate?: boolean }) => void;
  onScreenLoaded: (idx: number) => void;
  onFullLoaded?: (idx: number) => void;
  /** The thumbnail, then the screen preview (when zoomed also the full size), is decoded and can paint. */
  onPaintable?: (level: "thumb" | "screen" | "full") => void;
  focus?: FocusInfo | null;
  clipHighlights?: boolean;
  clipShadows?: boolean;
  brightness?: number;
  birdRect?: Rect | null;
  onFitWindow?: () => void;
  onHoverImage?: (c: Center | null) => void;
  onRatio?: (r: number) => void;
  onViewport?: (vp: ViewportRect) => void;
}

/** One image; remounted per entry so load state never leaks between frames. */
function Frame({ generation, idx, size, box, dpr, zoom, center, animate, onCenter, onZoom, onScreenLoaded, onFullLoaded, onPaintable, focus, clipHighlights = false, clipShadows = false, brightness = 1, birdRect = null, onFitWindow, onHoverImage, onRatio, onViewport }: FrameProps) {
  const { t } = useTranslation();
  /** 「适合」对准鸟时用的矩形 / The rectangle in view when "fit" means the bird. */
  const fitted = zoom === "fit" ? birdRect : null;
  /** Bigger than the whole picture, so the full-size layer is worth loading. */
  const close = zoom !== "fit" || !!fitted;
  const [rested, setRested] = useState(false);
  useEffect(() => {
    const id = window.setTimeout(() => setRested(true), BIRD_FULL_MS);
    return () => window.clearTimeout(id);
  }, []);
  const wantFull = zoom !== "fit" || (!!fitted && rested);
  /** Full-resolution size (upright), from the file header. */
  const [full, setFull] = useState<{ w: number; h: number } | null>(null);
  /** Upright size of whatever layer loaded first, until `full` is known. */
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const [screenOk, setScreenOk] = useState(false);
  /** Last decoded screen preview URL kept painted underneath while a larger `size` loads (prevents Tab/F flash). */
  const [settledScreenUrl, setSettledScreenUrl] = useState<string | null>(null);
  const [fullOk, setFullOk] = useState(false);
  const [showHdHint, setShowHdHint] = useState(false);
  const [attempt, setAttempt] = useState({ screen: 0, full: 0 });
  const timers = useRef<number[]>([]);
  useEffect(() => () => timers.current.forEach((t) => window.clearTimeout(t)), []);

  useEffect(() => {
    if (!close || fullOk) {
      setShowHdHint(false);
      return;
    }
    const id = window.setTimeout(() => setShowHdHint(true), 250);
    return () => window.clearTimeout(id);
  }, [close, fullOk]);

  useEffect(() => {
    let live = true;
    void fileInfo(generation, idx)
      .then((i) => {
        if (!live || !i.width || !i.height) return;
        const swap = (i.orientation ?? 1) >= 5;
        setFull(swap ? { w: i.height, h: i.width } : { w: i.width, h: i.height });
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [generation, idx]);

  const retry = (layer: "screen" | "full") => {
    timers.current.push(window.setTimeout(() => setAttempt((a) => ({ ...a, [layer]: a[layer] + 1 })), RETRY_MS));
  };
  const noteNatural = (img: HTMLImageElement) => {
    if (!natural && img.naturalWidth > 0) setNatural({ w: img.naturalWidth, h: img.naturalHeight });
  };

  // When the full image arrives its own size wins (Fujifilm/OM previews are
  // smaller than the sensor, and that is what 100% shows for now).
  const dims = full ?? natural;
  const drag = useRef<{ x: number; y: number; c: Center; moved: boolean; id: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  /** Pointer position (in the view) while the magnifier shows. */
  const [lens, setLens] = useState<{ x: number; y: number } | null>(null);
  const lensTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(lensTimer.current), []);
  const root = useRef<HTMLDivElement>(null);
  /** Latest wheel handler (sees this render's geometry); the listener is attached once. */
  const onWheel = useRef<(e: WheelEvent) => void>(() => {});
  /** Zoom by a factor around a client point (shared by wheel and WebKit pinch gestures). */
  const zoomBy = useRef<(factor: number, clientX: number, clientY: number) => void>(() => {});
  const hasDims = dims !== null;
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    // WebKit (the macOS WebView) reports a trackpad pinch as gesture events
    // carrying a cumulative `scale`; Chromium sends ctrlKey wheel events instead.
    let gestureScale: number | null = null;
    const wheel = (e: WheelEvent) => {
      if (e.ctrlKey && gestureScale !== null) {
        e.preventDefault(); // the gesture events already zoom
        return;
      }
      onWheel.current(e);
    };
    type Gesture = Event & { scale: number; clientX: number; clientY: number };
    const start = (e: Event) => {
      e.preventDefault();
      gestureScale = 1;
    };
    const change = (e: Event) => {
      e.preventDefault();
      const g = e as Gesture;
      if (gestureScale === null || !(g.scale > 0)) return;
      const factor = g.scale / gestureScale;
      gestureScale = g.scale;
      zoomBy.current(factor, g.clientX, g.clientY);
    };
    const end = (e: Event) => {
      e.preventDefault();
      gestureScale = null;
    };
    // Non-passive so the page itself never scrolls or zooms under the viewer.
    el.addEventListener("wheel", wheel, { passive: false });
    el.addEventListener("gesturestart", start, { passive: false });
    el.addEventListener("gesturechange", change, { passive: false });
    el.addEventListener("gestureend", end, { passive: false });
    return () => {
      el.removeEventListener("wheel", wheel);
      el.removeEventListener("gesturestart", start);
      el.removeEventListener("gesturechange", change);
      el.removeEventListener("gestureend", end);
    };
  }, [hasDims]);
  const lastTrackpad = useRef(-Infinity);
  /** Ratio and centre after the last wheel event, ahead of React's re-render. */
  const live = useRef<{ ratio: number; c: Center } | null>(null);

  const oneToOneScale = 1 / dpr;
  /** 缩放时定下的比例，窗口变化不影响它 / The ratio settled when zooming; resizing the window leaves it alone. */
  const held = useRef<HeldZoom | null>(null);
  /** 照片的显示比例（CSS 像素 / 图片像素），画面、百分比、导航器共用 / CSS px per image px, shared by the picture, its percentage and the navigator. */
  const scale = (() => {
    if (!dims) return null;
    const fitScale = Math.min(box.w / dims.w, box.h / dims.h);
    held.current = holdZoom(held.current, { zoom, image: dims, dpr, fitRatio: fitScale / oneToOneScale });
    if (fitted) return birdFitScale(fitted, dims, box, oneToOneScale);
    return held.current ? held.current.ratio * oneToOneScale : fitScale;
  })();
  const computedRatio = scale === null ? null : scale / oneToOneScale;
  useEffect(() => {
    if (computedRatio !== null) onRatio?.(computedRatio);
  }, [onRatio, computedRatio]);

  const computedViewport: ViewportRect | null = (() => {
    if (!dims || scale === null || box.w <= 0 || box.h <= 0) return null;
    const sc = scale;
    const canP = dims.w * sc > box.w + 1 || dims.h * sc > box.h + 1;
    if (!canP) return FULL_VIEWPORT;
    const vw = Math.min(1, box.w / (dims.w * sc));
    const vh = Math.min(1, box.h / (dims.h * sc));
    const cax = (c: number, view: number, sz: number) => {
      const half = view / (2 * sz * sc);
      return half >= 0.5 ? 0.5 : Math.min(1 - half, Math.max(half, c));
    };
    const at = fitted ? rectCenter(fitted) : center;
    const cx0 = cax(at.x, box.w, dims.w);
    const cy0 = cax(at.y, box.h, dims.h);
    return {
      x: Math.max(0, Math.min(1 - vw, cx0 - vw / 2)),
      y: Math.max(0, Math.min(1 - vh, cy0 - vh / 2)),
      w: vw,
      h: vh,
      canPan: true,
    };
  })();
  useEffect(() => {
    if (computedViewport) onViewport?.(computedViewport);
  }, [
    onViewport,
    computedViewport?.x,
    computedViewport?.y,
    computedViewport?.w,
    computedViewport?.h,
    computedViewport?.canPan,
  ]);

  if (!dims || scale === null) {
    // Nothing known yet: load the thumbnail invisibly to learn the aspect.
    return (
      <img
        src={thumbUrl(generation, idx, 0)}
        alt=""
        className="invisible absolute"
        onLoad={(e) => noteNatural(e.currentTarget)}
      />
    );
  }

  const { w: W, h: H } = dims;
  const fitScale = Math.min(box.w / W, box.h / H);
  // Never shrink when pressing Z on small images / small drone DNG embedded previews.
  const smartFullScale = Math.max(oneToOneScale, fitScale * 2);
  const s = scale;
  const zoomed = zoom !== "fit";
  const canPan = W * s > box.w + 1 || H * s > box.h + 1;
  const clampAxis = (c: number, view: number, size: number) => {
    const half = view / (2 * size * s);
    return half >= 0.5 ? 0.5 : Math.min(1 - half, Math.max(half, c));
  };
  const at = fitted ? rectCenter(fitted) : center;
  const cx = close ? clampAxis(at.x, box.w, W) : 0.5;
  const cy = close ? clampAxis(at.y, box.h, H) : 0.5;
  const left = box.w / 2 - cx * W * s;
  const top = box.h / 2 - cy * H * s;

  live.current = null; // a render has caught up with the wheel
  const fitRatio = fitScale / oneToOneScale;
  const current = () => live.current ?? { ratio: s / oneToOneScale, c: { x: cx, y: cy } };
  zoomBy.current = (factor: number, clientX: number, clientY: number) => {
    const el = root.current;
    if (!el) return;
    const cur = current();
    // The window has outgrown the picture: there is nothing further out, and "fit" would enlarge it.
    if (factor <= 1 && cur.ratio < fitRatio - 1e-6) return;
    const next = applyZoom(cur.ratio, factor, fitRatio);
    if (next === "fit") {
      live.current = { ratio: fitRatio, c: { x: 0.5, y: 0.5 } };
      if (birdRect) onFitWindow?.(); // all the way out: the whole picture, not back to the bird
      if (close) onZoom("fit", undefined, { animate: false });
      return;
    }
    // Keep the image point under the pointer where it is.
    const r = el.getBoundingClientRect();
    const sc = cur.ratio * oneToOneScale;
    const px = clientX - r.left;
    const py = clientY - r.top;
    const nx = Math.min(1, Math.max(0, (px - (box.w / 2 - cur.c.x * W * sc)) / (W * sc)));
    const ny = Math.min(1, Math.max(0, (py - (box.h / 2 - cur.c.y * H * sc)) / (H * sc)));
    const ns = next * oneToOneScale;
    const c = {
      x: clampAxisAt(anchorCenter(nx, px, box.w, W, ns), box.w, W, ns),
      y: clampAxisAt(anchorCenter(ny, py, box.h, H, ns), box.h, H, ns),
    };
    live.current = { ratio: next, c };
    onZoom(next, c, { animate: false });
  };
  onWheel.current = (e: WheelEvent) => {
    const wheelDeltaY = (e as WheelEvent & { wheelDeltaY?: number }).wheelDeltaY;
    const now = e.timeStamp;
    const kind = classifyWheel(
      { ctrlKey: e.ctrlKey, deltaMode: e.deltaMode, deltaX: e.deltaX, deltaY: e.deltaY, wheelDeltaY },
      now - lastTrackpad.current,
    );
    if (kind === "trackpad") {
      lastTrackpad.current = now;
      if (!close || !canPan) return;
      e.preventDefault();
      const cur = current();
      const sc = cur.ratio * oneToOneScale;
      const c = {
        x: clampAxisAt(cur.c.x + e.deltaX / (W * sc), box.w, W, sc),
        y: clampAxisAt(cur.c.y + e.deltaY / (H * sc), box.h, H, sc),
      };
      live.current = { ratio: cur.ratio, c };
      if (fitted) onZoom(cur.ratio, c, { animate: false });
      else onCenter(c);
      return;
    }
    e.preventDefault();
    zoomBy.current(wheelFactor(kind, e.deltaY, wheelDeltaY), e.clientX, e.clientY);
  };

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY, c: { x: cx, y: cy }, moved: false, id: e.pointerId };
    if (zoomed) return;
    const r = e.currentTarget.getBoundingClientRect();
    const at = { x: e.clientX - r.left, y: e.clientY - r.top };
    window.clearTimeout(lensTimer.current);
    lensTimer.current = window.setTimeout(() => setLens(at), LENS_HOLD_MS);
  };
  const endLens = () => {
    window.clearTimeout(lensTimer.current);
    setLens(null);
  };
  const onPointerMove = (e: React.PointerEvent) => {
    if (onHoverImage) {
      const r = e.currentTarget.getBoundingClientRect();
      const nx = (e.clientX - r.left - left) / (W * s);
      const ny = (e.clientY - r.top - top) / (H * s);
      onHoverImage(nx >= 0 && nx <= 1 && ny >= 0 && ny <= 1 ? { x: nx, y: ny } : null);
    }
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (lens) {
      const r = e.currentTarget.getBoundingClientRect();
      setLens({ x: e.clientX - r.left, y: e.clientY - r.top });
      return;
    }
    if (!d.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
    if (!canPan) return;
    if (!d.moved) {
      d.moved = true;
      window.clearTimeout(lensTimer.current);
      setDragging(true);
    }
    const c = { x: clampAxis(d.c.x - dx / (W * s), box.w, W), y: clampAxis(d.c.y - dy / (H * s), box.h, H) };
    // Dragged off the bird: ordinary zoom at the same size.
    if (fitted) onZoom(s / oneToOneScale, c, { animate: false });
    else onCenter(c);
  };
  const onPointerUp = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    drag.current = null;
    setDragging(false);
    const magnified = lens !== null;
    endLens();
    if (d.moved || magnified) return;
    if (zoomed) {
      onZoom("fit");
      return;
    }
    // Keep the clicked image point under the cursor when zooming in.
    const r = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - r.left;
    const py = e.clientY - r.top;
    const nx = Math.min(1, Math.max(0, (px - left) / (W * s)));
    const ny = Math.min(1, Math.max(0, (py - top) / (H * s)));
    onZoom("full", { x: nx + (box.w / 2 - px) / (W * smartFullScale), y: ny + (box.h / 2 - py) / (H * smartFullScale) });
  };

  const layer = "absolute inset-0 h-full w-full [image-orientation:none]";
  /** 图片和覆盖层用同一个位置，缩放拖动时才对得上 / Shared by the picture and its overlays so they move as one. */
  const placed: CSSProperties = {
    ...pictureLayerStyle(W, H, s, (0.5 - cx) * W * s, (0.5 - cy) * H * s),
    transition: pictureTransition(animate, IS_WINDOWS),
  };
  const filter = brightness > 1 ? `brightness(${brightness.toFixed(3)})` : undefined;
  return (
    <div
      ref={root}
      className={clsx("absolute inset-0", !zoomed ? "cursor-zoom-in" : !canPan ? "cursor-zoom-out" : dragging ? "cursor-grabbing" : "cursor-grab")}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={() => {
        drag.current = null;
        setDragging(false);
        endLens();
      }}
      onPointerLeave={() => onHoverImage?.(null)}
    >
      {/* 滤镜加在视口大小的外层，不加在原图大小的那层，否则每帧要处理几千万像素。
          The filter sits on a box the size of the view, not on the full-size picture inside it. */}
      <div className="absolute inset-0 overflow-hidden" style={{ filter }}>
        <div className="absolute top-1/2 left-1/2 origin-center" style={placed}>
          <img
            src={thumbUrl(generation, idx, 0)}
            alt=""
            draggable={false}
            className={layer}
            onLoad={(e) => {
              const img = e.currentTarget;
              noteNatural(img);
              void decoded(img).then(() => onPaintable?.("thumb"));
            }}
          />
          {settledScreenUrl && settledScreenUrl !== previewUrl(generation, idx, size, attempt.screen) && (
            <img
              src={settledScreenUrl}
              alt=""
              draggable={false}
              className={layer}
            />
          )}
          <img
            key={previewUrl(generation, idx, size, attempt.screen)}
            src={previewUrl(generation, idx, size, attempt.screen)}
            alt=""
            draggable={false}
            decoding="async"
            className={clsx(
              layer,
              (!screenOk || (settledScreenUrl !== null && settledScreenUrl !== previewUrl(generation, idx, size, attempt.screen))) &&
                "opacity-0",
            )}
            onLoad={(e) => {
              const img = e.currentTarget;
              const url = previewUrl(generation, idx, size, attempt.screen);
              noteNatural(img);
              // Reveal only once decoded, so the layer never paints empty for a frame.
              void decoded(img).then(() => {
                setScreenOk(true);
                setSettledScreenUrl(url);
                onPaintable?.("screen");
                onScreenLoaded(idx);
              });
            }}
            onError={() => retry("screen")}
          />
          {wantFull && (
            <img
              src={previewUrl(generation, idx, 0, attempt.full)}
              alt=""
              draggable={false}
              decoding="async"
              className={clsx(layer, !fullOk && "opacity-0")}
              onLoad={(e) => {
                const img = e.currentTarget;
                if (img.naturalWidth > 0 && (!full || full.w !== img.naturalWidth)) {
                  setFull({ w: img.naturalWidth, h: img.naturalHeight });
                }
                // Decode the 8K full-size JPEG off the paint path before revealing.
                void decoded(img).then(() => {
                  setFullOk(true);
                  onPaintable?.("full");
                  onFullLoaded?.(idx);
                });
              }}
              onError={() => retry("full")}
            />
          )}
        </div>
      </div>
      {/* 覆盖层在滤镜之外，警告色和对焦框不变色 / Overlays stay outside the filter and keep their colours. */}
      {(clipHighlights || clipShadows || focus) && (
        <div className="pointer-events-none absolute top-1/2 left-1/2 origin-center" style={placed}>
          {(clipHighlights || clipShadows) && (
            <ClippingOverlay
              src={screenOk ? previewUrl(generation, idx, size, attempt.screen) : thumbUrl(generation, idx, 0)}
              highlights={clipHighlights}
              shadows={clipShadows}
            />
          )}
          {focus && <FocusOverlay info={focus} width={W} height={H} />}
        </div>
      )}
      {lens && (
        <div
          className="pointer-events-none absolute z-10 overflow-hidden rounded-full bg-bg-primary shadow-lg ring-2 ring-white/70"
          style={{ width: LENS_SIZE, height: LENS_SIZE, left: lens.x - LENS_SIZE / 2, top: lens.y - LENS_SIZE / 2 }}
        >
          <div className="absolute inset-0 overflow-hidden rounded-full" style={{ filter }}>
            <div
              className="absolute"
              style={{
                width: W * smartFullScale,
                height: H * smartFullScale,
                left: LENS_SIZE / 2 - ((lens.x - left) / s) * smartFullScale,
                top: LENS_SIZE / 2 - ((lens.y - top) / s) * smartFullScale,
              }}
            >
              {/* The screen preview shows at once; the full-size picture covers it when loaded. */}
              <img src={previewUrl(generation, idx, size, attempt.screen)} alt="" draggable={false} className={layer} />
              <img src={previewUrl(generation, idx, 0, attempt.full)} alt="" draggable={false} decoding="async" className={layer} />
            </div>
          </div>
        </div>
      )}
      {showHdHint && (
        <div className="pointer-events-none absolute top-2.5 right-2.5 flex items-center gap-1.5 rounded-md bg-black/65 px-2.5 py-1 text-xs text-white/90">
          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-select" />
          <span>{t("loupe.loadingHd")}</span>
        </div>
      )}
    </div>
  );
}
