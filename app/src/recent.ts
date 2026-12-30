import { useSyncExternalStore } from "react";
import type { FolderKind } from "./api";
import { replacePathPrefix } from "./favorites";

/** Recently opened folders, newest first, kept in localStorage. */

export interface Recent {
  path: string;
  /** "Include subfolders" was on. */
  recursive: boolean;
  /** ms since the epoch. */
  openedAt: number;
  /** The user's standard folder (Pictures, …), for the translated name. */
  kind?: FolderKind | null;
}

const KEY = "bv.recent";
export const MAX_RECENT = 10;

function load(): Recent[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    if (!Array.isArray(v)) return [];
    return v
      .filter((r): r is Recent => typeof r?.path === "string" && typeof r?.openedAt === "number")
      .map((r) => ({ path: r.path, recursive: !!r.recursive, openedAt: r.openedAt, kind: r.kind ?? null }))
      .slice(0, MAX_RECENT);
  } catch {
    return [];
  }
}

let current = load();
const listeners = new Set<() => void>();

function set(next: Recent[]) {
  current = next;
  localStorage.setItem(KEY, JSON.stringify(current));
  listeners.forEach((l) => l());
}

export function addRecent(path: string, recursive: boolean, kind: FolderKind | null) {
  set([{ path, recursive, openedAt: Date.now(), kind }, ...current.filter((r) => r.path !== path)].slice(0, MAX_RECENT));
}

/** The recent folders, newest first, outside React. */
export const recentPaths = (): string[] => current.map((r) => r.path);

/** The "include subfolders" state a recent folder is listed with, if it is one. */
export function recentRecursive(path: string): boolean | undefined {
  return current.find((r) => r.path === path)?.recursive;
}

export function removeRecent(path: string) {
  set(current.filter((r) => r.path !== path));
}

export function renameRecentPrefix(oldPath: string, newPath: string) {
  let changed = false;
  const next = current.map((r) => {
    const updated = replacePathPrefix(r.path, oldPath, newPath);
    if (!updated) return r;
    changed = true;
    return { ...r, path: updated };
  });
  if (changed) set(next);
}

export function clearRecent() {
  set([]);
}

export function useRecent(): Recent[] {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => current,
  );
}
