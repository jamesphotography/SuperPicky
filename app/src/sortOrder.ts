import type { Entry } from "./api";
import { originalsOf } from "./edited";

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

/**
 * 整个文件夹的时间排序键（不只是显示出来的，成品的原片被筛掉时仍按原片的时间排）。
 * 时间取拍摄时间，没有就用修改时间。哪张是修图成品由 `originalsOf` 判断，重号加的 `(2)` 和相机 RAW 都不算。
 * 成品只在读不到自己的拍摄时间、或和原片是同一刻时，才用原片的时间并排在它后面。
 *
 * Keys for "time" order over the whole folder (not just the visible subset, so an export whose original
 * is filtered out still sorts at the original's time). Time = EXIF capture time, else mtime. `originalsOf`
 * tells which files are exports; a photo numbered `(2)` or a camera RAW never is. An export takes its
 * original's time, and sorts right after it, only when its own is unknown or the same moment.
 */
export function buildTimeKeys(
  entries: readonly (SortableEntry & Pick<Entry, "ext" | "isVideo">)[],
  taken?: readonly (string | null)[],
): TimeKey[] {
  const originals = originalsOf(entries);
  const shot = entries.map((_, i) => parseTaken(taken?.[i]));
  const time = (i: number) => shot[i] ?? entries[i].mtime;
  /** 有的软件会丢掉秒的小数 / Some editors drop the fraction of a second. */
  const sameMoment = (a: number, b: number | null) => b !== null && Math.abs(a - b) < 1000;
  return entries.map((e, i) => {
    const orig = originals[i];
    const own = shot[i];
    return orig >= 0 && (own === null || sameMoment(own, shot[orig]))
      ? { t: time(orig), group: entries[orig].rel, derived: true }
      : { t: time(i), group: e.rel, derived: false };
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
