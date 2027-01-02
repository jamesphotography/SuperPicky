import { errorText, renameErrorText } from "./errorText";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { listenSafe } from "./tauriListen";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open } from "@tauri-apps/plugin-dialog";
import { useTranslation } from "react-i18next";
import { Columns2, Compass, Contrast, Copy, Crosshair, Download, FolderOpen, History, House, ImageDown, ImagePlus, Inbox, Info, LayoutGrid, Maximize2, MonitorUp, PanelLeft, PanelRight, Play, RefreshCw, RotateCcw, RotateCw, Search, Send, Settings2, Square, Tag, X } from "lucide-react";
import clsx from "clsx";
import { emitTo } from "@tauri-apps/api/event";
import { CLOSED_EVENT, KEY_EVENT, PHOTO_EVENT, READY_EVENT, setSecondScreen, type SecondScreenPhoto } from "./secondScreen";
import appIcon from "./assets/app-icon.png";
import { DevHud, type OpenTiming } from "./DevHud";
import {
  checkForUpdates,
  Opened,
  bumpImageVersions,
  imageVersion,
  setPreviewWanted,
  type FolderChange,
  ingestEject,
  initialFolder,
  launchRequest,
  openPhoto,
  OPEN_FILES_ADDED,
  type FilesAdded,
  OPEN_FOLDER_REQUEST,
  type OpenRequest,
  openDefault,
  openCollection,
  reviewFinish,
  reviewOpen,
  reviewRemove,
  openFolder,
  captureTimes,
  fillCaptureTimes,
  folderFillFocusDistances,
  folderFilterIndex,
  purgeThumbCache,
  refreshOriented,
  setThumbDiskCache,
  pathsDeletePermanently,
  photosCopy,
  photosMove,
  photosTrash,
  renameUndo,
  report,
  reveal,
  rotateEntries,
  sendCancel,
  setAnimationMenuEnabled,
  setFileMenuEnabled,
  setMenuLabels,
  setViewMenuEnabled,
  thumbStats,
  type ConflictPolicy,
  type Editor,
  type FilterMetaItem,
  type MetaApplyResult,
  type PartialTrashFailure,
  type RenameReport,
} from "./api";
import { autoScroll, FrameSummary } from "./perf";
import { PhotoWait } from "./photoWait";
import { LANGUAGES, setLanguage, type Language } from "./i18n";
import { exitFocus, inFocus, initialLayout, isNarrow, savedSides, setNarrow, showSides, toggleFocus, togglePane, toggleSides } from "./panelLayout";
import { cycleInfoOverlay, getSettings, overrideSettingsForSession, uiScale, updateSettings, useSettings, useUiScale, type Theme, type UiSize } from "./settings";
import { flushMarks, getMark, LABELS, openMarks, refreshChangedMarks, resetMarks, setMarkChangeHandler, setMarksErrorHandler, toggleLabel, updateMark, useMarksVersion } from "./marks";
import { Button, ErrorBanner, IconButton, Popover, SegmentedControl, Switch, ICON } from "./ui";
import { attachToolbarFit } from "./ui/toolbarFit";
import { Workspace } from "./Workspace";
import { FolderPanel } from "./panels/FolderPanel";
import {
  GridPanel,
  NO_FILTER,
  isFiltering,
  isRatingFiltering,
  matchesRating,
  type Counts,
  type Filter,
} from "./panels/GridPanel";
import { InfoPanel } from "./panels/InfoPanel";
import type { ClippingHover } from "./HistogramPanel";
import { FULL_VIEWPORT, Loupe, type Center, type SamePhoto, type ViewportRect, type Zoom } from "./Loupe";
import { Navigator } from "./Navigator";
import { Filmstrip } from "./Filmstrip";
import { Compare } from "./Compare";
import { buildCompareIndices, removeCompareSlot, type CompareState } from "./compareMath";
import { ShortcutBar } from "./ShortcutBar";
import { addRecent, recentRecursive, useRecent, type Recent } from "./recent";
import { getSavedRecursive, resolveRecursiveFor, setSavedRecursive } from "./recursivePrefs";
import { returnToImport, useCards, type ParkedImport } from "./ingest";
import { IngestDialog } from "./IngestDialog";
import { all, contextPick, EMPTY, extendTo, keepSelection, loupeItems, markTargets, moveInLoupe, onlyActive, openInLoupe, pickedInLoupe, prune, range, restoreKept, restorePos, selectionAfterRemoval, setActive, single, targets, toggle, type KeptSelection, type Selection } from "./selection";
import type { PickMods } from "./Grid";
import { RecentList, Welcome } from "./Welcome";
import {
  batchName, commonDir, firstUnseen, folderRoots, insideFolder, isIn, markSeen, reviewDirs, reviewIdOfRoot, reviewOpened, reviewRoot, seenKeys,
  spansFolders,
} from "./review";
import { openSpecies, rememberSpecies, speciesOfRoot } from "./speciesView";
import { ReviewCard, ReviewProgress } from "./ReviewCard";
import { ReviewFinishDialog } from "./ReviewFinishDialog";
import { nextGroups } from "./reviewFinish";
import { captureReadNow, thumbDiskCacheFor, useThumbDiskCache, within } from "./drives";
import { ThumbCacheSettings } from "./ThumbCacheSettings";
import { refreshFolderCache } from "./folderCache";
import { formatBytes, filterSendableIndices, initEditors, sendTo, useBatches, useSendProgress } from "./sendto";
import { EditorMenuList, SendContextMenu } from "./SendMenu";
import { EditorsSettings } from "./EditorsSettings";
import { SettingsWindow, type SettingsPage } from "./SettingsWindow";
import { BatchesDialog } from "./Batches";
import { FileOpProgressBar } from "./FileOpProgressBar";
import { beginFileOp, endFileOp, finishFileOp } from "./fileOpProgress";
import { MoveCopyDialog, PermanentDeletePhotosDialog, TrashPhotosConfirm } from "./FileOpsDialogs";
import { replacePathPrefix } from "./favorites";
import { invalidateFocus } from "./focus";
import { HomeRightPanel } from "./HomeRightPanel";
import { ExifEditorDialog } from "./ExifEditorDialog";
import { BatchRenameDialog } from "./BatchRenameDialog";
import { QuickExportDialog } from "./QuickExportDialog";
import { animationCandidates } from "./export/animation";
import type { ApplePhotosScope } from "./ApplePhotosDialog";
import { openExternalUrl, setLabelLanguage } from "./api";
import { UpdateCheckDialog } from "./UpdateCheckDialog";
import { versionToAnnounce } from "./updateNotice";
import { HelpDialog } from "./HelpDialog";
import { HomeTipsBar } from "./HomeTipsBar";
import type { PhotoMetadataInput } from "./applePhotos";
import { MetadataFilterBar } from "./MetadataFilterBar";
import { EMPTY_META_FILTER, isMetaFilterActive, matchesMetaFilter, type MetadataFilterState } from "./metadataFilter";
import { assertPhotosFree, photosLockedMessage } from "./photoLocks";
import { IS_MAC } from "./platform";
import { baseName, indexForFile, OpenQueue, selectionForFiles } from "./openFile";
import { viewAfterOpen } from "./openView";
import { saveSpSort } from "./culling/filter";
import { originalsOf, placeEdited, recordOrOriginal } from "./edited";
import { buildTimeKeys, compareEntryIndices, loadSortOrder, saveSortOrder, type SortOrder } from "./sortOrder";
import {
  buildStackedTiles,
  burstForKey,
  countBurstControlItems,
  detectBurstStacks,
  pickStackCompareIndices,
  stackDisplayOrder,
  type BurstStack,
} from "./burstStack";
import { matchesMedia } from "./mediaFilter";
import { isTrashShortcut, shortcutKey } from "./shortcutKey";
import { CollectionsSection } from "./CollectionsSection";
import {
  addToNamedCollection,
  addToQuickCollection,
  collectionIdOfRoot,
  fullPathOfEntry,
  movePhotosInCollections,
  getCollectionName,
  getCollectionPaths,
  isCollectionRoot,
  QUICK_COLLECTION_ID,
  removeFromNamedCollection,
  removeFromQuickCollection,
  toggleQuickCollection,
  useCollections,
} from "./collections";
import {
  AnimationDialog,
  BirdCropSetting,
  CullingAppSettings,
  engineConfig,
  StartupModeSetting,
  useAnimationAvailable,
  useCulling,
  type CullingHost,
  ApplePhotosDialog,
} from "@culling";
import { SettingRow } from "./SettingRow";
import { entryPath } from "./entryPath";
import { HAS_APPLE_PHOTOS, HAS_CULLING, TOOLBAR, WEBSITE_URL, type ToolbarItem } from "./edition";
import { OpenFolderMenu, RatingButtons, SortSelect } from "./ViewerToolbar";

