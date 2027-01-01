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

/** 点击缩放的动画时长（毫秒）/ Length of the click-zoom animation, ms. */
export const ANIM_MS = 160;

/**
 * 点击缩放时图片的过渡动画；Windows 上不用，直接切换。
 *
 * 动画进行时 Chromium 会给图片单独建一个原图大小的合成图层，显存不够就画不出来，
 * 照片会消失（issue #203，限制显存后复现）。macOS 用 WebKit，保留动画。
 *
 * The picture's click-zoom animation; none on Windows, where it switches at once.
 * While it runs, Chromium gives the picture its own full-size compositor layer
 * and, short of GPU memory, paints nothing (issue #203, reproduced with limited
 * GPU memory). macOS uses WebKit and keeps the animation.
 *
 * @param animate 正在做点击缩放 / a click zoom is under way
 * @param isWindows 是否在 Windows 上 / whether the app runs on Windows
 * @returns CSS transition，不要动画时为 undefined / the CSS transition, or undefined for none
 */
export function pictureTransition(animate: boolean, isWindows: boolean): string | undefined {
  return animate && !isWindows ? `transform ${ANIM_MS}ms cubic-bezier(0.2, 0, 0, 1)` : undefined;
}
