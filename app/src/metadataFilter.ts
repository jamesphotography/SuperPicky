import type { Entry, FilterMetaItem, SuperPickyRecord } from "./api";
import { HAS_CULLING } from "./edition";

export type FilterDimension =
  | "camera"
  | "lens"
  | "focal"
  | "aperture"
  | "iso"
  | "distance"
  | "species"
  | "format"
  | "gps";

export const ALL_FILTER_DIMENSIONS: FilterDimension[] = [
  "camera",
  "lens",
  "focal",
  "aperture",
  "iso",
  "distance",
  "species",
  "format",
  "gps",
];

export const DEFAULT_FILTER_COLUMNS: [FilterDimension, FilterDimension, FilterDimension, FilterDimension] = [
  "camera",
  "lens",
  "focal",
  HAS_CULLING ? "species" : "aperture",
];

export const DEFAULT_DISTANCE_STOPS: number[] = [5, 10, 20, 50];

export interface MetadataFilterState {
  query: string;
  /** Selected values per dimension; empty/absent array means "All" for that dimension. */
  selected: Partial<Record<FilterDimension, string[]>>;
  /** Custom focus distance breakpoints in meters (sorted ascending). */
  distanceStops?: number[];
}

export const EMPTY_META_FILTER: MetadataFilterState = {
  query: "",
  selected: {},
};

const COLS_KEY = "bv.metaFilterColumns";
const DIST_STOPS_KEY = "bv.metaFilterDistanceStops";

/** Parses comma/space separated meter breakpoints into sorted unique positive numbers. */
export function parseDistanceStops(raw: string): number[] {
  const nums = raw
    .split(/[,，;\s]+/)
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isFinite(n) && n > 0 && n < 10000);
  const uniq = [...new Set(nums.map((n) => Math.round(n * 10) / 10))].sort((a, b) => a - b);
  return uniq.slice(0, 10);
}

export function loadDistanceStops(): number[] {
  if (typeof localStorage === "undefined") return DEFAULT_DISTANCE_STOPS;
  try {
    const raw = JSON.parse(localStorage.getItem(DIST_STOPS_KEY) ?? "null");
    if (Array.isArray(raw)) {
      const parsed = raw
        .filter((n): n is number => typeof n === "number" && Number.isFinite(n) && n > 0 && n < 10000)
        .sort((a, b) => a - b);
      if (parsed.length > 0) return parsed;
    }
  } catch {
    // ignore
  }
  return DEFAULT_DISTANCE_STOPS;
}

export function saveDistanceStops(stops: number[]): void {
  if (typeof localStorage !== "undefined") {
    localStorage.setItem(DIST_STOPS_KEY, JSON.stringify(stops));
  }
}

export function loadFilterColumns(): [FilterDimension, FilterDimension, FilterDimension, FilterDimension] {
  if (typeof localStorage === "undefined") return DEFAULT_FILTER_COLUMNS;
  try {
    const raw = JSON.parse(localStorage.getItem(COLS_KEY) ?? "null");
    if (
      Array.isArray(raw) &&
      raw.length === 4 &&
      raw.every((d) => ALL_FILTER_DIMENSIONS.includes(d as FilterDimension))
    ) {
      return raw as [FilterDimension, FilterDimension, FilterDimension, FilterDimension];
    }
  } catch {
    // ignore
  }
  return DEFAULT_FILTER_COLUMNS;
}

export function saveFilterColumns(
  cols: [FilterDimension, FilterDimension, FilterDimension, FilterDimension],
): void {
  if (typeof localStorage !== "undefined") {
    localStorage.setItem(COLS_KEY, JSON.stringify(cols));
  }
}

export function isMetaFilterActive(state: MetadataFilterState): boolean {
  if (state.query.trim().length > 0) return true;
  return Object.values(state.selected).some((arr) => arr && arr.length > 0);
}

/** Returns ordered bucket labels for a given list of breakpoints. */
export function distanceLabels(stops: number[] = DEFAULT_DISTANCE_STOPS): string[] {
  const s = stops.length > 0 ? stops : DEFAULT_DISTANCE_STOPS;
  const out: string[] = [`< ${s[0]} m`];
  for (let i = 0; i < s.length - 1; i++) {
    out.push(`${s[i]}–${s[i + 1]} m`);
  }
  out.push(`> ${s[s.length - 1]} m`);
  return out;
}

/** Buckets focus distance (in meters) into user-configurable wildlife shooting ranges. */
export function distanceBucket(
  m: number | null | undefined,
  stops: number[] = DEFAULT_DISTANCE_STOPS,
): string {
  if (m == null || !Number.isFinite(m) || m <= 0) return "";
  const s = stops.length > 0 ? stops : DEFAULT_DISTANCE_STOPS;
  if (m < s[0]) return `< ${s[0]} m`;
  for (let i = 0; i < s.length - 1; i++) {
    if (m < s[i + 1]) return `${s[i]}–${s[i + 1]} m`;
  }
  return `> ${s[s.length - 1]} m`;
}

/** Extracts the display key for one photo on a given `FilterDimension` (empty string = unknown/missing). */
export function dimensionValue(
  dim: FilterDimension,
  entry: Entry,
  meta: FilterMetaItem | null | undefined,
  sp: SuperPickyRecord | null | undefined,
  isEn: boolean,
  distanceStops: number[] = DEFAULT_DISTANCE_STOPS,
): string {
  switch (dim) {
    case "camera":
      return meta?.camera?.trim() || "";
    case "lens":
      return meta?.lens?.trim() || "";
    case "focal":
      return meta?.focalLength ? `${meta.focalLength} mm` : "";
    case "aperture":
      return meta?.fNumber ? `f/${+meta.fNumber.toFixed(1)}` : "";
    case "iso":
      return meta?.iso ? `ISO ${meta.iso}` : "";
    case "distance":
      return distanceBucket(meta?.focusDistanceM, distanceStops);
    case "species": {
      const spName = isEn
        ? sp?.speciesEn?.trim() || sp?.speciesCn?.trim()
        : sp?.speciesCn?.trim() || sp?.speciesEn?.trim();
      return spName || meta?.title?.trim() || "";
    }
    case "format":
      return entry.isVideo ? "VIDEO" : entry.ext.toUpperCase();
    case "gps":
      return entry.isVideo ? "" : meta?.hasGps ? "GPS_YES" : "GPS_NO";
  }
}

