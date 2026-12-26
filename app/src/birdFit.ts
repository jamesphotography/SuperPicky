import type { Rect } from "./birdLift";

/**
 * 「适合鸟」的显示比例：让 `rect` 正好放进视图，不小于整张画面，不超过 1:1（再大只会变糊）。
 * CSS scale that fits `rect` (normalized) in the view: never smaller than the whole picture,
 * never past one image pixel per screen pixel, where it would only blur.
 */
export function birdFitScale(rect: Rect, image: { w: number; h: number }, box: { w: number; h: number }, oneToOne: number): number {
  const whole = Math.min(box.w / image.w, box.h / image.h);
  const bird = Math.min(box.w / (rect[2] * image.w), box.h / (rect[3] * image.h));
  return Math.max(whole, Math.min(bird, oneToOne));
}

export const rectCenter = (r: Rect) => ({ x: r[0] + r[2] / 2, y: r[1] + r[3] / 2 });
