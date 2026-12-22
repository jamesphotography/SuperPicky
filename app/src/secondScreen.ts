import { invoke } from "@tauri-apps/api/core";
import { shortcutKey } from "./shortcutKey";

/** Window label and events of the second screen (see `src-tauri/src/second_screen.rs`). */
export const PHOTO_EVENT = "second-screen-photo";
export const READY_EVENT = "second-screen-ready";
export const KEY_EVENT = "second-screen-key";
export const CLOSED_EVENT = "second-screen-closed";

export interface SecondScreenPhoto {
  generation: number;
  idx: number;
  /** Rotation counter of the picture, so a rotated photo is loaded again. */
  version: number;
  name: string;
  rating: number;
}

export const isSecondScreen = (search: string): boolean => new URLSearchParams(search).get("window") === "second";

export const setSecondScreen = (open: boolean) => invoke<void>("set_second_screen", { open });

/** Keys the main window handles: moving between photos and marks. Zoom stays in this window. */
export function forwardsToMain(e: Pick<KeyboardEvent, "key" | "code" | "metaKey" | "ctrlKey" | "altKey">): boolean {
  if (e.metaKey || e.ctrlKey || e.altKey) return false;
  return /^(arrow(left|right|up|down)|home|end|[0-9pxus])$/.test(shortcutKey(e));
}
