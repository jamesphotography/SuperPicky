import { useTranslation } from "react-i18next";
import { ChevronDown, FolderOpen, House, RefreshCw } from "lucide-react";
import clsx from "clsx";
import { IS_MAC } from "./platform";
import type { Recent } from "./recent";
import type { SortOrder } from "./sortOrder";
import { Kbd, Popover, ICON } from "./ui";
import { RecentList } from "./Welcome";

/** 看图版顶栏专用的按钮 / Buttons only the viewer's top bar has. */

interface OpenFolderMenuProps {
  recent: Recent[];
  onPick: () => void;
  onOpenRecent: (r: Recent) => void;
  /** 当前页面用不到时不传，这一项就不显示 / Left out where it does not apply; the entry is then hidden. */
  onHome?: () => void;
  onReload?: () => void;
}

/**
 * 「打开文件夹」菜单：选文件夹、回主页、重新载入、最近文件夹。
 * The "Open Folder" menu: pick a folder, go home, reload, or open a recent one.
 */
export function OpenFolderMenu({ recent, onPick, onOpenRecent, onHome, onReload }: OpenFolderMenuProps) {
  const { t } = useTranslation();
  const row = "flex h-8 w-full items-center gap-2.5 rounded-md px-2 text-left text-sm text-text-primary hover:bg-surface";
  return (
    <Popover
      align="left"
      className="w-80"
      trigger={(open, toggle) => (
        <button
          type="button"
          aria-expanded={open}
          title={t("toolbar.openFolder")}
          onClick={toggle}
          className={clsx(
            "flex h-8 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-sm font-medium whitespace-nowrap text-text-primary transition-colors hover:bg-card-active",
            open ? "bg-card-active" : "bg-bg-tertiary",
          )}
        >
          <FolderOpen size={ICON.md} />
          <span className="group-data-[fit~=2]/bar:hidden">{t("toolbar.openFolder")}</span>
          <ChevronDown size={ICON.xs} className="text-text-tertiary" />
        </button>
      )}
    >
      {(close) => {
        const run = (action: () => void) => () => {
          close();
          action();
        };
        return (
          <div className="flex flex-col gap-0.5">
            <button type="button" className={row} onClick={run(onPick)}>
              <FolderOpen size={ICON.sm} className="text-text-secondary" />
              <span className="flex-1">{t("toolbar.openFolder")}…</span>
              <Kbd>{IS_MAC ? "⌘O" : "Ctrl+O"}</Kbd>
            </button>
            {onHome && (
              <button type="button" className={row} onClick={run(onHome)}>
                <House size={ICON.sm} className="text-text-secondary" />
                {t("toolbar.home")}
              </button>
            )}
            {onReload && (
              <button type="button" className={row} onClick={run(onReload)}>
                <RefreshCw size={ICON.sm} className="text-text-secondary" />
                {t("toolbar.reload")}
              </button>
            )}
            {recent.length > 0 && (
              <>
                <div className="mt-1.5 border-t border-border-color px-2 pt-2.5 pb-1 text-xs font-semibold text-text-tertiary">
                  {t("recent.title")}
                </div>
                <RecentList
                  compact
                  recent={recent}
                  onOpen={(r) => {
                    close();
                    onOpenRecent(r);
                  }}
                />
              </>
            )}
          </div>
        );
      }}
    </Popover>
  );
}

/**
 * 顶栏打星：点第几颗就是几星，再点一次当前星级就清除。
 * Stars in the top bar: click to rate, click the current rating again to clear it.
 */
export function RatingButtons({ rating, disabled, onRate }: { rating: number; disabled: boolean; onRate: (rating: number) => void }) {
  const { t } = useTranslation();
  return (
    <div role="group" aria-label={t("info.rating")} className="flex shrink-0 items-center px-1 group-data-[fit~=4]/bar:hidden">
      {[1, 2, 3, 4, 5].map((n) => (
        <button
          key={n}
          type="button"
          disabled={disabled}
          aria-label={`${t("info.rating")} ${n}`}
          title={`${t("info.rating")} (${n})`}
          aria-pressed={n === rating}
          onClick={() => onRate(n === rating ? 0 : n)}
          className={clsx(
            "h-8 px-0.5 text-lg leading-none disabled:cursor-not-allowed disabled:opacity-40",
            n <= rating ? "text-star" : "text-text-tertiary/50 hover:text-text-secondary",
          )}
        >
          ★
        </button>
      ))}
    </div>
  );
}

/** 顶栏排序，三种视图都能用 / Sort order in the top bar, for all three views. */
export function SortSelect({ value, onChange }: { value: SortOrder; onChange: (order: SortOrder) => void }) {
  const { t } = useTranslation();
  return (
    <select
      value={value}
      onChange={(e) => onChange(e.target.value as SortOrder)}
      aria-label={t("sort.label")}
      title={t("sort.label")}
      className="h-7 rounded-md bg-bg-primary px-1.5 text-xs text-text-primary outline-none ring-1 ring-border-color focus:ring-accent"
    >
      <option value="name">{t("sort.name")}</option>
      <option value="time">{t("sort.time")}</option>
    </select>
  );
}
