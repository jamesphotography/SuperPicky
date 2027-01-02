/**
 * 双击打开照片的纯逻辑：在文件夹列表里找到那张照片，以及忙的时候让请求排队。
 * The pure parts of opening double-clicked photos: finding them in a folder's listing, and
 * holding requests back while the app is busy.
 */
import type { Entry, FilesAdded, OpenRequest } from "./api";
import { isVirtualRoot } from "./collections";
import type { Selection } from "./selection";

/** Same separators and Unicode form for paths from the system and from the listing. */
const norm = (path: string) => path.replace(/\\/g, "/").normalize("NFC");

/** The file name of a full path. */
export const baseName = (path: string) => path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1);

/**
 * Index of the item that `file` (a full path) belongs to in the listing of `root`, or null.
 * A RAW and its same-name JPG are one item; the extension may be spelled in either case.
 */
export function indexForFile(entries: readonly Entry[], root: string, file: string): number | null {
  if (isVirtualRoot(root)) {
    const at = entries.findIndex((e) => norm(e.rel) === norm(file));
    return at < 0 ? null : at;
  }
  const dir = norm(root).replace(/\/$/, "") + "/";
  const path = norm(file);
  if (!path.startsWith(dir)) return null;
  const name = path.slice(dir.length);
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || name.includes("/")) return null;
  const stem = name.slice(0, dot);
  const ext = name.slice(dot + 1).toLowerCase();
  let sibling: number | null = null;
  for (let i = 0; i < entries.length; i++) {
    const rel = norm(entries[i].rel);
    if (rel === name) return i;
    if (sibling === null && rel.slice(0, rel.lastIndexOf(".")) === stem && (entries[i].ext === ext || entries[i].sidecars.includes(ext))) {
      sibling = i;
    }
  }
  return sibling;
}

/** Selects the listed ones of `files`, the first of them current; null when none is listed. */
export function selectionForFiles(entries: readonly Entry[], root: string, files: readonly string[]): Selection | null {
  const found = files.map((f) => indexForFile(entries, root, f)).filter((i): i is number => i !== null);
  return found.length > 0 ? { active: found[0], anchor: found[0], set: new Set(found) } : null;
}

/** Holds the latest request while files are being changed or a dialog is open. */
export class OpenQueue {
  private waiting: OpenRequest | null = null;

  /** Runs the request now, or keeps it (instead of any older one) until {@link drain}. */
  submit(req: OpenRequest, busy: boolean, run: (req: OpenRequest) => void): "ran" | "queued" {
    this.waiting = busy ? req : null;
    if (busy) return "queued";
    run(req);
    return "ran";
  }

  /** Later photos of the waiting request's batch; false when they belong to no waiting request. */
  add(added: FilesAdded): boolean {
    const req = this.waiting;
    if (!req || req.files.length === 0 || req.path !== added.path) return false;
    this.waiting = { ...req, files: [...req.files, ...added.files] };
    return true;
  }

  /** Runs the waiting request once nothing is busy. Returns whether one is still waiting. */
  drain(busy: boolean, run: (req: OpenRequest) => void): boolean {
    const req = this.waiting;
    if (!req || busy) return req !== null;
    this.waiting = null;
    run(req);
    return false;
  }
}
