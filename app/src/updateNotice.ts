import type { UpdateCheckResult } from "./api";

/**
 * 启动时自动检查的结果要不要提示：有新版、且不是用户已关掉提示的那一版，才返回版本号。
 * 没有新版、断网、清单出错时都不提示，不打扰用户。
 * Which version the start-up check should announce: only a newer one the user has not
 * dismissed. Being up to date, offline or a bad manifest all stay silent.
 */
export function versionToAnnounce(result: UpdateCheckResult, dismissed: string): string | null {
  if (!result.hasUpdate || !result.latestVersion || result.latestVersion === dismissed) return null;
  return result.latestVersion;
}
