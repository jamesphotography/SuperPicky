import type { SpLogLine } from "./spRunLog";
import type { ReidOutcome, SpeciesName, WritebackOutcome } from "./spWriteback";
import { normalizeCountryList } from "./birdidLocation";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { getSettings } from "./settings";

export interface Entry {
  rel: string;
  size: number;
  mtime: number;
  ext: string;
  /** Extensions paired with this item, e.g. ["jpg"]. */
  sidecars: string[];
  /** True when a DxO `.dop` sidecar exists alongside the primary file. */
  hasDop: boolean;
  /** True for video files (placeholder thumbnail; opened in system player). */
  isVideo: boolean;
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
  /** True when `.superpicky/report.db` exists directly inside this folder. */
  hasSuperpicky: boolean;
  /** `"done"` / `"partial"` when `.birdsville/aesthetics.db` exists directly inside this folder. */
  aestheticsStatus: "done" | "partial" | null;
}

export interface FileInfo {
  path: string;
  fileSize: number | null;
  width: number | null;
  height: number | null;
  orientation: number | null;
  make: string | null;
  model: string | null;
  lens: string | null;
  exposure: string | null;
  fNumber: number | null;
  focalLength: number | null;
  focal35mm: number | null;
  iso: number | null;
  exposureBias: number | null;
  exposureProgram: number | null;
  meteringMode: number | null;
  whiteBalance: number | null;
  flashFired: boolean | null;
  colorSpace: number | null;
  taken: string | null;
  bodySerial: string | null;
  gpsLat: number | null;
  gpsLon: number | null;
  gpsAlt: number | null;
}

export interface Opened {
  generation: number;
  root: string;
  /** Set for the user's standard folders (Pictures, …), for the translated name. */
  kind: FolderKind | null;
  entries: Entry[];
  listMs: number;
  /** 打开的是一批待复核的照片，`rel` 都是完整路径 / Set for a batch to review; every `rel` is a full path. */
  review?: { id: number; dirs: string[]; seen: boolean[] };
  /** 打开的是一种鸟的照片，`rel` 都是完整路径 / Set for the photos of one species; every `rel` is a full path. */
  species?: { dirs: string[]; chosen: string | null };
}

/** 一批待复核的照片 / A batch of photos to review. */
export interface ReviewBatch {
  id: number;
  dirs: string[];
  /** 与 `dirs` 对应 / One per entry of `dirs`. */
  states: ("ok" | "offline" | "missing")[];
  /** 照片数，不含视频 / Photos, videos left out. */
  total: number;
  seen: number;
  culled: boolean;
}

export interface ThumbStats {
  generated: number;
  genMsTotal: number;
  cacheHits: number;
  diskHits: number;
  cancelled: number;
  failed: number;
  queued: number;
  cacheMb: number;
  workers: number;
}

/** Event `folder-changed`: other programs changed the open folder. */
export interface FolderChange {
  generation: number;
  added: number;
  removed: number;
  /** Photos listed while still being copied, now complete. */
  completed: number;
}

/** 扫子文件夹时是否带上导出目录，跟着设置走 / Whether subfolder scans take in export folders. */
const showExports = () => getSettings().showExports;

export const openFolder = (path: string, recursive: boolean, showHidden: boolean, diskCache: boolean) =>
  invoke<Opened>("open_folder", { path, recursive, showHidden, showExports: showExports(), diskCache });

/**
 * Opens one photo by itself, without reading its folder; `root` is that folder.
 * Rejects with "fileMissing" or "fileUnsupported".
 */
export const openPhoto = (path: string, diskCache: boolean) => invoke<Opened>("open_photo", { path, diskCache });

export interface OpenedCollection {
  opened: Opened;
  missing: number;
}

export const openCollection = (id: string, paths: string[], diskCache: boolean) =>
  invoke<OpenedCollection>("open_collection", { id, paths, diskCache });

export const reviewOpen = (id: number, showHidden: boolean, diskCache: boolean) =>
  invoke<Opened>("review_open", { id, showHidden, showExports: showExports(), diskCache });
export const reviewBatches = (showHidden: boolean) => invoke<ReviewBatch[]>("review_batches", { showHidden, showExports: showExports() });
export const reviewSeen = (paths: string[]) => invoke<void>("review_seen", { paths });
/** 刚选过片的文件夹加入「待复核」，返回没加的 / Lists folders just culled for review; returns those left out. */
export const reviewAddCulled = (dirs: string[]) => invoke<string[]>("review_add_culled", { dirs });
export const reviewRemove = (id: number) => invoke<void>("review_remove", { id });

/** 可以清理的一组照片 / Photos that may be cleaned up together. */
export interface ReviewGroup {
  paths: string[];
  /** 连同配对的文件 / Paired files included. */
  bytes: number;
}
export interface ReviewFinishCheck {
  total: number;
  unseen: number;
  rejected: ReviewGroup;
  noBird: ReviewGroup;
  /** 引擎判定没有鸟，但用户打过星级或补过鸟种，一律留下 / Rated or named by the user after all: always kept. */
  rescued: number;
  /** 选片记录读不出来、整个不清理的文件夹 / Folders left alone because their records cannot be read. */
  unreadable: { dir: string; photos: number }[];
}
export interface ReviewFinishReport {
  trashed: number;
  /** 已移走、要清掉选片记录的照片 / Photos gone whose culling records should be dropped. */
  recorded: string[];
  failed: PartialTrashFailure[];
  changed: number;
}
export const reviewFinishCheck = (id: number, showHidden: boolean) =>
  invoke<ReviewFinishCheck>("review_finish_check", { id, showHidden, showExports: showExports() });
export const reviewFinish = (id: number, showHidden: boolean, rejected: string[], noBird: string[]) =>
  invoke<ReviewFinishReport>("review_finish", { id, showHidden, showExports: showExports(), rejected, noBird });
/** 收藏里不见了的照片被选片搬到了哪里 (旧, 新) / Where culling moved photos that are gone, `(old, new)`. */
export const relocateMoved = (paths: string[]) => invoke<[string, string][]>("relocate_moved", { paths });

export const setThumbDiskCache = (generation: number, enabled: boolean) =>
  invoke<void>("set_thumb_disk_cache", { generation, enabled });
export const thumbCacheSize = () => invoke<number>("thumb_cache_size");
export interface FolderCacheInfo {
  /** Cached grid thumbnails in the folder and its subfolders. */
  cached: number;
  /** Items there when last opened on a slow drive; null = never opened. */
  total: number | null;
}
export const thumbCacheFolders = (dirs: string[]) => invoke<FolderCacheInfo[]>("thumb_cache_folders", { dirs });
/** EXIF capture time per item ("YYYY:MM:DD HH:MM:SS" or null). `read`: read files now (fast drives); else cache only. */
export const captureTimes = (generation: number, read: boolean) =>
  invoke<(string | null)[]>("capture_times", { generation, read });
/** Slow drives: fill the capture-time cache in the background for the next open. */
export const fillCaptureTimes = (generation: number) => invoke<void>("fill_capture_times", { generation });
export const refreshOriented = (generation: number) => invoke<number[]>("refresh_oriented", { generation });
export const clearThumbCache = () => invoke<number>("clear_thumb_cache");
export const purgeThumbCache = (days: number) => invoke<number>("purge_thumb_cache", { days });

export const setVisible = (
  generation: number,
  first: number,
  last: number,
  visFirst?: number,
  visLast?: number,
) => invoke<void>("set_visible", { generation, first, last, visFirst, visLast });

export const thumbStats = () => invoke<ThumbStats>("thumb_stats");

export const initialFolder = () =>
  invoke<{ path: string; recursive: boolean; bench: boolean; loupe: "fit" | "full" | null; compare: boolean; pano: string | null; ui_size: string | null; theme: string | null; panels: string | null } | null>("initial_folder");

