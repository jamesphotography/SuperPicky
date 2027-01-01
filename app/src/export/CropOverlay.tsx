import { useRef, type ReactNode } from "react";
import clsx from "clsx";
import { dragCropHandle, type CropHandle, type CropSpec } from "./cropMath";

interface Props {
  crop: CropSpec;
  aspectRatio: number | null;
  photoW: number;
  photoH: number;
  /** Show a dense horizon-leveling grid (e.g. while adjusting the straighten slider). */
  showFineGrid?: boolean;
  /** Rendered inside the cropped rectangle (e.g. live watermark preview). */
  watermarkOverlay?: ReactNode;
  onChange: (next: CropSpec) => void;
}

const CORNER_HANDLES: { id: CropHandle; cls: string; cursor: string }[] = [
  { id: "nw", cls: "-top-1.5 -left-1.5", cursor: "cursor-nwse-resize" },
  { id: "ne", cls: "-top-1.5 -right-1.5", cursor: "cursor-nesw-resize" },
  { id: "sw", cls: "-bottom-1.5 -left-1.5", cursor: "cursor-nesw-resize" },
  { id: "se", cls: "-bottom-1.5 -right-1.5", cursor: "cursor-nwse-resize" },
];

const EDGE_HANDLES: { id: CropHandle; cls: string; cursor: string }[] = [
  { id: "n", cls: "-top-1 left-3 right-3 h-2", cursor: "cursor-ns-resize" },
  { id: "s", cls: "-bottom-1 left-3 right-3 h-2", cursor: "cursor-ns-resize" },
  { id: "w", cls: "-left-1 top-3 bottom-3 w-2", cursor: "cursor-ew-resize" },
  { id: "e", cls: "-right-1 top-3 bottom-3 w-2", cursor: "cursor-ew-resize" },
];

export function CropOverlay({
  crop,
  aspectRatio,
  photoW,
  photoH,
  showFineGrid = false,
  watermarkOverlay,
  onChange,
}: Props) {
  const rootRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{
    pointerId: number;
    handle: CropHandle;
    startX: number;
    startY: number;
    startCrop: CropSpec;
    rectW: number;
    rectH: number;
  } | null>(null);

  const startDrag = (handle: CropHandle) => (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const root = rootRef.current;
    if (!root) return;
    const r = root.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      pointerId: e.pointerId,
      handle,
      startX: e.clientX,
      startY: e.clientY,
      startCrop: crop,
      rectW: r.width,
      rectH: r.height,
    };
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const d = dragRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    e.stopPropagation();
    const dx = (e.clientX - d.startX) / d.rectW;
    const dy = (e.clientY - d.startY) / d.rectH;
    onChange(dragCropHandle(d.startCrop, d.handle, dx, dy, aspectRatio, photoW, photoH));
  };

  const endDrag = (e: React.PointerEvent) => {
    const d = dragRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    e.stopPropagation();
    dragRef.current = null;
  };

  const leftPct = crop.x * 100;
  const topPct = crop.y * 100;
  const widthPct = crop.w * 100;
  const heightPct = crop.h * 100;
  const rightPct = Math.max(0, 100 - leftPct - widthPct);
  const bottomPct = Math.max(0, 100 - topPct - heightPct);

  const gridLines = showFineGrid ? [12.5, 25, 37.5, 50, 62.5, 75, 87.5] : [33.333, 66.667];

  return (
    <div
      ref={rootRef}
      className="absolute inset-0 select-none"
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
    >
      {/* 4 dark scrim bars outside the crop rectangle */}
      <div className="pointer-events-none absolute top-0 right-0 left-0 bg-black/60" style={{ height: `${topPct}%` }} />
      <div
        className="pointer-events-none absolute right-0 bottom-0 left-0 bg-black/60"
        style={{ height: `${bottomPct}%` }}
      />
      <div
        className="pointer-events-none absolute left-0 bg-black/60"
        style={{ top: `${topPct}%`, height: `${heightPct}%`, width: `${leftPct}%` }}
      />
      <div
        className="pointer-events-none absolute right-0 bg-black/60"
        style={{ top: `${topPct}%`, height: `${heightPct}%`, width: `${rightPct}%` }}
      />

      {/* Interactive crop box */}
      <div
        onPointerDown={startDrag("move")}
        className="absolute cursor-move border border-white/90 shadow-sm"
        style={{
          left: `${leftPct}%`,
          top: `${topPct}%`,
          width: `${widthPct}%`,
          height: `${heightPct}%`,
        }}
      >
        {/* Composition / horizon-leveling grid */}
        {gridLines.map((pct) => (
          <div key={`v-${pct}`}>
            <div
              className={clsx(
                "pointer-events-none absolute top-0 bottom-0 w-px",
                showFineGrid && pct === 50 ? "bg-warning/70" : "bg-white/35",
              )}
              style={{ left: `${pct}%` }}
            />
            <div
              className={clsx(
                "pointer-events-none absolute right-0 left-0 h-px",
                showFineGrid && pct === 50 ? "bg-warning/70" : "bg-white/35",
              )}
              style={{ top: `${pct}%` }}
            />
          </div>
        ))}

        {/* Live watermark preview anchored to the cropped frame */}
        {watermarkOverlay}

        {/* Edge drag zones */}
        {EDGE_HANDLES.map((h) => (
          <div
            key={h.id}
            onPointerDown={startDrag(h.id)}
            className={clsx("absolute z-10", h.cls, h.cursor)}
          />
        ))}

        {/* Corner drag handles */}
        {CORNER_HANDLES.map((h) => (
          <div
            key={h.id}
            onPointerDown={startDrag(h.id)}
            className={clsx(
              "absolute z-20 h-3.5 w-3.5 rounded-sm border border-black/70 bg-white shadow",
              h.cls,
              h.cursor,
            )}
          />
        ))}
      </div>
    </div>
  );
}
