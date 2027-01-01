import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Download, Folder, FolderOpen, HardDrive, History, Images, Settings2, X } from "lucide-react";
import clsx from "clsx";
import { existingDirs, type CardInfo, type FolderKind } from "./api";
import { clearRecent, removeRecent, type Recent } from "./recent";
import { Button, Kbd, ICON } from "./ui";

/** Default page: open a folder, continue the last one, or pick a recent one. */

function baseName(path: string) {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

const TRANSLATED: ReadonlySet<FolderKind> = new Set(["pictures", "movies", "documents", "desktop", "downloads"]);

/** Folder name, translated for the user's standard folders. */
function useDisplayName() {
  const { t } = useTranslation();
  return (r: Recent) => (r.kind && TRANSLATED.has(r.kind) ? t(`folders.${r.kind}`) : baseName(r.path));
}

function parentPath(path: string) {
  const i = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return i > 0 ? path.slice(0, i) : path;
}

/** "3 分钟前", "yesterday", … in the UI language. */
export function useAgo() {
  const { i18n } = useTranslation();
  const fmt = new Intl.RelativeTimeFormat(i18n.language, { numeric: "auto" });
  return (t: number) => {
    const s = (t - Date.now()) / 1000;
    for (const [unit, size] of [["year", 31536000], ["month", 2592000], ["day", 86400], ["hour", 3600], ["minute", 60]] as const) {
      if (Math.abs(s) >= size) return fmt.format(Math.round(s / size), unit);
    }
    return fmt.format(0, "minute");
  };
}

/** Which recent folders are reachable now (a drive may be unplugged). */
function useAvailable(recent: Recent[]) {
  const [ok, setOk] = useState<Map<string, boolean>>(new Map());
  const key = recent.map((r) => r.path).join("\n");
  useEffect(() => {
    let live = true;
    const paths = key ? key.split("\n") : [];
    void existingDirs(paths)
      .then((flags) => live && setOk(new Map(paths.map((p, i) => [p, flags[i]]))))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [key]);
  // Unknown until checked: treat as available.
  return (path: string) => ok.get(path) !== false;
}

interface ListProps {
  recent: Recent[];
  onOpen: (r: Recent) => void;
  /** Compact rows for the toolbar menu. */
  compact?: boolean;
}

export function RecentList({ recent, onOpen, compact }: ListProps) {
  const { t } = useTranslation();
  const ago = useAgo();
  const available = useAvailable(recent);
  const nameOf = useDisplayName();
  return (
    <ul className="flex flex-col">
      {recent.map((r) => {
        const ok = available(r.path);
        return (
          <li key={r.path} className="group relative">
            <button
              type="button"
              disabled={!ok}
              title={ok ? r.path : `${r.path}\n${t("recent.unavailable")}`}
              onClick={() => onOpen(r)}
              className={clsx(
                "flex w-full items-center gap-2.5 rounded-md px-2 text-left",
                compact ? "h-9" : "h-11",
                ok ? "hover:bg-surface" : "cursor-not-allowed opacity-45",
              )}
            >
              <Folder size={compact ? ICON.sm : ICON.md} className="shrink-0 text-text-tertiary" />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-sm text-text-primary">{nameOf(r)}</span>
                <span className="truncate text-2xs text-text-tertiary">
                  {parentPath(r.path)}
                  {r.recursive && ` · ${t("recent.subfolders")}`}
                </span>
              </span>
              <span className="shrink-0 pr-6 text-2xs text-text-tertiary">{ok ? ago(r.openedAt) : t("recent.unavailable")}</span>
            </button>
            <button
              type="button"
              aria-label={t("recent.remove")}
              title={t("recent.remove")}
              onClick={() => removeRecent(r.path)}
              className="absolute top-1/2 right-1.5 hidden -translate-y-1/2 rounded-sm p-0.5 text-text-tertiary group-hover:block hover:bg-card-active hover:text-text-primary"
            >
              <X size={ICON.sm} />
            </button>
          </li>
        );
      })}
    </ul>
  );
}

interface Props {
  recent: Recent[];
  onOpen: (r: Recent) => void;
  onPick: () => void;
  tipsBar?: React.ReactNode;
  /** 以下三项只有看图版传入 / Only the viewer passes the next three. */
  cards?: CardInfo[];
  /** 打开导卡窗口，空列表表示稍后再选来源 / Opens the import window; an empty list means no source chosen yet. */
  onIngest?: (sources: string[]) => void;
  onSettings?: () => void;
  /** 待复核的批次 / Batches to review. */
  review?: React.ReactNode;
}

export function Welcome({ recent, onOpen, onPick, tipsBar, cards = [], onIngest, onSettings, review }: Props) {
  const { t } = useTranslation();
  const ago = useAgo();
  const available = useAvailable(recent.slice(0, 1));
  const nameOf = useDisplayName();
  const [last, ...rest] = recent;
  const lastOk = last ? available(last.path) : false;

  return (
    <div
      data-tour="workbench-main"
      className="flex h-full flex-col items-center overflow-y-auto px-6 py-[8vh]"
    >
      <div className="flex w-full max-w-lg flex-col items-center gap-3 text-center">
        <Images size={ICON.hero} strokeWidth={1.5} className="text-text-tertiary" />
        <div className="text-lg font-semibold">{t("empty.title")}</div>
        <div className="text-sm text-text-secondary">{t("empty.hint")}</div>
        <div className="mt-2 flex flex-wrap items-center justify-center gap-2">
          <Button variant="primary" icon={FolderOpen} onClick={onPick}>
            {t("toolbar.openFolder")}
          </Button>
          {onIngest && (
            <Button icon={Download} onClick={() => onIngest([])}>
              {t("ingest.toolbarBtn")}
            </Button>
          )}
        </div>
      </div>

      {review && <div className="mt-10 w-full max-w-lg empty:hidden">{review}</div>}

      {onIngest && cards.length > 0 && (
        <section className="mt-10 flex w-full max-w-lg flex-col gap-2">
          <h2 className="px-1 text-xs font-semibold tracking-wide text-text-tertiary">{t("ingest.cardsTitle")}</h2>
          {cards.map((card) => (
            <div key={card.path} title={card.path} className="flex items-center gap-3 rounded-lg border border-border-color bg-surface px-4 py-2.5">
              <HardDrive size={ICON.md} className="shrink-0 text-select" />
              <span className="min-w-0 flex-1 truncate text-sm font-medium">{card.name}</span>
              <Button size="sm" onClick={() => onIngest([card.path])}>
                {t("ingest.importBtn")}
              </Button>
            </div>
          ))}
        </section>
      )}

      {last && (
        <div className="mt-10 flex w-full max-w-lg flex-col gap-6">
          <section className="flex flex-col gap-2">
            <h2 className="px-1 text-xs font-semibold tracking-wide text-text-tertiary">{t("recent.continue")}</h2>
            <button
              type="button"
              disabled={!lastOk}
              onClick={() => onOpen(last)}
              title={last.path}
              className={clsx(
                "flex items-center gap-3 rounded-lg border border-border-color bg-surface px-4 py-3 text-left transition-colors",
                lastOk ? "hover:border-accent/60 hover:bg-card-active" : "cursor-not-allowed opacity-45",
              )}
            >
              <History size={ICON.lg} className="shrink-0 text-text-secondary" />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-md font-semibold">{nameOf(last)}</span>
                <span className="truncate text-xs text-text-tertiary">
                  {last.path}
                  {last.recursive && ` · ${t("recent.subfolders")}`}
                </span>
              </span>
              <span className="flex shrink-0 flex-col items-end gap-1 text-2xs text-text-tertiary">
                {lastOk ? <Kbd>Enter</Kbd> : t("recent.unavailable")}
                <span>{ago(last.openedAt)}</span>
              </span>
            </button>
          </section>

          {rest.length > 0 && (
            <section className="flex flex-col gap-1">
              <div className="flex items-center px-1">
                <h2 className="text-xs font-semibold tracking-wide text-text-tertiary">{t("recent.title")}</h2>
                <button type="button" className="ml-auto text-2xs text-text-tertiary hover:text-text-primary" onClick={clearRecent}>
                  {t("recent.clear")}
                </button>
              </div>
              <RecentList recent={rest} onOpen={onOpen} />
            </section>
          )}
        </div>
      )}
      {(tipsBar || onSettings) && (
        <div className="mt-auto flex w-full max-w-lg flex-col items-center gap-2 pt-6">
          {tipsBar && <div className="w-full">{tipsBar}</div>}
          {onSettings && (
            <Button size="sm" variant="ghost" icon={Settings2} onClick={onSettings}>
              {t("toolbar.settings")}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
