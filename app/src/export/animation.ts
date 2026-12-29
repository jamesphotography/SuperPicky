/** 归一化矩形 [x, y, w, h]（相对整张照片）/ normalised rectangle of the whole photo. */
export type Rect = [number, number, number, number];

/** 以裁剪框为中心放大观察范围；没有框时看整张 / the crop zoomed out, or the whole photo. */
export function viewRect(rect: Rect | null, factor: number): Rect {
  if (!rect) return [0, 0, 1, 1];
  const [x, y, w, h] = rect;
  return [x - (w * (factor - 1)) / 2, y - (h * (factor - 1)) / 2, w * factor, h * factor];
}

/** 观察框里的点击位置 (0–1) → 照片坐标 / a click inside the view to photo coordinates. */
export function clickToPhoto(view: Rect, fx: number, fy: number): [number, number] {
  const clamp = (v: number) => Math.min(1, Math.max(0, v));
  return [clamp(view[0] + fx * view[2]), clamp(view[1] + fy * view[3])];
}

/** 让 `<img>` 在裁剪容器里只露出观察框 / CSS that shows just the view inside a clipping box. */
export function viewStyle([x, y, w, h]: Rect) {
  const pct = (v: number) => `${+(v * 100).toFixed(4) || 0}%`;
  return { width: pct(1 / w), height: pct(1 / h), left: pct(-x / w), top: pct(-y / h) };
}

/** 按拍摄时间排序，同一秒按文件名，没有时间的排最后 / capture order, ties by name, unknown last. */
export function sortByCapture(
  indices: number[],
  times: (string | null)[],
  name: (idx: number) => string,
): number[] {
  // 直接比较字符串：localeCompare 会把占位符排到数字前面 / plain comparison; localeCompare misorders the filler
  const key = (i: number) => times[i] ?? "~";
  return [...indices].sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : name(a).localeCompare(name(b))));
}

/** 参与播放的帧序号 / positions of the frames that take part. */
export function playbackOrder(frames: { rect: Rect | null }[]): number[] {
  return frames.flatMap((f, i) => (f.rect ? [i] : []));
}

/**
 * 过滤掉视频，只保留可以参与连拍动图的静态照片序号。
 * Filters out videos, returning only still-photo indices eligible for burst animation.
 */
export function animationCandidates(
  indices: readonly number[],
  entries: readonly { isVideo?: boolean }[],
): number[] {
  return indices.filter((i) => !entries[i]?.isVideo);
}
