/**
 * 「待复核」：打开的一批照片、看过哪些，以及还没收尾的批次列表。
 * 批次用虚拟根 `batch://<id>`，条目的 `rel` 是完整路径，和收藏夹一样。
 *
 * Photos waiting to be reviewed: the open batch, which photos were seen, and the list of batches.
 * A batch has the virtual root `batch://<id>`; every `rel` in it is a full path, as in collections.
 */
import { useSyncExternalStore } from "react";
import { reviewBatches, reviewSeen, type Opened, type ReviewBatch } from "./api";
import { REVIEW_ROOT_PREFIX, fullPathOfEntry, normalizePhotoPath } from "./collections";

const clean = (dir: string) => normalizePhotoPath(dir).replace(/\/+$/, "");
const isInside = (path: string, dir: string) => {
  const [p, d] = [clean(path), clean(dir)];
  return p === d || p.startsWith(`${d}/`);
};

export const reviewRoot = (id: number) => `${REVIEW_ROOT_PREFIX}${id}`;

export function reviewIdOfRoot(root: string | null | undefined): number | null {
  return root?.startsWith(REVIEW_ROOT_PREFIX) ? Number(root.slice(REVIEW_ROOT_PREFIX.length)) : null;
}

/** 打开的内容实际在哪些文件夹里 / The real folders behind what is open. */
export function folderRoots(cur: Opened): string[] {
  return cur.review?.dirs ?? cur.species?.dirs ?? [cur.root];
}

/** 一个列表里有好几个文件夹的照片 / One listing with the photos of several folders. */
export const spansFolders = (cur: Opened): boolean => !!(cur.review || cur.species);

/** `path`（文件夹）里的变化在当前视图里看得到 / A change in the folder `path` shows in the open view. */
export function insideFolder(path: string, cur: Opened, recursive: boolean): boolean {
  return folderRoots(cur).some((r) => clean(r) === clean(path) || ((recursive || spansFolders(cur)) && isInside(path, r)));
}

/** 这些文件夹共同的上级；没有时为空 / The folder all of them lie in; empty when there is none. */
export function commonDir(dirs: readonly string[]): string {
  if (dirs.length === 0) return "";
  const split = dirs.map((d) => d.split(/[\\/]/));
  let n = 0;
  while (split.every((p) => n < p.length && p[n] === split[0][n])) n++;
  const sep = dirs[0].includes("\\") ? "\\" : "/";
  return split[0].slice(0, n).join(sep);
}

/** 文件夹名；`YYYY/MM/DD` 结构拼回完整日期 / The folder's name; the whole date for `YYYY/MM/DD`. */
function dayName(dir: string): string {
  const parts = dir.split(/[\\/]/).filter(Boolean);
  const [year, month, day] = parts.slice(-3);
  if (/^\d{4}$/.test(year) && /^\d\d$/.test(month) && /^\d\d$/.test(day)) return `${year}-${month}-${day}`;
  return parts.pop() ?? dir;
}

/** 一批的名字：日期范围，或文件夹名 / A batch's name: its range of days, or a folder name. */
export function batchName(dirs: readonly string[]): string {
  const names = dirs.map(dayName).sort();
  const [first, last] = [names[0] ?? "", names[names.length - 1] ?? ""];
  if (names.length < 2) return first;
  if (!names.every((n) => /^\d{4}-\d\d-\d\d$/.test(n))) return `${first} +${names.length - 1}`;
  return first.slice(0, 4) === last.slice(0, 4) ? `${first.slice(5)} ~ ${last.slice(5)}` : `${first} ~ ${last}`;
}

// ---- 看过的照片 / Photos that were seen ----

/** 打开的批次；普通文件夹为 null / The open batch, null for an ordinary folder. */
let openId: number | null = null;
/** 「日期文件夹|文件名」，照片换了子文件夹也认得 / "day folder|file name": survives a move to a subfolder. */
let seen: ReadonlySet<string> = new Set();
/** 普通文件夹里已经报告过的 / Already reported, in an ordinary folder. */
let reported = new Set<string>();
let seenVersion = 0;
const seenListeners = new Set<() => void>();

