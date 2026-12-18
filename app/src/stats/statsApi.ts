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
  /** Photos whose original file is gone: left out of the statistics. */
  filesMissing: number;
  /** Species cards on the 新鸟种 page after the scan, and how many of them the scan added. */
  newSpecies: number;
  newSpeciesAdded: number;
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
  /** Species cards waiting on the 新鸟种 page. */
  newSpecies: number;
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
  /** Counted photos of the species. */
  photoCount: number;
}

/** A card of the 新鸟种 page: one SuperPicky species key with no decision yet. */
export interface NewSpecies {
  /** `"<classId>"` or `"unmatched:<name>"`. */
  spKey: string;
  classId: number | null;
  spSpeciesEn: string | null;
  spSpeciesCn: string | null;
  photos: number;
  days: number;
  firstShotAt: string | null;
  firstCountry: string | null;
  firstRegion: string | null;
  /** 0–1. */
  avgConf: number | null;
  /** SuperPicky's below-threshold guess when it differs from the species. */
  altSpeciesEn: string | null;
  altClassId: number | null;
  /** 0–1. */
  altConf: number | null;
  bestPhotoId: number;
  samplePhotoIds: number[];
}

export interface RejectedSpecies {
  spKey: string;
  classId: number | null;
  spSpeciesEn: string | null;
  photos: number;
  decidedAt: string;
}

export type SpeciesDecision = { kind: "accept" } | { kind: "reassign"; classId: number } | { kind: "reject" };

/** One (species, day, place) record of a confirmed species. `day` is "" and `place` "/" when unknown. */
export interface SpeciesRecord {
  day: string;
  place: string;
  country: string | null;
  region: string | null;
  photos: number;
  bestPhotoId: number;
}

export type RecordAction = { kind: "exclude" } | { kind: "reassign"; classId: number };

export interface PhotoBrief {
  photoId: number;
  stem: string;
  shotAt: string | null;
  rating: number | null;
  spSpeciesEn: string | null;
  spConf: number | null;
  isFlying: boolean;
  present: boolean;
  confirmedClassId: number | null;
}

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
export const statsSpecies = (classId: number) => invoke<SpeciesDetail | null>("stats_species", { classId });
export const statsSpeciesRecords = (classId: number) => invoke<SpeciesRecord[]>("stats_species_records", { classId });
export const statsRecordPhotos = (classId: number, day: string, place: string) =>
  invoke<PhotoBrief[]>("stats_record_photos", { classId, day, place });
/** Resolves to the number of photos affected. */
export const statsOverrideRecord = (classId: number, day: string, place: string, action: RecordAction) =>
  invoke<number>("stats_override_record", { classId, day, place, action });

export const statsNewSpecies = () => invoke<NewSpecies[]>("stats_new_species");
/** At most 20 representative photos of a card, best first. */
export const statsNewSpeciesPhotos = (spKey: string) => invoke<PhotoBrief[]>("stats_new_species_photos", { spKey });
/** Resolves to a row count that is only informative: reload the list afterwards. */
export const statsDecideSpecies = (spKey: string, decision: SpeciesDecision) =>
  invoke<number>("stats_decide_species", { spKey, decision });
export const statsUnreject = (spKey: string) => invoke<void>("stats_unreject", { spKey });
/** Drops every decision for the species; its photos return to 新鸟种. */
export const statsUndoSpecies = (classId: number) => invoke<number>("stats_undo_species", { classId });
export const statsRejectedSpecies = () => invoke<RejectedSpecies[]>("stats_rejected_species");
export const statsUnidentifiedCount = () => invoke<number>("stats_unidentified_count");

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
/** `s`: the bird cropped out (cached); `m` / `l`: the whole frame at 800 / 2048 px. */
export const birdThumbUrl = (photoId: number, size: "s" | "m" | "l", attempt = 0) =>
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
    case "bad_key":
      return { key: "stats.errors.badKey" };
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
