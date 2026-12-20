import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle, FolderPlus, FolderTree, Loader2 } from "lucide-react";
import type { SuperPickyPlan, SuperPickyRunSummary } from "./api";
import { formatElapsed, type SpLogLine } from "./spRunLog";
import { Button, ICON } from "./ui";

/**
 * The engine's pre-run summary (`process DIR --plan`): photo count by format, where each
 * rating goes when files are organized, and the engine's translated notes. A blocked plan
 * (protected folder / no photos at the top level) shows the reason instead.
 */
export function SuperPickyPlanCard({
  plan,
  loading,
  error,
  onAddSubfolders,
}: {
  plan: SuperPickyPlan | null;
  loading: boolean;
  error: string | null;
  onAddSubfolders?: (subfolders: string[]) => void;
}) {
  const { t } = useTranslation();
  if (error) {
    return (
      <div className="flex items-start gap-1.5 rounded-md bg-warning/10 px-3 py-2 text-xs text-warning">
        <AlertTriangle size={ICON.sm} className="mt-0.5 shrink-0" />
        <span className="break-all">{t("spRun.planError", { error })}</span>
      </div>
    );
  }
  if (!plan) {
    return loading ? (
      <div className="flex items-center gap-1.5 text-xs text-text-tertiary">
        <Loader2 size={ICON.sm} className="animate-spin" />
        {t("spRun.planLoading")}
      </div>
    ) : null;
  }
  if (plan.blocked) {
    const subfolders = plan.blocked.code === "no_photos" ? (plan.subfolders ?? []) : [];
    return (
      <div className="flex flex-col gap-2 rounded-md border border-reject/40 bg-reject/10 px-3 py-2 text-xs text-reject">
        <div className="flex items-start gap-1.5">
          <AlertTriangle size={ICON.sm} className="mt-0.5 shrink-0" />
          <span className="whitespace-pre-wrap break-all">{plan.blocked.message}</span>
        </div>
        {subfolders.length > 0 && onAddSubfolders && (
          <div className="flex flex-col items-start gap-1 pl-5">
            <Button
              size="sm"
              variant="secondary"
              icon={FolderPlus}
              onClick={() => onAddSubfolders(subfolders)}
            >
              {t("spRun.addSubfolders", { n: subfolders.length })}
            </Button>
            {plan.subfoldersTruncated && (
              <span className="text-text-tertiary">{t("spRun.subfoldersTruncated")}</span>
            )}
          </div>
        )}
      </div>
    );
  }
  const formats = Object.entries(plan.photos.byFormat)
    .map(([fmt, n]) => `${fmt} ${n.toLocaleString()}`)
    .join(" · ");
  return (
    <div className={`flex flex-col gap-2 rounded-md border border-border-color bg-bg-primary/40 p-3 text-xs ${loading ? "opacity-60" : ""}`}>
      <div className="flex items-baseline justify-between gap-2">
        <span className="font-medium text-text-primary">
          {t("spRun.planPhotos", { count: plan.photos.total })}
        </span>
        <span className="tabular text-text-tertiary">{formats}</span>
      </div>
      {plan.movesFiles && plan.folders.length > 0 && (
        <div className="flex flex-col gap-0.5">
          <span className="flex items-center gap-1 text-text-secondary">
            <FolderTree size={ICON.sm} />
            {t("spRun.planFolders")}
          </span>
          {plan.folders.map((f) => (
            <div key={f.rating} className="flex gap-2 pl-5">
              <span className="w-16 shrink-0 text-text-tertiary">{f.label}</span>
              <span className="break-all font-mono text-text-secondary">{f.path}</span>
            </div>
          ))}
        </div>
      )}
      {plan.notes.length > 0 && (
        <ul className="m-0 flex list-disc flex-col gap-0.5 pl-4 text-text-secondary">
          {plan.notes.map((n, i) => (
            <li key={i} className={plan.removable && i === plan.notes.length - 1 ? "text-warning" : undefined}>
              {n}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const LEVEL_CLASS: Record<SpLogLine["level"], string> = {
  info: "text-text-secondary",
  success: "text-success",
  warning: "text-warning",
  error: "text-reject",
};

/** The engine's processing log, newest at the bottom, following new lines. */
export function SuperPickyRunLog({ lines }: { lines: SpLogLine[] }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [lines]);
  if (lines.length === 0) return null;
  return (
    <div
      ref={ref}
      className="max-h-40 overflow-auto rounded-md border border-border-color bg-bg-primary/60 px-2 py-1.5 font-mono text-xs"
    >
      {lines.map((l, i) => (
        <div key={i} className={`whitespace-pre-wrap break-all ${LEVEL_CLASS[l.level]}`}>
          {l.message}
        </div>
      ))}
    </div>
  );
}

/** Star breakdown, birds in flight, bursts and time from a newer engine's `done.summary`. */
export function SuperPickySummaryDetail({ summary }: { summary: SuperPickyRunSummary }) {
  const { t } = useTranslation();
  if (!summary.stars) return null;
  const cells: [string, string | number][] = [
    ["★★★", summary.stars["3"] ?? 0],
    ["★★", summary.stars["2"] ?? 0],
    ["★", summary.stars["1"] ?? 0],
    [t("spRun.sumZeroStar"), summary.stars["0"] ?? 0],
    [t("spRun.sumNoBird"), summary.noBird ?? 0],
    [t("spRun.sumFlying"), summary.flying ?? 0],
    [t("spRun.sumBursts"), summary.bursts ?? 0],
    [t("spRun.sumElapsed"), summary.elapsedSec != null ? formatElapsed(summary.elapsedSec) : "—"],
  ];
  return (
    <div className="grid grid-cols-4 gap-2 rounded-md border border-border-color bg-bg-primary/60 p-2.5 text-center text-xs">
      {cells.map(([label, value]) => (
        <div key={label}>
          <div className="text-text-tertiary">{label}</div>
          <div className="tabular text-sm font-semibold text-text-primary">{value}</div>
        </div>
      ))}
    </div>
  );
}
