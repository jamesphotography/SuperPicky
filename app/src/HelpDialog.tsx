import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { openExternalUrl } from "./api";
import clsx from "clsx";
import {
  BookOpen,
  Columns2,
  Compass,
  ExternalLink,
  HardDriveDownload,
  Keyboard,
  RefreshCw,
  Sparkles,
  Tags,
  Zap,
  type LucideIcon,
} from "lucide-react";
import { useCullingHelp } from "@culling";
import { WEBSITE_URL } from "./edition";
import { DIALOG_WIDTH, DialogShell } from "./FileOpsDialogs";
import { videoCopyKeys } from "./advancedFeatures";
import { IS_MAC } from "./platform";
import { Button, ICON, Kbd } from "./ui";

export type HelpTab = "quickstart" | "features" | "shortcuts";

export interface HelpDialogProps {
  initialTab?: HelpTab;
  onClose: () => void;
  /** 没有的功能不传，对应按钮就不显示 / Left out when the edition lacks it; its button is then hidden. */
  onOpenOnboarding?: () => void;
  onCheckUpdates?: () => void;
  onSwitchToBrowse: () => void;
  onSwitchToCull: () => void;
  onOpenBirdId?: () => void;
  onOpenStats?: () => void;
  onOpenIngest: () => void;
  onOpenSettings: () => void;
}

/** 功能地图里的一张卡片；没有 `onAction` 的只作介绍 / A card of the feature map; without `onAction` it only explains. */
export interface HelpFeature {
  icon: LucideIcon;
  title: string;
  desc: string;
  actionLabel?: string;
  onAction?: () => void;
}

/** 快捷键表里的一行 / One row of the shortcut tables. */
export interface HelpShortcut {
  keys: string[];
  label: string;
}

/**
 * 使用指南与快捷键弹窗（3 个标签页）：
 * - 快速上手：区分「极速看图（不选鸟）」与「智能选鸟」双路线；
 * - 功能地图：集中展示核心与隐藏功能，并支持点击直达；
 * - 快捷键速查表：按视图、筛选评级、看图对比、工具操作分组。
 *
 * Guide & Shortcuts dialog with 3 tabs: Quick Start (dual browse/cull tracks),
 * interactive Feature Map with direct launch buttons, and categorized Shortcuts.
 */
