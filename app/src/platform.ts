import type { SpPlatform } from "./spQueue";

/** 当前是否运行在 macOS（决定 ⌘ 键文案与窗口内边距）。Whether the app runs on macOS (drives the ⌘ label and window padding). */
export const IS_MAC = navigator.userAgent.includes("Mac");
/** 当前是否运行在 Windows（决定「资源管理器」等文案）。Whether the app runs on Windows (drives labels like "Explorer"). */
export const IS_WINDOWS = navigator.userAgent.includes("Windows");

/**
 * 选片队列用的平台标识：macOS 与 Windows 的文件系统默认不区分大小写，
 * 路径比较忽略大小写；其余按 Linux 处理（区分大小写）。
 *
 * Platform kind for the culling queue: macOS and Windows file systems are
 * case-insensitive by default, so path comparison lowercases there; anything
 * else is treated as Linux (case-sensitive).
 *
 * @returns 传给 spQueue 各函数的平台参数 / The platform argument for spQueue functions.
 */
export function spPlatform(): SpPlatform {
  if (IS_MAC) return "mac";
  if (IS_WINDOWS) return "windows";
  return "linux";
}
