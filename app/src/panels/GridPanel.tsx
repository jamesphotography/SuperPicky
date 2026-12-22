import { useTranslation } from "react-i18next";
import {
  Bird,
  CheckCircle2,
  Crop,
  Crown,
  Feather,
  Film,
  Flag as FlagIcon,
  FolderTree,
  Image,
  Search,
  Inbox,
  LayoutGrid,
  Minus,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  X,
} from "lucide-react";
import clsx from "clsx";
import { BurstStackButton, type BurstStackControlProps } from "../BurstStackPopover";
import type { StackedTile } from "../burstStack";
import { Grid, type PickMods } from "../Grid";
import type { AestheticsFolder, Opened, SuperPickyFolder } from "../api";
import { toggleFolderCompleted, useCompletedFolders } from "../completedFolders";
import { LABELS, type Label } from "../marks";
import type { MediaFilter } from "../mediaFilter";
import { updateSettings, useSettings } from "../settings";
import type { SortOrder } from "../sortOrder";
import { Popover, Slider, ICON } from "../ui";

export type FlagFilter = "all" | "pick" | "unflagged" | "reject";
export type SpFocusFilter = "all" | "BEST" | "GOOD" | "BAD";
export type SpFlyingFilter = "all" | "flying" | "perched";
export type SpBirdFilter = "all" | "bird" | "nobird";
export type SpSort = "name" | "rating" | "sharpness" | "aesthetic" | "rarity" | "beauty";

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

/** The folder has culled photos the grid can crop to the bird (toolbar button, Z). */
export const hasBirdCrops = (sp: SuperPickyFolder | null | undefined): boolean =>
  Boolean(sp?.records.some((r) => r?.birdCrop));

export function isSpFiltering(s: SpFilter) {
  return s.species !== null || s.pickedOnly || s.flying !== "all" || s.focus !== "all" || s.bird !== "all";
}

/**
 * 根据 SuperPicky 选片结果计算默认的排序与星级筛选：
 * - 存在锐度分（adjSharpness 或 headSharp）时，默认按锐度降序排列；
 * - 存在 2 星及以上照片时，默认筛选 2★+（否则保持不过滤，避免落入空列表）。
 *
 * Compute the default sort and star filter for a folder with SuperPicky culling results:
 * - Default to sharpness sort when any record has sharpness data (adjSharpness or headSharp);
 * - Default to 2★+ filter when any record has rating >= 2 (otherwise unfiltered to avoid an empty grid).
 */
