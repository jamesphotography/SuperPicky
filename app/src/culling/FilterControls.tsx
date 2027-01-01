/**
 * 网格上方的选鸟控件：选片按钮、按鸟裁剪、选片结果和美学分的筛选与排序。
 * The culling controls above the grid: cull button, bird crops, filters and sorting by results.
 */
import { useTranslation } from "react-i18next";
import { Bird, Crop, Crown, Feather, Sparkles } from "lucide-react";
import clsx from "clsx";
import type { AestheticsFolder, SuperPickyFolder } from "../api";
import { GridActionButton } from "../panels/GridActionButton";
import { updateSettings, useSettings } from "../settings";
import type { SortOrder } from "../sortOrder";
import { ICON } from "../ui";
import {
  hasBirdCrops,
  isAeFiltering,
  isSpFiltering,
  NO_AE_FILTER,
  NO_SP_FILTER,
  saveSpSort,
  OTHER_BIRDS_SPECIES,
  type AeSort,
  type AestheticsFilter,
  type SpBirdFilter,
  type SpFilter,
  type SpFocusFilter,
  type SpSort,
} from "./filter";

/** 网格按鸟裁剪显示的开关；没有鸟框时不显示 / Toggles bird crops in the grid; hidden without any. */
export function BirdCropButton({ sp }: { sp?: SuperPickyFolder | null }) {
  const { t } = useTranslation();
  const { gridBirdCrop } = useSettings();
  if (!hasBirdCrops(sp ?? null)) return null;
  return (
    <GridActionButton
      icon={<Crop size={ICON.sm} />}
      label={t("grid.birdCropShort")}
      title={t("grid.birdCrop")}
      active={gridBirdCrop}
      activeCls="bg-select/20 text-select hover:bg-select/30"
      onClick={() => updateSettings({ gridBirdCrop: !gridBirdCrop })}
    />
  );
}

/** 对当前文件夹开始选片，或回到正在进行的选片 / Culls the open folder, or returns to the running cull. */
export function RunCullingButton({
  onRun,
  running,
  percent,
}: {
  onRun?: () => void;
  running?: boolean;
  percent?: number;
}) {
  const { t } = useTranslation();
  if (!onRun) return null;
  const progress = running && percent !== undefined ? `${percent}%` : undefined;
  return (
    <GridActionButton
      icon={<Bird size={ICON.sm} className={running ? "animate-pulse text-select" : "text-select"} />}
      label={t("spRun.gridBtn")}
      title={progress ? `${t("spRun.gridBtn")} ${progress}` : t("spRun.gridBtn")}
      active={running}
      activeCls="bg-select/25 text-white hover:bg-select/35"
      badge={progress}
      onClick={onRun}
    />
  );
}

interface SpFilterProps {
  filter: SpFilter;
  onFilter: (f: SpFilter) => void;
}

