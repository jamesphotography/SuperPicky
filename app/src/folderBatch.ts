import type {
  FolderConflictStrategy,
  FolderCopyVerifyReport,
  FolderMovePreflight,
  FolderMoveResult,
  RemoveVerifiedResult,
} from "./api";
import { within } from "./drives";

/**
 * 文件夹树多选和批量移动的规则，不含界面。每个文件夹仍走原有的单个移动命令，保护都在那里。
 *
 * Rules for selecting several folders in the tree and moving them together, without any UI.
 * Every folder still goes through the single-folder commands, which hold the safety checks.
 */

/** 树里的一行；同一个文件夹可能出现两次，所以用 `key` 区分。One tree row; a folder can appear twice, hence `key`. */
export interface TreeRow {
  key: string;
  path: string;
  /** 磁盘和系统目录不能选。Drives and standard places cannot be selected. */
  movable: boolean;
}

export interface FolderSelection {
  paths: ReadonlySet<string>;
  /** Shift 连选的起点（行的 `key`）。Where a Shift range starts (a row's `key`). */
  anchor: string | null;
}

export const NO_FOLDERS: FolderSelection = Object.freeze({ paths: new Set<string>(), anchor: null });

const trimEnd = (p: string) => p.replace(/[\\/]+$/, "");

export function parentPath(path: string): string {
  const p = trimEnd(path);
  const i = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"));
  return i <= 0 ? "/" : p.slice(0, i);
}

