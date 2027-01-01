import { EditedBadge } from "./EditedBadge";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Crosshair, RotateCcw, X } from "lucide-react";
import clsx from "clsx";
import { previewUrl, setPreviewWanted, setVisible, type Entry, type FocusInfo } from "./api";
import {
  MarkBadges,
  Viewer,
  ZoomControls,
  fileName,
  useZoom,
  warm,
  type Center,
  type ViewportRect,
  type Zoom,
  type ZoomState,
} from "./Loupe";
import {
  compareGridClass,
  focusAnchor,
  offsetFromPaneCenter,
  paneCenter,
} from "./compareMath";
import { prefetchFocus, useFocusPoints } from "./focus";
import { getMark } from "./marks";
import { ICON } from "./ui";

/**
 * Multi-photo Compare view (C): supports 2 to 6 photos side by side in an
 * adaptive grid. By default (`alignFocus = true`), every pane renders at the
 * exact same magnification while centering on its own camera AF focus point,
 * and panning any pane moves all others by the same relative offset.
 */

export type Side = number;

interface Props {
  generation: number;
  entries: Entry[];
  items: number[];
  /** 2 to 6 entry indices being compared. */
  indices: number[];
  /** Active pane slot (`0 .. indices.length - 1`). */
  active: number;
  onActivate: (slot: number) => void;
  /** Removes a pane when more than 2 photos are compared. */
  onRemove?: (slot: number) => void;
  zoom: Zoom;
  onZoom: (z: Zoom) => void;
  ownsThumbRange: boolean;
  /** Re-renders the badges when marks change. */
  marksVersion: number;
  onContext?: (idx: number, x: number, y: number) => void;
  showFocusPoint: boolean;
  clipHighlights?: boolean;
  clipShadows?: boolean;
  rotVersion?: number;
  panRef?: React.MutableRefObject<((c: Center) => void) | null>;
  zoomRef?: React.MutableRefObject<((z: Zoom, c?: Center) => void) | null>;
  onViewport?: (vp: ViewportRect) => void;
  floatingNav?: ReactNode;
}

