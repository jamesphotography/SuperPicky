import i18n from "i18next";
import { spPlatform } from "./platform";
import { foldersOverlap, type SpPlatform, type SpQueueItem } from "./spQueue";

/** 正在使用照片的任务。Which job is using the photos. */
export type PhotoLock = "culling" | "aesthetics";

export interface PhotoLocks {
  /** 正在选片和队列里还没轮到的文件夹。Folders being culled or still waiting in the queue. */
  culling: string[];
  aesthetics: string | null;
}

/**
 * 哪个任务占用着这些路径（照片或文件夹），没有则为 null。文件夹本身、里面的内容、
 * 以及它的上级（移动上级等于移动它）都算占用。
 *
 * Which job uses any of these paths (photos or folders), or null. The folder itself,
 * everything inside it and the folders above it (moving those moves it) all count.
 */
export function photosLockedBy(paths: string[], locks: PhotoLocks, platform: SpPlatform): PhotoLock | null {
  const hits = (dir: string) => paths.some((p) => foldersOverlap(p, dir, platform));
  if (locks.culling.some(hits)) return "culling";
  return locks.aesthetics !== null && hits(locks.aesthetics) ? "aesthetics" : null;
}

/**
 * 当前选片占用的文件夹。队列里没开始的也算：它们的照片数已经进了计划。
 * Folders the current cull uses. Queued ones count too: their photos are already planned.
 */
export function cullingDirs(
  run: { running: boolean; dir: string; queue?: { items: SpQueueItem[] } | null } | null,
): string[] {
  if (!run?.running) return [];
  if (!run.queue) return [run.dir];
  return run.queue.items.filter((i) => i.result === undefined && i.action !== "skip").map((i) => i.dir);
}

let current: PhotoLocks = { culling: [], aesthetics: null };

/** Kept up to date by `App`, the owner of both jobs. */
export function setPhotoLocks(locks: PhotoLocks): void {
  current = locks;
}

/** The message to show when any of these paths is in use now, or null when they are free. */
export function photosLockedMessage(paths: string[]): string | null {
  const by = photosLockedBy(paths, current, spPlatform());
  if (by === null) return null;
  return by === "culling" ? i18n.t("spRun.filesLocked") : i18n.t("aesthetics.marksLocked");
}

/**
 * 在真正动文件之前调用（不能只禁用入口：对话框可能在选片开始前就打开了）。
 * Call right before touching files; hiding the entry point is not enough, since a dialog may
 * have been opened before the cull started.
 */
export function assertPhotosFree(paths: string[]): void {
  const message = photosLockedMessage(paths);
  if (message !== null) throw new Error(message);
}