/** A folder another program (SuperPicky) or the system asked Birdsville to open. */
export interface OpenRequest {
  path: string;
  /** The folder holds SuperPicky results (photos sorted into subfolders). */
  superpicky: boolean;
  /** Photos to show, first one first (full paths inside `path`); empty = just open the folder. */
  files: string[];
}

/** Later photos of the batch in the last {@link OpenRequest}, to add to the selection. */
export interface FilesAdded {
  path: string;
  files: string[];
}

/** Event carrying {@link FilesAdded}. */
export const OPEN_FILES_ADDED = "open-files-added";

/** Event carrying an {@link OpenRequest} while the app is running. */
export const OPEN_FOLDER_REQUEST = "open-folder-request";

/** Request that arrived before the front end was ready; call after listening to {@link OPEN_FOLDER_REQUEST}. */
export const launchRequest = () => invoke<OpenRequest | null>("launch_request");

export const report = (line: string) => invoke<void>("report", { line });

const imageVersions = new Map<string, number>();

export function bumpImageVersions(generation: number, indices: number[]) {
  for (const idx of indices) {
    const k = `${generation}-${idx}`;
    imageVersions.set(k, (imageVersions.get(k) ?? 0) + 1);
  }
}

/** Second screen: takes over the main window's counter. */
export function setImageVersion(generation: number, idx: number, version: number) {
  imageVersions.set(`${generation}-${idx}`, version);
}

export function imageVersion(generation: number, idx: number): number {
  return imageVersions.get(`${generation}-${idx}`) ?? 0;
}

/**
 * `thumb://localhost/<generation>-<idx>` (or the Windows http form); with a record's
 * `birdCrop` token, the photo cropped around its bird (`…-bird-<token>`).
 */
export const thumbUrl = (generation: number, idx: number, attempt: number, birdCrop?: string | null) => {
  const v = imageVersion(generation, idx);
  const qs = [attempt ? `r=${attempt}` : "", v ? `v=${v}` : ""].filter(Boolean).join("&");
  return convertFileSrc(`${generation}-${idx}${birdCrop ? `-bird-${birdCrop}` : ""}`, "thumb") + (qs ? `?${qs}` : "");
};

/** A video's 12-frame skim strip: `thumb://localhost/<generation>-<idx>-strip`. */
export const stripUrl = (generation: number, idx: number) => convertFileSrc(`${generation}-${idx}-strip`, "thumb");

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
/** Which external editors are still there. Not `existingDirs`: a Windows program is a file. */
export const existingApps = (paths: string[]) => invoke<boolean[]>("existing_apps", { paths });
export const existingDirs = (paths: string[]) => invoke<boolean[]>("existing_dirs", { paths });
export const fileInfo = (generation: number, index: number) =>
  invoke<FileInfo>("file_info", { generation, index });

/** Marks as stored in XMP. */
export interface StoredMark {
  rating: number;
  flag: "pick" | "reject" | null;
  label: "red" | "yellow" | "green" | "blue" | "purple" | null;
  /**
   * The file has no xmp:Rating (never rated, unlike a cleared 0). Saving with this
   * set keeps the file's rating as it is; leaving it out means the rating is set.
   */
  noRating?: boolean;
}
export const loadMarks = (generation: number) => invoke<(StoredMark | null)[]>("load_marks", { generation });
export const saveMark = (generation: number, index: number, mark: StoredMark) =>
  invoke<void>("save_mark", { generation, index, mark });
/** 手动打的色标用哪种语言写 / The language new colour labels are written in. */
export const setLabelLanguage = (lang: string) => invoke<void>("set_label_language", { lang });
export const marksRefreshChanged = (generation: number) =>
  invoke<[number, StoredMark][]>("marks_refresh_changed", { generation });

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
export const openDefault = (path: string) => invoke<void>("open_default", { path });
export const openInMaps = (lat: number, lon: number, label?: string) =>
  invoke<void>("open_in_maps", { lat, lon, label: label ?? null });

export interface UpdatePackageInfo {
  filename: string;
  url: string;
  sha256: string | null;
  size: number | null;
  candidateUrls: string[];
}

export interface UpdateCheckResult {
  currentVersion: string;
  latestVersion: string | null;
  hasUpdate: boolean;
  downloadUrl: string;
  releaseNotes: string | null;
  updatePackage: UpdatePackageInfo | null;
  error: string | null;
}

export interface UpdateDownloadProgress {
  downloaded: number;
  total: number | null;
  source: string;
  phase: "downloading" | "verifying" | "done";
}

/**
 * `withPackage`: also work out whether the light package fits this computer. That reads the
 * whole local models (hundreds of MB), so the start-up check passes false.
 */
export const checkForUpdates = (withPackage = true) =>
  invoke<UpdateCheckResult>("check_for_updates", { withPackage });

export const downloadUpdatePackage = (pkg: UpdatePackageInfo) =>
  invoke<string>("download_update_package", { pkg });

export const cancelUpdateDownload = () => invoke<void>("cancel_update_download");

export const openExternalUrl = (url: string) => invoke<void>("open_external_url", { url });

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
  /** 选片排名用的综合分；旧结果没有 / The score photos were ranked by; absent from older results. */
  overallScore?: number | null;
  exposureStatus: string | null;
  burstId: number | null;
  burstPos: number | null;
  caption: string | null;
  speciesLocked?: boolean;
  /** Which report.db the record came from; `burstId` is unique only within one. */
  batch: number;
  /** Token of the grid's bird crop (see `thumbUrl`); null = no bird box. */
  birdCrop?: string | null;
}

export interface SuperPickyFolder {
  dbPath: string;
  matched: number;
  /** 读到的记录总数，含对不上的 / Records read, including those that match no photo. */
  recorded: number;
  records: (SuperPickyRecord | null)[];
  /** report.db files that exist but could not be read. */
  unreadable: string[];
}

/** Also tells the back end where the birds are in `generation`'s photos (for the grid's crops). */
export const loadSuperPicky = (generation: number, root: string, rels: string[]) =>
  invoke<SuperPickyFolder | null>("load_superpicky", { generation, root, rels });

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

export interface MenuLabels {
  file: string;
  openFolder: string;
  ingest: string;
  quickExport: string;
  applePhotos?: string;
  batchRename: string;
  editMetadata: string;
  metadataFilter: string;
  birdid?: string;
  speciesLookup?: string;
  animation?: string;
  panoStitch?: string;
  settings?: string;
  checkUpdates?: string;
  moveTo: string;
  copyTo: string;
  moveToTrash: string;
  edit: string;
  undo: string;
  redo: string;
  cut: string;
  copy: string;
  paste: string;
  selectAll: string;
  photo?: string;
  rotateLeft?: string;
  rotateRight?: string;
  markPick?: string;
  markReject?: string;
  markUnflag?: string;
  toggleQuick?: string;
  view?: string;
  viewGrid?: string;
  viewLoupe?: string;
  viewCompare?: string;
  togglePanels?: string;
  toggleFocus?: string;
  toggleFullscreen?: string;
  toggleFocusPoint?: string;
  toggleInfoOverlay?: string;
  toggleClipping?: string;
  slideshow?: string;
  secondScreen?: string;
  birdCrop?: string;
  burstStack?: string;
  tools?: string;
  openWorkbench?: string;
  openStats?: string;
  openBest?: string;
  window: string;
  minimize: string;
  zoom: string;
  maximize: string;
  closeWindow: string;
  help?: string;
  helpGuide?: string;
  helpOnboarding?: string;
  helpWebsite?: string;
  about: string;
  services: string;
  hide: string;
  hideOthers: string;
  showAll: string;
  quit: string;
}

export const setFileMenuEnabled = (hasSelection: boolean) =>
  invoke<void>("set_file_menu_enabled", { hasSelection });
export const setBirdidMenuEnabled = (enabled: boolean) =>
  invoke<void>("set_birdid_menu_enabled", { enabled });
