/**
 * 修后的版本：DxO、Lightroom 等在原片旁边存的 `原名_DxO.dng`、`原名-编辑.tif`。
 * 引擎没有选过它们，这里只认出「它是哪张原片修出来的」，筛选和排序借用原片的结果；
 * 不给它们造选片记录，所以张数、鸟种统计和写回都碰不到它们。
 *
 * Edited versions: `A_DxO.dng`, `A-Edit.tif` and the like, saved next to their original. The engine
 * never rated them; filters and sorting borrow the original's results. They get no record of their
 * own, so counts, species statistics and write-backs leave them alone.
 */
import type { Entry } from "./api";

type EditedEntry = Pick<Entry, "rel" | "ext" | "isVideo">;

/** 修图软件会存成的格式；机内 RAW 不可能是修后的 / What editors save; a camera RAW is never an edit. */
const EDITED_EXTS = new Set(["dng", "jpg", "jpeg", "tif", "tiff", "png", "webp", "heic", "heif", "hif"]);
/** 和原片同名时也单独成一张的格式（见 scanner.rs 的 FINISHED）/ Listed apart even under the same name. */
const FINISHED_EXTS = new Set(["tif", "tiff", "png", "webp"]);
const SEPARATORS = new Set(["-", "_", " ", "."]);
/** `A-2`、`A (1)` 是重名时加的序号，是另一张照片 / A collision number: another photo, not an edit. */
const ONLY_NUMBER = /^[\d\s()._-]*$/;

const cache = new WeakMap<readonly EditedEntry[], Int32Array>();

/**
 * 每个条目的原片下标，不是修后版本的为 -1。同一份列表只算一次。
 * 有多个可能的原片时，先取名字最长的 RAW，没有 RAW 取名字最短的。
 *
 * The index of each entry's original, -1 when it is not an edited version; computed once per listing.
 * Of several candidates the RAW with the longest name wins, else the shortest name.
 */
export function originalsOf(entries: readonly EditedEntry[]): Int32Array {
  const known = cache.get(entries);
  if (known) return known;
  const out = new Int32Array(entries.length).fill(-1);
  const isRaw = (i: number) => !EDITED_EXTS.has(entries[i].ext.toLowerCase());
  const stems = entries.map((e) => {
    const slash = Math.max(e.rel.lastIndexOf("/"), e.rel.lastIndexOf("\\"));
    const dot = e.rel.lastIndexOf(".");
    return { full: dot > slash + 1 ? e.rel.slice(0, dot) : e.rel, name: slash + 1 };
  });
  const byStem = new Map<string, number>();
  entries.forEach((e, i) => {
    if (e.isVideo) return;
    const old = byStem.get(stems[i].full);
    const finished = (k: number) => FINISHED_EXTS.has(entries[k].ext.toLowerCase());
    if (old === undefined || (finished(old) && !finished(i))) byStem.set(stems[i].full, i);
  });
  entries.forEach((e, i) => {
    const ext = e.ext.toLowerCase();
    if (e.isVideo || !EDITED_EXTS.has(ext)) return;
    const { full, name } = stems[i];
    if (FINISHED_EXTS.has(ext)) {
      const same = byStem.get(full);
      if (same !== undefined && same !== i && !FINISHED_EXTS.has(entries[same].ext.toLowerCase())) {
        out[i] = same;
        return;
      }
    }
    let shortest = -1;
    let raw = -1;
    for (let j = name + 1; j < full.length; j++) {
      if (!SEPARATORS.has(full[j]) || ONLY_NUMBER.test(full.slice(j))) continue;
      const k = byStem.get(full.slice(0, j));
      if (k === undefined || k === i) continue;
      if (shortest < 0) shortest = k;
      if (isRaw(k)) raw = k;
    }
    out[i] = raw >= 0 ? raw : shortest;
  });
  // 修后的修后（`A_DxO.tif` → `A_DxO.dng` → `A.NEF`）一直追到最初的原片，只有它有选片记录。
  // An edit of an edit leads to the first original: only that one has a culling record.
  out.forEach((_, i) => {
    for (let hops = 0; hops < 8 && out[i] >= 0 && out[out[i]] >= 0 && out[out[i]] !== i; hops++) out[i] = out[out[i]];
  });
  cache.set(entries, out);
  return out;
}

/** 借用原片的记录：自己有就用自己的 / A photo's own record, or its original's. */
export function recordOrOriginal<T>(records: readonly (T | null)[], originals: Int32Array | undefined, idx: number): T | null {
  const own = records[idx];
  if (own) return own;
  const from = originals?.[idx] ?? -1;
  return from >= 0 ? (records[from] ?? null) : null;
}

/**
 * 把修后的版本挪到原片后面，不管按什么排序；原片没显示时留在原位。
 * `standIn`：原片收在连拍里没单独显示时，代表它的那张（封面）。
 *
 * Moves edited versions right behind their original, whatever the order; without a visible original
 * they stay put. `standIn` names the photo shown for an original hidden in a collapsed burst.
 */
export function placeEdited<T>(
  list: readonly T[],
  indexOf: (item: T) => number,
  originals: Int32Array,
  standIn?: (original: number) => number | undefined,
): T[] {
  if (!list.some((x) => originals[indexOf(x)] >= 0)) return [...list];
  const shown = new Set(list.map(indexOf));
  const anchorOf = (idx: number): number => {
    const at = originals[idx];
    if (at < 0 || shown.has(at)) return at;
    const cover = standIn?.(at);
    return cover !== undefined && cover !== idx && shown.has(cover) ? cover : -1;
  };
  const behind = new Map<number, T[]>();
  const rest: T[] = [];
  for (const item of list) {
    const anchor = anchorOf(indexOf(item));
    if (anchor < 0) rest.push(item);
    else behind.set(anchor, [...(behind.get(anchor) ?? []), item]);
  }
  return rest.flatMap((item) => [item, ...(behind.get(indexOf(item)) ?? [])]);
}
