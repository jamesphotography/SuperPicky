import clsx from "clsx";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  DEFAULT_LEFT_REM,
  DEFAULT_RIGHT_REM,
  clampPanelWidth,
  defaultPanelWidth,
  panelWidthBounds,
  type PanelSide,
} from "./panelLayout";
import { ICON } from "./ui";

/**
 * Arranges the panels. Each layout only decides where the same panels go,
 * so adding the XnView-style layout later is a new case here, not a rewrite
 * (Design.md §2.3).
 */
export type LayoutId = "lightroom";

interface Props {
  layout: LayoutId;
  showLeft: boolean;
  showRight: boolean;
  /** Custom panel widths in rem (default 16rem / 18.75rem). */
  leftWidth?: number;
  rightWidth?: number;
  onLeftWidthChange?: (rem: number) => void;
  onRightWidthChange?: (rem: number) => void;
  /** Edge handles that collapse/expand the side panels (hidden in focus mode). */
  handles: boolean;
  /** 右侧没有面板时设为 false / False where there is no right panel. */
  rightHandle?: boolean;
  onToggleLeft: () => void;
  onToggleRight: () => void;
  left: ReactNode;
  center: ReactNode;
  right: ReactNode;
  /** Floats over the center panel (dev HUD). */
  overlay?: ReactNode;
}

function EdgeHandle({ side, open, label, onClick }: { side: PanelSide; open: boolean; label: string; onClick: () => void }) {
  // 平时就看得见，不必先把鼠标移过来 / Visible without hovering first.
  // The arrow points the way the panel moves when clicked.
  const Icon = (side === "left") === open ? ChevronLeft : ChevronRight;
  return (
    <button
      type="button"
      tabIndex={-1}
      aria-label={label}
      title={label}
      onClick={onClick}
      className={clsx(
        "absolute top-1/2 z-20 flex h-20 w-3.5 -translate-y-1/2 items-center justify-center bg-text-primary/20 text-text-primary opacity-60 transition hover:bg-accent hover:text-button-text hover:opacity-100",
        side === "left" ? "left-0 rounded-r-md" : "right-0 rounded-l-md",
      )}
    >
      <Icon size={ICON.xs} />
    </button>
  );
}

interface ResizeHandleProps {
  side: PanelSide;
  active: boolean;
  valueRem: number;
  label: string;
  onPointerDown: (e: ReactPointerEvent<HTMLDivElement>) => void;
  onDoubleClick: () => void;
  onKeyDown: (e: ReactKeyboardEvent<HTMLDivElement>) => void;
}

/**
 * 嵌在面板 6px 缝隙里的拖拽分隔条：静止时不占额外宽度，悬停/拖拽时高亮，双击恢复默认宽度。
 * Drag separator placed inside the 6px seam between panels; highlights on hover/drag, double-click resets.
 */
function ResizeHandle({ side, active, valueRem, label, onPointerDown, onDoubleClick, onKeyDown }: ResizeHandleProps) {
  const { min, max } = panelWidthBounds(side);
  return (
    <div
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label={label}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={Math.round(valueRem * 10) / 10}
      title={label}
      onPointerDown={onPointerDown}
      onDoubleClick={onDoubleClick}
      onKeyDown={onKeyDown}
      className="group relative flex w-1.5 shrink-0 cursor-col-resize items-stretch justify-center select-none outline-none focus-visible:ring-1 focus-visible:ring-accent"
    >
      <span
        className={clsx(
          "my-2 w-0.5 rounded-full transition-colors",
          active ? "bg-accent" : "bg-transparent group-hover:bg-accent/70 group-focus-visible:bg-accent/70",
        )}
      />
    </div>
  );
}

function rootFontPx(): number {
  if (typeof window === "undefined") return 16;
  const px = parseFloat(window.getComputedStyle(document.documentElement).fontSize);
  return Number.isFinite(px) && px > 0 ? px : 16;
}

