import { useSyncExternalStore } from "react";

export const QUICK_COLLECTION_ID = "quick";
export const COLLECTION_ROOT_PREFIX = "collection://";
const STORAGE_KEY = "bv.collections.v1";

export interface NamedCollection {
  id: string;
  name: string;
  paths: string[];
  createdAt: number;
  updatedAt: number;
}

export interface CollectionsState {
  quick: string[];
  named: NamedCollection[];
}

export function isCollectionRoot(root: string | null | undefined): boolean {
  return Boolean(root && root.startsWith(COLLECTION_ROOT_PREFIX));
}

/** 一批待复核的照片，见 `review.ts` / A batch of photos to review, see `review.ts`. */
export const REVIEW_ROOT_PREFIX = "batch://";

/** 一种鸟在各个文件夹里的照片，见 `speciesView.ts` / One species across folders, see `speciesView.ts`. */
export const SPECIES_ROOT_PREFIX = "species://";

/** 不是真实文件夹，条目的 `rel` 是完整路径 / Not a real folder: every `rel` in it is a full path. */
export function isVirtualRoot(root: string | null | undefined): boolean {
  return isCollectionRoot(root) || Boolean(root?.startsWith(REVIEW_ROOT_PREFIX) || root?.startsWith(SPECIES_ROOT_PREFIX));
}

export function collectionIdOfRoot(root: string | null | undefined): string | null {
  return root && root.startsWith(COLLECTION_ROOT_PREFIX)
    ? root.slice(COLLECTION_ROOT_PREFIX.length)
    : null;
}

export function normalizePhotoPath(p: string): string {
  return p.replace(/\\/g, "/");
}

/** Resolves an entry's full disk path for both normal folders and virtual collections. */
export function fullPathOfEntry(root: string, rel: string): string {
  const normRel = normalizePhotoPath(rel);
  if (isVirtualRoot(root) || normRel.startsWith("/") || /^[A-Za-z]:\//.test(normRel)) {
    return normRel;
  }
  const sep = root.includes("\\") ? "\\" : "/";
  const base = root.endsWith("/") || root.endsWith("\\") ? root.slice(0, -1) : root;
  return `${base}${sep}${rel}`;
}

const EMPTY_STATE: CollectionsState = { quick: [], named: [] };

function loadState(): CollectionsState {
  if (typeof localStorage === "undefined") return EMPTY_STATE;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return EMPTY_STATE;
    const parsed = JSON.parse(raw) as Partial<CollectionsState>;
    const quick = Array.isArray(parsed.quick)
      ? [...new Set(parsed.quick.filter((p): p is string => typeof p === "string" && p.length > 0).map(normalizePhotoPath))]
      : [];
    const named: NamedCollection[] = Array.isArray(parsed.named)
      ? parsed.named
          .filter((c): c is NamedCollection => Boolean(c && typeof c.id === "string" && typeof c.name === "string"))
          .map((c) => ({
            id: c.id,
            name: c.name,
            paths: Array.isArray(c.paths)
              ? [...new Set(c.paths.filter((p): p is string => typeof p === "string" && p.length > 0).map(normalizePhotoPath))]
              : [],
            createdAt: typeof c.createdAt === "number" ? c.createdAt : Date.now(),
            updatedAt: typeof c.updatedAt === "number" ? c.updatedAt : Date.now(),
          }))
      : [];
    return { quick, named };
  } catch {
    return EMPTY_STATE;
  }
}

let state: CollectionsState = loadState();
const listeners = new Set<() => void>();

function commit(next: CollectionsState) {
  state = next;
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    }
  } catch {
    // ignore storage quota errors
  }
  listeners.forEach((l) => l());
}

/** Reloads from localStorage (useful for unit tests). */
export function _resetCollectionsForTest() {
  state = loadState();
  listeners.forEach((l) => l());
}

export function getCollections(): CollectionsState {
  return state;
}

export function useCollections(): CollectionsState {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => state,
  );
}

/**
 * Lightroom-style Quick Collection toggle (`B`):
 * if every path is already in Quick Collection, removes them; otherwise adds missing ones.
 */
export function toggleQuickCollection(rawPaths: readonly string[]): { added: number; removed: number } {
  const norm = [...new Set(rawPaths.map(normalizePhotoPath).filter(Boolean))];
  if (norm.length === 0) return { added: 0, removed: 0 };
  const set = new Set(state.quick);
  const allIn = norm.every((p) => set.has(p));
  if (allIn) {
    const drop = new Set(norm);
    const nextQuick = state.quick.filter((p) => !drop.has(p));
    commit({ ...state, quick: nextQuick });
    return { added: 0, removed: norm.length };
  }
  const toAdd = norm.filter((p) => !set.has(p));
  commit({ ...state, quick: [...state.quick, ...toAdd] });
  return { added: toAdd.length, removed: 0 };
}

