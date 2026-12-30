import type { CSSProperties } from "react";

/**
 * 单图里图片和覆盖层共用的位置样式：按原图尺寸摆在视口中央，再平移、缩放。
 *
 * 不能用 `will-change: transform` 或 3D 变换：Chromium 会把图层固定成一张原图大小的位图
 * （约 8000×5500），缩小时也不重画，Windows 上超出合成内存后整个窗口缺块（issue #203、#204）。
 *
 * Where the loupe puts the picture and its overlays: at the picture's own size,
 * centred in the view, then moved and scaled. No `will-change: transform` and
 * no 3D transform: Chromium would keep a fixed full-size bitmap for the layer
 * whatever the scale, and on Windows parts of the window stop being painted.
 */
export function pictureLayerStyle(w: number, h: number, scale: number, x: number, y: number): CSSProperties {
  return {
    width: w,
    height: h,
    marginLeft: -w / 2,
    marginTop: -h / 2,
    transform: `translate(${x}px, ${y}px) scale(${scale})`,
  };
}
