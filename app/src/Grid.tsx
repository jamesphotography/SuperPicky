import { EditedTag } from "./EditedBadge";
import { originalsOf } from "./edited";
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Bookmark, Check, Crown, Feather, Film, Flag as FlagIcon, Layers, X } from "lucide-react";
import clsx from "clsx";
import { Entry, imageVersion, setVisible, stripUrl, thumbUrl, type AestheticsRecord, type SuperPickyRecord } from "./api";
import type { StackedTile } from "./burstStack";
import { isStrip, SKIM_FRAMES, skimFrame, stripPosition } from "./skim";
import { getMark, type Mark } from "./marks";
import { ICON } from "./ui";
import { pickModsOf, picksOn, type PickMods } from "./selection";
import { DRAG_MIME } from "./panels/FolderPanel";

export type { PickMods };
const IS_MAC = navigator.userAgent.includes("Mac");

/** Calls `fn` for a left-button selecting click. */
export function onPickDown(e: React.MouseEvent, fn: (mods: PickMods) => void) {
  if (e.button !== 0) return;
  const mods = pickModsOf(e, IS_MAC);
  if (mods) fn(mods);
}

const OVERSCAN_ROWS = 3;
/** The grid unmounts while the loupe is open; this brings it back where it was. */
let lastScroll = { generation: -1, top: 0 };
/** Short backoff for 503-cancelled thumbnails so scroll-stop fills quickly. */
const RETRY_DELAYS = [35, 90, 180];
const retryFlushListeners = new Set<() => void>();
function flushFailedThumbs() {
  retryFlushListeners.forEach((fn) => fn());
}

interface GridProps {
  generation: number;
  entries: Entry[];
  /** Indices into `entries` to show, in order (the filtered view). */
  items: number[];
  cellSize: number;
  scrollRef: React.RefObject<HTMLDivElement | null>;
  selected: number | null;
  /** Position of `selected` within `items`, or -1. */
  selectedPos: number;
  /** Every selected entry, including `selected`. */
  selection: ReadonlySet<number>;
  onPick: (idx: number, mods: PickMods) => void;
  /** Right click at window coordinates. */
  onContext: (idx: number, x: number, y: number) => void;
  /** Double click: open in the single-image view. */
  onOpen: (idx: number) => void;
  /** Reports the column count, for up/down keyboard movement. */
  onColumns: (cols: number) => void;
  /** Changes whenever any mark changes, so visible cells re-render. */
  marksVersion: number;
  /** Optional SuperPicky records aligned to `entries`. */
  spRecords?: (SuperPickyRecord | null)[] | null;
  /** Show culled photos cropped around the bird (Labs). */
  birdCrop?: boolean;
  /** Optional Q-ReAlign aesthetics records aligned to `entries`. */
  aestheticsRecords?: (AestheticsRecord | null)[] | null;
  /** Optional burst-stack tile metadata aligned 1:1 with `items`. */
  stackTiles?: readonly StackedTile[] | null;
  /** Toggle expand/collapse for a burst stack. */
  onToggleStack?: (stackId: string) => void;
  /** Entry indices currently in the Quick Collection (B). */
  inQuickCollection?: ReadonlySet<number>;
  /** Called once per index the first time its thumbnail is shown. */
  onThumbLoaded: (idx: number) => void;
  /** Called on first layout of a folder with how many cells fill the viewport. */
  onFirstScreen: (count: number) => void;
}

