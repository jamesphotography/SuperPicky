import { invoke } from "@tauri-apps/api/core";
import type { TFunction } from "i18next";
import { errorText } from "../errorText";
import type { Language } from "../i18n";
import { IS_WINDOWS } from "../platform";
import type { SuperPickyConfig } from "../api";

export type FolderTemplate = "species" | "family_species" | "year_species";
export type IngestMode = "copy" | "move";
export type TreeScope = "artwork_only" | "all";
export type LightState = "mastered" | "record_only" | "unlit";
export type RegionSpeciesState = "mastered" | "record_only" | "missing" | "vagrant";
export type GuessSource = "xmp" | "ai" | "filename" | "none";
export type AchievementPreview = "new_species" | "upgrade_from_record" | "existing_artwork" | "unknown";
export type DuplicateKind = "upgrade_existing" | "smaller_than_existing" | "smaller_in_batch";
export type QualityFilter = "hd" | "print" | "web_only";

export interface DuplicateRelation {
  kind: DuplicateKind;
  existingArtworkId: number | null;
  existingClassId: number | null;
  peerSourcePath: string | null;
  peerFilename: string;
  peerWidth: number | null;
  peerHeight: number | null;
  peerFileSize: number;
}

export interface AtlasConfig {
  archiveRoot: string | null;
  inboxDir: string | null;
  folderTemplate: FolderTemplate;
  ingestMode: IngestMode;
  writeXmp: boolean;
  lastRegion: string | null;
}

export interface SpeciesInfo {
  classId: number;
  en: string;
  zh: string | null;
  zhTw: string | null;
  sci: string | null;
  orderSci: string | null;
  orderZh: string | null;
  familySci: string | null;
  familyZh: string | null;
  familyEn: string | null;
  genus: string | null;
  genusZh: string | null;
  iocSort: number | null;
  iucn: string | null;
  gbifRarity: number | null;
  chinaProtection: string | null;
}

export interface RegionInfo {
  code: string;
  parent: string | null;
  nameEn: string;
  nameZh: string;
  hasChecklist: boolean;
}

export interface ThumbRef {
  kind: "a" | "r";
  id: number;
}

export interface InboxSummary {
  inboxDir: string | null;
  online: boolean;
  pendingCount: number;
  pendingPaths: string[];
  truncated: boolean;
}

export interface IngestProgress {
  done: number;
  total: number;
  current: string;
}

export interface AiAlternative {
  classId: number;
  en: string;
  zh: string | null;
  confidence: number;
}

export interface IngestCandidate {
  sourcePath: string;
  fileName: string;
  fileExt: string;
  fileSize: number;
  mtimeSec: number;
  contentHash: string;
  width: number | null;
  height: number | null;
  shotAt: string | null;
  subsecOriginal: string | null;
  dhash: string | null;
  lat: number | null;
  lon: number | null;
  country: string | null;
  region: string | null;
  camera: string | null;
  lens: string | null;
  focalMm: number | null;
  aperture: string | null;
  shutter: string | null;
  iso: number | null;
  xmpTitle: string | null;
  xmpKeywords: string[];
  suggestedClassId: number | null;
  suggestedSpecies: SpeciesInfo | null;
  guessSource: GuessSource;
  aiConfidence: number | null;
  alternatives: AiAlternative[];
  achievement: AchievementPreview;
  duplicateRelation: DuplicateRelation | null;
}

export interface PrepareResult {
  candidates: IngestCandidate[];
  skippedDuplicates: number;
}

export interface CommitItem {
  sourcePath: string;
  classId: number;
  shotAt: string | null;
  subsecOriginal?: string | null;
  dhash?: string | null;
  replaceArtworkId?: number | null;
  lat: number | null;
  lon: number | null;
  country: string | null;
  region: string | null;
  placeNote: string | null;
  camera: string | null;
  lens: string | null;
  focalMm: number | null;
  aperture: string | null;
  shutter: string | null;
  iso: number | null;
  width: number | null;
  height: number | null;
  isFlying: boolean;
  rating: number;
  caption: string | null;
  tags: string[];
}

export interface CommitResult {
  archived: number;
  skippedDuplicates: number;
  newSpecies: number;
  upgradedFromRecord: number;
  upgradedResolution: number;
  errors: string[];
}