export function Workspace({
  showLeft,
  showRight,
  leftWidth = DEFAULT_LEFT_REM,
  rightWidth = DEFAULT_RIGHT_REM,
  onLeftWidthChange,
  onRightWidthChange,
  handles,
  rightHandle = true,
  onToggleLeft,
  onToggleRight,
  left,
  center,
  right,
  overlay,
}: Props) {
  const { t } = useTranslation();
  const containerRef = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState<{ side: PanelSide; width: number } | null>(null);
  const dragRef = useRef<{
    side: PanelSide;
    startX: number;
    startRem: number;
    currentRem: number;
    otherRem: number;
    containerRem: number;
    pxPerRem: number;
  } | null>(null);

  const effectiveLeft = dragging?.side === "left" ? dragging.width : clampPanelWidth("left", leftWidth);
  const effectiveRight = dragging?.side === "right" ? dragging.width : clampPanelWidth("right", rightWidth);

  const commitWidth = useCallback(
    (side: PanelSide, rem: number) => {
      if (side === "left") onLeftWidthChange?.(rem);
      else onRightWidthChange?.(rem);
    },
    [onLeftWidthChange, onRightWidthChange],
  );

  useEffect(() => {
    if (!dragging) return;
    const prevCursor = document.body.style.cursor;
    const prevSelect = document.body.style.userSelect;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";

    const onMove = (e: PointerEvent) => {
      const state = dragRef.current;
      if (!state) return;
      const deltaRem = (e.clientX - state.startX) / state.pxPerRem;
      const raw = state.side === "left" ? state.startRem + deltaRem : state.startRem - deltaRem;
      const next = clampPanelWidth(state.side, raw, state.containerRem, state.otherRem);
      state.currentRem = next;
      setDragging((cur) => (cur && cur.width === next ? cur : { side: state.side, width: next }));
    };

    const finish = () => {
      const state = dragRef.current;
      dragRef.current = null;
      setDragging(null);
      if (state) commitWidth(state.side, state.currentRem);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
    return () => {
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevSelect;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
    };
  }, [dragging !== null, commitWidth]);

  const startDrag = useCallback(
    (side: PanelSide, e: ReactPointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const pxPerRem = rootFontPx();
      const containerRem = containerRef.current ? containerRef.current.clientWidth / pxPerRem : 0;
      const startRem = side === "left" ? clampPanelWidth("left", leftWidth) : clampPanelWidth("right", rightWidth);
      const otherRem =
        side === "left"
          ? showRight
            ? clampPanelWidth("right", rightWidth)
            : 0
          : showLeft
            ? clampPanelWidth("left", leftWidth)
            : 0;
      dragRef.current = {
        side,
        startX: e.clientX,
        startRem,
        currentRem: startRem,
        otherRem,
        containerRem,
        pxPerRem,
      };
      setDragging({ side, width: startRem });
    },
    [leftWidth, rightWidth, showLeft, showRight],
  );

  const handleKeyDown = useCallback(
    (side: PanelSide, e: ReactKeyboardEvent<HTMLDivElement>) => {
      // 不让窗口级的快捷键再处理这次按键 / Keep the window-level shortcuts from acting on this key too.
      if (e.key === "Home" || e.key === "ArrowLeft" || e.key === "ArrowRight") e.stopPropagation();
      if (e.key === "Home") {
        e.preventDefault();
        commitWidth(side, defaultPanelWidth(side));
        return;
      }
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      e.preventDefault();
      const pxPerRem = rootFontPx();
      const containerRem = containerRef.current ? containerRef.current.clientWidth / pxPerRem : undefined;
      const current = side === "left" ? effectiveLeft : effectiveRight;
      const other = side === "left" ? (showRight ? effectiveRight : 0) : showLeft ? effectiveLeft : 0;
      const step = e.key === "ArrowRight" ? 1 : -1;
      const delta = side === "left" ? step : -step;
      commitWidth(side, clampPanelWidth(side, current + delta, containerRem, other));
    },
    [commitWidth, effectiveLeft, effectiveRight, showLeft, showRight],
  );

  const maxSidePct = showLeft && showRight ? "40%" : "60%";

  return (
    <div ref={containerRef} className="flex min-h-0 flex-1">
      {showLeft && (
        <>
          <aside
            style={{ width: `${effectiveLeft}rem`, maxWidth: maxSidePct }}
            className="shrink-0 overflow-hidden rounded-lg bg-bg-secondary"
          >
            {left}
          </aside>
          <ResizeHandle
            side="left"
            active={dragging?.side === "left"}
            valueRem={effectiveLeft}
            label={t("keys.resizeLeftPanel")}
            onPointerDown={(e) => startDrag("left", e)}
            onDoubleClick={() => commitWidth("left", DEFAULT_LEFT_REM)}
            onKeyDown={(e) => handleKeyDown("left", e)}
          />
        </>
      )}
      <main className="relative min-w-0 flex-1 overflow-hidden rounded-lg bg-bg-secondary">
        {center}
        {overlay}
        {handles && <EdgeHandle side="left" open={showLeft} label={t("keys.toggleLeftPanel")} onClick={onToggleLeft} />}
        {handles && rightHandle && <EdgeHandle side="right" open={showRight} label={t("keys.toggleRightPanel")} onClick={onToggleRight} />}
      </main>
      {showRight && (
        <>
          <ResizeHandle
            side="right"
            active={dragging?.side === "right"}
            valueRem={effectiveRight}
            label={t("keys.resizeRightPanel")}
            onPointerDown={(e) => startDrag("right", e)}
            onDoubleClick={() => commitWidth("right", DEFAULT_RIGHT_REM)}
            onKeyDown={(e) => handleKeyDown("right", e)}
          />
          <aside
            style={{ width: `${effectiveRight}rem`, maxWidth: maxSidePct }}
            className="shrink-0 overflow-hidden rounded-lg bg-bg-secondary"
          >
            {right}
          </aside>
        </>
      )}
    </div>
  );
}
