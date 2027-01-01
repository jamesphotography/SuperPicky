import type { Zoom } from "./Loupe";

/** 为一张照片定下的缩放比例 / The zoom ratio settled for one photo. */
export interface HeldZoom {
  zoom: Zoom;
  w: number;
  h: number;
  dpr: number;
  /** 相对 1:1 实际像素 / Relative to 1:1 physical pixels. */
  ratio: number;
}

/**
 * 缩放时定下比例，之后窗口或侧栏变化都不重算，照片大小和百分比保持不变（issue #203）。
 * 只有换了缩放、照片的真实尺寸刚读到、或移到像素密度不同的屏幕时才重新计算。
 * 「适合」跟随窗口，不在这里处理。
 *
 * Settles the ratio when the zoom is chosen and keeps it while the window or a
 * panel changes size, so the picture and its percentage stay put (issue #203).
 * Worked out again only for a new zoom, once the photo's real size is known, or
 * on a screen with another pixel density. "Fit" follows the window instead.
 *
 * @param prev 这张照片上次的结果 / the previous result for this photo
 * @param now 当前缩放、照片尺寸、屏幕像素比，以及「适合窗口」的比例 / current zoom, photo size, pixel ratio and the ratio that fits the window
 * @returns 定下的比例；「适合」时为 null / the settled ratio, or null for "fit"
 */
export function holdZoom(
  prev: HeldZoom | null,
  now: { zoom: Zoom; image: { w: number; h: number }; dpr: number; fitRatio: number },
): HeldZoom | null {
  const { zoom, image, dpr, fitRatio } = now;
  if (zoom === "fit") return null;
  const same = prev !== null && prev.w === image.w && prev.h === image.h && prev.dpr === dpr;
  if (same && prev.zoom === zoom) return prev;
  // Never below fit, unless the window has outgrown the picture: then zooming out must not enlarge it.
  const floor = same ? Math.min(fitRatio, prev.ratio) : fitRatio;
  // Never shrink when pressing Z on small images / small drone DNG embedded previews.
  const ratio = zoom === "full" ? Math.max(1, fitRatio * 2) : Math.max(floor, zoom);
  return { zoom, w: image.w, h: image.h, dpr, ratio };
}