export interface ArtworkItem {
  id: number;
  fileRel: string;
  absPath: string | null;
  origFilename: string;
  fileExt: string;
  fileSize: number;
  width: number | null;
  height: number | null;
  classId: number;
  species: SpeciesInfo | null;
  shotAt: string | null;
  archivedAt: string;
  lat: number | null;
  lon: number | null;
  country: string | null;
  region: string | null;
  placeNote: string | null;
  camera: string | null;
  lens: string | null;
  focalMm: number | null;
  aperture: string | null;
  shutter: string | null;
  iso: number | null;
  isFlying: boolean;
  rating: number;
  caption: string | null;
  tags: string[];
  isCover: boolean;
}

export interface ArtworkFilter {
  query?: string | null;
  classId?: number | null;
  country?: string | null;
  region?: string | null;
  year?: string | null;
  lens?: string | null;
  tag?: string | null;
  flyingOnly?: boolean | null;
  qualityTier?: QualityFilter | null;
}

export interface PortfolioFacets {
  years: string[];
  lenses: string[];
  tags: string[];
  totalArtworks: number;
  totalMasteredSpecies: number;
  totalRecordOnlySpecies: number;
}

export interface ArtworkMetaUpdate {
  id: number;
  isFlying: boolean;
  rating: number;
  caption: string | null;
  placeNote: string | null;
  country: string | null;
  region: string | null;
  tags: string[];
}

export interface FieldRecordItem {
  id: number;
  classId: number;
  species: SpeciesInfo | null;
  shotAt: string | null;
  recordedAt: string;
  lat: number | null;
  lon: number | null;
  country: string | null;
  region: string | null;
  placeNote: string | null;
  sourceFolder: string | null;
  sourceFilename: string | null;
  camera: string | null;
  lens: string | null;
  focalMm: number | null;
  isFlying: boolean;
}

export interface AddFieldRecordRequest {
  photoPath: string;
  classId: number;
  birdBbox: string | null;
  shotAt: string | null;
  country: string | null;
  region: string | null;
  placeNote: string | null;
  isFlying: boolean;
}

export interface AddFieldRecordResult {
  record: FieldRecordItem;
  alreadyExisted: boolean;
  litNewSpecies: boolean;
}

export interface SpeciesArchiveDetail {
  species: SpeciesInfo;
  artworks: ArtworkItem[];
  records: FieldRecordItem[];
  firstShotAt: string | null;
  regions: string[];
}

export interface OrderNode {
  orderSci: string;
  orderZh: string | null;
  sortKey: number;
  totalSpecies: number;
  familyCount: number;
  masteredSpecies: number;
  recordOnlySpecies: number;
  covers: ThumbRef[];
}

export interface TreeOverview {
  totalSpecies: number;
  totalOrders: number;
  totalFamilies: number;
  masteredSpecies: number;
  recordOnlySpecies: number;
  litOrders: number;
  litFamilies: number;
  orders: OrderNode[];
}

export interface FamilyNode {
  orderSci: string;
  orderZh: string | null;
  familySci: string;
  familyEn: string | null;
  familyZh: string | null;
  sortKey: number;
  totalSpecies: number;
  genusCount: number;
  masteredSpecies: number;
  recordOnlySpecies: number;
  covers: ThumbRef[];
}

export interface TreeSpeciesNode {
  species: SpeciesInfo;
  state: LightState;
  artworkCount: number;
  recordCount: number;
  hasFlying: boolean;
  firstShotAt: string | null;
  cover: ThumbRef | null;
}

export interface GenusNode {
  genus: string;
  genusZh: string | null;
  sortKey: number;
  totalSpecies: number;
  masteredSpecies: number;
  recordOnlySpecies: number;
  species: TreeSpeciesNode[];
}

export interface RegionSpeciesEntry {
  species: SpeciesInfo;
  state: RegionSpeciesState;
  artworkCount: number;
  recordCount: number;
  gbifRecords: number | null;
  /** 本地区按记录数的百分位（100 = 最常见） / Percentile by local record count. */
  commonness: number | null;
  cover: ThumbRef | null;
}

export interface RegionTaxonGroup {
  id: string;
  titleZh: string | null;
  titleEn: string | null;
  titleSci: string;
  sortKey: number;
  masteredCount: number;
  recordOnlyCount: number;
  totalCount: number;
  species: RegionSpeciesEntry[];
}