export const setSpeciesLookupMenuEnabled = (enabled: boolean) =>
  invoke<void>("set_species_lookup_menu_enabled", { enabled });
export const setAnimationMenuEnabled = (enabled: boolean) =>
  invoke<void>("set_animation_menu_enabled", { enabled });
export const setStatsMenuEnabled = (enabled: boolean) =>
  invoke<void>("set_stats_menu_enabled", { enabled });
/** Adds or removes Tools → Panorama Stitch; repeated calls are harmless. */
export const setPanoMenuVisible = (visible: boolean) => invoke<void>("set_pano_menu_visible", { visible });
/** View menu items that need photos, and the one that needs a culled folder. */
export const setViewMenuEnabled = (photos: boolean, birdCrop: boolean) =>
  invoke<void>("set_view_menu_enabled", { photos, birdCrop });
export const openThirdPartyNotices = () => invoke<void>("open_third_party_notices");
export const setMenuLabels = (labels: MenuLabels) =>
  invoke<void>("set_menu_labels", { labels });
export const folderCreate = (parent: string, name: string) =>
  invoke<string>("folder_create", { parent, name });
export const folderRename = (path: string, newName: string) =>
  invoke<string>("folder_rename", { path, newName });
export const folderTrash = (path: string) => invoke<void>("folder_trash", { path });
export const folderFileCount = (path: string) => invoke<number>("folder_file_count", { path });
export const folderDeletePermanently = (path: string) =>
  invoke<void>("folder_delete_permanently", { path });
export type FolderConflictStrategy = "error" | "rename" | "merge" | "replace";

export interface FolderMovePreflight {
  src: string;
  dest: string;
  sameVolume: boolean;
  fileCount: number;
  dirCount: number;
  totalBytes: number;
  targetExists: boolean;
  targetIsDir: boolean;
  targetFileCount: number;
  suggestedRenameDest: string | null;
}

export interface FolderMoveResult {
  dest: string;
  movedFiles: number;
  skippedFiles: number;
  sourceRemoved: boolean;
}

export interface FolderMoveProgress {
  phase: "copying" | "verifying";
  filesDone: number;
  filesTotal: number;
  bytesDone: number;
  bytesTotal: number;
  currentFile: string;
}

export interface VerifiedEntry {
  srcRel: string;
  len: number;
  mtimeMs: number | null;
}

export interface FolderCopyVerifyReport {
  src: string;
  dest: string;
  verifiedFiles: number;
  skippedFiles: number;
  verifiedDirs: number;
  totalBytes: number;
  verified: VerifiedEntry[];
}

export interface RemoveVerifiedResult {
  removed: number;
  changed: number;
  sourceRemoved: boolean;
}

export const folderAffectedBatches = (workspace: string, path: string) =>
  invoke<string[]>("folder_affected_batches", { workspace, path });
export const folderMovePreflight = (src: string, destParent: string) =>
  invoke<FolderMovePreflight>("folder_move_preflight", { src, destParent });
export const folderMoveSameVolume = (
  src: string,
  destParent: string,
  strategy: FolderConflictStrategy,
  filePolicy: ConflictPolicy,
) => invoke<FolderMoveResult>("folder_move_same_volume", { src, destParent, strategy, filePolicy });
export const folderCopyAndVerify = (
  src: string,
  destParent: string,
  strategy: FolderConflictStrategy,
  filePolicy: ConflictPolicy,
) => invoke<FolderCopyVerifyReport>("folder_copy_and_verify", { src, destParent, strategy, filePolicy });
export const folderMoveCancel = () => invoke<void>("folder_move_cancel");
export const folderRemoveVerifiedSources = (
  src: string,
  verified: VerifiedEntry[],
  permanent: boolean,
) => invoke<RemoveVerifiedResult>("folder_remove_verified_sources", { src, verified, permanent });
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

export type DateLayout = "yearDay" | "yearMonthDay" | "yearMonthDd" | "day" | "flat";

export interface CardInfo {
  name: string;
  path: string;
  totalBytes: number;
  freeBytes: number;
  markers: string[];
}

export interface CategorySummary {
  count: number;
  bytes: number;
}

export type FileCategory = "raw" | "standaloneJpeg" | "pairedJpeg" | "video" | "metaSidecar" | "ignored";

export interface ScannedFile {
  path: string;
  fileName: string;
  size: number;
  mtimeMs: number;
  date: string;
  category: FileCategory;
  companions: string[];
  videoMeta: string[];
  gps: GpsState;
}

export interface ScanResult {
  scanId: number;
  raw: CategorySummary;
  standaloneJpeg: CategorySummary;
  pairedJpeg: CategorySummary;
  video: CategorySummary;
  videoMeta: CategorySummary;
  ignoredCount: number;
  ignoredSamples: string[];
  /** Photos and videos that cannot be imported: unsupported format, or not readable. */
  unsupportedCount: number;
  unsupportedSamples: string[];
  files: ScannedFile[];
  days: DaySummary[];
}

export type GpsState = "has" | "missing" | "unknown";

export interface DaySummary {
  date: string;
  photos: number;
  missingGps: number;
  unknownGps: number;
  suggested: [number, number] | null;
}

export interface ContactInfo {
  email?: string | null;
  url?: string | null;
  phone?: string | null;
  city?: string | null;
  country?: string | null;
}

export interface MetaUpdate {
  creator?: string | null;
  credit?: string | null;
  /** May contain `{year}`. */
  rights?: string | null;
  webStatement?: string | null;
  usageTerms?: string | null;
  contact?: ContactInfo;
  keywords?: string[];
}

export interface PlaceUpdate {
  lat: number;
  lon: number;
  alt?: number | null;
  location?: string | null;
  city?: string | null;
  state?: string | null;
  country?: string | null;
  countryCode?: string | null;
}

export interface IngestOptions {
  destRoot: string;
  backupRoot: string | null;
  dateLayout: DateLayout;
  includeRaw: boolean;
  includeStandaloneJpeg: boolean;
  includePairedJpeg: boolean;
  includeVideo: boolean;
  includeVideoMeta: boolean;
  skipExisting: boolean;
  verifyPhotos: boolean;
  verifyVideos: boolean;
  /** Copies nothing: compares the files already at the destination with the card. */
  checkOnly: boolean;
  /** Import again what was imported before and then deleted in this app. */
  reimportDiscarded: boolean;
  meta?: MetaUpdate | null;
  /** Keyed by YYYY-MM-DD; applied only to photos without GPS. */
  places?: Record<string, PlaceUpdate>;
  /** Optional allow-list of `ScannedFile.path` strings selected by the user. */
  selectedPaths?: string[];
}

export interface IngestProgress {
  filesDone: number;
  filesTotal: number;
  bytesDone: number;
  bytesTotal: number;
  currentFile: string;
  phase: "copying" | "verifying";
  mbps: number;
}

export interface IngestReport {
  imported: number;
  skippedExisting: number;
  /** Imported before, then deleted by the user in this app; not imported again. */
  discarded: number;
  verifiedFiles: number;
  /** Copied without read-back (e.g. videos with verify off); keeps verifiedSafeToFormat false. */
  unverifiedFiles: number;
  /** Skipped as "already there" without comparing contents; keeps verifiedSafeToFormat false. */
  skippedUnverified: number;
  /** Photos and videos of switched-off categories, still only on the card; same effect. */
  excluded: number;
  /** Files the user unchecked one by one; same effect. */
  unselected: number;
  /** Photos and videos that cannot be imported; same effect. */
  unsupported: number;
  /** Paired JPEGs left on the card; their RAW was imported, so this is only a note. */
  excludedPaired: number;
  failed: [string, string][];
  cancelled: boolean;
  verifiedSafeToFormat: boolean;
  destRoot: string;
  /** Day folders that got a photo in this run, without `Video`. */
  photoDirs: string[];
  metaWritten: number;
  metaFailed: [string, string][];
  gpsWritten: number;
  gpsUnknown: number;
}

