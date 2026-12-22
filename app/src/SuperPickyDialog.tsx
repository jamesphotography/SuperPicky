import { errorText } from "./errorText";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { open as pickDirDialog } from "@tauri-apps/plugin-dialog";
import { AlertTriangle, Bird, CheckCircle2, FolderPlus, Loader2, Minimize2, PauseCircle, RefreshCw, RotateCcw, Sparkles, X, XCircle } from "lucide-react";
import {
  folderFileCount,
  superpickyFolderStatus,
  superpickyPlan,
  superpickyProbe,
  superpickyWritebackForget,
  type ExportKind,
  type SuperPickyEvent,
  type SuperPickyFolderStatus,
  type SuperPickyPlan,
  type SuperPickyProbeStatus,
  type SuperPickyRunOptions,
  type SuperPickyRunOutcome,
} from "./api";
import { DialogShell } from "./FileOpsDialogs";
import { spPlatform } from "./platform";
import { updateSettings, useSettings } from "./settings";
import { getSuperPickyConfig } from "./superpickyRunner";
import { appendLog, formatElapsed, logLevel, type SpLogLine } from "./spRunLog";
import {
  folderAction,
  folderState,
  mergeFolders,
  overallProgress,
  type SpFolderResult,
  type SpQueueItem,
  type SpSharedOptions,
} from "./spQueue";
import { SuperPickyPlanCard, SuperPickyRunLog, SuperPickySummaryDetail } from "./SuperPickyRunPanels";
import { Button, ErrorBanner, SegmentedControl, Switch, ICON } from "./ui";

export interface SuperPickyPreviewFrame {
  image: string;
  focus: string | null;
  rating: number | null;
  file: string | null;
  seq: number;
}

export interface SuperPickyRunState {
  dir: string;
  running: boolean;
  minimized: boolean;
  dialogOpen: boolean;
  cancelling: boolean;
  organized: boolean;
  done: number;
  total: number;
  current: string;
  stage: string | null;
  warnings: number;
  /** Newest engine log lines (see `spRunLog.ts`). */
  log: SpLogLine[];
  /** Latest live YOLO bird-crop preview frame from the engine. */
  preview?: SuperPickyPreviewFrame | null;
  /** Up to 6 recent 3-star crop previews captured during this run. */
  recentPicks?: Array<{ image: string; file: string | null; rating: number }>;
  outcome: SuperPickyRunOutcome | null;
  launchError: string | null;
  /**
   * 多目录队列状态；没有该字段时一切照旧（单目录）。
   * Multi-folder queue state; when absent everything behaves as before (single folder).
   */
  queue?: { items: SpQueueItem[]; index: number; totalPhotos: number; doneBefore: number };
}

export function applySuperPickyEvent(prev: SuperPickyRunState, ev: SuperPickyEvent): SuperPickyRunState {
  switch (ev.event) {
    case "start":
      return { ...prev, total: ev.total, done: 0, stage: "scan" };
    case "progress":
      return {
        ...prev,
        done: ev.done,
        total: ev.total || prev.total,
        current: ev.current || prev.current,
        stage: ev.stage ?? prev.stage,
      };
    case "warning":
      return {
        ...prev,
        warnings: prev.warnings + 1,
        log: appendLog(prev.log, { level: "warning", message: ev.message }),
      };
    case "log":
      return { ...prev, log: appendLog(prev.log, { level: logLevel(ev.level), message: ev.message }) };
    case "preview": {
      const nextSeq = (prev.preview?.seq ?? 0) + 1;
      const frame: SuperPickyPreviewFrame = {
        image: ev.image,
        focus: ev.focus ?? null,
        rating: ev.rating ?? null,
        file: ev.file ?? (prev.current || null),
        seq: nextSeq,
      };
      const prevPicks = prev.recentPicks ?? [];
      const nextPicks =
        (ev.rating ?? 0) >= 3
          ? [{ image: ev.image, file: frame.file, rating: ev.rating ?? 3 }, ...prevPicks].slice(0, 6)
          : prevPicks;
      return { ...prev, preview: frame, recentPicks: nextPicks };
    }
    case "error":
      return ev.fatal
        ? { ...prev, launchError: ev.message, log: appendLog(prev.log, { level: "error", message: ev.message }) }
        : {
            ...prev,
            warnings: prev.warnings + 1,
            log: appendLog(prev.log, { level: "error", message: ev.message }),
          };
    case "done":
      return {
        ...prev,
        done: ev.status === "ok" && prev.total > 0 ? prev.total : prev.done,
      };
  }
}

/**
 * 取路径最后一段作为显示名（"/" 与 "\" 分隔符都认）。
 * Take the last path segment as a display name (both "/" and "\" separators).
 *
 * @param path - 完整路径 / The full path.
 * @returns 文件夹名 / The folder name.
 */
function baseName(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : path;
}

/**
 * 以不超过 limit 的并发运行任务队列，全部结束后 resolve；单个任务失败不影响
 * 其余（任务自行处理错误，这里只兜底）。用于限制同时发起的引擎 plan 查询数。
 *
 * Run a queue of task factories with at most `limit` in flight, resolving once
 * all settle; one failing task does not stop the rest (tasks handle their own
 * errors, this is only a safety net). Used to cap concurrent engine plan queries.
 *
 * @param tasks - 任务工厂队列 / Queue of task factories.
 * @param limit - 最大并发数 / Maximum concurrency.
 * @returns 全部任务结束后 resolve / Resolves when every task has finished.
 */
async function runWithConcurrency(tasks: Array<() => Promise<unknown>>, limit: number): Promise<void> {
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < tasks.length) {
      const task = tasks[next];
      next += 1;
      try {
        await task();
      } catch {
        // 兜底：任务内部已处理错误，保证一个失败不中断整个队列。
        // Safety net: tasks handle their own errors; one failure must not stop the queue.
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, tasks.length)) }, () => worker()));
}

/**
 * 汇总各文件夹的引擎用时（done.summary.elapsedSec）：一项都没有时返回 null。
 *
 * Sum the per-folder engine elapsed seconds (done.summary.elapsedSec);
 * null when no entry carries one.
 *
 * @param items - 队列项 / Queue entries.
 * @returns 总秒数，或没有可用数据时的 null / Total seconds, or null when no data.
 */
