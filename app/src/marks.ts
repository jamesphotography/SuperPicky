/**
 * Culling marks (rating, flag, colour label) per grid item.
 * Loaded from XMP when a folder opens; every change is written back
 * (RAW: NAME.xmp sidecar, JPEG: embedded), one write at a time.
 */
import { useSyncExternalStore } from "react";
import { loadMarks, marksRefreshChanged, saveMark } from "./api";

export type Flag = "pick" | "reject" | null;
export type Label = "red" | "yellow" | "green" | "blue" | "purple";
export const LABELS: Label[] = ["red", "yellow", "green", "blue", "purple"];

export interface Mark {
  rating: number; // 0–5
  flag: Flag;
  label: Label | null;
}

export const NO_MARK: Mark = Object.freeze({ rating: 0, flag: null, label: null });

let marks = new Map<number, Mark>();
let version = 0;
let generation = -1;
/** Items changed since the folder opened: loading must not overwrite them. */
let touched = new Set<number>();
let queue: Promise<unknown> = Promise.resolve();
let onError: (message: string) => void = () => {};
const listeners = new Set<() => void>();
const emit = () => {
  version++;
  listeners.forEach((l) => l());
};

export function getMark(idx: number): Mark {
  return marks.get(idx) ?? NO_MARK;
}

export function updateMark(idx: number, patch: Partial<Mark>) {
  const next = { ...getMark(idx), ...patch };
  // Write even when nothing seems to change: the file may hold the same mark
  // in a form other apps miss (xmp:Rating -1 reads as reject here, but
  // Lightroom only knows xmpDM:pick), and saving normalises it.
  marks.set(idx, next);
  touched.add(idx);
  emit();
  const gen = generation;
  if (gen < 0) return;
  queue = queue.then(() => saveMark(gen, idx, next)).catch((e) => onError(String(e)));
}

/** Lightroom-style toggles: pressing the current value again clears it. */
export function toggleLabel(idx: number, label: Label) {
  updateMark(idx, { label: getMark(idx).label === label ? null : label });
}

/** Clears marks immediately when switching folders (before async XMP load). */
export function resetMarks(gen: number) {
  marks = new Map();
  touched = new Set();
  generation = gen;
  emit();
}

/** Starts a new folder: clears marks, then fills them from XMP. */
export async function openMarks(gen: number) {
  if (generation !== gen) {
    marks = new Map();
    touched = new Set();
    generation = gen;
    emit();
  }
  const stored = await loadMarks(gen);
  if (generation !== gen) return;
  stored.forEach((m, i) => {
    if (m && !touched.has(i) && (m.rating > 0 || m.flag || m.label)) marks.set(i, m);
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
    if (m.rating > 0 || m.flag || m.label) {
      marks.set(idx, m);
    } else {
      marks.delete(idx);
    }
  }
  emit();
  return changed.length;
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
