import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronRight, X } from "lucide-react";
import clsx from "clsx";
import { imageVersion, thumbUrl } from "./api";
import type { Center, ViewportRect, Zoom } from "./Loupe";
import { ICON } from "./ui";

const NAV_COLLAPSED_KEY = "bv.navCollapsed";

function loadNavCollapsed(): boolean {
  try {
    return typeof localStorage !== "undefined" && localStorage.getItem(NAV_COLLAPSED_KEY) === "1";
  } catch {
    return false;
  }
}

interface Props {
  generation: number;
  idx: number;
  rotVersion?: number;
  viewport: ViewportRect;
  zoom?: Zoom;
  /** 「适合」现在对准的是鸟，不是整张 / "Fit" shows the bird right now, not the whole picture. */
  fitsBird?: boolean;
  /** 点了「适合窗口」/ "Fit" was clicked: the whole picture. */
  onFitWindow?: () => void;
  onPan: (center: Center) => void;
  onZoom?: (z: Zoom, center?: Center) => void;
  onClose: () => void;
  /** Docked at the top of the left folder panel, or floating over the viewer. */
  variant: "docked" | "floating";
}

/**
 * Bird's-eye navigator minimap (Lightroom / Photoshop style):
 * displays the whole photo with a highlighted viewport rectangle when zoomed,
 * supporting click-to-jump and drag-to-pan in real time.
 */
export function Navigator({
  generation,
  idx,
  rotVersion = 0,
  viewport,
  zoom,
  fitsBird = false,
  onFitWindow,
  onPan,
  onZoom,
  onClose,
  variant,
}: Props) {
  const { t } = useTranslation();
  const imgBoxRef = useRef<HTMLDivElement>(null);
  const draggingRef = useRef<number | null>(null);
  const [collapsed, setCollapsed] = useState<boolean>(() => loadNavCollapsed());
  const toggleCollapsed = () => {
    setCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(NAV_COLLAPSED_KEY, next ? "1" : "0");
      } catch {
        // ignore storage errors
      }
      return next;
    });
  };

  const panToClient = (clientX: number, clientY: number, zoomIfFit: boolean) => {
    const el = imgBoxRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return;
    const nx = Math.min(1, Math.max(0, (clientX - r.left) / r.width));
    const ny = Math.min(1, Math.max(0, (clientY - r.top) / r.height));
    if (!viewport.canPan) {
      if (zoomIfFit && onZoom) {
        onZoom("full", { x: nx, y: ny });
      }
      return;
    }
    const halfW = viewport.w / 2;
    const halfH = viewport.h / 2;
    const cx = halfW >= 0.5 ? 0.5 : Math.min(1 - halfW, Math.max(halfW, nx));
    const cy = halfH >= 0.5 ? 0.5 : Math.min(1 - halfH, Math.max(halfH, ny));
    onPan({ x: cx, y: cy });
  };

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    draggingRef.current = e.pointerId;
    panToClient(e.clientX, e.clientY, true);
  };

  const onPointerMove = (e: React.PointerEvent) => {
    if (draggingRef.current !== e.pointerId) return;
    e.stopPropagation();
    panToClient(e.clientX, e.clientY, false);
  };

  const onPointerUp = (e: React.PointerEvent) => {
    if (draggingRef.current !== e.pointerId) return;
    e.stopPropagation();
    draggingRef.current = null;
  };

  const imgKey = `${generation}-${idx}-${rotVersion}-${imageVersion(generation, idx)}`;

  const previewStage = (
    <div
      className={clsx(
        "flex aspect-[3/2] w-full items-center justify-center overflow-hidden rounded bg-bg-primary select-none",
        variant === "docked" && "p-1",
      )}
    >
      <div
        ref={imgBoxRef}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={() => {
          draggingRef.current = null;
        }}
        className={clsx(
          "relative inline-flex max-h-full max-w-full overflow-hidden rounded-sm",
          viewport.canPan ? "cursor-grab active:cursor-grabbing" : "cursor-zoom-in",
        )}
      >
        <img
          key={imgKey}
          src={thumbUrl(generation, idx, 0)}
          alt=""
          draggable={false}
          className="block max-h-full max-w-full object-contain"
        />
        {viewport.canPan && (
          <div
            className="pointer-events-none absolute border-2 border-reject"
            style={{
              left: `${viewport.x * 100}%`,
              top: `${viewport.y * 100}%`,
              width: `${viewport.w * 100}%`,
              height: `${viewport.h * 100}%`,
              boxShadow: "0 0 0 9999px rgba(0, 0, 0, 0.45)",
            }}
          />
        )}
      </div>
    </div>
  );

  if (variant === "floating") {
    return (
      <div
        className="group absolute top-3 right-3 z-20 w-48 rounded-lg border border-white/20 bg-black/75 p-1.5 shadow-xl backdrop-blur-sm"
        onPointerDown={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
      >
        {previewStage}
        <button
          type="button"
          title={t("navigator.close")}
          aria-label={t("navigator.close")}
          onClick={(e) => {
            e.stopPropagation();
            onClose();
          }}
          className="absolute top-1 right-1 flex h-5 w-5 items-center justify-center rounded-full bg-black/75 text-white/80 opacity-0 transition-opacity hover:bg-black hover:text-white group-hover:opacity-100"
        >
          <X size={ICON.xs} />
        </button>
      </div>
    );
  }

  const isFit = zoom === "fit" && !fitsBird;
  const is100 = zoom === 1 || zoom === "full";
  const is200 = zoom === 2;
  const zoomBtnCls = (active: boolean) =>
    clsx(
      "rounded px-1.5 py-0.5 text-2xs leading-none transition-colors",
      active ? "bg-card-active font-semibold text-text-primary" : "text-text-tertiary hover:text-text-primary",
    );

  return (
    <div className={clsx("flex shrink-0 flex-col border-b border-border-color", collapsed ? "pb-1.5" : "gap-1.5 pb-2.5")}>
      <div className="flex items-center justify-between gap-1">
        <button
          type="button"
          onClick={toggleCollapsed}
          aria-expanded={!collapsed}
          className="flex min-w-0 items-center gap-1 rounded py-0.5 text-left text-xs font-semibold tracking-wide text-text-tertiary hover:text-text-primary"
        >
          <ChevronRight size={ICON.xs} className={clsx("shrink-0 transition-transform", !collapsed && "rotate-90")} />
          <span className="truncate">{t("navigator.title")}</span>
        </button>
        <div className="flex items-center gap-0.5">
          {onZoom && (
            <>
              <button type="button" className={zoomBtnCls(isFit)} onClick={() => {
                onFitWindow?.();
                onZoom("fit");
              }}>
                {t("loupe.fit")}
              </button>
              <button type="button" className={zoomBtnCls(is100)} onClick={() => onZoom(1)}>
                1:1
              </button>
              <button type="button" className={zoomBtnCls(is200)} onClick={() => onZoom(2)}>
                2:1
              </button>
            </>
          )}
        </div>
      </div>
      {!collapsed && previewStage}
    </div>
  );
}
