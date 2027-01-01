import { errorText } from "./errorText";
import { useFolderDrop } from "./folderDrop";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { open as pickDirDialog } from "@tauri-apps/plugin-dialog";
import {
  AlertTriangle,
  ArrowRight,
  Check,
  Copy,
  FileSpreadsheet,
  FileText,
  FolderPlus,
  Loader2,
  Play,
  RotateCcw,
  Square,
  X,
} from "lucide-react";
import clsx from "clsx";
import {
  superpickyConfigGet,
  superpickyConfigSet,
  superpickyCountries,
  superpickyPlan,
  superpickyPreviousLog,
  superpickyProbe,
  superpickyRegions,
  type EngineCountryList,
  type EngineRegionList,
  type ExportKind,
  type ResetScope,
  type SuperPickyPlan,
  type SuperPickyProbeStatus,
  type SuperPickyRunOptions,
  type SuperPickyWorkerStatus,
} from "./api";
import { BirdIdCountryPicker } from "./BirdIdCountryPicker";
import { locationPair, promoteCountryInShortlist } from "./birdidLocation";
import { QuotaBar } from "./QuotaBar";
import { type EngineState, engineState, probeDetail, scanErrors } from "./engineState";
import { createConfigReader, createConfigSaver, engineConfigJobs, onEngineConfigChanged } from "./engineConfigSaver";
import { valuesOf } from "./engineSettings";
import { metadataNoteKey, metadataOutputState } from "./metadataOutput";
import { spPlatform } from "./platform";
import { applyEngineValues, DEFAULT_PARAMS, type QuickParams, quickPair } from "./quickParams";
import { getSuperPickyConfig } from "./superpickyRunner";
import {
  planStart,
  rerunsEverything,
  shareChange,
  runOptionsFor,
  sharedOptionsFrom,
  toFolderLayout,
  mergeFolders,
  overallProgress,
  type SpQueueItem,
  type SpRerunConfirm,
  type SpSharedOptions,
  type SpShareChange,
  type SpStartEntry,
} from "./spQueue";
import { consoleLines, formatElapsed, runCovers, type SpLogLine } from "./spRunLog";
import type { SuperPickyRunState } from "./SuperPickyDialog";
import { DIALOG_WIDTH, DialogShell } from "./FileOpsDialogs";
import { Button, ErrorBanner, ICON } from "./ui";
import { BlockedReason } from "./BlockedReason";

export type HomeViewMode = "cull" | "browse";

interface QueueEntry {
  dir: string;
  plan: SuperPickyPlan | null;
  loading: boolean;
  error: string | null;
  /** When folder already has results: incremental vs full rerun. */
  mode: "incremental" | "rerun";
}

/** Engine stages after the last photo is scored (tools/cli_processor.py `_STAGE_KEY_MAP`). */
const FINISHING_STAGES = new Set(["identify", "score", "write", "organize", "cleanup"]);
/** Engine stage before the first photo is scored: reading capture times, extracting previews. */
const PREPARE_STAGE = "prepare";

interface Props {
  /** Folders injected by the toolbar, the folder tree or an import, added to the list once. */
  seedDirs: string[] | null;
  /** Called when `seedDirs` were added; the owner clears it so they never come back by themselves. */
  onSeedUsed: () => void;
  /** Folders listed when the page was last left. */
  initialDirs: string[];
  onDirsChange: (dirs: string[]) => void;
  runState: SuperPickyRunState | null;
  onStart: (dir: string, options: SuperPickyRunOptions) => void;
  onStartQueue: (items: SpQueueItem[], shared: SpSharedOptions) => void;
  onReset: (dir: string, clearSpeciesLocks?: boolean, allowDeep?: boolean) => Promise<void>;
  onCancel: () => void;
  onOpenSettings: () => void;
  onViewResults: (dir: string, organized: boolean) => void;
  canExportReport: boolean;
  canExportEbird: boolean;
  onExport: (kind: ExportKind, dir: string) => void;
  workerStatus?: SuperPickyWorkerStatus | null;
  tipsBar?: React.ReactNode;
  /** 待复核的批次，放在最上方 / Batches to review, at the top. */
  review?: React.ReactNode;
}

function baseName(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : path;
}

const ENGINE_STATE_TEXT: Record<NonNullable<EngineState>, string> = {
  unavailable: "workbench.workerUnavailable",
  warming: "workbench.workerWarming",
  failed: "workbench.workerFailed",
  ready: "workbench.workerReady",
};

/**
 * 一句说明加原始错误信息；「复制」两样都带上，用户发来的内容才有用。
 * A sentence and the raw error below it; Copy takes both, so what users send us is of use.
 */
function ErrorWithDetail({ message, detail }: { message: string; detail: string }) {
  return (
    <ErrorBanner compact copyText={[message, detail].filter(Boolean).join("\n")}>
      {message}
      {detail && (
        <pre className="m-0 mt-1 max-h-32 overflow-auto whitespace-pre-wrap break-all font-mono text-xs">{detail}</pre>
      )}
    </ErrorBanner>
  );
}

/**
 * 5.0 首页内联「选鸟工作台」：1:1 承接 4.x 主窗口的极简结构与双向配置同步
 * （目录/多目录队列 + 选片参数（水平 + 三开关）与星级配额条 + CONSOLE 日志框 +
 * 4px 进度条 + 重置 / 查看结果 / 开始选片），全局唯一入口、取代旧弹窗。
 * 品牌名和「作品图鉴 / 选鸟 / 图库」切换在顶栏（App.tsx），这里不再重复，把高度留给控制台。
 *
 * Inline 4.x-faithful Culling Workbench for the 5.0 Home view (replaces the
 * modal SuperPickyDialog globally). The brand and the Culling / Browse switch live
 * in the top bar (App.tsx), which leaves the height to the console.
 */
