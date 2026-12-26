/**
 * 批量删除、移动、复制照片的进度：后端逐张报告正在处理的文件，这里决定要不要显示。
 * 张数多（超过 50）马上显示；张数少但很慢（网络盘、大视频）超过一秒也显示，很快做完的不闪一下。
 *
 * Progress of deleting, moving or copying photos: the backend names each photo, this decides
 * whether to show it. Large jobs show at once, small ones only when they turn out slow
 * (a network drive, a large video).
 */
import { useEffect, useSyncExternalStore } from "react";
import { listenSafe } from "./tauriListen";

export type FileOpKind = "delete" | "move" | "copy";

export interface FileOpProgress {
  /** Photos already dealt with. */
  done: number;
  total: number;
  currentFile: string;
}

export interface FileOpState extends FileOpProgress {
  kind: FileOpKind;
  /** The files are done; the culling results and the photo list are being updated. */
  finishing: boolean;
}

/** Jobs with more photos than this show their progress from the start. */
const SHOW_ABOVE = 50;
/** Smaller jobs show it once they have taken this long. */
const SLOW_MS = 1000;

/** The running job, shown or not. */
let job: { kind: FileOpKind; slow: boolean; latest: FileOpProgress | null; timer: ReturnType<typeof setTimeout> } | null =
  null;
let state: FileOpState | null = null;
const listeners = new Set<() => void>();

function set(next: FileOpState | null) {
  state = next;
  listeners.forEach((l) => l());
}

function show() {
  if (!job?.latest || state?.finishing) return;
  if (job.slow || job.latest.total > SHOW_ABOVE) set({ ...job.latest, kind: job.kind, finishing: false });
}

export const fileOpState = (): FileOpState | null => state;

/** A job starts. Call {@link endFileOp} when it is over, failed or not. */
export function beginFileOp(kind: FileOpKind) {
  endFileOp();
  // A timer, not the next report: one large file may take minutes without another report.
  const timer = setTimeout(() => {
    if (!job) return;
    job.slow = true;
    show();
  }, SLOW_MS);
  job = { kind, slow: false, latest: null, timer };
}

/** One report from the backend; late ones, after the job ended, are ignored. */
export function reportFileOp(p: FileOpProgress) {
  if (!job) return;
  job.latest = p;
  show();
}

/** The files are done; what follows (results, photo list) can still take seconds. */
export function finishFileOp() {
  if (job) clearTimeout(job.timer);
  if (state) set({ ...state, done: state.total, finishing: true });
}

export function endFileOp() {
  if (job) clearTimeout(job.timer);
  job = null;
  if (state) set(null);
}

export function useFileOpProgress(): FileOpState | null {
  useEffect(() => listenSafe<FileOpProgress>("file-op-progress", ({ payload }) => reportFileOp(payload)), []);
  return useSyncExternalStore((l) => {
    listeners.add(l);
    return () => listeners.delete(l);
  }, fileOpState);
}
