import type { FolderNode } from "./api";
import { driveRootOf, isSlow, LIST_SLOW_MBPS } from "./drives";
import { replacePathPrefix } from "./favorites";

/**
 * Per-folder "include subfolders" (`recursive`) preference + depth-based default.
 *
 * Resolution order when opening a folder:
 * 1. Explicit user preference saved for this exact folder (LRU in localStorage).
 * 2. Otherwise default ON when depth >= 3 below its logical root AND the drive is not slow/NAS.
 */

const KEY = "bv.folderRecursive";
const MAX_SAVED = 300;
export const DEFAULT_RECURSIVE_MIN_DEPTH = 3;

const STANDARD_USER_DIRS = new Set(["pictures", "movies", "documents", "desktop", "downloads"]);

function normalize(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  return trimmed || (path.includes("\\") ? "\\" : "/");
}

function loadSaved(): [string, boolean][] {
  if (typeof localStorage === "undefined") return [];
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    if (!Array.isArray(raw)) return [];
    const out: [string, boolean][] = [];
    for (const item of raw) {
      if (Array.isArray(item) && typeof item[0] === "string" && typeof item[1] === "boolean") {
        out.push([normalize(item[0]), item[1]]);
      }
    }
    return out.slice(0, MAX_SAVED);
  } catch {
    return [];
  }
}

let entries: [string, boolean][] = loadSaved();

function persist(next: [string, boolean][]) {
  entries = next.slice(0, MAX_SAVED);
  if (typeof localStorage !== "undefined") {
    localStorage.setItem(KEY, JSON.stringify(entries));
  }
}

export function getSavedRecursive(path: string): boolean | undefined {
  const key = normalize(path);
  return entries.find(([p]) => p === key)?.[1];
}

export function setSavedRecursive(path: string, value: boolean): void {
  const key = normalize(path);
  persist([[key, value], ...entries.filter(([p]) => p !== key)]);
}

export function renameRecursivePrefix(oldPath: string, newPath: string): void {
  let changed = false;
  const next: [string, boolean][] = entries.map(([p, v]) => {
    const updated = replacePathPrefix(p, oldPath, newPath);
    if (!updated) return [p, v];
    changed = true;
    return [normalize(updated), v];
  });
  if (changed) persist(next);
}

export function removeRecursivePrefix(deletedPath: string): void {
  const normDel = normalize(deletedPath);
  const sep = normDel.includes("\\") ? "\\" : "/";
  const prefix = normDel === "/" || normDel === "\\" ? normDel : normDel + sep;
  const next = entries.filter(([p]) => p !== normDel && !p.startsWith(prefix));
  if (next.length !== entries.length) persist(next);
}

/** For unit tests only. */
export function _resetRecursivePrefsForTest(): void {
  persist([]);
}

/**
 * Computes folder depth relative to its logical root:
 * - External volumes / Windows drives: relative to the drive root (e.g. `/Volumes/SSD/a/b/c` -> 3).
 * - macOS system disk `/`: relative to `/Users/<user>/<StandardDir>` (Pictures/Documents/...) if inside one,
 *   else relative to `/Users/<user>` if inside Home, else relative to `/`.
 */
export function logicalDepthOf(path: string, drive?: FolderNode): number {
  const norm = normalize(path);
  const sep = norm.includes("\\") ? "\\" : "/";

  if (drive && drive.kind !== "system") {
    const root = normalize(drive.path);
    if (norm === root) return 0;
    const prefix = root.endsWith(sep) ? root : root + sep;
    const rel = norm.startsWith(prefix) ? norm.slice(prefix.length) : norm;
    return rel ? rel.split(/[\\/]+/).filter(Boolean).length : 0;
  }

  // System disk (or unknown root): split segments from root.
  const parts = norm.split(/[\\/]+/).filter(Boolean);
  if (parts.length === 0) return 0;

  // macOS `/Users/<user>/...` or Linux `/home/<user>/...`
  const head = parts[0].toLowerCase();
  if ((head === "users" || head === "home") && parts.length >= 2) {
    if (parts.length >= 3 && STANDARD_USER_DIRS.has(parts[2].toLowerCase())) {
      return parts.length - 3;
    }
    return parts.length - 2;
  }

  return parts.length;
}

export function defaultRecursiveFor(path: string, roots?: FolderNode[]): boolean {
  const drive = driveRootOf(path, roots);
  if (isSlow(drive, LIST_SLOW_MBPS)) return false;
  return logicalDepthOf(path, drive) >= DEFAULT_RECURSIVE_MIN_DEPTH;
}

export function resolveRecursiveFor(path: string, roots?: FolderNode[]): boolean {
  const saved = getSavedRecursive(path);
  if (saved !== undefined) return saved;
  return defaultRecursiveFor(path, roots);
}
