/**
 * Culling marks (rating, flag, colour label) per grid item.
 * In memory only for now: writing XMP comes with M1's metadata step.
 */
import { useSyncExternalStore } from "react";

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
  marks.set(idx, next);
  emit();
}

/** Lightroom-style toggles: pressing the current value again clears it. */
export function toggleLabel(idx: number, label: Label) {
  updateMark(idx, { label: getMark(idx).label === label ? null : label });
}

export function resetMarks() {
  marks = new Map();
  emit();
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
