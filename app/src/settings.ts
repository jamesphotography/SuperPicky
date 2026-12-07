import { useSyncExternalStore } from "react";

export type Theme = "dark" | "grey";

export interface Settings {
  theme: Theme;
  devHud: boolean;
  /** Show dot folders and folders the OS marks hidden (tree and subfolder scans). */
  showHidden: boolean;
  /** Bottom bar with the current view's shortcuts. */
  shortcutBar: boolean;
  /** Measure drive read speed for the folder tree. */
  driveSpeed: boolean;
}

const KEY = "bv.settings";
const DEFAULTS: Settings = { theme: "dark", devHud: false, showHidden: false, shortcutBar: true, driveSpeed: true };

function load(): Settings {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) ?? "{}") };
  } catch {
    return DEFAULTS;
  }
}

let current = load();
const listeners = new Set<() => void>();
document.documentElement.dataset.theme = current.theme;

export const getSettings = (): Settings => current;

export function updateSettings(patch: Partial<Settings>) {
  current = { ...current, ...patch };
  localStorage.setItem(KEY, JSON.stringify(current));
  document.documentElement.dataset.theme = current.theme;
  listeners.forEach((l) => l());
}

export function useSettings(): Settings {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => current,
  );
}
