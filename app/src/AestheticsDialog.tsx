import { errorText } from "./errorText";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle, CheckCircle2, Minimize2, RefreshCw, Sparkles, XCircle } from "lucide-react";
import {
  aestheticsProbe,
  type AestheticsEvent,
  type AestheticsProbeResult,
  type AestheticsRunOptions,
  type AestheticsRunOutcome,
} from "./api";
import { DIALOG_WIDTH, DialogShell } from "./FileOpsDialogs";
import { updateSettings, useSettings } from "./settings";
import { Button, ErrorBanner, Switch, ICON } from "./ui";

export interface AestheticsRunState {
  dir: string;
  running: boolean;
  minimized: boolean;
  dialogOpen: boolean;
  cancelling: boolean;
  done: number;
  total: number;
  skipped: number;
  failed: number;
  current: string;
  etaSeconds: number;
  stage: string;
  outcome: AestheticsRunOutcome | null;
  launchError: string | null;
}

export function applyAestheticsEvent(prev: AestheticsRunState, ev: AestheticsEvent): AestheticsRunState {
  switch (ev.event) {
    case "start":
      return { ...prev, total: ev.total, skipped: ev.skipped, done: 0, stage: "scoring" };
    case "stage":
      return { ...prev, stage: ev.stage };
    case "progress":
      return {
        ...prev,
        done: ev.done,
        total: ev.total || prev.total,
        skipped: ev.skipped,
        failed: ev.failed,
        current: ev.current_file || prev.current,
        etaSeconds: ev.eta_seconds,
      };
    case "error":
      return { ...prev, failed: prev.failed + 1 };
    case "done":
      return {
        ...prev,
        done: ev.status === "ok" && prev.total > 0 ? prev.total : prev.done,
        skipped: ev.skipped,
        failed: ev.failed,
      };
    case "item_done":
      return prev;
  }
}

function formatDuration(seconds: number): string {
  if (seconds < 60) return `${Math.max(1, Math.round(seconds))}s`;
  const mins = Math.floor(seconds / 60);
  const secs = Math.round(seconds % 60);
  return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
}

interface Props {
  dir: string;
  defaultRecursive: boolean;
  runState: AestheticsRunState | null;
  onStart: (dir: string, options: AestheticsRunOptions) => void;
  onCancel: () => void;
  onMinimize: () => void;
  onClose: () => void;
}

