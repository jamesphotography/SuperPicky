import { useCallback, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import clsx from "clsx";
import { previewUrl, setPreviewWanted, setVisible, type Entry } from "./api";
import { MarkBadges, Viewer, fileName, useZoom, warm, type Zoom } from "./Loupe";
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
}

export function Compare({ generation, entries, items, pair, active, onActivate, zoom, onZoom, ownsThumbRange, onContext }: Props) {
  const { t } = useTranslation();
  const z = useZoom(zoom, onZoom);
  const [a, b] = pair;

  // The candidate is what moves: prefetch around it.
  const neighbours = useCallback(() => {
    const p = items.indexOf(b);
    return [items[p + 1], items[p - 1]].filter((i): i is number => i !== undefined && i !== a);
  }, [items, a, b]);

  useEffect(() => {
    const all = [a, b, ...neighbours()];
    void setPreviewWanted(generation, all);
    if (ownsThumbRange) void setVisible(generation, Math.min(...all), Math.max(...all));
  }, [generation, a, b, neighbours, ownsThumbRange]);

  const prefetched = useRef<HTMLImageElement[]>([]);
  const onScreenLoaded = useCallback(
    (shown: number, size: number) => {
      if (shown !== b) return;
      prefetched.current = warm(
        neighbours().flatMap((i) => (zoom === "full" ? [previewUrl(generation, i, size), previewUrl(generation, i, 0)] : [previewUrl(generation, i, size)])),
      );
    },
    [generation, b, zoom, neighbours],
  );

  const pane = (side: Side) => {
    const idx = pair[side];
    const pos = items.indexOf(idx);
    return (
      <div
        className="relative min-w-0 flex-1 overflow-hidden rounded-md"
        onPointerDownCapture={() => onActivate(side)}
      >
        <Viewer generation={generation} idx={idx} z={z} onScreenLoaded={onScreenLoaded} onContext={onContext}>
          <span className={side === active ? "font-semibold text-white" : "text-white/60"}>
            {side === 0 ? t("compare.select") : t("compare.candidate")}
          </span>
          <span>{fileName(entries[idx])}</span>
          {entries[idx].hasDop && (
            <span className="rounded bg-sky-500/30 px-1 py-px text-[10px] font-semibold leading-tight text-sky-200">
              DOP
            </span>
          )}
          {pos >= 0 && <span className="text-white/50">{t("status.position", { pos: pos + 1, total: items.length })}</span>}
          <span className="text-white/50">{zoom === "fit" ? t("loupe.fit") : "100%"}</span>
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
