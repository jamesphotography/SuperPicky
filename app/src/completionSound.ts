import { playCompletionSound, superpickyConfigGet } from "./api";
import { valuesOf } from "./engineSettings";
import { getSuperPickyConfig } from "./superpickyRunner";
import type { SpQueueItem } from "./spQueue";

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
