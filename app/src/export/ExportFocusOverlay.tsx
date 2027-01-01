import type { FocusBox, FocusInfo } from "../api";

interface Props {
  info: FocusInfo;
  /** 预览里整张图片的 CSS 尺寸 / CSS size of the whole picture in the preview. */
  width: number;
  height: number;
  /** 彩色线宽，见 `previewLine` / coloured line width, see `previewLine`. */
  line: number;
  /** 预览里裁剪画面的长边 / long edge of the cropped picture in the preview. */
  long: number;
}

/**
 * 导出对焦框的预览：数值与 `src-tauri/src/focus_draw.rs` 一致，改一处要改两处。
 * 看图界面用的是另一个组件 `FocusOverlay`。
 * Preview of the exported focus box: same numbers as `focus_draw.rs`, keep them in step.
 * The viewer uses the separate `FocusOverlay`.
 */
export function ExportFocusOverlay({ info, width, height, line, long }: Props) {
  if (width <= 0 || height <= 0 || line <= 0) return null;
  return (
    <svg
      aria-hidden
      className="pointer-events-none absolute inset-0 h-full w-full overflow-visible"
      viewBox={`0 0 ${width} ${height}`}
    >
      {info.boxes.map((b, i) => (
        <Box key={i} box={b} width={width} height={height} line={line} long={long} />
      ))}
    </svg>
  );
}

function Box({ box, width, height, line, long }: Omit<Props, "info"> & { box: FocusBox }) {
  const bw = box.w > 0 ? Math.max(box.w * width, long * 0.012) : long * 0.03;
  const bh = box.h > 0 ? Math.max(box.h * height, long * 0.012) : long * 0.03;
  const cx = box.x * width;
  const cy = box.y * height;
  const x0 = cx - bw / 2;
  const y0 = cy - bh / 2;
  const x1 = cx + bw / 2;
  const y1 = cy + bh / 2;
  const subject = box.kind === "subject";
  const eye = box.kind === "eye";
  const color = subject
    ? "white"
    : eye
      ? "var(--color-info)"
      : box.focused
        ? "var(--color-success)"
        : "var(--color-warning)";
  const dash = subject || (!eye && !box.focused) ? `${line * 4} ${line * 3}` : undefined;
  const ax = Math.max(bw * 0.2, line * 4);
  const ay = Math.max(bh * 0.2, line * 4);
  const edges = subject
    ? `M ${x0} ${y0} H ${x1} V ${y1} H ${x0} Z`
    : [
        `M ${x0} ${y0 + ay} V ${y0} H ${x0 + ax}`,
        `M ${x1 - ax} ${y0} H ${x1} V ${y0 + ay}`,
        `M ${x1} ${y1 - ay} V ${y1} H ${x1 - ax}`,
        `M ${x0 + ax} ${y1} H ${x0} V ${y1 - ay}`,
      ].join(" ");
  const gap = line * 2.5;
  const tick = line * 5;
  const cross =
    eye || subject
      ? ""
      : `M ${cx - tick} ${cy} H ${cx - gap} M ${cx + gap} ${cy} H ${cx + tick} ` +
        `M ${cx} ${cy - tick} V ${cy - gap} M ${cx} ${cy + gap} V ${cy + tick}`;

  // 两层半透明黑叠成柔和的阴影，再画彩色细线 / two translucent black layers, then the line
  const layers: [number, string, number][] = [
    [3.2, "black", 0.1],
    [2, "black", 0.22],
    [1, color, 1],
  ];
  return (
    <g fill="none" strokeLinecap="square" strokeLinejoin="miter">
      {layers.map(([k, stroke, opacity]) => (
        <g key={k} style={{ stroke }} strokeWidth={line * k} opacity={opacity}>
          <path d={edges} strokeDasharray={dash} />
          {cross && <path d={cross} />}
        </g>
      ))}
    </g>
  );
}
