import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Crown, PanelsLeftRight, Sparkles, TreePine } from "lucide-react";
import { useTranslation } from "react-i18next";
import { aestheticsOn, labExports, panoramaOn, visibleAesthetics } from "../advancedFeatures";
import { AestheticsDialog, applyAestheticsEvent, type AestheticsRunState } from "../AestheticsDialog";
import {
  aestheticsCancel,
  aestheticsStart,
  lightroomSetLanguage,
  loadAesthetics,
  loadSuperPicky,
  panoProbe,
  searchSpeciesRef,
  superpickySessionSpecies,
  setPanoMenuVisible,
  setStatsMenuEnabled,
  setBirdidMenuEnabled,
  setSpeciesLookupMenuEnabled,
  superpickyCancel,
  superpickyForgetMissing,
  superpickyMarkNoBird,
  superpickyConfigGet,
  relocateMoved,
  superpickyPlan,
  superpickyProbe,
  superpickyReidentify,
  superpickySetRating,
  superpickyReset,
  superpickySetSpecies,
  superpickyStart,
  superpickyTelemetry,
  superpickyWarmup,
  superpickyWorkerStatus,
  type AestheticsEvent,
  type AestheticsFolder,
  type AestheticsRunOptions,
  type ExportKind,
  type Opened,
  type SuperPickyEvent,
  type SuperPickyFolder,
  type SuperPickyRunOptions,
  type SuperPickyWorkerStatus,
  reviewAddCulled,
} from "../api";
import { startAutoCull, type AutoCullItem } from "../autoCull";
import { superpickyBurstStacks } from "../burstStack";
import { BirdIdPanel } from "../BirdIdPanel";
import { BirdNameLookup } from "../BirdNameLookup";
import { allCollectionPaths, collectionIdOfRoot, fullPathOfEntry, isCollectionRoot, movePhotosInCollections, normalizePhotoPath } from "../collections";
import { folderRoots, spansFolders } from "../review";
import { speciesOfRoot } from "../speciesView";
import { announceCompletion, queueDeservesSound } from "../completionSound";
import { engineConfigJobs } from "../engineConfigSaver";
import { valuesOf } from "../engineSettings";
import { originalsOf, recordOrOriginal } from "../edited";
import { errorText } from "../errorText";
import { entryPath } from "../entryPath";
import { EbirdExportDialog, ReportExportDialog } from "../ExportDialogs";
import { flushMarks, getMark, setRatingChangeHandler, setRatingClearsFlag, setSuperPickyRatings } from "../marks";
import { OnboardingDialog, STEPS, startupSteps, type TourStep } from "../OnboardingDialog";
import { canStitch } from "../pano";
import { PanoramaDialog } from "../PanoramaDialog";
import { assertPhotosFree, cullingDirs, photosLockedMessage, setPhotoLocks } from "../photoLocks";
import { setSavedRecursive } from "../recursivePrefs";
import { targets } from "../selection";
import { getSettings, startPage, updateSettings, useSettings, type StartupMode } from "../settings";
import { startPageOptions } from "../startPages";
import { BestPhotosPage, type BestPageStart } from "../library/BestPhotosPage";
import { birdLibraryChoose } from "../library/libraryApi";
import { AtlasPage } from "../atlas/AtlasPage";
import { RecordBatchDialog, type RecordSource } from "../atlas/RecordBatchDialog";
import { RecordConfirmDialog, type RecordCandidateInput } from "../atlas/RecordConfirmDialog";
import { SplashScreen } from "../SplashScreen";
import { VideoAnalysisDialog } from "../VideoAnalysisDialog";
import { SpeciesEditDialog } from "../SpeciesEditDialog";
import { createRatingWriteback, speciesLabel, type SpeciesName, type WritebackOutcome, type WritebackReport } from "../spWriteback";
import { folderWasTouched, runOptionsFor, runQueue, sharedOptionsFrom, type SpQueueItem, type SpSharedOptions } from "../spQueue";
import { applyEngineValues, DEFAULT_PARAMS } from "../quickParams";
import { appendLog } from "../spRunLog";
import { applySuperPickyEvent, type SuperPickyRunState } from "../SuperPickyDialog";
import { SuperPickyWorkbench, type HomeViewMode } from "../SuperPickyWorkbench";
import { listenSafe } from "../tauriListen";
import { getSuperPickyConfig, isPathUnderRunningSuperPicky } from "../superpickyRunner";
import { Button, ErrorBanner, ICON, IconButton, SegmentedControl } from "../ui";
import { useEngineCapabilities } from "../useEngineCapabilities";
import {
  buildSpeciesList,
  compareCulling,
  cullingActive,
  cullingReady,
  defaultSpViewState,
  hasBirdCrops,
  hasSpeciesInFolder,
  matchesCulling,
  NO_AE_FILTER,
  NO_SP_FILTER,
  type AestheticsFilter,
  type CullingView,
  type SpFilter,
} from "./filter";
import { mergeWholeSpecies, planWholeSpecies } from "./mergeSpecies";
import type { Culling, CullingHostRef, CullingState, FolderOpenedOptions } from "./types";

/**
 * 选鸟部分的全部状态和界面，由主界面调用一次。
 * All state and UI of the culling part; the app calls it once.
 */
/** 打开的文件夹（或批次里的某一天）在任务的文件夹里 / The open folder, or a day of the open batch, is part of the run. */
const runTouches = (cur: Opened | null, dir: string) =>
  cur !== null && folderRoots(cur).some((r) => isPathUnderRunningSuperPicky(r, dir));

/** 选鸟搬动照片后，收藏跟着换路径 / Collections follow photos that culling moved. */
async function followMovedPhotos(): Promise<void> {
  const paths = allCollectionPaths();
  if (paths.length === 0) return;
  try {
    movePhotosInCollections(await relocateMoved(paths));
  } catch (e) {
    console.warn("collections:", e);
  }
}

