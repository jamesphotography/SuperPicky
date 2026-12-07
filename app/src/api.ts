import { convertFileSrc, invoke } from "@tauri-apps/api/core";

export interface Entry {
  rel: string;
  size: number;
  mtime: number;
  ext: string;
  /** Extensions paired with this item, e.g. ["jpg"]. */
  sidecars: string[];
}

export type FolderKind = "system" | "volume" | "network" | "home" | "pictures" | "movies" | "documents" | "desktop" | "downloads";

export interface FolderNode {
  name: string;
  path: string;
  /** Disks and the user's standard folders. */
  kind: FolderKind | null;
  hasChildren: boolean;
  imageCount: number;
  countCapped: boolean;
}

export interface FileInfo {
  path: string;
  width: number | null;
  height: number | null;
  orientation: number | null;
  make: string | null;
  model: string | null;
  lens: string | null;
  exposure: string | null;
  fNumber: number | null;
  focalLength: number | null;
  iso: number | null;
  taken: string | null;
}

export interface Opened {
  generation: number;
  root: string;
  /** Set for the user's standard folders (Pictures, …), for the translated name. */
  kind: FolderKind | null;
  entries: Entry[];
  listMs: number;
}

export interface ThumbStats {
  generated: number;
  genMsTotal: number;
  cacheHits: number;
  cancelled: number;
  failed: number;
  queued: number;
  cacheMb: number;
  workers: number;
}

export const openFolder = (path: string, recursive: boolean, showHidden: boolean) =>
  invoke<Opened>("open_folder", { path, recursive, showHidden });

export const setVisible = (generation: number, first: number, last: number) =>
  invoke<void>("set_visible", { generation, first, last });

export const thumbStats = () => invoke<ThumbStats>("thumb_stats");

export const initialFolder = () =>
  invoke<{ path: string; recursive: boolean; bench: boolean; loupe: "fit" | "full" | null; compare: boolean } | null>("initial_folder");

export const report = (line: string) => invoke<void>("report", { line });

/** `thumb://localhost/<generation>-<idx>` (or the Windows http form). */
export const thumbUrl = (generation: number, idx: number, attempt: number) =>
  convertFileSrc(`${generation}-${idx}`, "thumb") + (attempt ? `?r=${attempt}` : "");

export const folderRoots = (showHidden: boolean) => invoke<FolderNode[]>("folder_roots", { showHidden });
export const listFolders = (path: string, showHidden: boolean) =>
  invoke<FolderNode[]>("list_folders", { path, showHidden });
export const existingDirs = (paths: string[]) => invoke<boolean[]>("existing_dirs", { paths });
export const fileInfo = (generation: number, index: number) =>
  invoke<FileInfo>("file_info", { generation, index });

/** Marks as stored in XMP. */
export interface StoredMark {
  rating: number;
  flag: "pick" | "reject" | null;
  label: "red" | "yellow" | "green" | "blue" | "purple" | null;
}
export const loadMarks = (generation: number) => invoke<(StoredMark | null)[]>("load_marks", { generation });
export const saveMark = (generation: number, index: number, mark: StoredMark) =>
  invoke<void>("save_mark", { generation, index, mark });

/**
 * `preview://localhost/<generation>-<idx>-<size>`: single-image view.
 * `size` is the long edge in device pixels; 0 = full size (100%).
 */
export const previewUrl = (generation: number, idx: number, size: number, attempt = 0) =>
  convertFileSrc(`${generation}-${idx}-${size}`, "preview") + (attempt ? `?r=${attempt}` : "");

export const setPreviewWanted = (generation: number, indices: number[]) =>
  invoke<void>("set_preview_wanted", { generation, indices });
