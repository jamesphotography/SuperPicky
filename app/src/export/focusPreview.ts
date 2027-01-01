import type { FocusInfo } from "../api";

/**
 * 拉直预览里的对焦框：中心随图片一起转和放大，框本身保持水平，和导出结果（`focus_draw.rs`）一致。
 * Focus boxes for the straightened preview: centres turn and scale with the picture while the
 * boxes stay level, as the export draws them (`focus_draw.rs`).
 */
export function straightenFocus(
  info: FocusInfo,
  angleDeg: number,
  scale: number,
  width: number,
  height: number,
): FocusInfo {
  if (angleDeg === 0 || width <= 0 || height <= 0) return info;
  const rad = (angleDeg * Math.PI) / 180;
  const sin = Math.sin(rad);
  const cos = Math.cos(rad);
  return {
    ...info,
    boxes: info.boxes.map((b) => {
      const dx = (b.x - 0.5) * width;
      const dy = (b.y - 0.5) * height;
      return {
        ...b,
        x: 0.5 + ((dx * cos - dy * sin) * scale) / width,
        y: 0.5 + ((dx * sin + dy * cos) * scale) / height,
        w: b.w * scale,
        h: b.h * scale,
      };
    }),
  };
}

/**
 * 预览里的线宽：导出时是长边的 1/1600（至少 1px），再按预览里裁剪画面的大小缩放。
 * Preview line width: the export uses 1/1600 of its long edge (1px at least); scale that to the
 * size the cropped picture has in the preview.
 */
export function previewLine(exportLong: number, previewLong: number): number {
  if (exportLong <= 0) return previewLong / 1600;
  return (Math.max(1, exportLong / 1600) * previewLong) / exportLong;
}
