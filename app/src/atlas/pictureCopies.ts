/** 画视频时用的照片副本：缩小的、模糊的，每张只做一次 / Copies of photos for painting videos, small or blurred, each made once. */
import type { Picture } from "./shareCardPaint";

function copy(from: Picture, edge: number): HTMLCanvasElement {
  const k = edge / Math.max(from.width, from.height);
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(from.width * k));
  c.height = Math.max(1, Math.round(from.height * k));
  const g = c.getContext("2d");
  if (g) {
    g.imageSmoothingQuality = "high";
    g.drawImage(from, 0, 0, c.width, c.height);
  }
  return c;
}

/** 缩到很小再放大就是模糊；WebKit 的画布没有模糊滤镜。分两步放大，才看不出格子。
 *  Shrunk and blown up again it is blurred: canvases in WebKit have no blur filter. Two steps up keep
 *  the squares from showing. */
const soft = new WeakMap<Picture, HTMLCanvasElement>();
export function softened(img: Picture): HTMLCanvasElement {
  const out = soft.get(img) ?? copy(copy(copy(img, 256), 18), 160);
  soft.set(img, out);
  return out;
}

/** 画得很小时用缩小的副本：大图直接缩很多，动起来会闪，也慢
 *  Small copies for small sizes: shrinking a large photo a lot makes it shimmer as it moves, and is slow. */
const EDGES = [256, 512];
const small = new WeakMap<Picture, (HTMLCanvasElement | undefined)[]>();
export function sized(img: Picture, pixels: number): Picture {
  const i = EDGES.findIndex((edge) => pixels <= edge);
  if (i < 0 || Math.max(img.width, img.height) <= EDGES[i]) return img;
  const copies = small.get(img) ?? [];
  small.set(img, copies);
  return (copies[i] ??= copy(img, EDGES[i]));
}
