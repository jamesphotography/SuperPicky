// Typed wrappers for the `stats_*` Tauri commands. Types mirror the Rust serde (camelCase) shapes
// in src-tauri/src/stats/{scan,query,confirm,refdata,commands}.rs.
import type { TFunction } from "i18next";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import type { Language } from "../i18n";

export interface SpeciesInfo {
  classId: number;
  en: string;
  zh: string | null;
  zhTw: string | null;
  sci: string | null;
  familySci: string | null;
  familyZh: string | null;
  familyEn: string | null;
  genus: string | null;
  iocSort: number | null;
  iucn: string | null;
  gbifRarity: number | null;
  chinaProtection: string | null;
}

export interface RootInfo {
  path: string;
  lastScanAt: string | null;
  online: boolean;
}

export interface ScanProgress {
  phase: "discover" | "import" | "done";
  folders: number;
  dbsFound: number;
  dbsImported: number;
  current: string | null;
}

export interface ScanReport {
  dbsFound: number;
  imported: number;
  unchanged: number;
  busy: string[];
  unreadable: string[];
  missing: number;
  offlineRoots: string[];
  photos: number;
  truncated: boolean;
  skippedRows: number;
}

export interface LifeEntry {
  number: number;
  classId: number;
  firstShotAt: string | null;
  firstCountry: string | null;
  firstRegion: string | null;
  photos: number;
  bestRating: number | null;
  bestPhotoId: number;
  flying: number;
}

export interface SpeciesCount {
  classId: number;
  photos: number;
  bestPhotoId: number;
}

export interface Overview {
  photos: number;
  species: number;
  countries: number;
  thisYearSpecies: number;
  pending: number;
  recentLife: LifeEntry[];
  topSpecies: SpeciesCount[];
}

export interface MonthStat {
  month: number;
  lifeNew: number;
  yearNew: number;
  photos: number;
}

export interface YearStats {
  year: number;
  species: number;
  lifeNew: number;
  months: MonthStat[];
}

export interface RegionStat {
  /** null = unknown region. */
  code: string | null;
  species: number;
  photos: number;
  lifeNew: number;
}

export interface SpeciesDetail {
  classId: number;
  number: number | null;
  firstShotAt: string | null;
  lastShotAt: string | null;
  days: number;
  places: number;
  bestRating: number | null;
  flying: number;
  /** All confirmed photos of the species; `photos` holds at most the first 5,000. */
  photoCount: number;
  photos: number[];
}

export type PhotoOrder = "time" | "rating";

export interface PendingGroup {
  groupId: string;
  folder: string;
  folderRel: string;
  spSpeciesEn: string | null;
  spSpeciesCn: string | null;
  classId: number | null;
  count: number;
  avgConf: number | null;
  altSpeciesEn: string | null;
  samplePhotoIds: number[];
  earliest: string | null;
}

export interface PhotoBrief {
  photoId: number;
  stem: string;
  shotAt: string | null;
  rating: number | null;
  spSpeciesEn: string | null;
  spConf: number | null;
  isFlying: boolean;
  present: boolean;
  /** Set for stats_changed / stats_excluded rows; null for group photos. */
  confirmedClassId: number | null;
}

export type Decision =
  | { kind: "accept" }
  | { kind: "reassign"; classId: number }
  | { kind: "exclude" }
  | { kind: "reset" };

export interface RegionName {
  code: string;
  nameEn: string;
  nameZh: string;
}

export interface PhotoLocation {
  folder: string;
  fileName: string;
}

export const statsRoots = () => invoke<RootInfo[]>("stats_roots");
export const statsAddRoot = (path: string) => invoke<void>("stats_add_root", { path });
/** Removes only the root entry; imported data stays. */
export const statsRemoveRoot = (path: string) => invoke<void>("stats_remove_root", { path });
/** Rejects with "busy" when a scan is already running. */
export const statsScan = () => invoke<ScanReport>("stats_scan");
/** True while a scan is running (it survives the page being closed). */
export const statsScanStatus = () => invoke<boolean>("stats_scan_status");
export const statsScanCancel = () => invoke<void>("stats_scan_cancel");

export const statsOverview = (todayYear: number) => invoke<Overview>("stats_overview", { todayYear });
export const statsLifeList = () => invoke<LifeEntry[]>("stats_life_list");
export const statsYears = () => invoke<number[]>("stats_years");
export const statsYear = (year: number) => invoke<YearStats>("stats_year", { year });
export const statsRegions = (parent?: string) => invoke<RegionStat[]>("stats_regions", { parent: parent ?? null });
/** `code` null + `parent` = the unknown-province bucket of that country; both null = unknown country. */
export const statsRegionSpecies = (code?: string, parent?: string) =>
  invoke<SpeciesCount[]>("stats_region_species", { code: code ?? null, parent: parent ?? null });
