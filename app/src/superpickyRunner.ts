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
 * Builds an optional `SuperPickyConfig` from user settings.
 * Returns `null` when no custom program is configured so the backend uses its platform default.
 */
export function getSuperPickyConfig(settings: Pick<Settings, "superpickyProgram" | "superpickyPrefixArgs">): SuperPickyConfig | null {
  const program = settings.superpickyProgram?.trim();
  if (!program) return null;
  const prefixArgs =
    settings.superpickyPrefixArgs !== null
      ? settings.superpickyPrefixArgs
      : ["--cli"];
  return { program, prefixArgs };
}
