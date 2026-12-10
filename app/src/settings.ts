import { useSyncExternalStore } from "react";
import type { Editor } from "./api";

export type Theme = "dark" | "grey";
export type StagingMode = "auto" | "always" | "never";

export interface Settings {
  theme: Theme;
  devHud: boolean;
  /** Show dot folders and folders the OS marks hidden (tree and subfolder scans). */
  showHidden: boolean;
  /** Bottom bar with the current view's shortcuts. */
  shortcutBar: boolean;
  /** Measure drive read speed for the folder tree. */
  driveSpeed: boolean;
  /** Delete grid thumbnails on disk not viewed for this many days; null = never. */
  thumbCacheMaxDays: number | null;
  /** Overlay camera AF focus point in loupe and compare views (F). */
  showFocusPoint: boolean;
  /** null = first launch, populated from editorDefaults() once and persisted. */
  editors: Editor[] | null;
  /** null = defaultStagingDir() (~/Pictures/Birdsville). */
  stagingDir: string | null;
  stagingMode: StagingMode;
  /** Custom SuperPicky executable path; null = platform default. */
  superpickyProgram: string | null;
  /** Optional prefix arguments before subcommand (default ["--cli"]; dev mode e.g. ["/path/superpicky_cli.py"]). */
  superpickyPrefixArgs: string[] | null;
  /** Remember last auto-identify (-i) toggle in the SuperPicky launch dialog. */
  superpickyAutoIdentify: boolean;
  /** Local oMLX HTTP base URL for Q-ReAlign aesthetics scoring. */
  omlxBaseUrl: string;
  /** Target oMLX model ID for Q-ReAlign aesthetics scoring. */
  aestheticsModelId: string;
  /** Automatically unload other resident oMLX models before loading Q-ReAlign. */
  aestheticsAutoUnloadOther: boolean;
}

const KEY = "bv.settings";
const DEFAULTS: Settings = {
  theme: "dark",
  devHud: false,
  showHidden: false,
  shortcutBar: true,
  driveSpeed: true,
  thumbCacheMaxDays: 90,
  showFocusPoint: true,
  editors: null,
  stagingDir: null,
  stagingMode: "auto",
  superpickyProgram: null,
  superpickyPrefixArgs: null,
  superpickyAutoIdentify: false,
  omlxBaseUrl: "http://127.0.0.1:18432",
  aestheticsModelId: "Q-ReAlign-Pro-9B-bf16",
  aestheticsAutoUnloadOther: false,
};

function load(): Settings {
  if (typeof localStorage === "undefined") return DEFAULTS;
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) ?? "{}") };
  } catch {
    return DEFAULTS;
  }
}

let current = load();
const listeners = new Set<() => void>();
if (typeof document !== "undefined") {
  document.documentElement.dataset.theme = current.theme;
}

export const getSettings = (): Settings => current;

export function updateSettings(patch: Partial<Settings>) {
  current = { ...current, ...patch };
  if (typeof localStorage !== "undefined") {
    localStorage.setItem(KEY, JSON.stringify(current));
  }
  if (typeof document !== "undefined") {
    document.documentElement.dataset.theme = current.theme;
  }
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