/** 「更多筛选」里的对焦和有无鸟 / Focus and bird presence, inside "More filters". */
export function CullingMoreFilters({ filter, onFilter }: SpFilterProps) {
  const { t } = useTranslation();
  return (
    <>
      <div className="space-y-1.5">
        <div className="text-2xs font-medium text-text-tertiary">{t("sp.focusLabel")}</div>
        <div className="flex rounded bg-bg-primary p-0.5">
          {(["all", "BEST", "GOOD", "BAD"] as SpFocusFilter[]).map((fk) => (
            <button
              key={fk}
              type="button"
              onClick={() => onFilter({ ...filter, focus: fk })}
              className={clsx(
                "h-6 flex-1 rounded-sm px-1.5 text-xs transition-colors",
                filter.focus === fk ? "bg-card-active text-text-primary" : "text-text-tertiary hover:text-text-primary",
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
              onClick={() => onFilter({ ...filter, bird: bk })}
              className={clsx(
                "h-6 flex-1 rounded-sm px-1.5 text-xs transition-colors",
                filter.bird === bk ? "bg-card-active text-text-primary" : "text-text-tertiary hover:text-text-primary",
              )}
            >
              {bk === "all" ? t("sp.birdAll") : bk === "bird" ? t("sp.hasBird") : t("sp.noBird")}
            </button>
          ))}
        </div>
      </div>
    </>
  );
}

/** 排序下拉框，在普通排序之外加上按选片结果排序 / The sort menu with orders by culling result added. */
export function CullingSortSelect({
  filter,
  onFilter,
  sortOrder,
  onSortOrder,
}: SpFilterProps & { sortOrder: SortOrder; onSortOrder: (o: SortOrder) => void }) {
  const { t } = useTranslation();
  return (
    <select
      value={filter.sort !== "name" ? `sp:${filter.sort}` : `base:${sortOrder}`}
      onChange={(e) => {
        const v = e.target.value;
        if (v.startsWith("sp:")) {
          saveSpSort(v.slice(3) as SpSort);
          onFilter({ ...filter, sort: v.slice(3) as SpSort });
        } else {
          onFilter({ ...filter, sort: "name" });
          onSortOrder(v.slice(5) as SortOrder);
        }
      }}
      aria-label={t("sort.label")}
      title={t("sort.label")}
      className="h-6 rounded bg-bg-primary px-1.5 text-xs text-text-primary outline-none ring-1 ring-border-color focus:ring-accent"
    >
      <option value="sp:overall">{t("sp.sortOverall")}</option>
      <option value="sp:rating">{t("sp.sortRating")}</option>
      <option value="sp:sharpness">{t("sp.sortSharpness")}</option>
      <option value="sp:aesthetic">{t("sp.sortAesthetic")}</option>
      <option value="sp:rarity">{t("sp.sortRarity")}</option>
      <option value="sp:beauty">{t("sp.sortBeauty")}</option>
      <option value="base:time">{t("sort.time")}</option>
      <option value="base:name">{t("sort.name")}</option>
    </select>
  );
}

export interface CullingFiltersProps {
  sp?: SuperPickyFolder | null;
  spFilter?: SpFilter;
  onSpFilter?: (f: SpFilter) => void;
  spSpecies?: [string, number][];
  aesthetics?: AestheticsFolder | null;
  aeFilter?: AestheticsFilter;
  onAeFilter?: (f: AestheticsFilter) => void;
}

/** 网格上方的选片结果栏和美学分栏，有结果才显示 / The results and scores bars, shown when there are any. */
export function CullingFilters(p: CullingFiltersProps) {
  return (
    <>
      {p.sp && p.spFilter && p.onSpFilter && (
        <ResultsBar sp={p.sp} species={p.spSpecies} filter={p.spFilter} onFilter={p.onSpFilter} />
      )}
      {p.aesthetics && p.aeFilter && p.onAeFilter && (
        <AestheticsBar aesthetics={p.aesthetics} filter={p.aeFilter} onFilter={p.onAeFilter} />
      )}
    </>
  );
}

function ResultsBar({
  sp,
  species,
  filter,
  onFilter,
}: SpFilterProps & { sp: SuperPickyFolder; species?: [string, number][] }) {
  const { t } = useTranslation();
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-x-2.5 gap-y-1.5 border-b border-border-color bg-bg-primary/40 px-3.5 py-1.5 text-xs text-text-secondary">
      <span className="inline-flex items-center gap-1 font-semibold text-text-secondary" title={sp.dbPath}>
        <Sparkles size={ICON.sm} />
        {t("sp.sectionTitle")}
        <span className="tabular font-normal text-text-tertiary">({sp.matched})</span>
      </span>
      {/* 读不出来时另有提示 / An unreadable database has its own notice. */}
      {sp.matched === 0 && sp.unreadable.length === 0 && (
        <span className="text-warning">{t(sp.recorded === 0 ? "sp.recordsEmpty" : "sp.recordsOther", { count: sp.recorded })}</span>
      )}

      {species && species.length > 0 && (
        <select
          value={filter.species ?? ""}
          onChange={(e) => onFilter({ ...filter, species: e.target.value || null })}
          className="h-6 max-w-[11.25rem] rounded bg-bg-secondary px-1.5 text-xs text-text-primary outline-none ring-1 ring-border-color focus:ring-accent"
        >
          <option value="">{t("sp.allSpecies")}</option>
          {species.map(([value, cnt]) => (
            <option key={value} value={value}>
              {value === OTHER_BIRDS_SPECIES ? t("sp.otherBirds") : value} ({cnt})
            </option>
          ))}
        </select>
      )}

      <button
        type="button"
        aria-pressed={filter.pickedOnly}
        onClick={() => onFilter({ ...filter, pickedOnly: !filter.pickedOnly })}
        className={clsx(
          "inline-flex h-6 items-center gap-1 rounded px-2 transition-colors",
          filter.pickedOnly ? "bg-warning/20 text-warning" : "bg-bg-secondary text-text-secondary hover:text-text-primary",
        )}
      >
        <Crown size={ICON.xs} />
        <span>{t("sp.picked")}</span>
      </button>

      <button
        type="button"
        aria-pressed={filter.flying === "flying"}
        onClick={() =>
          onFilter({
            ...filter,
            flying: filter.flying === "flying" ? "all" : "flying",
          })
        }
        className={clsx(
          "inline-flex h-6 items-center gap-1 rounded px-2 transition-colors",
          filter.flying === "flying" ? "bg-info/20 text-info" : "bg-bg-secondary text-text-secondary hover:text-text-primary",
        )}
      >
        <Feather size={ICON.xs} />
        <span>{t("sp.flying")}</span>
      </button>

      {isSpFiltering(filter) && (
        <button
          type="button"
          className="ml-auto text-text-secondary underline-offset-2 hover:underline"
          onClick={() => onFilter({ ...NO_SP_FILTER, sort: filter.sort })}
        >
          {t("filter.clear")}
        </button>
      )}
    </div>
  );
}

function AestheticsBar({
  aesthetics,
  filter,
  onFilter,
}: {
  aesthetics: AestheticsFolder;
  filter: AestheticsFilter;
  onFilter: (f: AestheticsFilter) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-x-2.5 gap-y-1.5 border-b border-border-color bg-bg-primary/40 px-3.5 py-1.5 text-xs text-text-secondary">
      <span className="inline-flex items-center gap-1 font-semibold text-warning" title={aesthetics.dbPath}>
        <Sparkles size={ICON.sm} />
        Q-ReAlign
        <span className="tabular font-normal text-text-tertiary">({aesthetics.matched})</span>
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
            filter.unscoredOnly === opt.unscored &&
            filter.minIaa === opt.min;
          return (
            <button
              key={opt.key}
              type="button"
              onClick={() =>
                onFilter({
                  ...filter,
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
          value={filter.sort}
          onChange={(e) => onFilter({ ...filter, sort: e.target.value as AeSort })}
          aria-label={t("aesthetics.sortLabel")}
          className="h-6 rounded bg-bg-secondary px-1.5 text-xs text-text-primary outline-none ring-1 ring-border-color focus:ring-accent"
        >
          <option value="none">{t("aesthetics.sortNone")}</option>
          <option value="iaa">{t("aesthetics.sortIaa")}</option>
          <option value="iqa">{t("aesthetics.sortIqa")}</option>
        </select>
        {isAeFiltering(filter) && (
          <button
            type="button"
            className="text-text-secondary underline-offset-2 hover:underline"
            onClick={() => onFilter({ ...NO_AE_FILTER, sort: filter.sort })}
          >
            {t("filter.clear")}
          </button>
        )}
      </div>
    </div>
  );
}
