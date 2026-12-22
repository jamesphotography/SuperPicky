/**
 * 语言包里的快捷键按 Mac 写法；在其他系统上换成 Ctrl / Alt / Shift。
 *
 * The language files write shortcuts the Mac way; elsewhere they become Ctrl / Alt / Shift.
 *
 * @param texts 一条文字或整个语言包 / One text or a whole language file.
 */
export function platformKeys<T>(texts: T, isMac: boolean): T {
  if (isMac) return texts;
  if (typeof texts === "string") {
    return texts
      .replace(/⇧⌘|⌘⇧/g, "Ctrl+Shift+")
      .replace(/⌘⌥/g, "Ctrl+Alt+")
      .replace(/⌘ /g, "Ctrl ")
      .replace(/⌘/g, "Ctrl+")
      .replace(/⌥/g, "Alt+")
      .replace(/⇧/g, "Shift+") as T;
  }
  if (!texts || typeof texts !== "object") return texts;
  return Object.fromEntries(Object.entries(texts).map(([k, v]) => [k, platformKeys(v, isMac)])) as T;
}
