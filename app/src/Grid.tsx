import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Entry, setVisible, thumbUrl } from "./api";

const OVERSCAN_ROWS = 3;
const RETRY_MS = 150;
const ROW_ASPECT = 0.8;

interface GridProps {
  generation: number;
  entries: Entry[];
  cellSize: number;
  scrollRef: React.RefObject<HTMLDivElement | null>;
  /** Called once per index the first time its thumbnail is shown. */
  onThumbLoaded: (idx: number) => void;
  /** Called on first layout of a folder with how many cells fill the viewport. */
  onFirstScreen: (count: number) => void;
}

export function Grid({ generation, entries, cellSize, scrollRef, onThumbLoaded, onFirstScreen }: GridProps) {
  const [width, setWidth] = useState(0);
  const [height, setHeight] = useState(0);

  useLayoutEffect(() => {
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
  const cell = width > 0 ? Math.floor(width / cols) : cellSize;
  // Cells are a bit wider than tall: most frames are 3:2 landscape, plus a caption.
  const rowH = Math.round(cell * ROW_ASPECT);
  const rowCount = Math.ceil(entries.length / cols);

  const v = useVirtualizer({
    count: rowCount,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => rowH,
    paddingStart: 4,
    paddingEnd: 4,
    overscan: OVERSCAN_ROWS,
  });

  useLayoutEffect(() => {
    v.measure();
  }, [rowH, v]);

  // New folder: back to the top, report how many cells make the first screen.
  useLayoutEffect(() => {
    scrollRef.current?.scrollTo({ top: 0 });
  }, [generation, scrollRef]);
  const reportedGen = useRef(-1);
  useEffect(() => {
    if (width === 0 || height === 0 || reportedGen.current === generation) return;
    reportedGen.current = generation;
    onFirstScreen(Math.min(entries.length, Math.ceil(height / rowH) * cols));
  }, [generation, width, height, rowH, cols, entries.length, onFirstScreen]);

  const rows = v.getVirtualItems();
  const firstRow = rows.length ? rows[0].index : 0;
  const lastRow = rows.length ? rows[rows.length - 1].index : -1;
  const firstIdx = firstRow * cols;
  const lastIdx = Math.min(entries.length - 1, (lastRow + 1) * cols - 1);

  // Tell the backend what is mounted so it can drop work for cells that left.
  useLayoutEffect(() => {
    if (lastIdx >= firstIdx) void setVisible(generation, firstIdx, lastIdx);
  }, [generation, firstIdx, lastIdx]);

  return (
    <div style={{ height: v.getTotalSize(), position: "relative", width: "100%" }}>
      {rows.map((row) => {
        const start = row.index * cols;
        const cells = [];
        for (let c = 0; c < cols; c++) {
          const idx = start + c;
          if (idx >= entries.length) break;
          cells.push(
            <Thumb key={idx} generation={generation} idx={idx} entry={entries[idx]} width={cell} height={rowH} onLoaded={onThumbLoaded} />,
          );
        }
        return (
          <div
            key={row.key}
            className="grid-row"
            style={{ height: rowH, transform: `translateY(${row.start}px)` }}
          >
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
  width: number;
  height: number;
  onLoaded: (idx: number) => void;
}

const Thumb = memo(function Thumb({ generation, idx, entry, width, height, onLoaded }: ThumbProps) {
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const name = entry.rel.slice(entry.rel.lastIndexOf("/") + 1);
  return (
    <div className="grid-cell" style={{ width, height }} title={entry.rel}>
      <div className="grid-card">
        <div className="grid-image">
          <img
            src={thumbUrl(generation, idx, attempt)}
            decoding="async"
            draggable={false}
            className={loaded ? "loaded" : undefined}
            onLoad={() => {
              setLoaded(true);
              onLoaded(idx);
            }}
            onError={() => {
              // Cancelled because it scrolled away; we are still mounted, so retry.
              timer.current = window.setTimeout(() => setAttempt((a) => a + 1), RETRY_MS);
            }}
          />
        </div>
        <div className="grid-caption">
          <span className="name">{name}</span>
          <span className="badge ml-auto">{entry.ext.toUpperCase()}</span>
        </div>
      </div>
    </div>
  );
});
