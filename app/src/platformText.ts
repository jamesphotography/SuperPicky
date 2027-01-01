/**
 * 语言包里的快捷键和「废纸篓」按 Mac 写法；在其他系统上换成 Ctrl / Alt / Shift 和「回收站」。
 *
 * The language files write shortcuts and the Trash the Mac way; elsewhere they become
 * Ctrl / Alt / Shift and the Recycle Bin.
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
      .replace(/⇧/g, "Shift+")
      .replace(/清倒废纸篓/g, "清空回收站")
      .replace(/废纸篓/g, "回收站")
      .replace(/垃圾桶/g, "資源回收筒")
      .replace(/\bTrash\b/g, "Recycle Bin") as T;
  }
  if (!texts || typeof texts !== "object") return texts;
  return Object.fromEntries(Object.entries(texts).map(([k, v]) => [k, platformKeys(v, isMac)])) as T;
}
