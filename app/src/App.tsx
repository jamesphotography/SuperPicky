import { errorText } from "./errorText";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { listenSafe } from "./tauriListen";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open } from "@tauri-apps/plugin-dialog";
import { useTranslation } from "react-i18next";
import { BarChart3, Bird, Columns2, Compass, Contrast, Copy, Crosshair, Download, FolderOpen, History, House, ImageDown, ImagePlus, Images, Inbox, Info, LayoutGrid, Maximize2, MonitorUp, PanelsLeftRight, Play, RefreshCw, RotateCcw, RotateCw, Search, Send, Settings2, Sparkles, Square, Tag, X } from "lucide-react";
import clsx from "clsx";
import { emitTo } from "@tauri-apps/api/event";
import { CLOSED_EVENT, KEY_EVENT, PHOTO_EVENT, READY_EVENT, setSecondScreen, type SecondScreenPhoto } from "./secondScreen";
import appIcon from "./assets/app-icon.png";
import { DevHud, type OpenTiming } from "./DevHud";
import {
  checkForUpdates,
  Opened,
  aestheticsCancel,
  aestheticsStart,
  bumpImageVersions,
  imageVersion,
  setPreviewWanted,
  type FolderChange,
  ingestEject,
  initialFolder,
  launchRequest,
  OPEN_FOLDER_REQUEST,
  type OpenRequest,
  panoProbe,
  loadAesthetics,
  loadSuperPicky,
  openDefault,
  openCollection,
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
  setBirdidMenuEnabled,
  setFileMenuEnabled,
  setMenuLabels,
  setViewMenuEnabled,
  setPanoMenuVisible,
  setSpeciesLookupMenuEnabled,
  setStatsMenuEnabled,
  superpickyCancel,
  superpickyReset,
  superpickyForgetMissing,
  superpickyMergeSpecies,
  superpickyReidentify,
  superpickySetRating,
  superpickyMarkNoBird,
  superpickySetSpecies,
  searchSpeciesRef,
  superpickyStart,
  lightroomSetLanguage,
  superpickyTelemetry,
  superpickyWarmup,
  superpickyWorkerStatus,
  type SuperPickyWorkerStatus,
  thumbStats,
  type AestheticsEvent,
  type AestheticsFolder,
  type AestheticsRunOptions,
  type ConflictPolicy,
  type Editor,
  type ExportKind,
  type FilterMetaItem,
  type MetaApplyResult,
  type PartialTrashFailure,
  type RenameReport,
  type SuperPickyEvent,
  type SuperPickyFolder,
  type SuperPickyRunOptions,
} from "./api";
import { autoScroll, FrameSummary } from "./perf";
import { LANGUAGES, setLanguage, type Language } from "./i18n";
import { exitFocus, inFocus, initialLayout, toggleFocus, togglePane, toggleSides } from "./panelLayout";
import { cycleInfoOverlay, getSettings, overrideSettingsForSession, updateSettings, useSettings, type Theme, type UiSize } from "./settings";
import { flushMarks, getMark, LABELS, openMarks, refreshChangedMarks, resetMarks, setMarksErrorHandler, setRatingChangeHandler, setRatingClearsFlag, setSuperPickyRatings, toggleLabel, updateMark, useMarksVersion } from "./marks";
import { createRatingWriteback, type SpeciesName, type WritebackOutcome, type WritebackReport } from "./spWriteback";
import { SpeciesEditDialog } from "./SpeciesEditDialog";
import { Button, ErrorBanner, IconButton, Popover, SegmentedControl, Switch, ICON } from "./ui";
import { attachToolbarFit } from "./ui/toolbarFit";
import { Workspace } from "./Workspace";
import { FolderPanel } from "./panels/FolderPanel";
import {
  GridPanel,
  NO_AE_FILTER,
  NO_FILTER,
  NO_SP_FILTER,
  defaultSpViewState,
  isAeFiltering,
  isFiltering,
  isSpFiltering,
  type AestheticsFilter,
  type Counts,
  type Filter,
  type SpFilter,
  hasBirdCrops,
} from "./panels/GridPanel";
import { InfoPanel } from "./panels/InfoPanel";
import type { ClippingHover } from "./HistogramPanel";
import { FULL_VIEWPORT, Loupe, type Center, type ViewportRect, type Zoom } from "./Loupe";
import { Navigator } from "./Navigator";
import { Filmstrip } from "./Filmstrip";
import { Compare } from "./Compare";
import { buildCompareIndices, removeCompareSlot, type CompareState } from "./compareMath";
import { ShortcutBar } from "./ShortcutBar";
import { addRecent, useRecent, type Recent } from "./recent";
import { getSavedRecursive, resolveRecursiveFor, setSavedRecursive } from "./recursivePrefs";
import { useCards } from "./ingest";
import { IngestDialog } from "./IngestDialog";
import { all, contextPick, EMPTY, extendTo, keepSelection, onlyActive, prune, range, restoreKept, restorePos, setActive, single, targets, toggle, type KeptSelection, type Selection } from "./selection";
import type { PickMods } from "./Grid";
import { RecentList, Welcome } from "./Welcome";
import { StatsPage } from "./stats/StatsPage";
import { captureReadNow, thumbDiskCacheFor, useThumbDiskCache, within } from "./drives";
import { ThumbCacheSettings } from "./ThumbCacheSettings";
import { refreshFolderCache } from "./folderCache";
import { formatBytes, filterSendableIndices, initEditors, sendTo, useBatches, useSendProgress } from "./sendto";
import { EditorMenuList, SendContextMenu } from "./SendMenu";
import { EditorsSettings } from "./EditorsSettings";
import { LightroomSettings } from "./LightroomSettings";
import { SettingsWindow, type SettingsPage } from "./SettingsWindow";
import { BatchesDialog } from "./Batches";
import { MoveCopyDialog, PermanentDeletePhotosDialog, TrashPhotosConfirm } from "./FileOpsDialogs";
import { replacePathPrefix } from "./favorites";
import { invalidateFocus } from "./focus";
import { applySuperPickyEvent, type SuperPickyRunState } from "./SuperPickyDialog";
import { SuperPickyWorkbench, type HomeViewMode } from "./SuperPickyWorkbench";
import { HomeRightPanel } from "./HomeRightPanel";
import { BirdIdPanel } from "./BirdIdPanel";
import { BirdNameLookup } from "./BirdNameLookup";
import { EbirdExportDialog, ReportExportDialog } from "./ExportDialogs";
import { PanoramaDialog } from "./PanoramaDialog";
import { ExifEditorDialog } from "./ExifEditorDialog";
import { BatchRenameDialog } from "./BatchRenameDialog";
import { QuickExportDialog } from "./QuickExportDialog";
import { ApplePhotosDialog, type ApplePhotosScope } from "./ApplePhotosDialog";
import { openExternalUrl } from "./api";
import { UpdateCheckDialog } from "./UpdateCheckDialog";
import { versionToAnnounce } from "./updateNotice";
import { VideoAnalysisDialog } from "./VideoAnalysisDialog";
import { SplashScreen } from "./SplashScreen";
import { OnboardingDialog } from "./OnboardingDialog";
import { HelpDialog } from "./HelpDialog";
import { HomeTipsBar } from "./HomeTipsBar";
import type { PhotoMetadataInput } from "./applePhotos";
import { MetadataFilterBar } from "./MetadataFilterBar";
import { EMPTY_META_FILTER, isMetaFilterActive, matchesMetaFilter, type MetadataFilterState } from "./metadataFilter";
import { canStitch } from "./pano";
import { aestheticsOn, labExports, panoramaOn, visibleAesthetics } from "./advancedFeatures";
import { AestheticsDialog, applyAestheticsEvent, type AestheticsRunState } from "./AestheticsDialog";
import { assertPhotosFree, cullingDirs, photosLockedMessage, setPhotoLocks } from "./photoLocks";
import { getSuperPickyConfig, isPathUnderRunningSuperPicky } from "./superpickyRunner";
import { compareSp, type SpSortKey } from "./spSort";
import { useEngineCapabilities } from "./useEngineCapabilities";
import { appendLog } from "./spRunLog";
import { runQueue, type SpQueueItem, type SpSharedOptions } from "./spQueue";
import { IS_MAC } from "./platform";
import { announceCompletion, queueDeservesSound } from "./completionSound";
import { viewAfterOpen } from "./openView";
import { buildTimeKeys, compareEntryIndices, loadSortOrder, saveSortOrder, type SortOrder } from "./sortOrder";
import {
  buildStackedTiles,
  countBurstControlItems,
  detectBurstStacks,
  superpickyBurstStacks,
  pickStackCompareIndices,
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
  getCollectionName,
  getCollectionPaths,
  isCollectionRoot,
  QUICK_COLLECTION_ID,
  removeFromNamedCollection,
  removeFromQuickCollection,
  toggleQuickCollection,
  useCollections,
} from "./collections";

const APP_NAME = "SuperPicky";

