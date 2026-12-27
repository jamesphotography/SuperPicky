/**
 * Pure selection, category filtering, and newest-first date grouping logic for
 * the ingest preview grid.
 *
 * Selection is stored as an `excluded` set of `ScannedFile.path` strings:
 * - empty set = everything selected (zero cost on open, default "import all")
 * - toggling category switches preserves manual exclusions across toggles
 * - when `excluded` has no overlap with visible files, `selectedPaths` is
 *   `undefined` so the backend keeps `plan.unselected == 0` (safe to format).
 */
import type { DaySummary, ScannedFile, ScanResult } from "./api";
import { sameCardFiles } from "./ingest";
import { initialDayPlaces, type DayPlaceChoice } from "./metadata/dayPlaces";

/** 预览里的勾选，和各天的地点 / The ticks in the preview, and the place of each day. */
export interface IngestChoices {
  excluded: Set<string>;
  places: Record<string, DayPlaceChoice>;
}

/**
 * 重新扫描后的勾选和地点：还是同一批文件就原样保留，「重试」「核对内容」才只涉及原先勾选的照片；
 * 换了文件则全选、地点清空，不沿用到别的卡上。
 * Ticks and places after a scan: kept while the files are the same, so a retry or a content check covers only what
 * was chosen; otherwise everything is ticked and places are empty (never carried over to another card).
 */
export function choicesAfterScan(
  before: Pick<ScannedFile, "path" | "size" | "mtimeMs">[] | null,
  scan: { files: Pick<ScannedFile, "path" | "size" | "mtimeMs">[]; days: ScanResult["days"] },
  current: IngestChoices,
): IngestChoices {
  if (before && sameCardFiles(before, scan.files)) return current;
  return { excluded: new Set(), places: initialDayPlaces(scan.days) };
}

export interface CategoryFilter {
  includeRaw: boolean;
  includeStandaloneJpeg: boolean;
  includePairedJpeg: boolean;
  includeVideo: boolean;
}

export interface VisibleFile {
  /** Original index in `ScanResult.files`, used for `ingestthumb://<scanId>-<scanIdx>`. */
  scanIdx: number;
  /** Sequential index in the filtered newest-first display order (for Shift-range & lightbox). */
  displayIdx: number;
  file: ScannedFile;
}

export interface DateGroup {
  date: string;
  items: VisibleFile[];
  totalBytes: number;
}

export type VirtualRow =
  | { kind: "header"; date: string; items: VisibleFile[]; totalBytes: number }
  | { kind: "row"; date: string; rowIdx: number; items: VisibleFile[] };

export function matchesCategory(file: ScannedFile, filter: CategoryFilter): boolean {
  switch (file.category) {
    case "raw":
      return filter.includeRaw;
    case "standaloneJpeg":
      return filter.includeStandaloneJpeg;
    case "pairedJpeg":
      return filter.includePairedJpeg;
    case "video":
      return filter.includeVideo;
    case "metaSidecar":
    case "ignored":
      return false;
  }
}

/**
 * Filters `files` by category switches and orders them newest shooting date
 * first (matching Lightroom's ingest grid), keeping original file order within
 * each day.
 */
export function buildDateGroups(files: ScannedFile[], filter: CategoryFilter): {
  groups: DateGroup[];
  ordered: VisibleFile[];
} {
  const byDate = new Map<string, { scanIdx: number; file: ScannedFile }[]>();
  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    if (!matchesCategory(f, filter)) continue;
    let bucket = byDate.get(f.date);
    if (!bucket) {
      bucket = [];
      byDate.set(f.date, bucket);
    }
    bucket.push({ scanIdx: i, file: f });
  }

  // Newest date first (ISO YYYY-MM-DD sorts lexicographically).
  const dates = Array.from(byDate.keys()).sort((a, b) => b.localeCompare(a));
  const groups: DateGroup[] = [];
  const ordered: VisibleFile[] = [];

  for (const date of dates) {
    const rawItems = byDate.get(date)!;
    const items: VisibleFile[] = [];
    let totalBytes = 0;
    for (const r of rawItems) {
      const vf: VisibleFile = {
        scanIdx: r.scanIdx,
        displayIdx: ordered.length,
        file: r.file,
      };
      items.push(vf);
      ordered.push(vf);
      totalBytes += r.file.size;
    }
    groups.push({ date, items, totalBytes });
  }

  return { groups, ordered };
}

