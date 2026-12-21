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
  superpickyPlan,
  superpickyProbe,
  type ExportKind,
  type SuperPickyPlan,
  type SuperPickyProbeStatus,
  type SuperPickyRunOptions,
  type SuperPickyWorkerStatus,
} from "./api";
import appIcon from "./assets/app-icon.png";
import { QuotaBar } from "./QuotaBar";
import { valuesOf } from "./engineSettings";
import { spPlatform } from "./platform";
import { getSuperPickyConfig } from "./superpickyRunner";
import {
  folderAction,
  folderState,
  mergeFolders,
  overallProgress,
  type SpQueueItem,
  type SpSharedOptions,
} from "./spQueue";
import { formatElapsed } from "./spRunLog";
import type { SuperPickyRunState } from "./SuperPickyDialog";
import { DIALOG_WIDTH, DialogShell } from "./FileOpsDialogs";
import { Button, ErrorBanner, SegmentedControl, ICON } from "./ui";

export type HomeViewMode = "cull" | "browse";

interface QueueEntry {
  dir: string;
  plan: SuperPickyPlan | null;
  loading: boolean;
  error: string | null;
  /** When folder already has results: incremental vs full rerun. */
  mode: "incremental" | "rerun";
}

interface QuickParams {
  loaded: boolean;
  skillLevel: string;
  ratingAlgorithm: "v2" | "v1";
  flightCheck: boolean;
  burstCheck: boolean;
  birdidAuto: boolean;
  quota3: number;
  quota2: number;
  sharpness: number;
  aesthetics: number;
}

const DEFAULT_PARAMS: QuickParams = {
  loaded: false,
  skillLevel: "intermediate",
  ratingAlgorithm: "v2",
  flightCheck: true,
  burstCheck: true,
  birdidAuto: true,
  quota3: 15,
  quota2: 25,
  sharpness: 400,
  aesthetics: 5.0,
};

interface Props {
  /** Optional folder injected from toolbar/sidebar "Cull" action. */
  seedDir: string | null;
  /** Monotonic counter so re-triggering the same seedDir still adds/focuses it. */
  seedNonce: number;
  homeMode: HomeViewMode;
  onHomeModeChange: (mode: HomeViewMode) => void;
  runState: SuperPickyRunState | null;
  onStart: (dir: string, options: SuperPickyRunOptions) => void;
  onStartQueue: (items: SpQueueItem[], shared: SpSharedOptions) => void;
  onReset: (dir: string, clearSpeciesLocks?: boolean) => Promise<void>;
  onCancel: () => void;
  onOpenSettings: () => void;
  onViewResults: (dir: string, organized: boolean) => void;
  canExportReport: boolean;
  canExportEbird: boolean;
  onExport: (kind: ExportKind, dir: string) => void;
  workerStatus?: SuperPickyWorkerStatus | null;
  tipsBar?: React.ReactNode;
}

function baseName(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : path;
}

/**
 * 5.0 首页内联「选鸟工作台」：1:1 承接 4.x 主窗口的极简结构与双向配置同步
 * （品牌头 + 目录/多目录队列 + 选片参数三开关与星级配额条 + CONSOLE 日志框 +
 * 4px 进度条 + 格式状态条 + 重置 / 查看结果 / 开始选片），全局唯一入口、取代旧弹窗。
 *
 * Inline 4.x-faithful Culling Workbench for the 5.0 Home view (replaces the
 * modal SuperPickyDialog globally).
 */