export default function App() {
  const [folder, setFolder] = useState<Opened | null>(null);
  // The open folder's drive speed can arrive after opening: switch its disk cache to match.
  const folderDiskCache = useThumbDiskCache(folder?.root ?? null);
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
  /** A SuperPicky / aesthetics database of the open folder exists but could not be read. */
  const [dbNotice, setDbNotice] = useState<string | null>(null);
  const [timing, setTiming] = useState<OpenTiming | null>(null);
  const { t, i18n } = useTranslation();
  const settings = useSettings();
  const [bench, setBench] = useState<FrameSummary | "running" | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const benchMode = useRef(false);
  const pendingCompare = useRef(false);
  const pendingPano = useRef<"open" | "preview" | null>(null);
  const [panoSupported, setPanoSupported] = useState(false);
  const [panoDialog, setPanoDialog] = useState<{ generation: number; indices: number[]; autoPreview: boolean } | null>(null);
  /** Full path of a freshly stitched file to select once the refreshed listing contains it. */
  const pendingSelectPath = useRef<string | null>(null);
  /** Multi-select; `selected` (the current photo) is its active member. */
  const [sel, setSel] = useState<Selection>(EMPTY);
  const selected = sel.active;
  const setSelected = useCallback((idx: number | null) => setSel(idx === null ? EMPTY : single(idx)), []);
  const [filter, setFilter] = useState<Filter>(NO_FILTER);
  const [sortOrder, setSortOrderState] = useState<SortOrder>(() => loadSortOrder());
  /** EXIF capture times of the open folder (by generation). */
  const [captures, setCaptures] = useState<{ gen: number; taken: (string | null)[] } | null>(null);
  const [capturesReading, setCapturesReading] = useState(false);
  const capturesFullGenRef = useRef(-1);
  const [expandedStacks, setExpandedStacks] = useState<Set<string>>(() => new Set());
  const setSortOrder = useCallback((order: SortOrder) => {
    setSortOrderState(order);
    saveSortOrder(order);
  }, []);
  const [sp, setSp] = useState<SuperPickyFolder | null>(null);
  const [spFilter, setSpFilter] = useState<SpFilter>(NO_SP_FILTER);
  const [aeData, setAesthetics] = useState<AestheticsFolder | null>(null);
  const [aeWanted, setAeFilter] = useState<AestheticsFilter>(NO_AE_FILTER);
  const aeOn = aestheticsOn(settings);
  // What the rest of the app sees: nothing while the feature is hidden.
  const { data: aesthetics, filter: aeFilter } = visibleAesthetics(aeOn, aeData, aeWanted);
  const [layout, setLayout] = useState(() => initialLayout(getSettings().panelLeft, getSettings().panelRight));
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
  /** Bird statistics page shown in the main area; opening any folder leaves it. */
  const [statsOpen, setStatsOpen] = useState(false);
  const [statsNewTab, setStatsNewTab] = useState(false);
  const statsOpenRef = useRef(false);
  statsOpenRef.current = statsOpen;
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
  /** Slideshow (S): full screen, next photo every few seconds. */
  const [slideshow, setSlideshow] = useState(false);
  const slideshowRef = useRef(false);
  slideshowRef.current = slideshow;
  /** The photo the slideshow has on screen, sharp. */
  const [slideShown, setSlideShown] = useState<number | null>(null);
  const [secondScreen, setSecondScreenOpen] = useState(false);
  /** Bench: resolves when the loupe shows a given entry. */
  const shownWaiter = useRef<{ idx: number; resolve: () => void } | null>(null);
  const onLoupeShown = useCallback((idx: number) => {
    if (slideshowRef.current) setSlideShown(idx);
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
      if (isPathUnderRunningSuperPicky(cur.root, spRunRef.current?.running ? spRunRef.current.dir : null)) return;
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
  const [homeMode, setHomeMode] = useState<HomeViewMode>(() => settings.startupMode);
  const [spSeed, setSpSeed] = useState<string | null>(null);
  const clearSpSeed = useCallback(() => setSpSeed(null), []);
  /** Folders listed on the culling page; kept here so leaving the page does not lose them. */
  const spDirsRef = useRef<string[]>([]);
  const rememberSpDirs = useCallback((dirs: string[]) => {
    spDirsRef.current = dirs;
  }, []);
  const [spRun, setSpRun] = useState<SuperPickyRunState | null>(null);
  /** 报告 / eBird 导出对话框状态。Report / eBird export dialog state. */
  const [spExportDialog, setSpExportDialog] = useState<{ kind: ExportKind; dir: string } | null>(null);
  /** 单张识鸟面板状态。Single-photo BirdID dialog state. */
  const [birdIdDialog, setBirdIdDialog] = useState<{
    initialImage: string | null;
    confirmPath?: string | null;
  } | null>(null);
  /** 鸟名查询对话框状态。Bird-name lookup dialog state. */
  const [speciesLookupDialog, setSpeciesLookupDialog] = useState<{
    initialQuery: string | null;
    initialKey: string | null;
  } | null>(null);
  const spRunRef = useRef<SuperPickyRunState | null>(null);
  spRunRef.current = spRun;
  /** 多目录队列的取消标志：点取消后置 true，runQueue 据此停止后续文件夹。Cancellation flag for the multi-folder queue: set on cancel so runQueue stops the remaining folders. */
  const spQueueCancelRef = useRef(false);
  const [aeDialogDir, setAeDialogDir] = useState<string | null>(null);
  const [aeRun, setAeRun] = useState<AestheticsRunState | null>(null);
  const aeRunRef = useRef<AestheticsRunState | null>(null);
  aeRunRef.current = aeRun;
  const folderRef = useRef<Opened | null>(null);
  folderRef.current = folder;
  const recursiveRef = useRef(recursive);
  recursiveRef.current = recursive;
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number } | null>(null);
  const [exifDialog, setExifDialog] = useState<{ generation: number; indices: number[] } | null>(null);
  const [renameDialog, setRenameDialog] = useState<{ generation: number; indices: number[] } | null>(null);
  const [exportDialog, setExportDialog] = useState<{ generation: number; indices: number[] } | null>(null);
  const [applePhotosDialog, setApplePhotosDialog] = useState<{ scope: ApplePhotosScope } | null>(null);
  const [updateDialogOpen, setUpdateDialogOpen] = useState(false);
  /** Newer version found by the start-up check, shown as a notice. */
  const [newVersion, setNewVersion] = useState<string | null>(null);
  const [videoAnalysisOpen, setVideoAnalysisOpen] = useState(false);
  const [splashVisible, setSplashVisible] = useState<boolean>(() => settings.showSplash);
  const [onboardingOpen, setOnboardingOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [workerStatus, setWorkerStatus] = useState<SuperPickyWorkerStatus | null>(null);

  // Subscribe to resident engine warmup status updates.
  useEffect(() => {
    void superpickyWorkerStatus()
      .then(setWorkerStatus)
      .catch(() => {});
    return listenSafe<SuperPickyWorkerStatus>("superpicky-worker-status", (ev) => {
      setWorkerStatus(ev.payload);
    });
  }, []);

  // Lazily warm culling ONNX models in the background as soon as the user is on Culling Home
  // (never spawned when starting in pure Fast Photo Browser mode).
  useEffect(() => {
    if ((home || !folder) && homeMode === "cull") {
      const targets = settings.superpickyAutoIdentify ? ["cull", "birdid"] : ["cull"];
      void superpickyWarmup(targets, getSuperPickyConfig(i18n.language)).catch(() => {});
    }
  }, [home, folder, homeMode, settings.superpickyAutoIdentify, i18n.language]);

  // The Lightroom plug-in gets bird names in the UI language.
  useEffect(() => {
    void lightroomSetLanguage(i18n.language).catch(() => {});
  }, [i18n.language]);

  // Warm BirdTrace model when the user opens the single-photo BirdID dialog.
  useEffect(() => {
    if (birdIdDialog) {
      void superpickyWarmup(["birdid"], getSuperPickyConfig(i18n.language)).catch(() => {});
    }
  }, [birdIdDialog, i18n.language]);

  // Sync native Tools → Bird Stats menu enabled state with Labs setting, and close if turned off.
  useEffect(() => {
    void setStatsMenuEnabled(settings.labBirdStats).catch(() => {});
    if (!settings.labBirdStats) setStatsOpen(false);
  }, [settings.labBirdStats]);

  // Trigger lightweight first-launch onboarding once the splash finishes (or immediately if splash is disabled).
  const onboardingCheckedRef = useRef(false);
  useEffect(() => {
    if (splashVisible || onboardingCheckedRef.current) return;
    onboardingCheckedRef.current = true;
    if (!settings.onboardingCompleted) {
      setOnboardingOpen(true);
    }
  }, [splashVisible, settings.onboardingCompleted]);

  // One anonymous launch report per start (the engine sends nothing when it is switched off).
  // Waits until the first-launch guide, which tells the user about it, is done.
  const launchReportedRef = useRef(false);
  useEffect(() => {
    if (splashVisible || !settings.onboardingCompleted || launchReportedRef.current) return;
    const id = window.setTimeout(() => {
      launchReportedRef.current = true;
      void superpickyTelemetry("ping", getSuperPickyConfig()).catch(() => {});
    }, 5000);
    return () => window.clearTimeout(id);
  }, [splashVisible, settings.onboardingCompleted]);

  // Look for a new version once per start, in the background; errors stay silent.
  const updateCheckedRef = useRef(false);
  useEffect(() => {
    if (splashVisible || !settings.onboardingCompleted || !settings.autoCheckUpdates || updateCheckedRef.current) return;
    const id = window.setTimeout(() => {
      if (benchMode.current) return;
      updateCheckedRef.current = true;
      void checkForUpdates(false)
        .then((r) => setNewVersion(versionToAnnounce(r, getSettings().dismissedUpdate)))
        .catch(() => {});
    }, 3000);
    return () => window.clearTimeout(id);
  }, [splashVisible, settings.onboardingCompleted, settings.autoCheckUpdates]);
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
    | { kind: "trash"; indices: number[] }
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
  const pendingRestore = useRef<{ gen: number; pos: number; kept?: KeptSelection } | null>(null);
  const [marksReadyGen, setMarksReadyGen] = useState(0);
  /** Generation whose SuperPicky lookup finished (found, absent or failed). */
  const [spReadyGen, setSpReadyGen] = useState(0);
  /** Generation whose Q-ReAlign aesthetics lookup finished. */
  const [aeReadyGen, setAeReadyGen] = useState(0);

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
      opts?: { refresh?: boolean; keepPos?: number; kept?: KeptSelection; keepHome?: boolean; applySpDefaults?: boolean },
    ) => {
      setError(null);
      setBench(null);
      openStart.current = performance.now();
      firstScreen.current = { count: 0, seen: new Set(), done: false };
      try {
        // Counts of the folder being left have grown while it was browsed.
        refreshFolderCache();
        // Nothing open yet (launch, BV_LOUPE): keep the view that was asked for.
        const sameFolder = !folderRef.current || folderRef.current.root === path;
        const opened = await openFolder(path, rec, getSettings().showHidden, thumbDiskCacheFor(path));
        if (!opts?.keepHome) {
          setHome(false);
          setStatsOpen(false);
        }
        setCmp(null);
        setView((v) => viewAfterOpen(v, { sameFolder, refresh: !!opts?.refresh }));
        if (opts?.refresh) {
          pendingRestore.current = { gen: opened.generation, pos: opts.keepPos ?? 0, kept: opts.kept };
          // Old indices point at other photos in the new listing: select nothing
          // (mark keys stay paused via fileOpBusy) until the position is restored.
          setSel(EMPTY);
        } else {
          pendingRestore.current = null;
          // Opening another folder abandons a pending restore: never leave marks paused.
          fileOpBusy.current = false;
          setSelected(opened.entries.length > 0 ? 0 : null);
          addRecent(opened.root, rec, opened.kind);
        }
        setFolder(opened);
        folderRef.current = opened;
        setSp(null);
        setAesthetics(null);
        setDbNotice(null);
        if (!opts?.refresh) {
          setFilter(NO_FILTER);
          setSpFilter(NO_SP_FILTER);
          setAeFilter(NO_AE_FILTER);
          setMetaFilter(EMPTY_META_FILTER);
          setMetaIndex(null);
          setDistancesLoadedGen(0);
          setMarksNotice(null);
        } else if (opts?.applySpDefaults) {
          setFilter(NO_FILTER);
          setSpFilter(NO_SP_FILTER);
        }
        const gen = opened.generation;
        if (heavyScanTimerRef.current !== null) {
          window.clearTimeout(heavyScanTimerRef.current);
          heavyScanTimerRef.current = null;
        }
        const rels = opened.entries.map((e) => e.rel);
        // A database that exists but cannot be read is shown, not mistaken for "no results".
        const dbProblem = (key: string, detail: string) => {
          if (folderRef.current?.generation === gen) setDbNotice(t(key, { detail }));
        };
        void loadSuperPicky(gen, opened.root, rels)
          .then((res) => {
            if (folderRef.current?.generation !== gen) return;
            setSp(res);
            // Unrated files (no xmp:Rating) show SuperPicky's star from report.db.
            setSuperPickyRatings(gen, res ? res.records.map((r) => r?.rating ?? 0) : null);
            if ((!opts?.refresh || opts?.applySpDefaults) && res) {
              const defaults = defaultSpViewState(res);
              setSpFilter(defaults.spFilter);
              if (defaults.minRating > 0) {
                setFilter({ ...NO_FILTER, minRating: defaults.minRating });
              }
            }
            if (res?.unreadable.length) dbProblem("error.superpickyDbUnreadable", res.unreadable.join(", "));
          })
          .catch((e) => dbProblem("error.superpickyDbUnreadable", errorText(e)))
          .finally(() => setSpReadyGen(gen));
        if (aestheticsOn(getSettings())) {
          void loadAesthetics(opened.root, rels)
            .then((res) => {
              if (folderRef.current?.generation !== gen) return;
              setAesthetics(res);
              if (res?.unreadable.length) dbProblem("error.aestheticsDbUnreadable", res.unreadable.join(", "));
            })
            .catch((e) => dbProblem("error.aestheticsDbUnreadable", errorText(e)))
            .finally(() => setAeReadyGen(gen));
        } else {
          setAeReadyGen(gen); // Nothing to load, but the position restore waits for this.
        }
        const startHeavyScans = () => {
          if (folderRef.current?.generation !== gen) return;
          // Known-fast drives: read capture times now. Slow or not-yet-known drives: cached ones only (no
          // re-sort while browsing); the rest are read in the background for next time.
          const slowDrive = !captureReadNow(path);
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
              setMarksReadyGen(gen);
              setError(i18n.t("error.marksLoadFailed", { detail: errorText(e) }));
            });
        };
        // Always bind marks store to the new generation immediately before any user click.
        resetMarks(gen);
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
      } catch (e) {
        setError(i18n.t("error.openFailed", { detail: errorText(e) }));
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
      try {
        setError(null);
        setHome(false);
        setStatsOpen(false);
        if (heavyScanTimerRef.current !== null) {
          window.clearTimeout(heavyScanTimerRef.current);
          heavyScanTimerRef.current = null;
        }
        await flushMarks();
        const paths = getCollectionPaths(id);
        const { opened, missing } = await openCollection(id, paths, false);
        const gen = opened.generation;
        folderRef.current = opened;
        resetMarks(gen);
        setFolder(opened);
        setCaptures(null);
        setSp(null);
        setAesthetics(null);
        setMetaIndex(null);
        setDistancesLoadedGen(-1);
        setSpReadyGen(gen);
        setAeReadyGen(gen);
        if (opts?.refresh) {
          pendingRestore.current = { gen, pos: opts.keepPos ?? 0 };
        } else {
          setCmp(null);
          setZoom("fit");
          setFilter(NO_FILTER);
          setSpFilter(NO_SP_FILTER);
          setAeFilter(NO_AE_FILTER);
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

  /** Statistics page → browser: open the photo's folder and select the file once listed. */
  const openStatsPhoto = useCallback(
    (dir: string, fileName: string) => {
      pendingSelectPath.current = `${dir.replace(/[\\/]$/, "")}/${fileName}`;
      openAt(dir);
    },
    [openAt],
  );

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
        pendingPano.current = init.pano === "preview" ? "preview" : init.pano ? "open" : null;
        void load(init.path, init.recursive);
      }
    });
  }, [load]);

  // Folders sent by SuperPicky or the system (launch arguments, macOS `open -a`, Dock drop).
  // SuperPicky sorts photos into star/species subfolders, so its folders include
  // subfolders unless the user saved another choice for that folder.
  const openRequested = useRef<(req: OpenRequest) => void>(() => {});
  openRequested.current = (req) => {
    const rec = getSavedRecursive(req.path) ?? (req.superpicky ? true : resolveRecursiveFor(req.path));
    setRecursive(rec);
    void load(req.path, rec);
  };
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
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

  const spSpecies = useMemo<[string, number][]>(() => {
    if (!sp) return [];
    const isEn = i18n.language === "en";
    const map = new Map<string, number>();
    for (const r of sp.records) {
      if (!r) continue;
      const name = isEn ? r.speciesEn || r.speciesCn : r.speciesCn || r.speciesEn;
      if (name) map.set(name, (map.get(name) ?? 0) + 1);
    }
    return [...map.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }, [sp, i18n.language]);

  const timeKeys = useMemo(
    () => (folder ? buildTimeKeys(folder.entries, captures?.gen === folder.generation ? captures.taken : undefined) : undefined),
    [folder, captures],
  );
  // The filtered & sorted view: indices into folder.entries.
  const baseItems = useMemo(() => {
    if (!folder) return [];
    const all = folder.entries.map((_, i) => i);
    const hasFilter = isFiltering(filter);
    const useSp = !!sp && (isSpFiltering(spFilter) || spFilter.sort !== "name");
    const useAe = !!aesthetics && (isAeFiltering(aeFilter) || aeFilter.sort !== "none");
    const useMeta = isMetaFilterActive(metaFilter);
    if (!hasFilter && !useSp && !useAe && !useMeta && sortOrder === "name") return all;
    const activeMetaList = metaIndex && metaIndex.gen === folder.generation ? metaIndex.items : null;
    const isEn = i18n.language === "en";
    const filtered = all.filter((i) => {
      const e = folder.entries[i];
      if (useMeta && !matchesMetaFilter(metaFilter, e, activeMetaList?.[i] ?? null, sp?.records[i] ?? null, isEn)) {
        return false;
      }
      if (!matchesMedia(e, filter.media)) return false;
      if (filter.minRating > 0 || filter.flag !== "all" || filter.labels.length > 0) {
        const m = getMark(i);
        if (m.rating < filter.minRating) return false;
        if (filter.flag === "pick" && m.flag !== "pick") return false;
        if (filter.flag === "reject" && m.flag !== "reject") return false;
        if (filter.flag === "unflagged" && (e.isVideo || m.flag !== null)) return false;
        if (filter.labels.length > 0 && (!m.label || !filter.labels.includes(m.label))) return false;
      }
      if (sp && isSpFiltering(spFilter)) {
        if (e.isVideo) return false;
        const r = sp.records[i];
        if (!r) return false;
        if (spFilter.species !== null) {
          const name = isEn ? r.speciesEn || r.speciesCn : r.speciesCn || r.speciesEn;
          if (name !== spFilter.species) return false;
        }
        if (spFilter.pickedOnly && !r.picked) return false;
        if (spFilter.flying === "flying" && !r.isFlying) return false;
        if (spFilter.flying === "perched" && r.isFlying) return false;
        if (spFilter.focus === "BEST" && r.focusStatus !== "BEST") return false;
        if (spFilter.focus === "GOOD" && r.focusStatus !== "GOOD") return false;
        if (spFilter.focus === "BAD" && r.focusStatus !== "BAD" && r.focusStatus !== "WORST") return false;
        if (spFilter.bird === "bird" && !r.hasBird) return false;
        if (spFilter.bird === "nobird" && r.hasBird) return false;
      }
      if (aesthetics && isAeFiltering(aeFilter)) {
        if (e.isVideo) return false;
        const ar = aesthetics.records[i];
        if (aeFilter.unscoredOnly) {
          if (ar) return false;
        } else if (aeFilter.minIaa !== null) {
          if (!ar || Math.round(ar.iaaScore * 100) < aeFilter.minIaa) return false;
        }
      }
      return true;
    });
    if (sp && spFilter.sort !== "name") {
      const key = (idx: number): SpSortKey =>
        folder.entries[idx]?.isVideo
          ? { record: null, rating: -Infinity }
          : { record: sp.records[idx], rating: getMark(idx).rating };
      filtered.sort(
        (a, b) => compareSp(spFilter.sort, key(a), key(b)) || compareEntryIndices(folder.entries, a, b, sortOrder, timeKeys),
      );
    } else if (aesthetics && aeFilter.sort !== "none") {
      const score = (idx: number): number => {
        if (folder.entries[idx]?.isVideo) return -Infinity;
        const ar = aesthetics.records[idx];
        if (!ar) return -Infinity;
        return aeFilter.sort === "iaa" ? ar.iaaScore : ar.iqaScore;
      };
      filtered.sort((a, b) => score(b) - score(a) || compareEntryIndices(folder.entries, a, b, sortOrder, timeKeys));
    } else if (sortOrder !== "name") {
      filtered.sort((a, b) => compareEntryIndices(folder.entries, a, b, sortOrder, timeKeys));
    }
    return filtered;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- marksVersion invalidates getMark
  }, [folder, filter, sortOrder, timeKeys, sp, spFilter, aesthetics, aeFilter, metaFilter, metaIndex, marksVersion, i18n.language]);

  // Reset expanded stack IDs when switching folders.
  const folderGen = folder?.generation ?? -1;
  useEffect(() => {
    setExpandedStacks(new Set());
  }, [folderGen]);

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
    const culled = sp ? baseItems.filter((i) => sp.records[i]) : [];
    const spStacks = superpickyBurstStacks(
      culled,
      burstEntries,
      (i) => sp?.records[i],
      burstMark,
      activeTaken,
      settings.burstFps,
    );
    if (!activeTaken) return spStacks;
    const others = sp ? baseItems.filter((i) => !sp.records[i]) : baseItems;
    return [
      ...spStacks,
      ...detectBurstStacks(others, burstEntries, activeTaken, burstMark, {
        fps: settings.burstFps,
        minCount: settings.burstMinCount,
      }),
    ];
    // eslint-disable-next-line react-hooks/exhaustive-deps -- marksVersion invalidates getMark
  }, [folder, settings.burstStackEnabled, settings.burstFps, settings.burstMinCount, captures, baseItems, marksVersion, sp]);

  const { culled: culledCount, others: otherCount } = useMemo(
    () =>
      countBurstControlItems(
        baseItems,
        (i) => !!sp?.records[i],
        (i) => !!folder?.entries[i]?.isVideo,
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

  const stackedTiles = useMemo(
    () =>
      settings.burstStackEnabled && burstStacks.length > 0
        ? buildStackedTiles(baseItems, burstStacks, expandedStacks)
        : null,
    [settings.burstStackEnabled, burstStacks, baseItems, expandedStacks],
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
    setExpandedStacks((prev) => {
      if (prev.has(st.id)) return prev;
      const next = new Set(prev);
      next.add(st.id);
      return next;
    });
    setSel({ active: st.coverIndex, anchor: st.members[0] ?? st.coverIndex, set: new Set(st.members) });
  }, []);

  const toggleStack = useCallback(
    (stackId: string) => {
      const st = burstStacks.find((s) => s.id === stackId);
      const willExpand = !expandedStacks.has(stackId);
      setExpandedStacks((prev) => {
        const next = new Set(prev);
        if (next.has(stackId)) next.delete(stackId);
        else next.add(stackId);
        return next;
      });
      if (st) {
        if (willExpand) {
          // Expanding a burst stack selects all its frames by default so the user
          // can immediately see the exact group span, press C to compare, or batch-mark.
          setSel({ active: st.coverIndex, anchor: st.members[0] ?? st.coverIndex, set: new Set(st.members) });
        } else {
          setSel(single(st.coverIndex));
        }
      }
    },
    [burstStacks, expandedStacks],
  );

  const expandAllStacks = useCallback(() => {
    setExpandedStacks(new Set(burstStacks.map((st) => st.id)));
  }, [burstStacks]);

  const collapseAllStacks = useCallback(() => {
    setExpandedStacks(new Set());
  }, []);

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
    if (isSpFiltering(spFilter) && spReadyGen !== req.gen) return;
    if (isAeFiltering(aeFilter) && aeReadyGen !== req.gen) return;
    pendingRestore.current = null;
    setSel(req.kept ? restoreKept(req.kept, folder.entries, items, req.pos) : restorePos(items, req.pos));
    fileOpBusy.current = false;
  }, [folder, items, marksReadyGen, spReadyGen, spFilter, aeReadyGen, aeFilter]);

  // Select a freshly stitched file once the refreshed listing (and the selection restore) is done.
  useEffect(() => {
    const path = pendingSelectPath.current;
    if (!path || !folder || pendingRestore.current) return;
    const norm = (v: string) => v.replace(/\\/g, "/");
    const root = norm(folder.root).replace(/\/$/, "");
    const rel = norm(path).startsWith(root + "/") ? norm(path).slice(root.length + 1) : null;
    const idx = rel === null ? -1 : folder.entries.findIndex((e) => norm(e.rel) === rel);
    if (idx < 0) return;
    pendingSelectPath.current = null;
    if (items.includes(idx)) setSel(single(idx));
  }, [folder, items, marksReadyGen]);

  // The filter hid some selected photos: drop them (keeps the object when nothing changed).
  useEffect(() => {
    if (pendingRestore.current) return;
    setSel((s) => prune(s, items));
  }, [items]);

  /** Grid and filmstrip clicks: ⌘ toggles, Shift selects a range. */
  const onPick = useCallback(
    (idx: number, m: PickMods) => setSel((s) => (m.meta ? toggle(s, idx, items) : m.shift ? range(s, idx, items) : single(idx))),
    [items],
  );
  /** Right click: inside the selection keep it, outside select just that photo, then open menu. */
  const onContext = useCallback((idx: number, x: number, y: number) => {
    setSel((s) => contextPick(s, idx));
    setCtxMenu({ x, y });
  }, []);

  const spMarksLocked = isPathUnderRunningSuperPicky(folder?.root ?? null, spRun?.running ? spRun.dir : null);
  const notifySpMarksLocked = useCallback(() => {
    setFileOpNotice(t("spRun.marksLocked"));
  }, [t]);

  // What the running jobs use right now, for every action that changes photo files.
  setPhotoLocks({ culling: cullingDirs(spRun), aesthetics: aeRun?.running ? aeRun.dir : null });
  /** Shows why and returns true when a running job uses any of these photos. */
  const refuseIfLocked = useCallback((paths: (string | null)[]): boolean => {
    const message = photosLockedMessage(paths.filter((p): p is string => p !== null));
    if (message === null) return false;
    setFileOpDialog(null);
    setFileOpNotice(message);
    return true;
  }, []);

  // Star changes in a SuperPicky folder are also written back to SuperPicky
  // (report.db, caption, rating folders; see spWriteback.ts). Only files with a
  // SuperPicky record are sent; the XMP rating is written by Birdsville as usual.
  const spRef = useRef<SuperPickyFolder | null>(null);
  spRef.current = sp;
  const spUnsupportedShown = useRef(false);
  const onWritebackReport = useRef<(r: WritebackReport) => void>(() => {});
  onWritebackReport.current = (r) => {
    if (r.unsupported) {
      if (!spUnsupportedShown.current) {
        spUnsupportedShown.current = true;
        setFileOpNotice(t("spWriteback.unsupported"));
      }
      return;
    }
    if (r.error) setSendError(t("spWriteback.error", { detail: errorText(r.error) }));
    else if (r.failed.length > 0) {
      const detail = r.failed
        .slice(0, 3)
        .map((f) => `${f.file}: ${errorText(f.error ?? "?")}`)
        .join("; ");
      setSendError(t("spWriteback.failed", { count: r.failed.length, detail }));
    }
    if (r.sent > 0) {
      void refreshAfterWriteback.current(r.moved > 0).catch((e) => setSendError(errorText(e)));
    }
  };
  /**
   * After deleting photos of a SuperPicky folder: drop their report.db records, so
   * SuperPicky's reports and eBird exports stop counting them. SuperPicky only drops
   * records whose file is really gone, so every path meant to go may be passed.
   * The caller re-lists afterwards (which re-reads report.db).
   */
  const forgetDeleted = useRef<(paths: string[], movedTo?: string) => Promise<void>>(async () => {});
  forgetDeleted.current = async (paths, movedTo) => {
    if (!spRef.current || paths.length === 0) return;
    const report: WritebackReport = { sent: 0, moved: 0, failed: [], unsupported: null, error: null };
    try {
      const out = await superpickyForgetMissing(paths, getSuperPickyConfig(), movedTo);
      if (out.status === "unsupported") report.unsupported = out.detail ?? "unsupported";
      report.failed = out.items.filter((i) => !i.ok);
      if (out.status === "failed" && out.items.length === 0) report.error = out.detail ?? "failed";
    } catch (e) {
      report.error = errorText(e);
    }
    // sent stays 0: no refresh here, the caller re-lists anyway.
    if (report.unsupported || report.error || report.failed.length > 0) onWritebackReport.current(report);
  };
  /** After SuperPicky changed results: re-list if files moved, else re-read report.db only. */
  const refreshAfterWriteback = useRef<(moved: boolean) => Promise<void>>(async () => {});
  refreshAfterWriteback.current = async (moved) => {
    const cur = folderRef.current;
    if (!cur) return;
    if (moved) {
      // Files moved between rating / species folders: re-list, keeping the position (as after a move).
      const keepPos = Math.max(0, selectedPos);
      fileOpBusy.current = true;
      try {
        // Marks set while SuperPicky worked are still queued for the folder being replaced.
        await flushMarks();
        await load(cur.root, recursive, { refresh: true, keepPos });
      } finally {
        if (!pendingRestore.current) fileOpBusy.current = false;
      }
    } else {
      // Only report.db changed (rating, caption, species): re-read it for the info panel and filters.
      const gen = cur.generation;
      const res = await loadSuperPicky(gen, cur.root, cur.entries.map((e) => e.rel));
      if (folderRef.current?.generation !== gen) return;
      setSp(res);
      setSuperPickyRatings(gen, res ? res.records.map((rec) => rec?.rating ?? 0) : null);
    }
  };
  const entryPath = (cur: Opened, idx: number): string | null => {
    const entry = cur.entries[idx];
    if (!entry) return null;
    const sep = cur.root.includes("\\") ? "\\" : "/";
    const base = cur.root.endsWith("/") || cur.root.endsWith("\\") ? cur.root.slice(0, -1) : cur.root;
    return `${base}${sep}${entry.rel}`;
  };
  const pathsOf = (indices: number[]): string[] =>
    folder ? indices.map((i) => entryPath(folder, i)).filter((p): p is string => p !== null) : [];
  const ratingWriteback = useMemo(
    () =>
      createRatingWriteback({
        delayMs: 700,
        beforeRun: flushMarks,
        run: (paths, rating) => superpickySetRating(paths, rating, getSuperPickyConfig()),
        onReport: (r) => onWritebackReport.current(r),
      }),
    [],
  );
  // Species editor (SuperPicky photos only): the targets are what star keys would change.
  const [speciesDialog, setSpeciesDialog] = useState<{ generation: number; indices: number[]; ref: number } | null>(null);
  const openSpeciesEditor = useCallback(() => {
    const cur = folderRef.current;
    if (!cur || selected === null) return;
    if (spMarksLocked) {
      notifySpMarksLocked();
      return;
    }
    const raw = view === "grid" ? targets(sel) : [selected];
    const indices = raw.filter((i) => !cur.entries[i]?.isVideo && spRef.current?.records[i]);
    if (indices.length === 0) return;
    setSpeciesDialog({ generation: cur.generation, indices, ref: indices.includes(selected) ? selected : indices[0] });
  }, [selected, view, sel, spMarksLocked, notifySpMarksLocked]);
  const applySpecies = useCallback(
    async (species: SpeciesName | "noBird", whole: boolean) => {
      const cur = folderRef.current;
      const dlg = speciesDialog;
      if (!cur || !dlg || dlg.generation !== cur.generation) throw new Error(t("spSpecies.folderChanged"));
      const paths = dlg.indices.map((i) => entryPath(cur, i)).filter((p): p is string => p !== null);
      const refPath = entryPath(cur, dlg.ref);
      const refRec = spRef.current?.records[dlg.ref];
      // "Whole species" changes the folder's other photos too, so check the folder itself.
      assertPhotosFree(whole && refPath ? [...paths, cur.root] : paths);
      // Pending star changes and XMP writes first: SuperPicky may move these files.
      await ratingWriteback.flush();
      await flushMarks();
      const cfg = getSuperPickyConfig();
      let out: WritebackOutcome;
      fileOpBusy.current = true;
      try {
        out =
          species === "noBird"
            ? await superpickyMarkNoBird(paths, cfg)
            : whole && refPath && refRec
            ? await superpickyMergeSpecies(
                refPath,
                { cn: refRec.speciesCn ?? "", en: refRec.speciesEn ?? "", latin: "" },
                species,
                cfg,
              )
            : await superpickySetSpecies(paths, species, cfg);
      } finally {
        if (!pendingRestore.current) fileOpBusy.current = false;
      }
      if (out.status === "unsupported") throw new Error(t("spSpecies.unsupported"));
      if (out.status === "failed" && !out.items.some((i) => i.ok)) {
        throw new Error(t("spWriteback.error", { detail: out.detail ?? "?" }));
      }
      setSpeciesDialog(null);
      const failed = out.items.filter((i) => !i.ok);
      if (failed.length > 0) {
        const detail = failed
          .slice(0, 3)
          .map((f) => `${f.file}: ${errorText(f.error ?? "?")}`)
          .join("; ");
        setSendError(t("spSpecies.failed", { count: failed.length, detail }));
      }
      // The dialog is closed by now: report a failed refresh in the app, not in it.
      // "Not a bird" also changes the stars in the file, so always re-list to re-read them.
      await refreshAfterWriteback.current(out.moved > 0 || species === "noBird").catch((e) => setSendError(errorText(e)));
    },
    // entryPath only reads its arguments; refreshAfterWriteback is a ref.
    [speciesDialog, ratingWriteback, t],
  );
  const reidentifyRef = useCallback(() => {
    const cur = folderRef.current;
    const path = cur && speciesDialog ? entryPath(cur, speciesDialog.ref) : null;
    if (!path) return Promise.reject(new Error(t("spSpecies.folderChanged")));
    const locked = photosLockedMessage([path]);
    if (locked !== null) return Promise.reject(new Error(locked));
    return superpickyReidentify([path], 5, getSuperPickyConfig());
  }, [speciesDialog, t]);

  useEffect(() => {
    // A manual rating voids a SuperPicky photo's flag (SuperPicky clears it on write-back).
    setRatingClearsFlag((idx) => {
      const entry = folderRef.current?.entries[idx];
      return !!entry && !entry.isVideo && !!spRef.current?.records[idx];
    });
    setRatingChangeHandler((gen, idx, rating) => {
      const cur = folderRef.current;
      const entry = cur?.generation === gen ? cur.entries[idx] : undefined;
      const path = cur && entry && !entry.isVideo && spRef.current?.records[idx] ? entryPath(cur, idx) : null;
      if (path) ratingWriteback.enqueue(path, rating);
    });
    return () => {
      setRatingClearsFlag(null);
      setRatingChangeHandler(null);
      // Send what is queued rather than lose it (e.g. on hot reload).
      void ratingWriteback.flush();
    };
  }, [ratingWriteback]);

  useEffect(() => {
    return listenSafe<SuperPickyEvent>("superpicky-progress", ({ payload }) => {
      setSpRun((prev) => (prev && prev.running ? applySuperPickyEvent(prev, payload) : prev));
    });
  }, []);

  useEffect(() => {
    return listenSafe<AestheticsEvent>("aesthetics-progress", ({ payload }) => {
      setAeRun((prev) => (prev && prev.running ? applyAestheticsEvent(prev, payload) : prev));
      if (payload.event === "item_done") {
        const cur = folderRef.current;
        const runDir = aeRunRef.current?.dir;
        if (cur && runDir && isPathUnderRunningSuperPicky(cur.root, runDir)) {
          const normRun = runDir.replace(/\\/g, "/").replace(/\/+$/, "");
          const normRoot = cur.root.replace(/\\/g, "/").replace(/\/+$/, "");
          const absItem = `${normRun}/${payload.rel.replace(/\\/g, "/")}`;
          const targetRel = absItem.startsWith(`${normRoot}/`) ? absItem.slice(normRoot.length + 1) : payload.rel;
          const idx = cur.entries.findIndex((e) => e.rel === targetRel);
          if (idx >= 0) {
            setAesthetics((prev) => {
              const base: AestheticsFolder = prev ?? {
                dbPath: `${normRoot}/.birdsville/aesthetics.db`,
                status: "partial",
                matched: 0,
                records: new Array(cur.entries.length).fill(null),
                unreadable: [],
              };
              const records = [...base.records];
              const wasNull = records[idx] === null;
              records[idx] = payload.record;
              return {
                ...base,
                matched: base.matched + (wasNull ? 1 : 0),
                records,
              };
            });
          }
        }
      }
    });
  }, []);

  // Aesthetics turned on or off in Labs while a folder is open.
  const aeWasOn = useRef(aeOn);
  useEffect(() => {
    if (aeWasOn.current === aeOn) return;
    aeWasOn.current = aeOn;
    setAesthetics(null);
    setAeFilter(NO_AE_FILTER);
    const cur = folderRef.current;
    // Collections never carry scores, see openCollectionById.
    if (!aeOn || !cur || collectionIdOfRoot(cur.root)) return;
    void loadAesthetics(cur.root, cur.entries.map((e) => e.rel))
      .then((res) => {
        if (folderRef.current?.generation === cur.generation) setAesthetics(res);
      })
      .catch((e) => setDbNotice(t("error.aestheticsDbUnreadable", { detail: errorText(e) })));
  }, [aeOn, t]);

  const openAestheticsFor = useCallback((dir: string) => {
    if (aeRunRef.current?.running) {
      setAeRun((prev) => (prev ? { ...prev, minimized: false, dialogOpen: true } : prev));
      setAeDialogDir(aeRunRef.current.dir);
      return;
    }
    setAeRun(null);
    setAeDialogDir(dir);
  }, []);

  const handleStartAesthetics = useCallback(
    async (dir: string, options: AestheticsRunOptions) => {
      const s = getSettings();
      setAeRun({
        dir,
        running: true,
        minimized: false,
        dialogOpen: true,
        cancelling: false,
        done: 0,
        total: 0,
        skipped: 0,
        failed: 0,
        current: "",
        etaSeconds: 0,
        stage: "loading_model",
        outcome: null,
        launchError: null,
      });
      try {
        const outcome = await aestheticsStart(dir, options, {
          baseUrl: s.omlxBaseUrl,
          modelId: s.aestheticsModelId,
        });
        setAeRun((prev) =>
          prev
            ? {
                ...prev,
                running: false,
                cancelling: false,
                minimized: false,
                dialogOpen: true,
                outcome,
              }
            : prev,
        );
        setTreeVersion((v) => v + 1);
        const cur = folderRef.current;
        if (cur && isPathUnderRunningSuperPicky(cur.root, dir)) {
          const gen = cur.generation;
          void loadAesthetics(cur.root, cur.entries.map((e) => e.rel))
            .then((res) => {
              setFolder((now) => {
                if (now?.generation === gen) setAesthetics(res);
                return now;
              });
            })
            .catch(() => {});
        }
      } catch (e) {
        setAeRun((prev) =>
          prev
            ? {
                ...prev,
                running: false,
                cancelling: false,
                launchError: errorText(e),
              }
            : prev,
        );
      }
    },
    [],
  );

  const handleCancelAesthetics = useCallback(() => {
    setAeRun((prev) => (prev ? { ...prev, cancelling: true } : prev));
    void aestheticsCancel();
  }, []);

  const openSpExport = useCallback((kind: ExportKind, dir: string) => {
    setSpExportDialog({ kind, dir });
  }, []);

  const labExportEnabled = settings.labReportExport || settings.labEbirdExport;
  const labCaps = useEngineCapabilities(labExportEnabled);
  const engineCaps = useEngineCapabilities(true);

  const { report: canExportReport, ebird: canExportEbird } = labExports(settings, labCaps);
  const canIdentify = engineCaps.has("identify-json");
  const canLookupSpecies = engineCaps.has("species-search");

  useEffect(() => {
    void setBirdidMenuEnabled(canIdentify).catch(() => {});
  }, [canIdentify]);

  useEffect(() => {
    void setSpeciesLookupMenuEnabled(canLookupSpecies).catch(() => {});
  }, [canLookupSpecies]);

  const openSuperPickyFor = useCallback((dir: string) => {
    if (fullscreenRef.current) exitFullscreen();
    setStatsOpen(false);
    setLayout(exitFocus);
    setHomeMode("cull");
    setHome(true);
    if (!spRunRef.current?.running) {
      setSpRun(null);
      // "Cull this folder" means this one: do not start folders listed earlier along with it.
      spDirsRef.current = [];
      setSpSeed(dir);
    }
  }, []);

  /**
   * 选片完成后刷新目录树与当前视图：用户正看着该文件夹（或其子目录）时重新加载。
   * Refresh the folder tree and the current view after a culling run: reload when the user is viewing this folder (or a subfolder of it).
   */
  const refreshAfterRun = useCallback(
    (dir: string, organized: boolean) => {
      setTreeVersion((v) => v + 1);
      // Auto-refresh if the user is currently viewing this folder (or a subfolder of it).
      const cur = folderRef.current;
      if (cur && isPathUnderRunningSuperPicky(cur.root, dir)) {
        const nextRec = organized ? true : recursiveRef.current;
        if (organized && !recursiveRef.current) {
          setRecursive(true);
          setSavedRecursive(cur.root, true);
        }
        void load(cur.root, nextRec, { refresh: true, keepHome: true, applySpDefaults: true });
      }
    },
    [load],
  );

  const handleStartSuperPicky = useCallback(
    async (dir: string, options: SuperPickyRunOptions) => {
      await flushMarks();
      const prevLog =
        options.resume && spRunRef.current?.dir === dir
          ? appendLog(spRunRef.current.log, {
              level: "info",
              message: t("workbench.logResuming"),
            })
          : [];
      setSpRun({
        dir,
        running: true,
        minimized: false,
        dialogOpen: true,
        cancelling: false,
        organized: options.organize,
        done: 0,
        total: 0,
        current: "",
        stage: "scan",
        warnings: 0,
        log: prevLog,
        preview: options.resume ? (spRunRef.current?.preview ?? null) : null,
        recentPicks: options.resume ? (spRunRef.current?.recentPicks ?? []) : [],
        outcome: null,
        launchError: null,
      });
      try {
        const outcome = await superpickyStart(dir, options, getSuperPickyConfig());
        setSpRun((prev) =>
          prev
            ? {
                ...prev,
                running: false,
                cancelling: false,
                minimized: false,
                dialogOpen: true,
                outcome,
              }
            : prev,
        );
        refreshAfterRun(dir, options.organize);
        if (outcome.status === "ok") void announceCompletion();
      } catch (e) {
        setSpRun((prev) =>
          prev
            ? {
                ...prev,
                running: false,
                cancelling: false,
                launchError: errorText(e),
              }
            : prev,
        );
      }
    },
    [load, refreshAfterRun],
  );

  /**
   * 按队列逐个文件夹运行选片：先刷新标记一次，用 runQueue 串行调用引擎，
   * 每项开始/完成时更新当前文件夹进度、队列日志与合计进度，全部结束后恢复队列完整结果。
   *
   * Run culling folder-by-folder as a queue: flush marks once, drive the engine
   * serially through runQueue, update the current folder's progress, the queue
   * log and the aggregate progress per item, and restore the full queue result
   * when every folder has been processed.
   */
  const handleStartSuperPickyQueue = useCallback(
    async (items: SpQueueItem[], shared: SpSharedOptions) => {
      await flushMarks();
      spQueueCancelRef.current = false;
      const n = items.length;
      // 照片总数只统计会处理的文件夹（skip 项的 photos 为 0）。
      // The photo total counts only folders that will run (skip entries carry 0).
      const totalPhotos = items.reduce((sum, it) => (it.action === "skip" ? sum : sum + it.photos), 0);
      const firstRun = items.find((it) => it.action !== "skip");
      setSpRun({
        dir: firstRun?.dir ?? items[0]?.dir ?? "",
        running: true,
        minimized: false,
        dialogOpen: true,
        cancelling: false,
        organized: shared.organize,
        done: 0,
        total: 0,
        current: "",
        stage: "scan",
        warnings: 0,
        log: [],
        outcome: null,
        launchError: null,
        queue: { items, index: 0, totalPhotos, doneBefore: 0 },
      });
      const result = await runQueue(items, shared, {
        start: (dir, opts) => superpickyStart(dir, opts, getSuperPickyConfig()),
        isCancelled: () => spQueueCancelRef.current,
        onItem: (i, item) => {
          // 项结束且完成：先刷新目录树与当前视图（副作用放在状态更新之外，保持 updater 纯）。
          // The entry finished as done: refresh the tree and the current view first (side effects stay outside the updater so it stays pure).
          if (item.result === "done") {
            refreshAfterRun(item.dir, shared.organize);
          }
          setSpRun((prev) => {
            if (!prev || !prev.queue) return prev;
            const q = prev.queue;
            // 每次回调都把这一项换成最新状态。
            // Replace this entry with its latest state on every callback.
            const queueItems = q.items.map((it, k) => (k === i ? item : it));
            // 项开始（还没有 result）且不是 skip：切到该文件夹、重置进度、插一行队列日志。
            // Entry started (no result yet) and not a skip: switch to it, reset progress, log the queue line.
            if (item.result === undefined && item.action !== "skip") {
              return {
                ...prev,
                dir: item.dir,
                done: 0,
                total: 0,
                current: "",
                stage: "scan",
                log: appendLog(prev.log, { level: "info", message: `[${i + 1}/${n}] ${item.dir}` }),
                queue: { ...q, items: queueItems, index: i },
              };
            }
            // 项完成：把它的照片数计入总进度的已完成部分。
            // Entry done: count its photos into the finished part of the overall progress.
            if (item.result === "done") {
              return { ...prev, queue: { ...q, items: queueItems, doneBefore: q.doneBefore + item.photos } };
            }
            return { ...prev, queue: { ...q, items: queueItems } };
          });
        },
      });
      setSpRun((prev) =>
        prev && prev.queue
          ? {
              ...prev,
              running: false,
              cancelling: false,
              minimized: false,
              dialogOpen: true,
              queue: { ...prev.queue, items: result },
            }
          : prev,
      );
      if (queueDeservesSound(result, spQueueCancelRef.current)) void announceCompletion();
    },
    [refreshAfterRun],
  );

  const handleResetSuperPicky = useCallback(
    async (dir: string, clearSpeciesLocks = false) => {
      await flushMarks();
      setSpRun({
        dir,
        running: false,
        minimized: false,
        dialogOpen: false,
        cancelling: false,
        organized: false,
        done: 0,
        total: 0,
        current: "",
        stage: null,
        warnings: 0,
        log: [
          {
            level: "info",
            message: t("workbench.logResetStart", { dir }),
          },
        ],
        preview: null,
        recentPicks: [],
        outcome: null,
        launchError: null,
      });
      await superpickyReset(dir, getSuperPickyConfig(), clearSpeciesLocks);
      setTreeVersion((v) => v + 1);
      setSpRun((prev) =>
        prev
          ? {
              ...prev,
              log: appendLog(prev.log, {
                level: "success",
                message: t("workbench.logResetDone", { dir }),
              }),
            }
          : prev,
      );
      const cur = folderRef.current;
      if (cur && isPathUnderRunningSuperPicky(cur.root, dir)) {
        // 星级已清空，看结果时自动加的星级筛选也要清掉，否则照片页会一张都不显示。
        // The stars are gone: drop the star filter the results view set, or no photo would show.
        void load(cur.root, recursiveRef.current, { refresh: true, keepHome: true, applySpDefaults: true });
      }
    },
    [load, t],
  );

  const handleCancelSuperPicky = useCallback(() => {
    // 队列运行时同时置位取消标志，runQueue 据此把当前项记「已停止」、其余记「未开始」。
    // While a queue runs, also raise the cancellation flag so runQueue marks the current entry stopped and the rest not started.
    spQueueCancelRef.current = true;
    setSpRun((prev) => (prev ? { ...prev, cancelling: true } : prev));
    void superpickyCancel();
  }, []);

  const handleViewSuperPickyResults = useCallback(
    (dir: string, organized: boolean) => {
      // The run stays: its log and result are still there when the user comes back.
      setHome(false);
      const cur = folderRef.current;
      if (cur && isPathUnderRunningSuperPicky(cur.root, dir)) {
        const nextRec = organized ? true : recursiveRef.current;
        if (organized && !recursiveRef.current) {
          setRecursive(true);
          setSavedRecursive(cur.root, true);
        }
        void load(cur.root, nextRec, { refresh: true, keepHome: true, applySpDefaults: true });
      } else if (organized) {
        setSavedRecursive(dir, true);
        void load(dir, true);
      } else {
        openAt(dir);
      }
    },
    [load, openAt],
  );

  const openVideoExternal = useCallback(
    (idx: number) => {
      if (!folder || !folder.entries[idx]) return;
      const sep = folder.root.includes("\\") ? "\\" : "/";
      const base = folder.root.endsWith("/") || folder.root.endsWith("\\") ? folder.root.slice(0, -1) : folder.root;
      const fullPath = `${base}${sep}${folder.entries[idx].rel}`;
      void openDefault(fullPath).catch((e) => setError(i18n.t("error.openExternalFailed", { detail: errorText(e) })));
    },
    [folder],
  );

  const handleRotate = useCallback(
    async (deltaCw: 1 | -1, indicesOverride?: number[]) => {
      if (!folder) return;
      if (spMarksLocked) {
        notifySpMarksLocked();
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
    [folder, view, sel, selected, spMarksLocked, notifySpMarksLocked],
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
      try {
        await flushMarks();
        const itemsArg = bundleArgs(indices);
        const rep =
          mode === "move"
            ? await photosMove(folder.generation, itemsArg, dest, policy)
            : await photosCopy(folder.generation, itemsArg, dest, policy);
        if (mode === "move" && rep.succeeded.length > 0) {
          // Photos that left their culling batch: their results do not move along, so drop
          // the records (the engine keeps those whose file is still there).
          const culled = indices
            .filter((i) => spRef.current?.records[i])
            .map((i) => entryPath(folder, i))
            .filter((p): p is string => p !== null);
          await forgetDeleted.current(culled, dest);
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
        const destInside = dest === folder.root || (recursive && within(dest, folder.root));
        if ((mode === "move" || destInside) && rep.succeeded.length > 0) {
          await load(folder.root, recursive, { refresh: true, keepPos });
        }
      } catch (e) {
        setSendError(errorText(e));
      } finally {
        // A refresh keeps marks paused until the selection is restored.
        if (!pendingRestore.current) fileOpBusy.current = false;
      }
    },
    [folder, selectedPos, bundleArgs, load, recursive, t],
  );

  const runTrashPhotos = useCallback(
    async (indices: number[]) => {
      if (!folder || indices.length === 0) return;
      if (refuseIfLocked(indices.map((i) => entryPath(folder, i)))) return;
      setFileOpDialog(null);
      setFileOpNotice(null);
      const keepPos = Math.max(0, selectedPos);
      fileOpBusy.current = true;
      try {
        await flushMarks();
        const spPaths = indices
          .filter((i) => !folder.entries[i]?.isVideo && spRef.current?.records[i])
          .map((i) => entryPath(folder, i))
          .filter((p): p is string => p !== null);
        const rep = await photosTrash(folder.generation, bundleArgs(indices));
        setTreeVersion((v) => v + 1);
        if (rep.trashed.length > 0) {
          setFileOpNotice(t("fileops.trashedNotice", { count: rep.trashed.length }));
          await forgetDeleted.current(spPaths);
          await load(folder.root, recursive, { refresh: true, keepPos });
        }
        if (rep.needPermanent.length > 0) {
          setFileOpDialog({ kind: "perm", failures: rep.needPermanent });
        }
      } catch (e) {
        setSendError(errorText(e));
      } finally {
        // A refresh keeps marks paused until the selection is restored.
        if (!pendingRestore.current) fileOpBusy.current = false;
      }
    },
    [folder, selectedPos, bundleArgs, load, recursive, t],
  );

  const runPermDeletePaths = useCallback(
    async (paths: string[]) => {
      if (!folder || paths.length === 0) return;
      if (refuseIfLocked(paths)) return;
      setFileOpDialog(null);
      const keepPos = Math.max(0, selectedPos);
      fileOpBusy.current = true;
      try {
        await flushMarks();
        const rep = await pathsDeletePermanently(paths);
        if (rep.failed.length > 0) {
          setSendError(rep.failed.map(([f, e]) => `${f}: ${e}`).join("; "));
        } else if (rep.succeeded.length > 0) {
          setFileOpNotice(t("fileops.permDeletedNotice", { count: rep.succeeded.length }));
        }
        setTreeVersion((v) => v + 1);
        if (rep.succeeded.length > 0) {
          await forgetDeleted.current(rep.succeeded);
          await load(folder.root, recursive, { refresh: true, keepPos });
        }
      } catch (e) {
        setSendError(errorText(e));
      } finally {
        // A refresh keeps marks paused until the selection is restored.
        if (!pendingRestore.current) fileOpBusy.current = false;
      }
    },
    [folder, selectedPos, load, recursive, t],
  );

  // Keep native menu labels synced with the active UI language.
  useEffect(() => {
    void setMenuLabels({
      file: t("menu.file"),
      openFolder: t("menu.openFolder"),
      ingest: t("menu.ingest"),
      quickExport: t("menu.quickExport"),
      applePhotos: t("menu.applePhotos"),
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
      birdCrop: t("menu.birdCrop"),
      burstStack: t("menu.burstStack"),
      tools: t("menu.tools"),
      openWorkbench: t("menu.openWorkbench"),
      openStats: t("menu.openStats"),
      birdid: t("menu.birdid"),
      speciesLookup: t("menu.speciesLookup"),
      panoStitch: t("menu.panoStitch"),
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
      helpOnboarding: t("menu.helpOnboarding"),
      helpWebsite: t("menu.helpWebsite"),
      about: t("menu.about", { app: APP_NAME }),
      services: t("menu.services"),
      hide: t("menu.hide", { app: APP_NAME }),
      hideOthers: t("menu.hideOthers"),
      showAll: t("menu.showAll"),
      quit: t("menu.quit", { app: APP_NAME }),
    }).catch(() => {});
  }, [i18n.language, t]);

  // Keep macOS File menu items enabled only when photos are selected.
  const hasSelection = !!folder && targets(sel).length > 0;
  useEffect(() => {
    void setFileMenuEnabled(hasSelection).catch(() => {});
  }, [hasSelection]);

  const viewMenuPhotos = !!folder && !home && !statsOpen && items.length > 0;
  const viewMenuCrop = viewMenuPhotos && hasBirdCrops(sp);
  useEffect(() => {
    void setViewMenuEnabled(viewMenuPhotos, viewMenuCrop).catch(() => {});
  }, [viewMenuPhotos, viewMenuCrop]);

  // Handle macOS File menu actions (Open Folder ⌘O, Import, Move, Copy, Trash).
  const { cards, refresh: refreshCards } = useCards();
  const [ingestSources, setIngestSources] = useState<string[] | null>(null);
  const menuHandlersRef = useRef({
    open: () => void pick(),
    ingest: () => setIngestSources([]),
    quickExport: () => {},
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
    birdCrop: () => {},
    burstStack: () => {},
    openWorkbench: () => {},
    openStats: () => {},
    birdid: () => {},
    speciesLookup: () => {},
    panoStitch: () => {},
    helpGuide: () => {},
    helpOnboarding: () => {},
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
  menuHandlersRef.current = {
    open: () => void pick(),
    ingest: () => setIngestSources([]),
    quickExport: () => {
      if (!home && exportDialog === null) openQuickExport();
    },
    applePhotos: () => {
      if (!IS_MAC || !folder || home) return;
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
    trash: () => {
      const idxs = targets(sel);
      if (folder && idxs.length > 0) setFileOpDialog({ kind: "trash", indices: idxs });
    },
    rotateLeft: () => {
      if (folder && !home && !fileOpBusy.current) void handleRotate(-1);
    },
    rotateRight: () => {
      if (folder && !home && !fileOpBusy.current) void handleRotate(1);
    },
    markPick: () => {
      if (!folder || home) return;
      if (spMarksLocked) {
        notifySpMarksLocked();
        return;
      }
      const idxs = view === "grid" ? targets(sel) : selected !== null ? [selected] : [];
      for (const i of idxs) {
        if (!folder.entries[i]?.isVideo) updateMark(i, { flag: "pick" });
      }
    },
    markReject: () => {
      if (!folder || home) return;
      if (spMarksLocked) {
        notifySpMarksLocked();
        return;
      }
      const idxs = view === "grid" ? targets(sel) : selected !== null ? [selected] : [];
      for (const i of idxs) {
        if (!folder.entries[i]?.isVideo) updateMark(i, { flag: "reject" });
      }
    },
    markUnflag: () => {
      if (!folder || home) return;
      if (spMarksLocked) {
        notifySpMarksLocked();
        return;
      }
      const idxs = view === "grid" ? targets(sel) : selected !== null ? [selected] : [];
      for (const i of idxs) {
        if (!folder.entries[i]?.isVideo) updateMark(i, { flag: null });
      }
    },
    toggleQuick: () => {
      if (!folder || home) return;
      const idxs = view === "grid" ? targets(sel) : selected !== null ? [selected] : [];
      if (idxs.length > 0) handleToggleQuickForSelection(idxs);
    },
    viewGrid: () => {
      if (!folder) return;
      setStatsOpen(false);
      setHome(false);
      setCmp(null);
      setView("grid");
    },
    viewLoupe: () => {
      if (!folder || items.length === 0) return;
      setStatsOpen(false);
      setHome(false);
      if (selected === null) setSelected(items[0]);
      setCmp(null);
      setView("loupe");
    },
    viewCompare: () => {
      if (!folder || items.length < 2) return;
      setStatsOpen(false);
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
    birdCrop: () => {
      if (home || !hasBirdCrops(sp)) return;
      if (view !== "grid") setView("grid");
      updateSettings({ gridBirdCrop: !settings.gridBirdCrop });
    },
    burstStack: () => {
      if (!folder || home) return;
      const next = !settings.burstStackEnabled;
      updateSettings({ burstStackEnabled: next });
      if (next && view !== "grid") setView("grid");
    },
    openWorkbench: () => {
      setStatsOpen(false);
      setHomeMode("cull");
      setHome(true);
    },
    openStats: () => {
      if (!settings.labBirdStats) return;
      setStatsOpen(true);
    },
    birdid: () => {
      if (!canIdentify) return;
      const entry = selected !== null && folder ? folder.entries[selected] : null;
      const activePath = entry && folder ? fullPathOfEntry(folder.root, entry.rel) : null;
      const hasSpRec = selected !== null && Boolean(sp?.records[selected]);
      setBirdIdDialog({
        initialImage: activePath,
        confirmPath: hasSpRec && activePath ? activePath : null,
      });
    },
    speciesLookup: () => {
      if (!canLookupSpecies) return;
      setSpeciesLookupDialog({ initialQuery: null, initialKey: null });
    },
    panoStitch: () => {
      if (!panoOn || !folder || home || panoDialog !== null) return;
      const idxs = targets(sel).filter((i) => !folder.entries[i]?.isVideo);
      if (idxs.length >= 2) {
        setPanoDialog({ generation: folder.generation, indices: idxs, autoPreview: false });
      }
    },
    helpGuide: () => {
      setHelpOpen(true);
    },
    helpOnboarding: () => {
      setStatsOpen(false);
      setHome(true);
      setLayout((s) => ({ ...s, left: true, right: true }));
      setOnboardingOpen(true);
    },
    helpWebsite: () => {
      void openExternalUrl("https://superpicky.app");
    },
    aboutApp: () => {
      setSettingsPage("about");
    },
  };
  useEffect(() => {
    return listenSafe<string>("menu-action", ({ payload }) => {
      const h = menuHandlersRef.current;
      // Global actions available even while Stats is open
      if (payload === "birdid") return h.birdid();
      if (payload === "species-lookup") return h.speciesLookup();
      if (payload === "settings") return h.settings();
      if (payload === "check-updates") return h.checkUpdates();
      if (payload === "help-guide") return h.helpGuide();
      if (payload === "help-onboarding") return h.helpOnboarding();
      if (payload === "help-website") return h.helpWebsite();
      if (payload === "about-app") return h.aboutApp();
      if (payload === "open-workbench") return h.openWorkbench();
      if (payload === "open-stats") return h.openStats();
      if (payload === "open-folder") return h.open();
      if (payload === "ingest") return h.ingest();
      if (statsOpenRef.current) return;
      switch (payload) {
        case "quick-export": h.quickExport(); break;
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
        case "bird-crop": h.birdCrop(); break;
        case "burst-stack": h.burstStack(); break;
        case "pano-stitch": h.panoStitch(); break;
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
        const batchPath = await sendTo(editor, folder.generation, idxs, folder.root, folder.entries);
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

  /** Next non-video entry from `from` in direction `dir` within the view, skipping `skip`. */
  const step = useCallback(
    (from: number, dir: 1 | -1, skip: number) => {
      let p = items.indexOf(from) + dir;
      while (p >= 0 && p < items.length) {
        const cand = items[p];
        if (cand !== skip && !folder?.entries[cand]?.isVideo) return cand;
        p += dir;
      }
      return undefined;
    },
    [items, folder],
  );

  const photoItemsCount = useMemo(
    () => (folder ? items.filter((i) => !folder.entries[i]?.isVideo).length : 0),
    [folder, items],
  );

  useEffect(() => {
    void panoProbe()
      .then((p) => setPanoSupported(p.supported))
      .catch(() => setPanoSupported(false));
  }, []);

  const panoIndices = useMemo(() => (folder ? targets(sel) : []), [folder, sel]);
  const panoOn = panoSupported && panoramaOn(settings);
  const panoEnabled = panoOn && !!folder && canStitch(folder.entries, panoIndices);

  useEffect(() => {
    void setPanoMenuVisible(panoOn).catch(() => {});
  }, [panoOn]);

  // BV_PANO=1|preview: select every photo and open the panorama dialog once listed (dev screenshots).
  useEffect(() => {
    if (pendingPano.current && folder && photoItemsCount >= 2 && !pendingRestore.current) {
      const autoPreview = pendingPano.current === "preview";
      pendingPano.current = null;
      const idxs = items.filter((i) => !folder.entries[i]?.isVideo);
      setSel({ active: idxs[0] ?? null, anchor: idxs[0] ?? null, set: new Set(idxs) });
      setPanoDialog({ generation: folder.generation, indices: idxs, autoPreview });
    }
  });

  const handlePanoSaved = useCallback(
    (path: string) => {
      const cur = folder;
      setPanoDialog(null);
      if (!cur) return;
      pendingSelectPath.current = path;
      setFileOpNotice(t("pano.saved", { name: path.split(/[\\/]/).pop() ?? path }));
      void load(cur.root, recursive, { refresh: true, keepPos: Math.max(0, selectedPos) });
    },
    [folder, recursive, selectedPos, load, t],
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
    ingestSources !== null ||
    panoDialog !== null ||
    (aeDialogDir !== null && !aeRun?.minimized) ||
    fileOpDialog !== null ||
    exifDialog !== null ||
    renameDialog !== null ||
    exportDialog !== null ||
    applePhotosDialog !== null ||
    spExportDialog !== null ||
    speciesDialog !== null ||
    batchesOpen;

  // 外部增删照片后自动刷新：等手停下来、没有对话框、不在对比或全屏时才做，并按文件找回选中的照片。
  // Photos added or deleted by other programs: reload once the user pauses, never under a dialog,
  // in compare or in full screen, and find the selected photos again by file.
  const folderChange = useRef<FolderChange | null>(null);
  const lastInput = useRef(0);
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
      fileOpBusy.current || pendingRestore.current !== null || spMarksLocked || performance.now() - lastInput.current < 1500;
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

  // Lightroom keyboard: arrows move, 0–5 rate, P/X/U flag, 6–9 colour, Tab panels.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (settingsPage !== null || ingestSources !== null || panoDialog !== null || exifDialog !== null || renameDialog !== null || exportDialog !== null || applePhotosDialog !== null || spExportDialog !== null || speciesDialog !== null) return;
      const target = e.target as HTMLElement;
      if (target.closest("input, textarea, select, [contenteditable]")) return;
      const key = shortcutKey(e);
      if (statsOpen) {
        if (appDialogOpen) return;
        // An open popover (Settings, Send…) takes this Esc for itself.
        if (document.querySelector("[data-popover-open]")) return;
        if (key === "escape" && !e.defaultPrevented && !e.metaKey && !e.ctrlKey && !e.altKey) {
          e.preventDefault();
          setStatsOpen(false);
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
          setSel((s) => all(s, items));
          return;
        }
        if (key === "d") {
          e.preventDefault();
          setSel(onlyActive);
          return;
        }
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
      if (key === "s" && !e.shiftKey) {
        e.preventDefault();
        if (!e.repeat) toggleSlideshow();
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
      if (key === "z" && view === "grid" && hasBirdCrops(sp)) {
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
        if (selected === null) setSelected(items[0]);
        setView("loupe");
        return;
      }
      if (key === "e") {
        e.preventDefault();
        if (selected === null) setSelected(items[0]);
        setView("loupe");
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
      const pos = Math.max(0, selectedPos);
      const move = (to: number) => {
        e.preventDefault();
        const p = Math.max(0, Math.min(items.length - 1, to));
        // Shift extends the selection from its anchor; a plain move collapses it.
        if (e.shiftKey && view !== "compare") setSel((s) => extendTo(s, p, items));
        else setSelected(items[p]);
      };
      switch (e.key) {
        case "ArrowLeft": return move(pos - 1);
        case "ArrowRight": return move(pos + 1);
        case "ArrowUp": return view === "grid" ? move(pos - cols.current) : undefined;
        case "ArrowDown": return view === "grid" ? move(pos + cols.current) : undefined;
        case "Home": return move(0);
        case "End": return move(items.length - 1);
      }
      if (selected === null || fileOpBusy.current) return;
      const k = key;
      const isMarkKey = (k >= "0" && k <= "9") || k === "p" || k === "x" || k === "u";
      if (isMarkKey && spMarksLocked) {
        e.preventDefault();
        notifySpMarksLocked();
        return;
      }
      // Grid: marks apply to the whole selection (excluding videos). Single / compare:
      // only the current photo, as in Lightroom, so a batch is never changed unseen.
      const to = (view === "grid" ? targets(sel) : [selected]).filter((i) => !folder.entries[i]?.isVideo);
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
      // Held down, a key marks one photo, not the rest of the folder.
      if (isMarkKey && view === "loupe" && !e.repeat && getSettings().autoAdvance) {
        const next = step(selected, 1, -1);
        if (next !== undefined) setSelected(next);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [items, selectedPos, selected, sel, setSelected, pick, view, cmp, step, applyCmp, enterCompare, folder, recent, openRecent, openVideoExternal, handleSend, handleRotate, ingestSources, panoDialog, exifDialog, renameDialog, exportDialog, applePhotosDialog, spExportDialog, speciesDialog, appDialogOpen, openQuickExport, spMarksLocked, notifySpMarksLocked, home, statsOpen, settingsPage, sp, toggleSlideshow, toggleSecondScreen]);

  // Remember the left/right panel state (not focus mode, which is temporary).
  useEffect(() => {
    if (inFocus(layout) || !savePanels.current) return;
    const cur = getSettings();
    if (cur.panelLeft !== layout.left || cur.panelRight !== layout.right) {
      updateSettings({ panelLeft: layout.left, panelRight: layout.right });
    }
  }, [layout]);

  const entry = folder && selected !== null ? folder.entries[selected] : null;
  /** 正在显示主页（而不是照片或鸟类统计）。The home page is on screen, not photos or bird stats. */
  const onHome = !statsOpen && (home || !folder);
  /** 屏幕上是照片时才显示照片用的按钮。Photo buttons show only while photos are on screen. */
  const photoTools = folder !== null && !onHome && !statsOpen;
  const sendableCount = folder ? filterSendableIndices(targets(sel), folder.entries).length : 0;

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
        <IconButton
          icon={House}
          label={onHome && folder ? `${t("keys.backToPhotos")} (Esc)` : t("toolbar.home")}
          active={onHome}
          onClick={() => {
            // 已在主页时再点一次：回到还开着的照片。On the home page already: back to the open photos.
            if (onHome) {
              if (folder) setHome(false);
              return;
            }
            if (fullscreenRef.current) exitFullscreen();
            setStatsOpen(false);
            setLayout(exitFocus);
            setView("grid");
            setHomeMode(spRun?.running ? "cull" : settings.startupMode);
            setHome(true);
          }}
        />
        {onHome && (
          <div data-tour="mode-toggle" className="shrink-0">
            <SegmentedControl
              iconOnly
              value={homeMode}
              onChange={setHomeMode}
              options={[
                { id: "cull", label: t("workbench.modeCull"), icon: Bird },
                { id: "browse", label: t("workbench.modeBrowse"), icon: Images },
              ]}
            />
          </div>
        )}
        {settings.labBirdStats && (
          <IconButton
            icon={BarChart3}
            label={t("toolbar.stats")}
            active={statsOpen}
            onClick={() => {
              if (fullscreenRef.current) exitFullscreen();
              setLayout(exitFocus);
              setStatsOpen((v) => !v);
            }}
          />
        )}
        {photoTools && (
          <SegmentedControl
            className="ml-4 shrink-0 group-data-[fit~=2]/bar:[&_button>span]:hidden group-data-[fit~=3]/bar:ml-0"
            value={view}
            onChange={(v) => {
              if (v === "compare") return enterCompare();
              if (v === "loupe" && selected === null && items.length > 0) setSelected(items[0]);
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
          {spRun && spRun.running && !((home || !folder) && homeMode === "cull") && (
            <button
              type="button"
              onClick={() => {
                if (fullscreenRef.current) exitFullscreen();
                setStatsOpen(false);
                setHomeMode("cull");
                setHome(true);
              }}
              className="flex h-8 items-center gap-1.5 rounded-md bg-accent/20 px-2.5 text-xs font-medium text-accent transition-colors hover:bg-accent/30"
              title={spRun.dir}
            >
              <Sparkles size={ICON.sm} className="animate-pulse text-accent" />
              <span className="tabular">
                SuperPicky {spRun.total > 0 ? `${Math.min(100, Math.round((spRun.done / spRun.total) * 100))}%` : "…"}
                {spRun.queue && ` ${spRun.queue.index + 1}/${spRun.queue.items.length}`}
              </span>
            </button>
          )}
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
          {photoTools && view !== "grid" && (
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
              <IconButton
                icon={Maximize2}
                label={`${t("keys.fullscreen")} (F)`}
                active={fullscreen}
                onClick={() => (fullscreen ? exitFullscreen() : enterFullscreen(view, selected ?? items[0] ?? null))}
              />
              <IconButton icon={Play} className="group-data-[fit~=4]/bar:hidden" label={`${t("keys.slideshow")} (S)`} onClick={toggleSlideshow} />
              <IconButton
                icon={MonitorUp}
                className="group-data-[fit~=4]/bar:hidden"
                label={`${t("keys.secondScreen")} (D)`}
                active={secondScreen}
                onClick={toggleSecondScreen}
              />
            </>
          )}
          {photoTools && sendableCount > 0 && (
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
          {photoTools && targets(sel).length > 0 && (
            <IconButton
              icon={ImageDown}
              label={t("quickExport.toolbarBtn")}
              active={exportDialog !== null}
              disabled={sendableCount === 0}
              onClick={() => setExportDialog({ generation: folder.generation, indices: targets(sel) })}
            />
          )}
          {photoTools && targets(sel).length > 0 && (
            <IconButton
              icon={Tag}
              label={t("exifEditor.toolbarBtn")}
              active={exifDialog !== null}
              onClick={() => setExifDialog({ generation: folder.generation, indices: targets(sel) })}
            />
          )}
          {photoTools && (targets(sel).length > 0 || (IS_MAC && photoItemsCount > 0)) && (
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
                  {IS_MAC && photoItemsCount > 0 && (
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
          {panoOn && photoTools && (
            <IconButton
              icon={PanelsLeftRight}
              label={t("pano.toolbarBtn")}
              disabled={!panoEnabled}
              onClick={() => setPanoDialog({ generation: folder.generation, indices: panoIndices, autoPreview: false })}
            />
          )}
          {photoTools && (
            <IconButton
              icon={RefreshCw}
              label={t("toolbar.reload")}
              onClick={() => {
                if (activeCollectionId) void openCollectionById(activeCollectionId, { refresh: true, keepPos: Math.max(0, selectedPos) });
                else void load(folder.root, recursive);
              }}
            />
          )}
          {photoTools && recent.length > 0 && (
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
          <IconButton
            icon={Download}
            label={t("ingest.toolbarBtn")}
            active={ingestSources !== null}
            onClick={() => setIngestSources([])}
          />
          <IconButton
            icon={Settings2}
            label={t("toolbar.settings")}
            active={settingsPage !== null}
            onClick={() => setSettingsPage((p) => (p ? null : "general"))}
          />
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

      {dbNotice && (
        <ErrorBanner className="shrink-0" message={dbNotice} onDismiss={() => setDbNotice(null)} />
      )}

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
        showRight={!fullscreen && layout.right && !statsOpen}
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
            onIngestCard={(p) => setIngestSources([p])}
            onEjectCard={(p) => {
              void ingestEject(p)
                .then(refreshCards)
                .catch((e) => setSendError(errorText(e)));
            }}
            onOpen={openAt}
            onFolderRenamed={(oldPath, newPath) => {
              if (!folder) return;
              const updated = replacePathPrefix(folder.root, oldPath, newPath);
              if (updated) {
                void load(updated, recursive, { refresh: true, keepPos: Math.max(0, selectedPos) });
              } else if (recursive && within(oldPath, folder.root)) {
                void load(folder.root, recursive, { refresh: true, keepPos: Math.max(0, selectedPos) });
              }
            }}
            onFolderDeleted={(deletedPath) => {
              if (!folder) return;
              if (within(folder.root, deletedPath)) {
                setFolder(null);
                setSel(EMPTY);
                setCmp(null);
                setView("grid");
              } else if (recursive && within(deletedPath, folder.root)) {
                void load(folder.root, recursive, { refresh: true, keepPos: Math.max(0, selectedPos) });
              }
            }}
            onDropPhotos={(indices, dest, mode) => void runMoveOrCopy(mode, indices, dest, "rename")}
            onRunSuperPicky={openSuperPickyFor}
            spRunningDir={spRun?.running ? spRun.dir : null}
            canExportReport={canExportReport}
            canExportEbird={canExportEbird}
            onExport={openSpExport}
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
            onRunAesthetics={aeOn ? openAestheticsFor : undefined}
            showAesthetics={aeOn}
          />
          </div>
        }
        center={
          statsOpen ? (
            <StatsPage onOpenPhoto={openStatsPhoto} onClose={() => setStatsOpen(false)} onNewTab={setStatsNewTab} blocked={appDialogOpen} />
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
                  items={items}
                  pos={selectedPos}
                  mark={selected !== null ? getMark(selected) : getMark(-1)}
                  zoom={zoom}
                  onZoom={setZoom}
                  ownsThumbRange={fullscreen || !layout.filmstrip}
                  onShown={onLoupeShown}
                  onContext={onContext}
                  showFocusPoint={settings.showFocusPoint}
                  clipHighlights={settings.showClipping || clipHover === "highlights"}
                  clipShadows={settings.showClipping || clipHover === "shadows"}
                  infoOverlay={settings.infoOverlay}
                  sp={sp && selected !== null ? (sp.records[selected] ?? null) : null}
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
                  onSelect={onPick}
                  onContext={onContext}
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
              onFilter={setFilter}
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
                setSelected(idx);
                setView("loupe");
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
                    (b.sourceRoot === folder.root || (recursive && within(b.sourceRoot, folder.root))),
                ).length
              }
              onOpenBatches={() => setBatchesOpen(true)}
              sp={sp}
              spFilter={spFilter}
              onSpFilter={setSpFilter}
              spSpecies={spSpecies}
              onRunSuperPicky={() => openSuperPickyFor(folder.root)}
              spRunning={Boolean(spRun?.running && isPathUnderRunningSuperPicky(folder.root, spRun.dir))}
              spProgressPct={
                spRun && spRun.total > 0 ? Math.min(100, Math.round((spRun.done / spRun.total) * 100)) : undefined
              }
              aesthetics={aesthetics}
              aeFilter={aeFilter}
              onAeFilter={setAeFilter}
              onRunAesthetics={aeOn ? () => openAestheticsFor(folder.root) : undefined}
              aeRunning={Boolean(aeRun?.running && isPathUnderRunningSuperPicky(folder.root, aeRun.dir))}
              aeProgressPct={
                aeRun && aeRun.total > 0 ? Math.min(100, Math.round((aeRun.done / aeRun.total) * 100)) : undefined
              }
              metaFilterOpen={metaFilterOpen}
              metaFilterActive={isMetaFilterActive(metaFilter)}
              onToggleMetaFilter={() => setMetaFilterOpen((v) => !v)}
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
              collectionTitle={activeCollectionTitle}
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
          ) : homeMode === "cull" ? (
            <SuperPickyWorkbench
              seedDir={spSeed}
              onSeedUsed={clearSpSeed}
              initialDirs={spDirsRef.current}
              onDirsChange={rememberSpDirs}
              runState={spRun}
              onStart={(dir, opts) => void handleStartSuperPicky(dir, opts)}
              onStartQueue={(items, shared) => void handleStartSuperPickyQueue(items, shared)}
              onReset={handleResetSuperPicky}
              onCancel={handleCancelSuperPicky}
              onOpenSettings={() => setSettingsPage("superpicky")}
              onViewResults={handleViewSuperPickyResults}
              canExportReport={canExportReport}
              canExportEbird={canExportEbird}
              onExport={openSpExport}
              workerStatus={workerStatus}
              tipsBar={
                settings.showHomeTips ? (
                  <HomeTipsBar
                    onOpenHelp={() => setHelpOpen(true)}
                    onDismiss={() => updateSettings({ showHomeTips: false })}
                  />
                ) : undefined
              }
            />
          ) : (
            <Welcome
              recent={recent}
              onOpen={openRecent}
              onPick={pick}
              tipsBar={
                settings.showHomeTips ? (
                  <HomeTipsBar
                    onOpenHelp={() => setHelpOpen(true)}
                    onDismiss={() => updateSettings({ showHomeTips: false })}
                  />
                ) : undefined
              }
            />
          )
        }
        right={
          !statsOpen && (home || !folder) ? (
            <HomeRightPanel
              spRun={spRun}
              recent={recent}
              onOpenRecent={openRecent}
              onOpenBirdId={() => setBirdIdDialog({ initialImage: null })}
              onOpenSpeciesLookup={() => setSpeciesLookupDialog({ initialQuery: null, initialKey: null })}
              onOpenIngest={() => setIngestSources([])}
              onOpenStats={settings.labBirdStats ? () => setStatsOpen(true) : undefined}
              onOpenVideoAnalysis={settings.labVideoAnalysis ? () => setVideoAnalysisOpen(true) : undefined}
              canIdentify={canIdentify}
              canLookupSpecies={canLookupSpecies}
            />
          ) : (
            <InfoPanel
              generation={folder?.generation ?? 0}
              idx={entry ? selected : null}
              entry={entry}
              mark={selected !== null ? getMark(selected) : getMark(-1)}
              sp={sp && selected !== null ? (sp.records[selected] ?? null) : null}
              aesthetics={aesthetics && selected !== null ? (aesthetics.records[selected] ?? null) : null}
              rotVersion={rotVersion}
              marksLocked={spMarksLocked}
              onMarksLocked={notifySpMarksLocked}
              clippingEnabled={settings.showClipping}
              onToggleClipping={() => updateSettings({ showClipping: !settings.showClipping })}
              onHoverClipping={setClipHover}
              onEditSpecies={
                folder && selected !== null && entry && !entry.isVideo && sp?.records[selected] ? openSpeciesEditor : undefined
              }
              onIdentifyBird={
                canIdentify && folder && entry && !entry.isVideo
                  ? () => {
                      const imgPath = fullPathOfEntry(folder.root, entry.rel);
                      const hasSpRec = selected !== null && Boolean(sp?.records[selected]);
                      setBirdIdDialog({
                        initialImage: imgPath,
                        confirmPath: hasSpRec ? imgPath : null,
                      });
                    }
                  : undefined
              }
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
          view={statsOpen ? (statsNewTab ? "statsNew" : "stats") : !folder || home ? "empty" : view === "compare" && !cmp ? "loupe" : view}
          canCompare={photoItemsCount >= 2}
          hasItems={items.length > 0}
          hasRecent={recent.length > 0}
          hasFolder={folder !== null}
          hasBirdCrops={hasBirdCrops(sp)}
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
                    onKeepCoverRejectOthers: spMarksLocked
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
              IS_MAC && (sendable.length > 0 || photoItemsCount > 0)
                ? () =>
                    setApplePhotosDialog({
                      scope: sendable.length > 0 ? "selected" : "filtered",
                    })
                : undefined
            }
            onExport={sendable.length > 0 ? () => setExportDialog({ generation: folder.generation, indices: idxs }) : undefined}
            onEditMeta={() => setExifDialog({ generation: folder.generation, indices: idxs })}
            onRename={() => setRenameDialog({ generation: folder.generation, indices: idxs })}
            onRotate={sendable.length > 0 ? (d) => void handleRotate(d, sendable) : undefined}
            onMove={() => setFileOpDialog({ kind: "move", indices: idxs })}
            onCopy={() => setFileOpDialog({ kind: "copy", indices: idxs })}
            onTrash={() => setFileOpDialog({ kind: "trash", indices: idxs })}
            onStitch={
              panoEnabled
                ? () => setPanoDialog({ generation: folder.generation, indices: idxs, autoPreview: false })
                : undefined
            }
            onIdentify={
              activePath && sendable.length > 0
                ? () => {
                    const hasSpRec = selected !== null && Boolean(sp?.records[selected]);
                    setBirdIdDialog({
                      initialImage: activePath,
                      confirmPath: hasSpRec ? activePath : null,
                    });
                  }
                : undefined
            }
            identifyDisabled={!canIdentify}
            identifyTooltip={t("birdid.engineUnsupported")}
            onClose={() => setCtxMenu(null)}
          />
        );
      })()}
      {birdIdDialog && (
        <BirdIdPanel
          initialImage={birdIdDialog.initialImage}
          canLookupSpecies={canLookupSpecies}
          onLookupSpecies={(query) =>
            setSpeciesLookupDialog({ initialQuery: query, initialKey: query })
          }
          onConfirmSpecies={
            birdIdDialog.confirmPath
              ? async (species) => {
                  const targetPath = birdIdDialog.confirmPath;
                  if (!targetPath) return;
                  if (spMarksLocked) {
                    notifySpMarksLocked();
                    return;
                  }
                  await ratingWriteback.flush();
                  await flushMarks();
                  const cfg = getSuperPickyConfig();
                  let out: WritebackOutcome;
                  fileOpBusy.current = true;
                  try {
                    out = await superpickySetSpecies([targetPath], species, cfg);
                  } finally {
                    if (!pendingRestore.current) fileOpBusy.current = false;
                  }
                  if (out.status === "unsupported") throw new Error(t("spSpecies.unsupported"));
                  if (out.status === "failed" && !out.items.some((i) => i.ok)) {
                    throw new Error(t("spWriteback.error", { detail: out.detail ?? "?" }));
                  }
                  setBirdIdDialog(null);
                  const failed = out.items.filter((i) => !i.ok);
                  if (failed.length > 0) {
                    const detail = failed
                      .slice(0, 3)
                      .map((f) => `${f.file}: ${errorText(f.error ?? "?")}`)
                      .join("; ");
                    setSendError(t("spSpecies.failed", { count: failed.length, detail }));
                  }
                  await refreshAfterWriteback.current(out.moved > 0).catch((e) => setSendError(errorText(e)));
                }
              : undefined
          }
          onClose={() => setBirdIdDialog(null)}
        />
      )}
      {speciesLookupDialog && (
        <BirdNameLookup
          initialQuery={speciesLookupDialog.initialQuery}
          initialKey={speciesLookupDialog.initialKey}
          onClose={() => setSpeciesLookupDialog(null)}
        />
      )}
      {panoDialog && (
        <PanoramaDialog
          generation={panoDialog.generation}
          indices={panoDialog.indices}
          autoPreview={panoDialog.autoPreview}
          onClose={() => setPanoDialog(null)}
          onSaved={handlePanoSaved}
        />
      )}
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
      {speciesDialog && folder && speciesDialog.generation === folder.generation && (
        <SpeciesEditDialog
          count={speciesDialog.indices.length}
          current={{
            cn: sp?.records[speciesDialog.ref]?.speciesCn ?? "",
            en: sp?.records[speciesDialog.ref]?.speciesEn ?? "",
          }}
          onSearch={searchSpeciesRef}
          onReidentify={reidentifyRef}
          onApply={applySpecies}
          onMarkNoBird={engineCaps.has("mark-no-bird") ? () => applySpecies("noBird", false) : undefined}
          onClose={() => setSpeciesDialog(null)}
        />
      )}
      {renameDialog && folder && renameDialog.generation === folder.generation && (
        <BatchRenameDialog
          generation={renameDialog.generation}
          indices={renameDialog.indices}
          entries={folder.entries}
          spRecords={sp?.records ?? null}
          beforeApply={async () => {
            assertPhotosFree(pathsOf(renameDialog.indices));
            // Star changes still queued carry the old file names.
            await ratingWriteback.flush();
          }}
          onClose={() => setRenameDialog(null)}
          onRenamed={(report: RenameReport) => {
            if (report.renamedEntries > 0) {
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
      {exportDialog && folder && exportDialog.generation === folder.generation && (
        <QuickExportDialog
          generation={exportDialog.generation}
          folderRoot={folder.root}
          indices={exportDialog.indices}
          entries={folder.entries}
          spRecords={sp?.records ?? null}
          onClose={() => setExportDialog(null)}
        />
      )}
      {IS_MAC && applePhotosDialog && folder && (() => {
        const toInputs = (idxs: readonly number[]): PhotoMetadataInput[] =>
          filterSendableIndices(idxs, folder.entries).map((idx) => ({
            path: fullPathOfEntry(folder.root, folder.entries[idx].rel),
            sp: sp?.records[idx] ?? null,
            mark: getMark(idx) ?? null,
          }));
        return (
          <ApplePhotosDialog
            rootDir={folder.root}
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
              void renameUndo(pairs, getSuperPickyConfig())
                .then((recordsError) => {
                  setRenameUndoBanner(null);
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
                  const detail = e === "cullUnfinished" ? t("batchRename.cullUnfinished") : errorText(e);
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
          currentRoot={folder.root}
          onConfirm={(dest, policy) => void runMoveOrCopy("move", fileOpDialog.indices, dest, policy)}
          onClose={() => setFileOpDialog(null)}
        />
      )}
      {fileOpDialog && folder && fileOpDialog.kind === "copy" && (
        <MoveCopyDialog
          mode="copy"
          count={fileOpDialog.indices.length}
          currentRoot={folder.root}
          onConfirm={(dest, policy) => void runMoveOrCopy("copy", fileOpDialog.indices, dest, policy)}
          onClose={() => setFileOpDialog(null)}
        />
      )}
      {fileOpDialog && fileOpDialog.kind === "trash" && (
        <TrashPhotosConfirm
          count={fileOpDialog.indices.length}
          onConfirm={() => void runTrashPhotos(fileOpDialog.indices)}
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
      {ingestSources !== null && (
        <IngestDialog
          initialSources={ingestSources}
          cards={cards}
          onRefreshCards={refreshCards}
          onOpenFolder={(dest) => {
            setTreeVersion((v) => v + 1);
            void load(dest, true);
          }}
          onClose={() => setIngestSources(null)}
        />
      )}
      {batchesOpen && (
        <BatchesDialog
          batches={batches}
          onClose={() => setBatchesOpen(false)}
          onWrittenBack={(srcRoot) => {
            if (folder && (folder.root === srcRoot || (recursive && within(srcRoot, folder.root)))) {
              void load(folder.root, recursive);
            }
          }}
        />
      )}
      {spExportDialog?.kind === "report" && (
        <ReportExportDialog dir={spExportDialog.dir} onClose={() => setSpExportDialog(null)} />
      )}
      {spExportDialog?.kind === "ebird" && (
        <EbirdExportDialog dir={spExportDialog.dir} onClose={() => setSpExportDialog(null)} />
      )}
      {updateDialogOpen && <UpdateCheckDialog onClose={() => setUpdateDialogOpen(false)} />}
      {videoAnalysisOpen && <VideoAnalysisDialog onClose={() => setVideoAnalysisOpen(false)} />}
      {helpOpen && (
        <HelpDialog
          onClose={() => setHelpOpen(false)}
          onOpenOnboarding={() => {
            setStatsOpen(false);
            setHome(true);
            setLayout((s) => ({ ...s, left: true, right: true }));
            setOnboardingOpen(true);
          }}
          onCheckUpdates={openUpdateDialog}
          onSwitchToBrowse={() => {
            setStatsOpen(false);
            setHome(true);
            setHomeMode("browse");
          }}
          onSwitchToCull={() => {
            setStatsOpen(false);
            setHome(true);
            setHomeMode("cull");
          }}
          onOpenBirdId={canIdentify ? () => setBirdIdDialog({ initialImage: null }) : undefined}
          onOpenStats={settings.labBirdStats ? () => setStatsOpen(true) : undefined}
          onOpenIngest={() => setIngestSources([])}
          onOpenSettings={() => setSettingsPage("general")}
        />
      )}
      {onboardingOpen && (
        <OnboardingDialog
          startupMode={settings.startupMode}
          onSelectMode={(startupMode) => {
            updateSettings({ startupMode });
            if (home || !folder) setHomeMode(startupMode);
          }}
          onFinish={() => {
            updateSettings({ onboardingCompleted: true });
            setOnboardingOpen(false);
          }}
          onOpenHelp={() => setHelpOpen(true)}
        />
      )}
      {splashVisible && <SplashScreen onDone={() => setSplashVisible(false)} />}
      {settingsPage && (
        <SettingsWindow
          page={settingsPage}
          onPage={setSettingsPage}
          onClose={() => setSettingsPage(null)}
          onCheckUpdates={openUpdateDialog}
          aestheticsRunning={Boolean(aeRun?.running)}
          onOpenVideoAnalysis={() => {
            setSettingsPage(null);
            setVideoAnalysisOpen(true);
          }}
          onOpenStats={() => {
            setSettingsPage(null);
            setStatsOpen(true);
          }}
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
              <SettingRow label={t("settings.startupMode")}>
                <SegmentedControl
                  options={[
                    { id: "cull", label: t("workbench.modeCull") },
                    { id: "browse", label: t("workbench.modeBrowse") },
                  ]}
                  value={settings.startupMode}
                  onChange={(startupMode) => {
                    updateSettings({ startupMode });
                    if (home || !folder) setHomeMode(startupMode);
                  }}
                />
              </SettingRow>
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
              <div className="flex flex-col gap-1">
                <Switch
                  checked={settings.gridBirdCrop}
                  onChange={(gridBirdCrop) => updateSettings({ gridBirdCrop })}
                  label={t("settings.gridBirdCrop")}
                />
                <span className="pl-9 text-xs text-text-tertiary">{t("settings.gridBirdCropDesc")}</span>
                <span className="pl-9 text-xs text-text-tertiary">{t("settings.gridBirdCropSpeed")}</span>
              </div>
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
              <SettingRow label={t("settings.slideshowSeconds")}>
                <SegmentedControl
                  options={["2", "4", "6", "10"].map((id) => ({ id, label: t("settings.seconds", { count: Number(id) }) }))}
                  value={String(settings.slideshowSeconds)}
                  onChange={(v) => updateSettings({ slideshowSeconds: Number(v) })}
                />
              </SettingRow>
              <Switch
                checked={settings.showSplash}
                onChange={(showSplash) => updateSettings({ showSplash })}
                label={t("settings.showSplash")}
              />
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
              <EditorsSettings pendingBatches={batches.length} />
              <LightroomSettings />
            </>
          }
        />
      )}
      {aeDialogDir && (!aeRun || !aeRun.minimized) && (
        <AestheticsDialog
          dir={aeDialogDir}
          defaultRecursive={folder?.root === aeDialogDir ? recursive : false}
          runState={aeRun}
          onStart={(dir, opts) => void handleStartAesthetics(dir, opts)}
          onCancel={handleCancelAesthetics}
          onMinimize={() => setAeRun((prev) => (prev ? { ...prev, minimized: true, dialogOpen: false } : prev))}
          onClose={() => {
            setAeDialogDir(null);
            if (!aeRun?.running) setAeRun(null);
          }}
        />
      )}
    </div>
  );
}

function SettingRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-xs font-medium text-text-secondary">{label}</span>
      {children}
    </div>
  );
}
