import { memo, useEffect, useLayoutEffect, useRef } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Flag as FlagIcon, X } from "lucide-react";
import clsx from "clsx";
import { setVisible, type Entry } from "./api";
import { ThumbImage } from "./Grid";
import { getMark, type Mark } from "./marks";

/**
 * Lightroom-style filmstrip under the single-image view: one virtualized row
 * of square cells, the current frame kept centred. It owns `set_visible`
 * while shown, so the thumbnail pool works on what the strip shows.
 */

export const FILMSTRIP_HEIGHT = 96;
const CELL = FILMSTRIP_HEIGHT - 8;
const OVERSCAN = 8;
/** Thumbnails the loupe uses as placeholders while its preview loads. */
const NEIGHBOURS = 2;

interface Props {
  generation: number;
  entries: Entry[];
  items: number[];
  pos: number;
  /** Compare view: the other shown frame, outlined more quietly. */
  partnerPos?: number;
  onSelect: (idx: number) => void;
  /** Changes whenever any mark changes, so cells re-render. */
  marksVersion: number;
}

export function Filmstrip({ generation, entries, items, pos, partnerPos = -1, onSelect }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const v = useVirtualizer({
    horizontal: true,
    count: items.length,
    getScrollElement: () => ref.current,
    estimateSize: () => CELL,
    paddingStart: 4,
    paddingEnd: 4,
    overscan: OVERSCAN,
  });

  useLayoutEffect(() => {
    if (pos >= 0) v.scrollToIndex(pos, { align: "center" });
  }, [pos, v]);

  // A mouse wheel scrolls vertically; turn that into sideways movement.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
      e.preventDefault();
      el.scrollLeft += e.deltaY;
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  const cols = v.getVirtualItems();
  let lo = Infinity;
  let hi = -1;
  const take = (p: number) => {
    if (p < 0 || p >= items.length) return;
    lo = Math.min(lo, items[p]);
    hi = Math.max(hi, items[p]);
  };
  for (const c of cols) take(c.index);
  for (let d = -NEIGHBOURS; d <= NEIGHBOURS; d++) take(pos + d);
  useLayoutEffect(() => {
    if (hi >= lo) void setVisible(generation, lo, hi);
  }, [generation, lo, hi]);

  return (
    <div
      ref={ref}
      className="shrink-0 overflow-x-auto overflow-y-hidden border-t border-border-color [contain:strict] [scrollbar-width:thin]"
      style={{ height: FILMSTRIP_HEIGHT }}
    >
      <div style={{ width: v.getTotalSize(), height: "100%", position: "relative" }}>
        {cols.map((c) => {
          const idx = items[c.index];
          return (
            <FilmCell
              key={idx}
              generation={generation}
              idx={idx}
              entry={entries[idx]}
              start={c.start}
              mark={getMark(idx)}
              selected={c.index === pos}
              partner={c.index === partnerPos}
              onSelect={onSelect}
            />
          );
        })}
      </div>
    </div>
  );
}

interface CellProps {
  generation: number;
  idx: number;
  entry: Entry;
  start: number;
  mark: Mark;
  selected: boolean;
  partner: boolean;
  onSelect: (idx: number) => void;
}

const FilmCell = memo(function FilmCell({ generation, idx, entry, start, mark, selected, partner, onSelect }: CellProps) {
  return (
    <div className="film-cell" style={{ width: CELL, transform: `translateX(${start}px)` }} title={entry.rel}>
      <div
        className={clsx("film-card", selected && "selected", partner && "partner", mark.flag === "reject" && "rejected")}
        onMouseDown={() => onSelect(idx)}
      >
        <ThumbImage generation={generation} idx={idx} />
        {(mark.rating > 0 || mark.label) && (
          <div className="film-marks">
            {mark.rating > 0 && <span className="text-star">{"★".repeat(mark.rating)}</span>}
            {mark.label && <span className={`label-dot label-${mark.label}`} />}
          </div>
        )}
        {mark.flag === "pick" && <FlagIcon size={11} className="film-flag fill-pick text-pick" />}
        {mark.flag === "reject" && <X size={12} strokeWidth={2.5} className="film-flag text-reject" />}
      </div>
    </div>
  );
});