export interface RegionNeedsSnapshot {
  region: string;
  regionNameEn: string | null;
  regionNameZh: string | null;
  isUnfiltered: boolean;
  masteredCount: number;
  recordOnlyCount: number;
  totalCount: number;
  families: RegionTaxonGroup[];
  genera: RegionTaxonGroup[];
  missingByRarity: RegionSpeciesEntry[];
  upgradeList: RegionSpeciesEntry[];
  vagrants: RegionSpeciesEntry[];
}

export interface MapRegionPolygon {
  code: string;
  parent: string | null;
  nameEn: string;
  nameZh: string;
  path: string;
  bbox: [number, number, number, number];
  cx: number;
  cy: number;
}

export interface RegionCount {
  code: string;
  masteredSpecies: number;
  recordOnlySpecies: number;
  artworkCount: number;
}

export interface GpsSpotSpecies {
  species: SpeciesInfo;
  isMastered: boolean;
  cover: ThumbRef | null;
}

export interface GpsSpot {
  id: string;
  lat: number;
  lon: number;
  x: number;
  y: number;
  country: string | null;
  region: string | null;
  placeLabel: string | null;
  speciesCount: number;
  artworkCount: number;
  recordCount: number;
  cover: ThumbRef | null;
  species: GpsSpotSpecies[];
}

export interface RegionMapStats {
  regions: RegionCount[];
  gpsSpots: GpsSpot[];
  totalCountries: number;
  totalSubregions: number;
  totalMasteredSpecies: number;
  totalRecordOnlySpecies: number;
}

export interface MetaEntry {
  key: string;
  value: string;
}

const BIRDTHUMB_ORIGIN = IS_WINDOWS ? "http://birdthumb.localhost" : "birdthumb://localhost";

/** URL for an archived artwork (`a`) or right-clicked field record (`r`) thumbnail. */
export function atlasThumbUrl(kind: "a" | "r", id: number, size: "s" | "m" | "l" = "s"): string {
  return `${BIRDTHUMB_ORIGIN}/${kind}-${id}-${size}`;
}