export function Grid(props: GridProps) {
  const { generation, entries, items, cellSize, scrollRef, selected, selectedPos, selection } = props;
  const originals = originalsOf(entries);
  // `marksVersion` is not read: as a prop it re-renders the grid on mark changes.
  const { onPick, onContext, onOpen, onColumns, onThumbLoaded, onFirstScreen } = props;
  const selectionRef = useRef(selection);
  selectionRef.current = selection;
  const getDragIndices = useCallback((idx: number) => {
    const s = selectionRef.current;
    return s.has(idx) ? [...s].sort((a, b) => a - b) : [idx];
  }, []);
  const [width, setWidth] = useState(0);
  const [height, setHeight] = useState(0);

  // useEffect, not useLayoutEffect: the scroll container belongs to the
  // parent, whose ref is attached only after this component's layout effects.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      setWidth(el.clientWidth);
      setHeight(el.clientHeight);
    });
    ro.observe(el);
    setWidth(el.clientWidth);
    setHeight(el.clientHeight);
    return () => ro.disconnect();
  }, [scrollRef]);

  const cols = Math.max(1, Math.floor(width / cellSize));
  // Square cells (Lightroom Classic): landscape and portrait frames get the
  // same area, and every frame keeps its place when moving with the arrows.
  const cell = width > 0 ? Math.floor(width / cols) : cellSize;
  const rowCount = Math.ceil(items.length / cols);

  useEffect(() => onColumns(cols), [cols, onColumns]);

  const v = useVirtualizer({
    count: rowCount,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => cell,
    // virtual-core scrolls to this when it first gets the scroll element, after
    // any offset set earlier, so the loupe round trip must restore through it.
    initialOffset: () => (lastScroll.generation === generation ? lastScroll.top : 0),
    paddingStart: 4,
    paddingEnd: 4,
    overscan: OVERSCAN_ROWS,
  });

  useLayoutEffect(() => {
    v.measure();
  }, [cell, width, height, rowCount, v]);

  // New folder: reset BOTH DOM scrollTop and virtualizer's cached scrollOffset,
  // and force a measure pass so rows paint immediately without waiting for a scroll event.
  // Same folder (back from the loupe): restore the offset it was left at.
  // useEffect for the same reason as the ResizeObserver above: on mount the
  // parent's scroll ref is still null during this component's layout effects.
  useEffect(() => {
    const top = lastScroll.generation === generation ? lastScroll.top : 0;
    if (scrollRef.current) scrollRef.current.scrollTop = top;
    v.scrollToOffset(top);
    v.measure();
  }, [generation, scrollRef, v]);
  const reportedGen = useRef(-1);
  useEffect(() => {
    if (width === 0 || height === 0 || reportedGen.current === generation) return;
    reportedGen.current = generation;
    onFirstScreen(Math.min(items.length, Math.ceil(height / cell) * cols));
  }, [generation, width, height, cell, cols, items.length, onFirstScreen]);

  // Flush any 503-cancelled thumbnails as soon as scrolling settles.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    let timer: number | undefined;
    const onScroll = () => {
      lastScroll = { generation, top: el.scrollTop };
      window.clearTimeout(timer);
      timer = window.setTimeout(flushFailedThumbs, 45);
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      el.removeEventListener("scroll", onScroll);
      window.clearTimeout(timer);
    };
  }, [scrollRef, generation]);

  // Keep the selection on screen when it moves by keyboard. Until the width is
  // measured `cols` is 1, which would scroll to the wrong row. Depend on
  // "measured", not on the width: dragging the window or a side panel must not
  // pull the grid back to the selection.
  const measured = width > 0;
  useEffect(() => {
    if (measured && selectedPos >= 0) v.scrollToIndex(Math.floor(selectedPos / cols), { align: "auto" });
  }, [selectedPos, cols, measured, v]);

  const rows = v.getVirtualItems();
  const firstRow = rows.length ? rows[0].index : 0;
  const lastRow = rows.length ? rows[rows.length - 1].index : -1;
  // Range of *entry* indices mounted. With a filter active the mounted items
  // are not contiguous, so send the span that covers them.
  let lo = Infinity;
  let hi = -1;
  for (let p = firstRow * cols; p < Math.min(items.length, (lastRow + 1) * cols); p++) {
    lo = Math.min(lo, items[p]);
    hi = Math.max(hi, items[p]);
  }

  // Strictly on-screen rows (excluding overscan), so the backend finishes
  // visible cells top-to-bottom before spending threads on off-screen overscan.
  const scrollTop = scrollRef.current?.scrollTop ?? 0;
  const visFirstRow = cell > 0 ? Math.max(firstRow, Math.floor(Math.max(0, scrollTop - 4) / cell)) : firstRow;
  const visLastRow =
    cell > 0 && height > 0
      ? Math.min(lastRow, Math.floor((scrollTop + height) / cell))
      : lastRow;
  let visLo = Infinity;
  let visHi = -1;
  for (let p = visFirstRow * cols; p < Math.min(items.length, (visLastRow + 1) * cols); p++) {
    visLo = Math.min(visLo, items[p]);
    visHi = Math.max(visHi, items[p]);
  }

  // Tell the backend what is mounted so it can drop work for cells that left.
  useLayoutEffect(() => {
    if (hi >= lo) {
      void setVisible(generation, lo, hi, visHi >= visLo ? visLo : lo, visHi >= visLo ? visHi : hi);
    }
  }, [generation, lo, hi, visLo, visHi]);

  return (
    <div style={{ height: v.getTotalSize(), position: "relative", width: "100%" }}>
      {rows.map((row) => {
        const start = row.index * cols;
        const cells = [];
        for (let c = 0; c < cols; c++) {
          const p = start + c;
          if (p >= items.length) break;
          const idx = items[p];
          cells.push(
            <Thumb
              key={`${generation}-${idx}`}
              generation={generation}
              idx={idx}
              entry={entries[idx]}
              original={originals[idx] >= 0 ? entries[originals[idx]].rel : null}
              size={cell}
              mark={getMark(idx)}
              selected={idx === selected}
              checked={selection.size > 1 && selection.has(idx)}
              imgVer={imageVersion(generation, idx)}
              sp={props.spRecords?.[idx] ?? null}
              birdCrop={(props.birdCrop && props.spRecords?.[idx]?.birdCrop) || null}
              ae={props.aestheticsRecords?.[idx] ?? null}
              stackTile={props.stackTiles?.[p] ?? null}
              onToggleStack={props.onToggleStack}
              inQuick={Boolean(props.inQuickCollection?.has(idx))}
              getDragIndices={getDragIndices}
              onPick={onPick}
              onContext={onContext}
              onOpen={onOpen}
              onLoaded={onThumbLoaded}
            />,
          );
        }
        return (
          <div key={row.key} className="grid-row" style={{ height: cell, transform: `translate3d(0, ${row.start}px, 0)` }}>
            {cells}
          </div>
        );
      })}
    </div>
  );
}