export function defaultSpViewState(sp: SuperPickyFolder | null): {
  spFilter: SpFilter;
  minRating: number;
} {
  if (!sp || sp.records.length === 0) {
    return { spFilter: NO_SP_FILTER, minRating: 0 };
  }
  const hasSharpness = sp.records.some(
    (r) => r != null && (r.adjSharpness != null || r.headSharp != null),
  );
  const hasTwoStarPlus = sp.records.some((r) => r != null && (r.rating ?? 0) >= 2);
  return {
    spFilter: hasSharpness ? { ...NO_SP_FILTER, sort: "sharpness" } : NO_SP_FILTER,
    minRating: hasTwoStarPlus ? 2 : 0,
  };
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

export function GridPanel(p: Props) {
  const { t } = useTranslation();
  const { folder, filter, onFilter } = p;
  const { showToolbarLabels, labGridBirdCrop } = useSettings();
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

  const actionBtn = ({
    icon,
    label,
    title,
    active,
    activeCls,
    badge,
    onClick,
  }: {
    icon: React.ReactNode;
    label: string;
    title: string;
    active?: boolean;
    activeCls?: string;
    badge?: string;
    onClick: () => void;
  }) => (
    <button
      type="button"
      title={title}
      aria-label={title}
      aria-pressed={active}
      onClick={onClick}
      className={clsx(
        "flex shrink-0 items-center justify-center rounded-md transition-colors",
        showToolbarLabels ? "flex-col gap-0.5 px-1.5 py-0.5" : "h-7 min-w-7 gap-1 px-1.5",
        active
          ? (activeCls ?? "bg-card-active text-text-primary")
          : "text-text-secondary hover:bg-surface hover:text-text-primary",
      )}
    >
      <span className="flex items-center gap-1">
        {icon}
        {badge && <span className="tabular text-2xs font-medium leading-none">{badge}</span>}
      </span>
      {showToolbarLabels && <span className="text-2xs leading-none">{label}</span>}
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
  const unifiedSortValue =
    p.sp && p.spFilter && p.spFilter.sort !== "name"
      ? `sp:${p.spFilter.sort}`
      : `base:${p.sortOrder}`;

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
            ? actionBtn({
                icon: <Inbox size={ICON.sm} className="text-select" />,
                label: t("batches.pendingHint", { count: p.pendingBatches }),
                title: t("batches.pendingHint", { count: p.pendingBatches }),
                active: true,
                activeCls: "bg-select/20 text-text-primary hover:bg-select/30",
                badge: String(p.pendingBatches),
                onClick: p.onOpenBatches,
              })
            : null}
          {!isCollection &&
            actionBtn({
              icon: <FolderTree size={ICON.sm} />,
              label: t("toolbar.subfolders"),
              title: t("toolbar.subfolders"),
              active: p.recursive,
              activeCls: "bg-select/20 text-select hover:bg-select/30",
              onClick: () => p.onRecursive(!p.recursive),
            })}
          {!isCollection &&
            actionBtn({
              icon: <CheckCircle2 size={ICON.sm} className={isCompleted ? "text-success" : undefined} />,
              label: isCompleted ? t("folders.doneBadge") : t("folders.markDoneShort"),
              title: isCompleted ? t("folders.unmarkDone") : t("folders.markDone"),
              active: isCompleted,
              activeCls: "bg-success/20 text-success hover:bg-success/30",
              onClick: () => toggleFolderCompleted(folder.root),
            })}
          {p.onToggleMetaFilter &&
            actionBtn({
              icon: (
                <Search
                  size={ICON.sm}
                  className={p.metaFilterOpen || p.metaFilterActive ? "text-select" : undefined}
                />
              ),
              label: t("keys.metaFilter"),
              title: t("metaFilter.toolbarBtn"),
              active: Boolean(p.metaFilterOpen || p.metaFilterActive),
              activeCls: "bg-select/20 text-select hover:bg-select/30",
              badge: p.metaFilterActive ? String(p.items.length) : undefined,
              onClick: p.onToggleMetaFilter,
            })}
          {hasBirdCrops(p.sp) &&
            actionBtn({
              icon: <Crop size={ICON.sm} />,
              label: t("grid.birdCropShort"),
              title: t("grid.birdCrop"),
              active: labGridBirdCrop,
              activeCls: "bg-select/20 text-select hover:bg-select/30",
              onClick: () => updateSettings({ labGridBirdCrop: !labGridBirdCrop }),
            })}
          {p.burstControl && <BurstStackButton {...p.burstControl} showLabel={showToolbarLabels} />}
          {p.onRunSuperPicky &&
            actionBtn({
              icon: <Bird size={ICON.sm} className={p.spRunning ? "animate-pulse text-select" : "text-select"} />,
              label: t("spRun.gridBtn"),
              title:
                p.spRunning && p.spProgressPct !== undefined
                  ? `${t("spRun.gridBtn")} ${p.spProgressPct}%`
                  : t("spRun.gridBtn"),
              active: p.spRunning,
              activeCls: "bg-select/25 text-white hover:bg-select/35",
              badge: p.spRunning && p.spProgressPct !== undefined ? `${p.spProgressPct}%` : undefined,
              onClick: p.onRunSuperPicky,
            })}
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
            {flagBtn("pick", <FlagIcon size={ICON.sm} />, t("info.pick"), t("filter.picks"))}
            {flagBtn("unflagged", <Minus size={ICON.sm} />, t("filter.unflaggedShort"), t("filter.unflagged"))}
            {flagBtn("reject", <X size={ICON.sm} />, t("info.reject"), t("filter.rejects"))}
          </div>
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
              <>
                <div className="space-y-1.5">
                  <div className="text-2xs font-medium text-text-tertiary">{t("sp.focusLabel")}</div>
                  <div className="flex rounded bg-bg-primary p-0.5">
                    {(["all", "BEST", "GOOD", "BAD"] as SpFocusFilter[]).map((fk) => (
                      <button
                        key={fk}
                        type="button"
                        onClick={() => p.onSpFilter!({ ...p.spFilter!, focus: fk })}
                        className={clsx(
                          "h-6 flex-1 rounded-sm px-1.5 text-xs transition-colors",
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
                </div>
                <div className="space-y-1.5">
                  <div className="text-2xs font-medium text-text-tertiary">{t("sp.birdLabel")}</div>
                  <div className="flex rounded bg-bg-primary p-0.5">
                    {(["all", "bird", "nobird"] as SpBirdFilter[]).map((bk) => (
                      <button
                        key={bk}
                        type="button"
                        onClick={() => p.onSpFilter!({ ...p.spFilter!, bird: bk })}
                        className={clsx(
                          "h-6 flex-1 rounded-sm px-1.5 text-xs transition-colors",
                          p.spFilter!.bird === bk ? "bg-card-active text-text-primary" : "text-text-tertiary hover:text-text-primary",
                        )}
                      >
                        {bk === "all" ? t("sp.birdAll") : bk === "bird" ? t("sp.hasBird") : t("sp.noBird")}
                      </button>
                    ))}
                  </div>
                </div>
              </>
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
            <select
              value={unifiedSortValue}
              onChange={(e) => {
                const v = e.target.value;
                if (v.startsWith("sp:")) {
                  p.onSpFilter!({ ...p.spFilter!, sort: v.slice(3) as SpSort });
                } else {
                  p.onSpFilter!({ ...p.spFilter!, sort: "name" });
                  p.onSortOrder(v.slice(5) as SortOrder);
                }
              }}
              aria-label={t("sort.label")}
              title={t("sort.label")}
              className="h-6 rounded bg-bg-primary px-1.5 text-xs text-text-primary outline-none ring-1 ring-border-color focus:ring-accent"
            >
              <option value="sp:rating">{t("sp.sortRating")}</option>
              <option value="sp:sharpness">{t("sp.sortSharpness")}</option>
              <option value="sp:aesthetic">{t("sp.sortAesthetic")}</option>
              <option value="sp:rarity">{t("sp.sortRarity")}</option>
              <option value="sp:beauty">{t("sp.sortBeauty")}</option>
              <option value="base:time">{t("sort.time")}</option>
              <option value="base:name">{t("sort.name")}</option>
            </select>
          ) : (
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

      {p.sp && p.spFilter && p.onSpFilter && (
        <div className="flex shrink-0 flex-wrap items-center gap-x-2.5 gap-y-1.5 border-b border-border-color bg-bg-primary/40 px-3.5 py-1.5 text-xs text-text-secondary">
          <span className="inline-flex items-center gap-1 font-semibold text-text-secondary" title={p.sp.dbPath}>
            <Sparkles size={ICON.sm} />
            {t("sp.sectionTitle")}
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

          {isSpFiltering(p.spFilter) && (
            <button
              type="button"
              className="ml-auto text-text-secondary underline-offset-2 hover:underline"
              onClick={() => p.onSpFilter!({ ...NO_SP_FILTER, sort: p.spFilter!.sort })}
            >
              {t("filter.clear")}
            </button>
          )}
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
          birdCrop={labGridBirdCrop}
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
