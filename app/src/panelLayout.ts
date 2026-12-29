/** Which panes are visible, plus focus mode (everything hidden, previous state saved). */
export interface Panes {
  left: boolean;
  right: boolean;
  filmstrip: boolean;
}
export interface PanelLayout extends Panes {
  /** State saved when focus mode was entered; null = not in focus mode. */
  focus: Panes | null;
  /**
   * 窗口窄时右侧自动收起，这里记着宽窗口下它该不该显示；窗口够宽时为 null。
   * While the window is narrow the right panel is hidden, and this keeps whether it belongs
   * on screen in a wide window; null when the window is wide.
   */
  wideRight: boolean | null;
}

/** 窗口窄于这么多 rem 就收起右侧；按 rem 算，字号大时更早收 / Below this many rem the right panel hides. */
const NARROW_REM = 64;

export const isNarrow = (windowWidth: number, scale: number): boolean => windowWidth < NARROW_REM * 16 * scale;

export function initialLayout(left: boolean, right: boolean): PanelLayout {
  return { left, right, filmstrip: true, focus: null, wideRight: null };
}

export const inFocus = (s: PanelLayout): boolean => s.focus !== null;

export function exitFocus(s: PanelLayout): PanelLayout {
  if (!s.focus) return s;
  return { ...s, ...s.focus, focus: null };
}

export function toggleSides(s: PanelLayout): PanelLayout {
  if (s.focus) return exitFocus(s);
  const open = s.left || s.right;
  // 窄窗口里只打开左侧；右侧等变宽再出现 / While narrow only the left opens; the right waits for a wide window.
  if (s.wideRight !== null) return { ...s, left: !open, right: false, wideRight: !open };
  return { ...s, left: !open, right: !open };
}

/** 两侧都打开（新手引导要指给用户看）/ Opens both sides, for the tour that points at them. */
export function showSides(s: PanelLayout): PanelLayout {
  return { ...s, left: true, right: true, wideRight: s.wideRight === null ? null : true };
}

/**
 * 窗口变窄时收起右侧，变宽时恢复；窄窗口里手动开关右侧只管当前。
 * Hides the right panel when the window becomes narrow and restores it when wide again. Toggling
 * it by hand while narrow is temporary.
 */
export function setNarrow(s: PanelLayout, narrow: boolean): PanelLayout {
  if (narrow === (s.wideRight !== null)) return s;
  const right = narrow ? false : s.wideRight === true;
  const wideRight = narrow ? (s.focus ?? s).right : null;
  return s.focus ? { ...s, focus: { ...s.focus, right }, wideRight } : { ...s, right, wideRight };
}

/** 要记到下次启动的左右面板状态 / The side panels to remember for the next launch. */
export const savedSides = (s: PanelLayout): { left: boolean; right: boolean } => ({ left: s.left, right: s.wideRight ?? s.right });

export function toggleFocus(s: PanelLayout): PanelLayout {
  if (s.focus) return exitFocus(s);
  return { ...s, left: false, right: false, filmstrip: false, focus: { left: s.left, right: s.right, filmstrip: s.filmstrip } };
}

export function togglePane(s: PanelLayout, which: keyof Panes): PanelLayout {
  return { ...s, [which]: !s[which] };
}

export type PanelSide = "left" | "right";

/** 左右侧栏默认宽度（rem，按界面字号等比缩放）/ Default side-panel widths in rem. */
export const DEFAULT_LEFT_REM = 16;
export const DEFAULT_RIGHT_REM = 18.75;
export const MIN_LEFT_REM = 11;
export const MAX_LEFT_REM = 32;
export const MIN_RIGHT_REM = 14;
export const MAX_RIGHT_REM = 36;
/** 拖动侧栏时中间主区至少保留的宽度（rem）/ Minimum center-pane width preserved while resizing. */
export const MIN_CENTER_REM = 24;

export function defaultPanelWidth(side: PanelSide): number {
  return side === "left" ? DEFAULT_LEFT_REM : DEFAULT_RIGHT_REM;
}

export function panelWidthBounds(side: PanelSide): { min: number; max: number } {
  return side === "left"
    ? { min: MIN_LEFT_REM, max: MAX_LEFT_REM }
    : { min: MIN_RIGHT_REM, max: MAX_RIGHT_REM };
}

/**
 * 将侧栏宽度限制在合法范围内（0.0625 rem 步进，即 1x 下 1px），
 * 若传入容器总宽与另一侧已占宽，还保证中间主区不小于 MIN_CENTER_REM。
 *
 * Clamp a side panel's width in rem (snapped to 1/16 rem = 1px at 1x scale).
 * When `containerRem` is provided, also reserves at least `MIN_CENTER_REM` for the center pane.
 */
export function clampPanelWidth(
  side: PanelSide,
  rem: number,
  containerRem?: number,
  otherSideRem = 0,
): number {
  const { min, max } = panelWidthBounds(side);
  let upper = max;
  if (typeof containerRem === "number" && Number.isFinite(containerRem) && containerRem > 0) {
    const available = containerRem - Math.max(0, otherSideRem) - MIN_CENTER_REM;
    upper = Math.max(min, Math.min(max, available));
  }
  const safe = Number.isFinite(rem) ? rem : defaultPanelWidth(side);
  const clamped = Math.min(upper, Math.max(min, safe));
  return Math.round(clamped * 16) / 16;
}

/**
 * 读取持久化存储中的侧栏宽度；非法或缺失时回退默认值。
 * Parse a persisted side-panel width from settings, falling back to default if invalid.
 */
export function parseStoredPanelWidth(side: PanelSide, raw: unknown): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return defaultPanelWidth(side);
  }
  return clampPanelWidth(side, raw);
}
