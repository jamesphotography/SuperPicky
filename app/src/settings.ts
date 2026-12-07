import { useSyncExternalStore } from "react";

export type Theme = "dark" | "grey";

export interface Settings {
  theme: Theme;
  devHud: boolean;
}

const KEY = "bv.settings";
const DEFAULTS: Settings = { theme: "dark", devHud: false };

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
