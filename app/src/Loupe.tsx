import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Flag as FlagIcon, X } from "lucide-react";
import clsx from "clsx";
import { fileInfo, imageVersion, previewUrl, setPreviewWanted, setVisible, thumbUrl, type Entry, type FocusInfo } from "./api";
import { FocusOverlay } from "./FocusOverlay";
import { prefetchFocus, useFocusPoint } from "./focus";
import type { Mark } from "./marks";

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
 */

export type Zoom = "fit" | "full";

export interface Center {
  x: number;
  y: number;
}

/** Neighbours to prefetch, nearest first; forward is the usual direction. */
const PREFETCH = [1, -1, 2, -2];
const RETRY_MS = 150;
const DRAG_THRESHOLD = 3;
const ANIM_MS = 160;

/** Screen previews come in 512 px steps so a small window resize reuses them. */
function previewSize(box: { w: number; h: number }, dpr: number) {
  return Math.min(16384, Math.max(1024, Math.ceil((Math.max(box.w, box.h) * dpr) / 512) * 512));
}

/** Starts loading previews into the WebView/backend caches. Keep the result alive. */
export function warm(urls: string[]): HTMLImageElement[] {
  return urls.map((url) => {
    const img = new Image();
    img.decoding = "async";
    img.src = url;
    return img;
  });
}

/**
 * Zoom level (owned by the app, so it survives view switches), the centre
 * and the toggle animation; Z / Space toggle. One instance drives every pane
 * of a view, which is what keeps compare panes in sync.
 */
export function useZoom(zoom: Zoom, onZoom: (z: Zoom) => void, smartCenter?: () => Center | null) {
  const [center, setCenter] = useState<Center>({ x: 0.5, y: 0.5 });
  const [animate, setAnimate] = useState(false);
  const smartRef = useRef(smartCenter);
  smartRef.current = smartCenter;

  const changeZoom = useCallback(
    (z: Zoom, c?: Center) => {
      setAnimate(true);
      window.setTimeout(() => setAnimate(false), ANIM_MS + 40);
      if (c) setCenter(c);
      onZoom(z);
    },
    [onZoom],
  );
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if ((e.target as HTMLElement).closest("input, textarea, select, [contenteditable]")) return;
      if (e.key === "z" || e.key === "Z" || e.key === " ") {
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
  }, [zoom, changeZoom]);
  return { zoom, center, setCenter, animate, changeZoom };
}

export type ZoomState = ReturnType<typeof useZoom>;

interface ViewerProps {
  generation: number;
  idx: number;
  z: ZoomState;
  /** Called with the preview size used, so the caller can prefetch at it. */
  onScreenLoaded?: (idx: number, size: number) => void;
  /** Overlay (name, marks), bottom left. */
  children?: ReactNode;
  className?: string;
  onContext?: (idx: number, x: number, y: number) => void;
  /** Optional autofocus overlay drawn aligned to the image. */
  focus?: FocusInfo | null;
  /** Reports the cursor's normalized image coordinates while hovering (for smart Z/Space zoom). */
  onHoverImage?: (c: Center | null) => void;
}