function sumElapsed(items: SpQueueItem[]): number | null {
  let sum = 0;
  let found = false;
  for (const item of items) {
    const sec = item.outcome?.summary?.elapsedSec;
    if (sec != null) {
      sum += sec;
      found = true;
    }
  }
  return found ? sum : null;
}

interface Props {
  dir: string;
  knownPhotoCount?: number | null;
  runState: SuperPickyRunState | null;
  onStart: (dir: string, options: SuperPickyRunOptions) => void;
  /** 队列入口：按列表顺序逐个文件夹运行选片（「添加文件夹…」流程触发）。
   * Queue entry: runs culling folder by folder in list order (triggered by the "Add folders…" flow). */
  onStartQueue: (items: SpQueueItem[], shared: SpSharedOptions) => void;
  onReset: (dir: string) => Promise<void>;
  onCancel: () => void;
  onMinimize: () => void;
  onClose: () => void;
  onOpenSettings: () => void;
  onViewResults: (dir: string, organized: boolean) => void;
  /** 引擎是否支持导出报告（capabilities 含 "report"）。Whether the engine supports report export. */
  canExportReport?: boolean;
  /** 引擎是否支持导出 eBird 清单（capabilities 含 "export-ebird"）。Whether the engine supports eBird export. */
  canExportEbird?: boolean;
  /** 从完成面板打开报告或 eBird 导出对话框。Open the report or eBird export dialog from the finish panel. */
  onExport?: (kind: ExportKind, dir: string) => void;
}

type FlightChoice = "default" | "on" | "off";

