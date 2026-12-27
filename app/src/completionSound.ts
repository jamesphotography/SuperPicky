import { playCompletionSound, superpickyConfigGet } from "./api";
import { valuesOf } from "./engineSettings";
import { getSuperPickyConfig } from "./superpickyRunner";
import type { SpQueueItem } from "./spQueue";

const SOUND_ERRORS = ["unsupported", "unreadable", "tooLarge", "notAudio", "saveFailed"];

/** The text key for an error code from choosing a sound file; null for any other error. */
export function soundErrorKey(code: string): string | null {
  return SOUND_ERRORS.includes(code) ? `engineSettings.sound.error.${code}` : null;
}

/** A queue ends with a sound when at least one folder finished and the user did not stop it. */
export function queueDeservesSound(items: Pick<SpQueueItem, "result">[], cancelled: boolean): boolean {
  return !cancelled && items.some((i) => i.result === "done");
}

/** Plays the completion sound unless the user switched it off in the culling settings. */
export async function announceCompletion(): Promise<void> {
  try {
    const sections = await superpickyConfigGet(getSuperPickyConfig());
    if (sections && valuesOf(sections).completion_sound_enabled === false) return;
    await playCompletionSound();
  } catch {
    // A missing sound must never look like a failed cull.
  }
}
