import type { Opened } from "./api";
import { fullPathOfEntry } from "./collections";

/** 照片的完整路径，序号无效时为 null / Full path of a photo, or null for an unknown index. */
export function entryPath(cur: Opened, idx: number): string | null {
  const entry = cur.entries[idx];
  return entry ? fullPathOfEntry(cur.root, entry.rel) : null;
}