export function matchesTextQuery(
  rawQuery: string,
  entry: Entry,
  meta: FilterMetaItem | null | undefined,
  sp: SuperPickyRecord | null | undefined,
): boolean {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return true;
  if (entry.rel.toLowerCase().includes(q)) return true;
  if (sp?.speciesCn?.toLowerCase().includes(q)) return true;
  if (sp?.speciesEn?.toLowerCase().includes(q)) return true;
  if (meta?.title?.toLowerCase().includes(q)) return true;
  if (meta?.camera?.toLowerCase().includes(q)) return true;
  if (meta?.lens?.toLowerCase().includes(q)) return true;
  if (meta?.keywords.some((k) => k.toLowerCase().includes(q))) return true;
  return false;
}

/** Tests whether entry `idx` matches all active metadata filter criteria (optionally ignoring `skipDim` for cross-faceting). */
export function matchesMetaFilter(
  state: MetadataFilterState,
  entry: Entry,
  meta: FilterMetaItem | null | undefined,
  sp: SuperPickyRecord | null | undefined,
  isEn: boolean,
  skipDim?: FilterDimension,
): boolean {
  if (!matchesTextQuery(state.query, entry, meta, sp)) return false;
  const stops = state.distanceStops ?? DEFAULT_DISTANCE_STOPS;
  for (const dim of ALL_FILTER_DIMENSIONS) {
    if (dim === skipDim) continue;
    const picked = state.selected[dim];
    if (!picked || picked.length === 0) continue;
    const val = dimensionValue(dim, entry, meta, sp, isEn, stops);
    if (!picked.includes(val)) return false;
  }
  return true;
}

export interface FacetOption {
  value: string;
  count: number;
}

function numericSortVal(dim: FilterDimension, val: string, distOrder: string[]): number {
  if (!val) return Number.POSITIVE_INFINITY;
  if (dim === "distance") {
    const idx = distOrder.indexOf(val);
    return idx >= 0 ? idx : 999;
  }
  if (dim === "focal" || dim === "iso") {
    const m = val.match(/\d+/);
    return m ? Number(m[0]) : Number.POSITIVE_INFINITY;
  }
  if (dim === "aperture") {
    const m = val.match(/[\d.]+/);
    return m ? Number(m[0]) : Number.POSITIVE_INFINITY;
  }
  return Number.NaN;
}

/** Computes sorted facet options and counts for `dim`, respecting text query and all OTHER active columns. */
export function buildFacetOptions(
  dim: FilterDimension,
  entries: Entry[],
  metaList: (FilterMetaItem | null)[] | null,
  spRecords: (SuperPickyRecord | null)[] | null,
  state: MetadataFilterState,
  isEn: boolean,
): { total: number; options: FacetOption[] } {
  const counts = new Map<string, number>();
  let total = 0;
  const stops = state.distanceStops ?? DEFAULT_DISTANCE_STOPS;
  const distOrder = distanceLabels(stops);

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const meta = metaList?.[i] ?? null;
    const sp = spRecords?.[i] ?? null;
    if (!matchesMetaFilter(state, entry, meta, sp, isEn, dim)) continue;
    total++;
    const val = dimensionValue(dim, entry, meta, sp, isEn, stops);
    counts.set(val, (counts.get(val) ?? 0) + 1);
  }

  // Ensure any currently selected values remain visible (even if count is 0) so the user can uncheck them
  for (const sel of state.selected[dim] ?? []) {
    if (!counts.has(sel)) counts.set(sel, 0);
  }

  const options: FacetOption[] = [...counts.entries()].map(([value, count]) => ({ value, count }));
  options.sort((a, b) => {
    // Unknown ("") always goes last
    if (a.value === "" && b.value !== "") return 1;
    if (b.value === "" && a.value !== "") return -1;
    if (dim === "focal" || dim === "iso" || dim === "aperture" || dim === "distance") {
      const na = numericSortVal(dim, a.value, distOrder);
      const nb = numericSortVal(dim, b.value, distOrder);
      if (na !== nb) return na - nb;
    }
    if (b.count !== a.count) return b.count - a.count;
    return a.value.localeCompare(b.value);
  });

  return { total, options };
}

/** Toggles a value in a column: plain click selects only that value (or clears if already sole selection); multi-click adds/removes. */
export function toggleFacetValue(
  state: MetadataFilterState,
  dim: FilterDimension,
  value: string | null,
  multi: boolean,
): MetadataFilterState {
  if (value === null) {
    const nextSel = { ...state.selected };
    delete nextSel[dim];
    return { ...state, selected: nextSel };
  }
  const cur = state.selected[dim] ?? [];
  let next: string[];
  if (multi) {
    next = cur.includes(value) ? cur.filter((v) => v !== value) : [...cur, value];
  } else {
    next = cur.length === 1 && cur[0] === value ? [] : [value];
  }
  const nextSel = { ...state.selected };
  if (next.length === 0) delete nextSel[dim];
  else nextSel[dim] = next;
  return { ...state, selected: nextSel };
}
