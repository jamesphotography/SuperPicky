import { useTranslation } from "react-i18next";
import {
  Check,
  CheckCircle2,
  ChevronDown,
  Film,
  Flag as FlagIcon,
  FolderTree,
  Grid2x2,
  Grid3x3,
  Image,
  Search,
  Inbox,
  LayoutGrid,
  Minus,
  RotateCcw,
  SlidersHorizontal,
  X,
} from "lucide-react";
import clsx from "clsx";
import {
  BirdCropButton,
  CullingFilters,
  CullingMoreFilters,
  CullingSortSelect,
  RunCullingButton,
} from "@culling";
import { BurstStackButton, type BurstStackControlProps } from "../BurstStackPopover";
import type { StackedTile } from "../burstStack";
import { Grid, type PickMods } from "../Grid";
import type { AestheticsFolder, Opened, SuperPickyFolder } from "../api";
import type { AestheticsFilter, SpFilter } from "../culling/filter";
import { toggleFolderCompleted, useCompletedFolders } from "../completedFolders";
import { LABELS, type Label } from "../marks";
import type { MediaFilter } from "../mediaFilter";
import {
  RATING_OPS,
  isRatingFiltering,
  isUnratedOnlyFilter,
  matchesRating,
  toggleStarRating,
  type RatingOp,
} from "../ratingFilter";
import { useSettings } from "../settings";
import type { SortOrder } from "../sortOrder";
import { Popover, Slider, ICON } from "../ui";
import { GridActionButton } from "./GridActionButton";

export { isRatingFiltering, matchesRating, toggleStarRating, RATING_OPS, type RatingOp };

export type FlagFilter = "all" | "pick" | "unflagged" | "reject";

export interface Filter {
  /** 星级比较符（默认 ≥）/ Rating comparison operator (defaults to >=). */
  ratingOp: RatingOp;
  /** 目标星级 0–5；ratingOp === "gte" 且 rating === 0 表示不按星级筛选。/ Target rating 0–5; gte + 0 means unfiltered. */
  rating: number;
  flag: FlagFilter;
  labels: Label[];
  media: MediaFilter;
  /** 只看还没看过的，用在待复核的批次里 / Only photos not seen yet, in a batch to review. */
  unseen: boolean;
}

export const NO_FILTER: Filter = { ratingOp: "gte", rating: 0, flag: "all", labels: [], media: "all", unseen: false };

export function isFiltering(f: Filter) {
  return isRatingFiltering(f) || f.flag !== "all" || f.labels.length > 0 || f.media !== "all" || f.unseen;
}

export interface Counts {
  rated: number;
  picks: number;
  rejects: number;
}

export interface GridPanelProps {
  folder: Opened;
  items: number[];
  counts: Counts;
  filter: Filter;
  onFilter: (f: Filter) => void;
  sortOrder: SortOrder;
  onSortOrder: (o: SortOrder) => void;
  /** 排序已在顶栏时不再显示 / Set when the top bar already has the sort order. */
  hideSort?: boolean;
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
  /** Lightroom-style 4-column metadata filter toggle + dropdown slot. */
  metaFilterOpen?: boolean;
  metaFilterActive?: boolean;
  onToggleMetaFilter?: () => void;
  metaFilterSlot?: React.ReactNode;
  /** Native burst-stack controls & per-tile metadata. */
  burstControl?: Omit<BurstStackControlProps, "showLabel">;
  stackTiles?: readonly StackedTile[] | null;
  onToggleStack?: (stackId: string) => void;
  /** Override display name & hide folder-only controls when viewing a virtual collection. */
  collectionTitle?: string | null;
  /** Entry indices currently in the Quick Collection (B). */
  inQuickCollection?: ReadonlySet<number>;
}

