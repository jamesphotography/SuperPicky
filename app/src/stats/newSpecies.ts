// Pure helpers of the 新鸟种 card grid.
import type { NewSpecies } from "./statsApi";

export type ArrowKey = "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown";

/** The card index after an arrow key in a grid of `cols` columns; clamped to the list. */
export function moveFocus(index: number, count: number, cols: number, key: ArrowKey): number {
  if (count <= 0) return 0;
  const step = key === "ArrowLeft" ? -1 : key === "ArrowRight" ? 1 : key === "ArrowUp" ? -Math.max(1, cols) : Math.max(1, cols);
  return Math.min(count - 1, Math.max(0, index + step));
}

/** The list without a decided card. The focus stays at the same index (the next card takes it), clamped. */
export function removeCard(list: readonly NewSpecies[], spKey: string, focus = 0): { list: NewSpecies[]; focus: number } {
  const at = list.findIndex((c) => c.spKey === spKey);
  if (at < 0) return { list: [...list], focus };
  const next = list.filter((_, i) => i !== at);
  return { list: next, focus: Math.max(0, Math.min(at, next.length - 1)) };
}
