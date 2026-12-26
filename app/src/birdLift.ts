/**
 * 看片调亮：按住 L 时按鸟身亮度调亮画面，只改显示。纯函数，无 DOM 依赖。
 * View-only lift for dark birds: while L is held the picture is brightened to suit the bird.
 * Changes what is shown, never the file. Pure functions, no DOM.
 */

/** 鸟身中位亮度的目标（sRGB 0–255，中灰）/ Target for the bird's median, mid grey in sRGB. */
export const LIFT_TARGET = 118;
export const LIFT_MAX = 2;
/** 小于这个倍数看不出差别，不调 / Below this the difference does not show. */
export const LIFT_MIN = 1.1;
/** 椭圆里至少要有这么多像素 / Fewest pixels a reading may rest on. */
const MIN_SAMPLES = 24;

export type Rect = readonly [x: number, y: number, w: number, h: number];

/** sRGB 0–255 → 线性 0–1 / to linear light. */
const LINEAR = Float32Array.from({ length: 256 }, (_, i) => {
  const v = i / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
});
const toEncoded = (v: number) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);

/**
 * 鸟框内接椭圆里的中位亮度（sRGB 0–255）；椭圆比整个框少收四角的背景。样本太少返回 null。
 * Median luminance inside the ellipse that fits the bird's box, which leaves out the corners'
 * background. `rect` is normalized to the picture as shown. Null when too few pixels.
 */
export function birdMedian(rgba: Uint8ClampedArray, width: number, height: number, rect: Rect): number | null {
  const [rx, ry, rw, rh] = rect;
  const cx = (rx + rw / 2) * width;
  const cy = (ry + rh / 2) * height;
  const ax = (rw / 2) * width;
  const ay = (rh / 2) * height;
  if (!(ax > 0 && ay > 0)) return null;
  const values: number[] = [];
  const x1 = Math.min(width, Math.ceil(cx + ax));
  const y1 = Math.min(height, Math.ceil(cy + ay));
  for (let y = Math.max(0, Math.floor(cy - ay)); y < y1; y++) {
    for (let x = Math.max(0, Math.floor(cx - ax)); x < x1; x++) {
      const dx = (x + 0.5 - cx) / ax;
      const dy = (y + 0.5 - cy) / ay;
      if (dx * dx + dy * dy > 1) continue;
      const i = (y * width + x) * 4;
      values.push(0.2126 * LINEAR[rgba[i]] + 0.7152 * LINEAR[rgba[i + 1]] + 0.0722 * LINEAR[rgba[i + 2]]);
    }
  }
  if (values.length < MIN_SAMPLES) return null;
  values.sort((a, b) => a - b);
  return toEncoded(values[values.length >> 1]) * 255;
}

/** 中位亮度 → 调亮倍数；够亮时为 1，从不压暗 / Brightness factor; 1 when bright enough, never darker. */
export function liftFactor(median: number): number {
  if (!Number.isFinite(median)) return 1;
  const f = Math.min(LIFT_MAX, LIFT_TARGET / Math.max(median, 1));
  return f < LIFT_MIN ? 1 : f;
}

export interface HoldEvent {
  type: "keydown" | "keyup";
  /** `shortcutKey(e)` */
  key: string;
  repeat: boolean;
  shift: boolean;
  /** ⌘ / Ctrl / Alt */
  mod: boolean;
  /** 焦点在输入框里 / The focus is in a text field. */
  typing: boolean;
}

/**
 * 按键之后 L 是否算按住。按下修饰键也算松开：macOS 按着 ⌘ 时不发其他键的 keyup，否则会卡在调亮状态。
 * Whether L counts as held after a key event. A modifier lets go too: macOS sends no keyup for
 * other keys while ⌘ is down, which would leave the picture stuck bright.
 */
export function nextHeld(held: boolean, e: HoldEvent): boolean {
  if (e.type === "keyup") return held && e.key !== "l";
  if (e.mod) return false;
  if (held || e.key !== "l") return held;
  return !e.repeat && !e.shift && !e.typing;
}
