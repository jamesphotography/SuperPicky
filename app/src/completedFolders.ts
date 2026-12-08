import { useSyncExternalStore } from "react";
import { replacePathPrefix } from "./favorites";

/**
 * Folders marked by the user as "completed / done processing", persisted in localStorage.
 */

const KEY = "bv.completedFolders";

function normalize(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  return trimmed || (path.includes("\\") ? "\\" : "/");
}

function load(): Set<string> {
  if (typeof localStorage === "undefined") return new Set();
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    if (!Array.isArray(raw)) return new Set();
    return new Set(raw.filter((v): v is string => typeof v === "string").map(normalize));
  } catch {
    return new Set();
  }
}

let current: Set<string> = load();
const listeners = new Set<() => void>();

function set(next: Set<string>) {
  current = next;
  if (typeof localStorage !== "undefined") {
    localStorage.setItem(KEY, JSON.stringify([...next]));
  }
  listeners.forEach((l) => l());
}

export function isFolderCompleted(path: string): boolean {
  return current.has(normalize(path));
}

export function setFolderCompleted(path: string, done: boolean): void {
  const key = normalize(path);
  const has = current.has(key);
  if (done === has) return;
  const next = new Set(current);
  if (done) next.add(key);
  else next.delete(key);
  set(next);
}

export function toggleFolderCompleted(path: string): boolean {
  const nextVal = !isFolderCompleted(path);
  setFolderCompleted(path, nextVal);
  return nextVal;
}

export function renameCompletedPrefix(oldPath: string, newPath: string): void {
  let changed = false;
  const next = new Set<string>();
  for (const p of current) {
    const updated = replacePathPrefix(p, oldPath, newPath);
    if (updated) {
      changed = true;
      next.add(normalize(updated));
    } else {
      next.add(p);
    }
  }
  if (changed) set(next);
}

export function removeCompletedPrefix(deletedPath: string): void {
  const normDel = normalize(deletedPath);
  const sep = normDel.includes("\\") ? "\\" : "/";
  const prefix = normDel === "/" || normDel === "\\" ? normDel : normDel + sep;
  const next = new Set<string>();
  let changed = false;
  for (const p of current) {
    if (p === normDel || p.startsWith(prefix)) {
      changed = true;
    } else {
      next.add(p);
    }
  }
  if (changed) set(next);
}

export function useCompletedFolders(): ReadonlySet<string> {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => current,
  );
}

/** For unit tests only. */
export function _resetCompletedFoldersForTest(): void {
  set(new Set());
}
