import { useTranslation } from "react-i18next";
import { CheckCircle2, Crown, Feather, Flag as FlagIcon, Image, Inbox, Sparkles, X } from "lucide-react";
import clsx from "clsx";
import { Grid, type PickMods } from "../Grid";
import type { AestheticsFolder, Opened, SuperPickyFolder } from "../api";
import { toggleFolderCompleted, useCompletedFolders } from "../completedFolders";
import { LABELS, type Label } from "../marks";
import type { MediaFilter } from "../mediaFilter";
import type { SortOrder } from "../sortOrder";
import { Slider, Switch, ICON } from "../ui";

export type FlagFilter = "all" | "pick" | "unflagged" | "reject";
export type SpFocusFilter = "all" | "BEST" | "GOOD" | "BAD";
export type SpFlyingFilter = "all" | "flying" | "perched";
export type SpBirdFilter = "all" | "bird" | "nobird";
export type SpSort = "name" | "sharpness" | "aesthetic" | "rarity" | "beauty";

export interface SpFilter {
  species: string | null;
  pickedOnly: boolean;
  flying: SpFlyingFilter;
  focus: SpFocusFilter;
  bird: SpBirdFilter;
  sort: SpSort;
}

export const NO_SP_FILTER: SpFilter = {
  species: null,
  pickedOnly: false,
  flying: "all",
  focus: "all",
  bird: "all",
  sort: "name",
};

export function isSpFiltering(s: SpFilter) {
  return s.species !== null || s.pickedOnly || s.flying !== "all" || s.focus !== "all" || s.bird !== "all";
}

export type AeSort = "none" | "iaa" | "iqa";

export interface AestheticsFilter {
  minIaa: number | null;
  unscoredOnly: boolean;
  sort: AeSort;
}

export const NO_AE_FILTER: AestheticsFilter = {
  minIaa: null,
  unscoredOnly: false,
  sort: "none",
};

export function isAeFiltering(f: AestheticsFilter) {
  return f.minIaa !== null || f.unscoredOnly;
}

export interface Filter {
  minRating: number;
  flag: FlagFilter;
  labels: Label[];
  media: MediaFilter;
}

export const NO_FILTER: Filter = { minRating: 0, flag: "all", labels: [], media: "all" };

export function isFiltering(f: Filter) {
  return f.minRating > 0 || f.flag !== "all" || f.labels.length > 0 || f.media !== "all";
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
  sortOrder: SortOrder;
  onSortOrder: (o: SortOrder) => void;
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
  /** SuperPicky database results when `.superpicky/report.db` is detected. */
  sp?: SuperPickyFolder | null;
  spFilter?: SpFilter;
  onSpFilter?: (f: SpFilter) => void;
  spSpecies?: [string, number][];
  /** Launch or restore the SuperPicky runner for the current folder. */
  onRunSuperPicky?: () => void;
  spRunning?: boolean;
  spProgressPct?: number;
  /** Q-ReAlign aesthetics results when `.birdsville/aesthetics.db` is detected. */
  aesthetics?: AestheticsFolder | null;
  aeFilter?: AestheticsFilter;
  onAeFilter?: (f: AestheticsFilter) => void;
  onRunAesthetics?: () => void;
  aeRunning?: boolean;
  aeProgressPct?: number;
  /** Transient status-bar notice (e.g. externally reloaded XMP marks). */
  statusNotice?: string | null;
}

