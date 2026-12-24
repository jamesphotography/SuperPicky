import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { BarChart3, Bird, BookOpen, Download, Film, Folder, History } from "lucide-react";
import clsx from "clsx";
import type { Recent } from "./recent";
import type { SuperPickyRunState } from "./SuperPickyDialog";
import { useAgo } from "./Welcome";
import { Kbd, ICON } from "./ui";

export interface HomeRightPanelProps {
  spRun: SuperPickyRunState | null;
  recent: Recent[];
  onOpenRecent: (r: Recent) => void;
  onOpenBirdId: () => void;
  onOpenSpeciesLookup: () => void;
  onOpenIngest: () => void;
  onOpenStats?: () => void;
  onOpenVideoAnalysis?: () => void;
  canIdentify: boolean;
  canLookupSpecies: boolean;
}

function baseName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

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

/**
 * 5.0 首页最右侧栏（264px）：
 * - 选片运行中 / 刚完成且有裁剪帧时，亮起 4.x 同款「YOLO 鸟体实时监视窗」（含闪烁光晕、合焦与星级徽章、本轮 3★ 精选缩略条）；
 * - 常驻「快捷工具（识鸟 / 鸟名查询 / 存储卡导入 / 统计）」与「继续上次 / 最近打开」。
 *
 * Persistent right panel for the 5.0 Home view: live flashing YOLO bird-crop
 * monitor during/after culling, plus quick tools and recent folders.
 */
export function HomeRightPanel({
  spRun,
  recent,
  onOpenRecent,
  onOpenBirdId,
  onOpenSpeciesLookup,
  onOpenIngest,
  onOpenStats,
  onOpenVideoAnalysis,
  canIdentify,
  canLookupSpecies,
}: HomeRightPanelProps) {
  const { t } = useTranslation();
  const ago = useAgo();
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

  return (
    <div data-tour="home-right-panel" className="flex h-full flex-col gap-3 overflow-y-auto p-3">
      {/* Live YOLO Bird Crop Monitor (restrained monochrome grey aesthetic) */}
      {showMonitor && (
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
      )}

      {/* Quick Tools */}
      <section className="rounded-lg border border-border-color bg-surface p-2.5">
        <div className="mb-2 text-2xs font-semibold tracking-wide text-text-tertiary">
          {t("workbench.quickTools")}
        </div>
        <div className="grid grid-cols-2 gap-1.5">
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
          <button
            type="button"
            onClick={onOpenIngest}
            className="flex items-center gap-1.5 rounded-md border border-border-color bg-bg-primary px-2.5 py-2 text-left text-xs text-text-primary transition-colors hover:border-accent/60 hover:text-accent"
          >
            <Download size={ICON.sm} className="shrink-0 text-text-secondary" />
            <span className="truncate">{t("ingest.toolbarBtn")}</span>
          </button>
          {onOpenStats && (
            <button
              type="button"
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
        </div>
      </section>

      {/* Continue Last / Recent Folders */}
      {recent.length > 0 && (
        <section className="flex flex-1 flex-col rounded-lg border border-border-color bg-surface p-2.5">
          <div className="mb-1.5 flex items-center gap-1.5 text-2xs font-semibold tracking-wide text-text-tertiary">
            <History size={ICON.xs} />
            <span>{t("recent.title")}</span>
          </div>
          <div className="flex flex-col gap-1">
            {recent.slice(0, 6).map((r, i) => (
              <button
                key={r.path}
                type="button"
                title={r.path}
                onClick={() => onOpenRecent(r)}
                className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-card-active"
              >
                <span className="flex min-w-0 items-center gap-2">
                  <Folder size={ICON.sm} className="shrink-0 text-text-tertiary" />
                  <span className="flex min-w-0 flex-col">
                    <span className="truncate text-xs font-medium text-text-primary">
                      {baseName(r.path)}
                    </span>
                    <span className="truncate text-2xs text-text-tertiary">{ago(r.openedAt)}</span>
                  </span>
                </span>
                {i === 0 && <Kbd>↵</Kbd>}
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