export function SuperPickyWorkbench({
  seedDir,
  seedNonce,
  homeMode,
  onHomeModeChange,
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
}: Props) {
  const { t, i18n } = useTranslation();
  const [probe, setProbe] = useState<SuperPickyProbeStatus | null>(null);
  const [entries, setEntries] = useState<QueueEntry[]>([]);
  const [pathInput, setPathInput] = useState("");
  const [params, setParams] = useState<QuickParams>(DEFAULT_PARAMS);
  const [resetting, setResetting] = useState(false);
  const [resetConfirmDir, setResetConfirmDir] = useState<string | null>(null);
  const [clearLocksOnReset, setClearLocksOnReset] = useState(false);
  const [copiedLog, setCopiedLog] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const logEndRef = useRef<HTMLDivElement>(null);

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
    void superpickyConfigGet(cfg)
      .then((got) => {
        if (!live || !got) return;
        const vals = valuesOf(got);
        setParams({
          loaded: true,
          skillLevel: String(vals.skill_level ?? "intermediate"),
          ratingAlgorithm: vals.rating_algorithm === "v1" ? "v1" : "v2",
          flightCheck: Boolean(vals.flight_check ?? true),
          burstCheck: Boolean(vals.burst_check ?? true),
          birdidAuto: Boolean(vals.birdid_auto_identify ?? true),
          quota3: Number(vals.rating_quota3 ?? 15),
          quota2: Number(vals.rating_quota2 ?? 25),
          sharpness: Number(vals.rating_sharpness ?? 400),
          aesthetics: Number(vals.rating_aesthetics ?? 5.0),
        });
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [i18n.language]);

  const fetchPlanFor = useCallback(
    (dir: string) => {
      const cfg = getSuperPickyConfig(i18n.language);
      const opts: SuperPickyRunOptions = {
        organize: false,
        autoIdentify: params.birdidAuto,
        flight: params.flightCheck,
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
                    mode:
                      plan && (plan.resumeAvailable || (plan.processed && plan.processed.new > 0))
                        ? "incremental"
                        : "rerun",
                  }
                : e,
            ),
          );
        })
        .catch((err) => {
          setEntries((prev) =>
            prev.map((e) =>
              e.dir === dir ? { ...e, loading: false, error: String(err) } : e,
            ),
          );
        });
    },
    [i18n.language, params.birdidAuto, params.flightCheck],
  );

  const addDirs = useCallback(
    (rawDirs: string[], removeParent?: string) => {
      const cleaned = rawDirs.map((d) => d.trim()).filter(Boolean);
      if (cleaned.length === 0) return;
      setActionError(null);
      setEntries((prev) => {
        const { next: merged, accepted } = mergeFolders(
          prev.map((e) => e.dir),
          cleaned,
          spPlatform(),
          removeParent,
        );
        const existing = new Map(prev.map((e) => [e.dir, e]));
        const next: QueueEntry[] = merged.map((dir) => {
          const hit = existing.get(dir);
          if (hit) return hit;
          return { dir, plan: null, loading: true, error: null, mode: "incremental" };
        });
        for (const dir of accepted) fetchPlanFor(dir);
        return next;
      });
      if (cleaned.length === 1) setPathInput(cleaned[0]);
    },
    [fetchPlanFor],
  );

  // Seed directory when invoked from toolbar / folder-tree "Cull".
  useEffect(() => {
    if (!seedDir) return;
    addDirs([seedDir]);
  }, [seedDir, seedNonce, addDirs]);

  // Auto-scroll console log to bottom as lines arrive.
  useEffect(() => {
    logEndRef.current?.scrollIntoView({ block: "end" });
  }, [runState?.log.length]);

  // Refresh plan when a run finishes or is paused so "Resume" / "View results" updates immediately.
  const prevRunningRef = useRef(false);
  useEffect(() => {
    if (prevRunningRef.current && !running && runState?.dir) {
      fetchPlanFor(runState.dir);
    }
    prevRunningRef.current = running;
  }, [running, runState?.dir, fetchPlanFor]);

  const persistConfig = useCallback(
    async (pairs: [string, string][]) => {
      try {
        const cfg = getSuperPickyConfig(i18n.language);
        const res = await superpickyConfigSet(pairs, cfg);
        const vals: Record<string, unknown> = {
          ...(res.changed ?? {}),
          ...(res.clamped ?? {}),
          ...(res.linked ?? {}),
        };
        setParams((prev) => ({
          ...prev,
          skillLevel: vals.skill_level !== undefined ? String(vals.skill_level) : prev.skillLevel,
          ratingAlgorithm:
            vals.rating_algorithm !== undefined
              ? vals.rating_algorithm === "v1"
                ? "v1"
                : "v2"
              : prev.ratingAlgorithm,
          flightCheck:
            vals.flight_check !== undefined ? Boolean(vals.flight_check) : prev.flightCheck,
          burstCheck:
            vals.burst_check !== undefined ? Boolean(vals.burst_check) : prev.burstCheck,
          birdidAuto:
            vals.birdid_auto_identify !== undefined
              ? Boolean(vals.birdid_auto_identify)
              : prev.birdidAuto,
          quota3: vals.rating_quota3 !== undefined ? Number(vals.rating_quota3) : prev.quota3,
          quota2: vals.rating_quota2 !== undefined ? Number(vals.rating_quota2) : prev.quota2,
          sharpness:
            vals.rating_sharpness !== undefined ? Number(vals.rating_sharpness) : prev.sharpness,
          aesthetics:
            vals.rating_aesthetics !== undefined
              ? Number(vals.rating_aesthetics)
              : prev.aesthetics,
        }));
      } catch (e) {
        setActionError(String(e));
      }
    },
    [i18n.language],
  );

  const handleBrowse = async () => {
    const picked = await pickDirDialog({ directory: true, multiple: true });
    if (!picked) return;
    const dirs = Array.isArray(picked) ? picked : [picked];
    addDirs(dirs);
  };

  const handlePathSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (pathInput.trim()) addDirs([pathInput.trim()]);
  };

  const removeDir = (dir: string) => {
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
        return !e.plan.blocked;
      }),
    [entries],
  );

  const totalRunPhotos = useMemo(
    () =>
      runnableEntries.reduce((sum, e) => {
        if (!e.plan) return sum;
        if (e.plan.processed && e.mode === "incremental") return sum + e.plan.processed.new;
        return sum + e.plan.photos.total;
      }, 0),
    [runnableEntries],
  );

  const entryAction = (e: QueueEntry) => {
    const st = folderState({
      hasReportDb: Boolean(e.plan?.processed),
      hasCheckpoint: Boolean(e.plan?.resumeAvailable),
    });
    return folderAction(st, e.mode === "rerun");
  };

  const isResumable = useMemo(() => {
    if (running) return false;
    if (doneOutcome?.status === "paused") return true;
    return runnableEntries.some((e) => Boolean(e.plan?.resumeAvailable));
  }, [running, doneOutcome?.status, runnableEntries]);

  const handleStartClick = () => {
    if (running) {
      onCancel();
      return;
    }
    if (runnableEntries.length === 0) return;
    setActionError(null);
    const shared: SpSharedOptions = {
      autoIdentify: params.birdidAuto,
      organize: false,
      flight: params.flightCheck,
    };
    if (runnableEntries.length === 1) {
      const only = runnableEntries[0];
      const shouldResume =
        (doneOutcome?.status === "paused" && runState?.dir === only.dir) ||
        Boolean(only.plan?.resumeAvailable);
      const action = shouldResume ? "resume" : entryAction(only);
      onStart(only.dir, {
        autoIdentify: shared.autoIdentify,
        organize: shared.organize,
        flight: shared.flight,
        resume: action === "resume",
        resetFirst: action === "reprocess",
      });
      return;
    }
    const items: SpQueueItem[] = runnableEntries.map((e) => {
      const action = entryAction(e);
      const photos =
        action === "skip"
          ? 0
          : e.plan?.processed && e.mode === "incremental"
            ? e.plan.processed.new
            : (e.plan?.photos.total ?? 0);
      return { dir: e.dir, action, photos };
    });
    onStartQueue(items, shared);
  };

  const handleCopyLog = () => {
    const text =
      runState && runState.log.length > 0
        ? runState.log.map((l) => l.message).join("\n")
        : `${t("workbench.consoleWelcome")}\n${t("workbench.consoleReadyTip")}`;
    void navigator.clipboard.writeText(text).then(() => {
      setCopiedLog(true);
      window.setTimeout(() => setCopiedLog(false), 1500);
    });
  };

  const handleResetClick = () => {
    if (running || resetting) return;
    const processed = entries.find((e) => Boolean(e.plan?.processed));
    if (!processed) {
      setEntries([]);
      setPathInput("");
      return;
    }
    setClearLocksOnReset(false);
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
      await onReset(targetDir, shouldClearLocks);
      fetchPlanFor(targetDir);
    } catch (e) {
      setActionError(String(e));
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
      ? `${runState.current || runState.stage || t("workbench.running")} (${runState.done}/${runState.total})`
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

  const engineMissing = probe && probe.status !== "ready";

  return (
    <div className="flex h-full flex-col overflow-hidden px-6 py-4">
      <div
        data-tour="workbench-main"
        className="mx-auto flex h-full w-full max-w-3xl min-h-0 flex-col gap-3"
      >
        {/* 1. Brand Header (4.x parity + startup mode switch) */}
        <header className="flex shrink-0 flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <img
              src={appIcon}
              alt={t("app.name")}
              className="h-11 w-11 shrink-0 rounded-lg object-contain"
            />
            <div>
              <div className="flex items-baseline gap-2">
                <span className="text-lg font-bold tracking-tight text-text-primary">
                  {t("app.brandTitle")}
                </span>
                <span className="text-2xs text-text-tertiary">{t("app.byline")}</span>
              </div>
              <div className="text-xs text-text-secondary">{t("workbench.subtitle")}</div>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onOpenSettings}
              title={t("workbench.skillChipTip")}
              className="rounded-md border border-accent/30 bg-accent/15 px-2.5 py-1 text-2xs font-medium text-accent transition-colors hover:bg-accent/25"
            >
              {skillLabel}
            </button>
            <div data-tour="mode-toggle">
              <SegmentedControl
                value={homeMode}
                onChange={onHomeModeChange}
                options={[
                  { id: "cull", label: t("workbench.modeCull") },
                  { id: "browse", label: t("workbench.modeBrowse") },
                ]}
              />
            </div>
          </div>
        </header>

        {engineMissing && (
          <ErrorBanner
            compact
            message={
              probe.status === "notInstalled"
                ? t("spRun.notInstalledBody")
                : t("spRun.needsUpgradeBody")
            }
          />
        )}

        {/* 2. Directory Bar + Multi-folder Queue */}
        <section className="flex shrink-0 flex-col gap-2">
          <form onSubmit={handlePathSubmit} className="flex items-center gap-2">
            <input
              type="text"
              value={pathInput}
              disabled={running}
              onChange={(e) => setPathInput(e.target.value)}
              placeholder={t("workbench.dirPlaceholder")}
              className="h-9 flex-1 rounded-md border border-border-color bg-card-active px-3 text-sm text-text-primary placeholder:text-text-tertiary focus:border-accent focus:outline-none disabled:opacity-50"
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
                      "flex flex-wrap items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs",
                      blocked
                        ? "border-warning/40 bg-warning/10 text-warning"
                        : "border-border-color bg-surface text-text-primary",
                    )}
                    title={e.dir}
                  >
                    <span className="max-w-52 truncate font-medium">{baseName(e.dir)}</span>
                    {e.loading ? (
                      <Loader2 size={ICON.xs} className="animate-spin text-text-tertiary" />
                    ) : e.error ? (
                      <span className="text-danger">{t("workbench.planError")}</span>
                    ) : blocked ? (
                      <>
                        <AlertTriangle size={ICON.xs} />
                        {subs.length > 0 && (
                          <button
                            type="button"
                            onClick={() => handleReplaceWithSubfolders(e.dir, subs)}
                            className="rounded bg-accent px-1.5 py-0.5 text-2xs font-semibold text-button-text hover:opacity-90"
                          >
                            {t("workbench.addSubfolders", { count: subs.length })}
                          </button>
                        )}
                      </>
                    ) : e.plan?.processed ? (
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
                        title={t("workbench.toggleModeTip")}
                      >
                        {e.mode === "incremental" && (e.plan.resumeAvailable || e.plan.processed.new > 0)
                          ? t("workbench.badgeIncremental", { count: e.plan.processed.new })
                          : t("workbench.badgeRerun", { count: e.plan.photos.total })}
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
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* 3. Parameters Card (4.x exact parity: 3 toggles + QuotaBar / v1 sliders) */}
        <section className="shrink-0 rounded-lg border border-border-color bg-surface px-4 py-3">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold text-text-primary">
              {t("workbench.paramsTitle")}
            </span>
            <div className="flex flex-wrap items-center gap-4 text-xs text-text-secondary">
              <label className="flex cursor-pointer items-center gap-1.5 select-none">
                <input
                  type="checkbox"
                  disabled={running}
                  checked={params.flightCheck}
                  onChange={(e) => {
                    const v = e.target.checked;
                    setParams((p) => ({ ...p, flightCheck: v }));
                    void persistConfig([["flight_check", JSON.stringify(v)]]);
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
                    void persistConfig([["burst_check", JSON.stringify(v)]]);
                  }}
                  className="h-3.5 w-3.5 accent-accent"
                />
                <span>{t("workbench.optBurst")}</span>
              </label>
              <label className="flex cursor-pointer items-center gap-1.5 select-none">
                <input
                  type="checkbox"
                  disabled={running}
                  checked={params.birdidAuto}
                  onChange={(e) => {
                    const v = e.target.checked;
                    setParams((p) => ({ ...p, birdidAuto: v }));
                    void persistConfig([["birdid_auto_identify", JSON.stringify(v)]]);
                  }}
                  className="h-3.5 w-3.5 accent-accent"
                />
                <span>{t("workbench.optBirdId")}</span>
              </label>
            </div>
          </div>

          {params.ratingAlgorithm === "v2" ? (
            <div className="flex items-start gap-3">
              <span className="mt-1 w-16 shrink-0 text-xs text-text-secondary">
                {t("workbench.quotaLabel")}
              </span>
              <QuotaBar
                q3={params.quota3}
                q2={params.quota2}
                disabled={running}
                onChange={(q3, q2) => setParams((p) => ({ ...p, quota3: q3, quota2: q2 }))}
                onCommit={(q3, q2) =>
                  void persistConfig([
                    ["rating_quota3", String(q3)],
                    ["rating_quota2", String(q2)],
                  ])
                }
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
                  onChange={(e) => setParams((p) => ({ ...p, sharpness: Number(e.target.value) }))}
                  onMouseUp={() =>
                    void persistConfig([["rating_sharpness", String(params.sharpness)]])
                  }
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
                  onChange={(e) =>
                    setParams((p) => ({ ...p, aesthetics: Number(e.target.value) / 10 }))
                  }
                  onMouseUp={() =>
                    void persistConfig([["rating_aesthetics", params.aesthetics.toFixed(1)]])
                  }
                  className="flex-1 accent-accent"
                />
                <span className="w-10 text-right font-mono text-text-primary tabular">
                  {params.aesthetics.toFixed(1)}
                </span>
              </div>
            </div>
          )}
        </section>

        {/* 4. Always-visible CONSOLE log box (scrolls internally, never pushes footer off-screen) */}
        <section className="flex min-h-0 flex-1 flex-col gap-1.5">
          <div className="flex shrink-0 items-center justify-between text-2xs">
            <span className="font-semibold tracking-wider text-text-tertiary">CONSOLE</span>
            <div className="flex items-center gap-3 text-text-tertiary">
              <button
                type="button"
                onClick={handleCopyLog}
                className="flex items-center gap-1 rounded px-1.5 py-0.5 text-2xs text-text-tertiary transition-colors hover:bg-bg-tertiary hover:text-text-primary"
              >
                {copiedLog ? <Check size={ICON.xs} className="text-accent" /> : <Copy size={ICON.xs} />}
                <span>{copiedLog ? t("workbench.copiedLog") : t("workbench.copyLog")}</span>
              </button>
              <span className="flex items-center gap-1.5">
                <span
                  className={clsx(
                    "h-1.5 w-1.5 rounded-full",
                    running
                      ? "animate-pulse bg-accent"
                      : doneOutcome?.status === "failed"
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
                        : t("workbench.statusReady")}
                </span>
              </span>
            </div>
          </div>
          <div className="min-h-0 flex-1 cursor-text select-text overflow-y-auto rounded-lg border border-border-color bg-bg-primary p-3 font-mono text-xs leading-relaxed text-text-secondary">
            {runState && runState.log.length > 0 ? (
              runState.log.map((line, idx) => (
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
                <div className="text-text-tertiary">{t("workbench.consoleReadyTip")}</div>
              </>
            )}
            <div ref={logEndRef} />
          </div>
        </section>

        {/* 5. Pinned Progress bar (always visible, shows subtle pulse during scan) */}
        <section className="flex shrink-0 flex-col gap-1">
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-bg-tertiary">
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

        {/* 6. Status Banner / Error */}
        {actionError || runState?.launchError ? (
          <div className="shrink-0">
            <ErrorBanner compact message={actionError ?? runState?.launchError ?? ""} />
          </div>
        ) : (
          <div className="flex h-7 shrink-0 items-center justify-between gap-2 rounded-md border border-border-color bg-surface px-3 text-2xs text-text-tertiary">
            <span className="truncate">{t("workbench.formatBanner")}</span>
            {workerStatus && workerStatus.phase !== "stopped" && (
              <span className="flex shrink-0 items-center gap-1.5 text-2xs">
                {workerStatus.phase === "warming" ? (
                  <>
                    <Loader2 size={ICON.xs} className="animate-spin text-accent" />
                    <span className="text-text-secondary">{t("workbench.workerWarming")}</span>
                  </>
                ) : (
                  <>
                    <span className="h-1.5 w-1.5 rounded-full bg-success" />
                    <span className="text-text-tertiary">{t("workbench.workerReady")}</span>
                  </>
                )}
              </span>
            )}
          </div>
        )}

        {/* 7. Bottom Control Buttons (always pinned, exact 4.x Start / Stop / Resume / Reset / View Results) */}
        <footer className="flex shrink-0 flex-wrap items-center gap-2 pt-0.5">
          <Button
            variant="ghost"
            icon={RotateCcw}
            disabled={running || resetting || entries.length === 0}
            onClick={() => void handleResetClick()}
          >
            {entries.some((e) => Boolean(e.plan?.processed))
              ? t("workbench.resetProcessed")
              : t("workbench.clearList")}
          </Button>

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
              variant="secondary"
              icon={ArrowRight}
              onClick={() => onViewResults(viewResultDir, Boolean(runState?.organized))}
            >
              {t("workbench.viewResults")}
            </Button>
          )}

          <Button
            variant={running ? "secondary" : "primary"}
            className={running ? "border-danger/50 text-danger hover:bg-danger/15" : undefined}
            icon={running ? Square : Play}
            disabled={(!running && (runnableEntries.length === 0 || Boolean(engineMissing))) || Boolean(runState?.cancelling)}
            onClick={handleStartClick}
          >
            {running
              ? runState?.cancelling
                ? t("spRun.cancelling")
                : t("workbench.stopBtn")
              : isResumable
                ? t("workbench.resumeBtn")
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

      {resetConfirmDir && (
        <DialogShell
          title={t("spRun.resetOnlyBtn")}
          onClose={() => setResetConfirmDir(null)}
          widthClass={DIALOG_WIDTH.confirm}
        >
          <div className="space-y-4 text-sm text-text-secondary">
            <p className="m-0 leading-relaxed">{t("spRun.confirmResetOnly")}</p>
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
            <div className="flex justify-end gap-2 pt-1">
              <Button variant="ghost" onClick={() => setResetConfirmDir(null)}>
                {t("common.cancel")}
              </Button>
              <Button variant="primary" onClick={() => void confirmReset()}>
                {t("spRun.resetOnlyBtn")}
              </Button>
            </div>
          </div>
        </DialogShell>
      )}
    </div>
  );
}
