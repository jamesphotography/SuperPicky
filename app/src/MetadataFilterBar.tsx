import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronUp, Radar, RotateCcw, Search, SlidersHorizontal, X } from "lucide-react";
import clsx from "clsx";
import type { Entry, FilterMetaItem, SuperPickyRecord } from "./api";
import {
  ALL_FILTER_DIMENSIONS,
  DEFAULT_DISTANCE_STOPS,
  EMPTY_META_FILTER,
  buildFacetOptions,
  isMetaFilterActive,
  loadDistanceStops,
  loadFilterColumns,
  parseDistanceStops,
  saveDistanceStops,
  saveFilterColumns,
  toggleFacetValue,
  type FilterDimension,
  type MetadataFilterState,
} from "./metadataFilter";
import { ICON } from "./ui";

export interface MetadataFilterBarProps {
  entries: Entry[];
  metaList: FilterMetaItem[] | null;
  loading: boolean;
  spRecords: (SuperPickyRecord | null)[] | null;
  value: MetadataFilterState;
  onChange: (next: MetadataFilterState) => void;
  matchedCount: number;
  onClose: () => void;
  onLoadFocusDistances?: () => Promise<void>;
  loadingDistances?: boolean;
  distancesLoaded?: boolean;
}

export function MetadataFilterBar({
  entries,
  metaList,
  loading,
  spRecords,
  value,
  onChange,
  matchedCount,
  onClose,
  onLoadFocusDistances,
  loadingDistances = false,
  distancesLoaded = false,
}: MetadataFilterBarProps) {
  const { t, i18n } = useTranslation();
  const isEn = i18n.language === "en";
  const [columns, setColumns] = useState(loadFilterColumns);
  const [editingStops, setEditingStops] = useState(false);
  const currentStops = value.distanceStops ?? loadDistanceStops();
  const [stopsDraft, setStopsDraft] = useState(() => currentStops.join(", "));
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    // Sync persisted distance stops into filter state on mount
    if (!value.distanceStops) {
      const saved = loadDistanceStops();
      if (saved.join(",") !== DEFAULT_DISTANCE_STOPS.join(",")) {
        onChange({ ...value, distanceStops: saved });
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const applyDistanceStops = (raw: string) => {
    const parsed = parseDistanceStops(raw);
    const next = parsed.length > 0 ? parsed : DEFAULT_DISTANCE_STOPS;
    saveDistanceStops(next);
    setStopsDraft(next.join(", "));
    const nextSelected = { ...value.selected };
    delete nextSelected.distance;
    onChange({ ...value, selected: nextSelected, distanceStops: next });
    setEditingStops(false);
  };

  const setColumn = (slot: number, dim: FilterDimension) => {
    setColumns((prev) => {
      const next = [...prev] as [FilterDimension, FilterDimension, FilterDimension, FilterDimension];
      next[slot] = dim;
      saveFilterColumns(next);
      return next;
    });
  };

  const active = isMetaFilterActive(value);

  const facetsBySlot = useMemo(
    () =>
      columns.map((dim) =>
        buildFacetOptions(dim, entries, metaList, spRecords, value, isEn),
      ),
    [columns, entries, metaList, spRecords, value, isEn],
  );

  const formatOptionLabel = (dim: FilterDimension, raw: string) => {
    if (raw === "") return t("metaFilter.unknown");
    if (dim === "gps") {
      return raw === "GPS_YES" ? t("metaFilter.gpsYes") : t("metaFilter.gpsNo");
    }
    if (dim === "format" && raw === "VIDEO") {
      return t("metaFilter.video");
    }
    return raw;
  };

  return (
    <div className="shrink-0 border-b border-border-color bg-bg-secondary px-3 py-2.5 text-xs text-text-primary shadow-md">
      {/* Top search & status strip */}
      <div className="mb-2.5 flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-52">
          <Search
            size={ICON.xs}
            className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-text-tertiary"
          />
          <input
            ref={inputRef}
            type="text"
            value={value.query}
            onChange={(e) => onChange({ ...value, query: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                onClose();
              }
            }}
            placeholder={t("metaFilter.searchPlaceholder")}
            className="w-full rounded-md border border-border-color bg-bg-primary pl-7 pr-7 py-1.5 text-sm text-text-primary placeholder:text-text-tertiary focus:border-accent focus:outline-none"
          />
          {value.query && (
            <button
              type="button"
              onClick={() => onChange({ ...value, query: "" })}
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-text-tertiary hover:text-text-primary"
              aria-label={t("metaFilter.clear")}
            >
              <X size={ICON.xs} />
            </button>
          )}
        </div>

        <span className="tabular text-text-secondary">
          {loading
            ? t("metaFilter.indexing")
            : t("metaFilter.matched", { matched: matchedCount, total: entries.length })}
        </span>

        {active && (
          <button
            type="button"
            onClick={() => onChange(EMPTY_META_FILTER)}
            className="inline-flex items-center gap-1 rounded-md border border-border-color bg-bg-primary px-2 py-1 text-text-secondary hover:bg-surface hover:text-text-primary transition-colors"
          >
            <RotateCcw size={ICON.xs} />
            {t("metaFilter.reset")}
          </button>
        )}

        <button
          type="button"
          onClick={onClose}
          title={t("metaFilter.collapse")}
          className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-text-secondary hover:bg-surface hover:text-text-primary transition-colors"
        >
          <ChevronUp size={ICON.sm} />
          <span>{t("metaFilter.collapse")}</span>
        </button>
      </div>

      {/* 4 Lightroom-style selectable & linked metadata columns */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2">
        {columns.map((dim, slot) => {
          const { total, options } = facetsBySlot[slot];
          const picked = value.selected[dim] ?? [];
          const showDistanceLoadBtn =
            dim === "distance" &&
            !loading &&
            !distancesLoaded &&
            onLoadFocusDistances &&
            options.every((o) => o.value === "");

          return (
            <div
              key={slot}
              className="flex flex-col overflow-hidden rounded-lg border border-border-color bg-bg-primary"
            >
              <div className="flex items-center justify-between gap-1 border-b border-border-color bg-bg-secondary/70 px-2 py-1">
                <select
                  value={dim}
                  onChange={(e) => setColumn(slot, e.target.value as FilterDimension)}
                  className="min-w-0 flex-1 bg-transparent text-xs font-medium text-text-primary focus:outline-none cursor-pointer"
                >
                  {ALL_FILTER_DIMENSIONS.map((d) => (
                    <option key={d} value={d} className="bg-bg-secondary text-text-primary">
                      {t(`metaFilter.dim.${d}`)}
                    </option>
                  ))}
                </select>
                {dim === "distance" && (
                  <button
                    type="button"
                    onClick={() => {
                      setStopsDraft(currentStops.join(", "));
                      setEditingStops((v) => !v);
                    }}
                    className={clsx(
                      "shrink-0 rounded p-0.5 transition-colors",
                      editingStops
                        ? "bg-select/20 text-select"
                        : "text-text-tertiary hover:bg-surface hover:text-text-primary",
                    )}
                    title={t("metaFilter.customDistanceStops")}
                  >
                    <SlidersHorizontal size={ICON.xs} />
                  </button>
                )}
                {picked.length > 0 && (
                  <button
                    type="button"
                    onClick={() => onChange(toggleFacetValue(value, dim, null, false))}
                    className="shrink-0 rounded px-1 text-2xs text-text-tertiary hover:bg-surface hover:text-text-primary"
                    title={t("metaFilter.clear")}
                  >
                    ×
                  </button>
                )}
              </div>

              {dim === "distance" && editingStops && (
                <div className="flex items-center gap-1 border-b border-border-color bg-bg-secondary/40 px-2 py-1">
                  <input
                    type="text"
                    value={stopsDraft}
                    onChange={(e) => setStopsDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        applyDistanceStops(stopsDraft);
                      } else if (e.key === "Escape") {
                        e.preventDefault();
                        setEditingStops(false);
                      }
                    }}
                    placeholder="5, 10, 20, 50"
                    className="min-w-0 flex-1 rounded border border-border-color bg-bg-primary px-1.5 py-0.5 font-mono text-2xs text-text-primary focus:border-accent focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => applyDistanceStops(stopsDraft)}
                    className="shrink-0 rounded bg-select px-1.5 py-0.5 text-2xs font-medium text-white hover:opacity-90"
                  >
                    {t("metaFilter.applyStops")}
                  </button>
                  <button
                    type="button"
                    onClick={() => applyDistanceStops(DEFAULT_DISTANCE_STOPS.join(", "))}
                    className="shrink-0 rounded px-1 py-0.5 text-2xs text-text-tertiary hover:bg-surface hover:text-text-primary"
                  >
                    {t("metaFilter.defaultStops")}
                  </button>
                </div>
              )}

              {showDistanceLoadBtn ? (
                <div className="flex h-36 flex-col items-center justify-center gap-2 p-3 text-center">
                  <span className="text-2xs text-text-tertiary leading-relaxed">
                    {t("metaFilter.distanceNeedExiftool")}
                  </span>
                  <button
                    type="button"
                    disabled={loadingDistances}
                    onClick={() => void onLoadFocusDistances()}
                    className="inline-flex items-center gap-1.5 rounded-md border border-border-color bg-bg-secondary px-2.5 py-1 text-xs text-text-primary hover:bg-surface disabled:opacity-50 transition-colors"
                  >
                    <Radar size={ICON.xs} className={loadingDistances ? "animate-spin" : undefined} />
                    <span>
                      {loadingDistances
                        ? t("metaFilter.loadingDistances")
                        : t("metaFilter.loadDistances")}
                    </span>
                  </button>
                </div>
              ) : (
                <div className="h-36 overflow-y-auto py-0.5">
                  <button
                    type="button"
                    onClick={() => onChange(toggleFacetValue(value, dim, null, false))}
                    className={clsx(
                      "flex w-full items-center justify-between gap-2 px-2.5 py-1 text-left transition-colors",
                      picked.length === 0
                        ? "bg-select/20 font-medium text-text-primary"
                        : "text-text-secondary hover:bg-surface",
                    )}
                  >
                    <span className="truncate">{t("metaFilter.all")}</span>
                    <span className="shrink-0 tabular text-2xs text-text-tertiary">{total}</span>
                  </button>
                  {options.map((opt) => {
                    const isPicked = picked.includes(opt.value);
                    return (
                      <button
                        key={opt.value || "__empty__"}
                        type="button"
                        onClick={(e) =>
                          onChange(
                            toggleFacetValue(value, dim, opt.value, e.metaKey || e.ctrlKey),
                          )
                        }
                        title={formatOptionLabel(dim, opt.value)}
                        className={clsx(
                          "flex w-full items-center justify-between gap-2 px-2.5 py-1 text-left transition-colors",
                          isPicked
                            ? "bg-select/25 font-medium text-text-primary"
                            : "text-text-secondary hover:bg-surface hover:text-text-primary",
                        )}
                      >
                        <span className="min-w-0 truncate">
                          {formatOptionLabel(dim, opt.value)}
                        </span>
                        <span className="shrink-0 tabular text-2xs text-text-tertiary">
                          {opt.count}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