export default function App() {
  const [folder, setFolder] = useState<Opened | null>(null);
  // The open folder's drive speed can arrive after opening: switch its disk cache to match.
  const folderDiskCache = useThumbDiskCache(folder ? folderRoots(folder)[0] : null);
  useEffect(() => {
    if (folder) void setThumbDiskCache(folder.generation, folderDiskCache);
  }, [folder, folderDiskCache]);
  // Once per launch: drop grid thumbnails on disk not viewed for the chosen number of days.
  useEffect(() => {
    const days = getSettings().thumbCacheMaxDays;
    if (days !== null) void purgeThumbCache(days).catch((e) => console.error("thumbnail cache purge:", e));
  }, []);
  const [recursive, setRecursive] = useState(false);
  const [cellSize, setCellSize] = useState(220);
  /** Main error banner: the full, already-translated message (each caller says what failed). */
  const [error, setError] = useState<string | null>(null);
  const [timing, setTiming] = useState<OpenTiming | null>(null);
  const { t, i18n } = useTranslation();
  const settings = useSettings();
  const [bench, setBench] = useState<FrameSummary | "running" | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const benchMode = useRef(false);
  const pendingCompare = useRef(false);
  /** Full path of a freshly stitched file to select once the refreshed listing contains it. */
  const pendingSelectPath = useRef<string | null>(null);
  /** Multi-select; `selected` (the current photo) is its active member. */
  const [sel, setSel] = useState<Selection>(EMPTY);
  const selected = sel.active;
  const setSelected = useCallback((idx: number | null) => setSel(idx === null ? EMPTY : single(idx)), []);
  const [filter, setFilter] = useState<Filter>(NO_FILTER);
  /**
   * 打开「未看」筛选那一刻已看的照片。用快照：正在看的照片不能当场从列表里消失。
   * What had been seen when the "not seen" filter was switched on. A snapshot, so that the
   * photo being looked at does not drop out of the list.
   */
  const [hideSeen, setHideSeen] = useState<ReadonlySet<string>>(new Set());
  const changeFilter = useCallback(
    (next: Filter) => {
      if (next.unseen && !filter.unseen) setHideSeen(seenKeys());
      setFilter(next);
    },
    [filter.unseen],
  );
  const [sortOrder, setSortOrderState] = useState<SortOrder>(() => loadSortOrder());
  /** EXIF capture times of the open folder (by generation). */
  const [captures, setCaptures] = useState<{ gen: number; taken: (string | null)[] } | null>(null);
  const [capturesReading, setCapturesReading] = useState(false);
  const capturesFullGenRef = useRef(-1);
  /**
   * 展开的连拍组里的照片（相对路径）。记照片而不是组 id：刷新后序号会变，删掉第一张后组 id 也会变。
   * Photos of the expanded bursts, by relative path rather than burst id: a refresh renumbers the
   * photos, and a burst takes a new id when its first frame is deleted.
   */
  const [expandedFiles, setExpandedFiles] = useState<ReadonlySet<string>>(() => new Set());
  /** Photos opened by double-click: their burst stacks start expanded, or the photo would vanish into its cover. */
  const [openedFiles, setOpenedFiles] = useState<{ gen: number; set: ReadonlySet<number> } | null>(null);
  const setSortOrder = useCallback((order: SortOrder) => {
    setSortOrderState(order);
    saveSortOrder(order);
    // 选了文件名/时间，之后打开目录不再默认回锐度 / Filename/time was picked: stop defaulting to sharpness.
    saveSpSort("name");
  }, []);
  const [layout, setLayout] = useState(() =>
    setNarrow(initialLayout(getSettings().panelLeft, getSettings().panelRight), isNarrow(window.innerWidth, uiScale())),
  );
  const scale = useUiScale();
  // 窗口窄时把地方让给照片 / A narrow window leaves the room to the photos.
  useEffect(() => {
    const fit = () => setLayout((s) => setNarrow(s, isNarrow(window.innerWidth, scale)));
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, [scale]);
  /** False when BV_PANELS set the layout for screenshots: don't save it. */
  const savePanels = useRef(true);
  const [view, setView] = useState<"grid" | "loupe" | "compare">("grid");
  const [navViewport, setNavViewport] = useState<ViewportRect>(FULL_VIEWPORT);
  const navPanRef = useRef<((c: Center) => void) | null>(null);
  const navZoomRef = useRef<((z: Zoom, c?: Center) => void) | null>(null);
  const handleNavViewport = useCallback((vp: ViewportRect) => {
    setNavViewport((prev) =>
      prev.canPan === vp.canPan &&
      Math.abs(prev.x - vp.x) < 0.001 &&
      Math.abs(prev.y - vp.y) < 0.001 &&
      Math.abs(prev.w - vp.w) < 0.001 &&
      Math.abs(prev.h - vp.h) < 0.001
        ? prev
        : vp,
    );
  }, []);
  const handleNavPan = useCallback((c: Center) => {
    navPanRef.current?.(c);
  }, []);
  const handleNavZoom = useCallback((nz: Zoom, c?: Center) => {
    if (navZoomRef.current) navZoomRef.current(nz, c);
    else setZoom(nz);
  }, []);
  /** True immersive system-fullscreen photo viewing (`F` key, Lightroom-style). */
  const [fullscreen, setFullscreen] = useState(false);
  const fullscreenRef = useRef(false);
  fullscreenRef.current = fullscreen;
  const fullscreenPrevView = useRef<"grid" | "loupe" | "compare" | null>(null);
  const fullscreenEnteredAt = useRef(0);

  const exitFullscreen = useCallback(() => {
    if (!fullscreenRef.current) return;
    fullscreenRef.current = false;
    setFullscreen(false);
    if (fullscreenPrevView.current === "grid") {
      setView("grid");
    }
    fullscreenPrevView.current = null;
    void getCurrentWindow().setFullscreen(false).catch(() => {});
  }, []);

  const enterFullscreen = useCallback(
    (curView: "grid" | "loupe" | "compare", fallbackIdx: number | null) => {
      if (curView === "grid") {
        if (fallbackIdx === null) return;
        setSelected(fallbackIdx);
        setView("loupe");
      }
      fullscreenPrevView.current = curView;
      fullscreenEnteredAt.current = performance.now();
      fullscreenRef.current = true;
      setFullscreen(true);
      void getCurrentWindow().setFullscreen(true).catch(() => {});
    },
    [setSelected],
  );

  // Sync if the user leaves native OS fullscreen via the macOS menu bar / green button.
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    void getCurrentWindow()
      .onResized(() => {
        if (!fullscreenRef.current) return;
        if (performance.now() - fullscreenEnteredAt.current < 600) return;
        void getCurrentWindow()
          .isFullscreen()
          .then((fs) => {
            if (!fs && fullscreenRef.current) {
              fullscreenRef.current = false;
              setFullscreen(false);
              if (fullscreenPrevView.current === "grid") setView("grid");
              fullscreenPrevView.current = null;
            }
          })
          .catch(() => {});
      })
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => {});
    return () => unlisten?.();
  }, []);
  /** Home page shown over an open folder (header Home button); opening any folder leaves it. */
  const [home, setHome] = useState(false);
  // 选鸟部分：结果、筛选和选片任务都在里面。动作在下面定义好后填进 `cullingHost`。
  // The culling part owns results, filters and runs. `cullingHost` is filled in further down.
  const cullingHost = useRef<CullingHost>(null!);
  const culling = useCulling({ folder, view, selected, sel, home, recursive }, cullingHost);
  const cullingRef = useRef(culling);
  cullingRef.current = culling;
  const { records: sp, marksLocked, notifyMarksLocked, statsOpen } = culling;
  /**
   * Compare view: 2 to 6 photos compared side by side, plus the active slot.
   * `selected` always mirrors `indices[active]`, so the info panel, marks keys
   * and filmstrip work unchanged.
   */
  const [cmp, setCmp] = useState<CompareState | null>(null);
  const applyCmp = useCallback((c: CompareState) => {
    const active = Math.max(0, Math.min(c.active, c.indices.length - 1));
    setCmp({ indices: c.indices, active });
    const idx = c.indices[active];
    if (idx !== undefined) {
      setSel((s) => setActive(s, idx));
    }
  }, []);
  const [zoom, setZoom] = useState<Zoom>("fit");
  /** Slideshow (⌘Enter): full screen, next photo every few seconds. */
  const [slideshow, setSlideshow] = useState(false);
  const slideshowRef = useRef(false);
  slideshowRef.current = slideshow;
  /** The photo the slideshow has on screen, sharp. */
  const [slideShown, setSlideShown] = useState<number | null>(null);
  const [secondScreen, setSecondScreenOpen] = useState(false);
  /** Bench: resolves when the loupe shows a given entry. */
  const shownWaiter = useRef<{ idx: number; resolve: () => void } | null>(null);
  /** Opening a photo: resolves when that photo is on screen. */
  const photoWait = useRef(new PhotoWait()).current;
  const onLoupeShown = useCallback((idx: number, generation: number) => {
    if (slideshowRef.current) setSlideShown(idx);
    photoWait.shown(generation, idx);
    const w = shownWaiter.current;
    if (w && w.idx === idx) {
      shownWaiter.current = null;
      w.resolve();
    }
  }, []);
  const cols = useRef(1);
  const marksVersion = useMarksVersion();
  const [rotVersion, setRotVersion] = useState(0);
  useEffect(() => setMarksErrorHandler((detail) => setError(t("error.saveFailed", { detail }))), [t]);
  useEffect(() => {
    const onFocus = () => {
      const cur = folderRef.current;
      if (!cur) return;
      if (cullingRef.current.marksLocked) return;
      const now = Date.now();
      if (now - lastMarksRefreshRef.current < 2000) return;
      lastMarksRefreshRef.current = now;
      void refreshChangedMarks(cur.generation)
        .then((count) => {
          if (count <= 0) return;
          setMarksNotice(t("marks.reloaded", { count }));
          if (marksNoticeTimerRef.current !== null) window.clearTimeout(marksNoticeTimerRef.current);
          marksNoticeTimerRef.current = window.setTimeout(() => {
            setMarksNotice(null);
            marksNoticeTimerRef.current = null;
          }, 4000);
        })
        .catch(() => {});
    };
    window.addEventListener("focus", onFocus);
    return () => {
      window.removeEventListener("focus", onFocus);
      if (marksNoticeTimerRef.current !== null) window.clearTimeout(marksNoticeTimerRef.current);
    };
  }, [t]);

  useEffect(() => {
    void initEditors();
  }, []);
  const sendProgress = useSendProgress();
  const { batches } = useBatches();
  const [batchesOpen, setBatchesOpen] = useState(false);
  // The settings window's page, or null when closed.
  const [settingsPage, setSettingsPage] = useState<SettingsPage | null>(null);
  const folderRef = useRef<Opened | null>(null);
  folderRef.current = folder;
  const recursiveRef = useRef(recursive);
  recursiveRef.current = recursive;
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number } | null>(null);
  const [exifDialog, setExifDialog] = useState<{ generation: number; indices: number[] } | null>(null);
  const [renameDialog, setRenameDialog] = useState<{ generation: number; indices: number[] } | null>(null);
  /** 正在完成复核的批次 / The batch whose review is being finished. */
  const [finishing, setFinishing] = useState<number | null>(null);
  const [exportDialog, setExportDialog] = useState<{ generation: number; indices: number[] } | null>(null);
  const [animationDialog, setAnimationDialog] = useState<{ generation: number; indices: number[] } | null>(null);
  const animationAvailable = useAnimationAvailable(folder?.root);
  const [applePhotosDialog, setApplePhotosDialog] = useState<{ scope: ApplePhotosScope } | null>(null);
  const [updateDialogOpen, setUpdateDialogOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  /** Newer version found by the start-up check, shown as a notice. */
  const [newVersion, setNewVersion] = useState<string | null>(null);

  const { startupDone } = culling;
  // Look for a new version once per start, in the background; errors stay silent.
  const updateCheckedRef = useRef(false);
  useEffect(() => {
    if (!startupDone || !settings.autoCheckUpdates || updateCheckedRef.current) return;
    const id = window.setTimeout(() => {
      if (benchMode.current) return;
      updateCheckedRef.current = true;
      void checkForUpdates(false)
        .then((r) => setNewVersion(versionToAnnounce(r, getSettings().dismissedUpdate)))
        .catch(() => {});
    }, 3000);
    return () => window.clearTimeout(id);
  }, [startupDone, settings.autoCheckUpdates]);
  const openUpdateDialog = () => {
    setNewVersion(null);
    setUpdateDialogOpen(true);
  };

  // Global '?' shortcut to open Guide & Shortcuts (ignored inside text inputs).
  useEffect(() => {
    const onQuestionKey = (e: KeyboardEvent) => {
      if (e.key !== "?" || e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable)) return;
      e.preventDefault();
      setHelpOpen(true);
    };
    window.addEventListener("keydown", onQuestionKey);
    return () => window.removeEventListener("keydown", onQuestionKey);
  }, []);
  const [metaFilterOpen, setMetaFilterOpen] = useState(false);
  const [clipHover, setClipHover] = useState<ClippingHover>(null);
  const collections = useCollections();
  const activeCollectionId = collectionIdOfRoot(folder?.root);
  const activeCollectionTitle = useMemo(() => {
    if (!activeCollectionId) return null;
    if (activeCollectionId === QUICK_COLLECTION_ID) return t("collections.quick");
    return getCollectionName(activeCollectionId) ?? t("collections.title");
  }, [activeCollectionId, collections, t]);
  /** 虚拟视图（收藏夹、待复核）的名字 / Name of a virtual view: a collection or a batch to review. */
  const virtualTitle = folder?.review ? `${t("review.title")} · ${batchName(folder.review.dirs)}` : (speciesOfRoot(folder?.root)?.title ?? activeCollectionTitle);
  /** 对话框和外部程序要用的真实文件夹 / A real folder, for dialogs and other programs. */
  const diskRoot = folder && spansFolders(folder) ? commonDir(folderRoots(folder)) : (folder?.root ?? "");
  const [metaFilter, setMetaFilter] = useState<MetadataFilterState>(EMPTY_META_FILTER);
  const [metaIndex, setMetaIndex] = useState<{ gen: number; items: FilterMetaItem[] } | null>(null);
  const [metaIndexLoading, setMetaIndexLoading] = useState(false);
  const [loadingDistances, setLoadingDistances] = useState(false);
  const [distancesLoadedGen, setDistancesLoadedGen] = useState(0);
  const [renameUndoBanner, setRenameUndoBanner] = useState<{
    entries: number;
    files: number;
    pairs: [string, string][];
    busy?: boolean;
  } | null>(null);
  const [sendBanner, setSendBanner] = useState<{ batchPath: string; editor: string; copied?: boolean } | null>(null);
  const [sendError, setSendError] = useState<string | null>(null);
  const [treeVersion, setTreeVersion] = useState(0);
  const [fileOpDialog, setFileOpDialog] = useState<
    | { kind: "move" | "copy"; indices: number[] }
    /** `whole`：连同收起的连拍里的其余照片 / `whole`: with the other photos of the collapsed bursts. */
    | { kind: "trash"; indices: number[]; stacks: number; whole: number[] }
    | { kind: "perm"; failures: PartialTrashFailure[] }
    | null
  >(null);
  const [fileOpNotice, setFileOpNotice] = useState<string | null>(null);
  useEffect(() => {
    if (!fileOpNotice) return;
    const id = window.setTimeout(() => setFileOpNotice(null), 3500);
    return () => window.clearTimeout(id);
  }, [fileOpNotice]);
  const [marksNotice, setMarksNotice] = useState<string | null>(null);
  const lastMarksRefreshRef = useRef(0);
  const marksNoticeTimerRef = useRef<number | null>(null);
  const heavyScanTimerRef = useRef<number | null>(null);
  const fileOpBusy = useRef(false);
  /** Numbers every open; one that finishes after a newer began is dropped (see `OpenTurns` in Rust). */
  const openSeq = useRef(0);
  /** The latest double-clicked batch; more of its photos may still arrive. */
  const openBatch = useRef<FilesAdded | null>(null);
  /** Generation of a listing that holds just the double-clicked photo, while its folder is being read. */
  const photoOnlyGen = useRef<number | null>(null);
  /** The photo on screen under its old and its new listing: the old picture stays until the new one is as sharp. */
  const [samePhoto, setSamePhoto] = useState<SamePhoto | null>(null);
  const pendingRestore = useRef<{ gen: number; pos: number; kept?: KeptSelection; toUnseen?: boolean } | null>(null);
  const [marksReadyGen, setMarksReadyGen] = useState(0);

  // First-screen bookkeeping lives in refs: thumbnails load hundreds of times a second.
  const openStart = useRef(0);
  const firstScreen = useRef<{ count: number; seen: Set<number>; done: boolean }>({
    count: 0,
    seen: new Set(),
    done: true,
  });

  const load = useCallback(
    async (
      path: string,
      rec: boolean,
      opts?: {
        refresh?: boolean;
        keepPos?: number;
        kept?: KeptSelection;
        keepHome?: boolean;
        applySpDefaults?: boolean;
        /** Double-clicked photos to select; `shown` is the listing that already shows the first one. */
        photos?: { batch: FilesAdded; shown: Opened | null };
        /** 打开后直接看选中的那张 / Go straight to the selected photo. */
        loupe?: boolean;
      },
    ): Promise<boolean> => {
      const seq = ++openSeq.current;
      const photos = opts?.photos;
      setError(null);
      setBench(null);
      openStart.current = performance.now();
      firstScreen.current = { count: 0, seen: new Set(), done: false };
      try {
        // Counts of the folder being left have grown while it was browsed.
        refreshFolderCache();
        // Nothing open yet (launch, BV_LOUPE): keep the view that was asked for.
        const sameFolder = !folderRef.current || folderRef.current.root === path;
        const reviewId = reviewIdOfRoot(path);
        const species = speciesOfRoot(path);
        const diskPath = species ? species.dir : reviewId === null ? path : (reviewDirs(reviewId)[0] ?? "");
        const opened = species
          ? await openSpecies(path, species, opts?.refresh ? folderRef.current : null, thumbDiskCacheFor(diskPath))
          : reviewId === null
            ? await openFolder(path, rec, getSettings().showHidden, thumbDiskCacheFor(path))
            : await reviewOpen(reviewId, getSettings().showHidden, thumbDiskCacheFor(diskPath));
        if (seq !== openSeq.current) return false;
        if (photos?.shown) {
          // Stars set while the folder was being read must be in the files before the marks are read again.
          await flushMarks();
          if (seq !== openSeq.current) return false;
        }
        /** The photo on screen, in the new listing. */
        const kept = photos?.shown
          ? indexForFile(opened.entries, opened.root, fullPathOfEntry(photos.shown.root, photos.shown.entries[0].rel))
          : null;
        photoOnlyGen.current = null;
        if (!opts?.keepHome) {
          setHome(false);
          cullingRef.current.closeStats();
        }
        setCmp(null);
        // The photo is gone or not in the listing (hidden, say): never show another in its place.
        if (photos && kept === null) setView(opts?.loupe && selectionForFiles(opened.entries, opened.root, photos.batch.files) ? "loupe" : "grid");
        else setView((v) => viewAfterOpen(v, { sameFolder, refresh: !!opts?.refresh }));
        if (opts?.refresh) {
          pendingRestore.current = { gen: opened.generation, pos: opts.keepPos ?? 0, kept: opts.kept };
          // Old indices point at other photos in the new listing: select nothing
          // (mark keys stay paused via fileOpBusy) until the position is restored.
          setSel(EMPTY);
        } else {
          pendingRestore.current = null;
          // Opening another folder abandons a pending restore: never leave marks paused.
          fileOpBusy.current = false;
          const picked = photos && selectionForFiles(opened.entries, opened.root, photos.batch.files);
          if (opened.review) {
            // 接着上次：选片结果和筛选读完后，停在第一张没看的 / Go on at the first photo not seen, once the filters are ready.
            pendingRestore.current = { gen: opened.generation, pos: 0, toUnseen: true };
            setSel(EMPTY);
          } else if (picked) {
            setSel(kept === null ? picked : { active: kept, anchor: kept, set: new Set([kept, ...picked.set]) });
            // 一种鸟的照片要能逐张看完，连拍先全部展开 / All of a species is meant to be seen: its bursts start expanded.
            setOpenedFiles({ gen: opened.generation, set: opened.species ? new Set(opened.entries.keys()) : picked.set });
          } else {
            setSelected(kept ?? (opened.entries.length > 0 ? 0 : null));
          }
          if (photos?.shown && kept !== null) {
            const from = { generation: photos.shown.generation, idx: 0 };
            const to = { generation: opened.generation, idx: kept };
            setSamePhoto({ from, to });
            photoWait.follow(from, to);
          }
          // A photo opens its folder without subfolders; how the folder itself opens stays as it was.
          if (!spansFolders(opened)) addRecent(opened.root, photos ? (recentRecursive(opened.root) ?? resolveRecursiveFor(opened.root)) : rec, opened.kind);
        }
        reviewOpened(opened);
        setFolder(opened);
        folderRef.current = opened;
        if (!opts?.refresh) {
          setFilter(NO_FILTER);
          setMetaFilter(EMPTY_META_FILTER);
          setMetaIndex(null);
          setDistancesLoadedGen(0);
          setMarksNotice(null);
        } else if (opts?.applySpDefaults) {
          setFilter(NO_FILTER);
        }
        const gen = opened.generation;
        if (heavyScanTimerRef.current !== null) {
          window.clearTimeout(heavyScanTimerRef.current);
          heavyScanTimerRef.current = null;
        }
        cullingRef.current.onFolderOpened(opened, {
          refresh: !!opts?.refresh,
          // The default filter could hide the very photo that was double-clicked.
          applyDefaults: photos ? false : opts?.applySpDefaults,
        });
        const startHeavyScans = () => {
          if (folderRef.current?.generation !== gen) return;
          // Known-fast drives: read capture times now. Slow or not-yet-known drives: cached ones only (no
          // re-sort while browsing); the rest are read in the background for next time.
          const slowDrive = !captureReadNow(diskPath);
          if (!slowDrive) capturesFullGenRef.current = gen;
          void captureTimes(gen, !slowDrive)
            .then((taken) => {
              setFolder((cur) => {
                if (cur?.generation === gen) setCaptures({ gen, taken });
                return cur;
              });
              if (slowDrive) void fillCaptureTimes(gen).catch(() => {});
            })
            .catch(() => {});
          const marksStart = performance.now();
          openMarks(gen)
            .then(async () => {
              setMarksReadyGen(gen);
              // Thumbnails served before the XMP rotations were known: ask again.
              const rotated = await refreshOriented(gen).catch(() => [] as number[]);
              if (rotated.length > 0) {
                bumpImageVersions(gen, rotated);
                setRotVersion((v) => v + 1);
              }
              if (benchMode.current) void report(`marks ${(performance.now() - marksStart).toFixed(0)} ms`);
            })
            .catch((e) => {
              if (folderRef.current?.generation !== gen) return;
              setMarksReadyGen(gen);
              setError(i18n.t("error.marksLoadFailed", { detail: errorText(e) }));
            });
        };
        // Always bind marks store to the new generation immediately before any user click.
        resetMarks(gen, kept === null ? undefined : { from: 0, to: kept });
        // On large folders, give the first screen of thumbnails a 120 ms head
        // start before opening hundreds/thousands of files for EXIF & XMP.
        if (!opts?.refresh && opened.entries.length > 100) {
          heavyScanTimerRef.current = window.setTimeout(() => {
            heavyScanTimerRef.current = null;
            startHeavyScans();
          }, 120);
        } else {
          startHeavyScans();
        }
        setTiming({ listMs: opened.listMs });
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            const gridMs = performance.now() - openStart.current;
            setTiming((t) => (t ? { ...t, gridMs } : t));
          }),
        );
        if (photos) {
          const where = kept === null ? "not listed" : `item ${kept + 1}`;
          void report(`folder of the photo: ${where} of ${opened.entries.length}, ${photos.batch.files.length} asked for, listed in ${opened.listMs.toFixed(0)} ms`);
        }
        return true;
      } catch (e) {
        if (seq !== openSeq.current) return false;
        setError(i18n.t("error.openFailed", { detail: errorText(e) }));
        return true;
      }
    },
    [setSelected],
  );

  const openAt = useCallback(
    (path: string) => {
      const rec = resolveRecursiveFor(path);
      setRecursive(rec);
      void load(path, rec);
    },
    [load],
  );

  /** Opens the Quick Collection or a saved Named Collection as a virtual cross-folder view. */
  const openCollectionById = useCallback(
    async (id: string, opts?: { refresh?: boolean; keepPos?: number }) => {
      const seq = ++openSeq.current;
      try {
        setError(null);
        setHome(false);
        cullingRef.current.closeStats();
        if (heavyScanTimerRef.current !== null) {
          window.clearTimeout(heavyScanTimerRef.current);
          heavyScanTimerRef.current = null;
        }
        await flushMarks();
        const paths = getCollectionPaths(id);
        const { opened, missing } = await openCollection(id, paths, false);
        if (seq !== openSeq.current) return;
        const gen = opened.generation;
        photoOnlyGen.current = null;
        folderRef.current = opened;
        resetMarks(gen);
        reviewOpened(opened);
        setFolder(opened);
        setCaptures(null);
        cullingRef.current.onCollectionOpened(gen, !!opts?.refresh);
        setMetaIndex(null);
        setDistancesLoadedGen(-1);
        if (opts?.refresh) {
          pendingRestore.current = { gen, pos: opts.keepPos ?? 0 };
        } else {
          setCmp(null);
          setZoom("fit");
          setFilter(NO_FILTER);
          setMetaFilter(EMPTY_META_FILTER);
          setSel(opened.entries.length > 0 ? single(0) : EMPTY);
          setView("grid");
        }
        if (missing > 0) {
          setFileOpNotice(t("collections.missingNotice", { count: missing }));
        }
        capturesFullGenRef.current = gen;
        void captureTimes(gen, true)
          .then((taken) => {
            setFolder((cur) => {
              if (cur?.generation === gen) setCaptures({ gen, taken });
              return cur;
            });
          })
          .catch(() => {});
        void openMarks(gen)
          .then(async () => {
            setMarksReadyGen(gen);
            const rotated = await refreshOriented(gen).catch(() => [] as number[]);
            if (rotated.length > 0) {
              bumpImageVersions(gen, rotated);
              setRotVersion((v) => v + 1);
            }
          })
          .catch((e) => {
            setMarksReadyGen(gen);
            setError(i18n.t("error.marksLoadFailed", { detail: errorText(e) }));
          });
      } catch (e) {
        if (seq !== openSeq.current) return;
        setError(i18n.t("error.openFailed", { detail: errorText(e) }));
      }
    },
    [t],
  );

  // Entry indices in the current folder that belong to the Quick Collection (for Grid bookmark badge).
  const inQuickCollection = useMemo(() => {
    const out = new Set<number>();
    if (!folder || collections.quick.length === 0) return out;
    const quickSet = new Set(collections.quick);
    folder.entries.forEach((e, i) => {
      if (quickSet.has(fullPathOfEntry(folder.root, e.rel))) out.add(i);
    });
    return out;
  }, [folder, collections.quick]);

  const recent = useRecent();
  const openRecent = useCallback(
    (r: Recent) => {
      // Back from the home page to the folder that is still open: keep position and selection.
      if (home && folder && r.path === folder.root) {
        setHome(false);
        return;
      }
      const rec = getSavedRecursive(r.path) ?? r.recursive;
      setRecursive(rec);
      void load(r.path, rec);
    },
    [load, home, folder],
  );

  const onFirstScreen = useCallback((count: number) => {
    firstScreen.current.count = count;
    setTiming((t) => (t ? { ...t, firstScreenCount: count } : t));
  }, []);

  const onThumbLoaded = useCallback((idx: number) => {
    const fs = firstScreen.current;
    if (fs.done || (fs.count > 0 && idx >= fs.count)) return;
    fs.seen.add(idx);
    if (fs.count > 0 && fs.seen.size >= fs.count) {
      fs.done = true;
      const ms = performance.now() - openStart.current;
      setTiming((t) => (t ? { ...t, firstScreenMs: ms } : t));
    }
  }, []);

  useEffect(() => {
    void initialFolder().then((init) => {
      if (init) {
        benchMode.current = init.bench;
        overrideSettingsForSession({
          ...(init.ui_size ? { uiSize: init.ui_size as UiSize } : {}),
          ...(init.theme ? { theme: init.theme as Theme } : {}),
        });
        // BV_PANELS: screenshot layouts for this run only (not saved).
        if (init.panels) {
          savePanels.current = false;
          if (init.panels === "focus") setLayout(toggleFocus);
          else setLayout((s) => ({ ...s, left: init.panels === "noright", right: init.panels === "noleft" }));
        }
        setRecursive(init.recursive);
        if (init.loupe) {
          setView("loupe");
          setZoom(init.loupe);
        }
        pendingCompare.current = init.compare;
        if (init.pano) cullingRef.current.requestPano(init.pano === "preview" ? "preview" : "open");
        void load(init.path, init.recursive);
      }
    });
  }, [load]);

  // Folders sent by SuperPicky or the system (launch arguments, macOS `open -a`, Dock drop).
  // SuperPicky sorts photos into star/species subfolders, so its folders include
  // subfolders unless the user saved another choice for that folder.
  const openRequested = useRef<(req: OpenRequest) => void>(() => {});
  const openQueue = useRef(new OpenQueue());
  const [openWaiting, setOpenWaiting] = useState(false);
  const openBusy = useRef<() => boolean>(() => false);
  const runOpenRequest = (req: OpenRequest) => {
    openBatch.current = null;
    if (req.files.length > 0) {
      void openPhotos(req);
      return;
    }
    const rec = getSavedRecursive(req.path) ?? (req.superpicky ? true : resolveRecursiveFor(req.path));
    setRecursive(rec);
    void load(req.path, rec);
  };
  const runOpenRequestRef = useRef(runOpenRequest);
  runOpenRequestRef.current = runOpenRequest;
  openRequested.current = (req) => {
    if (openQueue.current.submit(req, openBusy.current(), runOpenRequest) === "ran") return;
    setOpenWaiting(true);
    setFileOpNotice(t("open.queued", { name: baseName(req.files[0] ?? req.path) }));
  };
  useEffect(() => {
    if (!openWaiting) return;
    const id = window.setInterval(() => {
      const waiting = openQueue.current.drain(openBusy.current(), (req) => {
        setFileOpNotice(null);
        runOpenRequestRef.current(req);
      });
      if (!waiting) setOpenWaiting(false);
    }, 150);
    return () => window.clearInterval(id);
  }, [openWaiting]);

  /** Leaves whatever page or mode is showing for the single view of a double-clicked photo. */
  const showSinglePhoto = () => {
    setHome(false);
    cullingRef.current.closeStats();
    setHelpOpen(false);
    setCtxMenu(null);
    setCmp(null);
    setSlideshow(false);
    setZoom("fit");
    setView((v) => viewAfterOpen(v, { sameFolder: false, refresh: false, photo: true }));
  };

  /**
   * 双击的照片：先单独显示第一张，再在后台列出它所在的文件夹并接上。
   * Double-clicked photos: shows the first one by itself, then lists its folder in the
   * background and swaps the listing in under it.
   */
  const openPhotos = async (req: OpenRequest) => {
    const start = performance.now();
    const batch: FilesAdded = { path: req.path, files: [...req.files] };
    openBatch.current = batch;
    pendingSelectPath.current = null;
    const reportShown = (generation: number, idx: number, how: string) =>
      photoWait.report(generation, idx, how, (text) => void report(text), start);

    // Its folder is already open and shows it: just go there.
    const picked =
      folder && folder.root === req.path && photoOnlyGen.current !== folder.generation
        ? selectionForFiles(folder.entries, folder.root, batch.files)
        : null;
    if (folder && picked?.active != null && picked.active === indexForFile(folder.entries, folder.root, batch.files[0]) && baseItems.includes(picked.active)) {
      openSeq.current++; // whatever else was being opened is no longer wanted
      setError(null);
      setOpenedFiles({ gen: folder.generation, set: picked.set });
      setSel(picked);
      showSinglePhoto();
      void reportShown(folder.generation, picked.active, "folder open");
      return;
    }

    const seq = ++openSeq.current;
    let shown: Opened;
    try {
      shown = await openPhoto(batch.files[0], thumbDiskCacheFor(req.path));
    } catch (e) {
      if (seq !== openSeq.current) return;
      const code = String(e);
      const name = baseName(batch.files[0]);
      const rec = resolveRecursiveFor(req.path);
      setRecursive(rec);
      // The rest of the folder is still worth showing; if that is gone too, only the message remains.
      if (!(await load(req.path, rec, { photos: { batch, shown: null } }))) return;
      setError(
        code === "fileMissing"
          ? i18n.t("open.missing", { name })
          : code === "fileUnsupported"
            ? i18n.t("open.unsupported", { name })
            : i18n.t("open.failed", { name, detail: errorText(e) }),
      );
      return;
    }
    if (seq !== openSeq.current) return;
    const gen = shown.generation;
    if (heavyScanTimerRef.current !== null) {
      window.clearTimeout(heavyScanTimerRef.current);
      heavyScanTimerRef.current = null;
    }
    photoOnlyGen.current = gen;
    folderRef.current = shown;
    setError(null);
    setRecursive(false);
    setFilter(NO_FILTER);
    setMetaFilter(EMPTY_META_FILTER);
    setMetaIndex(null);
    setMarksNotice(null);
    setOpenedFiles(null);
    showSinglePhoto();
    setSel(single(0));
    reviewOpened(shown);
    setFolder(shown);
    resetMarks(gen);
    cullingRef.current.onCollectionOpened(gen, false);
    void openMarks(gen)
      .then(async () => {
        const rotated = await refreshOriented(gen);
        if (rotated.length > 0) {
          bumpImageVersions(gen, rotated);
          setRotVersion((v) => v + 1);
        }
      })
      .catch(() => {}); // read again with the whole folder
    // Read the folder only once the photo is up: on a slow drive the two would compete.
    if (!shown.entries[0]?.isVideo) await reportShown(gen, 0, "opened");
    if (seq !== openSeq.current) return;
    await flushMarks();
    if (seq !== openSeq.current) return;
    await load(req.path, false, { keepHome: true, photos: { batch, shown } });
  };

  /** More photos of the batch just opened: add them to the selection. */
  const addPhotos = useRef<(added: FilesAdded) => void>(() => {});
  addPhotos.current = (added) => {
    if (openQueue.current.add(added)) return;
    const batch = openBatch.current;
    if (!batch || batch.path !== added.path) return;
    batch.files.push(...added.files);
    // While the folder is still being read, `load` picks them up from the batch.
    if (!folder || folder.root !== added.path || photoOnlyGen.current === folder.generation) return;
    const more = selectionForFiles(folder.entries, folder.root, added.files);
    if (!more) return;
    setOpenedFiles((cur) => ({ gen: folder.generation, set: new Set([...(cur?.gen === folder.generation ? cur.set : []), ...more.set]) }));
    setSel((s) => (s.active === null ? more : { ...s, set: new Set([...s.set, ...more.set]) }));
  };
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    const stopAdded = listenSafe<FilesAdded>(OPEN_FILES_ADDED, ({ payload }) => addPhotos.current(payload));
    // Listen first, then collect the request kept from before start-up: none is lost.
    void listen<OpenRequest>(OPEN_FOLDER_REQUEST, (e) => openRequested.current(e.payload)).then(async (un) => {
      if (disposed) {
        un();
        return;
      }
      unlisten = un;
      const req = await launchRequest();
      if (req && !disposed) openRequested.current(req);
    });
    return () => {
      disposed = true;
      stopAdded();
      unlisten?.();
    };
  }, []);

  // BV_BENCH=1: once the first screen is filled, run the scroll test and
  // print everything to the terminal.
  const ranBench = useRef(false);
  useEffect(() => {
    if (!benchMode.current || ranBench.current || !folder || timing?.firstScreenMs === undefined) return;
    ranBench.current = true;
    const tm = timing;
    void (async () => {
      await report(
        `open ${folder.root} (${folder.entries.length} files): list ${tm.listMs.toFixed(1)} ms, grid ${tm.gridMs?.toFixed(0)} ms, ` +
          `first screen (${tm.firstScreenCount}) ${tm.firstScreenMs?.toFixed(0)} ms`,
      );
      await new Promise((r) => setTimeout(r, 500));
      const el = scrollRef.current!;
      for (const speed of [3000, 12000]) {
        const b = await autoScroll(el, speed);
        const s = await thumbStats();
        await report(
          `scroll ${speed} px/s: ${b.fps.toFixed(1)} fps over ${b.seconds.toFixed(1)} s, p50 ${b.p50.toFixed(1)} / ` +
            `p95 ${b.p95.toFixed(1)} / p99 ${b.p99.toFixed(1)} / max ${b.max.toFixed(1)} ms, janky ${b.janky}/${b.frames}; ` +
            `thumbs ${s.generated} (${(s.genMsTotal / Math.max(1, s.generated)).toFixed(1)} ms avg), ` +
            `cancelled ${s.cancelled}, failed ${s.failed}, hits ${s.cacheHits}, ${s.cacheMb.toFixed(0)} MB`,
        );
      }
      // Single-image view: flip through 30 frames, first as fast as each
      // one appears (no prefetch benefit), then at a culling pace.
      const list = folder.entries.map((_, i) => i).slice(0, 61);
      const show = (idx: number) =>
        new Promise<void>((resolve) => {
          shownWaiter.current = { idx, resolve };
          setSelected(idx);
        });
      setView("loupe");
      await show(list[0]);
      for (const [label, pause] of [["rapid", 0], ["paced 300 ms", 300]] as const) {
        const ms: number[] = [];
        const from = label === "rapid" ? 1 : 31;
        for (let k = from; k < Math.min(list.length, from + 30); k++) {
          if (pause) await new Promise((r) => setTimeout(r, pause));
          const t0 = performance.now();
          await show(list[k]);
          ms.push(performance.now() - t0);
        }
        ms.sort((a, b) => a - b);
        const q = (f: number) => ms[Math.min(ms.length - 1, Math.floor(f * ms.length))]?.toFixed(0);
        await report(`loupe ${label}: ${ms.length} frames, p50 ${q(0.5)} / p95 ${q(0.95)} / max ${q(1)} ms`);
      }
      await report("bench done");
    })();
  }, [folder, timing]);

  const pick = useCallback(async () => {
    const dir = await open({ directory: true, multiple: false });
    if (typeof dir === "string") openAt(dir);
  }, [openAt]);

  const runBench = async () => {
    const el = scrollRef.current;
    if (!el) return;
    setBench("running");
    setBench(await autoScroll(el, 3000));
  };

  const onRecursive = (rec: boolean) => {
    setRecursive(rec);
    if (folder) {
      setSavedRecursive(folder.root, rec);
      void load(folder.root, rec);
    }
  };

  const timeKeys = useMemo(
    () => (folder ? buildTimeKeys(folder.entries, captures?.gen === folder.generation ? captures.taken : undefined) : undefined),
    [folder, captures],
  );
  // 通过普通筛选（媒体、未看、星级、旗标、色标、元数据筛选）的候选索引，
  // 供选片结果栏的鸟种下拉计数与最终网格列表共用，保证数字与结果一致。
  // Indices passing the app-level filters (media, unseen, rating, flag, labels, metadata),
  // shared by the culling species dropdown counts and final list.
  const preCullingItems = useMemo(() => {
    if (!folder) return [];
    const all = folder.entries.map((_, i) => i);
    const hasFilter = isFiltering(filter);
    const useMeta = isMetaFilterActive(metaFilter);
    if (!hasFilter && !useMeta) return all;
    const activeMetaList = metaIndex && metaIndex.gen === folder.generation ? metaIndex.items : null;
    const isEn = i18n.language === "en";
    return all.filter((i) => {
      const e = folder.entries[i];
      if (useMeta && !matchesMetaFilter(metaFilter, e, activeMetaList?.[i] ?? null, sp ? recordOrOriginal(sp.records, originalsOf(folder.entries), i) : null, isEn)) {
        return false;
      }
      if (!matchesMedia(e, filter.media)) return false;
      if (filter.unseen && (e.isVideo || isIn(hideSeen, folder, i))) return false;
      if (isRatingFiltering(filter) || filter.flag !== "all" || filter.labels.length > 0) {
        const m = getMark(i);
        if (!matchesRating(m.rating, filter)) return false;
        if (filter.flag === "pick" && m.flag !== "pick") return false;
        if (filter.flag === "reject" && m.flag !== "reject") return false;
        if (filter.flag === "unflagged" && (e.isVideo || m.flag !== null)) return false;
        if (filter.labels.length > 0 && (!m.label || !filter.labels.includes(m.label))) return false;
      }
      return true;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- marksVersion invalidates getMark
  }, [folder, filter, hideSeen, sp, metaFilter, metaIndex, marksVersion, i18n.language]);

  // The filtered & sorted view: indices into folder.entries.
  const baseItems = useMemo(() => {
    if (!folder) return [];
    const originals = originalsOf(folder.entries);
    if (!culling.filterActive && sortOrder === "name") return placeEdited(preCullingItems, (i) => i, originals);
    const filtered = culling.filterActive
      ? preCullingItems.filter((i) => culling.matches(i))
      : [...preCullingItems];
    const byCulling = culling.compare;
    if (byCulling) {
      filtered.sort((a, b) => byCulling(a, b) || compareEntryIndices(folder.entries, a, b, sortOrder, timeKeys));
    } else if (sortOrder !== "name") {
      filtered.sort((a, b) => compareEntryIndices(folder.entries, a, b, sortOrder, timeKeys));
    }
    return placeEdited(filtered, (i) => i, originals);
  }, [folder, preCullingItems, sortOrder, timeKeys, culling.filterActive, culling.matches, culling.compare]);

  const spSpecies = useMemo(
    () => culling.speciesFor(preCullingItems),
    [culling.speciesFor, preCullingItems],
  );

  // Collapse all when switching folders; a refresh of the same one keeps them expanded.
  const folderGen = folder?.generation ?? -1;
  const folderRoot = folder?.root;
  useEffect(() => {
    setExpandedFiles(new Set());
  }, [folderRoot]);

  // When burst stacking is enabled on a slow drive where EXIF capture times were only
  // partially cached, read subsecond timestamps on demand once per folder generation.
  useEffect(() => {
    if (!folder || !settings.burstStackEnabled) return;
    const gen = folder.generation;
    if (capturesFullGenRef.current === gen) return;
    capturesFullGenRef.current = gen;
    let live = true;
    setCapturesReading(true);
    void captureTimes(gen, true)
      .then((taken) => {
        if (!live) return;
        setFolder((cur) => {
          if (cur?.generation === gen) setCaptures({ gen, taken });
          return cur;
        });
      })
      .catch(() => {})
      .finally(() => {
        if (live) setCapturesReading(false);
      });
    return () => {
      live = false;
    };
  }, [folder, settings.burstStackEnabled]);

  // Burst stacks. Photos SuperPicky has culled stack exactly as SuperPicky grouped them
  // (`batch` + `burst_id` from report.db), so the grid matches what the engine rated and
  // moved as one group; other photos use Birdsville's own detection from EXIF millisecond
  // timestamps (works across subfolders).
  const burstStacks = useMemo<BurstStack[]>(() => {
    if (!folder || !settings.burstStackEnabled) return [];
    const activeTaken = captures?.gen === folder.generation ? captures.taken : null;
    const burstEntries = folder.entries.map((e) => ({ rel: e.rel, kind: e.isVideo ? "video" : "image" }));
    const burstMark = (idx: number) => {
      const m = getMark(idx);
      const r = sp?.records[idx];
      const sharpness = r ? (r.adjSharpness ?? r.headSharp ?? null) : null;
      return {
        rating: m.rating,
        pick: m.flag === "pick" ? 1 : m.flag === "reject" ? -1 : 0,
        sharpness,
      };
    };
    const spStacks = culling.groupBursts(baseItems, burstEntries, burstMark, activeTaken, settings.burstFps);
    if (!activeTaken) return spStacks;
    // 修后的版本和原片拍摄时间相同，但不是连拍里的一张。
    // An edited version has its original's capture time, but is not a frame of the burst.
    const originals = originalsOf(folder.entries);
    const others = baseItems.filter((i) => !sp?.records[i] && originals[i] < 0);
    return [
      ...spStacks,
      ...detectBurstStacks(others, burstEntries, activeTaken, burstMark, {
        fps: settings.burstFps,
        minCount: settings.burstMinCount,
      }),
    ];
    // eslint-disable-next-line react-hooks/exhaustive-deps -- marksVersion invalidates getMark
  }, [folder, settings.burstStackEnabled, settings.burstFps, settings.burstMinCount, captures, baseItems, marksVersion, sp, culling.groupBursts]);

  const { culled: culledCount, others: otherCount } = useMemo(
    () =>
      countBurstControlItems(
        baseItems,
        (i) => !!sp?.records[i],
        (i) => !!folder && (folder.entries[i].isVideo || originalsOf(folder.entries)[i] >= 0),
      ),
    [baseItems, sp, folder],
  );

  const stackByMember = useMemo(() => {
    const map = new Map<number, BurstStack>();
    for (const st of burstStacks) {
      for (const m of st.members) map.set(m, st);
    }
    return map;
  }, [burstStacks]);

  const openedStacks = useMemo(
    () => (openedFiles && openedFiles.gen === folder?.generation ? burstStacks.filter((st) => st.members.some((m) => openedFiles.set.has(m))) : []),
    [openedFiles, folder, burstStacks],
  );
  const relsOf = useCallback(
    (stacks: readonly BurstStack[]) => stacks.flatMap((st) => st.members.map((m) => folder?.entries[m]?.rel ?? "")),
    [folder],
  );
  // `openedFiles` ends with its listing: a refresh must not collapse the bursts it opened.
  useEffect(() => {
    if (openedStacks.length > 0) setExpandedFiles((prev) => new Set([...prev, ...relsOf(openedStacks)]));
  }, [openedStacks, relsOf]);
  const expandedStacks = useMemo(() => {
    const toggled = burstStacks.filter((st) => relsOf([st]).some((rel) => expandedFiles.has(rel)));
    return new Set([...toggled, ...openedStacks].map((st) => st.id));
  }, [burstStacks, relsOf, expandedFiles, openedStacks]);

  const stackedTiles = useMemo(
    () =>
      folder && settings.burstStackEnabled && burstStacks.length > 0
        ? placeEdited(
            buildStackedTiles(baseItems, burstStacks, expandedStacks, culling.compare),
            (tile) => tile.index,
            originalsOf(folder.entries),
            (original) => stackByMember.get(original)?.coverIndex,
          )
        : null,
    [folder, settings.burstStackEnabled, burstStacks, baseItems, expandedStacks, culling.compare, stackByMember],
  );

  const items = useMemo(
    () => (stackedTiles ? stackedTiles.map((t) => t.index) : baseItems),
    [stackedTiles, baseItems],
  );

  const stackedPhotoCount = useMemo(
    () => burstStacks.reduce((sum, st) => sum + st.members.length, 0),
    [burstStacks],
  );

  const selectStackAll = useCallback((st: BurstStack) => {
    setExpandedFiles((prev) => new Set([...prev, ...relsOf([st])]));
    setSel({ active: st.coverIndex, anchor: stackDisplayOrder(st, culling.compare)[0] ?? st.coverIndex, set: new Set(st.members) });
  }, [culling.compare, relsOf]);

  const toggleStack = useCallback(
    (stackId: string) => {
      const st = burstStacks.find((s) => s.id === stackId);
      const willExpand = !expandedStacks.has(stackId);
      setExpandedFiles(new Set(relsOf(burstStacks.filter((s) => (s.id === stackId ? willExpand : expandedStacks.has(s.id))))));
      setOpenedFiles(null); // the set above holds their stacks; from here on they are toggled like any other
      if (st) {
        if (willExpand && view === "loupe") {
          // 单图里只看得到一张：左右键限在这一组，但不选中它们。
          // Only one photo is in view here: limit ←/→ to the group without selecting it.
          setSel((s) => openInLoupe(EMPTY, s.active !== null && st.members.includes(s.active) ? s.active : st.coverIndex, st.members));
        } else if (willExpand) {
          // Expanding a burst stack selects all its frames by default so the user
          // can immediately see the exact group span, press C to compare, or batch-mark.
          setSel({ active: st.coverIndex, anchor: stackDisplayOrder(st, culling.compare)[0] ?? st.coverIndex, set: new Set(st.members) });
        } else {
          setSel(single(st.coverIndex));
        }
      }
    },
    [burstStacks, expandedStacks, culling.compare, relsOf, view],
  );

  const expandAllStacks = useCallback(() => {
    setExpandedFiles(new Set(relsOf(burstStacks)));
  }, [burstStacks, relsOf]);

  const collapseAllStacks = useCallback(() => {
    setOpenedFiles(null);
    setExpandedFiles(new Set());
  }, []);

  /** 打开单图（见 `openInLoupe`）/ Opens the single view on `idx` (see `openInLoupe`). */
  const openLoupe = useCallback(
    (idx: number) => {
      const st = stackByMember.get(idx);
      setSel((s) => openInLoupe(s, idx, st && expandedStacks.has(st.id) ? st.members : undefined));
      setView("loupe");
    },
    [stackByMember, expandedStacks],
  );

  // Lazy-build the per-folder EXIF/XMP filter index when the Metadata Filter bar opens.
  useEffect(() => {
    if (!folder || (!metaFilterOpen && !isMetaFilterActive(metaFilter))) return;
    const gen = folder.generation;
    if (metaIndex && metaIndex.gen === gen) return;
    let live = true;
    setMetaIndexLoading(true);
    void folderFilterIndex(gen, folder.entries.length)
      .then((res) => {
        if (live) {
          setMetaIndex({ gen, items: res });
          setMetaIndexLoading(false);
        }
      })
      .catch(() => {
        if (live) setMetaIndexLoading(false);
      });
    return () => {
      live = false;
    };
  }, [folder, metaFilterOpen, metaFilter, metaIndex]);

  const handleLoadFocusDistances = useCallback(async () => {
    if (!folder || loadingDistances) return;
    const gen = folder.generation;
    setLoadingDistances(true);
    try {
      const dists = await folderFillFocusDistances(gen, folder.entries.length);
      setMetaIndex((cur) => {
        if (!cur || cur.gen !== gen) return cur;
        return {
          gen,
          items: cur.items.map((it, idx) =>
            dists[idx] != null ? { ...it, focusDistanceM: dists[idx] } : it,
          ),
        };
      });
      setDistancesLoadedGen(gen);
    } catch (e) {
      setFileOpNotice(errorText(e));
    } finally {
      setLoadingDistances(false);
    }
  }, [folder, loadingDistances, t]);

  const counts = useMemo<Counts>(() => {
    const c = { rated: 0, picks: 0, rejects: 0 };
    if (!folder) return c;
    for (let i = 0; i < folder.entries.length; i++) {
      const m = getMark(i);
      if (m.rating > 0) c.rated++;
      if (m.flag === "pick") c.picks++;
      if (m.flag === "reject") c.rejects++;
    }
    return c;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- marksVersion invalidates getMark
  }, [folder, marksVersion]);

  const selectedPos = useMemo(() => (selected === null ? -1 : items.indexOf(selected)), [items, selected]);
  /** 左右键能走到的照片；单图里可能只是一组连拍或选中的几张 / What ←/→ reach: in the single view maybe just a burst or the selection. */
  const reachItems = useMemo(() => (view === "loupe" ? (loupeItems(sel, items) as number[]) : items), [view, sel, items]);
  const reachPos = useMemo(() => (selected === null ? -1 : reachItems.indexOf(selected)), [reachItems, selected]);

  /** 当前照片是收起的连拍封面时，那一组 / The burst whose collapsed cover `idx` is, if any. */
  const collapsedStack = useCallback(
    (idx: number) => {
      const st = stackByMember.get(idx);
      return st && st.coverIndex === idx && !expandedStacks.has(st.id) ? st : undefined;
    },
    [stackByMember, expandedStacks],
  );

  /** 单图里代替「第 x / y 张」的说明 / What the single view says instead of "x of y". */
  const loupePosition = useMemo(() => {
    const tile = selectedPos >= 0 ? stackedTiles?.[selectedPos] : undefined;
    const st = tile?.stack;
    const inBurst = st && tile.expanded ? t("burstStack.position", { pos: tile.stackPos + 1, total: st.members.length }) : undefined;
    if (reachItems !== items && !(st && reachItems.every((i) => st.members.includes(i)))) {
      const picked = t("status.selectedPosition", { pos: reachPos + 1, total: reachItems.length });
      return inBurst ? `${picked} · ${inBurst}` : picked;
    }
    if (inBurst) return inBurst;
    if (!st) return undefined;
    return `${t("status.position", { pos: selectedPos + 1, total: items.length })} · ${t("burstStack.collapsedPosition", { total: st.members.length })}`;
  }, [stackedTiles, selectedPos, reachItems, reachPos, items, t]);

  /** `removed` 删除或移走后的选中，按文件记下来 / What to select once `removed` are gone, by file. */
  const keptWithout = useCallback(
    (removed: readonly number[]): KeptSelection | undefined => {
      if (!folder) return undefined;
      const st = selected === null ? undefined : collapsedStack(selected);
      const next = selectionAfterRemoval(sel, new Set(removed), items, reachItems, st && stackDisplayOrder(st, culling.compare));
      return keepSelection(next, folder.entries);
    },
    [folder, sel, selected, items, reachItems, collapsedStack, culling.compare],
  );

  /** 问是否移入废纸篓。单图和对比里只删当前这张（见 `markTargets`）/ Asks before trashing; in the single view just the current photo (see `markTargets`). */
  const askTrash = useCallback(() => {
    const indices = markTargets(sel, view);
    if (!folder || indices.length === 0) return;
    // 对比里看到的就是这一张，不涉及堆叠 / Compare shows the photo itself, never a stack.
    const stacks = view === "compare" ? [] : indices.flatMap((i) => collapsedStack(i) ?? []);
    setFileOpDialog({
      kind: "trash",
      indices,
      stacks: stacks.length,
      whole: [...new Set([...indices, ...stacks.flatMap((st) => st.members)])],
    });
  }, [sel, view, folder, collapsedStack]);

  const handleToggleQuickForSelection = useCallback(
    (explicitIndices?: number[]) => {
      if (!folder) return;
      const idxs = explicitIndices ?? (view === "grid" ? targets(sel) : selected !== null ? [selected] : []);
      const paths = idxs
        .map((i) => folder.entries[i])
        .filter((e): e is NonNullable<typeof e> => Boolean(e))
        .map((e) => fullPathOfEntry(folder.root, e.rel));
      if (paths.length === 0) return;
      const { added, removed } = toggleQuickCollection(paths);
      if (added > 0) {
        setFileOpNotice(t("collections.addedQuick", { count: added }));
      } else if (removed > 0) {
        setFileOpNotice(t("collections.removedQuick", { count: removed }));
        if (activeCollectionId === QUICK_COLLECTION_ID) {
          void openCollectionById(QUICK_COLLECTION_ID, { refresh: true, keepPos: Math.max(0, selectedPos) });
        }
      }
    },
    [folder, view, sel, selected, activeCollectionId, openCollectionById, selectedPos, t],
  );

  // After a refresh reload, restore selection by position inside the filtered `items` list once marks are loaded.
  useEffect(() => {
    const req = pendingRestore.current;
    if (!req || !folder || folder.generation !== req.gen || marksReadyGen !== req.gen) return;
    // A SuperPicky or Aesthetics filter shapes `items` too: wait for its results.
    if (!cullingRef.current.filterReady(req.gen)) return;
    pendingRestore.current = null;
    if (req.toUnseen) {
      const next = firstUnseen(folder, items);
      setSel(next === null ? EMPTY : single(next));
      return;
    }
    const coverOf = (i: number) => stackByMember.get(i)?.coverIndex;
    setSel(req.kept ? restoreKept(req.kept, folder.entries, items, req.pos, coverOf) : restorePos(items, req.pos));
    fileOpBusy.current = false;
  }, [folder, items, stackByMember, marksReadyGen, culling.filterReady]);

  // Select a freshly stitched file once the refreshed listing (and the selection restore) is done.
  useEffect(() => {
    const path = pendingSelectPath.current;
    if (!path || !folder || pendingRestore.current) return;
    const norm = (v: string) => v.replace(/\\/g, "/");
    const idx = folder.entries.findIndex((_, i) => norm(entryPath(folder, i) ?? "") === norm(path));
    if (idx < 0) return;
    pendingSelectPath.current = null;
    if (items.includes(idx)) setSel(single(idx));
  }, [folder, items, marksReadyGen]);

  // The filter hid some selected photos: drop them (keeps the object when nothing changed).
  // 对比时不清理：比的可能是收起的连拍里的照片，本来就不在列表里；换掉当前照片会让下一次标记打错照片。
  // Not in compare: its photos may be inside a collapsed burst, so never in `items`, and replacing
  // the current one would put the next mark on the wrong photo. Leaving compare catches up.
  const comparing = view === "compare";
  const lastItems = useRef<{ gen: number; items: readonly number[] }>({ gen: -1, items: [] });
  useEffect(() => {
    if (comparing) return;
    const prev = lastItems.current.gen === folderGen ? lastItems.current.items : [];
    lastItems.current = { gen: folderGen, items };
    if (pendingRestore.current) return;
    setSel((s) => prune(s, items, prev, (i) => stackByMember.get(i)?.coverIndex));
  }, [items, folderGen, stackByMember, comparing]);

  /** Grid and filmstrip clicks: ⌘ toggles, Shift selects a range. */
  const onPick = useCallback(
    (idx: number, m: PickMods) =>
      setSel((s) => {
        if (!m.meta && !m.shift) return view === "loupe" ? moveInLoupe(s, idx) : single(idx);
        const next = m.meta ? toggle(s, idx, items) : range(s, idx, items);
        return view === "loupe" ? { ...pickedInLoupe(next), scope: s.scope } : { ...next, inLoupe: false };
      }),
    [items, view],
  );
  /** 旗标、星级、色标作用的照片（不含视频）/ What a flag, star or colour applies to, videos left out. */
  const toMark = useMemo(
    () => (folder ? markTargets(sel, view).filter((i) => !folder.entries[i]?.isVideo) : []),
    [folder, sel, view],
  );
  /** 单图里一次标了多张时说明张数：画面上只看得到一张 / Only one photo is in view, so say how many were marked. */
  const announceMarks = useCallback(() => {
    if (view === "loupe" && toMark.length > 1) setFileOpNotice(t("marks.markedCount", { count: toMark.length }));
  }, [view, toMark, t]);
  /** Right click: inside the selection keep it, outside select just that photo, then open menu. */
  const onContext = useCallback((idx: number, x: number, y: number) => {
    setSel((s) => (view === "loupe" && !s.set.has(idx) ? moveInLoupe(s, idx) : contextPick(s, idx)));
    setCtxMenu({ x, y });
  }, [view]);

  /** Pauses mark keys while files change; a refresh keeps them paused until the selection is restored. */
  const whileBusy = async <T,>(run: () => Promise<T>): Promise<T> => {
    fileOpBusy.current = true;
    try {
      return await run();
    } finally {
      if (!pendingRestore.current) fileOpBusy.current = false;
    }
  };
  /** Shows why and returns true when a running job uses any of these photos. */
  const refuseIfLocked = useCallback((paths: (string | null)[]): boolean => {
    const message = photosLockedMessage(paths.filter((p): p is string => p !== null));
    if (message === null) return false;
    setFileOpDialog(null);
    setFileOpNotice(message);
    return true;
  }, []);

  const pathsOf = (indices: number[]): string[] =>
    folder ? indices.map((i) => entryPath(folder, i)).filter((p): p is string => p !== null) : [];
  const openVideoExternal = useCallback(
    (idx: number) => {
      const fullPath = folder && entryPath(folder, idx);
      if (!fullPath) return;
      void openDefault(fullPath).catch((e) => setError(i18n.t("error.openExternalFailed", { detail: errorText(e) })));
    },
    [folder],
  );

  const handleRotate = useCallback(
    async (deltaCw: 1 | -1, indicesOverride?: number[]) => {
      if (!folder) return;
      if (marksLocked) {
        notifyMarksLocked();
        return;
      }
      const rawIdxs = indicesOverride ?? (view === "grid" ? targets(sel) : selected !== null ? [selected] : []);
      const idxs = rawIdxs.filter((i) => !folder.entries[i]?.isVideo);
      if (idxs.length === 0 || refuseIfLocked(idxs.map((i) => entryPath(folder, i)))) return;
      try {
        await rotateEntries(folder.generation, idxs, deltaCw);
        bumpImageVersions(folder.generation, idxs);
        invalidateFocus(folder.generation, idxs);
        setRotVersion((v) => v + 1);
      } catch (e) {
        setError(i18n.t("error.rotateFailed", { detail: errorText(e) }));
      }
    },
    [folder, view, sel, selected, marksLocked, notifyMarksLocked],
  );

  const bundleArgs = useCallback(
    (indices: number[]): [number, string[]][] => {
      if (!folder) return [];
      return indices
        .filter((i) => folder.entries[i])
        .map((i) => [i, folder.entries[i].sidecars]);
    },
    [folder],
  );

  const runMoveOrCopy = useCallback(
    async (mode: "move" | "copy", indices: number[], dest: string, policy: ConflictPolicy) => {
      if (!folder || indices.length === 0) return;
      if (mode === "move" && refuseIfLocked(indices.map((i) => entryPath(folder, i)))) return;
      setFileOpDialog(null);
      setFileOpNotice(null);
      const keepPos = Math.max(0, selectedPos);
      fileOpBusy.current = true;
      beginFileOp(mode);
      try {
        await flushMarks();
        const itemsArg = bundleArgs(indices);
        const rep =
          mode === "move"
            ? await photosMove(folder.generation, itemsArg, dest, policy)
            : await photosCopy(folder.generation, itemsArg, dest, policy);
        finishFileOp();
        if (mode === "move" && rep.succeeded.length > 0) {
          // Photos that left their culling batch: their results do not move along, so drop
          // the records (the engine keeps those whose file is still there).
          const culled = indices
            .filter((i) => cullingRef.current.records?.records[i])
            .map((i) => entryPath(folder, i))
            .filter((p): p is string => p !== null);
          await cullingRef.current.onPhotosRemoved(culled, dest);
        }
        if (rep.failed.length > 0) {
          setSendError(rep.failed.map(([f, e]) => `${f}: ${e}`).join("; "));
        } else if (rep.succeeded.length > 0) {
          setFileOpNotice(
            mode === "move"
              ? t("fileops.movedNotice", { count: rep.succeeded.length })
              : t("fileops.copiedNotice", { count: rep.succeeded.length }),
          );
        }
        setTreeVersion((v) => v + 1);
        const destInside = insideFolder(dest, folder, recursive);
        if ((mode === "move" || destInside) && rep.succeeded.length > 0) {
          await load(folder.root, recursive, { refresh: true, keepPos, kept: keptWithout(mode === "move" ? indices : []) });
        }
      } catch (e) {
        setSendError(errorText(e));
      } finally {
        endFileOp();
        // A refresh keeps marks paused until the selection is restored.
        if (!pendingRestore.current) fileOpBusy.current = false;
      }
    },
    [folder, selectedPos, bundleArgs, load, recursive, t, keptWithout],
  );

  const runTrashPhotos = useCallback(
    async (indices: number[]) => {
      if (!folder || indices.length === 0) return;
      if (refuseIfLocked(indices.map((i) => entryPath(folder, i)))) return;
      setFileOpDialog(null);
      setFileOpNotice(null);
      const keepPos = Math.max(0, selectedPos);
      fileOpBusy.current = true;
      beginFileOp("delete");
      try {
        await flushMarks();
        const spPaths = indices
          .filter((i) => !folder.entries[i]?.isVideo && cullingRef.current.records?.records[i])
          .map((i) => entryPath(folder, i))
          .filter((p): p is string => p !== null);
        const rep = await photosTrash(folder.generation, bundleArgs(indices));
        finishFileOp();
        setTreeVersion((v) => v + 1);
        if (rep.trashed.length > 0) {
          setFileOpNotice(t("fileops.trashedNotice", { count: rep.trashed.length }));
          await cullingRef.current.onPhotosRemoved(spPaths);
          await load(folder.root, recursive, { refresh: true, keepPos, kept: keptWithout(indices) });
        }
        if (rep.needPermanent.length > 0) {
          setFileOpDialog({ kind: "perm", failures: rep.needPermanent });
        }
      } catch (e) {
        setSendError(errorText(e));
      } finally {
        endFileOp();
        // A refresh keeps marks paused until the selection is restored.
        if (!pendingRestore.current) fileOpBusy.current = false;
      }
    },
    [folder, selectedPos, bundleArgs, load, recursive, t, keptWithout],
  );

  const runPermDeletePaths = useCallback(
    async (paths: string[]) => {
      if (!folder || paths.length === 0) return;
      if (refuseIfLocked(paths)) return;
      setFileOpDialog(null);
      const keepPos = Math.max(0, selectedPos);
      fileOpBusy.current = true;
      beginFileOp("delete");
      try {
        await flushMarks();
        const rep = await pathsDeletePermanently(paths);
        finishFileOp();
        if (rep.failed.length > 0) {
          setSendError(rep.failed.map(([f, e]) => `${f}: ${e}`).join("; "));
        } else if (rep.succeeded.length > 0) {
          setFileOpNotice(t("fileops.permDeletedNotice", { count: rep.succeeded.length }));
        }
        setTreeVersion((v) => v + 1);
        if (rep.succeeded.length > 0) {
          await cullingRef.current.onPhotosRemoved(rep.succeeded);
          const gone = new Set(rep.succeeded);
          const removed = folder.entries.flatMap((_, i) => (gone.has(entryPath(folder, i) ?? "") ? [i] : []));
          await load(folder.root, recursive, { refresh: true, keepPos, kept: keptWithout(removed) });
        }
      } catch (e) {
        setSendError(errorText(e));
      } finally {
        endFileOp();
        // A refresh keeps marks paused until the selection is restored.
        if (!pendingRestore.current) fileOpBusy.current = false;
      }
    },
    [folder, selectedPos, load, recursive, t, keptWithout],
  );

  // Keep native menu labels synced with the active UI language.
  useEffect(() => {
    void setMenuLabels({
      file: t("menu.file"),
      openFolder: t("menu.openFolder"),
      ingest: t("menu.ingest"),
      quickExport: t("menu.quickExport"),
      settings: t("menu.settings"),
      checkUpdates: t("menu.checkUpdates"),
      batchRename: t("menu.batchRename"),
      editMetadata: t("menu.editMetadata"),
      metadataFilter: t("menu.metadataFilter"),
      photo: t("menu.photo"),
      rotateLeft: t("menu.rotateLeft"),
      rotateRight: t("menu.rotateRight"),
      markPick: t("menu.markPick"),
      markReject: t("menu.markReject"),
      markUnflag: t("menu.markUnflag"),
      toggleQuick: t("menu.toggleQuick"),
      view: t("menu.view"),
      viewGrid: t("menu.viewGrid"),
      viewLoupe: t("menu.viewLoupe"),
      viewCompare: t("menu.viewCompare"),
      togglePanels: t("menu.togglePanels"),
      toggleFocus: t("menu.toggleFocus"),
      toggleFullscreen: t("menu.toggleFullscreen"),
      toggleFocusPoint: t("menu.toggleFocusPoint"),
      toggleInfoOverlay: t("menu.toggleInfoOverlay"),
      toggleClipping: t("menu.toggleClipping"),
      slideshow: t("menu.slideshow"),
      secondScreen: t("menu.secondScreen"),
      burstStack: t("menu.burstStack"),
      moveTo: t("fileops.moveToMenu"),
      copyTo: t("fileops.copyTo"),
      moveToTrash: `${t("fileops.moveToTrash")} (${IS_MAC ? "⌘⌫" : "Delete"})`,
      edit: t("menu.edit"),
      undo: t("menu.undo"),
      redo: t("menu.redo"),
      cut: t("menu.cut"),
      copy: t("menu.copy"),
      paste: t("menu.paste"),
      selectAll: t("menu.selectAll"),
      window: t("menu.window"),
      minimize: t("menu.minimize"),
      zoom: t("menu.zoom"),
      maximize: t("menu.maximize"),
      closeWindow: t("menu.closeWindow"),
      help: t("menu.help"),
      helpGuide: t("menu.helpGuide"),
      about: t("menu.about", { app: t("app.name") }),
      services: t("menu.services"),
      hide: t("menu.hide", { app: t("app.name") }),
      hideOthers: t("menu.hideOthers"),
      showAll: t("menu.showAll"),
      quit: t("menu.quit", { app: t("app.name") }),
      ...(HAS_CULLING && {
        applePhotos: t("menu.applePhotos"),
        birdCrop: t("menu.birdCrop"),
        tools: t("menu.tools"),
        openWorkbench: t("menu.openWorkbench"),
        openStats: t("menu.openStats"),
        openBest: t("menu.openBest"),
        birdid: t("menu.birdid"),
        speciesLookup: t("menu.speciesLookup"),
        animation: t("menu.animation"),
        panoStitch: t("menu.panoStitch"),
        helpOnboarding: t("menu.helpOnboarding"),
        helpWebsite: t("menu.helpWebsite"),
      }),
    }).catch(() => {});
  }, [i18n.language, t]);

  // Colour labels are written in the UI language, as Lightroom expects and culling does.
  useEffect(() => {
    void setLabelLanguage(i18n.language).catch(() => {});
  }, [i18n.language]);

  // Keep macOS File menu items enabled only when photos are selected.
  const hasSelection = !!folder && targets(sel).length > 0;
  useEffect(() => {
    void setFileMenuEnabled(hasSelection).catch(() => {});
  }, [hasSelection]);

  const viewMenuPhotos = !!folder && !home && !statsOpen && items.length > 0;
  const viewMenuCrop = viewMenuPhotos && culling.hasBirdCrops;
  useEffect(() => {
    void setViewMenuEnabled(viewMenuPhotos, viewMenuCrop).catch(() => {});
  }, [viewMenuPhotos, viewMenuCrop]);

  // 引擎支持动图且打开了照片文件夹时启用「工具 → 导出动图…」/ Enable Tools → Export Animation when supported and a folder is open.
  useEffect(() => {
    if (!HAS_CULLING) return;
    void setAnimationMenuEnabled(animationAvailable && !!folder && !home && !statsOpen).catch(() => {});
  }, [animationAvailable, folder, home, statsOpen]);

  // Handle macOS File menu actions (Open Folder ⌘O, Import, Move, Copy, Trash).
  const { cards, refresh: refreshCards } = useCards();
  /**
   * 导入窗口。`parked` 表示已收起但结果还在；`id` 变了就是一次新的导入。
   * The import window. `parked`: put aside with its result kept; a new `id` is a new import.
   */
  const [ingest, setIngest] = useState<{
    id: number;
    sources: string[];
    parked: ParkedImport | null;
    returnMode: "check" | "keep";
  } | null>(null);
  const ingestOpen = ingest !== null && ingest.parked === null;
  const newIngest = (sources: string[]) =>
    setIngest((s) => ({ id: (s?.id ?? 0) + 1, sources, parked: null, returnMode: "check" }));
  const openIngest = async (sources: string[]) => {
    if (ingestOpen) return;
    if (!ingest) return newIngest(sources);
    // 卡的列表只在窗口获得焦点时更新，拔卡、换卡后可能是旧的，所以先重新检测。
    // The card list is updated on window focus only: detect again, a card may have been pulled or swapped since.
    const mounted = ((await refreshCards()) ?? cards).map((c) => c.path);
    setIngest((s) => {
      if (s && !s.parked) return s; // opened meanwhile by a second click
      const mode = returnToImport(s?.parked ?? null, mounted, sources);
      return s && mode !== "new"
        ? { ...s, parked: null, returnMode: mode }
        : { id: (s?.id ?? 0) + 1, sources, parked: null, returnMode: "check" };
    });
  };
  const menuHandlersRef = useRef({
    open: () => void pick(),
    ingest: () => void openIngest([]),
    quickExport: () => {},
    animation: () => {},
    applePhotos: () => {},
    settings: () => {},
    checkUpdates: () => {},
    batchRename: () => {},
    editMeta: () => {},
    metaFilter: () => {},
    move: () => {},
    copy: () => {},
    trash: () => {},
    rotateLeft: () => {},
    rotateRight: () => {},
    markPick: () => {},
    markReject: () => {},
    markUnflag: () => {},
    toggleQuick: () => {},
    viewGrid: () => {},
    viewLoupe: () => {},
    viewCompare: () => {},
    togglePanels: () => {},
    toggleFocus: () => {},
    toggleFullscreen: () => {},
    toggleFocusPoint: () => {},
    toggleInfoOverlay: () => {},
    toggleClipping: () => {},
    slideshow: () => {},
    secondScreen: () => {},
    burstStack: () => {},
    helpGuide: () => {},
    helpWebsite: () => {},
    aboutApp: () => {},
  });
  // Defined further down; the menu handlers above only run later.
  const toggleSlideshowRef = useRef(() => {});
  const toggleSecondScreenRef = useRef(() => {});
  /** ⇧⌘E and File > Quick Export. Says so when no photo is selected instead of doing nothing. */
  const openQuickExport = useCallback(() => {
    if (!folder) return;
    const idxs = targets(sel);
    if (idxs.length === 0) {
      setSendError(t("quickExport.selectFirst"));
      return;
    }
    setSendError(null);
    setExportDialog({ generation: folder.generation, indices: idxs });
  }, [folder, sel, t]);
  /**
   * ⇧⌘G、工具菜单和右键菜单的动图独立入口；视频不计，不足 2 张时给提示。
   * Standalone burst-animation entry (⇧⌘G, Tools menu, context menu); videos excluded, warns if fewer than 2 photos.
   */
  const openAnimation = useCallback(
    (override?: number[]) => {
      if (!animationAvailable || !folder) return;
      const idxs = animationCandidates(override ?? targets(sel), folder.entries);
      if (idxs.length < 2) {
        setSendError(t("animation.selectAtLeastTwo"));
        return;
      }
      setSendError(null);
      setAnimationDialog({ generation: folder.generation, indices: idxs });
    },
    [animationAvailable, folder, sel, t],
  );
  menuHandlersRef.current = {
    open: () => void pick(),
    ingest: () => void openIngest([]),
    quickExport: () => {
      if (!home && exportDialog === null) openQuickExport();
    },
    animation: () => {
      if (!home && animationDialog === null) openAnimation();
    },
    applePhotos: () => {
      if (!HAS_APPLE_PHOTOS || !folder || home) return;
      const idxs = targets(sel);
      setApplePhotosDialog({ scope: idxs.length > 0 ? "selected" : "filtered" });
    },
    settings: () => {
      setSettingsPage((p) => (p === null ? "general" : p));
    },
    checkUpdates: openUpdateDialog,
    batchRename: () => {
      const idxs = targets(sel);
      if (folder && !home && idxs.length > 0 && renameDialog === null) {
        setRenameDialog({ generation: folder.generation, indices: idxs });
      }
    },
    editMeta: () => {
      const idxs = targets(sel);
      if (folder && !home && idxs.length > 0 && exifDialog === null) {
        setExifDialog({ generation: folder.generation, indices: idxs });
      }
    },
    metaFilter: () => {
      if (!folder || home) return;
      setMetaFilterOpen((open) => {
        const next = !open;
        if (next && view !== "grid") setView("grid");
        return next;
      });
    },
    move: () => {
      const idxs = targets(sel);
      if (folder && idxs.length > 0) setFileOpDialog({ kind: "move", indices: idxs });
    },
    copy: () => {
      const idxs = targets(sel);
      if (folder && idxs.length > 0) setFileOpDialog({ kind: "copy", indices: idxs });
    },
    trash: askTrash,
    rotateLeft: () => {
      if (folder && !home && !fileOpBusy.current) void handleRotate(-1);
    },
    rotateRight: () => {
      if (folder && !home && !fileOpBusy.current) void handleRotate(1);
    },
    markPick: () => {
      if (!folder || home) return;
      if (marksLocked) {
        notifyMarksLocked();
        return;
      }
      for (const i of toMark) updateMark(i, { flag: "pick" });
      announceMarks();
    },
    markReject: () => {
      if (!folder || home) return;
      if (marksLocked) {
        notifyMarksLocked();
        return;
      }
      for (const i of toMark) updateMark(i, { flag: "reject" });
      announceMarks();
    },
    markUnflag: () => {
      if (!folder || home) return;
      if (marksLocked) {
        notifyMarksLocked();
        return;
      }
      for (const i of toMark) updateMark(i, { flag: null });
      announceMarks();
    },
    toggleQuick: () => {
      if (!folder || home) return;
      const idxs = view === "grid" ? targets(sel) : selected !== null ? [selected] : [];
      if (idxs.length > 0) handleToggleQuickForSelection(idxs);
    },
    viewGrid: () => {
      if (!folder) return;
      cullingRef.current.closeStats();
      setHome(false);
      setCmp(null);
      setView("grid");
    },
    viewLoupe: () => {
      if (!folder || items.length === 0) return;
      cullingRef.current.closeStats();
      setHome(false);
      setCmp(null);
      openLoupe(selected ?? items[0]);
    },
    viewCompare: () => {
      if (!folder || items.length < 2) return;
      cullingRef.current.closeStats();
      setHome(false);
      enterCompare();
    },
    togglePanels: () => {
      setLayout(toggleSides);
    },
    toggleFocus: () => {
      setLayout(toggleFocus);
    },
    toggleFullscreen: () => {
      if (!folder || home) return;
      setFullscreen((f) => !f);
    },
    toggleFocusPoint: () => {
      updateSettings({ showFocusPoint: !settings.showFocusPoint });
    },
    toggleInfoOverlay: () => {
      updateSettings({ infoOverlay: cycleInfoOverlay(settings.infoOverlay) });
    },
    toggleClipping: () => {
      updateSettings({ showClipping: !settings.showClipping });
    },
    slideshow: () => {
      if (folder && !home) toggleSlideshowRef.current();
    },
    secondScreen: () => {
      if (folder && !home) toggleSecondScreenRef.current();
    },
    burstStack: () => {
      if (!folder || home) return;
      const next = !settings.burstStackEnabled;
      updateSettings({ burstStackEnabled: next });
      if (next && view !== "grid") setView("grid");
    },
    helpGuide: () => {
      setHelpOpen(true);
    },
    helpWebsite: () => {
      void openExternalUrl(WEBSITE_URL);
    },
    aboutApp: () => {
      setSettingsPage("about");
    },
  };
  useEffect(() => {
    return listenSafe<string>("menu-action", ({ payload }) => {
      if (cullingRef.current.onMenu(payload)) return;
      const h = menuHandlersRef.current;
      // Global actions available even while Stats is open
      if (payload === "settings") return h.settings();
      if (payload === "check-updates") return h.checkUpdates();
      if (payload === "help-guide") return h.helpGuide();
      if (payload === "help-website") return h.helpWebsite();
      if (payload === "about-app") return h.aboutApp();
      if (payload === "open-folder") return h.open();
      if (payload === "ingest") return h.ingest();
      if (cullingRef.current.statsOpen) return;
      switch (payload) {
        case "quick-export": h.quickExport(); break;
        case "animation": h.animation(); break;
        case "apple-photos": h.applePhotos(); break;
        case "batch-rename": h.batchRename(); break;
        case "edit-meta": h.editMeta(); break;
        case "meta-filter": h.metaFilter(); break;
        case "move-photos": h.move(); break;
        case "copy-photos": h.copy(); break;
        case "trash-photos": h.trash(); break;
        case "rotate-left": h.rotateLeft(); break;
        case "rotate-right": h.rotateRight(); break;
        case "mark-pick": h.markPick(); break;
        case "mark-reject": h.markReject(); break;
        case "mark-unflag": h.markUnflag(); break;
        case "toggle-quick": h.toggleQuick(); break;
        case "view-grid": h.viewGrid(); break;
        case "view-loupe": h.viewLoupe(); break;
        case "view-compare": h.viewCompare(); break;
        case "toggle-panels": h.togglePanels(); break;
        case "toggle-focus": h.toggleFocus(); break;
        case "toggle-fullscreen": h.toggleFullscreen(); break;
        case "toggle-focus-point": h.toggleFocusPoint(); break;
        case "toggle-info-overlay": h.toggleInfoOverlay(); break;
        case "toggle-clipping": h.toggleClipping(); break;
        case "slideshow": h.slideshow(); break;
        case "second-screen": h.secondScreen(); break;
        case "burst-stack": h.burstStack(); break;
      }
    });
  }, []);

  const handleSend = useCallback(
    async (editor: Editor, indicesOverride?: number[]) => {
      if (!folder) return;
      const idxs = indicesOverride ?? targets(sel);
      if (idxs.length === 0) return;
      setSendError(null);
      setSendBanner(null);
      try {
        const batchPath = await sendTo(editor, folder.generation, idxs, diskRoot, folder.entries);
        if (batchPath) {
          setSendBanner({ batchPath, editor: editor.name });
        }
      } catch (e) {
        const msg = String(e);
        if (msg === "busy") setSendError(t("send.errBusy"));
        else if (msg === "cancelled") setSendError(t("send.errCancelled"));
        else if (msg.startsWith("noSpace:")) {
          const [, need, avail] = msg.split(":");
          setSendError(t("send.errNoSpace", { need: formatBytes(Number(need)), avail: formatBytes(Number(avail)) }));
        } else {
          setSendError(t("send.errFailed", { detail: errorText(e) }));
        }
      }
    },
    [folder, sel, t],
  );

  /** 从卡片完成复核时先打开这一批：查看、发送、导出都要用到它 / The batch must be open: viewing, sending and exporting work on it. */
  const startFinish = async (id: number) => {
    if (folderRef.current?.review?.id !== id || home) {
      if (!(await load(reviewRoot(id), true))) return;
    }
    const cur = folderRef.current;
    if (cur?.review?.id !== id || refuseIfLocked(cur.review.dirs)) return;
    // 先写完刚改的标记：改星可能搬动照片，对话框要按搬完的位置来 / Pending stars may still move photos: let them finish first.
    await flushMarks();
    await cullingRef.current.flushWriteback();
    setSendError(null);
    setFinishing(id);
  };

  const runFinish = async (rejected: string[], noBird: string[]) => {
    if (!folder?.review) throw new Error("reviewGone");
    const locked = photosLockedMessage(folder.review.dirs);
    if (locked !== null) throw new Error(locked);
    fileOpBusy.current = true;
    beginFileOp("delete");
    try {
      // 刚改的旗标和星级先写进文件 / Flags and stars just set must be in the files first.
      await flushMarks();
      await cullingRef.current.flushWriteback();
      const report = await reviewFinish(folder.review.id, getSettings().showHidden, rejected, noBird);
      finishFileOp();
      setTreeVersion((v) => v + 1);
      if (report.recorded.length > 0) await cullingRef.current.onPhotosRemoved(report.recorded);
      await load(folder.root, true, { refresh: true, keepPos: Math.max(0, selectedPos) });
      return report;
    } finally {
      endFileOp();
      // A refresh keeps marks paused until the selection is restored.
      if (!pendingRestore.current) fileOpBusy.current = false;
    }
  };

  const viewFromFinish = (what: "unseen" | "noBird") => {
    if (!folder) return;
    setFinishing(null);
    setMetaFilter(EMPTY_META_FILTER);
    cullingRef.current.reviewCull?.showNoBird(what === "noBird");
    pendingRestore.current = { gen: folder.generation, pos: 0, toUnseen: what === "unseen" };
    changeFilter(what === "unseen" ? { ...NO_FILTER, unseen: true } : { ...NO_FILTER, flag: "reject" });
    setView("grid");
  };

  /** Next non-video entry from `from` in direction `dir` within the view, skipping `skip`. */
  const step = useCallback(
    (from: number, dir: 1 | -1, skip: number) => {
      let p = reachItems.indexOf(from) + dir;
      while (p >= 0 && p < reachItems.length) {
        const cand = reachItems[p];
        if (cand !== skip && !folder?.entries[cand]?.isVideo) return cand;
        p += dir;
      }
      return undefined;
    },
    [reachItems, folder],
  );

  const photoItemsCount = useMemo(
    () => (folder ? items.filter((i) => !folder.entries[i]?.isVideo).length : 0),
    [folder, items],
  );

  // BV_COMPARE=1: enter compare once the folder is listed.
  useEffect(() => {
    if (pendingCompare.current && photoItemsCount >= 2) {
      pendingCompare.current = false;
      enterCompare();
    }
  });

  /** C: compares 2–6 selected photos (or a collapsed burst stack, or current + next), defaulting to 1:1 focus-aligned zoom. */
  const enterCompare = useCallback(() => {
    if (!folder) return;
    if (sel.set.size <= 1 && selected !== null) {
      const st = stackByMember.get(selected);
      if (st && !expandedStacks.has(st.id)) {
        const chosen = pickStackCompareIndices(st, 6);
        applyCmp({ indices: chosen, active: 0 });
        setZoom((z) => (z === "fit" ? 1 : z));
        setView("compare");
        return;
      }
    }
    const photos = items.filter((i) => !folder.entries[i]?.isVideo);
    const chosen = buildCompareIndices(photos, sel.set, selected, (from, dir) => step(from, dir, -1));
    if (!chosen) return;
    const activeSlot = selected !== null ? Math.max(0, chosen.indexOf(selected)) : 0;
    applyCmp({ indices: chosen, active: activeSlot });
    // Default to identical 1:1 scale so each pane immediately frames its own AF focus point.
    setZoom((z) => (z === "fit" ? 1 : z));
    setView("compare");
  }, [folder, items, selected, sel, step, applyCmp, stackByMember, expandedStacks]);

  /** Filmstrip click in compare: activates an already-open pane, or swaps the candidate / active pane. */
  const onCompareFilm = useCallback(
    (idx: number) => {
      if (!cmp || folder?.entries[idx]?.isVideo) return;
      const existing = cmp.indices.indexOf(idx);
      if (existing >= 0) {
        applyCmp({ ...cmp, active: existing });
        return;
      }
      if (cmp.indices.length === 2) {
        applyCmp({ indices: [cmp.indices[0], idx], active: 1 });
      } else {
        const next = [...cmp.indices];
        next[cmp.active] = idx;
        applyCmp({ indices: next, active: cmp.active });
      }
    },
    [cmp, folder, applyCmp],
  );
  const onColumns = useCallback((n: number) => {
    cols.current = n;
  }, []);

  /** Any app-level dialog is showing (minimized runs only show a badge). */
  const appDialogOpen =
    ingestOpen ||
    fileOpDialog !== null ||
    exifDialog !== null ||
    renameDialog !== null ||
    exportDialog !== null ||
    animationDialog !== null ||
    finishing !== null ||
    applePhotosDialog !== null ||
    culling.dialogOpen ||
    batchesOpen;

  openBusy.current = () => fileOpBusy.current || pendingRestore.current !== null || appDialogOpen || settingsPage !== null;

  // 外部增删照片后自动刷新：等手停下来、没有对话框、不在对比或全屏时才做，并按文件找回选中的照片。
  // Photos added or deleted by other programs: reload once the user pauses, never under a dialog,
  // in compare or in full screen, and find the selected photos again by file.
  const folderChange = useRef<FolderChange | null>(null);
  const lastInput = useRef(0);
  // 当前照片停留半秒，或打过任何标记，就算看过；只在网格里滚过不算。
  // Seen = the current photo for half a second, or marked in any way. Scrolling past in the grid is not enough.
  const looking = folder && !home && !statsOpen && view !== "grid" ? selected : null;
  useEffect(() => {
    if (!folder || looking === null) return;
    const id = window.setTimeout(() => markSeen(folder, looking), 500);
    return () => window.clearTimeout(id);
  }, [folder, looking]);
  useEffect(() => {
    setMarkChangeHandler((gen, idx) => {
      const cur = folderRef.current;
      if (cur?.generation === gen) markSeen(cur, idx);
    });
    return () => setMarkChangeHandler(null);
  }, []);

  const autoRefresh = useRef<() => void>(() => {});
  autoRefresh.current = () => {
    const change = folderChange.current;
    if (!change || !folder) return;
    if (change.generation !== folder.generation || !settings.autoRefresh) {
      folderChange.current = null;
      return;
    }
    const busy =
      home || statsOpen || appDialogOpen || settingsPage !== null || ctxMenu !== null || view === "compare" || fullscreen ||
      fileOpBusy.current || pendingRestore.current !== null || marksLocked || performance.now() - lastInput.current < 1500;
    if (busy) return;
    folderChange.current = null;
    fileOpBusy.current = true;
    void (async () => {
      try {
        await flushMarks();
        await load(folder.root, recursive, {
          refresh: true,
          keepPos: Math.max(0, selectedPos),
          kept: keepSelection(sel, folder.entries),
        });
        if (change.added > 0) setFileOpNotice(t("folderWatch.added", { count: change.added }));
      } finally {
        if (!pendingRestore.current) fileOpBusy.current = false;
      }
    })();
  };
  useEffect(() => {
    const stop = listenSafe<FolderChange>("folder-changed", ({ payload }) => {
      folderChange.current = payload;
    });
    const touch = () => {
      lastInput.current = performance.now();
    };
    const events = ["keydown", "pointerdown", "wheel"] as const;
    events.forEach((e) => window.addEventListener(e, touch, { capture: true, passive: true }));
    const id = window.setInterval(() => autoRefresh.current(), 500);
    return () => {
      stop();
      window.clearInterval(id);
      events.forEach((e) => window.removeEventListener(e, touch, { capture: true }));
    };
  }, []);

  const birdTokenOf = useCallback((i: number) => sp?.records[i]?.birdCrop ?? null, [sp]);
  /** 单张视图的「适合」对准鸟 / "Fit" in the single view shows the bird. */
  const loupeFitsBird = view === "loupe" && culling.hasBirdCrops && settings.loupeFit === "bird" && !slideshow;
  const fitWindow = useCallback(() => {
    if (loupeFitsBird) updateSettings({ loupeFit: "window" });
  }, [loupeFitsBird]);

  const toggleSlideshow = useCallback(() => {
    if (slideshowRef.current) {
      exitFullscreen();
      return;
    }
    const isPhoto = (i: number | null | undefined): i is number => i != null && !folder?.entries[i]?.isVideo;
    const start = isPhoto(selected) ? selected : items.find(isPhoto);
    if (start === undefined) return;
    setZoom("fit");
    setSlideShown(null);
    if (!fullscreenRef.current) enterFullscreen(view, start);
    setSelected(start);
    setView("loupe");
    setSlideshow(true);
  }, [folder, items, selected, view, enterFullscreen, exitFullscreen, setSelected]);
  // Leaving full screen or the single view in any way ends it.
  useEffect(() => {
    if (slideshow && (!fullscreen || view !== "loupe")) setSlideshow(false);
  }, [slideshow, fullscreen, view]);
  useEffect(() => {
    if (!slideshow || selected === null) return;
    // Counted from when the photo is sharp; an unreadable one is skipped after a while.
    const wait = settings.slideshowSeconds * 1000 + (slideShown === selected ? 0 : 6000);
    const id = window.setTimeout(() => {
      const next = step(selected, 1, -1);
      if (next === undefined) setSlideshow(false);
      else setSelected(next);
    }, wait);
    return () => window.clearTimeout(id);
  }, [slideshow, selected, slideShown, settings.slideshowSeconds, step, setSelected]);

  // Second screen: follows the current photo.
  const secondPhoto = useRef<SecondScreenPhoto | null>(null);
  const shownEntry = folder && !home && selected !== null ? folder.entries[selected] : undefined;
  secondPhoto.current =
    folder && selected !== null && shownEntry && !shownEntry.isVideo
      ? {
          generation: folder.generation,
          idx: selected,
          version: imageVersion(folder.generation, selected),
          name: shownEntry.rel.slice(shownEntry.rel.lastIndexOf("/") + 1),
          rating: getMark(selected).rating,
        }
      : null;
  const secondKey = JSON.stringify(secondPhoto.current);
  useEffect(() => {
    if (!secondScreen) return;
    const p = secondPhoto.current;
    // The grid asks for no previews itself, so this one would be dropped as unwanted.
    if (p && view === "grid") void setPreviewWanted(p.generation, [p.idx]);
    void emitTo("second", PHOTO_EVENT, p);
  }, [secondScreen, secondKey, view]);
  useEffect(() => {
    const stops = [
      listenSafe(READY_EVENT, () => {
        setSecondScreenOpen(true);
        void emitTo("second", PHOTO_EVENT, secondPhoto.current);
      }),
      listenSafe(CLOSED_EVENT, () => setSecondScreenOpen(false)),
      listenSafe<{ key: string; code: string }>(KEY_EVENT, ({ payload }) => {
        document.body.dispatchEvent(new KeyboardEvent("keydown", { ...payload, bubbles: true, cancelable: true }));
      }),
    ];
    return () => stops.forEach((s) => s());
  }, []);
  const toggleSecondScreen = useCallback(() => {
    void setSecondScreen(!secondScreen).catch((e) => setError(errorText(e)));
  }, [secondScreen]);

  toggleSlideshowRef.current = toggleSlideshow;
  toggleSecondScreenRef.current = toggleSecondScreen;

  cullingHost.current = {
    folder: () => folderRef.current,
    setMinRating: (minRating) => setFilter({ ...NO_FILTER, rating: minRating, ratingOp: "gte" }),
    recursive: () => recursiveRef.current,
    setRecursive,
    load: (path, rec, opts) => void load(path, rec, opts),
    openAt,
    treeChanged: () => setTreeVersion((v) => v + 1),
    setHome,
    exitFullscreen: () => {
      if (fullscreenRef.current) exitFullscreen();
    },
    exitFocus: () => setLayout(exitFocus),
    setView,
    showPanels: () => setLayout(showSides),
    items: () => items,
    restoring: () => pendingRestore.current !== null,
    select: (idxs) => setSel({ active: idxs[0] ?? null, anchor: idxs[0] ?? null, set: new Set(idxs) }),
    showNewFile: (path) => {
      const cur = folderRef.current;
      if (!cur) return;
      pendingSelectPath.current = path;
      void load(cur.root, recursive, { refresh: true, keepPos: Math.max(0, selectedPos) });
    },
    openPhoto: (dir, fileName) => {
      pendingSelectPath.current = `${dir.replace(/[\\/]$/, "")}/${fileName}`;
      openAt(dir);
    },
    openSpecies: (view, path) => {
      const root = rememberSpecies(view);
      setZoom("fit");
      void load(root, true, { loupe: true, photos: { batch: { path: root, files: [path] }, shown: null } });
    },
    openSettings: setSettingsPage,
    openHelp: () => setHelpOpen(true),
    notify: setFileOpNotice,
    fail: setSendError,
    whileBusy,
    relist: async () => {
      const cur = folderRef.current;
      if (!cur) return;
      const keepPos = Math.max(0, selectedPos);
      await whileBusy(async () => {
        // Marks set while SuperPicky worked are still queued for the folder being replaced.
        await flushMarks();
        await load(cur.root, recursive, { refresh: true, keepPos });
      });
    },
  };

  // Lightroom keyboard: arrows move, 0–5 rate, P/X/U flag, 6–9 colour, Tab panels.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (settingsPage !== null || ingestOpen || fileOpDialog !== null || exifDialog !== null || renameDialog !== null || exportDialog !== null || animationDialog !== null || applePhotosDialog !== null || culling.keysBlocked) return;
      const target = e.target as HTMLElement;
      if (target.closest("input, textarea, select, [contenteditable]")) return;
      const key = shortcutKey(e);
      if (statsOpen) {
        if (appDialogOpen) return;
        // An open popover (Settings, Send…) takes this Esc for itself.
        if (document.querySelector("[data-popover-open]")) return;
        if (key === "escape" && !e.defaultPrevented && !e.metaKey && !e.ctrlKey && !e.altKey) {
          e.preventDefault();
          cullingRef.current.closeStats();
        }
        return;
      }
      // Home page over an open folder: Enter continues with the first recent folder, Esc goes back.
      if (home && folder) {
        if (e.metaKey || e.ctrlKey || e.altKey) return;
        if (key === "enter" && recent.length > 0) {
          e.preventDefault();
          openRecent(recent[0]);
        } else if (key === "escape") {
          e.preventDefault();
          setHome(false);
        }
        return;
      }
      // ⇧⌘E Quick Export; ⌘E first editor, ⌘⌥E second editor. (⌘O is handled via the native File menu.)
      if ((e.metaKey || e.ctrlKey) && folder && key === "e") {
        if (e.shiftKey && !e.altKey) {
          e.preventDefault();
          openQuickExport();
          return;
        }
        e.preventDefault();
        const eds = getSettings().editors ?? [];
        const ed = eds[e.altKey ? 1 : 0];
        if (ed) void handleSend(ed);
        return;
      }
      // ⇧⌘G 导出连拍动图 / Export burst animation.
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && !e.altKey && folder && key === "g" && animationAvailable) {
        e.preventDefault();
        openAnimation();
        return;
      }
      // ⌘I open EXIF / Metadata editor for current selection.
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && folder && key === "i") {
        const idxs = targets(sel);
        if (idxs.length > 0) {
          e.preventDefault();
          setExifDialog({ generation: folder.generation, indices: idxs });
        }
        return;
      }
      // ⌥S toggle native Burst Stacking in Grid view.
      if (e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey && folder && e.code === "KeyS") {
        e.preventDefault();
        const next = !settings.burstStackEnabled;
        updateSettings({ burstStackEnabled: next });
        if (next && view !== "grid") setView("grid");
        return;
      }
      // ⌘F toggle Lightroom-style 4-column Metadata Filter dropdown.
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && folder && key === "f") {
        e.preventDefault();
        setMetaFilterOpen((open) => {
          const next = !open;
          if (next && view !== "grid") setView("grid");
          return next;
        });
        return;
      }
      // ⇧⌘R / Ctrl+Shift+R or F2: open Batch Rename for current selection.
      if (
        folder &&
        (((e.metaKey || e.ctrlKey) && e.shiftKey && !e.altKey && key === "r") ||
          (!e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && key === "f2"))
      ) {
        const idxs = targets(sel);
        if (idxs.length > 0) {
          e.preventDefault();
          setRenameDialog({ generation: folder.generation, indices: idxs });
        }
        return;
      }
      // ⌘⌫ / Delete: ask to move the selection to the Trash. In compare, Delete drops a pane instead.
      if (folder && view !== "compare" && isTrashShortcut(e, IS_MAC)) {
        if (appDialogOpen || fileOpBusy.current || e.repeat) return;
        e.preventDefault();
        menuHandlersRef.current.trash();
        return;
      }
      // ⌘[ rotate CCW, ⌘] rotate CW.
      if ((e.metaKey || e.ctrlKey) && !e.altKey && folder && (key === "[" || key === "]")) {
        e.preventDefault();
        if (!fileOpBusy.current) void handleRotate(key === "]" ? 1 : -1);
        return;
      }
      // ⌘A select all, ⌘D keep only the current photo (grid and single view).
      if ((e.metaKey || e.ctrlKey) && !e.altKey && folder && view !== "compare") {
        if (key === "a" && items.length > 0) {
          e.preventDefault();
          setSel((s) => (view === "loupe" ? pickedInLoupe(all(s, items)) : all(s, items)));
          return;
        }
        if (key === "d") {
          e.preventDefault();
          setSel(onlyActive);
          return;
        }
      }
      // ⌘Enter 幻灯片放映（同 Lightroom）/ ⌘Enter toggles the slideshow, as in Lightroom.
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && folder && items.length > 0 && key === "enter") {
        e.preventDefault();
        if (!e.repeat) toggleSlideshow();
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (key === "tab") {
        e.preventDefault();
        setLayout(e.shiftKey ? toggleFocus : toggleSides);
        return;
      }
      if (key === "f6" || key === "f7" || key === "f8") {
        e.preventDefault();
        const which = key === "f6" ? "filmstrip" : key === "f7" ? "left" : "right";
        setLayout((s) => togglePane(s, which));
        return;
      }
      // Default page: Enter continues with the last folder.
      if (!folder) {
        if (key === "enter" && recent.length > 0) {
          e.preventDefault();
          openRecent(recent[0]);
        }
        return;
      }
      if (items.length === 0) return;
      if (key === "escape" && fullscreenRef.current) {
        e.preventDefault();
        exitFullscreen();
        return;
      }
      if (key === "f") {
        e.preventDefault();
        if (fullscreenRef.current) {
          exitFullscreen();
        } else {
          const idx = selected ?? items[0];
          if (view === "grid" && (idx === undefined || folder.entries[idx]?.isVideo)) return;
          enterFullscreen(view, idx ?? null);
        }
        return;
      }
      // S 展开 / 折叠当前照片所在的连拍（同 Lightroom）/ S expands or collapses the burst of the current photo, as in Lightroom.
      if (key === "s" && !e.shiftKey && view !== "compare") {
        e.preventDefault();
        const st = burstForKey(selected, stackByMember, slideshowRef.current);
        if (st && !e.repeat && !fileOpBusy.current) toggleStack(st.id);
        return;
      }
      if (key === "d" && !e.shiftKey) {
        e.preventDefault();
        if (!e.repeat) toggleSecondScreen();
        return;
      }
      if (key === "c") {
        e.preventDefault();
        enterCompare();
        return;
      }
      // 从「按鸟种看」进来的，Esc 回到那一页；G 照常到网格 / Esc returns to the By Species page it came from; G still shows the grid.
      if (key === "escape" && view !== "compare" && cullingRef.current.backToSpecies()) {
        e.preventDefault();
        return;
      }
      if (key === "g" || (key === "escape" && view !== "grid")) {
        e.preventDefault();
        if (fullscreenRef.current) {
          fullscreenPrevView.current = null;
          exitFullscreen();
        }
        setView("grid");
        return;
      }
      // Z zooms in single view; in the grid it zooms the thumbnails to the bird.
      if (key === "z" && view === "grid" && culling.hasBirdCrops) {
        e.preventDefault();
        if (!e.repeat) updateSettings({ gridBirdCrop: !getSettings().gridBirdCrop });
        return;
      }
      if (key === "a" && view !== "grid") {
        e.preventDefault();
        updateSettings({ showFocusPoint: !getSettings().showFocusPoint });
        return;
      }
      if (key === "j" && view !== "grid") {
        e.preventDefault();
        updateSettings({ showClipping: !getSettings().showClipping });
        return;
      }
      if (key === "b") {
        e.preventDefault();
        handleToggleQuickForSelection();
        return;
      }
      if (key === "i" && view === "loupe") {
        e.preventDefault();
        updateSettings({ infoOverlay: cycleInfoOverlay(getSettings().infoOverlay) });
        return;
      }
      if (key === "enter" && view === "grid") {
        e.preventDefault();
        const idx = selected ?? items[0];
        if (idx !== undefined && folder.entries[idx]?.isVideo) {
          openVideoExternal(idx);
          return;
        }
        if (idx !== undefined) openLoupe(idx);
        return;
      }
      if (key === "e") {
        e.preventDefault();
        const idx = selected ?? items[0];
        if (idx !== undefined) openLoupe(idx);
        return;
      }
      if (view === "compare" && cmp) {
        if (cmp.indices.length === 2) {
          const [selIdx, candIdx] = cmp.indices;
          const to = (c: number | undefined) => {
            e.preventDefault();
            if (c !== undefined) applyCmp({ indices: [selIdx, c], active: 1 });
          };
          switch (e.key) {
            case "ArrowRight": return to(step(candIdx, 1, selIdx));
            case "ArrowLeft": return to(step(candIdx, -1, selIdx));
            case "Home": return to(items.find((i) => i !== selIdx && !folder.entries[i]?.isVideo));
            case "End": return to([...items].reverse().find((i) => i !== selIdx && !folder.entries[i]?.isVideo));
            case "ArrowUp": {
              // Make select: the candidate wins, the next frame is the new candidate.
              e.preventDefault();
              const next = step(candIdx, 1, -1) ?? step(candIdx, -1, -1);
              if (next !== undefined) applyCmp({ indices: [candIdx, next], active: 1 });
              return;
            }
            case "ArrowDown":
              e.preventDefault();
              return applyCmp({ indices: [candIdx, selIdx], active: cmp.active === 0 ? 1 : 0 });
          }
        } else {
          // 3–6 photo multi-compare: arrows switch active pane; Backspace/Delete drops active pane.
          const n = cmp.indices.length;
          switch (e.key) {
            case "ArrowRight":
              e.preventDefault();
              return applyCmp({ ...cmp, active: (cmp.active + 1) % n });
            case "ArrowLeft":
              e.preventDefault();
              return applyCmp({ ...cmp, active: (cmp.active - 1 + n) % n });
            case "Backspace":
            case "Delete":
              e.preventDefault();
              return applyCmp(removeCompareSlot(cmp, cmp.active));
          }
        }
      }
      // Shift 按整个列表扩选；普通移动在单图里不出 `reachItems` / Shift extends over the whole list; a plain move stays in `reachItems`.
      const extend = e.shiftKey && view !== "compare";
      const list = extend ? items : reachItems;
      const pos = Math.max(0, extend ? selectedPos : reachPos);
      const move = (to: number) => {
        e.preventDefault();
        const p = Math.max(0, Math.min(list.length - 1, to));
        // Shift extends the selection from its anchor; a plain move collapses it.
        if (extend) {
          setSel((s) => (view === "loupe" ? { ...pickedInLoupe(extendTo(s, p, items)), scope: s.scope } : extendTo(s, p, items)));
        } else if (view === "loupe") setSel((s) => moveInLoupe(s, list[p]));
        else setSelected(list[p]);
      };
      switch (e.key) {
        case "ArrowLeft": return move(pos - 1);
        case "ArrowRight": return move(pos + 1);
        case "ArrowUp": return view === "grid" ? move(pos - cols.current) : undefined;
        case "ArrowDown": return view === "grid" ? move(pos + cols.current) : undefined;
        case "Home": return move(0);
        case "End": return move(list.length - 1);
      }
      if (selected === null || fileOpBusy.current) return;
      const k = key;
      const isMarkKey = (k >= "0" && k <= "9") || k === "p" || k === "x" || k === "u";
      if (isMarkKey && marksLocked) {
        e.preventDefault();
        notifyMarksLocked();
        return;
      }
      const to = toMark; // see markTargets for what each view marks
      if (to.length === 0) return;
      if (k >= "0" && k <= "5") to.forEach((i) => updateMark(i, { rating: Number(k) }));
      else if (k >= "6" && k <= "9") {
        const label = LABELS[Number(k) - 6];
        if (to.length === 1) toggleLabel(to[0], label);
        else {
          // Set or clear decided by the current photo (or first photo in selection), then applied to all.
          const refIdx = folder.entries[selected]?.isVideo ? to[0] : selected;
          const clear = getMark(refIdx).label === label;
          to.forEach((i) => updateMark(i, { label: clear ? null : label }));
        }
      } else if (k === "p") to.forEach((i) => updateMark(i, { flag: "pick" }));
      else if (k === "x") to.forEach((i) => updateMark(i, { flag: "reject" }));
      else if (k === "u") to.forEach((i) => updateMark(i, { flag: null }));
      if (isMarkKey) announceMarks();
      // Held down, a key marks one photo, not the rest of the folder. After marking several, stay:
      // moving on would drop the selection before the result can be checked or undone.
      if (isMarkKey && view === "loupe" && to.length === 1 && !e.repeat && getSettings().autoAdvance) {
        const next = step(selected, 1, -1);
        if (next !== undefined) setSel((s) => moveInLoupe(s, next));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [items, reachItems, reachPos, openLoupe, stackByMember, toggleStack, selectedPos, selected, sel, setSelected, pick, view, cmp, step, applyCmp, enterCompare, folder, recent, openRecent, openVideoExternal, handleSend, handleRotate, ingestOpen, fileOpDialog, exifDialog, renameDialog, exportDialog, animationDialog, animationAvailable, applePhotosDialog, culling.keysBlocked, appDialogOpen, openQuickExport, openAnimation, marksLocked, notifyMarksLocked, toMark, announceMarks, home, statsOpen, settingsPage, sp, toggleSlideshow, toggleSecondScreen]);

  // Remember the left/right panel state (not focus mode, which is temporary).
  useEffect(() => {
    if (inFocus(layout) || !savePanels.current) return;
    const cur = getSettings();
    const { left, right } = savedSides(layout);
    if (cur.panelLeft !== left || cur.panelRight !== right) {
      updateSettings({ panelLeft: left, panelRight: right });
    }
  }, [layout]);

  const entry = folder && selected !== null ? folder.entries[selected] : null;
  /** 正在显示主页（而不是照片或鸟类统计）。The home page is on screen, not photos or bird stats. */
  const onHome = !statsOpen && (home || !folder);
  /** 屏幕上是照片时才显示照片用的按钮。Photo buttons show only while photos are on screen. */
  const photoTools = folder !== null && !onHome && !statsOpen;
  const sendableCount = folder ? filterSendableIndices(targets(sel), folder.entries).length : 0;

  /** 这个版本的顶栏有没有这一项 / Whether this edition's top bar has the item. */
  const reviewCard = settings.reviewEnabled ? (
    <ReviewCard
      onOpen={(id) => void load(reviewRoot(id), true)}
      onFinish={(id) => void startFinish(id)}
      cull={culling.reviewCull}
    />
  ) : null;
  const inBar = (item: ToolbarItem) => TOOLBAR.includes(item);
  const goHome = () => {
    if (fullscreenRef.current) exitFullscreen();
    culling.onGoHome();
    setLayout(exitFocus);
    setView("grid");
    setHome(true);
  };
  const reloadFolder = () => {
    if (!folder) return;
    if (activeCollectionId) void openCollectionById(activeCollectionId, { refresh: true, keepPos: Math.max(0, selectedPos) });
    else if (spansFolders(folder)) void load(folder.root, true, { refresh: true, keepPos: Math.max(0, selectedPos) });
    else void load(folder.root, recursive);
  };
  /** 顶栏打星的对象，和按数字键一样 / What the top bar's stars rate, same as the number keys. */
  const rateable = selected !== null ? toMark : [];

  const tipsBar = settings.showHomeTips ? (
    <HomeTipsBar onOpenHelp={() => setHelpOpen(true)} onDismiss={() => updateSettings({ showHomeTips: false })} />
  ) : undefined;

  return (
    <div className={clsx("flex h-full flex-col", fullscreen ? "gap-0 p-0" : clsx("gap-1.5 p-1.5", IS_MAC && "pt-1"))}>
      {/* macOS: the title bar is hidden and the traffic lights sit over this bar. */}
      {fullscreen ? null : inFocus(layout) ? (
        IS_MAC ? <div data-tauri-drag-region className="shrink-0" style={{ height: 28 }} /> : null
      ) : (
      <header
        ref={attachToolbarFit}
        data-tauri-drag-region
        className={clsx("group/bar flex h-11 shrink-0 items-center gap-2 rounded-lg bg-bg-secondary px-2", IS_MAC && "pl-[78px]")}
      >
        <span data-tauri-drag-region className="flex shrink-0 items-center gap-2 px-1 select-none">
          <img src={appIcon} alt={t("app.name")} className="h-6 w-6 shrink-0 rounded object-contain" />
          <span data-tauri-drag-region className="text-md font-semibold whitespace-nowrap text-text-primary group-data-[fit~=3]/bar:hidden">
            {t("app.brandTitle")}
          </span>
          {/* 放不下时先收起署名，见 toolbarFit。The byline folds first, see toolbarFit. */}
          <span
            data-tauri-drag-region
            className="text-2xs whitespace-nowrap text-text-tertiary group-data-[fit~=1]/bar:hidden"
          >
            {t("app.byline")}
          </span>
        </span>
        {inBar("openFolder") && (
          <OpenFolderMenu
            recent={recent}
            onPick={pick}
            onOpenRecent={openRecent}
            onHome={onHome ? undefined : goHome}
            onReload={photoTools ? reloadFolder : undefined}
          />
        )}
        {inBar("home") && <IconButton
          icon={House}
          label={onHome && folder ? `${t("keys.backToPhotos")} (Esc)` : t("toolbar.home")}
          active={onHome}
          onClick={() => {
            // 已在主页时再点一次：回到还开着的照片。On the home page already: back to the open photos.
            if (onHome) {
              if (folder) setHome(false);
              return;
            }
            goHome();
          }}
        />}
        {culling.toolbarModes}
        {photoTools && (
          <SegmentedControl
            className="ml-4 shrink-0 group-data-[fit~=2]/bar:[&_button>span]:hidden group-data-[fit~=3]/bar:ml-0"
            value={view}
            onChange={(v) => {
              if (v === "compare") return enterCompare();
              const idx = selected ?? items[0];
              if (v === "loupe" && idx !== undefined) return openLoupe(idx);
              setView(v);
            }}
            options={[
              { id: "grid", label: `${t("view.grid")} G`, icon: LayoutGrid },
              { id: "loupe", label: `${t("view.loupe")} E`, icon: Square },
              { id: "compare", label: `${t("view.compare")} C`, icon: Columns2, disabled: photoItemsCount < 2 },
            ]}
          />
        )}
        <div data-tauri-drag-region className="ml-auto flex shrink-0 items-center gap-1.5 group-data-[fit~=3]/bar:gap-0.5">
          {folder?.review && !home && !statsOpen && <ReviewProgress folder={folder} onFinish={() => void startFinish(folder.review!.id)} />}
          {culling.toolbarStatus}
          {batches.length > 0 && (
            <button
              type="button"
              onClick={() => setBatchesOpen(true)}
              title={t("batches.title")}
              className="relative flex h-8 items-center gap-1.5 rounded-md bg-bg-tertiary px-2.5 text-xs font-medium text-text-primary transition-colors hover:bg-card-active"
            >
              <Inbox size={ICON.md} />
              <span>{t("batches.title")}</span>
              <span className="tabular flex h-4 min-w-4 items-center justify-center rounded-full bg-select px-1 text-xs font-semibold text-white">
                {batches.length}
              </span>
            </button>
          )}
          {photoTools && inBar("rating") && (
            <RatingButtons
              rating={selected !== null ? getMark(selected).rating : 0}
              disabled={rateable.length === 0 || marksLocked}
              onRate={(rating) => {
                if (fileOpBusy.current) return;
                rateable.forEach((i) => updateMark(i, { rating }));
                announceMarks();
              }}
            />
          )}
          {photoTools && view !== "grid" && inBar("overlays") && (
            <>
              <IconButton
                icon={Crosshair}
                label={`${t("settings.showFocusPoint")} (A)`}
                active={settings.showFocusPoint}
                onClick={() => updateSettings({ showFocusPoint: !settings.showFocusPoint })}
              />
              <IconButton
                icon={Contrast}
                label={`${t("histogram.clippingToggle")} (J)`}
                active={settings.showClipping}
                onClick={() => updateSettings({ showClipping: !settings.showClipping })}
              />
              {view === "loupe" && (
                <IconButton
                  icon={Info}
                  label={`${t("keys.infoOverlay")} (I · ${t(`loupe.infoOverlay.${settings.infoOverlay}`)})`}
                  active={settings.infoOverlay !== "off"}
                  onClick={() => updateSettings({ infoOverlay: cycleInfoOverlay(getSettings().infoOverlay) })}
                />
              )}
              <IconButton
                icon={Compass}
                className="group-data-[fit~=4]/bar:hidden"
                label={t("settings.showNavigator")}
                active={settings.showNavigator}
                onClick={() => updateSettings({ showNavigator: !settings.showNavigator })}
              />
            </>
          )}
          {photoTools && view !== "grid" && inBar("slideshow") && (
            <>
              <IconButton
                icon={Maximize2}
                label={`${t("keys.fullscreen")} (F)`}
                active={fullscreen}
                onClick={() => (fullscreen ? exitFullscreen() : enterFullscreen(view, selected ?? items[0] ?? null))}
              />
              <IconButton icon={Play} className="group-data-[fit~=4]/bar:hidden" label={t("menu.slideshow")} onClick={toggleSlideshow} />
              <IconButton
                icon={MonitorUp}
                className="group-data-[fit~=4]/bar:hidden"
                label={`${t("keys.secondScreen")} (D)`}
                active={secondScreen}
                onClick={toggleSecondScreen}
              />
            </>
          )}
          {photoTools && sendableCount > 0 && inBar("rotate") && (
            <>
              <IconButton
                icon={RotateCcw}
                className="group-data-[fit~=4]/bar:hidden"
                label={`${t("rotate.ccw")} (${IS_MAC ? "⌘[" : "Ctrl+["})`}
                onClick={() => void handleRotate(-1)}
              />
              <IconButton
                icon={RotateCw}
                className="group-data-[fit~=4]/bar:hidden"
                label={`${t("rotate.cw")} (${IS_MAC ? "⌘]" : "Ctrl+]"})`}
                onClick={() => void handleRotate(1)}
              />
            </>
          )}
          {photoTools && (
            <div className="flex items-center gap-1">
              <IconButton
                icon={Search}
                label={t("metaFilter.toolbarBtn")}
                active={metaFilterOpen || isMetaFilterActive(metaFilter)}
                onClick={() => {
                  setMetaFilterOpen((open) => {
                    const next = !open;
                    if (next && view !== "grid") setView("grid");
                    return next;
                  });
                }}
              />
              {!metaFilterOpen && isMetaFilterActive(metaFilter) && (
                <button
                  type="button"
                  onClick={() => setMetaFilter(EMPTY_META_FILTER)}
                  title={t("metaFilter.reset")}
                  className="inline-flex items-center gap-1 rounded-md bg-select/20 px-2 py-1 text-xs font-medium text-text-primary hover:bg-select/30 transition-colors tabular"
                >
                  <span>
                    {items.length}/{folder.entries.length}
                  </span>
                  <X size={ICON.xs} />
                </button>
              )}
            </div>
          )}
          {photoTools && inBar("sort") && <SortSelect value={sortOrder} onChange={setSortOrder} />}
          {photoTools && targets(sel).length > 0 && inBar("export") && (
            <IconButton
              icon={ImageDown}
              label={t("quickExport.toolbarBtn")}
              active={exportDialog !== null}
              disabled={sendableCount === 0}
              onClick={() => setExportDialog({ generation: folder.generation, indices: targets(sel) })}
            />
          )}
          {photoTools && targets(sel).length > 0 && inBar("metadata") && (
            <IconButton
              icon={Tag}
              label={t("exifEditor.toolbarBtn")}
              active={exifDialog !== null}
              onClick={() => setExifDialog({ generation: folder.generation, indices: targets(sel) })}
            />
          )}
          {photoTools && inBar("send") && (targets(sel).length > 0 || (IS_MAC && photoItemsCount > 0)) && (
            <Popover
              trigger={(isOpen, toggle) => (
                <IconButton
                  icon={Send}
                  label={t("send.sendTo")}
                  active={isOpen}
                  disabled={sendableCount === 0 && !(IS_MAC && photoItemsCount > 0)}
                  onClick={toggle}
                />
              )}
            >
              {(close) => (
                <div className="w-56">
                  {sendableCount > 0 && (
                    <EditorMenuList
                      editors={settings.editors ?? []}
                      count={sendableCount}
                      onPick={(ed) => {
                        close();
                        void handleSend(ed);
                      }}
                    />
                  )}
                  {HAS_APPLE_PHOTOS && photoItemsCount > 0 && (
                    <>
                      {sendableCount > 0 && <div className="my-1 border-t border-border-color" />}
                      <button
                        type="button"
                        onClick={() => {
                          close();
                          setApplePhotosDialog({
                            scope: sendableCount > 0 ? "selected" : "filtered",
                          });
                        }}
                        className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm text-text-primary hover:bg-bg-tertiary"
                      >
                        <ImagePlus size={ICON.sm} className="text-text-secondary" />
                        <span>{t("applePhotos.menuItem")}</span>
                      </button>
                    </>
                  )}
                </div>
              )}
            </Popover>
          )}
          {culling.toolbarPhoto}
          {photoTools && inBar("reload") && <IconButton icon={RefreshCw} label={t("toolbar.reload")} onClick={reloadFolder} />}
          {photoTools && recent.length > 0 && inBar("recent") && (
            <Popover
              trigger={(isOpen, toggle) => (
                <IconButton icon={History} className="group-data-[fit~=4]/bar:hidden" label={t("recent.title")} active={isOpen} onClick={toggle} />
              )}
            >
              {(close) => (
                <div className="flex w-80 flex-col gap-1">
                  <span className="px-2 text-xs font-semibold text-text-tertiary">{t("recent.title")}</span>
                  <RecentList
                    compact
                    recent={recent}
                    onOpen={(r) => {
                      close();
                      openRecent(r);
                    }}
                  />
                </div>
              )}
            </Popover>
          )}
          {inBar("panels") && (
            <>
              <IconButton
                icon={PanelLeft}
                label={t("keys.toggleLeftPanel")}
                active={layout.left}
                onClick={() => setLayout((s) => togglePane(s, "left"))}
              />
              {!onHome && (
                <IconButton
                  icon={PanelRight}
                  label={t("keys.toggleRightPanel")}
                  active={layout.right}
                  onClick={() => setLayout((s) => togglePane(s, "right"))}
                />
              )}
            </>
          )}
          {/* 看图版的全屏放在最右，网格里也有 / The viewer's fullscreen sits at the far right, in the grid too. */}
          {photoTools && inBar("panels") && inBar("fullscreen") && (
            <IconButton
              icon={Maximize2}
              label={`${t("keys.fullscreen")} (F)`}
              disabled={items.length === 0}
              onClick={() => enterFullscreen(view, selected ?? items[0] ?? null)}
            />
          )}
          {inBar("ingest") && <IconButton
            icon={Download}
            label={t(ingest?.parked ? "ingest.backToResult" : "ingest.toolbarBtn")}
            active={ingestOpen}
            onClick={() => void openIngest([])}
          />}
          {inBar("settings") && <IconButton
            icon={Settings2}
            label={t("toolbar.settings")}
            active={settingsPage !== null}
            onClick={() => setSettingsPage((p) => (p ? null : "general"))}
          />}
        </div>
      </header>
      )}

      {error && (
        <ErrorBanner
          className="shrink-0"
          message={error}
          onDismiss={() => setError(null)}
        />
      )}

      {culling.banner}

      {sendError && (
        <ErrorBanner
          className="shrink-0"
          message={sendError}
          onDismiss={() => setSendError(null)}
        />
      )}

      {sendProgress && (
        <div className="flex shrink-0 items-center gap-3 rounded-md bg-bg-secondary px-3 py-1.5 text-xs text-text-primary">
          <span className="shrink-0">
            {t("send.copying", {
              done: formatBytes(sendProgress.done),
              total: formatBytes(sendProgress.total),
            })}
          </span>
          <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-bg-tertiary">
            <div
              className="h-full bg-select transition-[width] duration-100"
              style={{
                width: `${sendProgress.total > 0 ? Math.min(100, (sendProgress.done / sendProgress.total) * 100) : 0}%`,
              }}
            />
          </div>
          <Button size="sm" variant="ghost" onClick={() => void sendCancel()}>
            {t("send.cancel")}
          </Button>
        </div>
      )}

      <FileOpProgressBar />

      {newVersion && settings.autoCheckUpdates && (
        <div className="flex shrink-0 items-center gap-2 rounded-md bg-bg-secondary px-3 py-1.5 text-xs text-text-primary">
          <span className="min-w-0 flex-1 truncate">{t("update.availableTitle", { version: `v${newVersion}` })}</span>
          <Button size="sm" variant="primary" onClick={openUpdateDialog}>
            {t("update.view")}
          </Button>
          <IconButton
            icon={X}
            label={t("update.dismissVersion")}
            size="sm"
            onClick={() => {
              updateSettings({ dismissedUpdate: newVersion });
              setNewVersion(null);
            }}
          />
        </div>
      )}

      {fileOpNotice && (
        <div className="flex shrink-0 items-center justify-between gap-2 rounded-md bg-bg-secondary px-3 py-1.5 text-xs text-text-primary">
          <span>{fileOpNotice}</span>
          <IconButton icon={X} label={t("send.dismiss")} size="sm" onClick={() => setFileOpNotice(null)} />
        </div>
      )}

      {marksNotice && view !== "grid" && (
        <div className="flex shrink-0 items-center justify-between gap-2 rounded-md bg-bg-secondary px-3 py-1.5 text-xs text-success">
          <span>{marksNotice}</span>
          <IconButton icon={X} label={t("send.dismiss")} size="sm" onClick={() => setMarksNotice(null)} />
        </div>
      )}

      {sendBanner && (
        <div className="flex shrink-0 items-center gap-2 rounded-md bg-bg-secondary px-3 py-1.5 text-xs text-text-primary">
          <span className="shrink-0 font-medium">{t("send.stagedDone", { editor: sendBanner.editor })}</span>
          <span className="min-w-0 flex-1 truncate text-text-secondary" title={sendBanner.batchPath}>
            {sendBanner.batchPath}
          </span>
          <Button
            size="sm"
            variant="secondary"
            icon={Copy}
            onClick={() => {
              void navigator.clipboard.writeText(sendBanner.batchPath);
              setSendBanner((b) => (b ? { ...b, copied: true } : null));
            }}
          >
            {sendBanner.copied ? t("send.copied") : t("send.copyPath")}
          </Button>
          <Button size="sm" variant="secondary" icon={FolderOpen} onClick={() => void reveal(sendBanner.batchPath)}>
            {t("send.reveal")}
          </Button>
          <IconButton icon={X} label={t("send.dismiss")} size="sm" onClick={() => setSendBanner(null)} />
        </div>
      )}

      <Workspace
        layout="lightroom"
        showLeft={!fullscreen && layout.left && !statsOpen}
        showRight={!fullscreen && layout.right && !statsOpen && (HAS_CULLING || !onHome)}
        leftWidth={settings.panelLeftWidth}
        rightWidth={settings.panelRightWidth}
        onLeftWidthChange={(panelLeftWidth) => updateSettings({ panelLeftWidth })}
        onRightWidthChange={(panelRightWidth) => updateSettings({ panelRightWidth })}
        rightHandle={HAS_CULLING || !onHome}
        handles={!fullscreen && !inFocus(layout) && !statsOpen}
        onToggleLeft={() => setLayout((s) => togglePane(s, "left"))}
        onToggleRight={() => setLayout((s) => togglePane(s, "right"))}
        left={
          <div data-tour="sidebar-folders" className="h-full">
          <FolderPanel
            showHidden={settings.showHidden}
            driveSpeed={settings.driveSpeed}
            current={folder?.root ?? null}
            treeVersion={treeVersion}
            cards={cards}
            onIngestCard={(p) => void openIngest([p])}
            onEjectCard={(p) => {
              void ingestEject(p)
                .then(refreshCards)
                .catch((e) => setSendError(errorText(e)));
            }}
            onOpen={openAt}
            onFoldersRenamed={(pairs) => {
              if (!folder) return;
              const updated = pairs.map(([from, to]) => replacePathPrefix(folder.root, from, to)).find(Boolean);
              if (updated) {
                void load(updated, recursive, { refresh: true, keepPos: Math.max(0, selectedPos) });
              } else if (pairs.some(([from]) => insideFolder(from, folder, recursive))) {
                void load(folder.root, recursive, { refresh: true, keepPos: Math.max(0, selectedPos) });
              }
            }}
            onFolderDeleted={(deletedPath) => {
              if (!folder) return;
              if (folderRoots(folder).every((r) => within(r, deletedPath))) {
                setFolder(null);
                setSel(EMPTY);
                setCmp(null);
                setView("grid");
              } else if (insideFolder(deletedPath, folder, recursive) || folderRoots(folder).some((r) => within(r, deletedPath))) {
                void load(folder.root, recursive, { refresh: true, keepPos: Math.max(0, selectedPos) });
              }
            }}
            onDropPhotos={(indices, dest, mode) => void runMoveOrCopy(mode, indices, dest, "rename")}
            {...culling.folderProps}
            topSlot={
              folder &&
              !home &&
              view !== "grid" &&
              selected !== null &&
              !folder.entries[selected]?.isVideo ? (
                <Navigator
                  variant="docked"
                  generation={folder.generation}
                  idx={selected}
                  rotVersion={rotVersion}
                  viewport={navViewport}
                  zoom={zoom}
                  onPan={handleNavPan}
                  onZoom={handleNavZoom}
                  fitsBird={loupeFitsBird}
                  onFitWindow={fitWindow}
                  onClose={() => updateSettings({ showNavigator: false })}
                />
              ) : null
            }
            collectionsSlot={
              <CollectionsSection
                activeCollectionId={activeCollectionId}
                selectedPaths={
                  folder
                    ? targets(sel)
                        .map((i) => folder.entries[i])
                        .filter((e): e is NonNullable<typeof e> => Boolean(e))
                        .map((e) => fullPathOfEntry(folder.root, e.rel))
                    : []
                }
                onOpenCollection={(id) => void openCollectionById(id)}
                onDropPhotos={(colId, indices) => {
                  if (!folder) return;
                  const paths = indices
                    .map((i) => folder.entries[i])
                    .filter((e): e is NonNullable<typeof e> => Boolean(e))
                    .map((e) => fullPathOfEntry(folder.root, e.rel));
                  if (paths.length === 0) return;
                  const added =
                    colId === QUICK_COLLECTION_ID
                      ? addToQuickCollection(paths)
                      : addToNamedCollection(colId, paths);
                  if (added > 0) {
                    const label =
                      colId === QUICK_COLLECTION_ID
                        ? t("collections.quick")
                        : (getCollectionName(colId) ?? t("collections.title"));
                    setFileOpNotice(t("collections.addedToNamed", { count: added, name: label }));
                    if (activeCollectionId === colId) {
                      void openCollectionById(colId, { refresh: true, keepPos: Math.max(0, selectedPos) });
                    }
                  }
                }}
                onCollectionDeleted={(id) => {
                  if (activeCollectionId === id) {
                    setFolder(null);
                    setSel(EMPTY);
                    setCmp(null);
                    setView("grid");
                  }
                }}
              />
            }
          />
          </div>
        }
        center={
          statsOpen ? (
            culling.renderPage(appDialogOpen)
          ) : !home && folder && view === "compare" && cmp ? (
            <div className="flex h-full flex-col">
              <div className="min-h-0 flex-1">
                <Compare
                  generation={folder.generation}
                  entries={folder.entries}
                  items={items}
                  indices={cmp.indices}
                  active={cmp.active}
                  onActivate={(active) => active !== cmp.active && applyCmp({ ...cmp, active })}
                  onRemove={(slot) => applyCmp(removeCompareSlot(cmp, slot))}
                  zoom={zoom}
                  onZoom={setZoom}
                  ownsThumbRange={fullscreen || !layout.filmstrip}
                  marksVersion={marksVersion + rotVersion}
                  onContext={onContext}
                  showFocusPoint={settings.showFocusPoint}
                  clipHighlights={settings.showClipping || clipHover === "highlights"}
                  clipShadows={settings.showClipping || clipHover === "shadows"}
                  rotVersion={rotVersion}
                  panRef={navPanRef}
                  zoomRef={navZoomRef}
                  onViewport={handleNavViewport}
                  floatingNav={
                    settings.showNavigator &&
                    (fullscreen || !layout.left) &&
                    navViewport.canPan &&
                    selected !== null &&
                    !folder.entries[selected]?.isVideo ? (
                      <Navigator
                        variant="floating"
                        generation={folder.generation}
                        idx={selected}
                        rotVersion={rotVersion}
                        viewport={navViewport}
                        onPan={handleNavPan}
                        onZoom={handleNavZoom}
                        fitsBird={loupeFitsBird}
                        onFitWindow={fitWindow}
                        onClose={() => updateSettings({ showNavigator: false })}
                      />
                    ) : null
                  }
                />
              </div>
              {!fullscreen && layout.filmstrip && (
                <Filmstrip
                  generation={folder.generation}
                  entries={folder.entries}
                  items={items}
                  pos={selectedPos}
                  partnerPos={
                    cmp.indices.length === 2
                      ? items.indexOf(cmp.active === 0 ? cmp.indices[1] : cmp.indices[0])
                      : -1
                  }
                  onSelect={(idx) => onCompareFilm(idx)}
                  onContext={onContext}
                  stackTiles={stackedTiles}
                  marksVersion={marksVersion + rotVersion}
                />
              )}
            </div>
          ) : folder && !home && view !== "grid" ? (
            <div className="flex h-full flex-col">
              <div className="min-h-0 flex-1">
                <Loupe
                  generation={folder.generation}
                  entries={folder.entries}
                  items={reachItems}
                  pos={reachPos}
                  position={loupePosition}
                  mark={selected !== null ? getMark(selected) : getMark(-1)}
                  zoom={zoom}
                  onZoom={setZoom}
                  ownsThumbRange={fullscreen || !layout.filmstrip}
                  onShown={onLoupeShown}
                  samePhoto={samePhoto}
                  onContext={onContext}
                  showFocusPoint={settings.showFocusPoint}
                  clipHighlights={settings.showClipping || clipHover === "highlights"}
                  clipShadows={settings.showClipping || clipHover === "shadows"}
                  infoOverlay={settings.infoOverlay}
                  sp={sp && selected !== null ? (sp.records[selected] ?? null) : null}
                  birdTokenOf={culling.hasBirdCrops ? birdTokenOf : undefined}
                  slideshow={slideshow}
                  dialogOpen={appDialogOpen || settingsPage !== null}
                  rotVersion={rotVersion}
                  onOpenVideo={openVideoExternal}
                  panRef={navPanRef}
                  zoomRef={navZoomRef}
                  onViewport={handleNavViewport}
                  floatingNav={
                    settings.showNavigator &&
                    (fullscreen || !layout.left) &&
                    navViewport.canPan &&
                    selected !== null &&
                    !folder.entries[selected]?.isVideo ? (
                      <Navigator
                        variant="floating"
                        generation={folder.generation}
                        idx={selected}
                        rotVersion={rotVersion}
                        viewport={navViewport}
                        onPan={handleNavPan}
                        onZoom={handleNavZoom}
                        fitsBird={loupeFitsBird}
                        onFitWindow={fitWindow}
                        onClose={() => updateSettings({ showNavigator: false })}
                      />
                    ) : null
                  }
                />
              </div>
              {!fullscreen && layout.filmstrip && (
                <Filmstrip
                  generation={folder.generation}
                  entries={folder.entries}
                  items={items}
                  pos={selectedPos}
                  selection={sel.set}
                  reach={reachItems}
                  onSelect={onPick}
                  onContext={onContext}
                  stackTiles={stackedTiles}
                  onToggleStack={toggleStack}
                  marksVersion={marksVersion + rotVersion}
                />
              )}
            </div>
          ) : folder && !home ? (
            <GridPanel
              folder={folder}
              items={items}
              counts={counts}
              filter={filter}
              onFilter={changeFilter}
              sortOrder={sortOrder}
              onSortOrder={setSortOrder}
              recursive={recursive}
              onRecursive={onRecursive}
              cellSize={cellSize}
              onCellSize={setCellSize}
              scrollRef={scrollRef}
              selected={selected}
              selectedPos={selectedPos}
              selection={sel.set}
              onPick={onPick}
              onContext={onContext}
              onOpen={(idx) => {
                if (folder.entries[idx]?.isVideo) {
                  openVideoExternal(idx);
                  return;
                }
                openLoupe(idx);
              }}
              onColumns={onColumns}
              marksVersion={marksVersion + rotVersion}
              statusNotice={marksNotice}
              onThumbLoaded={onThumbLoaded}
              onFirstScreen={onFirstScreen}
              pendingBatches={
                batches.filter(
                  (b) =>
                    !b.broken &&
                    b.sourceRoot &&
                    (b.sourceRoot === diskRoot || insideFolder(b.sourceRoot, folder, recursive)),
                ).length
              }
              onOpenBatches={() => setBatchesOpen(true)}
              {...culling.gridProps}
              spSpecies={spSpecies}
              metaFilterOpen={metaFilterOpen}
              metaFilterActive={isMetaFilterActive(metaFilter)}
              // 顶栏已有排序和筛选时，网格上方不再重复 / Not repeated above the grid when the top bar has them.
              hideSort={inBar("sort")}
              onToggleMetaFilter={inBar("sort") ? undefined : () => setMetaFilterOpen((v) => !v)}
              burstControl={{
                enabled: settings.burstStackEnabled,
                fps: settings.burstFps,
                minCount: settings.burstMinCount,
                stackCount: burstStacks.length,
                stackedPhotoCount,
                culledCount,
                otherCount,
                loading: capturesReading,
                onToggleEnabled: (enabled) => updateSettings({ burstStackEnabled: enabled }),
                onChangeFps: (burstFps) => updateSettings({ burstFps }),
                onChangeMinCount: (burstMinCount) => updateSettings({ burstMinCount }),
                onExpandAll: expandAllStacks,
                onCollapseAll: collapseAllStacks,
              }}
              stackTiles={stackedTiles}
              onToggleStack={toggleStack}
              collectionTitle={virtualTitle}
              inQuickCollection={inQuickCollection}
              metaFilterSlot={
                metaFilterOpen ? (
                  <MetadataFilterBar
                    entries={folder.entries}
                    metaList={metaIndex && metaIndex.gen === folder.generation ? metaIndex.items : null}
                    loading={metaIndexLoading}
                    spRecords={sp?.records ?? null}
                    value={metaFilter}
                    onChange={setMetaFilter}
                    matchedCount={items.length}
                    onClose={() => setMetaFilterOpen(false)}
                    onLoadFocusDistances={handleLoadFocusDistances}
                    loadingDistances={loadingDistances}
                    distancesLoaded={distancesLoadedGen === folder.generation}
                  />
                ) : null
              }
            />
          ) : (
            culling.renderHome(tipsBar, reviewCard) ?? <Welcome
              recent={recent}
              onOpen={openRecent}
              onPick={pick}
              tipsBar={tipsBar}
              {...(!HAS_CULLING && {
                cards,
                onIngest: (sources: string[]) => void openIngest(sources),
                onSettings: () => setSettingsPage("general"),
                review: reviewCard,
              })}
            />
          )
        }
        right={
          !statsOpen && (home || !folder) ? (
            <HomeRightPanel
              {...culling.homePanelProps}
              recent={recent}
              onOpenRecent={openRecent}
              onOpenIngest={() => void openIngest([])}
            />
          ) : (
            <InfoPanel
              generation={folder?.generation ?? 0}
              idx={entry ? selected : null}
              entry={entry}
              mark={selected !== null ? getMark(selected) : getMark(-1)}
              {...culling.infoProps}
              rotVersion={rotVersion}
              clippingEnabled={settings.showClipping}
              onToggleClipping={() => updateSettings({ showClipping: !settings.showClipping })}
              onHoverClipping={setClipHover}
              onOpenExifEditor={
                folder && targets(sel).length > 0
                  ? () => setExifDialog({ generation: folder.generation, indices: targets(sel) })
                  : undefined
              }
            />
          )
        }
        overlay={settings.devHud ? <DevHud timing={timing} bench={bench} /> : null}
      />
      {!fullscreen && settings.shortcutBar && !inFocus(layout) && (
        <ShortcutBar
          view={culling.pageView ?? (!folder || home ? "empty" : view === "compare" && !cmp ? "loupe" : view)}
          canCompare={photoItemsCount >= 2}
          hasItems={items.length > 0}
          hasRecent={recent.length > 0}
          hasFolder={folder !== null}
          hasBirdCrops={culling.hasBirdCrops}
          canAnimate={animationAvailable && photoItemsCount >= 2}
          hasStacks={burstStacks.length > 0}
          escBack={!!folder?.species}
        />
      )}
      {ctxMenu && folder && (() => {
        const fullOf = (idx: number) => fullPathOfEntry(folder.root, folder.entries[idx].rel);
        const idxs = targets(sel);
        const sendable = filterSendableIndices(idxs, folder.entries);
        const paths = idxs.filter((i) => folder.entries[i]).map(fullOf);
        const activePath = selected !== null && folder.entries[selected] ? fullOf(selected) : paths[0] ?? null;
        const activeStack = selected !== null ? stackByMember.get(selected) ?? null : null;
        const quickSet = new Set(collections.quick);
        const allInQuick = paths.length > 0 && paths.every((p) => quickSet.has(p));
        const isCol = isCollectionRoot(folder.root);
        return (
          <SendContextMenu
            x={ctxMenu.x}
            y={ctxMenu.y}
            editors={settings.editors ?? []}
            count={sendable.length}
            canSend={sendable.length > 0}
            paths={paths}
            activePath={activePath}
            collectionMenu={
              paths.length > 0
                ? {
                    inQuick: allInQuick,
                    onToggleQuick: () => handleToggleQuickForSelection(idxs),
                    named: collections.named.map((c) => ({ id: c.id, name: c.name })),
                    onAddToNamed: (colId) => {
                      const added = addToNamedCollection(colId, paths);
                      if (added > 0) {
                        const label = getCollectionName(colId) ?? t("collections.title");
                        setFileOpNotice(t("collections.addedToNamed", { count: added, name: label }));
                        if (activeCollectionId === colId) {
                          void openCollectionById(colId, { refresh: true, keepPos: Math.max(0, selectedPos) });
                        }
                      }
                    },
                    onRemoveFromCurrent:
                      isCol && activeCollectionId
                        ? () => {
                            const removed =
                              activeCollectionId === QUICK_COLLECTION_ID
                                ? removeFromQuickCollection(paths)
                                : removeFromNamedCollection(activeCollectionId, paths);
                            if (removed > 0) {
                              setFileOpNotice(t("collections.removedCurrent", { count: removed }));
                              void openCollectionById(activeCollectionId, {
                                refresh: true,
                                keepPos: Math.max(0, selectedPos),
                              });
                            }
                          }
                        : undefined,
                  }
                : undefined
            }
            speciesMenu={culling.speciesMenu}
            burstStack={
              activeStack
                ? {
                    count: activeStack.members.length,
                    compareCount: Math.min(6, activeStack.members.length),
                    expanded: expandedStacks.has(activeStack.id),
                    onToggleExpand: () => toggleStack(activeStack.id),
                    onSelectAll: () => selectStackAll(activeStack),
                    onCompare: () => {
                      const chosen = pickStackCompareIndices(activeStack, 6);
                      applyCmp({ indices: chosen, active: 0 });
                      setZoom((z) => (z === "fit" ? 1 : z));
                      setView("compare");
                    },
                    onKeepCoverRejectOthers: marksLocked
                      ? undefined
                      : () => {
                          const others = activeStack.members.filter((m) => m !== activeStack.coverIndex);
                          for (const m of others) updateMark(m, { flag: "reject" });
                          setFileOpNotice(t("burstStack.rejectedOthers", { count: others.length }));
                        },
                  }
                : undefined
            }
            onPick={(ed) => void handleSend(ed)}
            onApplePhotos={
              HAS_APPLE_PHOTOS && (sendable.length > 0 || photoItemsCount > 0)
                ? () =>
                    setApplePhotosDialog({
                      scope: sendable.length > 0 ? "selected" : "filtered",
                    })
                : undefined
            }
            onExport={sendable.length > 0 ? () => setExportDialog({ generation: folder.generation, indices: idxs }) : undefined}
            onAnimation={animationAvailable && sendable.length > 0 ? () => openAnimation(sendable) : undefined}
            onEditMeta={() => setExifDialog({ generation: folder.generation, indices: idxs })}
            onRename={() => setRenameDialog({ generation: folder.generation, indices: idxs })}
            onRotate={sendable.length > 0 ? (d) => void handleRotate(d, sendable) : undefined}
            onMove={() => setFileOpDialog({ kind: "move", indices: idxs })}
            onCopy={() => setFileOpDialog({ kind: "copy", indices: idxs })}
            onTrash={askTrash}
            onStitch={culling.stitchSelection}
            onIdentify={
              activePath && sendable.length > 0
                ? () => culling.identifyPhoto(activePath)
                : undefined
            }
            onRecordToAtlas={
              activePath && sendable.length > 0 && culling.recordToAtlas
                ? () => culling.recordToAtlas?.(sendable.map(fullOf))
                : undefined
            }
            identifyDisabled={!culling.canIdentify}
            identifyTooltip={t("birdid.engineUnsupported")}
            onClose={() => setCtxMenu(null)}
          />
        );
      })()}
      {culling.dialogs.photo}
      {exifDialog && folder && exifDialog.generation === folder.generation && (
        <ExifEditorDialog
          generation={exifDialog.generation}
          indices={exifDialog.indices}
          entryNames={exifDialog.indices.map((i) => {
            const rel = folder.entries[i]?.rel;
            return rel ? (rel.split(/[\\/]/).pop() ?? rel) : `#${i + 1}`;
          })}
          spRecords={sp?.records ?? null}
          beforeApply={() => assertPhotosFree(pathsOf(exifDialog.indices))}
          onClose={() => setExifDialog(null)}
          onApplied={(res: MetaApplyResult) => {
            setRotVersion((v) => v + 1);
            if (res.failed.length > 0) {
              setFileOpNotice(
                t("exifEditor.appliedPartial", { written: res.written, failed: res.failed.length }),
              );
            } else if (res.written > 0) {
              setFileOpNotice(t("exifEditor.appliedToast", { count: res.written }));
            }
          }}
        />
      )}
      {culling.dialogs.species}
      {renameDialog && folder && renameDialog.generation === folder.generation && (
        <BatchRenameDialog
          generation={renameDialog.generation}
          indices={renameDialog.indices}
          entries={folder.entries}
          spRecords={sp?.records ?? null}
          beforeApply={async () => {
            assertPhotosFree(pathsOf(renameDialog.indices));
            // Star changes still queued carry the old file names.
            await culling.flushWriteback();
          }}
          onClose={() => setRenameDialog(null)}
          onRenamed={(report: RenameReport) => {
            if (report.renamedEntries > 0) {
              movePhotosInCollections(report.undoPairs);
              if (activeCollectionId) {
                void openCollectionById(activeCollectionId, { refresh: true, keepPos: Math.max(0, selectedPos) });
              } else {
                void load(folder.root, recursive, { refresh: true, keepPos: selectedPos });
              }
              if (report.undoPairs.length > 0) {
                setRenameUndoBanner({
                  entries: report.renamedEntries,
                  files: report.renamedFiles,
                  pairs: report.undoPairs,
                });
              }
            }
            if (report.recordsError !== null) {
              setSendError(t("batchRename.recordsFailed", { detail: report.recordsError }));
            }
            if (report.failed.length > 0) {
              setFileOpNotice(
                t("batchRename.appliedPartial", {
                  renamed: report.renamedEntries,
                  failed: report.failed.length,
                }),
              );
            }
          }}
        />
      )}
      {finishing !== null && folder?.review?.id === finishing && (
        <ReviewFinishDialog
          key={finishing}
          review={folder.review}
          showHidden={settings.showHidden}
          cull={culling.reviewCull}
          next={
            marksReadyGen === folder.generation
              ? nextGroups(folder, (i) => getMark(i).flag, (i) => sp?.records[i]?.picked ?? false, collections.quick)
              : null
          }
          editors={settings.editors ?? []}
          sendError={sendError}
          sending={
            sendProgress && t("send.copying", { done: formatBytes(sendProgress.done), total: formatBytes(sendProgress.total) })
          }
          onCancelSend={() => void sendCancel()}
          onRun={runFinish}
          onView={viewFromFinish}
          onSend={(editor, indices) => void handleSend(editor, indices)}
          onExport={(indices) => setExportDialog({ generation: folder.generation, indices })}
          covered={exportDialog !== null}
          onDone={() => {
            setFinishing(null);
            void reviewRemove(finishing).then(goHome).catch((e) => setError(errorText(e)));
          }}
          onClose={() => setFinishing(null)}
        />
      )}
      {exportDialog && folder && exportDialog.generation === folder.generation && (
        <QuickExportDialog
          generation={exportDialog.generation}
          folderRoot={diskRoot}
          indices={exportDialog.indices}
          entries={folder.entries}
          spRecords={sp?.records ?? null}
          onClose={() => setExportDialog(null)}
        />
      )}
      {animationDialog && folder && animationDialog.generation === folder.generation && (
        <AnimationDialog
          generation={animationDialog.generation}
          indices={animationDialog.indices}
          entries={folder.entries}
          spRecords={sp?.records ?? null}
          onClose={() => setAnimationDialog(null)}
        />
      )}
      {HAS_APPLE_PHOTOS && applePhotosDialog && folder && (() => {
        const toInputs = (idxs: readonly number[]): PhotoMetadataInput[] =>
          filterSendableIndices(idxs, folder.entries).map((idx) => ({
            path: fullPathOfEntry(folder.root, folder.entries[idx].rel),
            sp: sp?.records[idx] ?? null,
            mark: getMark(idx) ?? null,
          }));
        return (
          <ApplePhotosDialog
            rootDir={folder.review ? batchName(folder.review.dirs) : (speciesOfRoot(folder.root)?.title ?? folder.root)}
            selectedPhotos={toInputs(targets(sel))}
            filteredPhotos={toInputs(items)}
            defaultScope={applePhotosDialog.scope}
            onClose={() => setApplePhotosDialog(null)}
          />
        );
      })()}
      {renameUndoBanner && folder && (
        <div className="fixed bottom-10 left-1/2 z-40 flex -translate-x-1/2 items-center gap-3 rounded-lg border border-border-color bg-bg-secondary px-4 py-2.5 text-sm text-text-primary shadow-lg">
          <span>
            {t("batchRename.doneBanner", {
              entries: renameUndoBanner.entries,
              files: renameUndoBanner.files,
            })}
          </span>
          <button
            type="button"
            disabled={renameUndoBanner.busy}
            onClick={() => {
              const pairs = renameUndoBanner.pairs;
              if (refuseIfLocked(pairs.map(([, now]) => now))) return;
              setRenameUndoBanner((b) => (b ? { ...b, busy: true } : null));
              void renameUndo(pairs, engineConfig())
                .then((recordsError) => {
                  setRenameUndoBanner(null);
                  movePhotosInCollections(pairs.map(([old, now]) => [now, old]));
                  if (recordsError !== null) {
                    setSendError(t("batchRename.recordsFailed", { detail: recordsError }));
                  }
                  setFileOpNotice(t("batchRename.undoneToast"));
                  if (activeCollectionId) {
                    void openCollectionById(activeCollectionId, { refresh: true, keepPos: Math.max(0, selectedPos) });
                  } else {
                    void load(folder.root, recursive, { refresh: true, keepPos: selectedPos });
                  }
                })
                .catch((e) => {
                  setRenameUndoBanner(null);
                  const detail = renameErrorText(e);
                  setError(i18n.t("error.renameUndoFailed", { detail }));
                });
            }}
            className="rounded-md bg-select px-2.5 py-1 text-xs font-medium text-white hover:opacity-90 disabled:opacity-50"
          >
            {t("batchRename.undoBtn")}
          </button>
          <button
            type="button"
            onClick={() => setRenameUndoBanner(null)}
            className="rounded p-1 text-text-tertiary hover:bg-surface hover:text-text-primary"
            aria-label={t("exifEditor.close")}
          >
            <X size={ICON.sm} />
          </button>
        </div>
      )}
      {fileOpDialog && folder && fileOpDialog.kind === "move" && (
        <MoveCopyDialog
          mode="move"
          count={fileOpDialog.indices.length}
          currentRoot={diskRoot}
          onConfirm={(dest, policy) => void runMoveOrCopy("move", fileOpDialog.indices, dest, policy)}
          onClose={() => setFileOpDialog(null)}
        />
      )}
      {fileOpDialog && folder && fileOpDialog.kind === "copy" && (
        <MoveCopyDialog
          mode="copy"
          count={fileOpDialog.indices.length}
          currentRoot={diskRoot}
          onConfirm={(dest, policy) => void runMoveOrCopy("copy", fileOpDialog.indices, dest, policy)}
          onClose={() => setFileOpDialog(null)}
        />
      )}
      {fileOpDialog && fileOpDialog.kind === "trash" && (
        <TrashPhotosConfirm
          count={fileOpDialog.indices.length}
          stacks={fileOpDialog.stacks}
          wholeCount={fileOpDialog.whole.length}
          onConfirm={() => void runTrashPhotos(fileOpDialog.indices)}
          onConfirmWhole={() => void runTrashPhotos(fileOpDialog.whole)}
          onClose={() => setFileOpDialog(null)}
        />
      )}
      {fileOpDialog && fileOpDialog.kind === "perm" && (
        <PermanentDeletePhotosDialog
          failures={fileOpDialog.failures}
          onConfirm={(paths) => void runPermDeletePaths(paths)}
          onClose={() => setFileOpDialog(null)}
        />
      )}
      {ingest !== null && (
        <IngestDialog
          key={ingest.id}
          culling={culling}
          initialSources={ingest.sources}
          cards={cards}
          onRefreshCards={refreshCards}
          onOpenFolder={(dest) => {
            setTreeVersion((v) => v + 1);
            void load(dest, true);
          }}
          hidden={ingest.parked !== null}
          returnMode={ingest.returnMode}
          onPark={(parked) => setIngest((s) => s && { ...s, parked })}
          onRestart={() => newIngest([])}
          onClose={() => setIngest(null)}
        />
      )}
      {batchesOpen && (
        <BatchesDialog
          batches={batches}
          onClose={() => setBatchesOpen(false)}
          onWrittenBack={(srcRoot) => {
            if (folder && (srcRoot === diskRoot || insideFolder(srcRoot, folder, recursive))) {
              void load(folder.root, recursive);
            }
          }}
        />
      )}
      {culling.dialogs.exports}
      {culling.dialogs.video}
      {helpOpen && (
        <HelpDialog
          onClose={() => setHelpOpen(false)}
          {...culling.helpProps}
          onCheckUpdates={openUpdateDialog}
          onOpenIngest={() => void openIngest([])}
          onOpenSettings={() => setSettingsPage("general")}
        />
      )}
      {culling.dialogs.intro}
      {settingsPage && (
        <SettingsWindow
          page={settingsPage}
          onPage={setSettingsPage}
          onClose={() => setSettingsPage(null)}
          onCheckUpdates={openUpdateDialog}
          {...culling.settingsProps}
          general={
            <>
              <SettingRow label={t("settings.language")}>
                <SegmentedControl
                  options={LANGUAGES.map((l) => ({ id: l.id, label: l.label }))}
                  value={i18n.language as Language}
                  onChange={setLanguage}
                />
              </SettingRow>
              <SettingRow label={t("settings.theme")}>
                <SegmentedControl
                  options={[
                    { id: "dark", label: t("settings.themeDark") },
                    { id: "grey", label: t("settings.themeGrey") },
                  ]}
                  value={settings.theme}
                  onChange={(theme) => updateSettings({ theme })}
                />
              </SettingRow>
              <StartupModeSetting onChange={culling.onStartupMode} />
              <SettingRow label={t("settings.uiSize")}>
                <SegmentedControl
                  options={[
                    { id: "standard", label: t("settings.uiSizeStandard") },
                    { id: "large", label: t("settings.uiSizeLarge") },
                    { id: "xlarge", label: t("settings.uiSizeXLarge") },
                  ]}
                  value={settings.uiSize}
                  onChange={(uiSize) => updateSettings({ uiSize })}
                />
              </SettingRow>
              <Switch
                checked={settings.showHidden}
                onChange={(showHidden) => {
                  updateSettings({ showHidden });
                  // A subfolder scan may now include or drop hidden folders.
                  if (folder && recursive) void load(folder.root, recursive);
                }}
                label={t("settings.showHidden")}
              />
              <Switch
                checked={settings.showExports}
                onChange={(showExports) => {
                  updateSettings({ showExports });
                  // A subfolder scan may now include or drop export folders.
                  if (folder && recursive) void load(folder.root, recursive);
                }}
                label={t("settings.showExports")}
              />
              <Switch
                checked={settings.driveSpeed}
                onChange={(driveSpeed) => updateSettings({ driveSpeed })}
                label={t("settings.driveSpeed")}
              />
              <ThumbCacheSettings />
              <Switch
                checked={settings.showFocusPoint}
                onChange={(showFocusPoint) => updateSettings({ showFocusPoint })}
                label={t("settings.showFocusPoint")}
              />
              <Switch
                checked={settings.showNavigator}
                onChange={(showNavigator) => updateSettings({ showNavigator })}
                label={t("settings.showNavigator")}
              />
              <BirdCropSetting />
              <Switch
                checked={settings.autoAdvance}
                onChange={(autoAdvance) => updateSettings({ autoAdvance })}
                label={t("settings.autoAdvance")}
              />
              <Switch
                checked={settings.autoRefresh}
                onChange={(autoRefresh) => updateSettings({ autoRefresh })}
                label={t("settings.autoRefresh")}
              />
              <Switch
                checked={settings.reviewEnabled}
                onChange={(reviewEnabled) => updateSettings({ reviewEnabled })}
                label={t("settings.reviewEnabled")}
              />
              <SettingRow label={t("settings.slideshowSeconds")}>
                <SegmentedControl
                  options={["2", "4", "6", "10"].map((id) => ({ id, label: t("settings.seconds", { count: Number(id) }) }))}
                  value={String(settings.slideshowSeconds)}
                  onChange={(v) => updateSettings({ slideshowSeconds: Number(v) })}
                />
              </SettingRow>
              {HAS_CULLING && (
                <Switch
                  checked={settings.showSplash}
                  onChange={(showSplash) => updateSettings({ showSplash })}
                  label={t("settings.showSplash")}
                />
              )}
              <Switch
                checked={settings.showHomeTips}
                onChange={(showHomeTips) => updateSettings({ showHomeTips })}
                label={t("settings.showHomeTips")}
              />
              <Switch
                checked={settings.shortcutBar}
                onChange={(shortcutBar) => updateSettings({ shortcutBar })}
                label={t("settings.shortcutBar")}
              />
              <Switch
                checked={settings.showToolbarLabels}
                onChange={(showToolbarLabels) => updateSettings({ showToolbarLabels })}
                label={t("settings.showToolbarLabels")}
              />
              <div className="h-px bg-border-color" />
              <Switch checked={settings.devHud} onChange={(devHud) => updateSettings({ devHud })} label={t("settings.devHud")} />
              {settings.devHud && (
                <Button size="sm" onClick={runBench} disabled={!folder || bench === "running"}>
                  {t("settings.scrollTest")}
                </Button>
              )}
            </>
          }
          apps={
            <>
              <EditorsSettings pendingBatches={batches.filter((b) => !b.broken).length} />
              <CullingAppSettings />
            </>
          }
        />
      )}
      {/* 能从设置、帮助里打开：同层的弹窗后画的在上面。Opens from Settings and Help: last drawn is on top. */}
      {updateDialogOpen && <UpdateCheckDialog onClose={() => setUpdateDialogOpen(false)} />}
      {culling.dialogs.top}
    </div>
  );
}