export function GridPanel(p: GridPanelProps) {
  const { t } = useTranslation();
  const { folder, filter, onFilter } = p;
  const { showToolbarLabels, gridBirdCrop } = useSettings();
  const completedFolders = useCompletedFolders();
  const normRoot = folder.root.replace(/[\\/]+$/, "") || (folder.root.includes("\\") ? "\\" : "/");
  const isCompleted = completedFolders.has(normRoot);
  const isCollection = Boolean(p.collectionTitle);
  const folderName = p.collectionTitle
    ? p.collectionTitle
    : folder.kind
      ? t(`folders.${folder.kind}`)
      : (folder.root.split(/[\\/]/).filter(Boolean).pop() ?? folder.root);
  const paired = folder.entries.some((e) => e.sidecars.length > 0);
  const folderTitle = isCollection
    ? `${folderName} · ${t("grid.items", { count: folder.entries.length })}`
    : paired
      ? `${folder.root} · ${t("grid.items", { count: folder.entries.length })} · ${t("grid.paired")}`
      : `${folder.root} · ${t("grid.items", { count: folder.entries.length })}`;

  const flagBtn = (id: FlagFilter, icon: React.ReactNode, shortLabel: string, title: string) => (
    <button
      type="button"
      title={title}
      aria-label={title}
      aria-pressed={filter.flag === id}
      onClick={() => onFilter({ ...filter, flag: filter.flag === id ? "all" : id })}
      className={clsx(
        "flex items-center justify-center rounded-sm transition-colors",
        showToolbarLabels ? "flex-col gap-0.5 px-1.5 py-0.5" : "h-6 w-6",
        filter.flag === id ? "bg-card-active text-text-primary" : "text-text-secondary hover:text-text-primary",
      )}
    >
      {icon}
      {showToolbarLabels && <span className="text-2xs leading-none">{shortLabel}</span>}
    </button>
  );

  const mediaIcons: Record<MediaFilter, React.ReactNode> = {
    all: <LayoutGrid size={ICON.sm} />,
    photos: <Image size={ICON.sm} />,
    videos: <Film size={ICON.sm} />,
  };
  const hasVideos = folder.entries.some((e) => e.isVideo);
  const showMediaFilter = hasVideos || filter.media !== "all";
  const moreFilterCount =
    filter.labels.length +
    (p.sp && p.spFilter
      ? (p.spFilter.focus !== "all" ? 1 : 0) + (p.spFilter.bird !== "all" ? 1 : 0)
      : 0);

  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 flex-wrap items-center whitespace-nowrap gap-x-2.5 gap-y-1.5 border-b border-border-color px-3 py-1.5">
        {/* Left: folder title + compact count + icon-first folder actions */}
        <div className="flex min-w-0 items-baseline gap-1.5" title={folderTitle}>
          <span className="max-w-[12rem] truncate text-md font-semibold">{folderName}</span>
          <span className="tabular shrink-0 text-xs text-text-tertiary">
            {folder.entries.length}
          </span>
        </div>

        <div className="flex items-center gap-0.5">
          {p.pendingBatches && p.pendingBatches > 0 && p.onOpenBatches
            ? <GridActionButton
                icon={<Inbox size={ICON.sm} className="text-select" />}
                label={t("batches.pendingHint", { count: p.pendingBatches })}
                title={t("batches.pendingHint", { count: p.pendingBatches })}
                active
                activeCls="bg-select/20 text-text-primary hover:bg-select/30"
                badge={String(p.pendingBatches)}
                onClick={p.onOpenBatches}
              />
            : null}
          {!isCollection && (
            <GridActionButton
              icon={<FolderTree size={ICON.sm} />}
              label={t("toolbar.subfolders")}
              title={t("toolbar.subfolders")}
              active={p.recursive}
              activeCls="bg-select/20 text-select hover:bg-select/30"
              onClick={() => p.onRecursive(!p.recursive)}
            />
          )}
          {!isCollection && (
            <GridActionButton
              icon={<CheckCircle2 size={ICON.sm} className={isCompleted ? "text-success" : undefined} />}
              label={isCompleted ? t("folders.doneBadge") : t("folders.markDoneShort")}
              title={isCompleted ? t("folders.unmarkDone") : t("folders.markDone")}
              active={isCompleted}
              activeCls="bg-success/20 text-success hover:bg-success/30"
              onClick={() => toggleFolderCompleted(folder.root)}
            />
          )}
          {p.onToggleMetaFilter && (
            <GridActionButton
              icon={
                <Search
                  size={ICON.sm}
                  className={p.metaFilterOpen || p.metaFilterActive ? "text-select" : undefined}
                />
              }
              label={t("keys.metaFilter")}
              title={t("metaFilter.toolbarBtn")}
              active={Boolean(p.metaFilterOpen || p.metaFilterActive)}
              activeCls="bg-select/20 text-select hover:bg-select/30"
              badge={p.metaFilterActive ? String(p.items.length) : undefined}
              onClick={p.onToggleMetaFilter}
            />
          )}
          <BirdCropButton sp={p.sp} />
          {p.burstControl && <BurstStackButton {...p.burstControl} showLabel={showToolbarLabels} />}
          <RunCullingButton onRun={p.onRunSuperPicky} running={p.spRunning} percent={p.spProgressPct} />
        </div>

        {/* Right: compact media (when videos exist), rating, flag, more filters popover + unified sort */}
        <div className="ml-auto flex flex-wrap items-center justify-end gap-x-2 gap-y-1.5 text-xs text-text-secondary">
          {showMediaFilter && (
            <div className="flex rounded-md bg-bg-primary p-0.5" role="group" aria-label={t("filter.media.all")}>
              {(["all", "photos", "videos"] as MediaFilter[]).map((m) => (
                <button
                  key={m}
                  type="button"
                  title={t(`filter.media.${m}`)}
                  aria-label={t(`filter.media.${m}`)}
                  aria-pressed={filter.media === m}
                  onClick={() => onFilter({ ...filter, media: m })}
                  className={clsx(
                    "flex items-center justify-center rounded-sm transition-colors",
                    showToolbarLabels ? "flex-col gap-0.5 px-1.5 py-0.5" : "h-6 w-6",
                    filter.media === m ? "bg-card-active text-text-primary" : "text-text-secondary hover:text-text-primary",
                  )}
                >
                  {mediaIcons[m]}
                  {showToolbarLabels && <span className="text-2xs leading-none">{t(`filter.media.${m}`)}</span>}
                </button>
              ))}
            </div>
          )}
          {/* 顶栏也有一排打星的星星，这里写明是筛选 / The top bar has rating stars too, so say these filter. */}
          {p.hideSort && <span className="text-text-tertiary">{t("filter.title")}</span>}
          {(() => {
            const ratingActive = isRatingFiltering(filter);
            const opSymbol = RATING_OPS.find((item) => item.op === filter.ratingOp)?.symbol ?? "=";
            const starLabel = (n: number) =>
              filter.ratingOp === "eq"
                ? t("filter.equalTo", { count: n })
                : filter.ratingOp === "lte"
                  ? t("filter.atMost", { count: n })
                  : t("filter.atLeast", { count: n });
            const isUnratedOnly = isUnratedOnlyFilter(filter);
            const opTitle = isUnratedOnly
              ? t("filter.unratedOnly")
              : `${t("filter.ratingOp")}: ${t(`filter.op.${filter.ratingOp}`)}`;
            const triggerText = isUnratedOnly ? `${opSymbol}0` : opSymbol;
            return (
              <div
                className="flex h-6 items-center gap-0.5 rounded-md bg-bg-primary px-1"
                role="group"
                aria-label={t("filter.rating")}
              >
                <Popover
                  compact
                  align="left"
                  trigger={(open, toggle) => (
                    <button
                      type="button"
                      title={opTitle}
                      aria-label={opTitle}
                      aria-expanded={open}
                      aria-haspopup="menu"
                      onClick={toggle}
                      className={clsx(
                        "flex h-5 items-center gap-0.5 rounded-sm px-1 text-xs font-medium leading-none transition-colors",
                        open || ratingActive
                          ? "bg-card-active text-star"
                          : "text-text-secondary hover:bg-surface hover:text-text-primary",
                      )}
                    >
                      <span>{triggerText}</span>
                      <ChevronDown size={ICON.xs} className="opacity-70" />
                    </button>
                  )}
                >
                  {(close) => (
                    <div className="flex flex-col gap-0.5 text-xs" role="menu" aria-label={t("filter.ratingOp")}>
                      {RATING_OPS.map(({ op, symbol }) => {
                        const selected = filter.ratingOp === op && !isUnratedOnly;
                        return (
                          <button
                            key={op}
                            type="button"
                            role="menuitemradio"
                            aria-checked={selected}
                            onClick={() => {
                              onFilter({ ...filter, ratingOp: op });
                              close();
                            }}
                            className={clsx(
                              "flex items-center gap-2 rounded px-2 py-1 text-left transition-colors",
                              selected
                                ? "bg-card-active text-text-primary"
                                : "text-text-secondary hover:bg-surface hover:text-text-primary",
                            )}
                          >
                            <span className="w-3 text-center font-mono text-sm leading-none">{symbol}</span>
                            <span className="flex-1 whitespace-nowrap">{t(`filter.op.${op}`)}</span>
                            {selected && <Check size={ICON.xs} className="text-accent" />}
                          </button>
                        );
                      })}
                      <div className="my-0.5 border-t border-border-color" />
                      <button
                        type="button"
                        role="menuitemradio"
                        aria-checked={isUnratedOnly}
                        onClick={() => {
                          onFilter({ ...filter, ratingOp: "unrated", rating: 0 });
                          close();
                        }}
                        className={clsx(
                          "flex items-center gap-2 rounded px-2 py-1 text-left transition-colors",
                          isUnratedOnly
                            ? "bg-card-active text-text-primary"
                            : "text-text-secondary hover:bg-surface hover:text-text-primary",
                        )}
                      >
                        <span className="w-3 text-center font-mono text-xs leading-none">0</span>
                        <span className="flex-1 whitespace-nowrap">{t("filter.unratedOnly")}</span>
                        {isUnratedOnly && <Check size={ICON.xs} className="text-accent" />}
                      </button>
                    </div>
                  )}
                </Popover>
                {[1, 2, 3, 4, 5].map((n) => (
                  <button
                    key={n}
                    type="button"
                    aria-label={starLabel(n)}
                    title={starLabel(n)}
                    onClick={() => onFilter(toggleStarRating(filter, n))}
                    className={clsx(
                      "px-px text-md leading-none",
                      n <= filter.rating ? "text-star" : "text-text-tertiary/40 hover:text-text-tertiary",
                    )}
                  >
                    ★
                  </button>
                ))}
              </div>
            );
          })()}
          <div className="flex rounded-md bg-bg-primary p-0.5">
            {flagBtn("pick", <FlagIcon size={ICON.sm} />, t("info.pick"), t("filter.picks"))}
            {flagBtn("unflagged", <Minus size={ICON.sm} />, t("filter.unflaggedShort"), t("filter.unflagged"))}
            {flagBtn("reject", <X size={ICON.sm} />, t("info.reject"), t("filter.rejects"))}
          </div>
          {folder.review && (
            <button
              type="button"
              title={t("review.unseenOnly")}
              aria-pressed={filter.unseen}
              onClick={() => onFilter({ ...filter, unseen: !filter.unseen })}
              className={clsx(
                "h-6 rounded-md px-2 transition-colors",
                filter.unseen ? "bg-card-active text-text-primary" : "bg-bg-primary text-text-secondary hover:text-text-primary",
              )}
            >
              {t("review.unseen")}
            </button>
          )}
          <Popover
            align="right"
            className="w-64 space-y-3"
            trigger={(open, toggle) => (
              <button
                type="button"
                title={t("filter.more")}
                aria-label={t("filter.more")}
                aria-expanded={open}
                onClick={toggle}
                className={clsx(
                  "flex items-center justify-center gap-1 rounded-md transition-colors",
                  showToolbarLabels ? "flex-col gap-0.5 px-1.5 py-0.5" : "h-6 px-1.5",
                  moreFilterCount > 0 || open
                    ? "bg-select/20 text-select hover:bg-select/30"
                    : "bg-bg-primary text-text-secondary hover:text-text-primary",
                )}
              >
                <span className="flex items-center gap-1">
                  <SlidersHorizontal size={ICON.xs} />
                  {moreFilterCount > 0 && (
                    <span className="tabular text-2xs font-medium leading-none">{moreFilterCount}</span>
                  )}
                </span>
                {showToolbarLabels && <span className="text-2xs leading-none">{t("filter.more")}</span>}
              </button>
            )}
          >
            <div className="space-y-1.5">
              <div className="text-2xs font-medium text-text-tertiary">{t("info.label")}</div>
              <div className="flex items-center gap-2" role="group" aria-label={t("info.label")}>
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
                      className={clsx(
                        `label-${l} h-4 flex-1 rounded-sm transition-opacity`,
                        on ? "opacity-100 ring-2 ring-accent ring-offset-2 ring-offset-bg-secondary" : "opacity-45 hover:opacity-85",
                      )}
                    />
                  );
                })}
              </div>
            </div>
            {p.sp && p.spFilter && p.onSpFilter && (
              <CullingMoreFilters filter={p.spFilter} onFilter={p.onSpFilter} />
            )}
          </Popover>
          {isFiltering(filter) && (
            <button
              type="button"
              title={t("filter.clear")}
              aria-label={t("filter.clear")}
              className="flex h-6 items-center gap-1 rounded px-1.5 text-text-secondary hover:bg-surface hover:text-text-primary"
              onClick={() => onFilter(NO_FILTER)}
            >
              <RotateCcw size={ICON.xs} />
              {showToolbarLabels && <span className="text-2xs">{t("filter.clear")}</span>}
            </button>
          )}
          {p.sp && p.spFilter && p.onSpFilter ? (
            <CullingSortSelect
              filter={p.spFilter}
              onFilter={p.onSpFilter}
              sortOrder={p.sortOrder}
              onSortOrder={p.onSortOrder}
            />
          ) : p.hideSort ? null : (
            <select
              value={p.sortOrder}
              onChange={(e) => p.onSortOrder(e.target.value as SortOrder)}
              aria-label={t("sort.label")}
              title={t("sort.label")}
              className="h-6 rounded bg-bg-primary px-1.5 text-xs text-text-primary outline-none ring-1 ring-border-color focus:ring-accent"
            >
              <option value="name">{t("sort.name")}</option>
              <option value="time">{t("sort.time")}</option>
            </select>
          )}
        </div>
      </div>

      <CullingFilters
        sp={p.sp}
        spFilter={p.spFilter}
        onSpFilter={p.onSpFilter}
        spSpecies={p.spSpecies}
        aesthetics={p.aesthetics}
        aeFilter={p.aeFilter}
        onAeFilter={p.onAeFilter}
      />

      {p.metaFilterSlot}

      <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto" ref={p.scrollRef}>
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
          birdCrop={gridBirdCrop}
          aestheticsRecords={p.aesthetics?.records ?? null}
          stackTiles={p.stackTiles}
          onToggleStack={p.onToggleStack}
          inQuickCollection={p.inQuickCollection}
          onThumbLoaded={p.onThumbLoaded}
          onFirstScreen={p.onFirstScreen}
        />
        {p.items.length === 0 && (
          <div className="p-10 text-center text-sm text-text-tertiary">{t("filter.empty")}</div>
        )}
      </div>

      {/* 窄的时候先收起计数，不换行 / When narrow, counts go first; nothing wraps. */}
      <div className="@container shrink-0">
        <footer className="tabular flex h-8 items-center gap-4 overflow-hidden border-t border-border-color px-3.5 text-xs whitespace-nowrap text-text-secondary">
          <span>
            {p.selectedPos >= 0
              ? t("status.position", { pos: p.selectedPos + 1, total: p.items.length })
              : t("status.shown", { shown: p.items.length, total: folder.entries.length })}
          </span>
          {p.selection.size > 1 && <span className="text-text-primary">{t("status.selectedCount", { count: p.selection.size })}</span>}
          <span className="@max-sm:hidden">{t("status.rated", { count: p.counts.rated })}</span>
          <span className="text-pick @max-2xs:hidden">{t("status.picks", { count: p.counts.picks })}</span>
          <span className="text-reject @max-2xs:hidden">{t("status.rejects", { count: p.counts.rejects })}</span>
          {p.statusNotice && <span className="text-success">{p.statusNotice}</span>}
          <Slider
            className="ml-auto w-40 min-w-24 shrink"
            label={t("toolbar.thumbSize")}
            min={140}
            max={480}
            step={10}
            value={p.cellSize}
            onChange={p.onCellSize}
            iconMin={Grid3x3}
            iconMax={Grid2x2}
          />
        </footer>
      </div>
    </div>
  );
}
