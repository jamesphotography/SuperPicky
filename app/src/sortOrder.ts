export type SortOrder = "name" | "time";

export interface SortableEntry {
  rel: string;
  mtime: number;
}

export const SORT_ORDER_KEY = "bv.sortOrder";

type StorageLike = Pick<Storage, "getItem" | "setItem">;

function defaultStorage(): StorageLike | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

export function loadSortOrder(storage: StorageLike | null = defaultStorage()): SortOrder {
  try {
    const raw = storage?.getItem(SORT_ORDER_KEY);
    return raw === "time" ? "time" : "name";
  } catch {
    return "name";
  }
}

export function saveSortOrder(order: SortOrder, storage: StorageLike | null = defaultStorage()): void {
  try {
    storage?.setItem(SORT_ORDER_KEY, order);
  } catch {
    // Ignore storage quota/access errors.
  }
}

function compareRel(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Pure comparator for indices into `entries`.
 * - `"name"`: lexicographic by `rel` (matches backend scanner order).
 * - `"time"`: ascending by `mtime`, with unknown mtime (`0`) sorted last,
 *   and `rel` as deterministic tie-breaker for same-second bursts.
 */
export function compareEntryIndices(
  entries: readonly SortableEntry[],
  a: number,
  b: number,
  order: SortOrder,
): number {
  const ea = entries[a];
  const eb = entries[b];
  if (order === "time") {
    const ta = ea.mtime;
    const tb = eb.mtime;
    if (ta !== tb) {
      if (ta === 0) return 1;
      if (tb === 0) return -1;
      return ta - tb;
    }
  }
  const byRel = compareRel(ea.rel, eb.rel);
  return byRel !== 0 ? byRel : a - b;
}

export function sortEntryIndices(
  indices: readonly number[],
  entries: readonly SortableEntry[],
  order: SortOrder,
): number[] {
  const out = [...indices];
  if (order === "name") {
    // Preserve scanner order (which is already sorted by rel) when indices are in order,
    // or sort by rel if needed.
    out.sort((a, b) => compareEntryIndices(entries, a, b, "name"));
    return out;
  }
  out.sort((a, b) => compareEntryIndices(entries, a, b, "time"));
  return out;
}
