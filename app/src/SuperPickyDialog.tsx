import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Bird, CheckCircle2, Download, Minimize2, PauseCircle, RefreshCw, RotateCcw, Settings2, Sparkles, XCircle } from "lucide-react";
import {
  folderFileCount,
  superpickyFolderStatus,
  superpickyOpenDownload,
  superpickyPlan,
  superpickyProbe,
  superpickyWritebackForget,
  type SuperPickyEvent,
  type SuperPickyPlan,
  type SuperPickyProbeStatus,
  type SuperPickyRunOptions,
  type SuperPickyRunOutcome,
} from "./api";
import { DialogShell } from "./FileOpsDialogs";
import { updateSettings, useSettings } from "./settings";
import { getSuperPickyConfig } from "./superpickyRunner";
import { appendLog, logLevel, type SpLogLine } from "./spRunLog";
import { SuperPickyPlanCard, SuperPickyRunLog, SuperPickySummaryDetail } from "./SuperPickyRunPanels";
import { Button, ErrorBanner, SegmentedControl, Switch, ICON } from "./ui";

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
  outcome: SuperPickyRunOutcome | null;
  launchError: string | null;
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

interface Props {
  dir: string;
  knownPhotoCount?: number | null;
  runState: SuperPickyRunState | null;
  onStart: (dir: string, options: SuperPickyRunOptions) => void;
  onReset: (dir: string) => Promise<void>;
  onCancel: () => void;
  onMinimize: () => void;
  onClose: () => void;
  onOpenSettings: () => void;
  onViewResults: (dir: string, organized: boolean) => void;
}

type FlightChoice = "default" | "on" | "off";

