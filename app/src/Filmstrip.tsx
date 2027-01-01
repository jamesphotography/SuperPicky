import { EditedTag } from "./EditedBadge";
import { originalsOf } from "./edited";
import { useTranslation } from "react-i18next";
import { memo, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Film, Flag as FlagIcon, X } from "lucide-react";
import clsx from "clsx";
import { imageVersion, setVisible, type Entry } from "./api";
import type { StackedTile } from "./burstStack";
import { onPickDown, SelectTick, ThumbImage, type PickMods } from "./Grid";
import { getMark, type Mark } from "./marks";
import { ICON } from "./ui";
import { useUiScale } from "./settings";

/**
 * Lightroom-style filmstrip under the single-image view: one virtualized row
 * of square cells, the current frame kept centred. It owns `set_visible`
 * while shown, so the thumbnail pool works on what the strip shows.
 */

/** Base height at the standard interface size; multiplied by the interface scale. */
export const FILMSTRIP_HEIGHT = 96;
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
  /** Selected entries besides the current one (single-image view). */
  selection?: ReadonlySet<number>;
  onSelect: (idx: number, mods: PickMods) => void;
  /** Right click at window coordinates. */
  onContext?: (idx: number, x: number, y: number) => void;
  /** 左右键能走到的照片，其余变淡 / What ←/→ reach; the others are dimmed. */
  reach?: readonly number[];
  /** 与 `items` 一一对应 / Aligned with `items`. */
  stackTiles?: StackedTile[] | null;
  /** 不给时堆叠标记只显示、不能点 / Without it the burst badges are not clickable. */
  onToggleStack?: (stackId: string) => void;
  /** Changes whenever any mark changes, so cells re-render. */
  marksVersion: number;
}

const NONE: ReadonlySet<number> = new Set();

export function Filmstrip({ generation, entries, items, pos, partnerPos = -1, selection = NONE, onSelect, onContext, reach = items, stackTiles = null, onToggleStack }: Props) {
  const originals = originalsOf(entries);
  const ref = useRef<HTMLDivElement>(null);
  const reachable = useMemo(() => (reach === items ? null : new Set(reach)), [reach, items]);
  const height = Math.round(FILMSTRIP_HEIGHT * useUiScale());
  const cell = height - 8;
  const v = useVirtualizer({
    horizontal: true,
    count: items.length,
    getScrollElement: () => ref.current,
    estimateSize: () => cell,
    paddingStart: 4,
    paddingEnd: 4,
    overscan: OVERSCAN,
  });

  useLayoutEffect(() => {
    v.measure();
  }, [cell, v]);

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
      className="filmstrip shrink-0 overflow-x-auto overflow-y-hidden border-t border-border-color [contain:strict]"
      style={{ height }}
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
              original={originals[idx] >= 0 ? entries[originals[idx]].rel : null}
              start={c.start}
              size={cell}
              mark={getMark(idx)}
              selected={c.index === pos}
              partner={c.index === partnerPos}
              checked={selection.size > 1 && selection.has(idx)}
              dimmed={reachable !== null && !reachable.has(idx)}
              stackTile={stackTiles?.[c.index]}
              onToggleStack={onToggleStack}
              imgVer={imageVersion(generation, idx)}
              onSelect={onSelect}
              onContext={onContext}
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
  /** 修后的版本：原片的路径 / Edited version: its original's path. */
  original: string | null;
  start: number;
  size: number;
  mark: Mark;
  selected: boolean;
  partner: boolean;
  checked: boolean;
  dimmed: boolean;
  stackTile?: StackedTile;
  onToggleStack?: (stackId: string) => void;
  imgVer: number;
  onSelect: (idx: number, mods: PickMods) => void;
  onContext?: (idx: number, x: number, y: number) => void;
}

const FilmCell = memo(function FilmCell({ generation, idx, entry, original, start, size, mark, selected, partner, checked, dimmed, stackTile, onToggleStack, imgVer: _imgVer, onSelect, onContext }: CellProps) {
  const { t } = useTranslation();
  const stack = stackTile?.stack;
  const total = stack?.members.length ?? 0;
  const lastOfStack = stackTile !== undefined && stackTile.stackPos === total - 1;
  return (
    <div className="film-cell" style={{ width: size, transform: `translateX(${start}px)` }} title={entry.rel}>
      <div
        className={clsx(
          "film-card",
          selected && "selected",
          partner && "partner",
          checked && !selected && "in-selection",
          mark.flag === "reject" && "rejected",
          dimmed && "dimmed",
        )}
        onMouseDown={(e) => onPickDown(e, (m) => onSelect(idx, m))}
        onContextMenu={(e) => {
          e.preventDefault();
          onContext?.(idx, e.clientX, e.clientY);
        }}
      >
        <ThumbImage generation={generation} idx={idx} />
        {checked && <SelectTick small />}
        {entry.isVideo && (
          <span
            className={clsx(
              "pointer-events-none absolute top-1 flex h-4 w-4 items-center justify-center rounded bg-black/65 text-white/90",
              checked ? "left-5" : "left-1",
            )}
            aria-label={t("common.video")}
          >
            <Film size={ICON.xs} />
          </span>
        )}
        {!entry.isVideo && (mark.rating > 0 || mark.label) && (
          <div className="film-marks">
            {mark.rating > 0 && <span className="text-star">{"★".repeat(mark.rating)}</span>}
            {mark.label && <span className={`label-dot label-${mark.label}`} />}
          </div>
        )}
        {!entry.isVideo && mark.flag === "pick" && <FlagIcon size={ICON.xs} className="film-flag fill-pick text-pick" />}
        {!entry.isVideo && mark.flag === "reject" && <X size={ICON.xs} strokeWidth={2.5} className="film-flag text-reject" />}
        {original && (
          <EditedTag original={original} className={clsx("absolute right-1 bg-success/85 text-bg-primary", entry.hasDop ? "bottom-5" : "bottom-1")} />
        )}
        {entry.hasDop && (
          <span
            className="pointer-events-none absolute right-1 bottom-1 rounded bg-info/85 px-1 text-2xs font-semibold leading-tight text-bg-primary"
            title="DxO (.dop)"
          >
            DOP
          </span>
        )}
        {stack && (
          <button
            type="button"
            disabled={!onToggleStack}
            onMouseDown={(e) => onToggleStack && e.stopPropagation()}
            onClick={() => onToggleStack?.(stack.id)}
            title={
              stackTile.expanded
                ? t("burstStack.expandedPos", { pos: stackTile.stackPos + 1, total })
                : t("burstStack.badgeTitle", { count: total, fps: stack.approxFps })
            }
            className={clsx("film-stack tabular", checked && "beside-tick")}
          >
            {stackTile.expanded ? `${stackTile.stackPos + 1}/${total}` : `×${total}`}
          </button>
        )}
      </div>
      {stack && stackTile.expanded && (
        <div className={clsx("film-stack-line", stackTile.stackPos === 0 && "first", lastOfStack && "last")} />
      )}
    </div>
  );
});