export function SuperPickyWorkbench({
  seedDirs,
  onSeedUsed,
  initialDirs,
  onDirsChange,
  runState,
  onStart,
  onStartQueue,
  onReset,
  onCancel,
  onOpenSettings,
  onViewResults,
  canExportReport,
  canExportEbird,
  onExport,
  workerStatus,
  tipsBar,
  review,
}: Props) {
  const { t, i18n } = useTranslation();
  const [probe, setProbe] = useState<SuperPickyProbeStatus | null>(null);
  const [entries, setEntries] = useState<QueueEntry[]>(() =>
    initialDirs.map((dir) => ({ dir, plan: null, loading: true, error: null, mode: "incremental" })),
  );
  /** Latest list for `addDirs`, which must not change with every entry (the seed effect depends on it). */
  const entriesRef = useRef(entries);
  entriesRef.current = entries;
  const [pathInput, setPathInput] = useState(() => (initialDirs.length === 1 ? initialDirs[0] : ""));
  /** Folder whose log the console shows (the last one added, or the one clicked). */
  const [pickedDir, setPickedDir] = useState<string | null>(null);
  const [savedLog, setSavedLog] = useState<{ dir: string; lines: SpLogLine[] } | null>(null);
  const [params, setParams] = useState<QuickParams>(DEFAULT_PARAMS);
  const [resetting, setResetting] = useState(false);
  const [resetConfirmDir, setResetConfirmDir] = useState<string | null>(null);
  /** A start that clears existing results, waiting for the user's OK. */
  /** 在确认窗口里勾了「我确认要重置整个文件夹」/ Ticked "reset this whole folder" in the dialog. */
  const [deepOk, setDeepOk] = useState(false);
  const [rerunConfirm, setRerunConfirm] = useState<(SpRerunConfirm & { items: SpQueueItem[] }) | null>(null);
  /** Only new photos would be culled, with another aesthetics share or formula than the older ones. */
  const [shareConfirm, setShareConfirm] = useState<(SpShareChange & { entries: SpStartEntry[] }) | null>(null);
  const [clearLocksOnReset, setClearLocksOnReset] = useState(false);
  const [copiedLog, setCopiedLog] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [countries, setCountries] = useState<EngineCountryList | null>(null);
  const [regions, setRegions] = useState<EngineRegionList | null>(null);
  /** Start pressed: saving the settings first. */
  const [starting, setStarting] = useState(false);
  const paramsRef = useRef(params);
  paramsRef.current = params;
  const logEndRef = useRef<HTMLDivElement>(null);

  const metadataNote = metadataNoteKey(
    metadataOutputState({ metadata_write_mode: params.metadataMode, metadata_write_rating: params.metadataRating }),
  );
  const running = Boolean(runState?.running);
  const doneOutcome = !running ? runState?.outcome ?? null : null;

  // Probe engine availability & load 4.x-synced quick parameters from engine config.
  useEffect(() => {
    let live = true;
    const cfg = getSuperPickyConfig(i18n.language);
    void superpickyProbe(cfg)
      .then((res) => {
        if (live) setProbe(res);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [i18n.language]);

  const saver = useMemo(
    () =>
      createConfigSaver({
        serial: engineConfigJobs,
        set: (pairs) => superpickyConfigSet(pairs, getSuperPickyConfig()),
        onApplied: (values) => setParams((prev) => applyEngineValues(prev, values)),
        onError: (e) => setActionError(errorText(e)),
      }),
    [],
  );
  // Leaving the home page must not drop a value still being edited.
  useEffect(() => () => saver.commit(), [saver]);

  const readConfig = useMemo(
    () =>
      createConfigReader({
        serial: engineConfigJobs,
        get: async () => {
          const got = await superpickyConfigGet(getSuperPickyConfig(i18n.language));
          // null: an engine without readable settings; the defaults are all there is.
          return got ? valuesOf(got) : {};
        },
        isDirty: saver.isDirty,
        onValues: (values) => {
          // The ref too: Start uses these values right after reading, before the next render.
          paramsRef.current = { ...applyEngineValues(paramsRef.current, values), loaded: true };
          setParams((prev) => ({ ...applyEngineValues(prev, values), loaded: true }));
        },
      }),
    [i18n.language, saver],
  );

  // Quick parameters mirror the engine's settings: read them at the start and whenever the
  // settings page changed something. What the user is editing here is left alone.
  useEffect(() => {
    let live = true;
    const read = () => {
      // Settings cannot be read: show the defaults rather than an empty card for good.
      void readConfig().catch(() => live && setParams((prev) => ({ ...prev, loaded: true })));
    };
    read();
    const stop = onEngineConfigChanged(read);
    return () => {
      live = false;
      stop();
    };
  }, [readConfig]);

  // 加载识鸟国家列表（含常用国家 shortlist），并在语言切换或设置页修改后刷新。
  // Load Bird-ID countries + user shortlist; refresh on language change or settings updates.
  useEffect(() => {
    let stale = false;
    const loadCountries = () => {
      void superpickyCountries(getSuperPickyConfig(i18n.language))
        .then((list) => {
          if (!stale && list) setCountries(list);
        })
        .catch(() => {});
    };
    loadCountries();
    const stop = onEngineConfigChanged(loadCountries);
    return () => {
      stale = true;
      stop();
    };
  }, [i18n.language]);

  const hasBirdIdRegions = useMemo(
    () =>
      Boolean(
        params.birdidCountry &&
          countries?.countries.find((c) => c.code === params.birdidCountry)?.has_regions,
      ),
    [countries, params.birdidCountry],
  );

  useEffect(() => {
    setRegions(null);
    if (!params.birdidCountry || !hasBirdIdRegions) return;
    let stale = false;
    void superpickyRegions(params.birdidCountry, getSuperPickyConfig(i18n.language))
      .then((r) => {
        if (!stale) setRegions(r);
      })
      .catch(() => {});
    return () => {
      stale = true;
    };
  }, [params.birdidCountry, hasBirdIdRegions, i18n.language]);

  const fetchPlanFor = useCallback(
    (dir: string) => {
      const cfg = getSuperPickyConfig(i18n.language);
      const { folderLayout, birdidAuto, flightCheck } = params;
      const opts: SuperPickyRunOptions = {
        ...sharedOptionsFrom({ folderLayout, birdidAuto, flightCheck }),
        resume: false,
      };
      void superpickyPlan(dir, opts, cfg)
        .then((plan) => {
          setEntries((prev) =>
            prev.map((e) =>
              e.dir === dir
                ? {
                    ...e,
                    plan,
                    loading: false,
                    error: null,
                  }
                : e,
            ),
          );
        })
        .catch((err) => {
          setEntries((prev) =>
            prev.map((e) =>
              e.dir === dir ? { ...e, loading: false, error: errorText(err) } : e,
            ),
          );
        });
    },
    [i18n.language, params.birdidAuto, params.flightCheck, params.folderLayout],
  );

  const addDirs = useCallback(
    (rawDirs: string[], removeParent?: string) => {
      const cleaned = rawDirs.map((d) => d.trim()).filter(Boolean);
      if (cleaned.length === 0) return;
      // 不能选片的条目（磁盘根目录、没有照片的目录）给重叠的新文件夹让位
      // Entries that cannot be culled (drive root, no photos) give way to an overlapping new folder
      const merge = (list: QueueEntry[]) =>
        mergeFolders(
          list.map((e) => e.dir),
          cleaned,
          spPlatform(),
          removeParent,
          list.filter((e) => e.plan?.blocked).map((e) => e.dir),
        );
      const overlaps = merge(entriesRef.current).rejected.flatMap((r) =>
        r.code === "overlap"
          ? [t("workbench.folderOverlap", { name: baseName(r.dir), other: baseName(r.with) })]
          : [],
      );
      setActionError(overlaps.length > 0 ? overlaps.join("\n") : null);
      setEntries((prev) => {
        const { next: merged, accepted } = merge(prev);
        const added = new Set(accepted);
        const existing = new Map(prev.filter((e) => !added.has(e.dir)).map((e) => [e.dir, e]));
        const next: QueueEntry[] = merged.map((dir) => {
          const hit = existing.get(dir);
          if (hit) return hit;
          return { dir, plan: null, loading: true, error: null, mode: "incremental" };
        });
        for (const dir of accepted) fetchPlanFor(dir);
        return next;
      });
      setPickedDir(cleaned[cleaned.length - 1]);
      if (cleaned.length === 1) setPathInput(cleaned[0]);
    },
    [fetchPlanFor, t],
  );

  // Folder handed over by the toolbar / folder tree: taken once. A folder the user removed
  // must not return when `addDirs` changes (bird-ID switch, language) or the page remounts.
  useEffect(() => {
    if (!seedDirs) return;
    addDirs(seedDirs);
    onSeedUsed();
  }, [seedDirs, onSeedUsed, addDirs]);

  // Folders kept from the last visit need a fresh plan, once.
  const restoredRef = useRef(false);
  useEffect(() => {
    if (restoredRef.current) return;
    restoredRef.current = true;
    initialDirs.forEach(fetchPlanFor);
  }, [initialDirs, fetchPlanFor]);
  useEffect(() => onDirsChange(entries.map((e) => e.dir)), [entries, onDirsChange]);

  const shownDir = entries.some((e) => e.dir === pickedDir)
    ? pickedDir
    : (entries[entries.length - 1]?.dir ?? null);
  // A folder culled before keeps its log on disk: read it back unless this run's log covers it.
  const covered = shownDir !== null && Boolean(runState?.log.length) && runCovers(runState, shownDir);
  useEffect(() => {
    if (!shownDir || running || covered) return;
    let live = true;
    void superpickyPreviousLog(shownDir, getSuperPickyConfig(i18n.language))
      .then((lines) => {
        if (live) setSavedLog({ dir: shownDir, lines: lines ?? [] });
      })
      .catch((e) => {
        if (live) setSavedLog({ dir: shownDir, lines: [{ level: "warning", message: errorText(e) }] });
      });
    return () => {
      live = false;
    };
  }, [shownDir, running, covered, i18n.language]);
  const lines = consoleLines(runState, shownDir, savedLog);

  // Auto-scroll console log to bottom as lines arrive.
  useEffect(() => {
    logEndRef.current?.scrollIntoView({ block: "end" });
  }, [lines.length, savedLog]);

  // Refresh plan when a run finishes or is paused so "Resume" / "View results" updates immediately.
  const prevRunningRef = useRef(false);
  useEffect(() => {
    if (prevRunningRef.current && !running && runState?.dir) {
      // Every folder of the queue changed, and until its new plan arrives the old one is
      // wrong ("new" for a folder just culled): drop it so Start cannot act on it.
      const dirs = new Set(runState.queue ? runState.queue.items.map((i) => i.dir) : [runState.dir]);
      setEntries((prev) =>
        prev.map((e) =>
          dirs.has(e.dir) ? { ...e, plan: null, loading: true, error: null, mode: "incremental" } : e,
        ),
      );
      dirs.forEach(fetchPlanFor);
    }
    prevRunningRef.current = running;
  }, [running, runState?.dir, runState?.queue, fetchPlanFor]);

  const handleBrowse = async () => {
    const picked = await pickDirDialog({ directory: true, multiple: true });
    if (!picked) return;
    const dirs = Array.isArray(picked) ? picked : [picked];
    addDirs(dirs);
  };

  const folderDrop = useFolderDrop(
    running,
    (dirs) => {
      if (dirs.length > 0) addDirs(dirs);
      else setActionError(t("workbench.dropNotFolder"));
    },
    (e) => setActionError(errorText(e)),
  );
  /** Nothing to cull yet: the console makes room for the big drop box. */
  const showDropBox = entries.length === 0 && !running;

  const handlePathSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (pathInput.trim()) addDirs([pathInput.trim()]);
  };

  const removeDir = (dir: string) => {
    setActionError(null);
    setEntries((prev) => {
      const next = prev.filter((e) => e.dir !== dir);
      if (pathInput.trim() === dir) setPathInput(next[0]?.dir ?? "");
      return next;
    });
  };

  const handleReplaceWithSubfolders = (parentDir: string, subs: string[]) => {
    addDirs(subs, parentDir);
  };

  const runnableEntries = useMemo(
    () =>
      entries.filter((e) => {
        if (!e.plan) return !e.loading && !e.error;
        // 没有记录的文件夹要用户点过「重新选片」才算；只有它一个时不必多点一次。
        // Without records the user opts in on the badge, unless it is the only folder listed.
        if (e.plan.unrecorded) return e.mode === "rerun" || entries.length === 1;
        return !e.plan.blocked;
      }),
    [entries],
  );

  const totalRunPhotos = useMemo(
    () =>
      runnableEntries.reduce((sum, e) => {
        if (!e.plan) return sum;
        if (e.plan.processed && !e.plan.resumeAvailable && e.mode === "incremental") return sum + e.plan.processed.new;
        return sum + (e.plan.unrecorded?.photos ?? e.plan.photos.total);
      }, 0),
    [runnableEntries],
  );

  /** Stopped earlier with a checkpoint to continue from. */
  const resumable = (e: QueueEntry): boolean =>
    Boolean(e.plan?.resumeAvailable) ||
    (runnableEntries.length === 1 && doneOutcome?.status === "paused" && runState?.dir === e.dir);
  // The button says "Resume" only when Start really resumes.
  const isResumable = !running && runnableEntries.some((e) => resumable(e) && e.mode !== "rerun");

  const toStartEntry = (e: QueueEntry): SpStartEntry => ({
    dir: e.dir,
    resumable: resumable(e),
    processed: e.plan?.processed ?? null,
    total: e.plan?.unrecorded?.photos ?? e.plan?.photos.total ?? 0,
    unrecorded: e.plan?.unrecorded?.folders,
    rerun: e.mode === "rerun",
    previousShare: e.plan?.previousAestheticsWeight,
    olderFormula: e.plan?.olderRatingFormula,
  });
  /** 都选过了，再点只会重选 / Everything is culled already: Start would only do it again. */
  const onlyReruns = !running && rerunsEverything(runnableEntries.map(toStartEntry));

  const handleStartClick = async () => {
    if (running) {
      onCancel();
      return;
    }
    if (runnableEntries.length === 0 || starting) return;
    setActionError(null);
    // The engine reads its settings when the run starts: store every change first, and do
    // not cull with the old ones when that fails.
    setStarting(true);
    try {
      await saver.flush();
    } catch (e) {
      setActionError(t("workbench.saveBeforeStartFailed", { detail: errorText(e) }));
      setStarting(false);
      return;
    }
    // Bird ID and the layout go to the engine as options: take what is stored now, not what
    // this page last read. Unreadable settings leave the values shown here.
    await readConfig().catch(() => undefined);
    setStarting(false);
    const startEntries = runnableEntries.map(toStartEntry);
    const { ratingAlgorithm, aesShare } = paramsRef.current;
    const change = shareChange(startEntries, ratingAlgorithm === "v2" ? aesShare : null);
    if (change) {
      setShareConfirm({ ...change, entries: startEntries });
      return;
    }
    startEntriesOrConfirm(startEntries);
  };

  /** Start, asking first when existing results would be cleared. */
  const startEntriesOrConfirm = (startEntries: SpStartEntry[]) => {
    const { items, confirm } = planStart(startEntries);
    if (confirm) {
      setDeepOk(false);
      setRerunConfirm({ items, ...confirm });
      return;
    }
    startItems(items);
  };

  const startItems = (items: SpQueueItem[]) => {
    const shared = sharedOptionsFrom(paramsRef.current);
    if (items.length === 1) {
      const options = runOptionsFor(items[0].action, shared, items[0].allowDeep);
      if (options) onStart(items[0].dir, options);
      return;
    }
    onStartQueue(items, shared);
  };

  const handleCopyLog = () => {
    const text =
      lines.length > 0
        ? lines.map((l) => l.message).join("\n")
        : `${t("workbench.consoleWelcome")}\n${t("workbench.consoleReadyTip")}`;
    void navigator.clipboard.writeText(text).then(() => {
      setCopiedLog(true);
      window.setTimeout(() => setCopiedLog(false), 1500);
    });
  };

  /** 选过片的，和整理过但没有记录的 / Culled, or organized without records. */
  const canReset = (e: QueueEntry) => Boolean(e.plan?.processed || e.plan?.unrecorded);
  const handleResetClick = () => {
    if (running || resetting) return;
    const processed = entries.find(canReset);
    if (!processed) {
      setEntries([]);
      setPathInput("");
      return;
    }
    setClearLocksOnReset(false);
    setDeepOk(false);
    setResetConfirmDir(processed.dir);
  };

  const confirmReset = async () => {
    if (!resetConfirmDir || running || resetting) return;
    const targetDir = resetConfirmDir;
    const shouldClearLocks = clearLocksOnReset;
    setResetConfirmDir(null);
    setResetting(true);
    setActionError(null);
    try {
      await onReset(targetDir, shouldClearLocks, deepOk);
      fetchPlanFor(targetDir);
    } catch (e) {
      setActionError(errorText(e));
    } finally {
      setResetting(false);
    }
  };

  const skillLabel = (() => {
    switch (params.skillLevel) {
      case "beginner":
        return t("workbench.skillBeginner");
      case "master":
        return t("workbench.skillMaster");
      case "custom":
        return t("workbench.skillCustom");
      default:
        return t("workbench.skillIntermediate");
    }
  })();

  // Progress computation
  const prog = useMemo(() => {
    if (!runState) return { pct: 0, info: "" };
    // After the last photo the engine sends its own progress text ("writing ratings 120/600…").
    // Before the first one it counts by itself too ("reading capture times 1200/7177…").
    const ownText = !!runState.current && runState.stage === PREPARE_STAGE;
    const finishing =
      runState.total > 0 && runState.done >= runState.total && !!runState.current && FINISHING_STAGES.has(runState.stage ?? "");
    if (runState.queue) {
      const ratio = overallProgress(
        runState.queue.doneBefore,
        runState.done,
        runState.queue.totalPhotos,
      );
      const curName = baseName(runState.dir);
      const info = running
        ? `${curName} (${runState.queue.index + 1}/${runState.queue.items.length}) · ${runState.current || runState.stage || ""}`
        : t("workbench.queueFinished", { count: runState.queue.items.length });
      return { pct: Math.round(ratio * 100), info };
    }
    const pct =
      runState.total > 0 ? Math.min(100, Math.round((runState.done / runState.total) * 100)) : 0;
    const info = running
      ? finishing || ownText
        ? runState.current
        : `${runState.current || runState.stage || t("workbench.running")} (${runState.done}/${runState.total})`
      : doneOutcome?.summary
        ? t("workbench.doneSummaryLine", {
            total: doneOutcome.summary.total ?? runState.total,
            picked: doneOutcome.summary.picked ?? 0,
            elapsed: formatElapsed(doneOutcome.summary.elapsedSec ?? 0),
          })
        : "";
    return { pct: doneOutcome?.status === "ok" ? 100 : pct, info };
  }, [runState, running, doneOutcome, t]);

  const viewResultDir =
    doneOutcome && runState?.dir
      ? runState.dir
      : entries.length === 1 && entries[0].plan?.processed
        ? entries[0].dir
        : null;

  /** 正在确认重置的文件夹没有选片记录 / The folder about to be reset has no records. */
  const resetUnrecorded = entries.find((e) => e.dir === resetConfirmDir)?.plan?.unrecorded ?? null;

  /** 这次会重置的文件夹里，范围可疑的那些 / Those about to be reset whose scope looks wrong. */
  const resetDirs = rerunConfirm
    ? rerunConfirm.items.filter((i) => i.action === "reprocess").map((i) => i.dir)
    : [resetConfirmDir];
  const riskyScopes = entries.flatMap((e) => {
    const scope = resetDirs.includes(e.dir) ? e.plan?.resetScope : null;
    return scope && (scope.deep || scope.days.length > 0) ? [{ dir: e.dir, scope }] : [];
  });
  const hasDays = riskyScopes.some((r) => r.scope.days.length > 0);
  const scopeWarning = riskyScopes.length > 0 && (
    <ResetScopeWarning risky={riskyScopes} checked={deepOk} onCheck={setDeepOk} />
  );
  const resetBlocked = hasDays || (riskyScopes.length > 0 && !deepOk);

  const engineMissing = probe && probe.status !== "ready";
  /** 常驻引擎状态，显示在控制台右上角。Resident engine state, shown at the console's top right. */
  const engine = engineState(probe, workerStatus);
  const engineBad = engine === "unavailable" || engine === "failed";
  const workerText = engine && t(ENGINE_STATE_TEXT[engine]);
  const scanErrorText = scanErrors(entries);

  return (
    <div className="flex h-full flex-col overflow-hidden px-6 py-4" {...folderDrop.handlers}>
      <div
        data-tour="workbench-main"
        className="mx-auto flex h-full w-full max-w-3xl min-h-0 flex-col gap-3"
      >
        {engineMissing && (
          <ErrorWithDetail
            message={
              probe.status === "notInstalled"
                ? t("spRun.notInstalledBody")
                : t("spRun.needsUpgradeBody")
            }
            detail={probeDetail(probe)}
          />
        )}
        {engine === "failed" && (
          <ErrorWithDetail message={t("workbench.warmupFailedBody")} detail={workerStatus?.error ?? ""} />
        )}

        {review}

        {/* 1. Directory Bar + Multi-folder Queue */}
        <section className="flex shrink-0 flex-col gap-2">
          <form onSubmit={handlePathSubmit} className="flex items-center gap-2">
            <input
              type="text"
              value={pathInput}
              disabled={running}
              onChange={(e) => setPathInput(e.target.value)}
              placeholder={t("workbench.dirPlaceholder")}
              className={clsx(
                "h-9 flex-1 rounded-md border bg-card-active px-3 text-sm text-text-primary placeholder:text-text-tertiary focus:border-accent focus:outline-none disabled:opacity-50",
                folderDrop.over ? "border-accent ring-1 ring-accent" : "border-border-color",
              )}
            />
            <Button
              variant="secondary"
              icon={FolderPlus}
              disabled={running}
              onClick={() => void handleBrowse()}
            >
              {t("workbench.addFolder")}
            </Button>
          </form>

          {entries.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {entries.map((e) => {
                const blocked = Boolean(e.plan?.blocked);
                const subs = e.plan?.subfolders ?? [];
                return (
                  <div
                    key={e.dir}
                    className={clsx(
                      "flex max-w-full flex-wrap items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs",
                      blocked
                        ? "border-warning/40 bg-warning/10 text-warning"
                        : "border-border-color bg-surface text-text-primary",
                    )}
                    title={e.dir}
                  >
                    <button
                      type="button"
                      title={`${e.dir}\n${t("workbench.showLog")}`}
                      onClick={() => setPickedDir(e.dir)}
                      className={clsx(
                        "max-w-52 truncate font-medium hover:text-accent",
                        entries.length > 1 && e.dir === shownDir && "underline underline-offset-2",
                      )}
                    >
                      {baseName(e.dir)}
                    </button>
                    {e.loading ? (
                      <Loader2 size={ICON.xs} className="animate-spin text-text-tertiary" />
                    ) : e.error ? (
                      <span className="text-danger">{t("workbench.planError")}</span>
                    ) : blocked ? (
                      <>
                        <AlertTriangle size={ICON.xs} />
                        {e.plan?.unrecorded && entries.length > 1 && (
                          <button
                            type="button"
                            disabled={running}
                            aria-pressed={e.mode === "rerun"}
                            onClick={() =>
                              setEntries((prev) =>
                                prev.map((item) =>
                                  item.dir === e.dir
                                    ? { ...item, mode: item.mode === "rerun" ? "incremental" : "rerun" }
                                    : item,
                                ),
                              )
                            }
                            className="rounded bg-warning/15 px-1.5 py-0.5 text-2xs text-warning hover:bg-warning/25"
                          >
                            {t(e.mode === "rerun" ? "workbench.unrecordedOn" : "workbench.unrecordedOff", {
                              count: e.plan.unrecorded.photos,
                            })}
                          </button>
                        )}
                        {subs.length > 0 && !e.plan?.unrecorded && (
                          <button
                            type="button"
                            onClick={() => handleReplaceWithSubfolders(e.dir, subs)}
                            className="rounded bg-accent px-1.5 py-0.5 text-2xs font-semibold text-button-text hover:opacity-90"
                          >
                            {t("workbench.addSubfolders", { count: subs.length })}
                          </button>
                        )}
                      </>
                    ) : e.plan && (e.plan.processed || e.plan.resumeAvailable) ? (
                      <button
                        type="button"
                        disabled={running}
                        onClick={() =>
                          setEntries((prev) =>
                            prev.map((item) =>
                              item.dir === e.dir
                                ? {
                                    ...item,
                                    mode: item.mode === "incremental" ? "rerun" : "incremental",
                                  }
                                : item,
                            ),
                          )
                        }
                        className="rounded bg-warning/15 px-1.5 py-0.5 text-2xs text-warning hover:bg-warning/25"
                        title={
                          e.plan.resumeAvailable ? t("workbench.toggleResumeTip") : t("workbench.toggleModeTip")
                        }
                      >
                        {e.mode === "rerun"
                          ? t("workbench.badgeRerun", { count: e.plan.photos.total })
                          : e.plan.resumeAvailable
                            ? t("workbench.badgeResume")
                            : e.plan.processed && e.plan.processed.new > 0
                              ? t("workbench.badgeIncremental", { count: e.plan.processed.new })
                              : t("workbench.badgeDone")}
                      </button>
                    ) : e.plan ? (
                      <span className="text-2xs text-accent">
                        {t("workbench.badgeNew", { count: e.plan.photos.total })}
                      </span>
                    ) : null}
                    {!running && (
                      <button
                        type="button"
                        aria-label={t("recent.remove")}
                        onClick={() => removeDir(e.dir)}
                        className="ml-0.5 rounded p-0.5 text-text-tertiary hover:bg-bg-tertiary hover:text-text-primary"
                      >
                        <X size={ICON.xs} />
                      </button>
                    )}
                    {e.plan?.blocked && <BlockedReason message={e.plan.blocked.message} />}
                  </div>
                );
              })}
            </div>
          )}
          {scanErrorText && (
            <ErrorWithDetail message={t("workbench.planErrorBody")} detail={scanErrorText} />
          )}
        </section>

        {/* 2. Parameters Card (rating level, 3 toggles + QuotaBar / v1 sliders) */}
        <section className="shrink-0 rounded-lg border border-border-color bg-surface px-4 py-3">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold text-text-primary">
              {t("workbench.paramsTitle")}
            </span>
            <div className="flex flex-wrap items-center gap-4 text-xs text-text-secondary">
              <button
                type="button"
                onClick={onOpenSettings}
                title={t("workbench.skillChipTip")}
                className="rounded-md border border-accent/30 bg-accent/15 px-2.5 py-1 text-2xs font-medium text-accent transition-colors hover:bg-accent/25"
              >
                {t("workbench.skillChip", { level: params.loaded ? skillLabel : "…" })}
              </button>
              <div className={clsx("flex flex-wrap items-center gap-x-3 gap-y-1.5", !params.loaded && "invisible")}>
                <label className="flex cursor-pointer items-center gap-1.5 select-none">
                  <input
                    type="checkbox"
                    disabled={running}
                    checked={params.flightCheck}
                    onChange={(e) => {
                      const v = e.target.checked;
                      setParams((p) => ({ ...p, flightCheck: v }));
                      saver.save([quickPair("flight_check", v)]);
                    }}
                    className="h-3.5 w-3.5 accent-accent"
                  />
                  <span>{t("workbench.optFlight")}</span>
                </label>
                <label className="flex cursor-pointer items-center gap-1.5 select-none">
                  <input
                    type="checkbox"
                    disabled={running}
                    checked={params.burstCheck}
                    onChange={(e) => {
                      const v = e.target.checked;
                      setParams((p) => ({ ...p, burstCheck: v }));
                      saver.save([quickPair("burst_check", v)]);
                    }}
                    className="h-3.5 w-3.5 accent-accent"
                  />
                  <span>{t("workbench.optBurst")}</span>
                </label>
                <div className="flex items-center gap-1.5">
                  <label className="flex cursor-pointer items-center gap-1.5 select-none">
                    <input
                      type="checkbox"
                      disabled={running}
                      checked={params.birdidAuto}
                      onChange={(e) => {
                        const v = e.target.checked;
                        setParams((p) => ({ ...p, birdidAuto: v }));
                        saver.save([quickPair("birdid_auto_identify", v)]);
                      }}
                      className="h-3.5 w-3.5 accent-accent"
                    />
                    <span>{t("workbench.optBirdId")}</span>
                  </label>
                  {params.birdidAuto && countries && (
                    <BirdIdCountryPicker
                      countries={countries}
                      regions={regions}
                      value={{ country: params.birdidCountry, region: params.birdidRegion }}
                      disabled={running}
                      onChange={(next) => {
                        setParams((p) => ({
                          ...p,
                          birdidCountry: next.country,
                          birdidRegion: next.region,
                        }));
                        setCountries((prev) =>
                          prev ? promoteCountryInShortlist(prev, next.country) : prev,
                        );
                        saver.save([locationPair(next.country, next.region)]);
                      }}
                    />
                  )}
                </div>
                <select
                  disabled={running}
                  value={params.folderLayout}
                  aria-label={t("workbench.optLayout")}
                  title={t(`workbench.layoutTip.${params.folderLayout}`)}
                  onChange={(e) => {
                    const v = toFolderLayout(e.target.value);
                    setParams((p) => ({ ...p, folderLayout: v }));
                    saver.save([quickPair("folder_layout", v)]);
                  }}
                  className="rounded-md border border-border-color bg-surface px-1.5 py-0.5 text-xs text-text-primary"
                >
                  {(["species-first", "rating-first", "flat"] as const).map((v) => (
                    <option key={v} value={v}>
                      {t(`workbench.layout.${v}`)}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>

          {params.loaded && params.folderLayout === "species-first" && !params.birdidAuto && (
            <p className="mx-0 mb-1.5 mt-0 flex items-center gap-1.5 text-xs text-warning">
              <AlertTriangle size={ICON.sm} className="shrink-0" />
              {t("workbench.layoutNeedsBirdId")}
            </p>
          )}

          {params.loaded && metadataNote && (
            <p className="mx-0 mb-1.5 mt-0 flex items-center gap-1.5 text-xs text-warning">
              <AlertTriangle size={ICON.sm} className="shrink-0" />
              <span className="min-w-0 truncate" title={t(metadataNote)}>
                {t(metadataNote)}
              </span>
              <button type="button" onClick={onOpenSettings} className="shrink-0 text-accent hover:underline">
                {t("workbench.metadata_fix")}
              </button>
            </p>
          )}

          {/* Until the engine's settings are read the values are unknown: keep the room, show none. */}
          {params.ratingAlgorithm === "v2" ? (
            <div className={clsx("flex items-center gap-3", !params.loaded && "invisible")}>
              <span className="w-16 shrink-0 text-xs text-text-secondary">
                {t("workbench.quotaLabel")}
              </span>
              <QuotaBar
                q3={params.quota3}
                q2={params.quota2}
                disabled={running}
                onChange={(q3, q2) => {
                  setParams((p) => ({ ...p, quota3: q3, quota2: q2 }));
                  saver.edit("rating_quota3", String(q3));
                  saver.edit("rating_quota2", String(q2));
                }}
                onCommit={saver.commit}
              />
            </div>
          ) : (
            <div className="flex flex-col gap-2.5 text-xs">
              <div className="flex items-center gap-3">
                <span className="w-16 shrink-0 text-text-secondary">
                  {t("workbench.sharpnessLabel")}
                </span>
                <input
                  type="range"
                  min={100}
                  max={600}
                  step={10}
                  disabled={running}
                  value={params.sharpness}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    setParams((p) => ({ ...p, sharpness: v }));
                    saver.edit("rating_sharpness", String(v));
                  }}
                  onPointerUp={saver.commit}
                  onKeyUp={saver.commit}
                  onBlur={saver.commit}
                  className="flex-1 accent-accent"
                />
                <span className="w-10 text-right font-mono text-text-primary tabular">
                  {params.sharpness}
                </span>
              </div>
              <div className="flex items-center gap-3">
                <span className="w-16 shrink-0 text-text-secondary">
                  {t("workbench.aestheticsLabel")}
                </span>
                <input
                  type="range"
                  min={0}
                  max={70}
                  step={1}
                  disabled={running}
                  value={Math.round(params.aesthetics * 10)}
                  onChange={(e) => {
                    const v = Number(e.target.value) / 10;
                    setParams((p) => ({ ...p, aesthetics: v }));
                    saver.edit("rating_aesthetics", v.toFixed(1));
                  }}
                  onPointerUp={saver.commit}
                  onKeyUp={saver.commit}
                  onBlur={saver.commit}
                  className="flex-1 accent-accent"
                />
                <span className="w-10 text-right font-mono text-text-primary tabular">
                  {params.aesthetics.toFixed(1)}
                </span>
              </div>
            </div>
          )}
        </section>

        {/* 3. Always-visible CONSOLE log box (scrolls internally, never pushes footer off-screen) */}
        <section className="flex min-h-0 flex-1 flex-col gap-1.5">
          <div className="flex shrink-0 items-center justify-between text-2xs">
            <span className="font-semibold tracking-wider text-text-tertiary">CONSOLE</span>
            <div className="flex items-center gap-3 text-text-tertiary">
              {lines.length > 0 && !showDropBox && (
                <button
                  type="button"
                  onClick={handleCopyLog}
                  className="flex items-center gap-1 rounded px-1.5 py-0.5 text-2xs text-text-tertiary transition-colors hover:bg-bg-tertiary hover:text-text-primary"
                >
                  {copiedLog ? <Check size={ICON.xs} className="text-accent" /> : <Copy size={ICON.xs} />}
                  <span>{copiedLog ? t("workbench.copiedLog") : t("workbench.copyLog")}</span>
                </button>
              )}
              <span className="flex items-center gap-1.5">
                <span
                  className={clsx(
                    "h-1.5 w-1.5 rounded-full",
                    running
                      ? "animate-pulse bg-accent"
                      : doneOutcome?.status === "failed" || engineBad
                        ? "bg-danger"
                        : doneOutcome?.status === "paused"
                          ? "bg-warning"
                          : "bg-accent",
                  )}
                />
                <span>
                  {running
                    ? t("workbench.statusRunning")
                    : doneOutcome?.status === "paused"
                      ? t("workbench.statusPaused")
                      : doneOutcome
                        ? t("workbench.statusDone")
                        : (workerText ?? t("workbench.statusReady"))}
                  {!running && doneOutcome && workerText && ` · ${workerText}`}
                </span>
              </span>
            </div>
          </div>
          {showDropBox ? (
            <button
              type="button"
              onClick={() => void handleBrowse()}
              className={clsx(
                "flex min-h-0 flex-1 flex-col items-center justify-center gap-2 overflow-hidden rounded-lg border-2 border-dashed p-4 text-center transition-colors",
                folderDrop.over
                  ? "border-accent bg-accent/10"
                  : "border-border-color bg-bg-primary hover:border-accent/60",
              )}
            >
              <FolderPlus
                size={ICON.hero}
                strokeWidth={1.5}
                className={folderDrop.over ? "text-accent" : "text-text-tertiary"}
              />
              <span className="text-md font-semibold text-text-primary">{t("workbench.dropTitle")}</span>
              <span className="text-xs text-text-tertiary">{t("workbench.dropHint")}</span>
            </button>
          ) : (
            <div className="min-h-0 flex-1 cursor-text select-text overflow-y-auto rounded-lg border border-border-color bg-bg-primary p-3 font-mono text-xs leading-relaxed text-text-secondary">
              {lines.length > 0 ? (
                lines.map((line, idx) => (
                  <div
                    key={idx}
                    className={clsx(
                      line.level === "success" && "text-pick",
                      line.level === "warning" && "text-warning",
                      line.level === "error" && "text-danger",
                    )}
                  >
                    {line.message}
                  </div>
                ))
              ) : (
                <>
                  <div>{t("workbench.consoleWelcome")}</div>
                  <div className="text-text-tertiary">{t("workbench.formatBanner")}</div>
                  <div className="text-text-tertiary">{t("workbench.consoleReadyTip")}</div>
                </>
              )}
              <div ref={logEndRef} />
            </div>
          )}
        </section>

        {/* 4. Pinned Progress bar: blank while idle, but keeps its room so the console does not jump */}
        <section className="flex shrink-0 flex-col gap-1">
          <div
            className={clsx(
              "h-1.5 w-full overflow-hidden rounded-full bg-bg-tertiary",
              !running && prog.pct === 0 && "invisible",
            )}
          >
            <div
              className={clsx(
                "h-full rounded-full bg-accent transition-[width] duration-200",
                running && prog.pct === 0 && "animate-pulse opacity-70",
              )}
              style={{ width: `${running && prog.pct === 0 ? 15 : prog.pct}%` }}
            />
          </div>
          <div className="flex min-h-4 items-center justify-between text-2xs text-text-tertiary">
            <span className="truncate">{prog.info}</span>
            <span className="tabular">{running || prog.pct > 0 ? `${prog.pct}%` : ""}</span>
          </div>
        </section>

        {/* 5. Error */}
        {(actionError || runState?.launchError) && (
          <div className="shrink-0">
            <ErrorBanner compact className="whitespace-pre-line" message={actionError ?? runState?.launchError ?? ""} />
          </div>
        )}

        {/* 6. Bottom Control Buttons (always pinned, exact 4.x Start / Stop / Resume / Reset / View Results) */}
        <footer className="flex shrink-0 flex-wrap items-center gap-2 pt-0.5">
          {entries.length > 0 && (
            <Button
              variant="ghost"
              icon={RotateCcw}
              disabled={running || resetting}
              onClick={() => void handleResetClick()}
            >
              {entries.some(canReset)
                ? t("workbench.resetProcessed")
                : t("workbench.clearList")}
            </Button>
          )}

          {doneOutcome && runState?.dir && canExportReport && (
            <Button
              variant="secondary"
              icon={FileText}
              onClick={() => onExport("report", runState.dir)}
            >
              {t("export.reportTitle")}
            </Button>
          )}
          {doneOutcome && runState?.dir && canExportEbird && (
            <Button
              variant="secondary"
              icon={FileSpreadsheet}
              onClick={() => onExport("ebird", runState.dir)}
            >
              {t("export.ebirdTitle")}
            </Button>
          )}

          <div className="flex-1" />

          {viewResultDir && !running && (
            <Button
              variant={onlyReruns ? "primary" : "secondary"}
              icon={ArrowRight}
              onClick={() => onViewResults(viewResultDir, Boolean(runState?.organized))}
            >
              {t("workbench.viewResults")}
            </Button>
          )}

          <Button
            variant={running || (onlyReruns && viewResultDir) ? "secondary" : "primary"}
            className={running ? "border-danger/50 text-danger hover:bg-danger/15" : undefined}
            icon={running ? Square : Play}
            disabled={(!running && (starting || !params.loaded || runnableEntries.length === 0 || Boolean(engineMissing))) || Boolean(runState?.cancelling)}
            onClick={() => void handleStartClick()}
          >
            {running
              ? runState?.cancelling
                ? t("spRun.cancelling")
                : t("workbench.stopBtn")
              : isResumable
                ? t("workbench.resumeBtn")
                : onlyReruns
                  ? t("workbench.rerunBtn")
                  : runnableEntries.length > 1
                    ? t("workbench.startQueueBtn", {
                        folders: runnableEntries.length,
                        photos: totalRunPhotos,
                      })
                    : t("workbench.startBtn")}
          </Button>
        </footer>
        {tipsBar}
      </div>

      {shareConfirm && (
        <DialogShell
          title={t(shareConfirm.formulaDirs.length > 0 ? "workbench.formulaTitle" : "workbench.shareTitle")}
          onClose={() => setShareConfirm(null)}
          widthClass={DIALOG_WIDTH.confirm}
        >
          <div className="space-y-4 text-sm text-text-secondary">
            {shareConfirm.formulaDirs.length > 0 && (
              <p className="m-0 leading-relaxed">
                {t("workbench.formulaBody", { folders: shareConfirm.formulaDirs.length })}
              </p>
            )}
            {shareConfirm.previous.length > 0 && (
              <p className="m-0 leading-relaxed">
                {t("workbench.shareBody", {
                  folders: shareConfirm.shareFolders,
                  old: shareConfirm.previous.map((v) => `${v}%`).join(" / "),
                  now: `${shareConfirm.now}%`,
                })}
              </p>
            )}
            <p className="m-0 text-xs text-text-tertiary">{t("workbench.shareHint")}</p>
            <div className="flex flex-wrap justify-end gap-2 pt-1">
              <Button variant="ghost" onClick={() => setShareConfirm(null)}>
                {t("common.cancel")}
              </Button>
              <Button
                variant="secondary"
                onClick={() => {
                  setShareConfirm(null);
                  startEntriesOrConfirm(
                    shareConfirm.entries.map((e) => (shareConfirm.dirs.includes(e.dir) ? { ...e, rerun: true } : e)),
                  );
                }}
              >
                {t("workbench.shareRerunBtn")}
              </Button>
              <Button
                variant="primary"
                onClick={() => {
                  setShareConfirm(null);
                  startEntriesOrConfirm(shareConfirm.entries);
                }}
              >
                {t("workbench.shareNewBtn")}
              </Button>
            </div>
          </div>
        </DialogShell>
      )}

      {rerunConfirm && (
        <DialogShell
          title={t("workbench.rerunTitle")}
          onClose={() => setRerunConfirm(null)}
          widthClass={DIALOG_WIDTH.confirm}
        >
          <div className="space-y-4 text-sm text-text-secondary">
            <p className="m-0 leading-relaxed">
              {t("workbench.rerunBody", { folders: rerunConfirm.folders, photos: rerunConfirm.photos })}
            </p>
            {rerunConfirm.manual > 0 && (
              <p className="m-0 leading-relaxed text-warning">
                {t("workbench.rerunManual", { count: rerunConfirm.manual })}
              </p>
            )}
            {rerunConfirm.unrecorded.length > 0 ? (
              <UnrecordedWarning folders={rerunConfirm.unrecorded} />
            ) : (
              <p className="m-0 text-xs text-text-tertiary">{t("workbench.rerunKeeps")}</p>
            )}
            {scopeWarning}
            <div className="flex justify-end gap-2 pt-1">
              <Button variant="ghost" autoFocus onClick={() => setRerunConfirm(null)}>
                {t("common.cancel")}
              </Button>
              <Button
                variant="primary"
                disabled={resetBlocked}
                onClick={() => {
                  setRerunConfirm(null);
                  startItems(rerunConfirm.items.map((i) => ({ ...i, allowDeep: deepOk })));
                }}
              >
                {t("workbench.rerunBtn")}
              </Button>
            </div>
          </div>
        </DialogShell>
      )}

      {resetConfirmDir && (
        <DialogShell
          title={t("spRun.resetOnlyBtn")}
          onClose={() => setResetConfirmDir(null)}
          widthClass={DIALOG_WIDTH.confirm}
        >
          <div className="space-y-4 text-sm text-text-secondary">
            <div className="min-w-0">
              <p className="m-0 truncate text-md font-semibold text-text-primary">{baseName(resetConfirmDir)}</p>
              <p className="m-0 text-xs break-all text-text-tertiary">{resetConfirmDir}</p>
            </div>
            <p className="m-0 leading-relaxed">{t("spRun.confirmResetOnly")}</p>
            {resetUnrecorded ? (
              <UnrecordedWarning folders={resetUnrecorded.folders} />
            ) : (
              <label className="flex cursor-pointer items-start gap-2 rounded-md border border-border-color bg-bg-primary/60 p-2.5">
                <input
                  type="checkbox"
                  checked={clearLocksOnReset}
                  onChange={(e) => setClearLocksOnReset(e.target.checked)}
                  className="mt-0.5 accent-accent"
                />
                <span className="flex flex-col gap-0.5">
                  <span className="text-sm font-medium text-text-primary">
                    {t("spRun.clearSpeciesLocks")}
                  </span>
                  <span className="text-xs text-text-tertiary">
                    {t("spRun.clearSpeciesLocksHint")}
                  </span>
                </span>
              </label>
            )}
            {scopeWarning}
            <div className="flex justify-end gap-2 pt-1">
              <Button variant="ghost" autoFocus onClick={() => setResetConfirmDir(null)}>
                {t("common.cancel")}
              </Button>
              <Button variant="primary" disabled={resetBlocked} onClick={() => void confirmReset()}>
                {t("spRun.resetOnlyBtn")}
              </Button>
            </div>
          </div>
        </DialogShell>
      )}
    </div>
  );
}

/** 没有选片记录时，重置会丢掉什么 / What a reset loses without records. */
export function UnrecordedWarning({ folders }: { folders: string[] }) {
  const { t } = useTranslation();
  const shown = folders.slice(0, 6);
  return (
    <div className="space-y-1.5 rounded-md border border-warning/40 bg-warning/10 p-2.5 text-sm leading-relaxed">
      <p className="m-0 font-medium text-warning">{t("workbench.unrecordedClears")}</p>
      <p className="m-0">
        {t("workbench.unrecordedFolders", { names: shown.join(", ") })}
        {folders.length > shown.length && " …"}
      </p>
      <p className="m-0">{t("workbench.unrecordedLightroom")}</p>
    </div>
  );
}

/**
 * 重置范围提醒：层数太深要勾选确认；里面有多个日期文件夹时只说明原因，不能继续。
 * Warns about what a reset would reach: a deep folder needs a tick, several day folders rule it out.
 */
export function ResetScopeWarning({
  risky,
  checked,
  onCheck,
}: {
  risky: { dir: string; scope: ResetScope }[];
  checked: boolean;
  onCheck: (v: boolean) => void;
}) {
  const { t } = useTranslation();
  return (
    <div role="alert" className="space-y-2 rounded-md border border-danger/50 bg-danger/10 p-2.5 text-sm leading-relaxed">
      {risky.map(({ dir, scope }) => {
        const days = scope.days.length > 0;
        const names = days ? scope.days : scope.deepest;
        return (
          <div key={dir} className="space-y-1">
            <p className="m-0 font-medium text-danger">
              {risky.length > 1 && `${baseName(dir)}: `}
              {days
                ? t("workbench.daysTitle", { count: scope.days.length })
                : t("workbench.deepTitle", { depth: scope.depth })}
            </p>
            <p className="m-0">{t(days ? "workbench.daysBody" : "workbench.deepBody")}</p>
            <ul className="m-0 list-none p-0 text-xs text-text-tertiary wrap-anywhere">
              {names.slice(0, 5).map((n) => (
                <li key={n}>{n}</li>
              ))}
              {names.length > 5 && <li>…</li>}
            </ul>
          </div>
        );
      })}
      {risky.every((r) => r.scope.days.length === 0) && (
        <label className="flex cursor-pointer items-center gap-2 text-text-primary">
          <input
            type="checkbox"
            className="accent-accent"
            checked={checked}
            onChange={(e) => onCheck(e.target.checked)}
          />
          {t("workbench.deepConfirm")}
        </label>
      )}
    </div>
  );
}