interface ThumbProps {
  generation: number;
  idx: number;
  entry: Entry;
  /** 修后的版本：原片的路径 / Edited version: its original's path. */
  original: string | null;
  size: number;
  mark: Mark;
  selected: boolean;
  /** Part of a multi-selection (shows a tick). */
  checked: boolean;
  imgVer: number;
  sp: SuperPickyRecord | null;
  /** Token of the bird crop to show instead of the whole frame. */
  birdCrop: string | null;
  ae: AestheticsRecord | null;
  stackTile: StackedTile | null;
  onToggleStack?: (stackId: string) => void;
  inQuick: boolean;
  getDragIndices: (idx: number) => number[];
  onPick: (idx: number, mods: PickMods) => void;
  onContext: (idx: number, x: number, y: number) => void;
  onOpen: (idx: number) => void;
  onLoaded: (idx: number) => void;
}

/**
 * A `thumb://` image that retries while mounted: the backend cancels
 * requests for cells that scrolled away, and a cancel must not stick.
 * Gets the `loaded` class once shown (CSS fades it in).
 */
export function ThumbImage({
  generation,
  idx,
  birdCrop = null,
  onLoaded,
}: {
  generation: number;
  idx: number;
  birdCrop?: string | null;
  onLoaded?: (idx: number) => void;
}) {
  const imgRef = useRef<HTMLImageElement>(null);
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  const failed = useRef(false);
  const retries = useRef(0);
  useLayoutEffect(() => {
    setAttempt(0);
    failed.current = false;
    retries.current = 0;
    window.clearTimeout(timer.current);
    const img = imgRef.current;
    setLoaded(Boolean(img && img.complete && img.naturalWidth > 0));
  }, [generation, idx, birdCrop]);
  useEffect(() => {
    const flush = () => {
      if (!failed.current) return;
      failed.current = false;
      window.clearTimeout(timer.current);
      setAttempt((a) => a + 1);
    };
    retryFlushListeners.add(flush);
    return () => {
      retryFlushListeners.delete(flush);
      window.clearTimeout(timer.current);
    };
  }, []);
  return (
    <img
      ref={imgRef}
      src={thumbUrl(generation, idx, attempt, birdCrop)}
      alt=""
      decoding="async"
      draggable={false}
      className={loaded ? "loaded" : undefined}
      onLoad={() => {
        failed.current = false;
        retries.current = 0;
        setLoaded(true);
        onLoaded?.(idx);
      }}
      onError={() => {
        failed.current = true;
        const delay = RETRY_DELAYS[Math.min(retries.current, RETRY_DELAYS.length - 1)];
        retries.current++;
        window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => {
          failed.current = false;
          setAttempt((a) => a + 1);
        }, delay);
      }}
    />
  );
}

/**
 * A video's poster; while the pointer moves across it, the frame under the
 * pointer from its 12-frame strip (fetched once, on first hover).
 */