export function useCulling({ folder, view, selected, sel, home, recursive }: CullingState, host: CullingHostRef): Culling {
  const { t, i18n } = useTranslation();
  const settings = useSettings();
  const engineCaps = useEngineCapabilities(true);

  // ---- 正在运行的任务 / Running jobs ----
  const [spRun, setSpRun] = useState<SuperPickyRunState | null>(null);
  const spRunRef = useRef<SuperPickyRunState | null>(null);
  spRunRef.current = spRun;
  const [aeRun, setAeRun] = useState<AestheticsRunState | null>(null);
  const aeRunRef = useRef<AestheticsRunState | null>(null);
  aeRunRef.current = aeRun;
  /** 多目录队列的取消标志：点取消后置 true，runQueue 据此停止后续文件夹。Cancellation flag for the multi-folder queue: set on cancel so runQueue stops the remaining folders. */
  const spQueueCancelRef = useRef(false);
  const [aeDialogDir, setAeDialogDir] = useState<string | null>(null);
  const marksLocked = spRun?.running === true && runTouches(folder, spRun.dir);
  const notifyMarksLocked = useCallback(() => {
    host.current.notify(t("spRun.marksLocked"));
  }, [t]);
  // What the running jobs use right now, for every action that changes photo files.
  setPhotoLocks({ culling: cullingDirs(spRun), aesthetics: aeRun?.running ? aeRun.dir : null });

  // ---- 选鸟首页和统计页 / Culling home and statistics page ----
  const [homeMode, setHomeMode] = useState<HomeViewMode>(() => (settings.startupMode === "browse" ? "browse" : "cull"));
  const [spSeed, setSpSeed] = useState<string[] | null>(null);
  const clearSpSeed = useCallback(() => setSpSeed(null), []);
  /** Folders listed on the culling page; kept here so leaving the page does not lose them. */
  const spDirsRef = useRef<string[]>([]);
  const rememberSpDirs = useCallback((dirs: string[]) => {
    spDirsRef.current = dirs;
  }, []);
  /** 报告 / eBird 导出对话框状态。Report / eBird export dialog state. */
  const [spExportDialog, setSpExportDialog] = useState<{ kind: ExportKind; dir: string } | null>(null);
  /** Bird statistics page shown in the main area; opening any folder leaves it. */
  // 有引导要看时先停在首页，引导指的都是那里的东西，看完再进图鉴。
  // With a guide to show, start on the home page it points at; the atlas opens afterwards.
  const [atlasOpen, setAtlasOpen] = useState(() => startPage(settings) === "atlas" && startupSteps(settings) === null);
  /** 「鸟种精选」整页，可以盖在图鉴上面 / The best photos page; it may lie over the atlas. */
  const [bestPage, setBestPage] = useState<BestPageStart | null>(null);
  /** 是从生命树里打开的「按鸟种看」/ The By Species page had been opened over the atlas. */
  const bestOverAtlas = useRef(false);
  const [chosen, setChosen] = useState<{ generation: number; path: string | null } | null>(null);
  const statsOpen = atlasOpen || bestPage !== null;
  /** 打开图鉴，或离开所有整页 / Opens the atlas, or leaves every full page. */
  const setStatsOpen = useCallback((open: boolean) => {
    setAtlasOpen(open);
    setBestPage(null);
  }, []);
  const [recordBatch, setRecordBatch] = useState<RecordSource | null>(null);
  const [recordCandidate, setRecordCandidate] = useState<RecordCandidateInput | null>(null);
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
    if (!statsOpen && (home || !folder) && homeMode === "cull") {
      const targets = settings.superpickyAutoIdentify ? ["cull", "birdid"] : ["cull"];
      void superpickyWarmup(targets, getSuperPickyConfig(i18n.language)).catch(() => {});
    }
  }, [statsOpen, home, folder, homeMode, settings.superpickyAutoIdentify, i18n.language]);

  // ---- 识鸟、鸟名查询、视频、接片、首次引导 / BirdID, name lookup, video, panorama, first launch ----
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
  const [videoAnalysisOpen, setVideoAnalysisOpen] = useState(false);
  const [splashVisible, setSplashVisible] = useState<boolean>(() => settings.showSplash);
  const [tourSteps, setTourSteps] = useState<readonly TourStep[] | null>(null);
  const [panoSupported, setPanoSupported] = useState(false);
  const [panoDialog, setPanoDialog] = useState<{ generation: number; indices: number[]; autoPreview: boolean } | null>(null);
  /** BV_PANO: open the panorama dialog once the folder is listed (dev screenshots). */
  const pendingPano = useRef<"open" | "preview" | null>(null);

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

  // Once the splash is gone: the whole guide on first launch, only the Labs page after an update.
  const onboardingCheckedRef = useRef(false);
  useEffect(() => {
    if (splashVisible || onboardingCheckedRef.current) return;
    onboardingCheckedRef.current = true;
    setTourSteps(startupSteps(settings));
  }, [splashVisible, settings]);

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
  // BV_PANO=1|preview: select every photo and open the panorama dialog once listed.
  useEffect(() => {
    if (!pendingPano.current || !folder || host.current.restoring()) return;
    const idxs = host.current.items().filter((i) => !folder.entries[i]?.isVideo);
    if (idxs.length < 2) return;
    const autoPreview = pendingPano.current === "preview";
    pendingPano.current = null;
    host.current.select(idxs);
    setPanoDialog({ generation: folder.generation, indices: idxs, autoPreview });
  });

  // ---- 读取结果、筛选和排序 / Results, filters and sort order ----
  const [sp, setSp] = useState<SuperPickyFolder | null>(null);
  const [spFilter, setSpFilter] = useState<SpFilter>(NO_SP_FILTER);
  const [aeData, setAesthetics] = useState<AestheticsFolder | null>(null);
  const [aeWanted, setAeFilter] = useState<AestheticsFilter>(NO_AE_FILTER);
  const aeOn = aestheticsOn(settings);
  // What the rest of the app sees: nothing while the feature is hidden.
  const { data: aesthetics, filter: aeFilter } = visibleAesthetics(aeOn, aeData, aeWanted);
  /** Generation whose SuperPicky lookup finished (found, absent or failed). */
  const [spReadyGen, setSpReadyGen] = useState(0);
  /** Generation whose Q-ReAlign aesthetics lookup finished. */
  const [aeReadyGen, setAeReadyGen] = useState(0);
  /** A SuperPicky / aesthetics database of the open folder exists but could not be read. */
  const [dbNotice, setDbNotice] = useState<string | null>(null);

  const english = i18n.language === "en";
  const originals = folder ? originalsOf(folder.entries) : undefined;
  const cullView = useMemo<CullingView>(
    () => ({ sp, aesthetics, spFilter, aeFilter, english, originals }),
    [sp, aesthetics, spFilter, aeFilter, english, originals],
  );
  const matches = useCallback(
    (idx: number) => matchesCulling(cullView, idx, !!folder?.entries[idx]?.isVideo),
    [cullView, folder],
  );
  const compare = useMemo(
    () => compareCulling(cullView, (i) => !!folder?.entries[i]?.isVideo, (i) => getMark(i).rating),
    [cullView, folder],
  );
  // Changes identity when readiness may have changed: the position restore re-runs on it.
  const filterReady = useCallback(
    (generation: number) => cullingReady(cullView, generation, spReadyGen, aeReadyGen),
    [cullView, spReadyGen, aeReadyGen],
  );

  const speciesFor = useCallback(
    (indices: readonly number[]) =>
      sp ? buildSpeciesList(cullView, (i) => !!folder?.entries[i]?.isVideo, indices) : undefined,
    [sp, cullView, folder],
  );

  // 目录刷新（如批量改鸟种）或切换语言后，若当前选中的鸟种在全目录已无记录，
  // 自动退回「全部鸟种」，避免下拉视觉回退而网格因旧条件变空（issue 157）。
  // After a refresh (e.g. batch species rename) or locale switch, clear
  // spFilter.species when no record in the folder matches it anymore (issue 157).
  useEffect(() => {
    if (!sp || spFilter.species === null) return;
    if (!hasSpeciesInFolder(sp, spFilter.species, english)) {
      setSpFilter((f) => (f.species === spFilter.species ? { ...f, species: null } : f));
    }
  }, [sp, spFilter.species, english]);

  const groupBursts = useCallback<Culling["groupBursts"]>(
    (items, entries, mark, taken, fps) =>
      superpickyBurstStacks(sp ? items.filter((i) => sp.records[i]) : [], entries, (i) => sp?.records[i], mark, taken, fps),
    [sp],
  );

  const onFolderOpened = (opened: Opened, { refresh, applyDefaults }: FolderOpenedOptions) => {
    setSp(null);
    setAesthetics(null);
    setDbNotice(null);
    // 列好了才离开「按鸟种看」，免得中间闪一下首页 / The By Species page stays until now, or the home page would flash.
    if (opened.species && !refresh) setStatsOpen(false);
    if (!refresh) setAeFilter(NO_AE_FILTER);
    if (!refresh || applyDefaults) setSpFilter(NO_SP_FILTER);
    const gen = opened.generation;
    const rels = opened.entries.map((e) => e.rel);
    const current = () => host.current.folder()?.generation === gen;
    // A database that exists but cannot be read is shown, not mistaken for "no results".
    const dbProblem = (key: string, detail: string) => {
      if (current()) setDbNotice(t(key, { detail }));
    };
    void loadSuperPicky(gen, opened.root, rels)
      .then((res) => {
        if (!current()) return;
        setSp(res);
        // Unrated files (no xmp:Rating) show SuperPicky's star from report.db.
        // 修后的版本没评过星时显示原片的 / An edited version without a rating shows its original's.
        const from = originalsOf(opened.entries);
        setSuperPickyRatings(gen, res ? res.records.map((_, i) => recordOrOriginal(res.records, from, i)?.rating ?? 0) : null);
        // 按鸟种打开时一张都不藏 / A species shows every photo.
        if ((applyDefaults ?? !refresh) && res && !opened.species) {
          const defaults = defaultSpViewState(res);
          setSpFilter(defaults.spFilter);
          // 一批里可能有还没选的一天，按星级筛会把那天整个藏起来。
          // One day of a batch may not be culled yet: a star filter would hide all of it.
          const partly = !!opened.review && res.records.some((r, i) => !r && !opened.entries[i].isVideo && from[i] < 0);
          if (defaults.minRating > 0 && !partly) host.current.setMinRating(defaults.minRating);
        }
        if (res?.unreadable.length) dbProblem("error.superpickyDbUnreadable", res.unreadable.join(", "));
      })
      .catch((e) => dbProblem("error.superpickyDbUnreadable", errorText(e)))
      .finally(() => setSpReadyGen(gen));
    if (aestheticsOn(getSettings())) {
      void loadAesthetics(opened.root, rels)
        .then((res) => {
          if (!current()) return;
          setAesthetics(res);
          if (res?.unreadable.length) dbProblem("error.aestheticsDbUnreadable", res.unreadable.join(", "));
        })
        .catch((e) => dbProblem("error.aestheticsDbUnreadable", errorText(e)))
        .finally(() => setAeReadyGen(gen));
    } else {
      setAeReadyGen(gen); // Nothing to load, but the position restore waits for this.
    }
  };

  const onCollectionOpened = (generation: number, refresh: boolean) => {
    setSp(null);
    setAesthetics(null);
    setSpReadyGen(generation);
    setAeReadyGen(generation);
    if (!refresh) {
      setSpFilter(NO_SP_FILTER);
      setAeFilter(NO_AE_FILTER);
    }
  };

  // Aesthetics turned on or off in Labs while a folder is open.
  const aeWasOn = useRef(aeOn);
  useEffect(() => {
    if (aeWasOn.current === aeOn) return;
    aeWasOn.current = aeOn;
    setAesthetics(null);
    setAeFilter(NO_AE_FILTER);
    const cur = host.current.folder();
    // Collections never carry scores, see `onCollectionOpened`.
    if (!aeOn || !cur || collectionIdOfRoot(cur.root)) return;
    void loadAesthetics(cur.root, cur.entries.map((e) => e.rel))
      .then((res) => {
        if (host.current.folder()?.generation === cur.generation) setAesthetics(res);
      })
      .catch((e) => setDbNotice(t("error.aestheticsDbUnreadable", { detail: errorText(e) })));
  }, [aeOn, t]);

  // ---- 写回改星、改种 / Writing star and species changes back ----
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
        host.current.notify(t("spWriteback.unsupported"));
      }
      return;
    }
    if (r.error) host.current.fail(t("spWriteback.error", { detail: errorText(r.error) }));
    else if (r.failed.length > 0) {
      const detail = r.failed
        .slice(0, 3)
        .map((f) => `${f.file}: ${errorText(f.error ?? "?")}`)
        .join("; ");
      host.current.fail(t("spWriteback.failed", { count: r.failed.length, detail }));
    }
    if (r.sent > 0) {
      void refreshAfterWriteback.current(r.moved > 0).catch((e) => host.current.fail(errorText(e)));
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
    if (moved) await followMovedPhotos();
    const cur = host.current.folder();
    if (!cur) return;
    if (moved) {
      // Files moved between rating / species folders: re-list, keeping the position (as after a move).
      await host.current.relist();
    } else {
      // Only report.db changed (rating, caption, species): re-read it for the info panel and filters.
      const gen = cur.generation;
      const res = await loadSuperPicky(gen, cur.root, cur.entries.map((e) => e.rel));
      if (host.current.folder()?.generation !== gen) return;
      setSp(res);
      const from = originalsOf(cur.entries);
      setSuperPickyRatings(gen, res ? res.records.map((_, i) => recordOrOriginal(res.records, from, i)?.rating ?? 0) : null);
    }
  };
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
  const [speciesDialog, setSpeciesDialog] = useState<{ generation: number; indices: number[]; ref: number; whole: boolean } | null>(null);
  /** 改鸟种会作用于哪些照片：网格里是选中的，单图里是当前这张。The photos a species change applies to. */
  const speciesTargets = useCallback((cur: Opened | null, records: SuperPickyFolder | null) => {
    if (!cur || selected === null) return [];
    const raw = view === "grid" ? targets(sel) : [selected];
    return raw.filter((i) => cur.entries[i] && !cur.entries[i].isVideo && records?.records[i]);
  }, [selected, view, sel]);
  const openSpeciesEditor = useCallback((whole = false) => {
    const cur = host.current.folder();
    if (!cur || selected === null) return;
    if (marksLocked) {
      notifyMarksLocked();
      return;
    }
    const indices = speciesTargets(cur, spRef.current);
    if (indices.length === 0) return;
    setSpeciesDialog({ generation: cur.generation, indices, ref: indices.includes(selected) ? selected : indices[0], whole });
  }, [selected, speciesTargets, marksLocked, notifyMarksLocked]);
  const applySpecies = useCallback(
    async (species: SpeciesName | "noBird", whole: boolean) => {
      const cur = host.current.folder();
      const dlg = speciesDialog;
      if (!cur || !dlg || dlg.generation !== cur.generation) throw new Error(t("spSpecies.folderChanged"));
      const paths = dlg.indices.map((i) => entryPath(cur, i)).filter((p): p is string => p !== null);
      const refPath = entryPath(cur, dlg.ref);
      const refRec = spRef.current?.records[dlg.ref];
      // "Whole species" changes the folder's other photos too, so check the folder itself.
      assertPhotosFree(whole && refPath ? [...paths, ...folderRoots(cur)] : paths);
      // Pending star changes and XMP writes first: SuperPicky may move these files.
      await ratingWriteback.flush();
      await flushMarks();
      const cfg = getSuperPickyConfig();
      const out = await host.current.whileBusy<WritebackOutcome>(() =>
        species === "noBird"
          ? superpickyMarkNoBird(paths, cfg)
          : whole && refRec && spRef.current
            ? mergeWholeSpecies(cur, spRef.current, dlg.ref, species, cfg)
            : superpickySetSpecies(paths, species, cfg),
      );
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
        host.current.fail(t("spSpecies.failed", { count: failed.length, detail }));
      }
      // The dialog is closed by now: report a failed refresh in the app, not in it.
      // "Not a bird" also changes the stars in the file, so always re-list to re-read them.
      await refreshAfterWriteback.current(out.moved > 0 || species === "noBird").catch((e) => host.current.fail(errorText(e)));
    },
    // refreshAfterWriteback and host are refs.
    [speciesDialog, ratingWriteback, t],
  );
  const planSpecies = useCallback(
    (species: SpeciesName) => {
      const cur = host.current.folder();
      if (!cur || !speciesDialog || speciesDialog.generation !== cur.generation || !spRef.current)
        return Promise.reject(new Error(t("spSpecies.folderChanged")));
      return planWholeSpecies(cur, spRef.current, speciesDialog.ref, species, getSuperPickyConfig());
    },
    [speciesDialog, t],
  );
  const sessionSpecies = useCallback(async () => {
    const cur = host.current.folder();
    if (!cur || speciesDialog?.generation !== cur.generation) return [];
    return superpickySessionSpecies(cur.root, cur.entries.map((e) => e.rel));
  }, [speciesDialog]);
  const reidentifyRef = useCallback(() => {
    const cur = host.current.folder();
    const path = cur && speciesDialog ? entryPath(cur, speciesDialog.ref) : null;
    if (!path) return Promise.reject(new Error(t("spSpecies.folderChanged")));
    const locked = photosLockedMessage([path]);
    if (locked !== null) return Promise.reject(new Error(locked));
    return superpickyReidentify([path], 5, getSuperPickyConfig());
  }, [speciesDialog, t]);

  useEffect(() => {
    // A manual rating voids a SuperPicky photo's flag (SuperPicky clears it on write-back).
    setRatingClearsFlag((idx) => {
      const entry = host.current.folder()?.entries[idx];
      return !!entry && !entry.isVideo && !!spRef.current?.records[idx];
    });
    setRatingChangeHandler((gen, idx, rating) => {
      const cur = host.current.folder();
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

  // ---- 选片任务和美学评分 / Culling runs and aesthetics scoring ----
  useEffect(() => {
    return listenSafe<SuperPickyEvent>("superpicky-progress", ({ payload }) => {
      setSpRun((prev) => (prev && prev.running ? applySuperPickyEvent(prev, payload) : prev));
    });
  }, []);

  useEffect(() => {
    return listenSafe<AestheticsEvent>("aesthetics-progress", ({ payload }) => {
      setAeRun((prev) => (prev && prev.running ? applyAestheticsEvent(prev, payload) : prev));
      if (payload.event === "item_done") {
        const cur = host.current.folder();
        const runDir = aeRunRef.current?.dir;
        if (cur && runDir && runTouches(cur, runDir)) {
          const normRun = runDir.replace(/\\/g, "/").replace(/\/+$/, "");
          const normRoot = cur.root.replace(/\\/g, "/").replace(/\/+$/, "");
          const absItem = `${normRun}/${payload.rel.replace(/\\/g, "/")}`;
          const targetRel = spansFolders(cur)
            ? absItem
            : absItem.startsWith(`${normRoot}/`) ? absItem.slice(normRoot.length + 1) : payload.rel;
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
        host.current.treeChanged();
        const cur = host.current.folder();
        if (cur && runTouches(cur, dir)) {
          const gen = cur.generation;
          void loadAesthetics(cur.root, cur.entries.map((e) => e.rel))
            .then((res) => {
              if (host.current.folder()?.generation === gen) setAesthetics(res);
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

  const { report: canExportReport, ebird: canExportEbird } = labExports(settings, labCaps);
  const canIdentify = engineCaps.has("identify-json");
  const canLookupSpecies = engineCaps.has("species-search");

  useEffect(() => {
    void setBirdidMenuEnabled(canIdentify).catch(() => {});
  }, [canIdentify]);

  useEffect(() => {
    void setSpeciesLookupMenuEnabled(canLookupSpecies).catch(() => {});
  }, [canLookupSpecies]);

  const openSuperPickyFor = useCallback((...dirs: string[]) => {
    host.current.exitFullscreen();
    setStatsOpen(false);
    host.current.exitFocus();
    setHomeMode("cull");
    host.current.setHome(true);
    if (!spRunRef.current?.running) {
      setSpRun(null);
      // "Cull this folder" means this one: do not start folders listed earlier along with it.
      spDirsRef.current = [];
      setSpSeed(dirs);
    }
  }, []);

  /**
   * 选片完成后刷新目录树与当前视图：用户正看着该文件夹（或其子目录）时重新加载。
   * Refresh the folder tree and the current view after a culling run: reload when the user is viewing this folder (or a subfolder of it).
   */
  const refreshAfterRun = useCallback(
    (dir: string, organized: boolean) => {
      void followMovedPhotos();
      host.current.treeChanged();
      // Auto-refresh if the user is currently viewing this folder (or a subfolder of it).
      const cur = host.current.folder();
      if (cur && runTouches(cur, dir)) {
        const nextRec = organized ? true : host.current.recursive();
        if (organized && !spansFolders(cur) && !host.current.recursive()) {
          host.current.setRecursive(true);
          setSavedRecursive(cur.root, true);
        }
        host.current.load(cur.root, nextRec, { refresh: true, keepHome: true, applySpDefaults: true });
      }
    },
    [],
  );

  /** 选完的文件夹进「待复核」；图库的上级不加，并说明原因 / Culled folders go on the review list; a folder of the whole library does not, and the user is told. */
  const listForReview = useCallback(
    async (dirs: string[]) => {
      if (dirs.length === 0 || !getSettings().reviewEnabled) return;
      try {
        const leftOut = await reviewAddCulled(dirs);
        if (leftOut.length > 0) {
          const name = leftOut[0].split(/[\\/]/).filter(Boolean).pop() ?? leftOut[0];
          host.current.notify(t("review.leftOut", { name }));
        }
      } catch (e) {
        console.warn("review:", e);
      }
    },
    [t],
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
        if (outcome.status === "ok") {
          void listForReview([dir]);
          void announceCompletion();
        }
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
    [refreshAfterRun, listForReview, t],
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
          // 引擎跑过这一项：先刷新目录树与当前视图（副作用放在状态更新之外，保持 updater 纯）。
          // The engine ran on this entry: refresh the tree and the current view first (side effects stay outside the updater so it stays pure).
          if (folderWasTouched(item.result)) {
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
      void listForReview(result.filter((it) => it.result === "done").map((it) => it.dir));
      if (queueDeservesSound(result, spQueueCancelRef.current)) void announceCompletion();
    },
    [refreshAfterRun, listForReview],
  );

  const cullImported = useCallback(
    async (dirs: string[], flat: boolean) => {
      const cfg = getSuperPickyConfig();
      const listInWorkbench = () => {
        if (!spRunRef.current?.running) spDirsRef.current = [];
        setSpSeed(dirs);
      };
      const result = await startAutoCull(dirs, flat, {
        isBusy: () => Boolean(spRunRef.current?.running || aeRunRef.current?.running),
        engineReady: async () => (await superpickyProbe(cfg)).status === "ready",
        readParams: async () => {
          const got = await engineConfigJobs(() => superpickyConfigGet(cfg));
          const params = applyEngineValues(DEFAULT_PARAMS, got ? valuesOf(got) : {});
          return {
            shared: sharedOptionsFrom(params),
            aesShare: params.ratingAlgorithm === "v2" ? params.aesShare : null,
          };
        },
        plan: (dir, shared) => superpickyPlan(dir, { ...shared, resume: false }, cfg),
        start: (items: AutoCullItem[], shared) => {
          listInWorkbench();
          // 与选片台一致：一个文件夹时能直接看结果 / Like the workbench: a single folder offers its results.
          const only = items.length === 1 ? runOptionsFor(items[0].action, shared) : null;
          if (only) void handleStartSuperPicky(items[0].dir, only);
          else void handleStartSuperPickyQueue(items, shared);
        },
        openWorkbench: () => {
          listInWorkbench();
          if (!spRunRef.current?.running) setSpRun(null);
          host.current.exitFullscreen();
          host.current.exitFocus();
          setStatsOpen(false);
          setHomeMode("cull");
          host.current.setHome(true);
        },
      });
      // 导入窗口可能已经关了 / The import window may be closed by now.
      if (result.kind === "workbench") host.current.notify(t(`autoCull.reason.${result.reason}`));
      return result;
    },
    [handleStartSuperPicky, handleStartSuperPickyQueue, t],
  );

  const handleResetSuperPicky = useCallback(
    async (dir: string, clearSpeciesLocks = false, allowDeep = false) => {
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
      await superpickyReset(dir, getSuperPickyConfig(), clearSpeciesLocks, allowDeep);
      await followMovedPhotos();
      host.current.treeChanged();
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
      const cur = host.current.folder();
      if (cur && runTouches(cur, dir)) {
        // 星级已清空，看结果时自动加的星级筛选也要清掉，否则照片页会一张都不显示。
        // The stars are gone: drop the star filter the results view set, or no photo would show.
        host.current.load(cur.root, host.current.recursive(), { refresh: true, keepHome: true, applySpDefaults: true });
      }
    },
    [t],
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
      host.current.setHome(false);
      const cur = host.current.folder();
      if (cur && runTouches(cur, dir)) {
        const nextRec = organized ? true : host.current.recursive();
        if (organized && !spansFolders(cur) && !host.current.recursive()) {
          host.current.setRecursive(true);
          setSavedRecursive(cur.root, true);
        }
        host.current.load(cur.root, nextRec, { refresh: true, keepHome: true, applySpDefaults: true });
      } else if (organized) {
        setSavedRecursive(dir, true);
        host.current.load(dir, true);
      } else {
        host.current.openAt(dir);
      }
    },
    [],
  );

  const openWorkbench = () => {
    setStatsOpen(false);
    setHomeMode("cull");
    host.current.setHome(true);
  };
  const onCullHome = (home || !folder) && homeMode === "cull";
  /** 任务正用着打开的文件夹 / The run is working on the open folder. */
  const busyHere = (run: { running: boolean; dir: string } | null) =>
    Boolean(folder && run?.running && runTouches(folder, run.dir));
  const percent = (run: { done: number; total: number } | null) =>
    run && run.total > 0 ? Math.min(100, Math.round((run.done / run.total) * 100)) : undefined;
  const closeStats = () => (bestPage ? setBestPage(null) : setStatsOpen(false));
  const openBest = (key: string | null = null, back?: Omit<BestPageStart, "key">) => {
    host.current.exitFullscreen();
    host.current.exitFocus();
    setBestPage({ key, ...back });
  };
  const speciesView = folder?.species ? speciesOfRoot(folder.root) : null;
  const backToSpecies = () => {
    if (!folder || !speciesView) return false;
    const current = selected === null ? undefined : folder.entries[selected];
    openBest(speciesView.key, { query: speciesView.query, at: current && fullPathOfEntry(folder.root, current.rel) });
    if (bestOverAtlas.current) setAtlasOpen(true);
    host.current.setHome(true);
    return true;
  };
  const openStats = settings.labBirdStats ? () => setStatsOpen(true) : undefined;
  const selectedPath = folder && selected !== null && folder.entries[selected] ? fullPathOfEntry(folder.root, folder.entries[selected].rel) : null;
  const chosenPath = chosen && chosen.generation === folder?.generation ? chosen.path : (folder?.species?.chosen ?? null);
  const isBest = selectedPath !== null && chosenPath !== null && normalizePhotoPath(chosenPath) === selectedPath;
  const toggleBest = async () => {
    if (!folder || !speciesView || !selectedPath) return;
    const path = isBest ? null : selectedPath;
    try {
      await birdLibraryChoose(speciesView.key, path);
      setChosen({ generation: folder.generation, path });
      if (path) host.current.notify(t("best.chosenNow", { name: speciesView.title }));
    } catch (e) {
      host.current.fail(errorText(e));
    }
  };
  const openVideo = () => setVideoAnalysisOpen(true);
  const onStartupMode = (mode: StartupMode) => {
    if (mode !== "atlas" && (home || !folder)) setHomeMode(mode);
  };
  const showHomeMode = (mode: HomeViewMode) => {
    setStatsOpen(false);
    host.current.setHome(true);
    setHomeMode(mode);
  };
  const showPage = (page: StartupMode) => {
    if (page !== "atlas") return showHomeMode(page);
    host.current.exitFullscreen();
    host.current.exitFocus();
    setStatsOpen(true);
  };
  const openOnboarding = () => {
    setStatsOpen(false);
    host.current.setHome(true);
    host.current.showPanels();
    setTourSteps(STEPS);
  };
  /** 改一张照片的鸟种，照片可以在任何选过的文件夹里 / Changes one photo's species, in any culled folder. */
  const changePhotoSpecies = async (path: string, species: SpeciesName, onWritten?: () => void) => {
    assertPhotosFree([path]);
    await ratingWriteback.flush();
    await flushMarks();
    const out = await host.current.whileBusy(() => superpickySetSpecies([path], species, getSuperPickyConfig()));
    if (out.status === "unsupported") throw new Error(t("spSpecies.unsupported"));
    if (out.status === "failed" && !out.items.some((i) => i.ok)) {
      throw new Error(t("spWriteback.error", { detail: out.detail ?? "?" }));
    }
    onWritten?.();
    const failed = out.items.filter((i) => !i.ok);
    if (failed.length > 0) {
      const detail = failed
        .slice(0, 3)
        .map((f) => `${f.file}: ${errorText(f.error ?? "?")}`)
        .join("; ");
      host.current.fail(t("spSpecies.failed", { count: failed.length, detail }));
    }
    await refreshAfterWriteback.current(out.moved > 0).catch((e) => host.current.fail(errorText(e)));
  };
  const entry = folder && selected !== null ? folder.entries[selected] : null;
  const record = sp && selected !== null ? (sp.records[selected] ?? null) : null;
  /** 只用来显示：修后的版本显示原片的结果，改鸟种等写回仍只认 `record`。For display only: an edited version shows its original's results; write-backs go by `record`. */
  const shownRecord = sp && selected !== null ? recordOrOriginal(sp.records, originals, selected) : null;
  /** 当前照片有选片记录时，识别结果可以直接写回 / With a record, the identified species can be written back. */
  const identifyPhoto = (path: string | null) =>
    setBirdIdDialog({ initialImage: path, confirmPath: path && record ? path : null });
  const openPano = (indices: number[]) => {
    if (folder) setPanoDialog({ generation: folder.generation, indices, autoPreview: false });
  };
  const onHome = !statsOpen && (home || !folder);
  const photosShown = folder !== null && !home && !statsOpen;
  /** 选鸟相关的菜单项；返回 true 表示已处理 / Menu items of the culling part; true = handled. */
  const onMenu = (id: string): boolean => {
    switch (id) {
      case "birdid":
        if (canIdentify) identifyPhoto(entry && folder ? fullPathOfEntry(folder.root, entry.rel) : null);
        return true;
      case "species-lookup":
        if (canLookupSpecies) setSpeciesLookupDialog({ initialQuery: null, initialKey: null });
        return true;
      case "open-workbench":
        openWorkbench();
        return true;
      case "open-stats":
        openStats?.();
        return true;
      case "open-best":
        openBest();
        return true;
      case "help-onboarding":
        openOnboarding();
        return true;
      case "bird-crop":
        if (statsOpen || home || !hasBirdCrops(sp)) return true;
        if (view !== "grid") host.current.setView("grid");
        updateSettings({ gridBirdCrop: !settings.gridBirdCrop });
        return true;
      case "pano-stitch": {
        if (!panoOn || !folder || home || statsOpen || panoDialog !== null) return true;
        const idxs = panoIndices.filter((i) => !folder.entries[i]?.isVideo);
        if (idxs.length >= 2) openPano(idxs);
        return true;
      }
      default:
        return false;
    }
  };
  const keysBlocked =
    panoDialog !== null || spExportDialog !== null || speciesDialog !== null || recordCandidate !== null || recordBatch !== null;

  const culling: Culling = {
    records: sp,
    filterActive: cullingActive(cullView),
    matches,
    compare,
    filterReady,
    speciesFor,
    groupBursts,
    hasBirdCrops: hasBirdCrops(sp),
    marksLocked,
    notifyMarksLocked,
    flushWriteback: () => ratingWriteback.flush(),
    onPhotosRemoved: forgetDeleted.current,
    onFolderOpened,
    onCollectionOpened,
    banner: dbNotice && (
      <ErrorBanner className="shrink-0" message={dbNotice} onDismiss={() => setDbNotice(null)} />
    ),
    statsOpen,
    cullRunning: Boolean(spRun?.running),
    cullImported,
    openWorkbench,
    reviewCull: {
      label: t("review.cull"),
      busyLabel: t("review.busy"),
      running: Boolean(spRun?.running),
      isBusy: (dirs) => spRun?.running === true && dirs.some((d) => isPathUnderRunningSuperPicky(d, spRun.dir)),
      run: (dirs) =>
        void cullImported(dirs, false).then((r) => {
          if (r.kind === "nothing") host.current.notify(t("autoCull.nothing"));
        }),
      noBirdLabel: t("review.noBird"),
      rescued: (count) => t("review.rescued", { count }),
      enginePicks: (count) => t("review.enginePicks", { count }),
      showNoBird: (only) => {
        setSpFilter(only ? { ...NO_SP_FILTER, bird: "nobird" } : NO_SP_FILTER);
        setAeFilter(NO_AE_FILTER);
      },
    },
    dialogOpen: keysBlocked || (aeDialogDir !== null && !aeRun?.minimized),
    keysBlocked,
    onGoHome: () => {
      setStatsOpen(false);
      // 启动页是图鉴时，主页停在上次用的那个 / With the atlas as start page, Home keeps the page last used.
      if (spRun?.running) setHomeMode("cull");
      else if (settings.startupMode !== "atlas") setHomeMode(settings.startupMode);
    },
    gridProps: {
      sp,
      spFilter,
      onSpFilter: setSpFilter,
      onRunSuperPicky: folder?.species ? undefined : () => folder && (folder.review ? openSuperPickyFor(...folder.review.dirs) : openSuperPickyFor(folder.root)),
      spRunning: busyHere(spRun),
      spProgressPct: percent(spRun),
      aesthetics,
      aeFilter,
      onAeFilter: setAeFilter,
      onRunAesthetics: aeOn && !(folder && spansFolders(folder)) ? () => folder && openAestheticsFor(folder.root) : undefined,
      aeRunning: busyHere(aeRun),
      aeProgressPct: percent(aeRun),
    },
    folderProps: {
      onRunSuperPicky: (dir) => openSuperPickyFor(dir),
      spRunningDir: spRun?.running ? spRun.dir : null,
      canExportReport,
      canExportEbird,
      onExport: openSpExport,
      onRunAesthetics: aeOn ? openAestheticsFor : undefined,
      showAesthetics: aeOn,
    },
    canIdentify,
    identifyPhoto,
    recordToAtlas:
      settings.labBirdStats && folder && entry && !entry.isVideo
        ? (paths) => {
            if (paths.length > 1) {
              setRecordBatch({ paths });
              return;
            }
            const photoPath = fullPathOfEntry(folder.root, entry.rel);
            const fileName = entry.rel.split(/[\\/]/).pop() ?? entry.rel;
            setRecordCandidate({
              photoPath,
              fileName,
              speciesEn: shownRecord?.speciesEn ?? null,
              speciesCn: shownRecord?.speciesCn ?? null,
              birdBbox: null,
              shotAt: null,
              isFlying: Boolean(shownRecord?.isFlying),
            });
          }
        : undefined,
    speciesMenu: !entry || entry.isVideo
      ? undefined
      : record
        ? {
            count: speciesTargets(folder, sp).length,
            current: speciesLabel(i18n.language, record.speciesCn ?? "", record.speciesEn ?? ""),
            onEdit: openSpeciesEditor,
          }
        : // 记录还没读完先不说；收藏夹不读选片记录，说「没有」不准确。
          // Not while records load; a collection reads none, so "no record" would be untrue.
          folder && spReadyGen === folder.generation && !isCollectionRoot(folder.root)
          ? { count: 0, current: "", edited: shownRecord !== null, onEdit: openSpeciesEditor }
          : undefined,
    stitchSelection: panoEnabled ? () => openPano(panoIndices) : undefined,
    requestPano: (mode) => {
      pendingPano.current = mode;
    },
    onMenu,
    closeStats,
    backToSpecies,
    onStartupMode,
    pageView: statsOpen ? "stats" : null,
    infoProps: {
      sp: shownRecord,
      aesthetics: aesthetics && selected !== null ? (aesthetics.records[selected] ?? null) : null,
      marksLocked,
      onMarksLocked: notifyMarksLocked,
      onEditSpecies: entry && !entry.isVideo && record ? () => openSpeciesEditor() : undefined,
      onIdentifyBird:
        canIdentify && folder && entry && !entry.isVideo
          ? () => identifyPhoto(fullPathOfEntry(folder.root, entry.rel))
          : undefined,
    },
    homePanelProps: {
      spRun,
      onOpenBirdId: () => setBirdIdDialog({ initialImage: null }),
      onOpenSpeciesLookup: () => setSpeciesLookupDialog({ initialQuery: null, initialKey: null }),
      onOpenBest: () => openBest(),
      onOpenStats: openStats,
      onOpenVideoAnalysis: settings.labVideoAnalysis ? openVideo : undefined,
      canIdentify,
      canLookupSpecies,
    },
    startupDone: !splashVisible && startupSteps(settings) === null,
    helpProps: {
      onOpenOnboarding: openOnboarding,
      onSwitchToBrowse: () => showHomeMode("browse"),
      onSwitchToCull: () => showHomeMode("cull"),
      onOpenBirdId: canIdentify ? () => setBirdIdDialog({ initialImage: null }) : undefined,
      onOpenStats: openStats,
    },
    settingsProps: {
      aestheticsRunning: Boolean(aeRun?.running),
      onOpenVideoAnalysis: () => {
        host.current.openSettings(null);
        openVideo();
      },
      onOpenStats: () => {
        host.current.openSettings(null);
        setStatsOpen(true);
      },
    },
    toolbarModes: (
      <>
        {(onHome || statsOpen) && (
          <div data-tour="mode-toggle" className="shrink-0">
            {/* 鸟种精选不在这三页里，打开时都不选中 / Best photos is none of these, so none is marked. */}
            <SegmentedControl<StartupMode | "best">
              value={bestPage ? "best" : atlasOpen ? "atlas" : homeMode}
              onChange={(page) => page !== "best" && showPage(page)}
              options={startPageOptions(settings.labBirdStats, t)}
            />
          </div>
        )}
        {speciesView && photosShown && (
          <Button size="sm" variant="secondary" icon={ArrowLeft} title="Esc" className="shrink-0" onClick={backToSpecies}>
            {t("best.back")}
          </Button>
        )}
        {settings.labBirdStats && photosShown && (
          <IconButton icon={TreePine} label={t("toolbar.stats")} onClick={() => showPage("atlas")} />
        )}
      </>
    ),
    toolbarPhoto: speciesView && photosShown ? (
      <IconButton
        icon={Crown}
        label={t(isBest ? "best.unchoose" : "best.choose")}
        active={isBest}
        disabled={selectedPath === null}
        onClick={() => void toggleBest()}
      />
    ) : panoOn && photosShown && (
      <IconButton
        icon={PanelsLeftRight}
        label={t("pano.toolbarBtn")}
        disabled={!panoEnabled}
        onClick={() => openPano(panoIndices)}
      />
    ),
    renderPage: () =>
      statsOpen ? (
        <div className="relative h-full">
          {atlasOpen && (
            <AtlasPage
              held={splashVisible}
              onOpenPhoto={(dir, fileName) => host.current.openPhoto(dir, fileName)}
              onOpenBest={openBest}
              onClose={() => setStatsOpen(false)}
            />
          )}
          {bestPage && (
            <div className="absolute inset-0 z-30">
              <BestPhotosPage
                start={bestPage}
                overAtlas={atlasOpen}
                onOpen={(view, path) => {
                  bestOverAtlas.current = atlasOpen;
                  host.current.openSpecies(view, path);
                }}
                onClose={() => setBestPage(null)}
              />
            </div>
          )}
        </div>
      ) : null,
    toolbarStatus: spRun && spRun.running && !onCullHome && (
            <button
              type="button"
              onClick={() => {
                host.current.exitFullscreen();
                openWorkbench();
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
          ),
    renderHome: (tipsBar, review) =>
      homeMode === "cull" ? (
            <SuperPickyWorkbench
              seedDirs={spSeed}
              onSeedUsed={clearSpSeed}
              initialDirs={spDirsRef.current}
              onDirsChange={rememberSpDirs}
              runState={spRun}
              onStart={(dir, opts) => void handleStartSuperPicky(dir, opts)}
              onStartQueue={(items, shared) => void handleStartSuperPickyQueue(items, shared)}
              onReset={handleResetSuperPicky}
              onCancel={handleCancelSuperPicky}
              onOpenSettings={() => host.current.openSettings("superpicky")}
              onViewResults={handleViewSuperPickyResults}
              canExportReport={canExportReport}
              canExportEbird={canExportEbird}
              onExport={openSpExport}
              workerStatus={workerStatus}
              tipsBar={tipsBar}
              review={review}
            />
      ) : null,
    dialogs: {
      photo: (
        <>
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
                  if (marksLocked) {
                    notifyMarksLocked();
                    return;
                  }
                  await changePhotoSpecies(targetPath, species, () => setBirdIdDialog(null));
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
          onSaved={(path) => {
            setPanoDialog(null);
            host.current.notify(t("pano.saved", { name: path.split(/[\\/]/).pop() ?? path }));
            host.current.showNewFile(path);
          }}
        />
      )}
      {recordBatch && <RecordBatchDialog source={recordBatch} onClose={() => setRecordBatch(null)} />}
      <RecordConfirmDialog
        candidate={recordCandidate}
        onRecorded={(msg) => host.current.notify(msg)}
        onClose={() => setRecordCandidate(null)}
      />
        </>
      ),
      video: videoAnalysisOpen && <VideoAnalysisDialog onClose={() => setVideoAnalysisOpen(false)} />,
      intro: (
        <>
      {tourSteps && (
        <OnboardingDialog
          steps={tourSteps}
          startupMode={startPage(settings)}
          withAtlas={settings.labBirdStats}
          onSelectMode={(startupMode) => {
            updateSettings({ startupMode, startPageChosen: true });
            onStartupMode(startupMode);
          }}
          onFinish={() => {
            // 启动时的引导看完才进图鉴；从帮助里重看的不跳走 / Only the guide at startup leads on to the atlas.
            const atStartup = startupSteps(getSettings()) !== null;
            updateSettings({ onboardingCompleted: true, labsIntroSeen: true });
            setTourSteps(null);
            if (atStartup && !folder && startPage(getSettings()) === "atlas") setStatsOpen(true);
          }}
          onOpenHelp={() => host.current.openHelp()}
        />
      )}
      {splashVisible && <SplashScreen onDone={() => setSplashVisible(false)} />}
        </>
      ),
      species: speciesDialog && folder && speciesDialog.generation === folder.generation && (
      <SpeciesEditDialog
        count={speciesDialog.indices.length}
        initialWhole={speciesDialog.whole}
        current={{
          cn: sp?.records[speciesDialog.ref]?.speciesCn ?? "",
          en: sp?.records[speciesDialog.ref]?.speciesEn ?? "",
        }}
        onSearch={searchSpeciesRef}
        onSessionSpecies={sessionSpecies}
        mixed={!speciesDialog.whole && new Set(speciesDialog.indices.map((i) => sp?.records[i]?.speciesCn ?? "")).size > 1}
        onReidentify={reidentifyRef}
        onApply={applySpecies}
        onPlanWhole={planSpecies}
        onMarkNoBird={engineCaps.has("mark-no-bird") ? () => applySpecies("noBird", false) : undefined}
        onClose={() => setSpeciesDialog(null)}
      />
    ),
      exports: (
        <>
          {spExportDialog?.kind === "report" && (
            <ReportExportDialog dir={spExportDialog.dir} onClose={() => setSpExportDialog(null)} />
          )}
          {spExportDialog?.kind === "ebird" && (
            <EbirdExportDialog dir={spExportDialog.dir} onClose={() => setSpExportDialog(null)} />
          )}
        </>
      ),
      top: aeDialogDir && (!aeRun || !aeRun.minimized) && (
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
      ),
    },
  };
  return culling;
}
