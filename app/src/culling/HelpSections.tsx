/** 使用指南里的选鸟内容 / The culling parts of the guide. */
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { BarChart3, Bird, Layers, ScanSearch } from "lucide-react";
import { panoramaOn } from "../advancedFeatures";
import type { HelpFeature, HelpShortcut } from "../HelpDialog";
import { IS_MAC } from "../platform";
import { useSettings } from "../settings";
import { ICON } from "../ui";

export interface CullingHelp {
  /** 功能地图：选鸟、识鸟、统计 / Feature map: culling, bird ID, statistics. */
  features: HelpFeature[];
  /** 功能地图：打开后才有的接片 / Feature map: panorama, when switched on. */
  moreFeatures: HelpFeature[];
  viewKeys: HelpShortcut[];
  toolKeys: HelpShortcut[];
  /** 快速上手里的选鸟路线 / The culling track of Quick Start. */
  track: ReactNode;
}

export function useCullingHelp({
  onClose,
  onSwitchToCull,
  onOpenBirdId,
  onOpenStats,
}: {
  onClose: () => void;
  onSwitchToCull: () => void;
  onOpenBirdId?: () => void;
  onOpenStats?: () => void;
}): CullingHelp {
  const { t } = useTranslation();
  const panoOn = IS_MAC && panoramaOn(useSettings());
  const mod = IS_MAC ? "⌘" : "Ctrl+";
  const shift = IS_MAC ? "⇧" : "Shift+";

  return {
    features: [
      {
        icon: Bird,
        title: t("help.featCullTitle"),
        desc: t("help.featCullDesc"),
        actionLabel: t("help.tryNow"),
        onAction: () => {
          onClose();
          onSwitchToCull();
        },
      },
      {
        icon: ScanSearch,
        title: t("help.featBirdIdTitle"),
        desc: t("help.featBirdIdDesc"),
        actionLabel: onOpenBirdId ? t("help.openAction") : undefined,
        onAction: onOpenBirdId
          ? () => {
              onClose();
              onOpenBirdId();
            }
          : undefined,
      },
      ...(onOpenStats
        ? [
            {
              icon: BarChart3,
              title: t("help.featStatsTitle"),
              desc: t("help.featStatsDesc"),
              actionLabel: t("help.openAction"),
              onAction: () => {
                onClose();
                onOpenStats();
              },
            },
          ]
        : []),
    ],
    moreFeatures: panoOn ? [{ icon: Layers, title: t("help.featPanoTitle"), desc: t("help.featPanoDesc") }] : [],
    viewKeys: [
      { keys: ["Z"], label: t("help.scBirdCrop") },
      { keys: [`${shift}Z`], label: t("help.scFitBird") },
      { keys: ["L"], label: t("help.scBirdLift") },
    ],
    toolKeys: [
      { keys: [`${mod}${shift}I`], label: t("help.scBirdId") },
      { keys: [`${mod}${shift}F`], label: t("help.scLookup") },
      { keys: [`${mod}${shift}G`], label: t("help.scAnimation") },
      ...(panoOn ? [{ keys: [`${mod}${shift}P`], label: t("help.scPano") }] : []),
    ],
    track: (
      <div className="flex flex-col gap-3 rounded-lg border border-border-color bg-bg-primary/60 p-4">
        <div className="flex items-center gap-2">
          <span className="flex h-7 w-7 items-center justify-center rounded-md bg-surface text-text-primary">
            <Bird size={ICON.sm} />
          </span>
          <div className="flex flex-col">
            <span className="text-sm font-semibold text-text-primary">
              {t("help.trackCullTitle")}
            </span>
            <span className="text-2xs text-text-tertiary">{t("help.trackCullSub")}</span>
          </div>
        </div>
        <ol className="m-0 flex list-decimal flex-col gap-2 pl-4 text-xs leading-relaxed text-text-secondary">
          <li>{t("help.trackCullStep1")}</li>
          <li>{t("help.trackCullStep2")}</li>
          <li>{t("help.trackCullStep3")}</li>
        </ol>
      </div>
    ),
  };
}