export const ingestCards = () => invoke<CardInfo[]>("ingest_cards");
export const ingestScan = (
  sources: string[],
  destRoot: string | null,
  dateLayout: DateLayout,
) => invoke<ScanResult>("ingest_scan", { sources, destRoot, dateLayout });
export const ingestSetVisible = (scanId: number, first: number, last: number) =>
  invoke<void>("ingest_set_visible", { scanId, first, last });
export const ingestThumbUrl = (scanId: number, idx: number, attempt = 0) =>
  convertFileSrc(`${scanId}-${idx}`, "ingestthumb") + (attempt ? `?r=${attempt}` : "");
export const ingestLargeUrl = (scanId: number, idx: number, attempt = 0) =>
  convertFileSrc(`${scanId}-${idx}-lg`, "ingestthumb") + (attempt ? `?r=${attempt}` : "");
/** `listForReview`：导入的文件夹进「待复核」/ Puts the imported folders on the review list. */
export const ingestStart = (sources: string[], options: IngestOptions, listForReview: boolean) =>
  invoke<IngestReport>("ingest_start", { sources, options, listForReview });
export const ingestCancel = () => invoke<void>("ingest_cancel");
export const ingestEject = (path: string) => invoke<void>("ingest_eject", { path });

/** One card about to be emptied, for the confirmation. */
export interface EraseCard {
  path: string;
  name: string;
  totalBytes: number;
  files: number;
  bytes: number;
}

export interface EraseReport {
  deleted: number;
  failed: [string, string][];
}

/** Rejects with `notCard`, `foreign:<names>`, `destOnCard` or `changed` when a card must not be emptied. */
export const ingestEraseCheck = (paths: string[]) => invoke<EraseCard[]>("ingest_erase_check", { paths });
/** Deletes everything on the cards for good; ask the user first. */
export const ingestErase = (paths: string[]) => invoke<EraseReport>("ingest_erase", { paths });
export const ingestCloseSessions = () => invoke<void>("ingest_close_sessions");

export interface SuperPickyConfig {
  program: string;
  prefixArgs: string[];
  /** Birdsville's UI language, passed as the engine's `--lang` when it supports it. */
  lang?: string | null;
}

export type SuperPickyProbeStatus =
  | {
      status: "ready";
      version: string;
      api: number;
      capabilities: string[];
      program: string;
      prefixArgs: string[];
    }
  | { status: "notInstalled"; path: string }
  | { status: "needsUpgrade"; path: string; detail: string };

export interface SuperPickyRunOptions {
  organize: boolean;
  autoIdentify: boolean;
  flight: boolean | null;
  resume: boolean;
  /** Cull only photos without results yet; existing results stay as they are. */
  incremental?: boolean;
  resetFirst?: boolean;
  /** 用户确认过要重置层数较深的文件夹 / The user confirmed resetting a deep folder. */
  allowDeepReset?: boolean;
}

export interface SuperPickyFolderStatus {
  hasReportDb: boolean;
  hasCheckpoint: boolean;
}

export interface SuperPickyRunSummary {
  total?: number | null;
  picked?: number | null;
  rejected?: number | null;
  failed?: number | null;
  /** Count per star rating, keys "3" / "2" / "1" / "0" (newer engines). */
  stars?: Record<string, number> | null;
  noBird?: number | null;
  flying?: number | null;
  /** Burst groups found. */
  bursts?: number | null;
  elapsedSec?: number | null;
}

export type SuperPickyEvent =
  | { event: "start"; api: number; version: string; dir: string; total: number }
  | { event: "progress"; done: number; total: number; current: string; stage?: string | null }
  | { event: "warning"; message: string; file?: string | null }
  | { event: "log"; level: "info" | "success" | string; message: string }
  | { event: "preview"; image: string; focus?: string | null; rating?: number | null; file?: string | null }
  | { event: "error"; message: string; fatal: boolean; file?: string | null }
  | { event: "done"; status: "ok" | "paused" | "failed" | string; reportDb?: string | null; summary?: SuperPickyRunSummary | null };

export interface SuperPickyRunOutcome {
  status: "ok" | "paused" | "failed" | string;
  reportDb: string | null;
  summary: SuperPickyRunSummary | null;
  stderrTail: string;
  forceKilled: boolean;
}

/** One target folder of the pre-run summary. `path` uses "/" separators. */
export interface SuperPickyPlanFolder {
  rating: number;
  label: string;
  path: string;
}

/** The engine's pre-run summary (`process DIR --plan`); see the engine's core/process_plan.py. */
/** 引擎 core/reset_scope.py 的结果 / From the engine's core/reset_scope.py. */
export interface ResetScope {
  depth: number;
  /** 超过鸟种、星级两层，要再确认一次 / Deeper than species and rating: ask again. */
  deep: boolean;
  deepest: string[];
  /** 里面的日期文件夹（两个以上才有）：引擎一律拒绝重置 / Day folders inside (two or more): never reset. */
  days: string[];
}

export interface SuperPickyPlan {
  dir: string;
  /** Why the run cannot start: a protected folder or no photos at the folder's top level. */
  blocked: { code: "dangerous_dir" | "no_photos" | string; message: string } | null;
  photos: { total: number; byFormat: Record<string, number>; filteredOut: number };
  subfoldersWithPhotos: number;
  /** Direct subfolders with top-level photos (sorted by name, abs paths; empty on older engines). */
  subfolders?: string[];
  /** True when `subfolders` was truncated to the engine's cap (200). */
  subfoldersTruncated?: boolean;
  removable: boolean;
  resumeAvailable: boolean;
  /** `manual`: photos whose rating was changed by hand (missing on older engines). */
  processed: { existing: number; new: number; manual?: number } | null;
  /**
   * 整理过、但没有可用的选片记录；`blocked` 同时有值。张数是重置会移回的照片，文件夹是会被拆开的子文件夹。
   * Organized before, but without usable records; `blocked` is set too. The photos a reset moves back
   * and the subfolders it takes apart. Null on older engines.
   */
  unrecorded: { photos: number; folders: string[] } | null;
  /** 能重置时，这个文件夹像不像一天的照片 / When it can be reset: does it look like one day of photos. */
  resetScope: ResetScope | null;
  /** Aesthetics share (%) the older photos were rated with; null when unknown or on older engines. */
  previousAestheticsWeight: number | null;
  /** The older photos were rated with another ranking formula; false on engines that do not report it. */
  olderRatingFormula: boolean;
  movesFiles: boolean;
  folders: SuperPickyPlanFolder[];
  settings: Record<string, unknown>;
  /** Translated notes, in the engine's order. */
  notes: string[];
}

/** Raw engine plan (snake_case keys) → `SuperPickyPlan`. */
export function toSuperPickyPlan(raw: Record<string, unknown>): SuperPickyPlan {
  const photos = (raw.photos ?? {}) as Record<string, unknown>;
  const num = (v: unknown) => (typeof v === "number" ? v : 0);
  return {
    dir: String(raw.dir ?? ""),
    blocked: (raw.blocked as SuperPickyPlan["blocked"]) ?? null,
    photos: {
      total: num(photos.total),
      byFormat: (photos.by_format as Record<string, number>) ?? {},
      filteredOut: num(photos.filtered_out),
    },
    subfoldersWithPhotos: num(raw.subfolders_with_photos),
    subfolders: Array.isArray(raw.subfolders) ? raw.subfolders.map(String) : [],
    subfoldersTruncated: raw.subfolders_truncated === true,
    removable: raw.removable === true,
    resumeAvailable: raw.resume_available === true,
    processed: (raw.processed as SuperPickyPlan["processed"]) ?? null,
    unrecorded: (raw.unrecorded as SuperPickyPlan["unrecorded"]) ?? null,
    resetScope: (raw.reset_scope as ResetScope | undefined) ?? null,
    previousAestheticsWeight:
      typeof raw.previous_aesthetics_weight === "number" ? raw.previous_aesthetics_weight : null,
    olderRatingFormula: raw.older_rating_formula === true,
    movesFiles: raw.moves_files === true,
    folders: Array.isArray(raw.folders) ? (raw.folders as SuperPickyPlanFolder[]) : [],
    settings: (raw.settings as Record<string, unknown>) ?? {},
    notes: Array.isArray(raw.notes) ? raw.notes.map(String) : [],
  };
}