export function Compare({
  generation,
  entries,
  items,
  indices,
  active,
  onActivate,
  onRemove,
  zoom,
  onZoom,
  ownsThumbRange,
  onContext,
  showFocusPoint,
  clipHighlights = false,
  clipShadows = false,
  rotVersion = 0,
  panRef,
  zoomRef,
  onViewport,
  floatingNav,
}: Props) {
  const { t } = useTranslation();
  const [alignFocus, setAlignFocus] = useState(true);
  /** Shared relative pan offset from each photo's own AF focus point when `alignFocus` is ON. */
  const [focusOffset, setFocusOffset] = useState<Center>({ x: 0, y: 0 });

  // Always load focus points when either focus alignment or focus box overlay is enabled.
  const focuses = useFocusPoints(generation, indices, alignFocus || showFocusPoint, rotVersion);
  const anchors = useMemo(() => focuses.map((f) => focusAnchor(f)), [focuses]);
  const activeAnchorRef = useRef<Center>({ x: 0.5, y: 0.5 });
  activeAnchorRef.current = anchors[active] ?? { x: 0.5, y: 0.5 };
  const hoverRef = useRef<Center | null>(null);

  const z = useZoom(zoom, onZoom, () => {
    if (alignFocus) return activeAnchorRef.current;
    return hoverRef.current ?? activeAnchorRef.current;
  });

  // Reset relative offset when switching compare set, toggling focus alignment, or returning to Fit.
  const indicesKey = indices.join(",");
  useEffect(() => {
    setFocusOffset({ x: 0, y: 0 });
  }, [indicesKey, alignFocus]);
  useEffect(() => {
    if (zoom === "fit") setFocusOffset({ x: 0, y: 0 });
  }, [zoom]);

  // Wire Navigator pan/zoom refs to the active pane.
  useEffect(() => {
    if (panRef) {
      panRef.current = (c: Center) => {
        if (alignFocus) {
          setFocusOffset(offsetFromPaneCenter(activeAnchorRef.current, c));
        } else {
          z.setCenter(c);
        }
      };
    }
    if (zoomRef) {
      zoomRef.current = (nz: Zoom, c?: Center) => {
        if (alignFocus && !c) setFocusOffset({ x: 0, y: 0 });
        z.changeZoom(nz, c);
      };
    }
    return () => {
      if (panRef) panRef.current = null;
      if (zoomRef) zoomRef.current = null;
    };
  }, [panRef, zoomRef, z.setCenter, z.changeZoom, alignFocus]);

  // In 2-photo mode, prefetch candidate neighbours for smooth ← / → stepping.
  const isTwoUp = indices.length === 2;
  const candIdx = isTwoUp ? indices[1] : -1;
  const selIdx = indices[0] ?? -1;
  const neighbours = useCallback(() => {
    if (!isTwoUp) return [];
    const p = items.indexOf(candIdx);
    return [items[p + 1], items[p - 1]].filter(
      (i): i is number => i !== undefined && i !== selIdx && !entries[i]?.isVideo,
    );
  }, [isTwoUp, items, entries, selIdx, candIdx]);

  useEffect(() => {
    const all = [...indices, ...neighbours()];
    if (all.length === 0) return;
    void setPreviewWanted(generation, all);
    if (ownsThumbRange) void setVisible(generation, Math.min(...all), Math.max(...all));
    if (alignFocus || showFocusPoint) prefetchFocus(generation, neighbours());
  }, [generation, indices, neighbours, ownsThumbRange, alignFocus, showFocusPoint]);

  const prefetched = useRef<HTMLImageElement[]>([]);
  const onScreenLoaded = useCallback(
    (shown: number, size: number) => {
      if (!isTwoUp || shown !== candIdx) return;
      prefetched.current = warm(neighbours().map((i) => previewUrl(generation, i, size)));
    },
    [generation, isTwoUp, candIdx, neighbours],
  );

  const hasOffset = Math.abs(focusOffset.x) > 0.002 || Math.abs(focusOffset.y) > 0.002;
  const focusFoundCount = focuses.filter((f): f is FocusInfo => f !== null).length;

  const pane = (slot: number) => {
    const idx = indices[slot];
    const entry = entries[idx];
    if (!entry) return null;
    const pos = items.indexOf(idx);
    const anchor = anchors[slot] ?? { x: 0.5, y: 0.5 };
    const focus = focuses[slot] ?? null;

    // Build a per-pane ZoomState that shares magnification but centers on this photo's own AF focus point.
    const paneZoom: ZoomState = {
      ...z,
      center: paneCenter(anchor, focusOffset, alignFocus, z.center),
      setCenter: (next) => {
        if (alignFocus) {
          const cur = paneCenter(anchor, focusOffset, true, z.center);
          const resolved = typeof next === "function" ? next(cur) : next;
          setFocusOffset(offsetFromPaneCenter(anchor, resolved));
        } else {
          z.setCenter(next);
        }
      },
      changeZoom: (nextZoom, nextCenter) => {
        if (alignFocus) {
          if (nextZoom === "fit") {
            setFocusOffset({ x: 0, y: 0 });
          } else if (nextCenter) {
            setFocusOffset(offsetFromPaneCenter(anchor, nextCenter));
          } else {
            setFocusOffset({ x: 0, y: 0 });
          }
          z.changeZoom(nextZoom, anchor);
        } else {
          z.changeZoom(nextZoom, nextCenter);
        }
      },
    };

    const isLastTopRight =
      (indices.length <= 2 && slot === 1) ||
      (indices.length === 3 && slot === 2) ||
      (indices.length === 4 && slot === 1) ||
      (indices.length >= 5 && slot === 2);

    return (
      <div
        key={`${idx}-${slot}`}
        className="group relative min-h-0 min-w-0 overflow-hidden rounded-md"
        onPointerDownCapture={() => onActivate(slot)}
      >
        <Viewer
          generation={generation}
          idx={idx}
          z={paneZoom}
          onScreenLoaded={onScreenLoaded}
          onContext={onContext}
          focus={showFocusPoint ? focus : null}
          clipHighlights={clipHighlights}
          clipShadows={clipShadows}
          onHoverImage={(c) => {
            hoverRef.current = c;
          }}
          reportRatio={slot === active}
          onViewport={slot === active ? onViewport : undefined}
          topRight={isLastTopRight ? floatingNav : undefined}
        >
          <span className={clsx("shrink-0", slot === active ? "font-semibold text-white" : "text-white/60")}>
            {isTwoUp
              ? slot === 0
                ? t("compare.select")
                : t("compare.candidate")
              : `#${slot + 1}`}
          </span>
          <span className="min-w-0 truncate">{fileName(entry)}</span>
          <EditedBadge entries={entries} idx={idx} className="bg-success/30 text-success" />
          {entry.hasDop && (
            <span className="rounded bg-info/30 px-1 py-px text-2xs font-semibold leading-tight text-info">
              DOP
            </span>
          )}
          {isTwoUp && pos >= 0 && (
            <span className="shrink-0 whitespace-nowrap text-white/50">
              {t("status.position", { pos: pos + 1, total: items.length })}
            </span>
          )}
          <MarkBadges mark={getMark(idx)} />
        </Viewer>

        {/* Remove from multi-compare button (shown when >2 photos are compared) */}
        {indices.length > 2 && onRemove && (
          <button
            type="button"
            title={t("compare.removePane")}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              onRemove(slot);
            }}
            className="absolute top-2 right-2 z-10 rounded-md bg-black/60 p-1 text-white/75 opacity-0 transition-opacity hover:bg-black/80 hover:text-white group-hover:opacity-100"
          >
            <X size={ICON.xs} />
          </button>
        )}

        {/* Active pane highlight ring */}
        <div
          aria-hidden
          className={clsx(
            "pointer-events-none absolute inset-0 rounded-md",
            slot === active && "ring-2 ring-accent ring-inset",
          )}
        />
      </div>
    );
  };

  return (
    <div className="flex h-full flex-col">
      {/* Compact shared Compare bar: count, focus-align toggle, reset to focus, shared zoom controls */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border-color bg-bg-secondary/80 px-2.5 py-1 text-xs whitespace-nowrap">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium text-text-primary">
            {t("compare.countBadge", { count: indices.length })}
          </span>
          <button
            type="button"
            onClick={() => setAlignFocus((v) => !v)}
            title={t("compare.alignFocusHint")}
            className={clsx(
              "inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 transition-colors",
              alignFocus
                ? "border-accent bg-select/20 font-medium text-text-primary"
                : "border-border-color bg-bg-primary text-text-secondary hover:text-text-primary",
            )}
          >
            <Crosshair size={ICON.xs} className={alignFocus ? "text-select" : undefined} />
            <span>{alignFocus ? t("compare.alignFocusOn") : t("compare.alignFocusOff")}</span>
            {alignFocus && focusFoundCount > 0 && (
              <span className="text-2xs text-text-tertiary">
                ({focusFoundCount}/{indices.length})
              </span>
            )}
          </button>
          {alignFocus && hasOffset && (
            <button
              type="button"
              onClick={() => setFocusOffset({ x: 0, y: 0 })}
              className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-text-secondary hover:bg-surface hover:text-text-primary transition-colors"
            >
              <RotateCcw size={ICON.xs} />
              <span>{t("compare.recenterFocus")}</span>
            </button>
          )}
        </div>
        <div className="flex items-center gap-2 rounded-md bg-black/55 px-1.5 py-0.5">
          <ZoomControls
            z={{
              ...z,
              changeZoom: (nz, nc) => {
                if (alignFocus && !nc) setFocusOffset({ x: 0, y: 0 });
                z.changeZoom(nz, nc);
              },
            }}
            smartCenter={() => activeAnchorRef.current}
          />
        </div>
      </div>

      <div className={clsx("grid min-h-0 flex-1 gap-1.5 p-1.5", compareGridClass(indices.length))}>
        {indices.map((_, slot) => pane(slot))}
      </div>
    </div>
  );
}