/** One zoomable image filling its box. */
export function Viewer({ generation, idx, z, onScreenLoaded, children, className, onContext, focus, onHoverImage }: ViewerProps) {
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
  const size = previewSize(box, dpr);
  const loaded = useCallback((i: number) => onScreenLoaded?.(i, size), [onScreenLoaded, size]);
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
      {box.w > 0 && (
        <Frame
          key={`${generation}-${idx}-${imageVersion(generation, idx)}`}
          generation={generation}
          idx={idx}
          size={size}
          box={box}
          dpr={dpr}
          zoom={z.zoom}
          center={z.center}
          animate={z.animate}
          onCenter={z.setCenter}
          onZoom={z.changeZoom}
          onScreenLoaded={loaded}
          focus={focus}
          onHoverImage={onHoverImage}
        />
      )}
      {children && (
        <div className="tabular pointer-events-none absolute bottom-2.5 left-2.5 flex items-center gap-2 rounded-md bg-black/55 px-2.5 py-1 text-xs text-white/90">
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
      {mark.flag === "pick" && <FlagIcon size={12} className="fill-pick text-pick" />}
      {mark.flag === "reject" && <X size={13} strokeWidth={2.5} className="text-reject" />}
    </>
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
  onShown?: (idx: number) => void;
  onContext?: (idx: number, x: number, y: number) => void;
  showFocusPoint: boolean;
  /** Bumped when an entry is rotated so Frame and focus point reload. */
  rotVersion?: number;
}

export function Loupe({ generation, entries, items, pos, mark, zoom, onZoom, ownsThumbRange, onShown, onContext, showFocusPoint, rotVersion = 0 }: Props) {
  const { t } = useTranslation();
  const idx = pos >= 0 ? items[pos] : null;
  const focus = useFocusPoint(generation, idx, showFocusPoint, rotVersion);
  const hoverRef = useRef<Center | null>(null);
  const focusRef = useRef<FocusInfo | null>(null);
  focusRef.current = focus;
  const z = useZoom(zoom, onZoom, () => {
    const f = focusRef.current;
    if (f) return { x: f.x, y: f.y };
    return hoverRef.current ?? { x: 0.5, y: 0.5 };
  });

  // Tell the preview pool what we want (the filmstrip keeps the thumbnail
  // pool's range, neighbours included), then warm the neighbours.
  const prefetched = useRef<HTMLImageElement[]>([]);
  useEffect(() => {
    if (idx === null) return;
    const near = PREFETCH.map((d) => items[pos + d]).filter((i): i is number => i !== undefined);
    const all = [idx, ...near];
    void setPreviewWanted(generation, all);
    if (ownsThumbRange) void setVisible(generation, Math.min(...all), Math.max(...all));
    if (showFocusPoint) prefetchFocus(generation, near.slice(0, 2));
  }, [generation, items, pos, idx, ownsThumbRange, showFocusPoint]);

  const onScreenLoaded = useCallback(
    (shown: number, size: number) => {
      onShown?.(shown);
      if (shown !== idx) return;
      // Prefetch after the current image, so it never competes with it.
      prefetched.current = warm(
        PREFETCH.map((d) => items[pos + d])
          .filter((i): i is number => i !== undefined)
          .flatMap((i, n) => {
            const urls = [previewUrl(generation, i, size)];
            if (zoom === "full" && n === 0) urls.push(previewUrl(generation, i, 0));
            return urls;
          }),
      );
    },
    [generation, items, pos, idx, zoom, onShown],
  );

  if (idx === null) {
    return <div className="flex h-full items-center justify-center text-sm text-text-tertiary">{t("info.none")}</div>;
  }
  return (
    <Viewer
      generation={generation}
      idx={idx}
      z={z}
      onScreenLoaded={onScreenLoaded}
      onContext={onContext}
      focus={showFocusPoint ? focus : null}
      onHoverImage={(c) => {
        hoverRef.current = c;
      }}
    >
      <span>{fileName(entries[idx])}</span>
      {entries[idx].hasDop && (
        <span className="rounded bg-sky-500/30 px-1 py-px text-[10px] font-semibold leading-tight text-sky-200">
          DOP
        </span>
      )}
      <span className="text-white/50">{t("status.position", { pos: pos + 1, total: items.length })}</span>
      <span className="text-white/50">{zoom === "fit" ? t("loupe.fit") : "100%"}</span>
      <MarkBadges mark={mark} />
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
  onZoom: (z: Zoom, c?: Center) => void;
  onScreenLoaded: (idx: number) => void;
  focus?: FocusInfo | null;
  onHoverImage?: (c: Center | null) => void;
}

/** One image; remounted per entry so load state never leaks between frames. */
function Frame({ generation, idx, size, box, dpr, zoom, center, animate, onCenter, onZoom, onScreenLoaded, focus, onHoverImage }: FrameProps) {
  /** Full-resolution size (upright), from the file header. */
  const [full, setFull] = useState<{ w: number; h: number } | null>(null);
  /** Upright size of whatever layer loaded first, until `full` is known. */
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const [screenOk, setScreenOk] = useState(false);
  const [fullOk, setFullOk] = useState(false);
  const [attempt, setAttempt] = useState({ screen: 0, full: 0 });
  const timers = useRef<number[]>([]);
  useEffect(() => () => timers.current.forEach((t) => window.clearTimeout(t)), []);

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

  if (!dims) {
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
  const fullScale = 1 / dpr;
  const s = zoom === "full" ? fullScale : fitScale;
  const clampAxis = (c: number, view: number, size: number) => {
    const half = view / (2 * size * s);
    return half >= 0.5 ? 0.5 : Math.min(1 - half, Math.max(half, c));
  };
  const cx = zoom === "full" ? clampAxis(center.x, box.w, W) : 0.5;
  const cy = zoom === "full" ? clampAxis(center.y, box.h, H) : 0.5;
  const left = box.w / 2 - cx * W * s;
  const top = box.h / 2 - cy * H * s;

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY, c: { x: cx, y: cy }, moved: false, id: e.pointerId };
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
    if (!d.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
    if (zoom !== "full") return;
    if (!d.moved) {
      d.moved = true;
      setDragging(true);
    }
    onCenter({ x: clampAxis(d.c.x - dx / (W * s), box.w, W), y: clampAxis(d.c.y - dy / (H * s), box.h, H) });
  };
  const onPointerUp = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    drag.current = null;
    setDragging(false);
    if (d.moved) return;
    if (zoom === "full") {
      onZoom("fit");
      return;
    }
    // Keep the clicked image point under the cursor at 100%.
    const r = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - r.left;
    const py = e.clientY - r.top;
    const nx = Math.min(1, Math.max(0, (px - left) / (W * s)));
    const ny = Math.min(1, Math.max(0, (py - top) / (H * s)));
    onZoom("full", { x: nx + (box.w / 2 - px) / (W * fullScale), y: ny + (box.h / 2 - py) / (H * fullScale) });
  };

  const layer = "absolute inset-0 h-full w-full [image-orientation:none]";
  return (
    <div
      className={clsx("absolute inset-0", zoom === "fit" ? "cursor-zoom-in" : dragging ? "cursor-grabbing" : "cursor-grab")}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={() => {
        drag.current = null;
        setDragging(false);
      }}
      onPointerLeave={() => onHoverImage?.(null)}
    >
      <div
        className="absolute"
        style={{
          left,
          top,
          width: W * s,
          height: H * s,
          transition: animate ? `all ${ANIM_MS}ms ease-out` : undefined,
        }}
      >
        <img src={thumbUrl(generation, idx, 0)} alt="" draggable={false} className={layer} onLoad={(e) => noteNatural(e.currentTarget)} />
        <img
          src={previewUrl(generation, idx, size, attempt.screen)}
          alt=""
          draggable={false}
          decoding="async"
          className={clsx(layer, !screenOk && "opacity-0")}
          onLoad={(e) => {
            noteNatural(e.currentTarget);
            setScreenOk(true);
            onScreenLoaded(idx);
          }}
          onError={() => retry("screen")}
        />
        {zoom === "full" && (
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
              setFullOk(true);
            }}
            onError={() => retry("full")}
          />
        )}
        {focus && <FocusOverlay info={focus} width={W * s} height={H * s} />}
      </div>
    </div>
  );
}