/** The pre-run summary for `dir`; `null` when the engine is too old to offer it. */
export const superpickyPlan = async (
  dir: string,
  options: SuperPickyRunOptions,
  config?: SuperPickyConfig | null,
): Promise<SuperPickyPlan | null> => {
  const raw = await invoke<Record<string, unknown> | null>("superpicky_plan", { dir, options, config: config ?? null });
  return raw ? toSuperPickyPlan(raw) : null;
};

/** Options for single-image `identify --json`. */
export interface IdentifyOptions {
  top?: number;
  useYolo: boolean;
  useGps: boolean;
  useEbird: boolean;
  country?: string | null;
  region?: string | null;
}

export interface IdentifyCandidate {
  cn_name: string | null;
  en_name: string | null;
  scientific_name: string | null;
  confidence: number;
  ebird_code: string | null;
  class_id: number | null;
  pinyin: string | null;
  rarity_tier: "common" | "occasional" | "uncommon" | "rare" | "legendary" | string | null;
  iucn: string | null;
  china_protection: string | null;
}

export interface IdentifyGps {
  lat: number;
  lon: number;
  country_code: string | null;
  subnational_code: string | null;
}

export interface IdentifyGeoFilter {
  enabled: boolean;
  tier: string | null;
  region_code: string | null;
  species_count: number | null;
}

export interface IdentifyResult {
  image: string;
  results: IdentifyCandidate[];
  bbox: [number, number, number, number] | null;
  image_size: [number, number] | null;
  gps: IdentifyGps | null;
  geo_filter: IdentifyGeoFilter | null;
}

export const superpickyIdentify = (
  image: string,
  options: IdentifyOptions,
  config?: SuperPickyConfig | null,
) =>
  invoke<IdentifyResult | null>("superpicky_identify", {
    image,
    options,
    config: config ?? null,
  });

export const birdidPasteImage = () => invoke<string | null>("birdid_paste_image");
export const birdidScreenshot = () => invoke<string | null>("birdid_screenshot");
export const birdidCleanupPaste = () => invoke<void>("birdid_cleanup_paste");
export const birdidSaveDroppedFile = (name: string, bytes: Uint8Array) =>
  invoke<string>("birdid_save_dropped_file", { name, bytes: Array.from(bytes) });
export const birdidPreviewToken = (path: string) =>
  invoke<number>("birdid_preview_token", { path });

export const adhocPreviewUrl = (token: number, size = 1600) =>
  convertFileSrc(`adhoc-${token}-${size}`, "preview");

export interface SpeciesSearchItem {
  key: string;
  cn_name: string | null;
  en_name: string | null;
  scientific_name: string | null;
  ebird_code: string | null;
  pinyin: string | null;
  match: "cn" | "en" | "sci" | "pinyin" | "ebird" | "4letter" | string;
}

export interface SpeciesSearchResult {
  query: string;
  results: SpeciesSearchItem[];
}

export interface SpeciesInfo {
  key: string;
  cn_name: string | null;
  en_name: string | null;
  scientific_name: string | null;
  family: string | null;
  order: string | null;
  rarity_tier: "common" | "occasional" | "uncommon" | "rare" | "legendary" | string | null;
  iucn: string | null;
  intro: string | null;
  china_protection: string | null;
  pinyin: string | null;
  ebird_code: string | null;
}

export const superpickySpeciesSearch = (
  query: string,
  limit = 30,
  config?: SuperPickyConfig | null,
) =>
  invoke<SpeciesSearchResult>("superpicky_species_search", {
    query,
    limit,
    config: config ?? null,
  });

export const superpickySpeciesInfo = (
  key: string,
  config?: SuperPickyConfig | null,
) =>
  invoke<SpeciesInfo>("superpicky_species_info", {
    key,
    config: config ?? null,
  });

export interface ApplePhotosCandidate {
  path: string;
  title: string | null;
  description: string | null;
  keywords: string[];
}

export interface ApplePhotosRepairTarget {
  candidateIndex: number;
  photosId: string;
  failedMask: number;
  title: string | null;
  description: string | null;
  keywords: string[];
}

export interface ApplePhotosProgress {
  phase: "importing" | "repairing" | string;
  batchIndex: number;
  batchTotal: number;
  imported: number;
  failed: number;
  metadataFailed: number;
  total: number;
}

export interface ApplePhotosResult {
  albumName: string;
  imported: number;
  skipped: number;
  failed: number;
  metadataOk: number;
  metadataFailed: number;
  cancelled: boolean;
  permissionDenied: boolean;
  retryableTargets: ApplePhotosRepairTarget[];
  error: string | null;
}

export const applePhotosImport = (
  albumName: string,
  items: ApplePhotosCandidate[],
  skipDuplicates: boolean,
) =>
  invoke<ApplePhotosResult>("apple_photos_import", {
    albumName,
    items,
    skipDuplicates,
  });

export const applePhotosRetryMetadata = (
  albumName: string,
  targets: ApplePhotosRepairTarget[],
) =>
  invoke<ApplePhotosResult>("apple_photos_retry_metadata", {
    albumName,
    targets,
  });

export const applePhotosCancel = () => invoke<void>("apple_photos_cancel");

export const applePhotosOpenAutomationSettings = () =>
  invoke<void>("apple_photos_open_automation_settings");

/** A condition on another field's value (`equals` one value or `in` a list). */
export interface EngineFieldCondition {
  key: string;
  equals?: unknown;
  in?: unknown[];
}

/** One engine setting as `config get` describes it (engine core/settings_schema.py). */
export interface EngineSettingField {
  key: string;
  /** bool / int / float / enum / string_list / country_region; other types are hidden. */
  type: string;
  value: unknown;
  default: unknown;
  label: string;
  help?: string;
  choices?: { value: string; label: string }[];
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  visible_when?: EngineFieldCondition;
  enabled_when?: EngineFieldCondition;
  constraint?: string;
}

export interface EngineSettingSection {
  /** common / advanced / labs */
  page: string;
  id: string;
  title: string;
  order: number;
  collapsed: boolean;
  fields: EngineSettingField[];
}

/** What a `config set` changed: new values, values the engine adjusted, linked changes. */
export interface EngineSettingsChange {
  changed?: Record<string, unknown>;
  clamped?: Record<string, unknown>;
  linked?: Record<string, unknown>;
}

/** The engine's settings, or `null` when the engine is too old to offer them. */
export const superpickyConfigGet = (config?: SuperPickyConfig | null) =>
  invoke<EngineSettingSection[] | null>("superpicky_config_get", { config: config ?? null });
/** Writes `[key, value]` pairs: all of them or none (an error names the bad one). */
export const superpickyConfigSet = (pairs: [string, string][], config?: SuperPickyConfig | null) =>
  invoke<EngineSettingsChange>("superpicky_config_set", { pairs, config: config ?? null });
export const superpickyConfigRestore = (config?: SuperPickyConfig | null) =>
  invoke<{ ok?: boolean; backup?: string | null }>("superpicky_config_restore", { config: config ?? null });

export interface EngineCountry {
  code: string;
  name: string;
  has_regions: boolean;
}

/** `regions` without a country: every country plus the engine's shortlist. */
export interface EngineCountryList {
  auto_label: string;
  shortlist: EngineCountry[];
  countries: EngineCountry[];
}

/** `regions <country>`: that country's regions. */
export interface EngineRegionList {
  country: string;
  name: string;
  entire_label: string;
  regions: { code: string; name: string }[];
}

