/**
 * Culling marks (rating, flag, colour label) per grid item.
 * Loaded from XMP when a folder opens; every change is written back
 * (RAW: NAME.xmp sidecar, JPEG: embedded), one write at a time.
 *
 * Files never rated (no xmp:Rating, e.g. SuperPicky with "write rating" off)
 * show SuperPicky's rating from report.db (see {@link setSuperPickyRatings})
 * until the user rates them; that rating is shown only, never written.
 */
import { errorText } from "./errorText";
import { useSyncExternalStore } from "react";
import { loadMarks, marksRefreshChanged, saveMark } from "./api";

export type Flag = "pick" | "reject" | null;
export type Label = "red" | "yellow" | "green" | "blue" | "purple";
export const LABELS: Label[] = ["red", "yellow", "green", "blue", "purple"];

export interface Mark {
  rating: number; // 0–5
  flag: Flag;
  label: Label | null;
  /** No xmp:Rating in the file; missing = the file has a rating (0 included). */
  noRating?: boolean;
}

export const NO_MARK: Mark = Object.freeze({ rating: 0, flag: null, label: null, noRating: true });

let marks = new Map<number, Mark>();
let version = 0;
let generation = -1;
/** Items changed since the folder opened: loading must not overwrite them. */
let touched = new Set<number>();
/** SuperPicky ratings of the open folder (by item), shown for unrated files. */
let spRatings: readonly number[] | null = null;
/** getMark results with the SuperPicky rating filled in, so callers get stable objects. */
let filled = new Map<number, Mark>();
let queue: Promise<unknown> = Promise.resolve();
let onError: (message: string) => void = () => {};
/** Told about every rating change (e.g. to write it back to SuperPicky). */
let onRating: ((gen: number, idx: number, rating: number) => void) | null = null;
/** 用户改了任何标记 / Told about every mark the user sets. */
let onMark: ((gen: number, idx: number) => void) | null = null;
/**
 * Items whose flag a changed rating clears: SuperPicky photos, where a manual
 * rating voids the pick (SuperPicky clears it in the XMP and report.db alike).
 */
let ratingClearsFlag: ((idx: number) => boolean) | null = null;
const listeners = new Set<() => void>();
const emit = () => {
  version++;
  filled = new Map();
  listeners.forEach((l) => l());
};

export function getMark(idx: number): Mark {
  const m = marks.get(idx) ?? NO_MARK;
  const sp = m.noRating ? Math.min(5, Math.max(0, Math.round(spRatings?.[idx] ?? 0))) : 0;
  if (sp <= 0) return m;
  let f = filled.get(idx);
  if (!f) {
    f = { ...m, rating: sp };
    filled.set(idx, f);
  }
  return f;
}

/**
 * SuperPicky ratings for the open folder (index = grid item), or null when it has
 * none. Ignored if `gen` is not the open folder. Cleared when the folder changes.
 */
export function setSuperPickyRatings(gen: number, ratings: readonly number[] | null) {
  if (gen !== generation) return;
  spRatings = ratings;
  emit();
}

export function updateMark(idx: number, patch: Partial<Mark>) {
  const prev = getMark(idx);
  const next = { ...prev, ...patch };
  // Setting a rating makes it the user's own; other changes keep the file unrated.
  if ("rating" in patch) next.noRating = false;
  // Same step as SuperPicky's write-back, so the screen and the file agree at once.
  if ("rating" in patch && !("flag" in patch) && patch.rating !== prev.rating && ratingClearsFlag?.(idx)) {
    next.flag = null;
  }
  // Write even when nothing seems to change: the file may hold the same mark
  // in a form other apps miss (xmp:Rating -1 reads as reject here, but
  // Lightroom only knows xmpDM:pick), and saving normalises it.
  marks.set(idx, next);
  touched.add(idx);
  emit();
  const gen = generation;
  if (gen < 0) return;
  queue = queue.then(() => saveMark(gen, idx, next)).catch((e) => onError(errorText(e)));
  if ("rating" in patch) onRating?.(gen, idx, next.rating);
  onMark?.(gen, idx);
}

/** Lightroom-style toggles: pressing the current value again clears it. */
export function toggleLabel(idx: number, label: Label) {
  updateMark(idx, { label: getMark(idx).label === label ? null : label });
}

/**
 * Clears marks immediately when switching folders (before async XMP load).
 * `carry`: the photo on screen is the same one in both listings (item `from` in the old,
 * `to` in the new), so its mark stays visible until the XMP files are read. Its saves must
 * have finished ({@link flushMarks}).
 */
export function resetMarks(gen: number, carry?: { from: number; to: number }) {
  const kept = carry && marks.get(carry.from);
  marks = kept ? new Map([[carry.to, kept]]) : new Map();
  touched = new Set();
  spRatings = null;
  generation = gen;
  emit();
}

/** Starts a new folder: clears marks, then fills them from XMP. */
export async function openMarks(gen: number) {
  if (generation !== gen) {
    marks = new Map();
    touched = new Set();
    spRatings = null;
    generation = gen;
    emit();
  }
  const stored = await loadMarks(gen);
  if (generation !== gen) return;
  stored.forEach((m, i) => {
    // An explicit rating (0 included) is kept: it hides the SuperPicky rating.
    if (m && !touched.has(i) && (m.rating > 0 || m.flag || m.label || !m.noRating)) marks.set(i, m);
  });
  emit();
}

/** Waits until all queued XMP writes have finished before any move/copy/delete/rename. */
export function flushMarks(): Promise<void> {
  return queue.then(() => undefined);
}

/**
 * Flushes pending Birdsville writes, then stats & re-reads any XMP files changed
 * externally on disk (e.g. by Lightroom or SuperPicky). Returns count of updated entries.
 */
export async function refreshChangedMarks(gen: number): Promise<number> {
  await flushMarks();
  if (generation !== gen) return 0;
  const changed = await marksRefreshChanged(gen);
  if (generation !== gen || changed.length === 0) return 0;
  for (const [idx, m] of changed) {
    if (m.rating > 0 || m.flag || m.label || !m.noRating) {
      marks.set(idx, m);
    } else {
      marks.delete(idx);
    }
  }
  emit();
  return changed.length;
}

/** Who is told about rating changes, after the XMP write is queued; null to stop. */
export function setRatingChangeHandler(fn: ((gen: number, idx: number, rating: number) => void) | null) {
  onRating = fn;
}

/** 用户每次改标记都通知；null 停止 / Who is told about each mark the user sets; null to stop. */
export function setMarkChangeHandler(fn: ((gen: number, idx: number) => void) | null) {
  onMark = fn;
}

/** Which items lose their flag when their rating changes; null for none. */
export function setRatingClearsFlag(fn: ((idx: number) => boolean) | null) {
  ratingClearsFlag = fn;
}

/** Where failed writes are reported. */
export function setMarksErrorHandler(fn: (message: string) => void) {
  onError = fn;
}

/** Re-renders on any mark change; returns a counter to use as a memo key. */
export function useMarksVersion(): number {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => version,
  );
}