export function SuperPickyDialog({
  dir,
  knownPhotoCount,
  runState,
  onStart,
  onStartQueue,
  onReset,
  onCancel,
  onMinimize,
  onClose,
  onOpenSettings,
  onViewResults,
  canExportReport = false,
  canExportEbird = false,
  onExport,
}: Props) {
  const { t, i18n } = useTranslation();
  const settings = useSettings();
  const [photoCount, setPhotoCount] = useState<number | null>(knownPhotoCount ?? null);
  const [probe, setProbe] = useState<SuperPickyProbeStatus | null>(null);
  const [probeErr, setProbeErr] = useState<string | null>(null);
  const [probing, setProbing] = useState(false);
  const [hasReportDb, setHasReportDb] = useState(false);
  const [hasCheckpoint, setHasCheckpoint] = useState(false);
  const [resetConfirm, setResetConfirm] = useState<"resetOnly" | "resetAndRun" | null>(null);
  const [resetting, setResetting] = useState(false);
  const [resetErr, setResetErr] = useState<string | null>(null);
  const [resetDone, setResetDone] = useState(false);

  const [organize, setOrganize] = useState(false);
  const [autoIdentify, setAutoIdentify] = useState(settings.superpickyAutoIdentify);
  const [flight, setFlight] = useState<FlightChoice>("default");
  const [resume, setResume] = useState(false);
  // The engine's pre-run summary for the current options (null: not yet / engine too old).
  const [plan, setPlan] = useState<SuperPickyPlan | null>(null);
  const [planLoading, setPlanLoading] = useState(false);
  const [planErr, setPlanErr] = useState<string | null>(null);

  // ---- 多文件夹队列 / Multi-folder queue ----
  // 队列中的文件夹（按添加顺序），初始只有入口文件夹；dir 变化时重置。
  // Folders in the queue (in add order); starts as the entry folder, resets when dir changes.
  const [folders, setFolders] = useState<string[]>([dir]);
  // 加入被拒的原因行（重复 / 重叠），显示在列表下方。
  // Rejection reason lines (duplicate / overlap), shown below the list.
  const [rejectLines, setRejectLines] = useState<string[]>([]);
  // 「已选过的也重新处理」：已选过的文件夹重置重选，而不是跳过。
  // "Reprocess processed folders": reset and re-cull processed folders instead of skipping.
  const [reprocessAll, setReprocessAll] = useState(false);
  // 额外文件夹的引擎状态、摘要与摘要错误，按目录缓存（入口/活动文件夹用上面的主状态）。
  // Engine status, summary and summary error per extra folder, cached by dir (the active folder uses the main state above).
  const [extraStatus, setExtraStatus] = useState<Record<string, SuperPickyFolderStatus>>({});
  const [extraPlans, setExtraPlans] = useState<Record<string, SuperPickyPlan | null>>({});
  const [extraPlanErrs, setExtraPlanErrs] = useState<Record<string, string>>({});
  // 「再选一次」关掉了汇总面板：回到配置视图重新开始；新一轮运行开始时重置。
  // The summary panel was dismissed via "Pick again": back to the config view;
  // resets whenever a new run starts.
  const [summaryDismissed, setSummaryDismissed] = useState(false);

  // 单目录界面操作的文件夹：列表只剩一项时就是它；入口文件夹被移除后取列表第一项。
  // The folder the single-folder UI operates on: the only entry left, or — once the
  // entry folder has been removed — the first folder of the list.
  const activeDir = folders.length === 1 ? folders[0] : folders.includes(dir) ? dir : folders[0];
  // 多于一个文件夹时显示列表与合计，隐藏单目录的续跑开关与重置按钮。
  // With more than one folder the list and totals show, and the single-folder
  // resume switch and reset buttons hide.
  const multiMode = folders.length > 1;

  // 列表中每个文件夹的引擎状态与摘要：活动文件夹用主状态，其余用按目录缓存的查询结果。
  // Engine status and summary per list folder: the active folder uses the main
  // state, the rest use per-dir cached query results.
  const statusFor = (d: string): SuperPickyFolderStatus | null =>
    d === activeDir ? { hasReportDb, hasCheckpoint } : (extraStatus[d] ?? null);
  const planFor = (d: string): SuperPickyPlan | null =>
    d === activeDir ? plan : (extraPlans[d] ?? null);
  const planErrFor = (d: string): string | null =>
    d === activeDir ? planErr : (extraPlanErrs[d] ?? null);

  // 队列运行时 spRun.dir 随队列切换：只要运行状态带 queue 就属于本对话框。
  // During a queue run spRun.dir moves with the queue: any run state carrying a
  // queue belongs to this dialog regardless of the entry folder.
  const isActiveForDir = runState !== null && (runState.queue !== undefined || runState.dir === activeDir);
  const isRunning = isActiveForDir && runState.running;
  const outcome = isActiveForDir ? runState.outcome : null;
  const launchError = isActiveForDir ? runState.launchError : null;

  // 队列已结束（带 queue 且不再运行）：显示完成汇总，替代单目录完成面板与配置视图。
  // The queue has finished (queue present and not running): show the finish
  // summary instead of the single-folder finish panel and the config view.
  const queueFinished = isActiveForDir && runState.queue !== undefined && !runState.running;
  // 汇总当前是否显示：队列结束且没有被「再选一次」关掉。
  // Whether the summary shows now: the queue is finished and "Pick again" hasn't closed it.
  const showQueueSummary = queueFinished && !summaryDismissed;
  // 汇总用的队列项与整理标志：在这里一次性收窄，行内回调不再判空。
  // Queue entries and the organize flag for the summary: narrowed once here so
  // the row callbacks need no further null checks.
  const summaryItems = showQueueSummary ? (runState?.queue?.items ?? []) : [];
  const summaryOrganized = runState?.organized ?? false;
  // 汇总的总耗时（各文件夹引擎用时之和）；没有可用数据时为 null，显示「—」。
  // Total elapsed of the summary (sum of the per-folder engine times); null
  // when no data is available, shown as "—".
  const summaryElapsed = showQueueSummary ? sumElapsed(summaryItems) : null;

  // 新一轮运行开始（running 变 true）时重置「再选一次」的关闭状态，
  // 这样这轮跑完汇总会重新显示。
  // Reset the "Pick again" dismissal whenever a new run starts (running flips
  // to true), so the summary shows again when this run finishes.
  useEffect(() => {
    if (runState?.running) setSummaryDismissed(false);
  }, [runState?.running]);

  const runProbe = () => {
    setProbing(true);
    setProbeErr(null);
    void superpickyWritebackForget();
    void superpickyProbe(getSuperPickyConfig())
      .then((res) => {
        setProbe(res);
        setProbeErr(null);
      })
      .catch((e) => {
        setProbe(null);
        setProbeErr(errorText(e));
      })
      .finally(() => setProbing(false));
  };

  /**
   * 把一批路径按顺序校验后加入列表（可选先移除 removeDir，例如把无照片的上级目录替换为
   * 它的子文件夹）。通过的追加进列表并立即查询引擎状态，被拒的在列表下方显示原因。
   * plan 由防抖 effect 在列表变化后统一刷新。
   *
   * Validate and append a batch of paths in order (optionally removing
   * `removeDir` first, e.g. replacing an empty parent with its subfolders).
   * Accepted paths join the list and query engine status right away; rejected
   * ones display reasons. Plans refresh via the debounced effect.
   */
  const addFolders = (paths: string[], removeDir?: string): void => {
    if (paths.length === 0) return;
    const { next, accepted, rejected } = mergeFolders(folders, paths, spPlatform(), removeDir);
    const reasons = rejected.map((reject) =>
      reject.code === "duplicate"
        ? t("spRun.rejectDuplicate")
        : t("spRun.rejectOverlap", { name: baseName(reject.with) }),
    );
    setRejectLines(reasons);
    if (accepted.length === 0) return;
    if (removeDir !== undefined) {
      setExtraStatus((prev) => {
        if (!(removeDir in prev)) return prev;
        const copy = { ...prev };
        delete copy[removeDir];
        return copy;
      });
      setExtraPlans((prev) => {
        if (!(removeDir in prev)) return prev;
        const copy = { ...prev };
        delete copy[removeDir];
        return copy;
      });
      setExtraPlanErrs((prev) => {
        if (!(removeDir in prev)) return prev;
        const copy = { ...prev };
        delete copy[removeDir];
        return copy;
      });
    }
    setFolders(next);
    for (const d of accepted) {
      void superpickyFolderStatus(d)
        .then((st) => setExtraStatus((prev) => ({ ...prev, [d]: st })))
        .catch(() =>
          setExtraStatus((prev) => ({ ...prev, [d]: { hasReportDb: false, hasCheckpoint: false } })),
        );
    }
  };

  /**
   * 「添加文件夹…」：系统选择器可多选，返回的 string / string[] / null 统一成数组后交给 addFolders。
   * "Add folders…": open the multi-select system folder picker and hand the picks to addFolders.
   */
  const handleAddFolders = async (): Promise<void> => {
    let picked: string | string[] | null;
    try {
      picked = await pickDirDialog({ directory: true, multiple: true });
    } catch (e) {
      setRejectLines([errorText(e)]);
      return;
    }
    const picks = picked === null ? [] : Array.isArray(picked) ? picked : [picked];
    addFolders(picks);
  };

  /**
   * 从列表移除一个文件夹（只剩一个时按钮禁用），连同它的额外状态与摘要缓存；
   * 之前的被拒提示一并清空。
   *
   * Remove one folder from the list (the button is disabled when only one is
   * left), together with its cached extra status and plan; previous rejection
   * lines are cleared as well.
   *
   * @param target - 要移除的目录 / The directory to remove.
   */
  const handleRemoveFolder = (target: string): void => {
    setFolders((prev) => prev.filter((d) => d !== target));
    setExtraStatus((prev) => {
      const next = { ...prev };
      delete next[target];
      return next;
    });
    setExtraPlans((prev) => {
      const next = { ...prev };
      delete next[target];
      return next;
    });
    setExtraPlanErrs((prev) => {
      if (!(target in prev)) return prev;
      const next = { ...prev };
      delete next[target];
      return next;
    });
    setRejectLines([]);
  };

  /**
   * 多文件夹「开始」：按列表顺序组装 SpQueueItem[]（动作由状态与 reprocessAll
   * 推导；skip 的照片数记 0），连同共用选项交给 onStartQueue 串行运行。
   *
   * Multi-folder "Start": assemble SpQueueItem[] in list order (action derived
   * from state plus reprocessAll; skip entries carry 0 photos) and hand them,
   * with the shared options, to onStartQueue for the sequential run.
   */
  const handleStartQueue = (): void => {
    const items: SpQueueItem[] = folders.map((d) => {
      const st = statusFor(d);
      const action = folderAction(st ? folderState(st) : "fresh", reprocessAll);
      const p = planFor(d);
      return { dir: d, action, photos: action === "skip" ? 0 : (p?.photos.total ?? 0) };
    });
    onStartQueue(items, {
      organize,
      autoIdentify,
      flight: flight === "default" ? null : flight === "on",
    });
  };

  /**
   * 汇总面板的「再选一次」：列表清空回到 [dir]（连带状态/摘要缓存与被拒提示），
   * 并关掉汇总面板，回到配置视图重新安排一轮选片。
   *
   * "Pick again" on the summary panel: reset the list to [dir] (together with
   * the status / plan caches and rejection lines) and close the summary, back
   * to the config view to arrange a new run.
   */
  const handlePickAgain = (): void => {
    setFolders([dir]);
    setRejectLines([]);
    setReprocessAll(false);
    setExtraStatus({});
    setExtraPlans({});
    setExtraPlanErrs({});
    setSummaryDismissed(true);
  };

  // 入口文件夹变化（换了个目录重新打开对话框）时，列表与额外的状态/摘要缓存重置。
  // When the entry folder changes (the dialog reopened for another folder), the
  // list and the extra status / plan caches reset.
  useEffect(() => {
    setFolders([dir]);
    setRejectLines([]);
    setReprocessAll(false);
    setExtraStatus({});
    setExtraPlans({});
    setExtraPlanErrs({});
    setSummaryDismissed(false);
  }, [dir]);

  useEffect(() => {
    if (isRunning || outcome) return;
    setResetConfirm(null);
    setResetErr(null);
    setResetDone(false);
    runProbe();
    void superpickyFolderStatus(activeDir)
      .then((st) => {
        setHasReportDb(st.hasReportDb);
        setHasCheckpoint(st.hasCheckpoint);
        setResume(st.hasCheckpoint);
      })
      .catch(() => {
        setHasReportDb(false);
        setHasCheckpoint(false);
      });
    if (knownPhotoCount !== undefined && knownPhotoCount !== null && activeDir === dir) {
      setPhotoCount(knownPhotoCount);
    } else {
      void folderFileCount(activeDir)
        .then((n) => setPhotoCount(n))
        .catch(() => setPhotoCount(null));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeDir]);

  const planSupported = probe?.status === "ready" && probe.capabilities.includes("plan");
  // 完成面板的导出按钮：需同时满足对应实验室开关开着且引擎具备对应能力。
  // Export buttons on the finish panel require both the lab toggle and engine capability.
  const showExportReport = Boolean(
    onExport &&
      settings.labReportExport &&
      (canExportReport || (probe?.status === "ready" && probe.capabilities.includes("report"))),
  );
  const showExportEbird = Boolean(
    onExport &&
      settings.labEbirdExport &&
      (canExportEbird || (probe?.status === "ready" && probe.capabilities.includes("export-ebird"))),
  );

  // Re-ask the engine for its summary whenever an option that changes it changes
  // (debounced; a stale answer from an earlier request is dropped). With several
  // folders every folder's plan is refreshed too — at most 2 engine queries in
  // flight, so many folders never start many engine processes at once.
  // 只要影响摘要的选项变化就重新向引擎询问摘要（防抖；丢弃过期回答）。多文件夹时
  // 同时刷新所有文件夹的 plan，同时在跑的查询最多 2 个，避免一次起太多引擎进程。
  useEffect(() => {
    if (isRunning || outcome || !planSupported) {
      setPlan(null);
      setPlanLoading(false);
      setPlanErr(null);
      setExtraPlanErrs({});
      return;
    }
    let stale = false;
    setPlanLoading(true);
    const timer = window.setTimeout(() => {
      const options = { organize, autoIdentify, flight: flight === "default" ? null : flight === "on", resume: false };
      const config = getSuperPickyConfig(i18n.language);
      const tasks: Array<() => Promise<unknown>> = [
        () =>
          superpickyPlan(activeDir, options, config).then(
            (p) => {
              if (stale) return;
              setPlan(p);
              setPlanErr(null);
            },
            (e) => {
              if (stale) return;
              setPlan(null);
              setPlanErr(errorText(e));
            },
          ),
      ];
      for (const d of folders) {
        if (d === activeDir) continue;
        tasks.push(() =>
          superpickyPlan(d, options, config).then(
            (p) => {
              if (stale) return;
              setExtraPlans((prev) => ({ ...prev, [d]: p }));
              setExtraPlanErrs((prev) => {
                if (!(d in prev)) return prev;
                const next = { ...prev };
                delete next[d];
                return next;
              });
            },
            (e) => {
              if (stale) return;
              setExtraPlans((prev) => ({ ...prev, [d]: null }));
              setExtraPlanErrs((prev) => ({ ...prev, [d]: errorText(e) }));
            },
          ),
        );
      }
      void runWithConcurrency(tasks, 2).finally(() => {
        if (!stale) setPlanLoading(false);
      });
    }, 250);
    return () => {
      stale = true;
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeDir, folders, organize, autoIdentify, flight, probe, isRunning, outcome, resetDone, i18n.language]);

  const blocked = plan?.blocked != null;
  // 多文件夹时任一 plan 被挡（危险目录 / 顶层无照片）、摘要查询失败或尚未就绪都禁用「开始」。
  // In multi mode any blocked plan, plan error, or pending status/plan disables "Start".
  const anyBlocked = folders.some((d) => planFor(d)?.blocked != null);
  const anyPlanErr = planSupported && folders.some((d) => planErrFor(d) !== null);
  const multiStatusPending = folders.some((d) => statusFor(d) === null);
  const multiPlanPending =
    planSupported && (planLoading || folders.some((d) => planFor(d) === null && planErrFor(d) === null));

  // 合计摘要：会处理的照片总数（skip 与被挡的不计）、任一非 skip 文件夹会搬文件。
  // Totals: photos to process (skip and blocked excluded) and whether any
  // non-skip folder moves files.
  let totalPhotos = 0;
  let anyMovesFiles = false;
  for (const d of folders) {
    const st = statusFor(d);
    const action = folderAction(st ? folderState(st) : "fresh", reprocessAll);
    if (action === "skip") continue;
    const p = planFor(d);
    if (p !== null && !p.blocked) {
      totalPhotos += p.photos.total;
      if (p.movesFiles) anyMovesFiles = true;
    }
  }

  // 行的状态标签：新 / 接着上次 / 已选过·跳过 / 已选过·重新处理；状态未知时显示「…」。
  // Row status label: new / resume / processed-skip / processed-reprocess;
  // "…" while the engine status is still unknown.
  const stateLabelFor = (d: string): string => {
    const st = statusFor(d);
    if (st === null) return "…";
    const state = folderState(st);
    if (state === "fresh") return t("spRun.stateFresh");
    if (state === "resume") return t("spRun.stateResume");
    return folderAction(state, reprocessAll) === "reprocess" ? t("spRun.stateReprocess") : t("spRun.stateSkip");
  };

  // 队列结果标签：完成 / 跳过 / 失败 / 已停止（可接着选）/ 未开始；没有结果按未开始处理。
  // Queue result label: done / skipped / failed / stopped (resumable) / not
  // started; a missing result reads as not started.
  const resultLabelFor = (r: SpFolderResult | undefined): string => {
    switch (r) {
      case "done":
        return t("spRun.resultDone");
      case "skipped":
        return t("spRun.resultSkipped");
      case "failed":
        return t("spRun.resultFailed");
      case "stopped":
        return t("spRun.resultStopped");
      default:
        return t("spRun.resultNotStarted");
    }
  };

  // 结果标签的颜色：完成=成功色、失败=拒绝色、已停止=警告色，其余弱化。
  // Result label colour: done=success, failed=reject, stopped=warning, rest=tertiary.
  const resultColorFor = (r: SpFolderResult | undefined): string => {
    switch (r) {
      case "done":
        return "text-success";
      case "failed":
        return "text-reject";
      case "stopped":
        return "text-warning";
      default:
        return "text-text-tertiary";
    }
  };

  const pct =
    runState && runState.total > 0
      ? Math.min(100, Math.round((runState.done / runState.total) * 100))
      : 0;

  // 队列进度条：已完成文件夹的照片数加当前文件夹的 done，除以照片总数。
  // Queue progress bar: photos done in earlier folders plus the current
  // folder's done, over the photo total.
  const barPct = runState?.queue
    ? Math.round(overallProgress(runState.queue.doneBefore, runState.done, runState.queue.totalPhotos) * 100)
    : pct;

  const stageLabel = (stage: string | null) => {
    if (!stage) return "";
    const key = `spRun.stage.${stage}`;
    const tr = t(key);
    return tr === key ? stage : tr;
  };

  const isConfiguring = !isRunning && !outcome && !showQueueSummary;

  const title = isRunning
    ? t("spRun.runningTitle")
    : showQueueSummary
      ? summaryItems.some((it) => it.result === "failed") && !summaryItems.some((it) => it.result === "done")
        ? t("spRun.failedTitle")
        : summaryItems.some((it) => it.result === "stopped") && !summaryItems.some((it) => it.result === "done")
          ? t("spRun.pausedTitle")
          : t("spRun.doneTitle")
      : outcome
        ? outcome.status === "ok"
          ? t("spRun.doneTitle")
          : outcome.status === "paused"
            ? t("spRun.pausedTitle")
            : t("spRun.failedTitle")
        : multiMode
          ? t("spRun.queueSummaryTitle", { n: folders.length })
          : t("spRun.title");

  return (
    <DialogShell
      title={title}
      onClose={isRunning ? onMinimize : onClose}
      widthClass="max-w-lg"
    >
      <div className="flex flex-col gap-3">
        {!multiMode && (
          <div className="flex flex-col gap-1 rounded-md border border-border-color bg-bg-primary/60 px-3 py-2 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="text-text-tertiary">{t("spRun.folder")}</span>
              {photoCount !== null && (
                <span className="tabular text-text-secondary">
                  {t("grid.items", { count: photoCount })}
                </span>
              )}
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="min-w-0 flex-1 break-all font-mono text-text-primary">{activeDir}</span>
              {isConfiguring && (
                <Button
                  size="sm"
                  variant="secondary"
                  icon={FolderPlus}
                  className="shrink-0"
                  onClick={() => void handleAddFolders()}
                >
                  {t("spRun.addFolders")}
                </Button>
              )}
            </div>
            {isConfiguring && (
              <span className="text-text-tertiary">{t("spRun.multiFolderHint")}</span>
            )}
            {isConfiguring &&
              rejectLines.map((line, i) => (
                <span key={i} className="text-warning">
                  {line}
                </span>
              ))}
          </div>
        )}

        {/* Running state */}
        {isRunning && runState && (
          <div className="flex flex-col gap-2.5">
            <div className="flex items-center justify-between text-xs text-text-secondary">
              <span className="flex shrink-0 items-center gap-1.5 font-medium text-text-primary">
                <Sparkles size={ICON.sm} className="animate-pulse text-select" />
                {stageLabel(runState.stage) || t("spRun.stage.scan")}
              </span>
              {runState.queue ? (
                <span className="min-w-0 flex-1 truncate pl-2 text-right" title={runState.dir}>
                  {t("spRun.queueProgress", {
                    i: runState.queue.index + 1,
                    n: runState.queue.items.length,
                    name: baseName(runState.dir),
                  })}
                </span>
              ) : (
                <span className="tabular">
                  {runState.total > 0
                    ? `${runState.done.toLocaleString()} / ${runState.total.toLocaleString()} (${pct}%)`
                    : "…"}
                </span>
              )}
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-bg-primary">
              <div
                className="h-full rounded-full bg-select transition-[width] duration-150"
                style={{ width: `${barPct}%` }}
              />
            </div>
            {runState.current && (
              <div className="truncate font-mono text-xs text-text-tertiary" title={runState.current}>
                {runState.current}
              </div>
            )}
            {runState.warnings > 0 && (
              <div className="text-xs text-warning">
                {t("spRun.warningsCount", { count: runState.warnings })}
              </div>
            )}
            <SuperPickyRunLog lines={runState.log} />
            <div className="flex justify-end gap-2 pt-1">
              <Button variant="secondary" icon={Minimize2} onClick={onMinimize}>
                {t("spRun.minimize")}
              </Button>
              <Button variant="ghost" disabled={runState.cancelling} onClick={onCancel}>
                {runState.cancelling ? t("spRun.cancelling") : t("batches.cancel")}
              </Button>
            </div>
          </div>
        )}

        {/* Finished state */}
        {!isRunning && outcome && (
          <div className="flex flex-col gap-3">
            <div className="flex items-center gap-2 text-sm font-medium">
              {outcome.status === "ok" && (
                <>
                  <CheckCircle2 size={ICON.md} className="text-success" />
                  <span className="text-success">{t("spRun.statusOk")}</span>
                </>
              )}
              {outcome.status === "paused" && (
                <>
                  <PauseCircle size={ICON.md} className="text-warning" />
                  <span className="text-warning">{t("spRun.statusPaused")}</span>
                </>
              )}
              {outcome.status !== "ok" && outcome.status !== "paused" && (
                <>
                  <XCircle size={ICON.md} className="text-reject" />
                  <span className="text-reject">
                    {outcome.forceKilled ? t("spRun.statusForceKilled") : t("spRun.statusFailed")}
                  </span>
                </>
              )}
            </div>

            {outcome.summary && (
              <div className="grid grid-cols-4 gap-2 rounded-md border border-border-color bg-bg-primary/60 p-2.5 text-center text-xs">
                <div>
                  <div className="text-text-tertiary">{t("spRun.sumTotal")}</div>
                  <div className="tabular text-sm font-semibold text-text-primary">
                    {outcome.summary.total ?? "—"}
                  </div>
                </div>
                <div>
                  <div className="text-text-tertiary">{t("spRun.sumPicked")}</div>
                  <div className="tabular text-sm font-semibold text-success">
                    {outcome.summary.picked ?? "—"}
                  </div>
                </div>
                <div>
                  <div className="text-text-tertiary">{t("spRun.sumRejected")}</div>
                  <div className="tabular text-sm font-semibold text-text-secondary">
                    {outcome.summary.rejected ?? "—"}
                  </div>
                </div>
                <div>
                  <div className="text-text-tertiary">{t("spRun.sumFailed")}</div>
                  <div className="tabular text-sm font-semibold text-reject">
                    {outcome.summary.failed ?? 0}
                  </div>
                </div>
              </div>
            )}

            {outcome.summary && <SuperPickySummaryDetail summary={outcome.summary} />}

            {runState && runState.log.length > 0 && <SuperPickyRunLog lines={runState.log} />}

            {outcome.status !== "ok" && outcome.stderrTail && (
              <ErrorBanner copyText={outcome.stderrTail}>
                <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-all font-mono text-xs">
                  {outcome.stderrTail}
                </pre>
              </ErrorBanner>
            )}

            <div className="flex flex-wrap justify-end gap-2 pt-1">
              <Button variant="ghost" onClick={onClose}>
                {t("batches.close")}
              </Button>
              {outcome.status === "ok" && showExportReport && (
                <Button variant="secondary" onClick={() => onExport!("report", activeDir)}>
                  {t("spRun.exportReport")}
                </Button>
              )}
              {outcome.status === "ok" && showExportEbird && (
                <Button variant="secondary" onClick={() => onExport!("ebird", activeDir)}>
                  {t("spRun.exportEbird")}
                </Button>
              )}
              {(outcome.status === "ok" || outcome.status === "paused") && (
                <Button
                  variant="primary"
                  icon={Sparkles}
                  onClick={() => onViewResults(activeDir, runState?.organized ?? false)}
                >
                  {t("spRun.viewResults")}
                </Button>
              )}
            </div>
          </div>
        )}

        {/* 队列完成汇总：替代单目录完成面板。标题 + 每个文件夹一行（名字、结果标签、
            张数与 3/2/1/0 星、失败时的错误行）；「完成」的行有「查看结果」按钮；
            底部「关闭」与「再选一次」（列表回到 [dir] 并回到配置视图）。
            Queue finish summary: replaces the single-folder finish panel. Title +
            one row per folder (name, result label, count and 3/2/1/0 stars,
            error line when failed); "done" rows carry a View Results button;
            the bottom has Close and "Pick again" (list back to [dir], back to config). */}
        {showQueueSummary && (
          <div className="flex flex-col gap-3">
            <div className="text-sm font-medium text-text-primary">
              {t("spRun.queueSummaryTitle", { n: summaryItems.length })}
            </div>

            <div className="flex flex-col gap-1 rounded-md border border-border-color bg-bg-primary/40 p-2.5">
              {summaryItems.map((item) => {
                const summary = item.outcome?.summary ?? null;
                // 第二行的统计文本：张数（grid.items）+ 3/2/1/0 星；两者都没有则不显示。
                // Second-line stats text: the count (grid.items) plus the 3/2/1/0
                // star breakdown; omitted when neither is available.
                let stats: string | null = null;
                if (summary !== null) {
                  const parts: string[] = [];
                  if (summary.total != null) parts.push(t("grid.items", { count: summary.total }));
                  if (summary.stars) {
                    parts.push(
                      `★★★ ${summary.stars["3"] ?? 0} · ★★ ${summary.stars["2"] ?? 0} · ★ ${summary.stars["1"] ?? 0} · ${t("spRun.sumZeroStar")} ${summary.stars["0"] ?? 0}`,
                    );
                  }
                  if (parts.length > 0) stats = parts.join(" · ");
                }
                return (
                  <div key={item.dir} className="flex flex-col gap-1 rounded-md bg-bg-primary/60 px-2 py-1.5 text-xs">
                    <div className="flex items-center gap-2">
                      <span className="min-w-0 flex-1 truncate font-mono text-text-primary" title={item.dir}>
                        {baseName(item.dir)}
                      </span>
                      <span className={`shrink-0 ${resultColorFor(item.result)}`}>{resultLabelFor(item.result)}</span>
                      {item.result === "done" && (
                        <div className="flex shrink-0 flex-wrap items-center gap-1">
                          {showExportReport && (
                            <Button size="sm" variant="ghost" onClick={() => onExport!("report", item.dir)}>
                              {t("spRun.exportReport")}
                            </Button>
                          )}
                          {showExportEbird && (
                            <Button size="sm" variant="ghost" onClick={() => onExport!("ebird", item.dir)}>
                              {t("spRun.exportEbird")}
                            </Button>
                          )}
                          <Button size="sm" variant="ghost" onClick={() => onViewResults(item.dir, summaryOrganized)}>
                            {t("spRun.viewResults")}
                          </Button>
                        </div>
                      )}
                    </div>
                    {item.result === "failed" && item.error && (
                      <span className="truncate text-reject" title={item.error}>
                        {item.error}
                      </span>
                    )}
                    {stats !== null && <span className="text-text-secondary">{stats}</span>}
                  </div>
                );
              })}
            </div>

            <div className="text-xs text-text-tertiary">
              {t("spRun.sumElapsed")}: {summaryElapsed != null ? formatElapsed(summaryElapsed) : "—"}
            </div>

            <div className="flex justify-end gap-2 pt-1">
              <Button variant="ghost" onClick={onClose}>
                {t("batches.close")}
              </Button>
              <Button variant="primary" icon={Sparkles} onClick={handlePickAgain}>
                {t("spRun.pickAgain")}
              </Button>
            </div>
          </div>
        )}

        {/* Configure & Launch state */}
        {!isRunning && !outcome && !showQueueSummary && (
          <div className="flex flex-col gap-3">
            {probing ? (
              <div className="text-xs text-text-tertiary">{t("spRun.probing")}</div>
            ) : probeErr ? (
              <ErrorBanner message={probeErr} />
            ) : probe?.status === "notInstalled" ? (
              <div className="flex flex-col gap-2.5 rounded-md border border-border-color bg-bg-primary/60 p-3 text-xs">
                <div className="font-medium text-text-primary">{t("spRun.notInstalledTitle")}</div>
                <p className="m-0 text-text-secondary">{t("spRun.notInstalledBody")}</p>
                <div className="flex flex-wrap items-center gap-2 pt-0.5">
                  <Button size="sm" variant="ghost" icon={RefreshCw} onClick={runProbe}>
                    {t("spRun.retry")}
                  </Button>
                </div>
              </div>
            ) : probe?.status === "needsUpgrade" ? (
              <div className="flex flex-col gap-2.5 rounded-md border border-warning/40 bg-warning/10 p-3 text-xs">
                <div className="font-medium text-warning">{t("spRun.needsUpgradeTitle")}</div>
                <p className="m-0 text-text-secondary">{t("spRun.needsUpgradeBody")}</p>
                {probe.detail && (
                  <ErrorBanner compact copyText={probe.detail}>
                    <pre className="max-h-32 overflow-auto whitespace-pre-wrap break-all font-mono text-xs">
                      {probe.detail}
                    </pre>
                  </ErrorBanner>
                )}
                <div className="flex flex-wrap items-center gap-2 pt-0.5">
                  <Button size="sm" variant="ghost" icon={RefreshCw} onClick={runProbe}>
                    {t("spRun.retry")}
                  </Button>
                </div>
              </div>
            ) : probe?.status === "ready" ? (
              <div className="flex items-center justify-between text-xs text-text-secondary">
                <span className="flex items-center gap-1.5 text-success">
                  <CheckCircle2 size={ICON.sm} />
                  SuperPicky {probe.version} (API v{probe.api})
                </span>
                <button
                  type="button"
                  onClick={onOpenSettings}
                  className="text-text-tertiary hover:text-text-primary hover:underline"
                >
                  {t("spRun.openSettings")}
                </button>
              </div>
            ) : null}

            {launchError && <ErrorBanner compact message={launchError} />}
            {resetErr && <ErrorBanner compact message={resetErr} />}
            {resetDone && (
              <div className="flex items-center gap-1.5 rounded-md bg-success/15 px-3 py-2 text-xs text-success">
                <CheckCircle2 size={ICON.sm} />
                <span>{t("spRun.resetDone")}</span>
              </div>
            )}

            {/* 单目录才显示「已选过」卡片与重置按钮；多文件夹用列表里的状态标签与
                「已选过的也重新处理」开关代替。
                The "already processed" card with its reset buttons shows only for a
                single folder; in multi mode the row status labels and the
                "reprocess processed folders" switch take over. */}
            {!multiMode && hasReportDb && !resetDone && (
              <div className="flex flex-col gap-2 rounded-md border border-success/35 bg-success/10 p-2.5 text-xs">
                <div className="flex items-center gap-1.5 font-medium text-success">
                  <Bird size={ICON.sm} />
                  <span>{t("spRun.alreadyProcessedTitle")}</span>
                </div>
                <p className="m-0 text-text-secondary">{t("spRun.alreadyProcessedBody")}</p>
                {resetConfirm ? (
                  <div className="flex flex-col gap-2 rounded bg-bg-primary/60 p-2">
                    <span className="text-warning">
                      {resetConfirm === "resetAndRun"
                        ? t("spRun.confirmResetAndRun")
                        : t("spRun.confirmResetOnly")}
                    </span>
                    <div className="flex justify-end gap-1.5">
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={resetting}
                        onClick={() => setResetConfirm(null)}
                      >
                        {t("batches.cancel")}
                      </Button>
                      <Button
                        size="sm"
                        variant="primary"
                        icon={resetConfirm === "resetAndRun" ? Sparkles : RotateCcw}
                        disabled={resetting}
                        onClick={() => {
                          if (resetConfirm === "resetAndRun") {
                            setResetConfirm(null);
                            onStart(activeDir, {
                              organize,
                              autoIdentify,
                              flight: flight === "default" ? null : flight === "on",
                              resume: false,
                              resetFirst: true,
                            });
                          } else {
                            setResetting(true);
                            setResetErr(null);
                            void onReset(activeDir)
                              .then(() => {
                                setHasReportDb(false);
                                setHasCheckpoint(false);
                                setResume(false);
                                setResetConfirm(null);
                                setResetDone(true);
                              })
                              .catch((e) => setResetErr(errorText(e)))
                              .finally(() => setResetting(false));
                          }
                        }}
                      >
                        {resetting
                          ? t("spRun.resetting")
                          : resetConfirm === "resetAndRun"
                            ? t("spRun.resetAndRunBtn")
                            : t("spRun.resetOnlyBtn")}
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div className="flex flex-wrap items-center gap-2 pt-0.5">
                    <Button
                      size="sm"
                      variant="secondary"
                      icon={RotateCcw}
                      disabled={probe?.status !== "ready" || probing || blocked}
                      onClick={() => setResetConfirm("resetAndRun")}
                    >
                      {t("spRun.resetAndRunBtn")}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      icon={RotateCcw}
                      disabled={probe?.status !== "ready" || probing}
                      onClick={() => setResetConfirm("resetOnly")}
                    >
                      {t("spRun.resetOnlyBtn")}
                    </Button>
                  </div>
                )}
              </div>
            )}

            {/* 多文件夹列表：每行 = 名字（title 为完整路径）+ 状态标签 + 照片数 +
                移除按钮；被拒原因显示在列表下方；被挡的行显示引擎的 blocked.message。
                Multi-folder list: each row = name (title carries the full path) +
                status label + photo count + remove button; rejection reasons show
                below the list; blocked rows show the engine's blocked.message. */}
            {multiMode && (
              <div className="flex flex-col gap-1.5 rounded-md border border-border-color bg-bg-primary/40 p-2.5">
                {folders.map((d) => {
                  const p = planFor(d);
                  const err = planErrFor(d);
                  return (
                    <div key={d} className="flex flex-col gap-0.5 rounded-md bg-bg-primary/60 px-2 py-1.5">
                      <div className="flex items-center gap-2 text-xs">
                        <span className="min-w-0 flex-1 truncate font-mono text-text-primary" title={d}>
                          {baseName(d)}
                        </span>
                        <span className="shrink-0 text-text-tertiary">{stateLabelFor(d)}</span>
                        <span className="w-16 shrink-0 text-right tabular text-text-secondary">
                          {!planSupported || err !== null ? (
                            "—"
                          ) : p === null ? (
                            <Loader2 size={ICON.xs} className="inline animate-spin" />
                          ) : p.blocked ? (
                            "—"
                          ) : (
                            p.photos.total.toLocaleString()
                          )}
                        </span>
                        <button
                          type="button"
                          onClick={() => handleRemoveFolder(d)}
                          disabled={folders.length <= 1}
                          title={t("spRun.removeFolder")}
                          className="shrink-0 rounded p-0.5 text-text-tertiary transition-colors hover:text-reject disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:text-text-tertiary"
                        >
                          <X size={ICON.xs} />
                        </button>
                      </div>
                      {p?.blocked && (
                        <span className="flex items-start gap-1 pl-0.5 text-xs text-danger">
                          <AlertTriangle size={ICON.xs} className="mt-0.5 shrink-0" />
                          <span className="break-all">{p.blocked.message}</span>
                        </span>
                      )}
                      {err !== null && !p?.blocked && (
                        <span className="flex items-start gap-1 pl-0.5 text-xs text-danger">
                          <AlertTriangle size={ICON.xs} className="mt-0.5 shrink-0" />
                          <span className="break-all">{err}</span>
                        </span>
                      )}
                    </div>
                  );
                })}
                {rejectLines.map((line, i) => (
                  <span key={i} className="px-0.5 text-xs text-warning">
                    {line}
                  </span>
                ))}
                <div className="pt-0.5">
                  <Button size="sm" variant="ghost" icon={FolderPlus} onClick={() => void handleAddFolders()}>
                    {t("spRun.addFolders")}
                  </Button>
                </div>
              </div>
            )}

            <div className="flex flex-col gap-2.5 rounded-md border border-border-color bg-bg-primary/40 p-3">
              <div className="flex flex-col gap-1">
                <Switch
                  checked={organize}
                  onChange={setOrganize}
                  label={t("spRun.optOrganize")}
                />
                {organize && (
                  <span className="pl-9 text-xs text-warning">{t("spRun.optOrganizeWarn")}</span>
                )}
              </div>

              <Switch
                checked={autoIdentify}
                onChange={(v) => {
                  setAutoIdentify(v);
                  updateSettings({ superpickyAutoIdentify: v });
                }}
                label={t("spRun.optAutoIdentify")}
              />

              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="text-text-secondary">{t("spRun.optFlight")}</span>
                <SegmentedControl
                  className="w-60 shrink-0"
                  value={flight}
                  onChange={setFlight}
                  options={[
                    { id: "default", label: t("spRun.flightDefault") },
                    { id: "on", label: t("spRun.flightOn") },
                    { id: "off", label: t("spRun.flightOff") },
                  ]}
                />
              </div>

              {multiMode ? (
                <Switch
                  checked={reprocessAll}
                  onChange={setReprocessAll}
                  label={t("spRun.reprocessAll")}
                />
              ) : (
                hasCheckpoint && (
                  <Switch
                    checked={resume}
                    onChange={setResume}
                    label={t("spRun.optResume")}
                  />
                )
              )}
            </div>

            {multiMode ? (
              <>
                <div className="flex flex-col gap-1 rounded-md border border-border-color bg-bg-primary/40 p-3 text-xs">
                  <span className="font-medium text-text-primary">
                    {t("spRun.queueTotal", { n: folders.length, photos: totalPhotos.toLocaleString() })}
                  </span>
                  {anyMovesFiles && (
                    <span className="text-warning">{t("spRun.optOrganizeWarn")}</span>
                  )}
                </div>
                {planErr && <ErrorBanner compact message={planErr} />}
              </>
            ) : (
              <SuperPickyPlanCard
                plan={plan}
                loading={planLoading}
                error={planErr}
                onAddSubfolders={(subs) => addFolders(subs, activeDir)}
              />
            )}

            <p className="m-0 text-xs text-text-tertiary">{t("spRun.metadataNote")}</p>

            <div className="flex justify-end gap-2 pt-1">
              <Button variant="ghost" onClick={onClose}>
                {t("batches.cancel")}
              </Button>
              <Button
                variant="primary"
                icon={Sparkles}
                disabled={
                  probe?.status !== "ready" ||
                  probing ||
                  resetting ||
                  (multiMode ? anyBlocked || anyPlanErr || multiStatusPending || multiPlanPending : blocked)
                }
                onClick={
                  multiMode
                    ? handleStartQueue
                    : () =>
                        onStart(activeDir, {
                          organize,
                          autoIdentify,
                          flight: flight === "default" ? null : flight === "on",
                          resume: hasCheckpoint && resume,
                        })
                }
              >
                {multiMode ? t("spRun.start") : hasReportDb ? t("spRun.startIncremental") : t("spRun.start")}
              </Button>
            </div>
          </div>
        )}
      </div>
    </DialogShell>
  );
}
