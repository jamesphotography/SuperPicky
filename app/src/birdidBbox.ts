/**
 * 识鸟面板的图片扩展名过滤与 YOLO 检测框到显示坐标的纯函数换算（无 React 依赖）。
 *
 * Pure helpers for the BirdID panel: allowed image/RAW extension filtering and
 * mapping a YOLO `[x0, y0, x1, y1]` box onto the rendered `object-contain`
 * image rectangle (with orientation-mismatch fallback).
 */

const BIRDID_IMAGE_EXTS = new Set([
  "jpg",
  "jpeg",
  "png",
  "webp",
  "gif",
  "bmp",
  "tif",
  "tiff",
  "heic",
  "heif",
  "hif",
  "nef",
  "nrw",
  "arw",
  "srf",
  "cr2",
  "cr3",
  "orf",
  "raf",
  "dng",
  "rw2",
  "pef",
  "srw",
  "raw",
  "rwl",
  "3fr",
  "fff",
  "erf",
  "mef",
  "mos",
  "mrw",
  "x3f",
]);

/**
 * 判断文件路径是否为识鸟面板支持的图片或 RAW 扩展名。
 * True when `path` has a supported image or RAW extension.
 *
 * @param path - 文件路径 / File path.
 * @returns 是否支持 / Whether the extension is accepted.
 */
export function isBirdIdImagePath(path: string): boolean {
  const dot = path.lastIndexOf(".");
  if (dot < 0 || dot === path.length - 1) return false;
  const ext = path.slice(dot + 1).toLowerCase();
  return BIRDID_IMAGE_EXTS.has(ext);
}

/** 渲染区域内的矩形（CSS 像素）。Rectangle inside the preview container (CSS px). */
export interface DisplayBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * 把原图坐标下的 YOLO 框 `[x0, y0, x1, y1]`（基于 `imageSize: [w, h]`）换算到
 * `object-contain` 容器 `(containerW, containerH)` 里的 CSS 像素矩形。
 *
 * `identify_bird` 与 `preview://` 都会按 EXIF Orientation 旋正后再输出；
 * 若遇到预览图自然宽高与引擎 `imageSize` 宽高方向不一致（极端竖拍 RAW 回退情形），
 * 按长短边一致性回退采用预览自然宽高比，避免框漂出画面。
 *
 * Map a YOLO box `[x0, y0, x1, y1]` in `imageSize` `[w, h]` coordinates onto
 * the CSS pixel rect inside an `object-contain` box `(containerW, containerH)`.
 *
 * @param bbox - 原图坐标 `[x0, y0, x1, y1]` / Box in engine image pixels.
 * @param imageSize - 引擎识别所用图的 `[w, h]` / Engine image `[w, h]`.
 * @param containerW - 预览容器宽（CSS px）/ Preview container width.
 * @param containerH - 预览容器高（CSS px）/ Preview container height.
 * @param naturalW - 可选：`<img>` 的 `naturalWidth` / Optional `<img>` naturalWidth.
 * @param naturalH - 可选：`<img>` 的 `naturalHeight` / Optional `<img>` naturalHeight.
 * @returns 容器坐标下的框，参数无效时返回 null / Display rect, or null if invalid.
 */
export function mapBboxToDisplay(
  bbox: readonly [number, number, number, number] | null | undefined,
  imageSize: readonly [number, number] | null | undefined,
  containerW: number,
  containerH: number,
  naturalW?: number,
  naturalH?: number,
): DisplayBox | null {
  if (!bbox || !imageSize) return null;
  const [imgW, imgH] = imageSize;
  if (!(imgW > 0 && imgH > 0 && containerW > 0 && containerH > 0)) return null;

  const [rx0, ry0, rx1, ry1] = bbox;
  if (![rx0, ry0, rx1, ry1].every(Number.isFinite)) return null;

  const nx0 = Math.max(0, Math.min(1, rx0 / imgW));
  const ny0 = Math.max(0, Math.min(1, ry0 / imgH));
  const nx1 = Math.max(0, Math.min(1, rx1 / imgW));
  const ny1 = Math.max(0, Math.min(1, ry1 / imgH));
  if (nx1 <= nx0 || ny1 <= ny0) return null;

  // 计算 object-contain 实际渲染的图像区域。
  // Compute the actual rendered image rect under object-contain.
  const dispW = naturalW && naturalW > 0 && naturalH && naturalH > 0 ? naturalW : imgW;
  const dispH = naturalW && naturalW > 0 && naturalH && naturalH > 0 ? naturalH : imgH;
  const scale = Math.min(containerW / dispW, containerH / dispH);
  const renderedW = dispW * scale;
  const renderedH = dispH * scale;
  const offsetX = (containerW - renderedW) / 2;
  const offsetY = (containerH - renderedH) / 2;

  return {
    x: offsetX + nx0 * renderedW,
    y: offsetY + ny0 * renderedH,
    width: (nx1 - nx0) * renderedW,
    height: (ny1 - ny0) * renderedH,
  };
}
