import { convertFileSrc, invoke } from "@tauri-apps/api/core";

export interface Entry {
  rel: string;
  size: number;
  mtime: number;
  ext: string;
  /** Extensions paired with this item, e.g. ["jpg"]. */
  sidecars: string[];
  /** True when a DxO `.dop` sidecar exists alongside the primary file. */
  hasDop: boolean;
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
  /** False when listed light (slow drive): count unknown, hasChildren a guess. */
  counted: boolean;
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

const imageVersions = new Map<string, number>();

export function bumpImageVersions(generation: number, indices: number[]) {
  for (const idx of indices) {
    const k = `${generation}-${idx}`;
    imageVersions.set(k, (imageVersions.get(k) ?? 0) + 1);
  }
}

export function imageVersion(generation: number, idx: number): number {
  return imageVersions.get(`${generation}-${idx}`) ?? 0;
}

/** `thumb://localhost/<generation>-<idx>` (or the Windows http form). */
export const thumbUrl = (generation: number, idx: number, attempt: number) => {
  const v = imageVersion(generation, idx);
  const qs = [attempt ? `r=${attempt}` : "", v ? `v=${v}` : ""].filter(Boolean).join("&");
  return convertFileSrc(`${generation}-${idx}`, "thumb") + (qs ? `?${qs}` : "");
};

export const folderRoots = (showHidden: boolean) => invoke<FolderNode[]>("folder_roots", { showHidden });
export const listFolders = (path: string, showHidden: boolean, light: boolean) =>
  invoke<FolderNode[]>("list_folders", { path, showHidden, light });
export const countFolder = (path: string, showHidden: boolean) => invoke<FolderNode>("count_folder", { path, showHidden });
/** Backend drive-speed event (`drive-speed`). */
export interface DriveEvent {
  root: string;
  state: "testing" | "done" | "noFile" | "failed";
  medium: "solid" | "rotational" | "network" | null;
  sample: { mbps: number; latencyMs: number; bytes: number; smallSample: boolean } | null;
  testedAt: number;
}
export const drivesStartup = (roots: { path: string; kind: FolderKind }[]) => invoke<void>("drives_startup", { roots });
export const driveTouch = (root: string, kind: FolderKind, hint: string) => invoke<void>("drive_touch", { root, kind, hint });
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
export const previewUrl = (generation: number, idx: number, size: number, attempt = 0) => {
  const v = imageVersion(generation, idx);
  const qs = [attempt ? `r=${attempt}` : "", v ? `v=${v}` : ""].filter(Boolean).join("&");
  return convertFileSrc(`${generation}-${idx}-${size}`, "preview") + (qs ? `?${qs}` : "");
};

export const setPreviewWanted = (generation: number, indices: number[]) =>
  invoke<void>("set_preview_wanted", { generation, indices });

export interface Editor {
  name: string;
  path: string;
}

export interface BatchInfo {
  path: string;
  name: string;
  sourceRoot: string | null;
  editor: string | null;
  createdMs: number;
  photos: number;
  outputs: number;
  bytes: number;
  broken: boolean;
}

export type ItemKind = "output" | { dop: { conflict: boolean } };

export interface WriteItem {
  rel: string;
  to: string;
  kind: ItemKind;
  size: number;
  done: boolean;
}

export interface WriteReport {
  written: string[];
  failed: [string, string][];
  skippedConflicts: string[];
  removed: boolean;
}

export interface SendProgress {
  done: number;
  total: number;
}

export const editorDefaults = () => invoke<Editor[]>("editor_defaults");
export const editorName = (path: string) => invoke<string>("editor_name", { path });
export const defaultStagingDir = () => invoke<string>("default_staging_dir");
export const sendToEditor = (args: {
  generation: number;
  indices: number[];
  root: string;
  app: string;
  editor: string;
  staged: boolean;
  workspace: string;
  label: string;
}) => invoke<string | null>("send_to_editor", args);
export const sendCancel = () => invoke<void>("send_cancel");
export const batchesList = (workspace: string) => invoke<BatchInfo[]>("batches_list", { workspace });
export const batchPlan = (batch: string, sourceRoot?: string | null) =>
  invoke<WriteItem[]>("batch_plan", { batch, sourceRoot: sourceRoot ?? null });
export const batchWriteBack = (batch: string, sourceRoot: string | null | undefined, overwrite: string[]) =>
  invoke<WriteReport>("batch_write_back", { batch, sourceRoot: sourceRoot ?? null, overwrite });
export const batchDiscard = (batch: string) => invoke<void>("batch_discard", { batch });
export const reveal = (path: string) => invoke<void>("reveal", { path });

export interface FocusBox {
  x: number;
  y: number;
  w: number;
  h: number;
  kind: "focus" | "subject" | "eye";
  focused: boolean;
}

export interface FocusInfo {
  x: number;
  y: number;
  focused: boolean;
  boxes: FocusBox[];
}

export const focusPoint = (generation: number, index: number) =>
  invoke<FocusInfo | null>("focus_point", { generation, index });

export const rotateEntries = (generation: number, indices: number[], deltaCw: 1 | -1) =>
  invoke<[number, number][]>("rotate_entries", { generation, indices, deltaCw });

export interface SuperPickyRecord {
  hasBird: boolean;
  rating: number;
  picked: boolean;
  isFlying: boolean;
  focusStatus: string | null;
  headSharp: number | null;
  adjSharpness: number | null;
  nimaScore: number | null;
  adjTopiq: number | null;
  speciesCn: string | null;
  speciesEn: string | null;
  speciesConf: number | null;
  altSpeciesCn: string | null;
  altSpeciesEn: string | null;
  altConf: number | null;
  iucn: string | null;
  rarity: number | null;
  aestheticIndex: number | null;
  exposureStatus: string | null;
  burstId: number | null;
  burstPos: number | null;
  caption: string | null;
}

export interface SuperPickyFolder {
  dbPath: string;
  matched: number;
  records: (SuperPickyRecord | null)[];
}

export const loadSuperPicky = (root: string, rels: string[]) =>
  invoke<SuperPickyFolder | null>("load_superpicky", { root, rels });

export type ConflictPolicy = "rename" | "skip";

export interface OpReport {
  succeeded: string[];
  skipped: string[];
  failed: [string, string][];
}

export interface PartialTrashFailure {
  label: string;
  remaining: string[];
  partialTrashed: number;
  error: string;
}

export interface TrashReport {
  trashed: string[];
  needPermanent: PartialTrashFailure[];
}

export const setFileMenuEnabled = (hasSelection: boolean) =>
  invoke<void>("set_file_menu_enabled", { hasSelection });
export const setFileMenuLabels = (labels: {
  file: string;
  openFolder: string;
  moveTo: string;
  copyTo: string;
  moveToTrash: string;
}) => invoke<void>("set_file_menu_labels", labels);
export const folderCreate = (parent: string, name: string) =>
  invoke<string>("folder_create", { parent, name });
export const folderRename = (path: string, newName: string) =>
  invoke<string>("folder_rename", { path, newName });
export const folderTrash = (path: string) => invoke<void>("folder_trash", { path });
export const folderFileCount = (path: string) => invoke<number>("folder_file_count", { path });
export const folderDeletePermanently = (path: string) =>
  invoke<void>("folder_delete_permanently", { path });
export const folderAffectedBatches = (workspace: string, path: string) =>
  invoke<string[]>("folder_affected_batches", { workspace, path });
export const photosMove = (
  generation: number,
  items: [number, string[]][],
  dest: string,
  policy: ConflictPolicy,
) => invoke<OpReport>("photos_move", { generation, items, dest, policy });
export const photosCopy = (
  generation: number,
  items: [number, string[]][],
  dest: string,
  policy: ConflictPolicy,
) => invoke<OpReport>("photos_copy", { generation, items, dest, policy });
export const photosTrash = (generation: number, items: [number, string[]][]) =>
  invoke<TrashReport>("photos_trash", { generation, items });
export const pathsDeletePermanently = (paths: string[]) =>
  invoke<OpReport>("paths_delete_permanently", { paths });