export function GridPanel(p: Props) {
  const { t } = useTranslation();
  const { folder, filter, onFilter } = p;
  const completedFolders = useCompletedFolders();
  const normRoot = folder.root.replace(/[\\/]+$/, "") || (folder.root.includes("\\") ? "\\" : "/");
  const isCompleted = completedFolders.has(normRoot);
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
      <div className="flex shrink-0 flex-wrap items-center whitespace-nowrap gap-x-4 gap-y-2 border-b border-border-color px-3.5 py-2">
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
            <Inbox size={ICON.sm} />
            <span>{t("batches.pendingHint", { count: p.pendingBatches })}</span>
          </button>
        ) : null}
        <Switch checked={p.recursive} onChange={p.onRecursive} label={t("toolbar.subfolders")} />
        <button
          type="button"
          aria-pressed={isCompleted}
          title={isCompleted ? t("folders.unmarkDone") : t("folders.markDone")}
          onClick={() => toggleFolderCompleted(folder.root)}
          className={clsx(
            "flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium transition-colors",
            isCompleted
              ? "bg-success/20 text-success hover:bg-success/30"
              : "border border-border-color text-text-secondary hover:bg-surface hover:text-text-primary",
          )}
        >
          <CheckCircle2 size={ICON.sm} className={isCompleted ? "text-success" : "text-text-tertiary"} />
          <span>{isCompleted ? t("folders.doneBadge") : t("folders.markDoneShort")}</span>
        </button>
        {p.onRunSuperPicky && (
          <button
            type="button"
            onClick={p.onRunSuperPicky}
            className={clsx(
              "flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium transition-colors",
              p.spRunning
                ? "bg-select/25 text-white hover:bg-select/35"
                : "border border-border-color text-text-secondary hover:bg-surface hover:text-text-primary",
            )}
          >
            <Sparkles size={ICON.sm} className={p.spRunning ? "animate-pulse text-select" : "text-select"} />
            <span>
              {p.spRunning && p.spProgressPct !== undefined
                ? `${t("spRun.gridBtn")} ${p.spProgressPct}%`
                : t("spRun.gridBtn")}
            </span>
          </button>
        )}
        {p.onRunAesthetics && (
          <button
            type="button"
            onClick={p.onRunAesthetics}
            className={clsx(
              "flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium transition-colors",
              p.aeRunning
                ? "bg-warning/25 text-warning hover:bg-warning/35"
                : "border border-border-color text-text-secondary hover:bg-surface hover:text-text-primary",
            )}
          >
            <Sparkles size={ICON.sm} className={p.aeRunning ? "animate-pulse text-warning" : "text-warning"} />
            <span>
              {p.aeRunning && p.aeProgressPct !== undefined
                ? `${t("aesthetics.gridBtn")} ${p.aeProgressPct}%`
                : t("aesthetics.gridBtn")}
            </span>
          </button>
        )}

        <div className="ml-auto flex flex-wrap items-center justify-end gap-x-3 gap-y-2 text-xs text-text-secondary">
          <span>{t("filter.title")}</span>
          <div className="flex rounded-md bg-bg-primary p-0.5" role="group" aria-label={t("filter.media.all")}>
            {(["all", "photos", "videos"] as MediaFilter[]).map((m) => (
              <button
                key={m}
                type="button"
                aria-pressed={filter.media === m}
                onClick={() => onFilter({ ...filter, media: m })}
                className={clsx(
                  "flex h-6 items-center rounded-sm px-2 text-xs transition-colors",
                  filter.media === m ? "bg-card-active text-text-primary" : "text-text-secondary hover:text-text-primary",
                )}
              >
                {t(`filter.media.${m}`)}
              </button>
            ))}
          </div>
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
            {flagBtn("pick", <FlagIcon size={ICON.sm} />, t("filter.picks"))}
            {flagBtn("unflagged", t("filter.unflaggedShort"), t("filter.unflagged"))}
            {flagBtn("reject", <X size={ICON.sm} />, t("filter.rejects"))}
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
          <select
            value={p.sortOrder}
            onChange={(e) => p.onSortOrder(e.target.value as SortOrder)}
            aria-label={t("sort.label")}
            title={t("sort.label")}
            className={clsx(
              "h-6 rounded bg-bg-primary px-1.5 text-xs text-text-primary outline-none ring-1 ring-border-color focus:ring-accent",
              p.sp && p.spFilter && p.spFilter.sort !== "name" && "opacity-60",
            )}
          >
            <option value="name">{t("sort.name")}</option>
            <option value="time">{t("sort.time")}</option>
          </select>
        </div>
      </div>

      {p.sp && p.spFilter && p.onSpFilter && (
        <div className="flex shrink-0 flex-wrap items-center gap-x-2.5 gap-y-1.5 border-b border-border-color bg-bg-primary/40 px-3.5 py-1.5 text-xs text-text-secondary">
          <span className="inline-flex items-center gap-1 font-semibold text-success" title={p.sp.dbPath}>
            <Sparkles size={ICON.sm} />
            SuperPicky
            <span className="tabular font-normal text-text-tertiary">({p.sp.matched})</span>
          </span>

          {p.spSpecies && p.spSpecies.length > 0 && (
            <select
              value={p.spFilter.species ?? ""}
              onChange={(e) => p.onSpFilter!({ ...p.spFilter!, species: e.target.value || null })}
              className="h-6 max-w-[11.25rem] rounded bg-bg-secondary px-1.5 text-xs text-text-primary outline-none ring-1 ring-border-color focus:ring-accent"
            >
              <option value="">{t("sp.allSpecies")}</option>
              {p.spSpecies.map(([name, cnt]) => (
                <option key={name} value={name}>
                  {name} ({cnt})
                </option>
              ))}
            </select>
          )}

          <button
            type="button"
            aria-pressed={p.spFilter.pickedOnly}
            onClick={() => p.onSpFilter!({ ...p.spFilter!, pickedOnly: !p.spFilter!.pickedOnly })}
            className={clsx(
              "inline-flex h-6 items-center gap-1 rounded px-2 transition-colors",
              p.spFilter.pickedOnly ? "bg-warning/20 text-warning" : "bg-bg-secondary text-text-secondary hover:text-text-primary",
            )}
          >
            <Crown size={ICON.xs} />
            <span>{t("sp.picked")}</span>
          </button>

          <button
            type="button"
            aria-pressed={p.spFilter.flying === "flying"}
            onClick={() =>
              p.onSpFilter!({
                ...p.spFilter!,
                flying: p.spFilter!.flying === "flying" ? "all" : "flying",
              })
            }
            className={clsx(
              "inline-flex h-6 items-center gap-1 rounded px-2 transition-colors",
              p.spFilter.flying === "flying" ? "bg-info/20 text-info" : "bg-bg-secondary text-text-secondary hover:text-text-primary",
            )}
          >
            <Feather size={ICON.xs} />
            <span>{t("sp.flying")}</span>
          </button>

          <div className="flex rounded bg-bg-secondary p-0.5">
            {(["all", "BEST", "GOOD", "BAD"] as SpFocusFilter[]).map((fk) => (
              <button
                key={fk}
                type="button"
                onClick={() => p.onSpFilter!({ ...p.spFilter!, focus: fk })}
                className={clsx(
                  "h-5 rounded-sm px-1.5 text-xs transition-colors",
                  p.spFilter!.focus === fk ? "bg-card-active text-text-primary" : "text-text-tertiary hover:text-text-primary",
                )}
              >
                {fk === "all"
                  ? t("sp.focusAll")
                  : fk === "BEST"
                    ? t("sp.focusBest")
                    : fk === "GOOD"
                      ? t("sp.focusGood")
                      : t("sp.focusBad")}
              </button>
            ))}
          </div>

          <div className="flex rounded bg-bg-secondary p-0.5">
            {(["all", "bird", "nobird"] as SpBirdFilter[]).map((bk) => (
              <button
                key={bk}
                type="button"
                onClick={() => p.onSpFilter!({ ...p.spFilter!, bird: bk })}
                className={clsx(
                  "h-5 rounded-sm px-1.5 text-xs transition-colors",
                  p.spFilter!.bird === bk ? "bg-card-active text-text-primary" : "text-text-tertiary hover:text-text-primary",
                )}
              >
                {bk === "all" ? t("sp.birdAll") : bk === "bird" ? t("sp.hasBird") : t("sp.noBird")}
              </button>
            ))}
          </div>

          <div className="ml-auto flex items-center gap-2">
            <select
              value={p.spFilter.sort}
              onChange={(e) => p.onSpFilter!({ ...p.spFilter!, sort: e.target.value as SpSort })}
              aria-label={t("sp.sort")}
              className="h-6 rounded bg-bg-secondary px-1.5 text-xs text-text-primary outline-none ring-1 ring-border-color focus:ring-accent"
            >
              <option value="name">{t("sp.sortName")}</option>
              <option value="sharpness">{t("sp.sortSharpness")}</option>
              <option value="aesthetic">{t("sp.sortAesthetic")}</option>
              <option value="rarity">{t("sp.sortRarity")}</option>
              <option value="beauty">{t("sp.sortBeauty")}</option>
            </select>
            {isSpFiltering(p.spFilter) && (
              <button
                type="button"
                className="text-text-secondary underline-offset-2 hover:underline"
                onClick={() => p.onSpFilter!({ ...NO_SP_FILTER, sort: p.spFilter!.sort })}
              >
                {t("filter.clear")}
              </button>
            )}
          </div>
        </div>
      )}

      {p.aesthetics && p.aeFilter && p.onAeFilter && (
        <div className="flex shrink-0 flex-wrap items-center gap-x-2.5 gap-y-1.5 border-b border-border-color bg-bg-primary/40 px-3.5 py-1.5 text-xs text-text-secondary">
          <span className="inline-flex items-center gap-1 font-semibold text-warning" title={p.aesthetics.dbPath}>
            <Sparkles size={ICON.sm} />
            Q-ReAlign
            <span className="tabular font-normal text-text-tertiary">({p.aesthetics.matched})</span>
          </span>

          <div className="flex rounded bg-bg-secondary p-0.5">
            {[
              { key: "all", label: t("aesthetics.filterAll"), min: null, unscored: false },
              { key: "65", label: t("aesthetics.filterGe65"), min: 65, unscored: false },
              { key: "70", label: t("aesthetics.filterGe70"), min: 70, unscored: false },
              { key: "75", label: t("aesthetics.filterGe75"), min: 75, unscored: false },
              { key: "80", label: t("aesthetics.filterGe80"), min: 80, unscored: false },
              { key: "unscored", label: t("aesthetics.filterUnscored"), min: null, unscored: true },
            ].map((opt) => {
              const active =
                p.aeFilter!.unscoredOnly === opt.unscored &&
                p.aeFilter!.minIaa === opt.min;
              return (
                <button
                  key={opt.key}
                  type="button"
                  onClick={() =>
                    p.onAeFilter!({
                      ...p.aeFilter!,
                      minIaa: opt.min,
                      unscoredOnly: opt.unscored,
                    })
                  }
                  className={clsx(
                    "h-5 rounded-sm px-1.5 text-xs transition-colors",
                    active ? "bg-card-active text-text-primary" : "text-text-tertiary hover:text-text-primary",
                  )}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          <div className="ml-auto flex items-center gap-2">
            <select
              value={p.aeFilter.sort}
              onChange={(e) => p.onAeFilter!({ ...p.aeFilter!, sort: e.target.value as AeSort })}
              aria-label={t("aesthetics.sortLabel")}
              className="h-6 rounded bg-bg-secondary px-1.5 text-xs text-text-primary outline-none ring-1 ring-border-color focus:ring-accent"
            >
              <option value="none">{t("aesthetics.sortNone")}</option>
              <option value="iaa">{t("aesthetics.sortIaa")}</option>
              <option value="iqa">{t("aesthetics.sortIqa")}</option>
            </select>
            {isAeFiltering(p.aeFilter) && (
              <button
                type="button"
                className="text-text-secondary underline-offset-2 hover:underline"
                onClick={() => p.onAeFilter!({ ...NO_AE_FILTER, sort: p.aeFilter!.sort })}
              >
                {t("filter.clear")}
              </button>
            )}
          </div>
        </div>
      )}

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
          spRecords={p.sp?.records ?? null}
          aestheticsRecords={p.aesthetics?.records ?? null}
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
        {p.statusNotice && <span className="text-success">{p.statusNotice}</span>}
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
