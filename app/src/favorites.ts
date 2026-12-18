import { useSyncExternalStore } from "react";

export interface Favorite {
  path: string;
  name: string;
}

const KEY = "bv.favorites";

function basename(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  return trimmed.split(/[\\/]/).pop() || path;
}

function load(): Favorite[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const v: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    if (!Array.isArray(v)) return [];
    return v
      .filter((x): x is Favorite => typeof x?.path === "string" && x.path.length > 0)
      .map((x) => ({ path: x.path, name: typeof x.name === "string" && x.name ? x.name : basename(x.path) }));
  } catch {
    return [];
  }
}

let current = load();
const listeners = new Set<() => void>();

function set(next: Favorite[]) {
  current = next;
  if (typeof localStorage !== "undefined") {
    localStorage.setItem(KEY, JSON.stringify(current));
  }
  listeners.forEach((l) => l());
}

export function getFavorites(): Favorite[] {
  return current;
}

export function isFavorite(path: string): boolean {
  return current.some((f) => f.path === path);
}

export function addFavorite(path: string, name?: string): void {
  if (!path || isFavorite(path)) return;
  set([...current, { path, name: name?.trim() || basename(path) }]);
}

export function removeFavorite(path: string): void {
  set(current.filter((f) => f.path !== path));
}

export function moveFavorite(path: string, dir: -1 | 1): void {
  const idx = current.findIndex((f) => f.path === path);
  const to = idx + dir;
  if (idx < 0 || to < 0 || to >= current.length) return;
  const next = [...current];
  [next[idx], next[to]] = [next[to], next[idx]];
  set(next);
}

export function replacePathPrefix(path: string, oldPrefix: string, newPrefix: string): string | null {
  if (path === oldPrefix) return newPrefix;
  const sep = oldPrefix.includes("\\") ? "\\" : "/";
  const base = oldPrefix.endsWith("/") || oldPrefix.endsWith("\\") ? oldPrefix : oldPrefix + sep;
  if (path.startsWith(base)) {
    const rest = path.slice(oldPrefix.length);
    return newPrefix + rest;
  }
  return null;
}

export function renameFavoritePrefix(oldPath: string, newPath: string): void {
  let changed = false;
  const next = current.map((f) => {
    const updated = replacePathPrefix(f.path, oldPath, newPath);
    if (!updated) return f;
    changed = true;
    return { path: updated, name: f.path === oldPath ? basename(newPath) : f.name };
  });
  if (changed) set(next);
}

export function clearFavorites(): void {
  set([]);
}

export function useFavorites(): Favorite[] {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => current,
  );
}