export const statsSpecies = (classId: number, order: PhotoOrder) =>
  invoke<SpeciesDetail | null>("stats_species", { classId, order });

export const statsPending = (maxConf?: number) =>
  invoke<PendingGroup[]>("stats_pending", { maxConf: maxConf ?? null });
export const statsGroupPhotos = (groupId: string) => invoke<PhotoBrief[]>("stats_group_photos", { groupId });
export const statsDecideGroup = (groupId: string, decision: Decision) =>
  invoke<number>("stats_decide_group", { groupId, decision });
export const statsDecidePhotos = (photoIds: number[], decision: Decision) =>
  invoke<number>("stats_decide_photos", { photoIds, decision });
export const statsChanged = () => invoke<PhotoBrief[]>("stats_changed");
export const statsExcluded = () => invoke<PhotoBrief[]>("stats_excluded");

export const statsSpeciesInfo = (classIds: number[]) => invoke<SpeciesInfo[]>("stats_species_info", { classIds });
export const statsSearchSpecies = (q: string) => invoke<SpeciesInfo[]>("stats_search_species", { q });
export const statsRegionNames = (codes: string[]) => invoke<RegionName[]>("stats_region_names", { codes });

/**
 * Tells the thumbnail workers which photos are on screen; queued requests for
 * others are dropped. Send the visible set only: an EMPTY array means
 * "nothing is wanted" (it never means "everything").
 */
export const statsThumbsWanted = (photoIds: number[]) => invoke<void>("stats_thumbs_wanted", { photoIds });
/** Deletes the thumbnail cache; resolves to the bytes freed. */
export const statsClearThumbCache = () => invoke<number>("stats_clear_thumb_cache");
/** Where a photo's original is now; null while its volume is offline. */
export const statsPhotoLocation = (photoId: number) =>
  invoke<PhotoLocation | null>("stats_photo_location", { photoId });

/** `birdthumb://localhost/<photoId>-<s|m>` (or the Windows http form). */
export const birdThumbUrl = (photoId: number, size: "s" | "m", attempt = 0) =>
  convertFileSrc(`${photoId}-${size}`, "birdthumb") + (attempt > 0 ? `?attempt=${attempt}` : "");

/** Wire form of a failed command; the confirm errors are stable codes, anything else is raw text. */
export const statsErrorKey = (raw: string): { key: string; params?: Record<string, unknown> } | null => {
  const [code, arg] = raw.split(":", 2);
  switch (code) {
    case "unmatched":
      return { key: "stats.errors.unmatched", params: { count: Number(arg) || 0 } };
    case "unknown_species":
      return { key: "stats.errors.unknownSpecies" };
    case "catalog_unavailable":
      return { key: "stats.errors.catalogUnavailable" };
    case "busy":
      return { key: "stats.busy" };
    case "bad_group":
      return { key: "stats.errors.badGroup" };
    case "db_error":
      return { key: "stats.errors.db" };
    default:
      return null;
  }
};

/** Localized text of a failed stats command; unknown strings pass through raw. */
export const statsErrorText = (e: unknown, t: TFunction): string => {
  const raw = String(e);
  const m = statsErrorKey(raw);
  return m ? String(t(m.key, m.params ?? {})) : raw;
};

export interface MetaEntry {
  key: string;
  value: string;
}
/** The attribution and licence lines of `ref.meta`, in key order. */
export const attributionEntries = (meta: readonly MetaEntry[]): MetaEntry[] =>
  meta.filter((m) => /attribution|licen[cs]e/i.test(m.key) && m.value.trim() !== "");
export const statsRefMeta = () => invoke<MetaEntry[]>("stats_ref_meta");

/** zh-CN: zh, zh-TW: zh_tw then zh, otherwise (and as fallback) the English name. */
export function speciesName(info: SpeciesInfo, lang: Language): string {
  if (lang === "zh-CN") return info.zh ?? info.en;
  if (lang === "zh-TW") return info.zhTw ?? info.zh ?? info.en;
  return info.en;
}

/** Date part of an ISO local time ("2026-10-26T08:15:30" → "2026-10-26"); "—" when unknown. */
export function formatShotDate(iso: string | null, _lang: Language): string {
  if (!iso) return "—";
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(iso);
  return m ? m[1] : iso;
}