export function addToQuickCollection(rawPaths: readonly string[]): number {
  const set = new Set(state.quick);
  const toAdd: string[] = [];
  for (const r of rawPaths) {
    const p = normalizePhotoPath(r);
    if (p && !set.has(p)) {
      set.add(p);
      toAdd.push(p);
    }
  }
  if (toAdd.length === 0) return 0;
  commit({ ...state, quick: [...state.quick, ...toAdd] });
  return toAdd.length;
}

export function removeFromQuickCollection(rawPaths: readonly string[]): number {
  const drop = new Set(rawPaths.map(normalizePhotoPath));
  const nextQuick = state.quick.filter((p) => !drop.has(p));
  const removed = state.quick.length - nextQuick.length;
  if (removed > 0) commit({ ...state, quick: nextQuick });
  return removed;
}

export function clearQuickCollection(): void {
  if (state.quick.length === 0) return;
  commit({ ...state, quick: [] });
}

function makeId(): string {
  return `col-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

export function createNamedCollection(name: string, initialPaths: readonly string[] = []): NamedCollection {
  const trimmed = name.trim();
  const now = Date.now();
  const paths = [...new Set(initialPaths.map(normalizePhotoPath).filter(Boolean))];
  const col: NamedCollection = {
    id: makeId(),
    name: trimmed || "Untitled",
    paths,
    createdAt: now,
    updatedAt: now,
  };
  commit({ ...state, named: [col, ...state.named] });
  return col;
}

export function saveQuickAsNamed(name: string, clearQuick: boolean): NamedCollection {
  const col = createNamedCollection(name, state.quick);
  if (clearQuick && state.quick.length > 0) {
    commit({ ...state, quick: [] });
  }
  return col;
}

export function renameNamedCollection(id: string, name: string): void {
  const trimmed = name.trim();
  if (!trimmed) return;
  commit({
    ...state,
    named: state.named.map((c) => (c.id === id ? { ...c, name: trimmed, updatedAt: Date.now() } : c)),
  });
}

export function deleteNamedCollection(id: string): void {
  commit({
    ...state,
    named: state.named.filter((c) => c.id !== id),
  });
}

export function addToNamedCollection(id: string, rawPaths: readonly string[]): number {
  const target = state.named.find((c) => c.id === id);
  if (!target) return 0;
  const set = new Set(target.paths);
  const toAdd: string[] = [];
  for (const r of rawPaths) {
    const p = normalizePhotoPath(r);
    if (p && !set.has(p)) {
      set.add(p);
      toAdd.push(p);
    }
  }
  if (toAdd.length === 0) return 0;
  commit({
    ...state,
    named: state.named.map((c) =>
      c.id === id ? { ...c, paths: [...c.paths, ...toAdd], updatedAt: Date.now() } : c,
    ),
  });
  return toAdd.length;
}

export function removeFromNamedCollection(id: string, rawPaths: readonly string[]): number {
  const target = state.named.find((c) => c.id === id);
  if (!target) return 0;
  const drop = new Set(rawPaths.map(normalizePhotoPath));
  const nextPaths = target.paths.filter((p) => !drop.has(p));
  const removed = target.paths.length - nextPaths.length;
  if (removed === 0) return 0;
  commit({
    ...state,
    named: state.named.map((c) =>
      c.id === id ? { ...c, paths: nextPaths, updatedAt: Date.now() } : c,
    ),
  });
  return removed;
}

/** 照片改名或被搬动后，收藏跟着换路径，`pairs` 是 (旧, 新) / Collections follow renamed and moved photos, `(old, new)`. */
export function movePhotosInCollections(pairs: readonly (readonly [string, string])[]): void {
  const to = new Map(pairs.map(([a, b]) => [normalizePhotoPath(a), normalizePhotoPath(b)]));
  const moved = (paths: string[]) =>
    paths.some((p) => to.has(p)) ? [...new Set(paths.map((p) => to.get(p) ?? p))] : paths;
  const quick = moved(state.quick);
  const named = state.named.map((c) => {
    const paths = moved(c.paths);
    return paths === c.paths ? c : { ...c, paths };
  });
  if (quick === state.quick && named.every((c, i) => c === state.named[i])) return;
  commit({ quick, named });
}

/** 收藏里的全部照片 / Every photo in any collection. */
export function allCollectionPaths(): string[] {
  return [...new Set([...state.quick, ...state.named.flatMap((c) => c.paths)])];
}

export function getCollectionPaths(id: string): string[] {
  if (id === QUICK_COLLECTION_ID) return state.quick;
  return state.named.find((c) => c.id === id)?.paths ?? [];
}

export function getCollectionName(id: string): string | null {
  if (id === QUICK_COLLECTION_ID) return null;
  return state.named.find((c) => c.id === id)?.name ?? null;
}