/** Flattens date groups into virtualizer rows for `cols` columns per row. */
export function buildVirtualRows(groups: DateGroup[], cols: number): VirtualRow[] {
  const safeCols = Math.max(1, cols);
  const rows: VirtualRow[] = [];
  for (const g of groups) {
    rows.push({ kind: "header", date: g.date, items: g.items, totalBytes: g.totalBytes });
    for (let i = 0; i < g.items.length; i += safeCols) {
      rows.push({
        kind: "row",
        date: g.date,
        rowIdx: Math.floor(i / safeCols),
        items: g.items.slice(i, i + safeCols),
      });
    }
  }
  return rows;
}

export function isSelected(excluded: ReadonlySet<string>, path: string): boolean {
  return !excluded.has(path);
}

/** Toggles a single file and returns the new excluded set + the new checked state. */
export function togglePath(
  excluded: ReadonlySet<string>,
  path: string,
): { next: Set<string>; checked: boolean } {
  const next = new Set(excluded);
  if (next.has(path)) {
    next.delete(path);
    return { next, checked: true };
  }
  next.add(path);
  return { next, checked: false };
}

/**
 * Applies `checked` to every item in `[fromDisplayIdx, toDisplayIdx]` inclusive
 * (order-independent) in `ordered`.
 */
export function setRangeChecked(
  excluded: ReadonlySet<string>,
  ordered: VisibleFile[],
  fromDisplayIdx: number,
  toDisplayIdx: number,
  checked: boolean,
): Set<string> {
  const next = new Set(excluded);
  const lo = Math.max(0, Math.min(fromDisplayIdx, toDisplayIdx));
  const hi = Math.min(ordered.length - 1, Math.max(fromDisplayIdx, toDisplayIdx));
  for (let i = lo; i <= hi; i++) {
    if (checked) next.delete(ordered[i].file.path);
    else next.add(ordered[i].file.path);
  }
  return next;
}

/** Sets every item in a date group to `checked`. */
export function setGroupChecked(
  excluded: ReadonlySet<string>,
  items: VisibleFile[],
  checked: boolean,
): Set<string> {
  const next = new Set(excluded);
  for (const it of items) {
    if (checked) next.delete(it.file.path);
    else next.add(it.file.path);
  }
  return next;
}

/** Selects only the newest date group among `groups`, excluding all older visible items. */
export function selectOnlyLatestDate(
  excluded: ReadonlySet<string>,
  groups: DateGroup[],
): Set<string> {
  if (groups.length === 0) return new Set(excluded);
  const next = new Set(excluded);
  groups.forEach((g, idx) => {
    for (const it of g.items) {
      if (idx === 0) next.delete(it.file.path);
      else next.add(it.file.path);
    }
  });
  return next;
}

export interface SelectionSummary {
  selectedCount: number;
  selectedBytes: number;
  totalCount: number;
  totalBytes: number;
  /** `undefined` when every visible item is selected (keeps safe-to-format enabled). */
  selectedPaths: string[] | undefined;
  /** Dates that have at least one selected photo (Raw / StandaloneJpeg). */
  selectedPhotoDates: Set<string>;
}

export function summarizeSelection(
  ordered: VisibleFile[],
  excluded: ReadonlySet<string>,
): SelectionSummary {
  let selectedCount = 0;
  let selectedBytes = 0;
  let totalBytes = 0;
  const selectedPaths: string[] = [];
  const selectedPhotoDates = new Set<string>();

  for (const it of ordered) {
    totalBytes += it.file.size;
    if (!excluded.has(it.file.path)) {
      selectedCount++;
      selectedBytes += it.file.size;
      selectedPaths.push(it.file.path);
      if (it.file.category === "raw" || it.file.category === "standaloneJpeg") {
        selectedPhotoDates.add(it.file.date);
      }
    }
  }

  return {
    selectedCount,
    selectedBytes,
    totalCount: ordered.length,
    totalBytes,
    selectedPaths: selectedCount === ordered.length ? undefined : selectedPaths,
    selectedPhotoDates,
  };
}

/** Filters `DaySummary[]` down to days that have at least one selected photo. */
export function activeDaysForSelection(
  days: DaySummary[],
  selectedPhotoDates: ReadonlySet<string>,
): DaySummary[] {
  return days.filter((d) => selectedPhotoDates.has(d.date));
}