function VideoSkim({ generation, idx, onLoaded }: { generation: number; idx: number; onLoaded?: (idx: number) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);
  const [skim, setSkim] = useState<{ frame: number; l: number; t: number; w: number; h: number } | null>(null);
  const requested = useRef(false);
  useEffect(() => {
    requested.current = false;
    setReady(false);
    setSkim(null);
  }, [generation, idx]);
  const request = () => {
    if (requested.current) return;
    requested.current = true;
    const im = new Image();
    im.onload = () => {
      if (isStrip(im.naturalWidth, im.naturalHeight)) setReady(true);
    };
    im.onerror = () => {
      requested.current = false; // cancelled or stale: try again on the next hover
    };
    im.src = stripUrl(generation, idx);
  };
  const move = (e: React.MouseEvent) => {
    const img = box.current?.querySelector("img");
    if (!img || !img.classList.contains("loaded")) return;
    const r = img.getBoundingClientRect();
    const frame = skimFrame(e.clientX - r.left, r.width);
    setSkim((s) =>
      s?.frame === frame ? s : { frame, l: img.offsetLeft, t: img.offsetTop, w: img.offsetWidth, h: img.offsetHeight },
    );
  };
  return (
    <div
      ref={box}
      className="grid-image relative"
      onMouseEnter={(e) => {
        request();
        move(e);
      }}
      onMouseMove={move}
      onMouseLeave={() => setSkim(null)}
    >
      <ThumbImage generation={generation} idx={idx} onLoaded={onLoaded} />
      {ready && skim && (
        <div
          className="pointer-events-none absolute overflow-hidden rounded-[2px]"
          style={{
            left: skim.l,
            top: skim.t,
            width: skim.w,
            height: skim.h,
            backgroundImage: `url("${stripUrl(generation, idx)}")`,
            backgroundSize: `${SKIM_FRAMES * 100}% 100%`,
            backgroundPosition: stripPosition(skim.frame),
          }}
        >
          <div className="absolute bottom-0 left-0 h-0.5 bg-accent" style={{ width: `${((skim.frame + 1) / SKIM_FRAMES) * 100}%` }} />
        </div>
      )}
    </div>
  );
}

/** Round tick in the corner of a photo that is part of a multi-selection. */
export function SelectTick({ small = false }: { small?: boolean }) {
  return (
    <span className={clsx("select-tick", small && "small")}>
      <Check size={small ? "0.5rem" : ICON.xs} strokeWidth={3.5} />
    </span>
  );
}

