import { useEffect, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import clsx from "clsx";
import { AppWindow, Info, SlidersHorizontal, type LucideIcon } from "lucide-react";
import { cullingSettingsPages, type CullingSettingsPageId } from "@culling";
import { AboutSettingsPage } from "./AboutSettingsPage";
import { DIALOG_WIDTH, DialogShell } from "./FileOpsDialogs";
import { ICON } from "./ui";

export type SettingsPage = "general" | "apps" | CullingSettingsPageId | "about";

export interface SettingsWindowProps {
  page: SettingsPage;
  onPage: (page: SettingsPage) => void;
  onClose: () => void;
  onCheckUpdates?: () => void;
  onOpenVideoAnalysis?: () => void;
  onOpenStats?: () => void;
  aestheticsRunning?: boolean;
  general: ReactNode;
  apps: ReactNode;
}

const PAGES: { id: SettingsPage; icon: LucideIcon }[] = [
  { id: "general", icon: SlidersHorizontal },
  { id: "apps", icon: AppWindow },
  ...cullingSettingsPages,
  { id: "about", icon: Info },
];

/**
 * 设置窗口：左边是页名，右边是一页内容。`general` 和 `apps` 由主界面传入（要用到它的状态），
 * 选鸟相关的页来自 `cullingSettingsPages`。按 Esc 关闭。
 *
 * The settings window: a page list on the left, one page on the right. `general` and `apps` are
 * passed in, since they use app state; the culling pages come from `cullingSettingsPages`. Esc closes it.
 */
export function SettingsWindow({
  page,
  onPage,
  onClose,
  onCheckUpdates,
  onOpenVideoAnalysis,
  onOpenStats,
  aestheticsRunning,
  general,
  apps,
}: SettingsWindowProps) {
  const { t } = useTranslation();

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

  return (
    <DialogShell title={t("toolbar.settings")} onClose={onClose} widthClass={DIALOG_WIDTH.form}>
      <div className="flex h-[min(80vh,48rem)] min-h-0 gap-4">
        <nav className="flex w-40 shrink-0 flex-col gap-0.5" aria-label={t("toolbar.settings")}>
          {PAGES.map(({ id: p, icon: Icon }) => {
            return (
              <button
                key={p}
                type="button"
                onClick={() => onPage(p)}
                className={clsx(
                  "flex items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm",
                  p === page ? "bg-select/20 text-text-primary" : "text-text-secondary hover:bg-bg-primary/60",
                )}
              >
                <Icon size={ICON.sm} />
                {t(`settingsWindow.${p}`)}
              </button>
            );
          })}
        </nav>
        <div className="min-w-0 flex-1 overflow-y-auto pr-1">
          {page === "general" && <div className="flex flex-col gap-3">{general}</div>}
          {page === "apps" && <div className="flex flex-col gap-3">{apps}</div>}
          {cullingSettingsPages
            .find((p) => p.id === page)
            ?.render({ onOpenVideoAnalysis, onOpenStats, aestheticsRunning })}
          {page === "about" && <AboutSettingsPage onCheckUpdates={onCheckUpdates} />}
        </div>
      </div>
    </DialogShell>
  );
}
