import type { Opened } from "./api";

/** 照片的完整路径，序号无效时为 null / Full path of a photo, or null for an unknown index. */
export function entryPath(cur: Opened, idx: number): string | null {
  const entry = cur.entries[idx];
  if (!entry) return null;
  const sep = cur.root.includes("\\") ? "\\" : "/";
  const base = cur.root.endsWith("/") || cur.root.endsWith("\\") ? cur.root.slice(0, -1) : cur.root;
  return `${base}${sep}${entry.rel}`;
}
