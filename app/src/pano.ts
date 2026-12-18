import type { Entry } from "./api";

/** Panorama stitching needs two or more selected photos and no videos. */
export function canStitch(entries: Entry[], selected: number[]): boolean {
  if (selected.length < 2) return false;
  return selected.every((i) => entries[i] !== undefined && !entries[i].isVideo);
}