export function AestheticsDialog({
  dir,
  defaultRecursive,
  runState,
  onStart,
  onCancel,
  onMinimize,
  onClose,
}: Props) {
  const { t } = useTranslation();
  const settings = useSettings();
  const [recursive, setRecursive] = useState(defaultRecursive);
  const [force, setForce] = useState(false);
  const [confirmUnloadOther, setConfirmUnloadOther] = useState(settings.aestheticsAutoUnloadOther);
  const [rememberAutoUnload, setRememberAutoUnload] = useState(settings.aestheticsAutoUnloadOther);

  const [probe, setProbe] = useState<AestheticsProbeResult | null>(null);
  const [probeErr, setProbeErr] = useState<string | null>(null);
  const [probing, setProbing] = useState(false);

  const isActiveForDir = runState !== null && runState.dir === dir;
  const isRunning = isActiveForDir && runState.running;
  const outcome = isActiveForDir ? runState.outcome : null;
  const launchError = isActiveForDir ? runState.launchError : null;

  const runProbe = (rec = recursive) => {
    setProbing(true);
    setProbeErr(null);
    void aestheticsProbe(dir, rec, {
      baseUrl: settings.omlxBaseUrl,
      modelId: settings.aestheticsModelId,
    })
      .then((res) => setProbe(res))
      .catch((e) => setProbeErr(errorText(e)))
      .finally(() => setProbing(false));
  };

  useEffect(() => {
    if (!isRunning && !outcome) {
      runProbe(recursive);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dir, recursive, settings.omlxBaseUrl, settings.aestheticsModelId]);

  const folderName = dir.split(/[\\/]/).filter(Boolean).pop() ?? dir;
  const effectivePending = probe ? (force ? probe.totalImages : probe.pendingCount) : 0;
  const effectiveCached = probe ? (force ? 0 : probe.alreadyScored) : 0;
  const effectiveEta = probe ? Math.round((effectivePending * 23) / 10) : 0;
  const hasOtherLoaded = (probe?.otherLoadedModels.length ?? 0) > 0;
  const canStart =
    !!probe?.ok &&
    probe.modelAvailable &&
    !probing &&
    probe.totalImages > 0 &&
    (!hasOtherLoaded || confirmUnloadOther);

  const handleStart = () => {
    if (rememberAutoUnload !== settings.aestheticsAutoUnloadOther) {
      updateSettings({ aestheticsAutoUnloadOther: rememberAutoUnload });
    }
    onStart(dir, {
      recursive,
      force,
      unloadOtherModels: hasOtherLoaded ? confirmUnloadOther : true,
    });
  };

  const title = isRunning
    ? t("aesthetics.runningTitle")
    : outcome
      ? outcome.status === "ok"
        ? t("aesthetics.doneTitle")
        : outcome.status === "cancelled"
          ? t("aesthetics.cancelledTitle")
          : outcome.status === "partial"
            ? t("aesthetics.partialTitle")
            : t("aesthetics.failedTitle")
      : t("aesthetics.dialogTitle");

  return (
    <DialogShell
      title={title}
      onClose={isRunning ? onMinimize : onClose}
      widthClass={DIALOG_WIDTH.form}
    >
      <div className="flex flex-col gap-3">
        <div className="rounded bg-bg-primary/60 px-2.5 py-2 text-xs">
          <div className="text-text-tertiary">{t("aesthetics.folder")}</div>
          <div className="mt-0.5 truncate font-medium text-text-primary" title={dir}>
            {folderName}
          </div>
          <div className="truncate text-xs text-text-tertiary">{dir}</div>
        </div>

        {launchError && <ErrorBanner message={launchError} />}

        {isRunning && runState && (
          <div className="flex flex-col gap-2.5 text-xs">
            <div className="flex items-center justify-between text-text-secondary">
              <span>{t(`aesthetics.stage.${runState.stage}`, { defaultValue: runState.stage })}</span>
              {runState.total > 0 && (
                <span className="tabular font-medium text-text-primary">
                  {runState.done} / {runState.total}
                  {runState.etaSeconds > 0 ? ` · ${formatDuration(runState.etaSeconds)}` : ""}
                </span>
              )}
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-bg-primary">
              <div
                className="h-full bg-warning transition-all duration-150"
                style={{
                  width:
                    runState.total > 0
                      ? `${Math.min(100, Math.round((runState.done / runState.total) * 100))}%`
                      : "15%",
                }}
              />
            </div>
            {runState.current && (
              <div className="truncate text-xs text-text-tertiary" title={runState.current}>
                {runState.current}
              </div>
            )}
          </div>
        )}

        {outcome && (
          <div className="flex flex-col gap-2 text-xs">
            <div className="flex items-center gap-2 text-sm font-medium text-text-primary">
              {outcome.status === "ok" ? (
                <CheckCircle2 size={ICON.md} className="text-success" />
              ) : (
                <XCircle size={ICON.md} className={outcome.status === "partial" || outcome.status === "cancelled" ? "text-warning" : "text-reject"} />
              )}
              <span>
                {t("aesthetics.summary", {
                  scored: outcome.scored,
                  skipped: outcome.skipped,
                  failed: outcome.failed,
                })}
              </span>
            </div>
            {outcome.error && <ErrorBanner message={outcome.error} />}
            {outcome.unloaded && (
              <div className="text-xs text-text-secondary">{t("aesthetics.unloadedOk")}</div>
            )}
          </div>
        )}

        {!isRunning && !outcome && !launchError && (
          <>
            {probing ? (
              <div className="flex items-center gap-2 text-xs text-text-secondary">
                <RefreshCw size={ICON.sm} className="animate-spin" />
                <span>{t("aesthetics.probing")}</span>
              </div>
            ) : probeErr ? (
              <ErrorBanner message={probeErr} />
            ) : probe && !probe.ok ? (
              <div className="flex flex-col gap-2 rounded border border-reject/40 bg-reject/10 p-2.5 text-xs text-reject">
                <div>{t("aesthetics.omlxOffline")}</div>
                {probe.error && <div className="break-all font-mono text-xs opacity-80">{probe.error}</div>}
                <div>
                  <Button size="sm" variant="secondary" icon={RefreshCw} onClick={() => runProbe()}>
                    {t("aesthetics.retry")}
                  </Button>
                </div>
              </div>
            ) : probe && !probe.modelAvailable ? (
              <div className="flex flex-col gap-2 rounded border border-warning/40 bg-warning/10 p-2.5 text-xs text-warning">
                <div>{t("aesthetics.modelMissing", { model: settings.aestheticsModelId })}</div>
                <div>
                  <Button size="sm" variant="secondary" icon={RefreshCw} onClick={() => runProbe()}>
                    {t("aesthetics.retry")}
                  </Button>
                </div>
              </div>
            ) : null}

            {probe && (
              <div className="rounded bg-bg-primary/50 px-2.5 py-2 text-xs text-text-secondary">
                <div>
                  {t("aesthetics.countsSummary", {
                    pending: effectivePending,
                    cached: effectiveCached,
                    total: probe.totalImages,
                    folders: probe.folderCount,
                  })}
                </div>
                {effectivePending > 0 ? (
                  <div className="mt-1 text-xs text-warning">
                    {t("aesthetics.etaEstimate", { time: formatDuration(effectiveEta) })}
                  </div>
                ) : probe.totalImages > 0 ? (
                  <div className="mt-1 text-xs text-success">{t("aesthetics.alreadyDoneHint")}</div>
                ) : null}
                {effectivePending > 200 && (
                  <div className="mt-1.5 flex items-start gap-1.5 text-xs text-warning">
                    <AlertTriangle size={ICON.sm} className="mt-0.5 shrink-0" />
                    <span>{t("aesthetics.largeBatchWarn")}</span>
                  </div>
                )}
              </div>
            )}

            <div className="flex flex-col gap-2 text-xs">
              <Switch checked={recursive} onChange={setRecursive} label={t("aesthetics.optRecursive")} />
              <Switch checked={force} onChange={setForce} label={t("aesthetics.optForce")} />
            </div>

            {hasOtherLoaded && effectivePending > 0 && probe && (
              <div className="flex flex-col gap-2 rounded border border-warning/40 bg-warning/10 p-2.5 text-xs text-warning">
                <div>{t("aesthetics.otherModelsWarn", { target: settings.aestheticsModelId })}</div>
                <ul className="m-0 list-disc pl-4 font-mono text-xs text-warning">
                  {probe.otherLoadedModels.map((m) => (
                    <li key={m.id}>
                      {m.id} ({m.memoryGb.toFixed(1)} GB)
                    </li>
                  ))}
                </ul>
                <label className="flex cursor-pointer items-center gap-2 text-xs">
                  <input
                    type="checkbox"
                    checked={confirmUnloadOther}
                    onChange={(e) => setConfirmUnloadOther(e.target.checked)}
                  />
                  <span>{t("aesthetics.confirmUnloadOther")}</span>
                </label>
                <label className="flex cursor-pointer items-center gap-2 text-xs text-warning/80">
                  <input
                    type="checkbox"
                    checked={rememberAutoUnload}
                    onChange={(e) => setRememberAutoUnload(e.target.checked)}
                  />
                  <span>{t("aesthetics.rememberAutoUnload")}</span>
                </label>
              </div>
            )}

            <p className="m-0 text-xs leading-relaxed text-text-tertiary">
              {t("aesthetics.dbOnlyNote")}
            </p>
          </>
        )}

        <div className="flex justify-end gap-2 pt-1">
          {isRunning ? (
            <>
              <Button variant="secondary" icon={Minimize2} onClick={onMinimize}>
                {t("aesthetics.minimize")}
              </Button>
              <Button
                variant="ghost"
                className="text-reject"
                disabled={runState?.cancelling}
                onClick={onCancel}
              >
                {runState?.cancelling ? t("aesthetics.cancelling") : t("aesthetics.cancel")}
              </Button>
            </>
          ) : outcome || launchError ? (
            <Button variant="primary" onClick={onClose}>
              {t("aesthetics.close")}
            </Button>
          ) : (
            <>
              <Button variant="secondary" onClick={onClose}>
                {t("aesthetics.cancel")}
              </Button>
              <Button
                variant="primary"
                icon={Sparkles}
                disabled={!canStart}
                onClick={handleStart}
              >
                {t("aesthetics.start")}
              </Button>
            </>
          )}
        </div>
      </div>
    </DialogShell>
  );
}
