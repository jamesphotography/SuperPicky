import { useEffect, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import clsx from "clsx";
import { AppWindow, Bird, FlaskConical, Info, SlidersHorizontal } from "lucide-react";
import { AboutSettingsPage } from "./AboutSettingsPage";
import { EngineSettingsPage } from "./EngineSettingsPage";
import { DIALOG_WIDTH, DialogShell } from "./FileOpsDialogs";
import { LabsSettingsPage } from "./LabsSettingsPage";
import { ICON } from "./ui";

export const SETTINGS_PAGES = ["general", "apps", "superpicky", "labs", "about"] as const;
export type SettingsPage = (typeof SETTINGS_PAGES)[number];

const PAGE_ICON = {
  general: SlidersHorizontal,
  apps: AppWindow,
  superpicky: Bird,
  labs: FlaskConical,
  about: Info,
} as const;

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

/**
 * Birdsville's settings window: a page list on the left, one page on the right.
 * `general` and `apps` are Birdsville's own settings (passed in, since they use app state);
 * `superpicky` is drawn from the SuperPicky engine (`config get`); `about` shows versions
 * and the engine's health check. Esc closes it.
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
    <DialogShell title={t("toolbar.settings")} onClose={onClose} widthClass={DIALOG_WIDTH.xl}>
      <div className="flex h-[min(80vh,48rem)] min-h-0 gap-4">
        <nav className="flex w-40 shrink-0 flex-col gap-0.5" aria-label={t("toolbar.settings")}>
          {SETTINGS_PAGES.map((p) => {
            const Icon = PAGE_ICON[p];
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
          {page === "superpicky" && <EngineSettingsPage />}
          {page === "labs" && (
            <LabsSettingsPage
              onOpenVideoAnalysis={onOpenVideoAnalysis}
              onOpenStats={onOpenStats}
              aestheticsRunning={aestheticsRunning}
            />
          )}
          {page === "about" && <AboutSettingsPage onCheckUpdates={onCheckUpdates} />}
        </div>
      </div>
    </DialogShell>
  );
}
