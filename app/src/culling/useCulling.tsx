import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Sparkles } from "lucide-react";
import { useTranslation } from "react-i18next";
import { aestheticsOn, labExports, visibleAesthetics } from "../advancedFeatures";
import { AestheticsDialog, applyAestheticsEvent, type AestheticsRunState } from "../AestheticsDialog";
import {
  aestheticsCancel,
  aestheticsStart,
  loadAesthetics,
  loadSuperPicky,
  searchSpeciesRef,
  setBirdidMenuEnabled,
  setSpeciesLookupMenuEnabled,
  superpickyCancel,
  superpickyForgetMissing,
  superpickyMarkNoBird,
  superpickyMergeSpecies,
  superpickyReidentify,
  superpickySetRating,
  superpickyReset,
  superpickySetSpecies,
  superpickyStart,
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
} from "../api";
import { superpickyBurstStacks } from "../burstStack";
import { collectionIdOfRoot } from "../collections";
import { announceCompletion, queueDeservesSound } from "../completionSound";
import { errorText } from "../errorText";
import { entryPath } from "../entryPath";
import { EbirdExportDialog, ReportExportDialog } from "../ExportDialogs";
import { flushMarks, getMark, setRatingChangeHandler, setRatingClearsFlag, setSuperPickyRatings } from "../marks";
import { assertPhotosFree, cullingDirs, photosLockedMessage, setPhotoLocks } from "../photoLocks";
import { setSavedRecursive } from "../recursivePrefs";
import { targets } from "../selection";
import { getSettings, useSettings } from "../settings";
import { SpeciesEditDialog } from "../SpeciesEditDialog";
import { createRatingWriteback, type SpeciesName, type WritebackOutcome, type WritebackReport } from "../spWriteback";
import { runQueue, type SpQueueItem, type SpSharedOptions } from "../spQueue";
import { appendLog } from "../spRunLog";
import { applySuperPickyEvent, type SuperPickyRunState } from "../SuperPickyDialog";
import { SuperPickyWorkbench, type HomeViewMode } from "../SuperPickyWorkbench";
import { listenSafe } from "../tauriListen";
import { getSuperPickyConfig, isPathUnderRunningSuperPicky } from "../superpickyRunner";
import { ErrorBanner, ICON } from "../ui";
import { useEngineCapabilities } from "../useEngineCapabilities";
import {
  compareCulling,
  cullingActive,
  cullingReady,
  defaultSpViewState,
  hasBirdCrops,
  matchesCulling,
  NO_AE_FILTER,
  NO_SP_FILTER,
  speciesLabel,
  type AestheticsFilter,
  type CullingView,
  type SpFilter,
} from "./filter";
import type { Culling, CullingHostRef, CullingState, FolderOpenedOptions } from "./types";

/**
 * 选鸟部分的全部状态和界面，由主界面调用一次。
 * All state and UI of the culling part; the app calls it once.
 */
