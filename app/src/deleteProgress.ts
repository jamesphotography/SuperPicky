/**
 * 批量删除的进度：后端逐张报告正在删的文件，这里决定要不要显示。
 * 张数多（超过 50）马上显示；张数少但很慢（例如网络盘）超过一秒也显示，很快删完的不闪一下。
 *
 * Progress of a photo deletion: the backend names each photo, this decides whether to show it.
 * Large jobs show at once, small ones only when they turn out slow (e.g. a network drive).
 */
import { useEffect, useSyncExternalStore } from "react";
import { listenSafe } from "./tauriListen";

export interface DeleteProgress {
  /** Photos already dealt with. */
  done: number;
  total: number;
  currentFile: string;
}

export interface DeleteState extends DeleteProgress {
  /** All photos are gone; the culling results and the photo list are being updated. */
  finishing: boolean;
}

/** Jobs with more photos than this show their progress from the start. */
const SHOW_ABOVE = 50;
/** Smaller jobs show it once they have taken this long. */
const SLOW_MS = 1000;

let startedAt: number | null = null;
let state: DeleteState | null = null;
const listeners = new Set<() => void>();

function set(next: DeleteState | null) {
  state = next;
  listeners.forEach((l) => l());
}

export const deleteState = (): DeleteState | null => state;

/** A deletion starts. Call {@link endDelete} when it is over, failed or not. */
export function beginDelete(now = performance.now()) {
  startedAt = now;
  set(null);
}

/** One report from the backend; late ones, after the deletion ended, are ignored. */
export function reportDelete(p: DeleteProgress, now = performance.now()) {
  if (startedAt === null || state?.finishing) return;
  if (state || p.total > SHOW_ABOVE || now - startedAt >= SLOW_MS) set({ ...p, finishing: false });
}

/** The files are gone; what follows (results, photo list) can still take seconds. */
export function finishDelete() {
  if (state) set({ ...state, done: state.total, finishing: true });
}

export function endDelete() {
  startedAt = null;
  if (state) set(null);
}

export function useDeleteProgress(): DeleteState | null {
  useEffect(() => listenSafe<DeleteProgress>("delete-progress", ({ payload }) => reportDelete(payload)), []);
  return useSyncExternalStore((l) => {
    listeners.add(l);
    return () => listeners.delete(l);
  }, deleteState);
}
