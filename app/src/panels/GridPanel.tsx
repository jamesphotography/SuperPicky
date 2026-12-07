import { useTranslation } from "react-i18next";
import { Flag as FlagIcon, Image, Inbox, X } from "lucide-react";
import clsx from "clsx";
import { Grid, type PickMods } from "../Grid";
import type { Opened } from "../api";
import { LABELS, type Label } from "../marks";
import { Slider, Switch } from "../ui";

export type FlagFilter = "all" | "pick" | "unflagged" | "reject";

export interface Filter {
  minRating: number;
  flag: FlagFilter;
  labels: Label[];
}

export const NO_FILTER: Filter = { minRating: 0, flag: "all", labels: [] };

export function isFiltering(f: Filter) {
  return f.minRating > 0 || f.flag !== "all" || f.labels.length > 0;
}

export interface Counts {
  rated: number;
  picks: number;
  rejects: number;
}

interface Props {
  folder: Opened;
  items: number[];
  counts: Counts;
  filter: Filter;
  onFilter: (f: Filter) => void;
  recursive: boolean;
  onRecursive: (v: boolean) => void;
  cellSize: number;
  onCellSize: (v: number) => void;
  scrollRef: React.RefObject<HTMLDivElement | null>;
  selected: number | null;
  selectedPos: number;
  selection: ReadonlySet<number>;
  onPick: (idx: number, mods: PickMods) => void;
  onContext: (idx: number, x: number, y: number) => void;
  onOpen: (idx: number) => void;
  onColumns: (cols: number) => void;
  marksVersion: number;
  onThumbLoaded: (idx: number) => void;
  onFirstScreen: (count: number) => void;
  /** Number of pending staging batches originating from this folder. */
  pendingBatches?: number;
  onOpenBatches?: () => void;
}

export function GridPanel(p: Props) {
  const { t } = useTranslation();
  const { folder, filter, onFilter } = p;
  const folderName = folder.kind
    ? t(`folders.${folder.kind}`)
    : (folder.root.split(/[\\/]/).filter(Boolean).pop() ?? folder.root);
  const paired = folder.entries.some((e) => e.sidecars.length > 0);

  const flagBtn = (id: FlagFilter, label: React.ReactNode, title: string) => (
    <button
      type="button"
      title={title}
      aria-pressed={filter.flag === id}
      onClick={() => onFilter({ ...filter, flag: filter.flag === id ? "all" : id })}
      className={clsx(
        "flex h-6 items-center gap-1 rounded-sm px-2 text-xs transition-colors",
        filter.flag === id ? "bg-card-active text-text-primary" : "text-text-secondary hover:text-text-primary",
      )}
    >
      {label}
    </button>
  );

  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b border-border-color px-3.5 py-2">
        <div className="flex min-w-0 items-baseline gap-2" title={folder.root}>
          <span className="truncate text-md font-semibold">{folderName}</span>
          <span className="tabular shrink-0 text-sm text-text-secondary">
            {t("grid.items", { count: folder.entries.length })}
            {paired && ` · ${t("grid.paired")}`}
          </span>
        </div>
        {p.pendingBatches && p.pendingBatches > 0 && p.onOpenBatches ? (
          <button
            type="button"
            onClick={p.onOpenBatches}
            className="flex items-center gap-1 rounded-full bg-select/20 px-2.5 py-0.5 text-xs font-medium text-text-primary hover:bg-select/30"
          >
            <Inbox size={12} />
            <span>{t("batches.pendingHint", { count: p.pendingBatches })}</span>
          </button>
        ) : null}
        <Switch checked={p.recursive} onChange={p.onRecursive} label={t("toolbar.subfolders")} />

        <div className="ml-auto flex items-center gap-3 text-xs text-text-secondary">
          <span>{t("filter.title")}</span>
          <div className="flex items-center" role="group" aria-label={t("filter.rating")}>
            {[1, 2, 3, 4, 5].map((n) => (
              <button
                key={n}
                type="button"
                aria-label={t("filter.atLeast", { count: n })}
                title={t("filter.atLeast", { count: n })}
                onClick={() => onFilter({ ...filter, minRating: filter.minRating === n ? 0 : n })}
                className={clsx("px-px text-md leading-none", n <= filter.minRating ? "text-star" : "text-text-tertiary/40 hover:text-text-tertiary")}
              >
                ★
              </button>
            ))}
          </div>
          <div className="flex rounded-md bg-bg-primary p-0.5">
            {flagBtn("pick", <FlagIcon size={12} />, t("filter.picks"))}
            {flagBtn("unflagged", t("filter.unflaggedShort"), t("filter.unflagged"))}
            {flagBtn("reject", <X size={13} />, t("filter.rejects"))}
          </div>
          <div className="flex gap-1" role="group" aria-label={t("info.label")}>
            {LABELS.map((l) => {
              const on = filter.labels.includes(l);
              return (
                <button
                  key={l}
                  type="button"
                  title={t(`labels.${l}`)}
                  aria-pressed={on}
                  onClick={() =>
                    onFilter({ ...filter, labels: on ? filter.labels.filter((x) => x !== l) : [...filter.labels, l] })
                  }
                  className={clsx(`label-${l} h-3 w-3 rounded-[3px]`, on ? "ring-2 ring-accent ring-offset-1 ring-offset-bg-secondary" : "opacity-40 hover:opacity-80")}
                />
              );
            })}
          </div>
          {isFiltering(filter) && (
            <button type="button" className="text-text-secondary underline-offset-2 hover:underline" onClick={() => onFilter(NO_FILTER)}>
              {t("filter.clear")}
            </button>
          )}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto [contain:strict]" ref={p.scrollRef}>
        <Grid
          generation={folder.generation}
          entries={folder.entries}
          items={p.items}
          cellSize={p.cellSize}
          scrollRef={p.scrollRef}
          selected={p.selected}
          selectedPos={p.selectedPos}
          selection={p.selection}
          onPick={p.onPick}
          onContext={p.onContext}
          onOpen={p.onOpen}
          onColumns={p.onColumns}
          marksVersion={p.marksVersion}
          onThumbLoaded={p.onThumbLoaded}
          onFirstScreen={p.onFirstScreen}
        />
        {p.items.length === 0 && (
          <div className="p-10 text-center text-sm text-text-tertiary">{t("filter.empty")}</div>
        )}
      </div>

      <footer className="tabular flex h-8 shrink-0 items-center gap-4 border-t border-border-color px-3.5 text-xs text-text-secondary">
        <span>
          {p.selectedPos >= 0
            ? t("status.position", { pos: p.selectedPos + 1, total: p.items.length })
            : t("status.shown", { shown: p.items.length, total: folder.entries.length })}
        </span>
        {p.selection.size > 1 && <span className="text-text-primary">{t("status.selectedCount", { count: p.selection.size })}</span>}
        <span>{t("status.rated", { count: p.counts.rated })}</span>
        <span className="text-pick">{t("status.picks", { count: p.counts.picks })}</span>
        <span className="text-reject">{t("status.rejects", { count: p.counts.rejects })}</span>
        <Slider
          className="ml-auto w-32"
          label={t("toolbar.thumbSize")}
          min={140}
          max={480}
          step={10}
          value={p.cellSize}
          onChange={p.onCellSize}
          iconMin={Image}
          iconMax={Image}
        />
      </footer>
    </div>
  );
}
