import type { SuperPickyConfig } from "./api";
import type { Settings } from "./settings";

function normalizeFolderPath(p: string): string {
  const unified = p.replace(/\\/g, "/").replace(/\/+$/, "");
  return unified === "" ? (p.includes("\\") ? "\\" : "/") : unified;
}

/**
 * Returns true when `targetPath` is the same folder as `runningDir` or a descendant subfolder of it.
 * Used to pause Birdsville XMP/rotation writes while SuperPicky is mutating metadata in `runningDir`.
 */
export function isPathUnderRunningSuperPicky(
  targetPath: string | null | undefined,
  runningDir: string | null | undefined,
): boolean {
  if (!targetPath || !runningDir) return false;
  const target = normalizeFolderPath(targetPath);
  const running = normalizeFolderPath(runningDir);
  if (target === running) return true;
  const prefix = running === "/" ? "/" : `${running}/`;
  return target.startsWith(prefix);
}

/**
 * Birdsville's UI language, read from `<html lang>` (kept in step by `i18n/index.ts`) so this
 * module stays free of the i18n setup; `null` outside a browser (tests).
 */
function currentUiLanguage(): string | null {
  return typeof document !== "undefined" && document.documentElement.lang ? document.documentElement.lang : null;
}

/**
 * Builds the `SuperPickyConfig` from user settings plus Birdsville's UI language, which the
 * engine receives as `--lang` (only when it supports it) so its messages, setting labels and
 * new folder names match Birdsville. An empty `program` means the platform default.
 */
export function getSuperPickyConfig(
  settings: Pick<Settings, "superpickyProgram" | "superpickyPrefixArgs">,
  lang: string | null = currentUiLanguage(),
): SuperPickyConfig {
  const program = settings.superpickyProgram?.trim();
  // Blank program: the backend picks the platform default but keeps `lang`.
  if (!program) return { program: "", prefixArgs: [], lang };
  const prefixArgs =
    settings.superpickyPrefixArgs !== null
      ? settings.superpickyPrefixArgs
      : ["--cli"];
  return { program, prefixArgs, lang };
}
