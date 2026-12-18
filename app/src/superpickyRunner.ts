import type { SuperPickyConfig } from "./api";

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
 * Builds the `SuperPickyConfig` with Birdsville's UI language, which the bundled engine
 * receives as `--lang` (only when it supports it) so its messages, setting labels and
 * new folder names match Birdsville. `program` and `prefixArgs` are always left empty so
 * the backend resolves the bundled engine.
 */
export function getSuperPickyConfig(
  lang: string | null = currentUiLanguage(),
): SuperPickyConfig {
  return { program: "", prefixArgs: [], lang };
}