/** The OS region (e.g. "AU" from "en-AU"), read from the webview locale; null if unknown.
 *  The engine reads no OS settings itself, so the shell tells it. */
export function systemCountry(): string | null {
  const m = /^[A-Za-z]{2,3}[-_]([A-Za-z]{2})\b/.exec(navigator.language || "");
  return m ? m[1].toUpperCase() : null;
}

export const superpickyCountries = async (
  config?: SuperPickyConfig | null,
): Promise<EngineCountryList | null> => {
  const raw = await invoke<{
    auto_label: string;
    shortlist?: (string | EngineCountry)[];
    countries?: EngineCountry[];
  } | null>("superpicky_regions", {
    country: null,
    systemCountry: systemCountry(),
    config: config ?? null,
  });
  return normalizeCountryList(raw);
};
export const superpickyRegions = (country: string, config?: SuperPickyConfig | null) =>
  invoke<EngineRegionList | null>("superpicky_regions", { country, systemCountry: null, config: config ?? null });

/** One problem the engine's health check found (message already translated). */
export interface EngineProblem {
  component: string;
  severity: "error" | "warning" | string;
  message: string;
}

/** `doctor` result (engine core/doctor.py). */
export interface EngineDoctorReport {
  ok: boolean;
  deep: boolean;
  engine: { version: string; api: number; platform: string; frozen: boolean };
  runtime: { ok: boolean; onnxruntime: string | null; providers: string[]; selected: string | null };
  models: {
    component: string;
    file: string;
    exists: boolean;
    bytes: number | null;
    required: boolean;
    load?: { ok: boolean; provider?: string | null; fallback?: string | null; error?: string };
  }[];
  exiftool: { path: string; version: string | null; ok: boolean };
  config: { path: string; writable: boolean };
  problems: EngineProblem[];
}

export const superpickyDoctor = (deep: boolean, config?: SuperPickyConfig | null) =>
  invoke<EngineDoctorReport | null>("superpicky_doctor", { deep, config: config ?? null });

/** The folder's previous processing log; null when the engine cannot tell. */
export const superpickyPreviousLog = (dir: string, config?: SuperPickyConfig | null) =>
  invoke<{ level: SpLogLine["level"]; message: string }[] | null>("superpicky_previous_log", {
    dir,
    config: config ?? null,
  });
/** Anonymous usage statistics: returns whether they are on; null when the engine lacks them. */
export const superpickyTelemetry = (action: "status" | "on" | "off" | "ping", config?: SuperPickyConfig | null) =>
  invoke<boolean | null>("superpicky_telemetry", { action, config: config ?? null });
export const playCompletionSound = () => invoke<void>("play_completion_sound");
export const completionSoundStop = () => invoke<void>("completion_sound_stop");
/** The file name of the user's own completion sound; null while the built-in one is used. */
export const completionSoundInfo = () => invoke<string | null>("completion_sound_info");
export const completionSoundChoose = (path: string) => invoke<string>("completion_sound_choose", { path });
export const completionSoundReset = () => invoke<void>("completion_sound_reset");

export const superpickyProbe = (config?: SuperPickyConfig | null) =>
  invoke<SuperPickyProbeStatus>("superpicky_probe", { config: config ?? null });
export const superpickyHasCheckpoint = (dir: string) =>
  invoke<boolean>("superpicky_has_checkpoint", { dir });
export const superpickyFolderStatus = (dir: string) =>
  invoke<SuperPickyFolderStatus>("superpicky_folder_status", { dir });
export const superpickyReset = (
  dir: string,
  config?: SuperPickyConfig | null,
  clearSpeciesLocks = false,
  allowDeep = false,
) =>
  invoke<void>("superpicky_reset", {
    dir,
    clearSpeciesLocks,
    allowDeep,
    config: config ?? null,
  });

/** 导出类型：HTML 报告或 eBird CSV 清单。Export kind: HTML report or eBird CSV checklist. */
export type ExportKind = "report" | "ebird";

/** 导出命令选项，对应 Rust 端 ExportOptions。Options for superpicky_export, matching Rust ExportOptions. */
export interface ExportOptions {
  title?: string | null;
  textOnly?: boolean;
  location?: string | null;
  country?: string | null;
  includeGps?: boolean;
  force?: boolean;
}

/**
 * 调用引擎导出报告或 eBird 清单，返回引擎输出的结果提示行。
 * Run the engine's report or eBird export command and return its final status line.
 */
export const superpickyExport = (
  kind: ExportKind,
  dir: string,
  output: string,
  options: ExportOptions,
  config?: SuperPickyConfig | null,
) => invoke<string>("superpicky_export", { kind, dir, output, options, config: config ?? null });

export interface VideoAnalyzeOptions {
  organize: boolean;
  species: boolean;
  flight: boolean;
  speciesMode?: "instant" | "fast" | "full";
}

export interface VideoSegment {
  has_bird: boolean;
  species_zh?: string | null;
  species_en?: string | null;
  start_sec?: number;
  end_sec?: number;
  is_flying?: boolean;
}

export interface VideoAnalysisRow {
  path: string;
  target?: string | null;
  skipped?: boolean;
  error?: string | null;
  analysis?: {
    has_bird: boolean;
    sampled_frames: number;
    duration?: number;
    segments: VideoSegment[];
  } | null;
}

export interface VideoAnalysisResponse {
  videos: VideoAnalysisRow[];
  failed: boolean;
  cancelled: boolean;
}

export const superpickyAnalyzeVideo = (
  path: string,
  options: VideoAnalyzeOptions,
  config?: SuperPickyConfig | null,
) =>
  invoke<VideoAnalysisResponse>("superpicky_analyze_video", {
    path,
    options,
    config: config ?? null,
  });
export interface SuperPickyWorkerStatus {
  phase: "stopped" | "warming" | "ready" | "busy";
  warmed: string[];
  /** Why the last warm-up failed: the process is alive, but its models did not load. */
  error?: string | null;
}

export const superpickyWarmup = (
  targets?: string[],
  config?: SuperPickyConfig | null,
) => invoke<void>("superpicky_warmup", { targets: targets ?? null, config: config ?? null });

export interface LightroomPluginStatus {
  lightroomFound: boolean;
  installed: boolean;
}

/** 告诉 Lightroom 插件服务用哪种语言的鸟名 / Language of the bird names sent to the Lightroom plug-in. */
export const lightroomSetLanguage = (lang: string) => invoke<void>("lightroom_set_language", { lang });
export const lightroomPluginStatus = () => invoke<LightroomPluginStatus>("lightroom_plugin_status");
export const lightroomInstallPlugin = () => invoke<LightroomPluginStatus>("lightroom_install_plugin");

export const superpickyWorkerStatus = () =>
  invoke<SuperPickyWorkerStatus>("superpicky_worker_status");

export const superpickyStart = (
  dir: string,
  options: SuperPickyRunOptions,
  config?: SuperPickyConfig | null,
) => invoke<SuperPickyRunOutcome>("superpicky_start", { dir, options, config: config ?? null });
export const superpickyCancel = () => invoke<boolean>("superpicky_cancel");
/** Writes a rating back into the SuperPicky results holding `paths` (absolute). */
export const superpickySetRating = (paths: string[], rating: number, config?: SuperPickyConfig | null) =>
  invoke<WritebackOutcome>("superpicky_set_rating", { paths, rating, config: config ?? null });
/** Changes the species of `paths` (absolute) in their SuperPicky results. */
export const superpickySetSpecies = (paths: string[], species: SpeciesName, config?: SuperPickyConfig | null) =>
  invoke<WritebackOutcome>("superpicky_set_species", { paths, species, config: config ?? null });
/** Marks `paths` (absolute) as not a bird in their SuperPicky results. */
export const superpickyMarkNoBird = (paths: string[], config?: SuperPickyConfig | null) =>
  invoke<WritebackOutcome>("superpicky_mark_no_bird", { paths, config: config ?? null });
