import { useCallback, useEffect, useRef, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import clsx from "clsx";
import { previewUrl, setPreviewWanted, setVisible, type Entry, type FocusInfo } from "./api";
import { MarkBadges, Viewer, ZoomControls, fileName, useZoom, warm, type Center, type ViewportRect, type Zoom } from "./Loupe";
import { prefetchFocus, useFocusPoint } from "./focus";
import { getMark } from "./marks";

/**
 * Compare view (Lightroom's C): the Select on the left, the Candidate on the
 * right, zoom and position linked so the same spot of two burst frames can
 * be checked side by side at 100%.
 *
 * The app owns which two entries are shown and which pane is active (ratings
 * and flags go to the active one); ←/→ step the candidate, ↑ makes the
 * candidate the select, ↓ swaps them (keys handled in App; listed in the
 * shortcut bar).
 */

export type Side = 0 | 1;

interface Props {
  generation: number;
  entries: Entry[];
  items: number[];
  /** Select (left) and candidate (right) entry indices. */
  pair: [number, number];
  active: Side;
  onActivate: (side: Side) => void;
  zoom: Zoom;
  onZoom: (z: Zoom) => void;
  ownsThumbRange: boolean;
  /** Re-renders the badges when marks change. */
  marksVersion: number;
  onContext?: (idx: number, x: number, y: number) => void;
  showFocusPoint: boolean;
  rotVersion?: number;
  panRef?: React.MutableRefObject<((c: Center) => void) | null>;
  zoomRef?: React.MutableRefObject<((z: Zoom, c?: Center) => void) | null>;
  onViewport?: (vp: ViewportRect) => void;
  floatingNav?: ReactNode;
}

export function Compare({ generation, entries, items, pair, active, onActivate, zoom, onZoom, ownsThumbRange, onContext, showFocusPoint, rotVersion = 0, panRef, zoomRef, onViewport, floatingNav }: Props) {
  const { t } = useTranslation();
  const [a, b] = pair;
  const focusA = useFocusPoint(generation, a, showFocusPoint, rotVersion);
  const focusB = useFocusPoint(generation, b, showFocusPoint, rotVersion);
  const activeFocusRef = useRef<FocusInfo | null>(null);
  activeFocusRef.current = active === 0 ? focusA : focusB;
  const hoverRef = useRef<Center | null>(null);
  const z = useZoom(zoom, onZoom, () => {
    const f = activeFocusRef.current;
    if (f) return { x: f.x, y: f.y };
    return hoverRef.current ?? { x: 0.5, y: 0.5 };
  });
  useEffect(() => {
    if (panRef) panRef.current = z.setCenter;
    if (zoomRef) zoomRef.current = (nz, c) => z.changeZoom(nz, c);
    return () => {
      if (panRef) panRef.current = null;
      if (zoomRef) zoomRef.current = null;
    };
  }, [panRef, zoomRef, z.setCenter, z.changeZoom]);

  // The candidate is what moves: prefetch around it (skipping videos).
  const neighbours = useCallback(() => {
    const p = items.indexOf(b);
    return [items[p + 1], items[p - 1]].filter((i): i is number => i !== undefined && i !== a && !entries[i]?.isVideo);
  }, [items, entries, a, b]);

  useEffect(() => {
    const all = [a, b, ...neighbours()];
    void setPreviewWanted(generation, all);
    if (ownsThumbRange) void setVisible(generation, Math.min(...all), Math.max(...all));
    if (showFocusPoint) prefetchFocus(generation, neighbours());
  }, [generation, a, b, neighbours, ownsThumbRange, showFocusPoint]);

  const prefetched = useRef<HTMLImageElement[]>([]);
  const onScreenLoaded = useCallback(
    (shown: number, size: number) => {
      if (shown !== b) return;
      prefetched.current = warm(neighbours().map((i) => previewUrl(generation, i, size)));
    },
    [generation, b, neighbours],
  );

  const pane = (side: Side) => {
    const idx = pair[side];
    const pos = items.indexOf(idx);
    return (
      <div
        className="relative min-w-0 flex-1 overflow-hidden rounded-md"
        onPointerDownCapture={() => onActivate(side)}
      >
        <Viewer
          generation={generation}
          idx={idx}
          z={z}
          onScreenLoaded={onScreenLoaded}
          onContext={onContext}
          focus={showFocusPoint ? (side === 0 ? focusA : focusB) : null}
          onHoverImage={(c) => {
            hoverRef.current = c;
          }}
          reportRatio={side === active}
          onViewport={side === active ? onViewport : undefined}
          topRight={side === 1 ? floatingNav : undefined}
        >
          <span className={clsx("shrink-0", side === active ? "font-semibold text-white" : "text-white/60")}>
            {side === 0 ? t("compare.select") : t("compare.candidate")}
          </span>
          <span className="min-w-0 truncate">{fileName(entries[idx])}</span>
          {entries[idx].hasDop && (
            <span className="rounded bg-info/30 px-1 py-px text-2xs font-semibold leading-tight text-info">
              DOP
            </span>
          )}
          {pos >= 0 && <span className="shrink-0 whitespace-nowrap text-white/50">{t("status.position", { pos: pos + 1, total: items.length })}</span>}
          <ZoomControls
            z={z}
            smartCenter={() => {
              const f = activeFocusRef.current;
              if (f) return { x: f.x, y: f.y };
              return hoverRef.current ?? { x: 0.5, y: 0.5 };
            }}
          />
          <MarkBadges mark={getMark(idx)} />
        </Viewer>
        {/* Above the image: an inset ring on the pane would be painted under it. */}
        <div
          aria-hidden
          className={clsx("pointer-events-none absolute inset-0 rounded-md", side === active && "ring-2 ring-accent ring-inset")}
        />
      </div>
    );
  };

  return (
    <div className="flex h-full flex-col">
      <div className="flex min-h-0 flex-1 gap-1.5 p-1.5">
        {pane(0)}
        {pane(1)}
      </div>
    </div>
  );
}
