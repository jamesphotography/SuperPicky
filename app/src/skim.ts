/** Grid hover-skim over a video's 12-frame strip (`thumb://…-strip`). */
export const SKIM_FRAMES = 12;

/** Frame under the pointer at `x` px across a box `width` px wide. */
export function skimFrame(x: number, width: number, frames = SKIM_FRAMES): number {
  if (!(width > 0) || !Number.isFinite(x)) return 0;
  return Math.min(frames - 1, Math.max(0, Math.floor((x / width) * frames)));
}

/** CSS `background-position` showing tile `frame` of a strip sized `frames*100% 100%`. */
export function stripPosition(frame: number, frames = SKIM_FRAMES): string {
  return `${(frame / (frames - 1)) * 100}% 0%`;
}

/** A loaded image is a real strip, not the backend's placeholder. */
export function isStrip(naturalWidth: number, naturalHeight: number, frames = SKIM_FRAMES): boolean {
  return naturalHeight > 0 && naturalWidth >= naturalHeight * (frames / 4);
}
