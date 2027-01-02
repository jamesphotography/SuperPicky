/**
 * 首页右栏里的选鸟内容：选片实时画面、识鸟与查询按钮、统计与视频入口。
 * The culling parts of the home page's right column: live monitor, bird tools, statistics and video.
 */
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { BarChart3, Bird, BookOpen, Film, Crown } from "lucide-react";
import clsx from "clsx";
import type { SuperPickyRunState } from "../SuperPickyDialog";
import { ICON } from "../ui";

function focusLabelKey(focus: string | null): string {
  const f = (focus ?? "").toUpperCase();
  if (f.includes("BEST") || f.includes("CRITICAL") || f.includes("精焦")) {
    return "workbench.focusBest";
  }
  if (f.includes("GOOD") || f.includes("合焦")) {
    return "workbench.focusGood";
  }
  if (f.includes("BAD") || f.includes("失焦")) {
    return "workbench.focusBad";
  }
  return "workbench.focusWorst";
}

/** 选片进行中或刚结束时显示引擎正在看的鸟 / Shows the bird the engine is looking at, during and after a cull. */
export function CullingMonitor({ spRun }: { spRun: SuperPickyRunState | null }) {
  const { t } = useTranslation();
  const [flash, setFlash] = useState(false);

  const preview = spRun?.preview ?? null;
  const picks = spRun?.recentPicks ?? [];
  const showMonitor = Boolean(spRun?.running || preview);

  useEffect(() => {
    if (!preview?.seq) return;
    setFlash(true);
    const id = window.setTimeout(() => setFlash(false), 260);
    return () => window.clearTimeout(id);
  }, [preview?.seq]);

  const fLabelKey = focusLabelKey(preview?.focus ?? null);
  const starsText =
    preview?.rating && preview.rating > 0 ? "★".repeat(Math.min(5, preview.rating)) : null;

  if (!showMonitor) return null;
  return (
    <section className="rounded-lg border border-border-color bg-surface p-2.5">
      <div className="mb-2 flex items-center justify-between text-2xs font-semibold tracking-wide text-text-tertiary">
        <span>{t("workbench.liveMonitor")}</span>
        {spRun?.running && (
          <span className="flex items-center gap-1.5 text-text-secondary">
            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-text-secondary" />
            {t("workbench.liveTag")}
          </span>
        )}
      </div>
      <div
        className={clsx(
          "relative flex aspect-square w-full items-center justify-center overflow-hidden rounded-md border bg-bg-primary transition-colors duration-200",
          flash ? "border-text-secondary/70" : "border-border-color",
        )}
      >
        {preview ? (
          <>
            <img
              src={preview.image}
              alt={preview.file ?? "bird crop"}
              className="h-full w-full object-contain"
            />
            <div className="pointer-events-none absolute top-2 right-2 left-2 flex items-center justify-between gap-1">
              {preview.focus && (
                <span className="rounded-full border border-border-color bg-bg-primary/80 px-2 py-0.5 text-2xs font-medium text-text-primary backdrop-blur-xs">
                  {t(fLabelKey)}
                </span>
              )}
              {starsText && (
                <span className="rounded-full border border-border-color bg-bg-primary/80 px-2 py-0.5 text-2xs font-medium text-text-secondary backdrop-blur-xs">
                  {starsText}
                </span>
              )}
            </div>
            {preview.file && (
              <div className="pointer-events-none absolute right-0 bottom-0 left-0 bg-bg-primary/75 px-2 py-1 font-mono text-2xs text-text-secondary">
                <div className="truncate">{preview.file}</div>
              </div>
            )}
          </>
        ) : (
          <div className="flex flex-col items-center gap-1.5 px-4 text-center text-xs text-text-tertiary">
            <Bird size={ICON.lg} className="text-text-tertiary" />
            <span>{t("workbench.waitingCrop")}</span>
          </div>
        )}
      </div>

      {picks.length > 0 && (
        <div className="mt-2.5">
          <div className="mb-1.5 flex items-center justify-between text-2xs text-text-tertiary">
            <span>{t("workbench.recentPicks")}</span>
            <span className="font-medium text-text-secondary">3★</span>
          </div>
          <div className="grid grid-cols-3 gap-1.5">
            {picks.slice(0, 6).map((p, idx) => (
              <div
                key={`${p.file ?? idx}-${idx}`}
                title={p.file ?? undefined}
                className="relative aspect-square overflow-hidden rounded border border-border-color bg-bg-primary"
              >
                <img src={p.image} alt={p.file ?? "3-star pick"} className="h-full w-full object-cover" />
                <span className="absolute right-1 bottom-0.5 text-2xs font-semibold text-text-primary">
                  3★
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

/** 快捷工具：识鸟、鸟名查询 / Quick tools: identify a bird, look up a name. */
export function BirdTools({
  canIdentify,
  canLookupSpecies,
  onOpenBirdId,
  onOpenSpeciesLookup,
}: {
  canIdentify: boolean;
  canLookupSpecies: boolean;
  onOpenBirdId: () => void;
  onOpenSpeciesLookup: () => void;
}) {
  const { t } = useTranslation();
  return (
    <>
      <button
        type="button"
        disabled={!canIdentify}
        onClick={onOpenBirdId}
        className="flex items-center gap-1.5 rounded-md border border-border-color bg-bg-primary px-2.5 py-2 text-left text-xs text-text-primary transition-colors hover:border-accent/60 hover:text-accent disabled:cursor-not-allowed disabled:opacity-45"
      >
        <Bird size={ICON.sm} className="shrink-0 text-accent" />
        <span className="truncate">{t("menu.birdid")}</span>
      </button>
      <button
        type="button"
        disabled={!canLookupSpecies}
        onClick={onOpenSpeciesLookup}
        className="flex items-center gap-1.5 rounded-md border border-border-color bg-bg-primary px-2.5 py-2 text-left text-xs text-text-primary transition-colors hover:border-accent/60 hover:text-accent disabled:cursor-not-allowed disabled:opacity-45"
      >
        <BookOpen size={ICON.sm} className="shrink-0 text-accent" />
        <span className="truncate">{t("menu.speciesLookup")}</span>
      </button>
    </>
  );
}

/** 快捷工具：鸟种精选，以及实验室里的作品图鉴和视频分析 / Quick tools: best photos, and the atlas and video analysis when switched on. */
export function LabTools({
  onOpenBest,
  onOpenStats,
  onOpenVideoAnalysis,
}: {
  onOpenBest?: () => void;
  onOpenStats?: () => void;
  onOpenVideoAnalysis?: () => void;
}) {
  const { t } = useTranslation();
  return (
    <>
      {onOpenBest && (
        <button
          type="button"
          onClick={onOpenBest}
          className="flex items-center gap-1.5 rounded-md border border-border-color bg-bg-primary px-2.5 py-2 text-left text-xs text-text-primary transition-colors hover:border-accent/60 hover:text-accent"
        >
          <Crown size={ICON.sm} className="shrink-0 text-text-secondary" />
          <span className="truncate">{t("best.title")}</span>
        </button>
      )}
      {onOpenStats && (
        <button
          type="button"
          data-tour="atlas-tool"
          onClick={onOpenStats}
          className="flex items-center gap-1.5 rounded-md border border-border-color bg-bg-primary px-2.5 py-2 text-left text-xs text-text-primary transition-colors hover:border-accent/60 hover:text-accent"
        >
          <BarChart3 size={ICON.sm} className="shrink-0 text-text-secondary" />
          <span className="truncate">{t("toolbar.stats")}</span>
        </button>
      )}
      {onOpenVideoAnalysis && (
        <button
          type="button"
          onClick={onOpenVideoAnalysis}
          className="col-span-2 flex items-center gap-1.5 rounded-md border border-border-color bg-bg-primary px-2.5 py-2 text-left text-xs text-text-primary transition-colors hover:border-accent/60 hover:text-accent"
        >
          <Film size={ICON.sm} className="shrink-0 text-text-secondary" />
          <span className="truncate">{t("videoLab.title")}</span>
        </button>
      )}
    </>
  );
}