/** Retags every photo of `from` as `to` in the SuperPicky batch holding `path`. */
export const superpickyMergeSpecies = (
  path: string,
  from: SpeciesName,
  to: SpeciesName,
  config?: SuperPickyConfig | null,
) => invoke<WritebackOutcome>("superpicky_merge_species", { path, from, to, config: config ?? null });
/** 整种合并会改什么；folders 相对批次，空串是批次根目录。What a whole-species merge would change. */
export interface MergePlan {
  photos: number;
  bursts: number;
  folders: string[];
}
export const superpickyMergeSpeciesPlan = (
  path: string,
  from: SpeciesName,
  to: SpeciesName,
  config?: SuperPickyConfig | null,
) => invoke<MergePlan>("superpicky_merge_species_plan", { path, from, to, config: config ?? null });
/** Re-identifies `paths` with SuperPicky (read-only); returns candidate species. */
export const superpickyReidentify = (paths: string[], top: number, config?: SuperPickyConfig | null) =>
  invoke<ReidOutcome>("superpicky_reidentify", { paths, top, config: config ?? null });
/** Forgets the cached SuperPicky capabilities (call after re-checking SuperPicky). */
export const superpickyWritebackForget = () => invoke<void>("superpicky_writeback_forget");
/** After `paths` (absolute) were deleted: drops their SuperPicky records (only files really gone). */
export const superpickyForgetMissing = (paths: string[], config?: SuperPickyConfig | null, movedTo?: string) =>
  invoke<WritebackOutcome>("superpicky_forget_missing", { paths, movedTo: movedTo ?? null, config: config ?? null });

export interface AestheticsRecord {
  iaaScore: number;
  iqaScore: number;
  iaaProbs: [number, number, number, number, number];
  iqaProbs: [number, number, number, number, number];
  modelId: string;
  promptVer: number;
  scoredAt: number;
}

export interface AestheticsFolder {
  dbPath: string;
  status: "done" | "partial" | null;
  matched: number;
  records: (AestheticsRecord | null)[];
  /** Score databases that exist but could not be read. */
  unreadable: string[];
}

export interface FolderAestheticsStatus {
  hasDb: boolean;
  status: "done" | "partial" | null;
  scoredCount: number;
  totalCount: number;
  modelId: string | null;
}

export interface AestheticsConfig {
  baseUrl: string;
  modelId: string;
}

export interface AestheticsRunOptions {
  recursive: boolean;
  force: boolean;
  unloadOtherModels: boolean;
}

export interface LoadedModelInfo {
  id: string;
  memoryGb: number;
}

export interface AestheticsProbeResult {
  ok: boolean;
  error: string | null;
  modelAvailable: boolean;
  modelLoaded: boolean;
  otherLoadedModels: LoadedModelInfo[];
  folderCount: number;
  totalImages: number;
  alreadyScored: number;
  pendingCount: number;
  estimatedSeconds: number;
}

export type AestheticsEvent =
  | { event: "start"; total: number; skipped: number; folders: number }
  | { event: "stage"; stage: string; message: string }
  | { event: "item_done"; rel: string; record: AestheticsRecord }
  | { event: "progress"; done: number; total: number; skipped: number; failed: number; current_file: string; eta_seconds: number }
  | { event: "error"; file: string; message: string }
  | { event: "done"; status: string; scored: number; skipped: number; failed: number; unloaded: boolean; error: string | null };

export interface AestheticsRunOutcome {
  status: string;
  scored: number;
  skipped: number;
  failed: number;
  unloaded: boolean;
  error: string | null;
}

export const loadAesthetics = (root: string, rels: string[]) =>
  invoke<AestheticsFolder | null>("load_aesthetics", { root, rels });
export const aestheticsFolderStatus = (dir: string) =>
  invoke<FolderAestheticsStatus>("aesthetics_folder_status", { dir });
export const aestheticsProbe = (dir: string, recursive: boolean, config?: AestheticsConfig | null) =>
  invoke<AestheticsProbeResult>("aesthetics_probe", { dir, recursive, config: config ?? null });
export const aestheticsStart = (
  dir: string,
  options: AestheticsRunOptions,
  config?: AestheticsConfig | null,
) => invoke<AestheticsRunOutcome>("aesthetics_start", { dir, options, config: config ?? null });
export const aestheticsCancel = () => invoke<boolean>("aesthetics_cancel");
export const aestheticsUnloadModel = (config?: AestheticsConfig | null) =>
  invoke<void>("aesthetics_unload_model", { config: config ?? null });

export interface PanoProbeStatus {
  /** The platform can stitch (macOS for now). */
  supported: boolean;
  /** Hugin bin folder in use; null when tools are missing. */
  binDir: string | null;
  missing: string[];
  /** `celeste.model` found (enables "ignore moving clouds"). */
  celeste: boolean;
}
export const panoProbe = (userDir?: string | null) => invoke<PanoProbeStatus>("pano_probe", { userDir: userDir ?? null });

export type PanoPreset = "landscapeOrDrone" | "djiSphere360" | "djiTinyPlanet" | "milkyWayAstro" | "architecture";
export type PanoProjection = "auto" | "equirectangular" | "cylindrical" | "rectilinear" | "stereographic";
export type PanoResolution = "fast4K" | "balanced8K" | "full";
export type PanoFormat = "dng" | "tiff";
export interface PanoOptions {
  preset: PanoPreset;
  projection: PanoProjection;
  resolution: PanoResolution;
  multiRow: boolean;
  fullScale: boolean;
  ignoreClouds: boolean;
  photometric: boolean;
  straighten: boolean;
  autoCrop: boolean;
  format: PanoFormat;
}
export interface PanoProgress {
  stage: string;
  fraction: number;
  detail: string | null;
}
export type PanoLayout = "horizontal" | "vertical" | "multiRow" | "sphere360";
export type PanoRunOutcome =
  | { kind: "preview"; url: string; layout: PanoLayout; crop: [number, number, number, number] }
  | { kind: "saved"; path: string };

export const panoDefaultOptions = (preset: PanoPreset) => invoke<PanoOptions>("pano_default_options", { preset });
export const panoRun = (generation: number, indices: number[], options: PanoOptions, preview: boolean) =>
  invoke<PanoRunOutcome>("pano_run", { generation, indices, options, preview });
export const panoCancel = () => invoke<boolean>("pano_cancel");
export const onPanoProgress = (cb: (p: PanoProgress) => void): Promise<UnlistenFn> =>
  listen<PanoProgress>("pano-progress", ({ payload }) => cb(payload));

export const locatePoint = (lat: number, lon: number) =>
  invoke<{ countryCode: string | null; country: string | null; state: string | null; stateCode: string | null }>("locate_point", { lat, lon });

// ---- EXIF / XMP Metadata Editor (Phase 1) ----

export interface SpeciesRefInfo {
  classId: number;
  en: string;
  zh: string | null;
  zhTw: string | null;
  sci: string | null;
  familySci: string | null;
  familyZh: string | null;
  familyEn: string | null;
  genus: string | null;
  gbifRarity: number | null;
}

/** `first`：这些鸟种（classId）排在最前 / Species (classId) to list ahead of the rest. */
export const searchSpeciesRef = (q: string, first: number[] = []) =>
  invoke<SpeciesRefInfo[]>("atlas_search_species", { query: q, first });

/** 这次选片拍到的一种鸟 / One species photographed in this cull. */
export interface SessionSpecies {
  species: SpeciesRefInfo;
  photos: number;
  /** 选片记录里的写法 / As written in the cull records. */
  names: string[];
}

/** 这些照片所属的整次选片里有哪些鸟种，张数多的在前 / Species of the whole culls these photos belong to, most first. */
export const superpickySessionSpecies = (root: string, rels: string[]) =>
  invoke<SessionSpecies[]>("superpicky_session_species", { root, rels });

