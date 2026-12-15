import type { FocusBox, FocusInfo } from "./api";

interface Props {
  info: FocusInfo;
  /** Current rendered width and height of the image in CSS pixels. */
  width: number;
  height: number;
}

/**
 * Viewfinder-style autofocus overlay aligned directly to the rendered image box.
 * Uses corner brackets + a hollow micro-crosshair with a dark halo so bird-eye
 * detail stays unobstructed on both bright sky and dark foliage.
 */
export function FocusOverlay({ info, width, height }: Props) {
  if (width <= 0 || height <= 0 || info.boxes.length === 0) return null;

  return (
    <svg
      aria-hidden
      className="pointer-events-none absolute inset-0 h-full w-full overflow-visible"
      viewBox={`0 0 ${width} ${height}`}
    >
      {info.boxes.map((b, i) => (
        <BoxShape key={i} box={b} width={width} height={height} />
      ))}
    </svg>
  );
}

function BoxShape({ box, width, height }: { box: FocusBox; width: number; height: number }) {
  const cx = box.x * width;
  const cy = box.y * height;
  const fallback = Math.max(24, Math.min(width, height) * 0.045);
  const bw = box.w > 0 ? Math.max(18, box.w * width) : fallback;
  const bh = box.h > 0 ? Math.max(18, box.h * height) : fallback;
  const x0 = cx - bw / 2;
  const y0 = cy - bh / 2;
  const x1 = cx + bw / 2;
  const y1 = cy + bh / 2;

  if (box.kind === "subject") {
    return (
      <g>
        <rect
          x={x0}
          y={y0}
          width={bw}
          height={bh}
          rx={3}
          fill="none"
          stroke="rgba(0,0,0,0.55)"
          strokeWidth={2.5}
          strokeDasharray="5 4"
          vectorEffect="non-scaling-stroke"
        />
        <rect
          x={x0}
          y={y0}
          width={bw}
          height={bh}
          rx={3}
          fill="none"
          stroke="rgba(255,255,255,0.78)"
          strokeWidth={1.25}
          strokeDasharray="5 4"
          vectorEffect="non-scaling-stroke"
        />
      </g>
    );
  }

  const isEye = box.kind === "eye";
  const color = isEye ? "var(--color-info)" : box.focused ? "var(--color-success)" : "var(--color-warning)";
  const strokeW = isEye ? 1.5 : 2;
  const haloW = strokeW + 2;
  const dash = !isEye && !box.focused ? "4 3" : undefined;

  const armX = Math.min(22, Math.max(6, bw * 0.28));
  const armY = Math.min(22, Math.max(6, bh * 0.28));
  const corners = [
    `M ${x0} ${y0 + armY} L ${x0} ${y0} L ${x0 + armX} ${y0}`,
    `M ${x1 - armX} ${y0} L ${x1} ${y0} L ${x1} ${y0 + armY}`,
    `M ${x1} ${y1 - armY} L ${x1} ${y1} L ${x1 - armX} ${y1}`,
    `M ${x0 + armX} ${y1} L ${x0} ${y1} L ${x0} ${y1 - armY}`,
  ].join(" ");

  // Hollow micro-crosshair at the center so the exact focus pixel stays visible.
  const gap = 2.5;
  const tick = 5.5;
  const cross = [
    `M ${cx - tick} ${cy} L ${cx - gap} ${cy}`,
    `M ${cx + gap} ${cy} L ${cx + tick} ${cy}`,
    `M ${cx} ${cy - tick} L ${cx} ${cy - gap}`,
    `M ${cx} ${cy + gap} L ${cx} ${cy + tick}`,
  ].join(" ");

  return (
    <g strokeLinecap="square" strokeLinejoin="miter" fill="none">
      <path d={corners} stroke="rgba(0,0,0,0.65)" strokeWidth={haloW} strokeDasharray={dash} vectorEffect="non-scaling-stroke" />
      <path d={corners} style={{ stroke: color }} strokeWidth={strokeW} strokeDasharray={dash} vectorEffect="non-scaling-stroke" />
      {!isEye && (
        <>
          <path d={cross} stroke="rgba(0,0,0,0.65)" strokeWidth={2.5} vectorEffect="non-scaling-stroke" />
          <path d={cross} style={{ stroke: color }} strokeWidth={1.25} vectorEffect="non-scaling-stroke" />
        </>
      )}
    </g>
  );
}