export function HelpDialog({
  initialTab = "quickstart",
  onClose,
  onOpenOnboarding,
  onCheckUpdates,
  onSwitchToBrowse,
  onSwitchToCull,
  onOpenBirdId,
  onOpenStats,
  onOpenIngest,
  onOpenSettings,
}: HelpDialogProps) {
  const { t } = useTranslation();
  const [tab, setTab] = useState<HelpTab>(initialTab);
  const mod = IS_MAC ? "⌘" : "Ctrl+";
  const shift = IS_MAC ? "⇧" : "Shift+";
  const alt = IS_MAC ? "⌥" : "Alt+";

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const tabs: { id: HelpTab; label: string; icon: typeof BookOpen }[] = [
    { id: "quickstart", label: t("help.tabQuickStart"), icon: BookOpen },
    { id: "features", label: t("help.tabFeatures"), icon: Compass },
    { id: "shortcuts", label: t("help.tabShortcuts"), icon: Keyboard },
  ];

  const culling = useCullingHelp({ onClose, onSwitchToCull, onOpenBirdId, onOpenStats });
  const features: HelpFeature[] = [
    {
      icon: Zap,
      title: t("help.featBrowseTitle"),
      desc: t(videoCopyKeys(IS_MAC).featBrowseDesc),
      actionLabel: t("help.tryNow"),
      onAction: () => {
        onClose();
        onSwitchToBrowse();
      },
    },
    ...culling.features,
    {
      icon: HardDriveDownload,
      title: t("help.featIngestTitle"),
      desc: t("help.featIngestDesc"),
      actionLabel: t("help.openAction"),
      onAction: () => {
        onClose();
        onOpenIngest();
      },
    },
    {
      icon: Columns2,
      title: t("help.featCompareTitle"),
      desc: t("help.featCompareDesc"),
    },
    ...culling.moreFeatures,
    {
      icon: Tags,
      title: t("help.featMetaTitle"),
      desc: t("help.featMetaDesc"),
    },
  ];

  const shortcutGroups = [
    {
      title: t("help.scGroupViews"),
      rows: [
        { keys: ["G"], label: t("help.scGrid") },
        { keys: ["E", "Enter"], label: t("help.scLoupe") },
        { keys: ["C"], label: t("help.scCompare") },
        ...culling.viewKeys,
        { keys: ["Tab"], label: t("help.scPanels") },
        { keys: [`${shift}Tab`], label: t("help.scFocus") },
        { keys: ["F"], label: t("keys.fullscreen") },
        { keys: ["S"], label: t("keys.slideshow") },
        { keys: ["D"], label: t("keys.secondScreen") },
        { keys: [`${mod}F`], label: t("help.scMetaFilter") },
        { keys: [alt + "S"], label: t("help.scBurst") },
        { keys: ["F6", "F7", "F8"], label: t("help.scPanes") },
      ],
    },
    {
      title: t("help.scGroupCulling"),
      rows: [
        { keys: ["P"], label: t("help.scPick") },
        { keys: ["X"], label: t("help.scReject") },
        { keys: ["U"], label: t("help.scUnflag") },
        { keys: ["0–5"], label: t("help.scRating") },
        { keys: ["6–9"], label: t("help.scColor") },
        { keys: ["B"], label: t("help.scQuick") },
        { keys: [`${mod}A`, `${mod}D`], label: t("help.scSelectAll") },
        { keys: [IS_MAC ? "⌘⌫" : "Delete"], label: t("help.scTrash") },
      ],
    },
    {
      title: t("help.scGroupLoupe"),
      rows: [
        { keys: ["Z", "Space"], label: t("help.scZoom") },
        { keys: [t("help.holdMouse")], label: t("help.scMagnifier") },
        { keys: ["A"], label: t("help.scAfPoint") },
        { keys: ["I"], label: t("help.scExifHud") },
        { keys: ["J"], label: t("help.scClipping") },
        { keys: [`${mod}[`, `${mod}]`], label: t("help.scRotate") },
      ],
    },
    {
      title: t("help.scGroupTools"),
      rows: [
        { keys: [`${mod}O`], label: t("help.scOpenFolder") },
        { keys: [`${mod}I`], label: t("help.scEditMeta") },
        { keys: [`${mod}${shift}E`], label: t("keys.quickExport") },
        { keys: [`${mod}E`, `${mod}${alt}E`], label: t("help.scSendTo") },
        { keys: [`${mod}${shift}R`, "F2"], label: t("help.scBatchRename") },
        ...culling.toolKeys,
        { keys: [`${mod}/`, "?"], label: t("help.scHelp") },
      ],
    },
  ];

  return (
    <DialogShell title={t("help.title")} onClose={onClose} widthClass={DIALOG_WIDTH.panel}>
      <div className="flex h-[min(74vh,40rem)] min-h-0 flex-col gap-4">
        {/* Top segmented tab bar */}
        <div className="flex items-center gap-1 border-b border-border-color pb-2.5">
          {tabs.map((item) => {
            const Icon = item.icon;
            const active = item.id === tab;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={clsx(
                  "flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm transition-colors",
                  active
                    ? "bg-select/20 font-medium text-text-primary"
                    : "text-text-secondary hover:bg-bg-primary/60 hover:text-text-primary",
                )}
              >
                <Icon size={ICON.sm} />
                {item.label}
              </button>
            );
          })}
        </div>

        {/* Scrollable body */}
        <div className="min-h-0 flex-1 overflow-y-auto pr-1">
          {tab === "quickstart" && (
            <div className="flex flex-col gap-4">
              <div className={clsx("grid grid-cols-1 gap-3", culling.track !== null && "sm:grid-cols-2")}>
                {/* Track A: Fast Photo Browser */}
                <div className="flex flex-col gap-3 rounded-lg border border-accent/35 bg-accent/5 p-4">
                  <div className="flex items-center gap-2">
                    <span className="flex h-7 w-7 items-center justify-center rounded-md bg-accent/15 text-accent">
                      <Zap size={ICON.sm} />
                    </span>
                    <div className="flex flex-col">
                      <span className="text-sm font-semibold text-text-primary">
                        {t("help.trackBrowseTitle")}
                      </span>
                      <span className="text-2xs text-accent">{t("help.trackBrowseSub")}</span>
                    </div>
                  </div>
                  <ol className="m-0 flex list-decimal flex-col gap-2 pl-4 text-xs leading-relaxed text-text-secondary">
                    <li>{t("help.trackBrowseStep1")}</li>
                    <li>{t("help.trackBrowseStep2")}</li>
                    <li>{t("help.trackBrowseStep3")}</li>
                  </ol>
                </div>

                {culling.track}
              </div>

              <div className="rounded-lg border border-border-color bg-bg-primary/50 p-3.5 text-xs leading-relaxed text-text-secondary">
                <div className="mb-1 font-medium text-text-primary">{t("help.proTipsTitle")}</div>
                <ul className="m-0 flex list-disc flex-col gap-1 pl-4">
                  <li>{t("help.proTip1")}</li>
                  <li>{t("help.proTip2")}</li>
                  {onCheckUpdates && <li>{t("help.proTip3")}</li>}
                </ul>
              </div>
            </div>
          )}

          {tab === "features" && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {features.map((feat) => {
                const Icon = feat.icon;
                return (
                  <div
                    key={feat.title}
                    className="flex flex-col justify-between gap-2.5 rounded-lg border border-border-color bg-bg-primary/60 p-3.5"
                  >
                    <div className="flex items-start gap-2.5">
                      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-surface text-accent">
                        <Icon size={ICON.sm} />
                      </span>
                      <div className="flex min-w-0 flex-col gap-1">
                        <span className="text-sm font-medium text-text-primary">{feat.title}</span>
                        <span className="text-xs leading-relaxed text-text-secondary">
                          {feat.desc}
                        </span>
                      </div>
                    </div>
                    {feat.onAction && feat.actionLabel && (
                      <div className="flex justify-end">
                        <Button size="sm" variant="secondary" onClick={feat.onAction}>
                          {feat.actionLabel}
                        </Button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {tab === "shortcuts" && (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              {shortcutGroups.map((group) => (
                <div
                  key={group.title}
                  className="flex flex-col gap-2 rounded-lg border border-border-color bg-bg-primary/50 p-3.5"
                >
                  <span className="text-xs font-semibold uppercase tracking-wide text-text-tertiary">
                    {group.title}
                  </span>
                  <div className="flex flex-col gap-1.5">
                    {group.rows.map((row) => (
                      <div
                        key={row.label}
                        className="flex items-center justify-between gap-2 text-xs"
                      >
                        <span className="text-text-secondary">{row.label}</span>
                        <span className="flex shrink-0 items-center gap-1">
                          {row.keys.map((k) => (
                            <Kbd key={k}>{k}</Kbd>
                          ))}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Footer quick links */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border-color pt-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {onOpenOnboarding && (
              <Button
                size="sm"
                variant="ghost"
                icon={Sparkles}
                onClick={() => {
                  onClose();
                  onOpenOnboarding();
                }}
              >
                {t("help.reopenOnboarding")}
              </Button>
            )}
            {onCheckUpdates && (
              <Button
                size="sm"
                variant="ghost"
                icon={RefreshCw}
                onClick={() => {
                  onClose();
                  onCheckUpdates();
                }}
              >
                {t("update.checkBtn")}
              </Button>
            )}
            {WEBSITE_URL !== null && (
              <Button
                size="sm"
                variant="ghost"
                icon={ExternalLink}
                onClick={() => void openExternalUrl(WEBSITE_URL as string)}
              >
                {t("help.website")}
              </Button>
            )}
          </div>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              onClose();
              onOpenSettings();
            }}
          >
            {t("toolbar.settings")}
          </Button>
        </div>
      </div>
    </DialogShell>
  );
}
