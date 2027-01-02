import { useTranslation } from "react-i18next";
import { Download, Folder, History } from "lucide-react";
import { BirdTools, CullingMonitor, LabTools } from "@culling";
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
  onOpenBest?: () => void;
  onOpenStats?: () => void;
  onOpenVideoAnalysis?: () => void;
  canIdentify: boolean;
  canLookupSpecies: boolean;
}

function baseName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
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
  onOpenBest,
  onOpenStats,
  onOpenVideoAnalysis,
  canIdentify,
  canLookupSpecies,
}: HomeRightPanelProps) {
  const { t } = useTranslation();
  const ago = useAgo();
  return (
    <div data-tour="home-right-panel" className="flex h-full flex-col gap-3 overflow-y-auto p-3">
      <CullingMonitor spRun={spRun} />

      {/* Quick Tools */}
      <section className="rounded-lg border border-border-color bg-surface p-2.5">
        <div className="mb-2 text-2xs font-semibold tracking-wide text-text-tertiary">
          {t("workbench.quickTools")}
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          <BirdTools
            canIdentify={canIdentify}
            canLookupSpecies={canLookupSpecies}
            onOpenBirdId={onOpenBirdId}
            onOpenSpeciesLookup={onOpenSpeciesLookup}
          />
          <button
            type="button"
            onClick={onOpenIngest}
            className="flex items-center gap-1.5 rounded-md border border-border-color bg-bg-primary px-2.5 py-2 text-left text-xs text-text-primary transition-colors hover:border-accent/60 hover:text-accent"
          >
            <Download size={ICON.sm} className="shrink-0 text-text-secondary" />
            <span className="truncate">{t("ingest.toolbarBtn")}</span>
          </button>
          <LabTools onOpenBest={onOpenBest} onOpenStats={onOpenStats} onOpenVideoAnalysis={onOpenVideoAnalysis} />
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