export function useCulling({ folder, view, selected, sel, home, recursive }: CullingState, host: CullingHostRef) {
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
  const marksLocked = isPathUnderRunningSuperPicky(folder?.root ?? null, spRun?.running ? spRun.dir : null);
  const notifyMarksLocked = useCallback(() => {
    host.current.notify(t("spRun.marksLocked"));
  }, [t]);
  // What the running jobs use right now, for every action that changes photo files.
  setPhotoLocks({ culling: cullingDirs(spRun), aesthetics: aeRun?.running ? aeRun.dir : null });

  // ---- 选鸟首页和统计页 / Culling home and statistics page ----
  const [homeMode, setHomeMode] = useState<HomeViewMode>(() => settings.startupMode);
  const [spSeed, setSpSeed] = useState<string | null>(null);
  const clearSpSeed = useCallback(() => setSpSeed(null), []);
  /** Folders listed on the culling page; kept here so leaving the page does not lose them. */
  const spDirsRef = useRef<string[]>([]);
  const rememberSpDirs = useCallback((dirs: string[]) => {
    spDirsRef.current = dirs;
  }, []);
  /** 报告 / eBird 导出对话框状态。Report / eBird export dialog state. */
  const [spExportDialog, setSpExportDialog] = useState<{ kind: ExportKind; dir: string } | null>(null);
  /** Bird statistics page shown in the main area; opening any folder leaves it. */
  const [statsOpen, setStatsOpen] = useState(false);
  const [statsNewTab, setStatsNewTab] = useState(false);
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
  const cullView = useMemo<CullingView>(
    () => ({ sp, aesthetics, spFilter, aeFilter, english }),
    [sp, aesthetics, spFilter, aeFilter, english],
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

  const spSpecies = useMemo<[string, number][]>(() => {
    if (!sp) return [];
    const map = new Map<string, number>();
    for (const r of sp.records) {
      const name = r && speciesLabel(r, english);
      if (name) map.set(name, (map.get(name) ?? 0) + 1);
    }
    return [...map.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }, [sp, english]);

  const groupBursts = useCallback<Culling["groupBursts"]>(
    (items, entries, mark, taken, fps) =>
      superpickyBurstStacks(sp ? items.filter((i) => sp.records[i]) : [], entries, (i) => sp?.records[i], mark, taken, fps),
    [sp],
  );

  const onFolderOpened = (opened: Opened, { refresh, applyDefaults }: FolderOpenedOptions) => {
    setSp(null);
    setAesthetics(null);
    setDbNotice(null);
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
        setSuperPickyRatings(gen, res ? res.records.map((r) => r?.rating ?? 0) : null);
        if ((!refresh || applyDefaults) && res) {
          const defaults = defaultSpViewState(res);
          setSpFilter(defaults.spFilter);
          if (defaults.minRating > 0) host.current.setMinRating(defaults.minRating);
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
      setSuperPickyRatings(gen, res ? res.records.map((rec) => rec?.rating ?? 0) : null);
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
  const [speciesDialog, setSpeciesDialog] = useState<{ generation: number; indices: number[]; ref: number } | null>(null);
  const openSpeciesEditor = useCallback(() => {
    const cur = host.current.folder();
    if (!cur || selected === null) return;
    if (marksLocked) {
      notifyMarksLocked();
      return;
    }
    const raw = view === "grid" ? targets(sel) : [selected];
    const indices = raw.filter((i) => !cur.entries[i]?.isVideo && spRef.current?.records[i]);
    if (indices.length === 0) return;
    setSpeciesDialog({ generation: cur.generation, indices, ref: indices.includes(selected) ? selected : indices[0] });
  }, [selected, view, sel, marksLocked, notifyMarksLocked]);
  const applySpecies = useCallback(
    async (species: SpeciesName | "noBird", whole: boolean) => {
      const cur = host.current.folder();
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
      const out = await host.current.whileBusy<WritebackOutcome>(() =>
        species === "noBird"
          ? superpickyMarkNoBird(paths, cfg)
          : whole && refPath && refRec
            ? superpickyMergeSpecies(
                refPath,
                { cn: refRec.speciesCn ?? "", en: refRec.speciesEn ?? "", latin: "" },
                species,
                cfg,
              )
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
        if (cur && isPathUnderRunningSuperPicky(cur.root, dir)) {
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

  const openSuperPickyFor = useCallback((dir: string) => {
    host.current.exitFullscreen();
    setStatsOpen(false);
    host.current.exitFocus();
    setHomeMode("cull");
    host.current.setHome(true);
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
      host.current.treeChanged();
      // Auto-refresh if the user is currently viewing this folder (or a subfolder of it).
      const cur = host.current.folder();
      if (cur && isPathUnderRunningSuperPicky(cur.root, dir)) {
        const nextRec = organized ? true : host.current.recursive();
        if (organized && !host.current.recursive()) {
          host.current.setRecursive(true);
          setSavedRecursive(cur.root, true);
        }
        host.current.load(cur.root, nextRec, { refresh: true, keepHome: true, applySpDefaults: true });
      }
    },
    [],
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
    [refreshAfterRun, t],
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
      if (cur && isPathUnderRunningSuperPicky(cur.root, dir)) {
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
      if (cur && isPathUnderRunningSuperPicky(cur.root, dir)) {
        const nextRec = organized ? true : host.current.recursive();
        if (organized && !host.current.recursive()) {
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
    Boolean(folder && run?.running && isPathUnderRunningSuperPicky(folder.root, run.dir));
  const percent = (run: { done: number; total: number } | null) =>
    run && run.total > 0 ? Math.min(100, Math.round((run.done / run.total) * 100)) : undefined;
  const keysBlocked = spExportDialog !== null || speciesDialog !== null;

  const culling: Culling = {
    records: sp,
    filterActive: cullingActive(cullView),
    matches,
    compare,
    filterReady,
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
    dialogOpen: keysBlocked || (aeDialogDir !== null && !aeRun?.minimized),
    keysBlocked,
    openWorkbench,
    onGoHome: () => {
      setStatsOpen(false);
      setHomeMode(spRun?.running ? "cull" : settings.startupMode);
    },
    gridProps: {
      sp,
      spFilter,
      onSpFilter: setSpFilter,
      spSpecies,
      onRunSuperPicky: () => folder && openSuperPickyFor(folder.root),
      spRunning: busyHere(spRun),
      spProgressPct: percent(spRun),
      aesthetics,
      aeFilter,
      onAeFilter: setAeFilter,
      onRunAesthetics: aeOn ? () => folder && openAestheticsFor(folder.root) : undefined,
      aeRunning: busyHere(aeRun),
      aeProgressPct: percent(aeRun),
    },
    folderProps: {
      onRunSuperPicky: openSuperPickyFor,
      spRunningDir: spRun?.running ? spRun.dir : null,
      canExportReport,
      canExportEbird,
      onExport: openSpExport,
      onRunAesthetics: aeOn ? openAestheticsFor : undefined,
      showAesthetics: aeOn,
    },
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
    renderHome: (tipsBar) =>
      homeMode === "cull" ? (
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
              onOpenSettings={() => host.current.openSettings("superpicky")}
              onViewResults={handleViewSuperPickyResults}
              canExportReport={canExportReport}
              canExportEbird={canExportEbird}
              onExport={openSpExport}
              workerStatus={workerStatus}
              tipsBar={tipsBar}
            />
      ) : null,
    dialogs: {
      species: speciesDialog && folder && speciesDialog.generation === folder.generation && (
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
  // 搬完之前主界面还要直接用到的部分 / Still used directly by the app until the move is complete.
  return { ...culling, aesthetics, homeMode, setHomeMode, setStatsOpen, statsNewTab, setStatsNewTab, spRun, aeRun, ratingWriteback, refreshAfterWriteback, openSpeciesEditor, canIdentify, canLookupSpecies };
}