export function SuperPickyDialog({
  dir,
  knownPhotoCount,
  runState,
  onStart,
  onReset,
  onCancel,
  onMinimize,
  onClose,
  onOpenSettings,
  onViewResults,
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

  const isActiveForDir = runState !== null && runState.dir === dir;
  const isRunning = isActiveForDir && runState.running;
  const outcome = isActiveForDir ? runState.outcome : null;
  const launchError = isActiveForDir ? runState.launchError : null;

  const runProbe = () => {
    setProbing(true);
    setProbeErr(null);
    void superpickyWritebackForget();
    void superpickyProbe(getSuperPickyConfig(settings))
      .then((res) => {
        setProbe(res);
        setProbeErr(null);
      })
      .catch((e) => {
        setProbe(null);
        setProbeErr(String(e));
      })
      .finally(() => setProbing(false));
  };

  useEffect(() => {
    if (isRunning || outcome) return;
    setResetConfirm(null);
    setResetErr(null);
    setResetDone(false);
    runProbe();
    void superpickyFolderStatus(dir)
      .then((st) => {
        setHasReportDb(st.hasReportDb);
        setHasCheckpoint(st.hasCheckpoint);
        setResume(st.hasCheckpoint);
      })
      .catch(() => {
        setHasReportDb(false);
        setHasCheckpoint(false);
      });
    if (knownPhotoCount !== undefined && knownPhotoCount !== null) {
      setPhotoCount(knownPhotoCount);
    } else {
      void folderFileCount(dir)
        .then((n) => setPhotoCount(n))
        .catch(() => setPhotoCount(null));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dir, settings.superpickyProgram, settings.superpickyPrefixArgs]);

  // Re-ask the engine for its summary whenever an option that changes it changes
  // (debounced; a stale answer from an earlier request is dropped).
  useEffect(() => {
    if (isRunning || outcome || probe?.status !== "ready" || !probe.capabilities.includes("plan")) {
      setPlan(null);
      setPlanLoading(false);
      setPlanErr(null);
      return;
    }
    let stale = false;
    setPlanLoading(true);
    const timer = window.setTimeout(() => {
      const options = { organize, autoIdentify, flight: flight === "default" ? null : flight === "on", resume: false };
      void superpickyPlan(dir, options, getSuperPickyConfig(settings, i18n.language))
        .then((p) => {
          if (stale) return;
          setPlan(p);
          setPlanErr(null);
        })
        .catch((e) => {
          if (stale) return;
          setPlan(null);
          setPlanErr(String(e));
        })
        .finally(() => {
          if (!stale) setPlanLoading(false);
        });
    }, 250);
    return () => {
      stale = true;
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dir, organize, autoIdentify, flight, probe, isRunning, outcome, resetDone, i18n.language]);

  const blocked = plan?.blocked != null;

  const pct =
    runState && runState.total > 0
      ? Math.min(100, Math.round((runState.done / runState.total) * 100))
      : 0;

  const stageLabel = (stage: string | null) => {
    if (!stage) return "";
    const key = `spRun.stage.${stage}`;
    const tr = t(key);
    return tr === key ? stage : tr;
  };

  const title = isRunning
    ? t("spRun.runningTitle")
    : outcome
      ? outcome.status === "ok"
        ? t("spRun.doneTitle")
        : outcome.status === "paused"
          ? t("spRun.pausedTitle")
          : t("spRun.failedTitle")
      : t("spRun.title");

  return (
    <DialogShell
      title={title}
      onClose={isRunning ? onMinimize : onClose}
      widthClass="max-w-lg"
    >
      <div className="flex flex-col gap-3">
        <div className="flex flex-col gap-1 rounded-md border border-border-color bg-bg-primary/60 px-3 py-2 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="text-text-tertiary">{t("spRun.folder")}</span>
            {photoCount !== null && (
              <span className="tabular text-text-secondary">
                {t("grid.items", { count: photoCount })}
              </span>
            )}
          </div>
          <span className="break-all font-mono text-text-primary">{dir}</span>
        </div>

        {/* Running state */}
        {isRunning && runState && (
          <div className="flex flex-col gap-2.5">
            <div className="flex items-center justify-between text-xs text-text-secondary">
              <span className="flex items-center gap-1.5 font-medium text-text-primary">
                <Sparkles size={ICON.sm} className="animate-pulse text-select" />
                {stageLabel(runState.stage) || t("spRun.stage.scan")}
              </span>
              <span className="tabular">
                {runState.total > 0
                  ? `${runState.done.toLocaleString()} / ${runState.total.toLocaleString()} (${pct}%)`
                  : "…"}
              </span>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-bg-primary">
              <div
                className="h-full rounded-full bg-select transition-[width] duration-150"
                style={{ width: `${pct}%` }}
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

            <div className="flex justify-end gap-2 pt-1">
              <Button variant="ghost" onClick={onClose}>
                {t("batches.close")}
              </Button>
              {(outcome.status === "ok" || outcome.status === "paused") && (
                <Button
                  variant="primary"
                  icon={Sparkles}
                  onClick={() => onViewResults(dir, runState?.organized ?? false)}
                >
                  {t("spRun.viewResults")}
                </Button>
              )}
            </div>
          </div>
        )}

        {/* Configure & Launch state */}
        {!isRunning && !outcome && (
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
                  <Button size="sm" variant="primary" icon={Download} onClick={() => void superpickyOpenDownload()}>
                    {t("spRun.downloadBtn")}
                  </Button>
                  <Button size="sm" variant="secondary" icon={Settings2} onClick={onOpenSettings}>
                    {t("spRun.specifyPath")}
                  </Button>
                  <Button size="sm" variant="ghost" icon={RefreshCw} onClick={runProbe}>
                    {t("spRun.retry")}
                  </Button>
                </div>
              </div>
            ) : probe?.status === "needsUpgrade" ? (
              <div className="flex flex-col gap-2.5 rounded-md border border-warning/40 bg-warning/10 p-3 text-xs">
                <div className="font-medium text-warning">{t("spRun.needsUpgradeTitle")}</div>
                <p className="m-0 text-text-secondary">{t("spRun.needsUpgradeBody")}</p>
                <div className="flex flex-wrap items-center gap-2 pt-0.5">
                  <Button size="sm" variant="primary" icon={Download} onClick={() => void superpickyOpenDownload()}>
                    {t("spRun.downloadUpdateBtn")}
                  </Button>
                  <Button size="sm" variant="secondary" icon={Settings2} onClick={onOpenSettings}>
                    {t("spRun.specifyPath")}
                  </Button>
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

            {hasReportDb && !resetDone && (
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
                            onStart(dir, {
                              organize,
                              autoIdentify,
                              flight: flight === "default" ? null : flight === "on",
                              resume: false,
                              resetFirst: true,
                            });
                          } else {
                            setResetting(true);
                            setResetErr(null);
                            void onReset(dir)
                              .then(() => {
                                setHasReportDb(false);
                                setHasCheckpoint(false);
                                setResume(false);
                                setResetConfirm(null);
                                setResetDone(true);
                              })
                              .catch((e) => setResetErr(String(e)))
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

              {hasCheckpoint && (
                <Switch
                  checked={resume}
                  onChange={setResume}
                  label={t("spRun.optResume")}
                />
              )}
            </div>

            <SuperPickyPlanCard plan={plan} loading={planLoading} error={planErr} />

            <p className="m-0 text-xs text-text-tertiary">{t("spRun.metadataNote")}</p>

            <div className="flex justify-end gap-2 pt-1">
              <Button variant="ghost" onClick={onClose}>
                {t("batches.cancel")}
              </Button>
              <Button
                variant="primary"
                icon={Sparkles}
                disabled={probe?.status !== "ready" || probing || resetting || blocked}
                onClick={() =>
                  onStart(dir, {
                    organize,
                    autoIdentify,
                    flight: flight === "default" ? null : flight === "on",
                    resume: hasCheckpoint && resume,
                  })
                }
              >
                {hasReportDb ? t("spRun.startIncremental") : t("spRun.start")}
              </Button>
            </div>
          </div>
        )}
      </div>
    </DialogShell>
  );
}
