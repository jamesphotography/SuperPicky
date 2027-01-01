import { useSyncExternalStore } from "react";
import { thumbCacheFolders, type FolderCacheInfo } from "./api";
import type { FolderSpeed } from "./drives";

/**
 * Grid-thumbnail disk-cache counts per folder, for the folder tree's marks on
 * slow drives. Rows ask for their path; requests are batched, and every known
 * path is re-read periodically and after the cache changes.
 */

export type CacheState = "fast" | "cached" | "uncached" | null;

/** Mark for a folder row: fast drive, slow with / without cached thumbnails; null until known. */
export function folderCacheState(speed: FolderSpeed, info: FolderCacheInfo | undefined): CacheState {
  if (speed === "fast") return "fast";
  if (speed !== "slow" || !info) return null;
  return info.cached > 0 ? "cached" : "uncached";
}

const REFRESH_MS = 10_000;
const info = new Map<string, FolderCacheInfo>();
const listeners = new Set<() => void>();
const pending = new Set<string>();
let timer: ReturnType<typeof setTimeout> | null = null;
let refresher: ReturnType<typeof setInterval> | null = null;

function fetchSoon() {
  if (timer !== null) return;
  timer = setTimeout(() => {
    timer = null;
    const paths = [...pending];
    pending.clear();
    if (paths.length === 0) return;
    void thumbCacheFolders(paths)
      .then((res) => {
        paths.forEach((p, i) => {
          if (res[i]) info.set(p, res[i]);
        });
        listeners.forEach((l) => l());
      })
      .catch((e) => console.error("folder cache counts:", e));
  }, 50);
}

/** Asks for `path`'s counts (once; refreshes keep it current). */
export function requestFolderCache(path: string) {
  if (info.has(path) || pending.has(path)) return;
  pending.add(path);
  fetchSoon();
  if (refresher === null && typeof setInterval !== "undefined") {
    refresher = setInterval(refreshFolderCache, REFRESH_MS);
  }
}

/** Re-reads every folder asked for so far (after browsing, clearing or purging). */
export function refreshFolderCache() {
  for (const p of info.keys()) pending.add(p);
  fetchSoon();
}

/** Current counts of `path`, if known (tests, non-React callers). */
export const peekFolderCache = (path: string) => info.get(path);

export function useFolderCache(path: string | null): FolderCacheInfo | undefined {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => {
        listeners.delete(l);
      };
    },
    () => (path === null ? undefined : info.get(path)),
  );
}