/** URL-safe base64 encoding for UTF-8 strings (used for unarchived inbox preview URLs). */
export function toBase64Url(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function sourcePreviewUrl(sourcePath: string): string {
  return `${BIRDTHUMB_ORIGIN}/src-${toBase64Url(sourcePath)}`;
}

/**
 * 这张高清版要替换掉的作品；所选鸟种和那件作品不同时为 null，按新作品入库。
 * The artwork a sharper export replaces; null when another species is chosen, so it is added.
 */
export function upgradeTarget(relation: DuplicateRelation | null, classId: number | null): number | null {
  if (relation?.kind !== "upgrade_existing" || classId === null) return null;
  return relation.existingClassId === classId ? relation.existingArtworkId : null;
}

/**
 * 详情页里改完一张的鸟种后该停在哪一页：旧鸟种没东西了就跟到新鸟种。
 * Which species page to show after a reassign: follow the photo once the old one is empty.
 */
export function pageAfterReassign(
  page: { artworks: readonly { id: number }[]; records: readonly unknown[] },
  movedId: number,
  oldClassId: number,
  newClassId: number,
): number {
  const left = page.artworks.some((a) => a.id !== movedId) || page.records.length > 0;
  return left ? oldClassId : newClassId;
}

export function speciesName(s: Pick<SpeciesInfo, "en" | "zh" | "zhTw"> | null | undefined, lang: Language): string {
  if (!s) return "";
  if (lang === "en") return s.en;
  if (lang === "zh-TW") return s.zhTw || s.zh || s.en;
  return s.zh || s.en;
}

export function orderDisplayName(orderSci: string, orderZh: string | null, lang: Language): string {
  if (lang === "en") return orderSci;
  return orderZh ? `${orderZh}` : orderSci;
}

export function familyDisplayName(
  familySci: string | null,
  familyEn: string | null,
  familyZh: string | null,
  lang: Language,
): string {
  if (lang === "en") return familyEn || familySci || "";
  return familyZh || familyEn || familySci || "";
}

export function regionDisplayName(
  code: string | null | undefined,
  regions: readonly RegionInfo[],
  lang: Language,
): string {
  if (!code) return "";
  const hit = regions.find((r) => r.code === code);
  if (!hit) return code;
  return lang === "en" ? hit.nameEn : hit.nameZh || hit.nameEn;
}

export function formatShortDate(iso: string | null | undefined): string {
  if (!iso) return "";
  return iso.slice(0, 10);
}

export function attributionEntries(meta: readonly MetaEntry[]): MetaEntry[] {
  return meta.filter((m) => m.key.startsWith("attribution_") || m.key.startsWith("source_"));
}

export function atlasErrorText(err: unknown, t: TFunction): string {
  const raw = errorText(err);
  if (raw === "archive_root_not_set") return t("atlas.errors.archiveRootNotSet");
  if (raw === "archive_root_offline") return t("atlas.errors.archiveRootOffline");
  if (raw === "atlas_unavailable") return t("atlas.errors.unavailable");
  return raw;
}

export const TOP_COUNTRY_CODES = ["CN", "AU", "US", "JP", "TW", "HK", "GB", "MY", "SG", "ID", "BR"] as const;

// ---- Tauri commands ----

export const atlasGetConfig = () => invoke<AtlasConfig>("atlas_get_config");
export const atlasSetConfig = (config: AtlasConfig) => invoke<AtlasConfig>("atlas_set_config", { config });
export const atlasScanInbox = () => invoke<InboxSummary>("atlas_scan_inbox");
export const atlasPrepareFiles = (paths: string[], runAi: boolean, spConfig?: SuperPickyConfig) =>
  invoke<PrepareResult>("atlas_prepare_files", { paths, runAi, spConfig });
export const atlasIgnoreInboxFile = (sourcePath: string) => invoke<void>("atlas_ignore_inbox_file", { sourcePath });
export const atlasCommitIngest = (items: CommitItem[]) => invoke<CommitResult>("atlas_commit_ingest", { items });
export const atlasListArtworks = (filter: ArtworkFilter) => invoke<ArtworkItem[]>("atlas_list_artworks", { filter });
export const atlasPortfolioFacets = () => invoke<PortfolioFacets>("atlas_portfolio_facets");
export const atlasUpdateArtwork = (update: ArtworkMetaUpdate) => invoke<ArtworkItem>("atlas_update_artwork", { update });
export const atlasReassignSpecies = (artworkId: number, newClassId: number) =>
  invoke<ArtworkItem>("atlas_reassign_species", { artworkId, newClassId });
export const atlasSetSpeciesCover = (classId: number, artworkId: number) =>
  invoke<void>("atlas_set_species_cover", { classId, artworkId });
export const atlasDeleteArtwork = (artworkId: number, trashFile: boolean) =>
  invoke<void>("atlas_delete_artwork", { artworkId, trashFile });
export const atlasAddFieldRecord = (request: AddFieldRecordRequest) =>
  invoke<AddFieldRecordResult>("atlas_add_field_record", { request });
export const atlasDeleteFieldRecord = (recordId: number) => invoke<void>("atlas_delete_field_record", { recordId });
export const atlasSpeciesDetail = (classId: number) => invoke<SpeciesArchiveDetail>("atlas_species_detail", { classId });
export const atlasTreeOverview = (scope: TreeScope, regionCode: string | null) =>
  invoke<TreeOverview>("atlas_tree_overview", { scope, regionCode });
export const atlasTreeFamilies = (orderSci: string | null, scope: TreeScope, regionCode: string | null) =>
  invoke<FamilyNode[]>("atlas_tree_families", { orderSci, scope, regionCode });
export const atlasTreeFamilySpecies = (familySci: string, scope: TreeScope, regionCode: string | null) =>
  invoke<GenusNode[]>("atlas_tree_family_species", { familySci, scope, regionCode });
export const atlasRegionList = () => invoke<RegionInfo[]>("atlas_region_list");
export const atlasRegionMapGeometry = (level: number, parent: string | null) =>
  invoke<MapRegionPolygon[]>("atlas_region_map_geometry", { level, parent });
export const atlasRegionMapStats = () => invoke<RegionMapStats>("atlas_region_map_stats");
export const atlasRegionNeeds = (regionCode: string) => invoke<RegionNeedsSnapshot>("atlas_region_needs", { regionCode });
export const atlasSearchSpecies = (query: string) => invoke<SpeciesInfo[]>("atlas_search_species", { query });
export const atlasMatchSpeciesName = (name: string) => invoke<SpeciesInfo | null>("atlas_match_species_name", { name });
export const atlasRefMeta = () => invoke<MetaEntry[]>("atlas_ref_meta");
export const atlasClearThumbCache = () => invoke<number>("atlas_clear_thumb_cache");