const Thumb = memo(function Thumb({ generation, idx, entry, original, size, mark, selected, checked, imgVer: _imgVer, sp, birdCrop, ae, stackTile, onToggleStack, inQuick, getDragIndices, onPick, onContext, onOpen, onLoaded }: ThumbProps) {
  const { t } = useTranslation();
  const name = entry.rel.slice(entry.rel.lastIndexOf("/") + 1);
  const stem = name.includes(".") ? name.slice(0, name.lastIndexOf(".")) : name;
  const badge = [entry.ext, ...entry.sidecars].map((e) => e.toUpperCase()).join("+");
  const iaa100 = ae ? Math.round(ae.iaaScore * 100) : null;
  const iqa100 = ae ? Math.round(ae.iqaScore * 100) : null;
  const stack = stackTile?.stack ?? null;
  const isExpandedStack = Boolean(stack && stackTile?.expanded);
  const isFirstInStack = isExpandedStack && stackTile?.stackPos === 0;
  const isLastInStack = isExpandedStack && stack !== null && stackTile?.stackPos === stack.members.length - 1;
  return (
    <div
      className={clsx(
        "grid-cell",
        isExpandedStack && "bg-surface/60",
        isFirstInStack && "rounded-l-lg border-l-2 border-text-secondary/50",
        isLastInStack && "rounded-r-lg border-r-2 border-text-secondary/50",
      )}
      style={{ width: size, height: size }}
      title={entry.rel}
    >
      <div
        draggable
        onDragStart={(e) => {
          if (!selected && !checked) onPick(idx, { meta: false, shift: false });
          e.dataTransfer.setData(DRAG_MIME, JSON.stringify(getDragIndices(idx)));
          e.dataTransfer.effectAllowed = "copyMove";
        }}
        className={clsx(
          "grid-card",
          selected && "selected",
          checked && !selected && "in-selection",
          mark.flag === "reject" && "rejected",
          isExpandedStack && !selected && "ring-1 ring-text-secondary/50",
        )}
        onMouseDown={(e) => onPickDown(e, (m) => picksOn("press", m, checked) && onPick(idx, m))}
        onClick={(e) => onPickDown(e, (m) => picksOn("click", m, checked) && onPick(idx, m))}
        onContextMenu={(e) => {
          e.preventDefault();
          onContext(idx, e.clientX, e.clientY);
        }}
        onDoubleClick={(e) => !e.metaKey && !e.ctrlKey && !e.shiftKey && onOpen(idx)}
      >
        {entry.isVideo ? (
          <VideoSkim generation={generation} idx={idx} onLoaded={onLoaded} />
        ) : (
          <div className="grid-image">
            <ThumbImage generation={generation} idx={idx} birdCrop={birdCrop} onLoaded={onLoaded} />
          </div>
        )}
        {isExpandedStack && (
          <div
            className={clsx(
              "pointer-events-none absolute inset-x-0 top-0 z-10 h-0.5",
              stackTile?.isCover ? "bg-text-primary/80" : "bg-text-tertiary/60",
            )}
          />
        )}
        {checked && <SelectTick />}
        {stack && (
          <button
            type="button"
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              onToggleStack?.(stack.id);
            }}
            title={
              stackTile?.expanded
                ? t("burstStack.expandedPos", { pos: stackTile.stackPos + 1, total: stack.members.length })
                : t("burstStack.badgeTitle", { count: stack.members.length, fps: stack.approxFps })
            }
            className={clsx(
              "tabular absolute top-1.5 z-10 flex h-5 items-center gap-1 rounded px-1.5 text-2xs font-semibold leading-none transition-colors",
              checked ? "left-7" : "left-1.5",
              stackTile?.expanded
                ? stackTile.isCover
                  ? "bg-white/90 text-black hover:bg-white"
                  : "border border-border-color bg-black/75 text-white/90 hover:bg-black/90"
                : "border border-border-color bg-black/75 text-white/90 hover:bg-white/90 hover:text-black",
            )}
          >
            <Layers size={ICON.xs} />
            <span>
              {stackTile?.expanded
                ? `${stackTile.stackPos + 1}/${stack.members.length}`
                : `×${stack.members.length}`}
            </span>
          </button>
        )}
        {entry.isVideo && (
          <span
            className={clsx(
              "pointer-events-none absolute top-1.5 flex h-5 w-5 items-center justify-center rounded bg-black/65 text-white/90",
              checked ? "left-7" : "left-1.5",
            )}
            aria-label={t("common.video")}
          >
            <Film size={ICON.xs} />
          </span>
        )}
        {sp && (sp.picked || sp.isFlying) && (
          <div className="pointer-events-none absolute top-1.5 right-1.5 flex items-center gap-1">
            {sp.picked && (
              <span className="flex h-4 w-4 items-center justify-center rounded-full bg-black/65 text-white/90" title={t("sp.picked")}>
                <Crown size={ICON.xs} />
              </span>
            )}
            {sp.isFlying && (
              <span className="flex h-4 w-4 items-center justify-center rounded-full bg-black/65 text-white/90" title={t("sp.flying")}>
                <Feather size={ICON.xs} />
              </span>
            )}
          </div>
        )}
        {ae && iaa100 !== null && iqa100 !== null && (
          <div
            className="pointer-events-none absolute right-1.5 bottom-[1.625rem] flex items-center gap-1 rounded bg-black/70 px-1.5 py-0.5 text-2xs font-medium tabular-nums text-white/90"
            title={`${t("aesthetics.iaaLabel")}: ${(ae.iaaScore * 100).toFixed(1)} · ${t("aesthetics.iqaLabel")}: ${(ae.iqaScore * 100).toFixed(1)}`}
          >
            <span className={iaa100 >= 75 ? "font-semibold text-warning" : undefined}>
              {t("aesthetics.gridIaaShort")} {iaa100}
            </span>
            <span className="text-white/40">·</span>
            <span>
              {t("aesthetics.gridIqaShort")} {iqa100}
            </span>
          </div>
        )}
        <div className="grid-caption">
          {!entry.isVideo && (
            <span className="stars" aria-label={`${mark.rating} stars`}>
              {"★".repeat(mark.rating)}
              <span className="off">{"★".repeat(5 - mark.rating)}</span>
            </span>
          )}
          {!entry.isVideo && mark.label && <span className={`label-dot label-${mark.label}`} />}
          <span className="name">{stem}</span>
          {original && <EditedTag original={original} />}
          {entry.hasDop && (
            <span
              className="shrink-0 rounded bg-info/20 px-1 py-px text-2xs font-semibold leading-tight text-info"
              title="DxO (.dop)"
            >
              DOP
            </span>
          )}
          <span className="badge">{badge}</span>
          {inQuick && (
            <span title={t("collections.quick")}>
              <Bookmark size={ICON.xs} className="shrink-0 fill-warning text-warning" />
            </span>
          )}
          {!entry.isVideo && mark.flag === "pick" && <FlagIcon size={ICON.xs} className="shrink-0 fill-pick text-pick" />}
          {!entry.isVideo && mark.flag === "reject" && <X size={ICON.xs} strokeWidth={2.5} className="shrink-0 text-reject" />}
        </div>
      </div>
    </div>
  );
});