/** 用户导入的罕见指数（0–10）；没有时为 null / The user's own rarity index (0–10); null without one. */
export const customRarityLookup = (cn: string | null, en: string | null) =>
  invoke<number | null>("custom_rarity_lookup", { cn, en });
export const customRarityCount = () => invoke<number>("custom_rarity_count");
/** 失败时抛出原因码：notADatabase / missingTable / empty / copyFailed / Rejects with one of these codes. */
export const customRarityImport = (path: string) => invoke<number>("custom_rarity_import", { path });

export type KeywordsPatch =
  | { mode: "append"; items: string[] }
  | { mode: "remove"; items: string[] }
  | { mode: "replace"; items: string[] };

export type PlacePatch =
  | { mode: "keep" }
  | { mode: "set"; place: PlaceUpdate; overwrite: boolean }
  | { mode: "clear" };

export interface EditorPatch {
  title?: string | null;
  description?: string | null;
  keywords?: KeywordsPatch | null;
  preset?: MetaUpdate | null;
  overwritePreset?: boolean;
  place?: PlacePatch;
}

export interface BatchMetaSummary {
  total: number;
  editable: number;
  title: string | null;
  titleMixed: boolean;
  description: string | null;
  descriptionMixed: boolean;
  keywordsCommon: string[];
  keywordsAny: string[];
  creator: string | null;
  creatorMixed: boolean;
  credit: string | null;
  creditMixed: boolean;
  rights: string | null;
  rightsMixed: boolean;
  location: string | null;
  city: string | null;
  state: string | null;
  country: string | null;
  hasGpsCount: number;
}

export interface MetaPatchItem {
  index: number;
  patch: EditorPatch;
}

export interface MetaApplyRequest {
  generation: number;
  indices?: number[];
  patch?: EditorPatch | null;
  perItem?: MetaPatchItem[];
}

export interface MetaApplyError {
  index: number;
  path: string;
  message: string;
}

export interface MetaApplyResult {
  written: number;
  skipped: number;
  failed: MetaApplyError[];
}

export const metaReadBatch = (generation: number, indices: number[]) =>
  invoke<BatchMetaSummary>("meta_read_batch", { generation, indices });

export const metaApplyXmp = (req: MetaApplyRequest) =>
  invoke<MetaApplyResult>("meta_apply_xmp", { req });

// ---- ExifTool Full Inspector (Phase 2) ----

export interface ExifToolStatus {
  available: boolean;
  path: string | null;
  version: string | null;
}

export interface ExifField {
  group: string;
  tag: string;
  value: string;
}

export interface ExifHighlight {
  key: string;
  group: string;
  tag: string;
  value: string;
}

export interface ExifGroup {
  name: string;
  fields: ExifField[];
}

export interface ExifInspectResult {
  path: string;
  totalTags: number;
  highlights: ExifHighlight[];
  groups: ExifGroup[];
}

export const exiftoolProbe = (customPath?: string | null) =>
  invoke<ExifToolStatus>("exiftool_probe", { customPath: customPath ?? null });

export const exiftoolInspect = (
  generation: number,
  index: number,
  customPath?: string | null,
) =>
  invoke<ExifInspectResult>("exiftool_inspect", {
    generation,
    index,
    customPath: customPath ?? null,
  });

// ---- Batch Rename ----

export type ExtCase = "keep" | "lower" | "upper";

export interface RenameTokenItem {
  index: number;
  dir: string;
  fileName: string;
  stem: string;
  ext: string;
  companions: string[];
  taken: string | null;
  camera: string | null;
  lens: string | null;
  focalLength: number | null;
  iso: number | null;
  fNumber: number | null;
  exposure: string | null;
  xmpTitle: string | null;
}

export interface RenameTokensResponse {
  items: RenameTokenItem[];
  existingByDir: Record<string, string[]>;
}

export interface RenameApplyItem {
  index: number;
  pairedExts: string[];
  newStem: string;
  extCase: ExtCase;
}

export interface RenameReport {
  renamedEntries: number;
  renamedFiles: number;
  skipped: number;
  failed: [string, string][];
  undoPairs: [string, string][];
  /** Set when the files were renamed but their culling results did not follow. */
  recordsError: string | null;
}

export const renameReadTokens = (generation: number, items: [number, string[]][]) =>
  invoke<RenameTokensResponse>("rename_read_tokens", { generation, items });

export const renameApply = (generation: number, items: RenameApplyItem[], config?: SuperPickyConfig | null) =>
  invoke<RenameReport>("rename_apply", { generation, items, config: config ?? null });

/** Resolves to why the culling results did not follow, or null. */
export const renameUndo = (pairs: [string, string][], config?: SuperPickyConfig | null) =>
  invoke<string | null>("rename_undo", { pairs, config: config ?? null });

// ---- Quick Export & Text Watermark ----

export type WatermarkPosition =
  | "topLeft"
  | "topCenter"
  | "topRight"
  | "midLeft"
  | "center"
  | "midRight"
  | "bottomLeft"
  | "bottomCenter"
  | "bottomRight";

export type ExportMetadataMode = "stripGps" | "keepAll" | "stripAll";
export type ExportConflictMode = "autoSuffix" | "overwrite" | "skip";

export interface WatermarkStampPayload {
  width: number;
  height: number;
  baseLongEdge: number;
  position: WatermarkPosition;
  marginPct: number;
  rgbaBase64: string;
}

export interface CropSpecPayload {
  x: number;
  y: number;
  w: number;
  h: number;
  angleDeg: number;
}

export interface QuickExportRequest {
  generation: number;
  indices: number[];
  outputDir: string;
  maxLongEdge: number | null;
  quality: number;
  metadataMode: ExportMetadataMode;
  conflictMode: ExportConflictMode;
  watermark: WatermarkStampPayload | null;
  perItemWatermarks?: Record<number, WatermarkStampPayload>;
  perItemCrops?: Record<number, CropSpecPayload>;
  focusBox?: boolean;
}

export interface QuickExportProgress {
  done: number;
  total: number;
  currentFile: string;
}

export interface QuickExportReport {
  exported: number;
  skipped: number;
  cancelled: boolean;
  outputDir: string;
  failed: [string, string][];
  /** 勾了对焦框但没有对焦数据的张数 / exported without a box: no focus data */
  noFocus: number;
}

export const quickExportStart = (req: QuickExportRequest) =>
  invoke<QuickExportReport>("quick_export_start", { req });

/** The head-keeping bird crop for each photo, optionally overriding target pixel aspect ratio and margin share. */
export const quickExportBirdCrops = (
  generation: number,
  indices: number[],
  aspect?: number | null,
  room?: number | null,
) =>
  invoke<(CropSpecPayload | null)[]>("quick_export_bird_crops", {
    generation,
    indices,
    aspect: aspect ?? null,
    room: room ?? null,
  });

/** The bird's own box, `[x, y, w, h]` of the photo as shown, no room added (null: no bird position). */
export const birdBox = (generation: number, idx: number) =>
  invoke<[number, number, number, number] | null>("bird_box", { generation, idx });

export const quickExportCancel = () => invoke<boolean>("quick_export_cancel");

export const listSystemFonts = () => invoke<string[]>("list_system_fonts");

// ---- Metadata Column Filter Index ----

export interface FilterMetaItem {
  camera: string | null;
  lens: string | null;
  focalLength: number | null;
  fNumber: number | null;
  iso: number | null;
  focusDistanceM: number | null;
  hasGps: boolean;
  title: string | null;
  keywords: string[];
}

export const folderFilterIndex = (generation: number, count: number) =>
  invoke<FilterMetaItem[]>("folder_filter_index", { generation, count });

export const folderFillFocusDistances = (generation: number, count: number) =>
  invoke<(number | null)[]>("folder_fill_focus_distances", { generation, count });

export const onQuickExportProgress = (cb: (p: QuickExportProgress) => void): Promise<UnlistenFn> =>
  listen<QuickExportProgress>("quick-export-progress", ({ payload }) => cb(payload));