export function folderName(path: string): string {
  const p = trimEnd(path);
  return p.slice(Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\")) + 1);
}

/**
 * 还没有多选时，正打开的文件夹算作第一个，和访达、资源管理器一样。只限同一层：
 * 否则在打开的父文件夹里挑子文件夹，会把父文件夹也带上。
 *
 * With nothing selected yet, the open folder counts as the first one, as in Finder and
 * Explorer. Siblings only: picking subfolders of the open folder must not take the folder itself.
 */
function seed(rows: readonly TreeRow[], clicked: TreeRow, current: string | null): TreeRow | undefined {
  if (current === null || current === clicked.path || parentPath(current) !== parentPath(clicked.path)) return undefined;
  return rows.find((r) => r.movable && r.path === current);
}

/** ⌘ / Ctrl 点击：加选或取消一个。⌘ / Ctrl click: add or remove one folder. */
export function toggleFolder(
  sel: FolderSelection,
  rows: readonly TreeRow[],
  key: string,
  current: string | null,
): FolderSelection {
  const row = rows.find((r) => r.key === key);
  if (!row?.movable) return sel;
  const paths = new Set(sel.paths);
  if (paths.size === 0) {
    const first = seed(rows, row, current);
    if (first) paths.add(first.path);
  }
  if (!paths.delete(row.path)) paths.add(row.path);
  return paths.size === 0 ? NO_FOLDERS : { paths, anchor: key };
}

/** Shift 点击：选中起点到这一行之间的文件夹。Shift click: select from the anchor to this row. */
export function rangeFolders(
  sel: FolderSelection,
  rows: readonly TreeRow[],
  key: string,
  current: string | null,
): FolderSelection {
  const to = rows.findIndex((r) => r.key === key);
  if (to < 0 || !rows[to].movable) return sel;
  const anchor = rows.find((r) => r.key === sel.anchor) ?? seed(rows, rows[to], current) ?? rows[to];
  const from = rows.indexOf(anchor);
  const span = rows.slice(Math.min(from, to), Math.max(from, to) + 1);
  return { paths: new Set(span.filter((r) => r.movable).map((r) => r.path)), anchor: anchor.key };
}

/**
 * 只算看得见的行：折叠、过滤后看不见的，或已经不在的文件夹，不能被悄悄一起移走。
 * Visible rows only: a folder hidden by collapsing or filtering must never be moved unseen.
 */
export function visibleSelection(sel: FolderSelection, rows: readonly TreeRow[]): string[] {
  if (sel.paths.size === 0) return [];
  return [...new Set(rows.filter((r) => r.movable && sel.paths.has(r.path)).map((r) => r.path))];
}

/** 父文件夹已选中时，去掉它里面的。Drops folders that lie inside another selected one. */
export function topmostFolders(paths: readonly string[]): string[] {
  return paths.filter((p) => !paths.some((o) => o !== p && within(p, o)));
}

/** 能否把这些文件夹放进 `dest`。Whether these folders can go into `dest`. */
export function canMoveInto(srcs: readonly string[], dest: string): boolean {
  const d = trimEnd(dest) || "/";
  return srcs.length > 0 && !srcs.some((s) => within(d, trimEnd(s))) && srcs.some((s) => parentPath(s) !== d);
}

/**
 * 是否会重名：目标里已有，或选中的文件夹彼此同名（来自不同的父文件夹）。
 * Whether names clash, with the destination or among the selected folders themselves.
 */
export function hasNameClash(items: readonly FolderMovePreflight[]): boolean {
  const names = items.map((i) => folderName(i.src).normalize("NFC").toLowerCase());
  return items.some((i) => i.targetExists) || new Set(names).size < names.length;
}

export type BatchStrategy = Extract<FolderConflictStrategy, "rename" | "merge">;

export interface BatchOutcome {
  src: string;
  /**
   * moved 已移走；partial 新位置已完整，但原处还留着改动过或没校验的文件；
   * kept 已复制，原文件夹没删；failed 没有移动；cancelled 取消时还没轮到或复制到一半。
   */
  status: "moved" | "partial" | "kept" | "failed" | "cancelled";
  dest?: string;
  message?: string;
}

export interface BatchMoveDeps {
  assertFree: (path: string) => void;
  moveSame: (src: string, strategy: FolderConflictStrategy) => Promise<FolderMoveResult>;
  copyVerify: (src: string, strategy: FolderConflictStrategy) => Promise<FolderCopyVerifyReport>;
  cancelled: () => boolean;
  onItem: (index: number, item: FolderMovePreflight) => void;
  errorText: (e: unknown) => string;
}

/**
 * 逐个移动；一个失败不影响其余。跨磁盘的只复制并校验，原文件夹留给 `removeCopied`。
 * Moves one by one; a failure does not stop the rest. Across drives folders are only copied and
 * verified; the originals are left for `removeCopied`.
 */
export async function moveFolders(
  items: readonly FolderMovePreflight[],
  strategy: BatchStrategy,
  deps: BatchMoveDeps,
): Promise<{ outcomes: BatchOutcome[]; copied: FolderCopyVerifyReport[] }> {
  const outcomes: BatchOutcome[] = [];
  const copied: FolderCopyVerifyReport[] = [];
  for (const [i, item] of items.entries()) {
    const { src } = item;
    if (deps.cancelled()) {
      outcomes.push({ src, status: "cancelled" });
      continue;
    }
    deps.onItem(i, item);
    // A file in the way cannot be merged into.
    const how: BatchStrategy = item.targetExists && !item.targetIsDir ? "rename" : strategy;
    try {
      deps.assertFree(src);
      if (item.sameVolume) {
        const r = await deps.moveSame(src, how);
        outcomes.push({ src, status: r.sourceRemoved ? "moved" : "partial", dest: r.dest });
      } else {
        copied.push(await deps.copyVerify(src, how));
      }
    } catch (e) {
      outcomes.push(
        deps.cancelled() && !item.sameVolume
          ? { src, status: "cancelled" }
          : { src, status: "failed", message: deps.errorText(e) },
      );
    }
  }
  return { outcomes, copied };
}

/**
 * 用户确认后移走已复制的原文件夹。复制后改动过的文件不在校验记录里，会留在原处。
 * Removes the originals once the user agreed. Files changed since the copy stay where they are.
 */
export async function removeCopied(
  copied: readonly FolderCopyVerifyReport[],
  deps: {
    assertFree: (path: string) => void;
    remove: (report: FolderCopyVerifyReport) => Promise<RemoveVerifiedResult>;
    errorText: (e: unknown) => string;
  },
): Promise<BatchOutcome[]> {
  const out: BatchOutcome[] = [];
  for (const r of copied) {
    try {
      deps.assertFree(r.src);
      const res = await deps.remove(r);
      out.push({ src: r.src, status: res.sourceRemoved ? "moved" : "partial", dest: r.dest });
    } catch (e) {
      out.push({ src: r.src, status: "kept", dest: r.dest, message: deps.errorText(e) });
    }
  }
  return out;
}
