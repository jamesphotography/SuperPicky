/**
 * 顶栏放不下时逐级收起内容。0 = 全部显示；1 = 收起署名；2 = 视图切换只留图标；
 * 3 = 收起程序名并缩小间距；4 = 收起菜单和快捷键里也有的次要按钮。
 * 按实际宽度量，不写死窗口宽度，所以字号、语言、按钮多少都能适应。
 *
 * Folds the top bar step by step when it runs out of room. 0 = show all; 1 = byline;
 * 2 = view labels; 3 = app name and wide gaps; 4 = secondary buttons that also have a
 * menu item or key. Measured, not tied to window widths, so it follows the interface
 * size, the language and however many buttons are showing.
 */
export const MAX_FIT_LEVEL = 4;

/** 返回第一个放得下的级别；都放不下就用最高级。First level that fits, else the highest. */
export function chooseFit(overflowsAt: (level: number) => boolean): number {
  for (let level = 0; level < MAX_FIT_LEVEL; level++) if (!overflowsAt(level)) return level;
  return MAX_FIT_LEVEL;
}

/** `data-fit` 的值：累加的级别，例如 3 → "1 2 3"。Cumulative tokens for `data-fit`. */
export const fitTokens = (level: number): string => Array.from({ length: level }, (_, i) => i + 1).join(" ");

/**
 * 顶栏的 ref：宽度或内容变化时重新量。最后一个子元素须靠右且不收缩。
 * 直接改 DOM 属性，不触发 React 重绘。
 *
 * Ref for the bar: measures again when its size or content changes. The last child must
 * sit at the right and not shrink. Sets a DOM attribute, so React does not re-render.
 */
export function attachToolbarFit(bar: HTMLElement | null): (() => void) | undefined {
  if (!bar) return;
  const fit = () => {
    const level = chooseFit((level) => {
      bar.dataset.fit = fitTokens(level);
      const last = bar.lastElementChild;
      if (!last) return false;
      const inner = bar.getBoundingClientRect().right - parseFloat(getComputedStyle(bar).paddingRight);
      return last.getBoundingClientRect().right > inner + 0.5;
    });
    bar.dataset.fit = fitTokens(level);
  };
  fit();
  const resize = new ResizeObserver(fit);
  resize.observe(bar);
  const mutation = new MutationObserver(fit);
  mutation.observe(bar, { childList: true, subtree: true, characterData: true });
  void document.fonts?.ready.then(() => bar.isConnected && fit());
  return () => {
    resize.disconnect();
    mutation.disconnect();
  };
}
