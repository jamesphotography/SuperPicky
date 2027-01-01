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

/** EXIF "YYYY:MM:DD HH:MM:SS" or "YYYY:MM:DD HH:MM:SS.fff" (no zone) as local-time milliseconds; null if unusable. */
export function parseTaken(taken: string | null | undefined): number | null {
  const m = taken ? /^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?/.exec(taken) : null;
  if (!m) return null;
  const [y, mo, d, h, mi, se] = m.slice(1, 7).map(Number);
  if (y < 1900 || mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || se > 60) return null;
  const sub = m[7];
  const ms = sub ? Number(sub.slice(0, 3).padEnd(3, "0")) : 0;
  const t = new Date(y, mo - 1, d, h, mi, se, ms).getTime();
  return Number.isFinite(t) ? t : null;
}

/** Sort key for "time" order: `t` (0 = unknown), the group's original `rel`, and whether this is an export of it. */
export interface TimeKey {
  t: number;
  group: string;
  derived: boolean;
}

const SEPARATORS = new Set(["-", "_", " ", "."]);

function splitRel(rel: string): { dir: string; stem: string } {
  const slash = rel.lastIndexOf("/");
  const name = rel.slice(slash + 1);
  const dot = name.lastIndexOf(".");
  return { dir: rel.slice(0, slash + 1), stem: dot > 0 ? name.slice(0, dot) : name };
}

/**
 * Keys for "time" order over the whole folder (not just the visible subset, so an
 * export whose original is filtered out still sorts at the original's time).
 * An export is a file in the same folder whose stem is another file's stem
 * followed by `-`, `_`, space or `.` (shortest such original wins); it takes the
 * original's time and sorts right after it. Time = EXIF capture time, else mtime.
 */
export function buildTimeKeys(entries: readonly SortableEntry[], taken?: readonly (string | null)[]): TimeKey[] {
  const parts = entries.map((e) => splitRel(e.rel));
  const byStem = new Map<string, number>();
  parts.forEach((p, i) => {
    const k = p.dir + p.stem;
    if (!byStem.has(k)) byStem.set(k, i);
  });
  const time = (i: number) => parseTaken(taken?.[i]) ?? entries[i].mtime;
  return entries.map((e, i) => {
    const { dir, stem } = parts[i];
    for (let j = 1; j < stem.length; j++) {
      if (!SEPARATORS.has(stem[j])) continue;
      const orig = byStem.get(dir + stem.slice(0, j));
      if (orig !== undefined && orig !== i) return { t: time(orig), group: entries[orig].rel, derived: true };
    }
    return { t: time(i), group: e.rel, derived: false };
  });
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
  keys?: readonly TimeKey[],
): number {
  const ea = entries[a];
  const eb = entries[b];
  if (order === "time" && keys) {
    const ka = keys[a];
    const kb = keys[b];
    if (ka.t !== kb.t) {
      if (ka.t === 0) return 1;
      if (kb.t === 0) return -1;
      return ka.t - kb.t;
    }
    if (ka.group !== kb.group) return compareRel(ka.group, kb.group);
    if (ka.derived !== kb.derived) return ka.derived ? 1 : -1;
  } else if (order === "time") {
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