function photoKey(dirs: readonly string[], rel: string): string {
  const owner = dirs.map(clean).filter((d) => isInside(rel, d)).sort((a, b) => b.length - a.length)[0] ?? "";
  return `${owner}|${rel.slice(rel.lastIndexOf("/") + 1).toLowerCase()}`;
}

const keyCache = new WeakMap<Opened, string[]>();
function keyOf(cur: Opened, idx: number): string {
  let keys = keyCache.get(cur);
  if (!keys) {
    const dirs = folderRoots(cur);
    keys = cur.entries.map((e) => photoKey(dirs, e.rel));
    keyCache.set(cur, keys);
  }
  return keys[idx];
}

function setSeen(next: ReadonlySet<string>) {
  seen = next;
  seenVersion++;
  seenListeners.forEach((l) => l());
}

/** 换了打开的内容 / Another folder or batch is open. */
export function reviewOpened(cur: Opened | null): void {
  const review = cur?.review;
  // 重新列出同一批时保留刚看过的：后端可能还没记完。
  // The same batch again: keep what was just seen, the backend may not have it yet.
  const next = new Set(review && review.id === openId ? seen : []);
  if (cur) review?.seen.forEach((s, i) => s && next.add(keyOf(cur, i)));
  openId = review?.id ?? null;
  reported = new Set();
  setSeen(next);
}

export function isSeen(cur: Opened, idx: number): boolean {
  return seen.has(keyOf(cur, idx));
}

/** 「未看」筛选打开时的名单 / The list the "not seen" filter starts from. */
export const seenKeys = (): ReadonlySet<string> => seen;
export const isIn = (keys: ReadonlySet<string>, cur: Opened, idx: number) => keys.has(keyOf(cur, idx));

/** 看过这张了。普通文件夹里也记，照片可能属于某一批。 / Seen; also outside a batch, as the photo may be in one. */
export function markSeen(cur: Opened, idx: number): void {
  const entry = cur.entries[idx];
  if (!entry || entry.isVideo) return;
  const path = fullPathOfEntry(cur.root, entry.rel);
  if (cur.review) {
    if (isSeen(cur, idx)) return;
    setSeen(new Set(seen).add(keyOf(cur, idx)));
  } else {
    if (reported.has(path)) return;
    reported.add(path);
  }
  void reviewSeen([path]).catch((e) => console.warn("review:", e));
}

export function countSeen(cur: Opened): { seen: number; total: number } {
  const n = { seen: 0, total: 0 };
  cur.entries.forEach((e, i) => {
    if (e.isVideo) return;
    n.total++;
    if (isSeen(cur, i)) n.seen++;
  });
  return n;
}

/** 从这里接着看：`items` 里第一张没看过的，都看过就回到第一张 / Where to go on: the first of `items` not seen. */
export function firstUnseen(cur: Opened, items: readonly number[]): number | null {
  return items.find((i) => !cur.entries[i]?.isVideo && !isSeen(cur, i)) ?? items[0] ?? null;
}

export function useSeenVersion(): number {
  return useSyncExternalStore(
    (l) => {
      seenListeners.add(l);
      return () => seenListeners.delete(l);
    },
    () => seenVersion,
  );
}

// ---- 批次列表 / The list of batches ----

let batches: readonly ReviewBatch[] = [];
let asked = 0;
const batchListeners = new Set<() => void>();

/** 重新读取批次和进度；读完前保留旧的 / Re-reads the batches; the old ones stay until then. */
export async function refreshReviews(showHidden: boolean): Promise<void> {
  const mine = ++asked;
  try {
    const next = await reviewBatches(showHidden);
    if (mine !== asked) return;
    batches = next;
    batchListeners.forEach((l) => l());
  } catch (e) {
    console.warn("review:", e);
  }
}

/** 打开前要知道它在哪块盘上 / Needed before opening, to know its drive. */
export const reviewDirs = (id: number): string[] => batches.find((b) => b.id === id)?.dirs ?? [];

export function useReviews(): readonly ReviewBatch[] {
  return useSyncExternalStore(
    (l) => {
      batchListeners.add(l);
      return () => batchListeners.delete(l);
    },
    () => batches,
  );
}
