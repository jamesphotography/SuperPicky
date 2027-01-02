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
export type GuessSource = "xmp" | "library" | "culled" | "ai" | "filename" | "none";
export type AchievementPreview = "new_species" | "upgrade_from_record" | "existing_artwork" | "unknown";
export type DuplicateKind = "upgrade_existing" | "smaller_than_existing" | "smaller_in_batch";
export type QualityFilter = "hd" | "print" | "web_only";

export interface DuplicateRelation {
  kind: DuplicateKind;
  existingArtworkId: number | null;
  existingClassId: number | null;
  /** 能证明是同一次曝光；否则只是看着像 / Proven to be one exposure, not just alike. */
  certain: boolean;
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
  /** 超出一次上限、还没看的张数 / Files beyond one review, not looked at yet. */
  notAnalyzed: number;
}

export interface CommitItem {
  sourcePath: string;
  classId: number;
  shotAt: string | null;
  subsecOriginal?: string | null;
  dhash?: string | null;
  replaceArtworkId?: number | null;
  replacesClassId?: number | null;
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

export interface ReassignResult {
  artwork: ArtworkItem;
  /** 鸟种已改，但文件里的标注没写进去 / The species changed but the file's labels did not. */
  xmpFailed: boolean;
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

/** 批量收录清单里的一张 / One photo of the batch record list. */
export interface RecordCandidate {
  photoPath: string;
  fileName: string;
  species: SpeciesInfo;
  confidence: number | null;
  rating: number;
  shotAt: string | null;
  country: string | null;
  region: string | null;
  isFlying: boolean;
  photos: number;
  alreadyRecorded: boolean;
}

export interface RecordPlan {
  folders: number;
  items: RecordCandidate[];
  litClassIds: number[];
  skippedPhotos: number;
  unknownNames: string[];
  unreadable: string[];
}

export interface BatchRecordItem {
  photoPath: string;
  classId: number;
  country: string | null;
  region: string | null;
  isFlying: boolean;
}

export interface BatchRecordResult {
  batchId: string;
  recorded: number;
  alreadyExisted: number;
  newSpecies: number;
  cancelled: boolean;
  errors: string[];
}

/** 以前的一次批量收录 / A past batch of records. */
export interface RecordBatch {
  batchId: string;
  recordedAt: string;
  records: number;
  species: number;
  folder: string | null;
}

/** 开场动画里的一张照片 / One photo of the opening animation. */
export interface OpeningPhoto {
  kind: "a" | "r";
  id: number;
  species: SpeciesInfo;
  shotAt: string | null;
  country: string | null;
  region: string | null;
  isNew: boolean;
  /** 只有演示照片有：随软件带的图片 / Demo photos only: the bundled pictures. */
  demo?: { s: string; l?: string };
}

/** 照片最多 150 张，数字是全部的 / At most 150 photos; the numbers cover everything. */
export interface Opening {
  photos: OpeningPhoto[];
  artworks: number;
  records: number;
  species: number;
  families: number;
  places: number;
  newSpecies: number;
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
  /** 能选的年份，新的在前 / The years to choose from, newest first. */
  years: string[];
}

/** 一年（或全部）的数字 / The numbers of one year, or of all. */
export interface Recap {
  /** 有照片的年份，新的在前 / Years with photos, newest first. */
  years: string[];
  /** null 是全部 / null is every year. */
  year: string | null;
  species: number;
  /** 首次出现在生命树里的鸟种；看全部时为 null / First seen in the atlas that year; null for all years. */
  newSpecies: number | null;
  artworks: number;
  records: number;
  places: RecapPlace[];
  noPlace: number;
  noDate: number;
  bars: RecapBar[];
  fresh: RecapSpecies[];
  /** 这个范围里的全部鸟种，按分类顺序 / Every species in range, in taxonomic order. */
  seen: SpeciesInfo[];
}

export interface RecapPlace {
  code: string;
  species: number;
}

export interface RecapBar {
  /** "01"–"12"，或四位年份 / Or a four-digit year. */
  key: string;
  species: number;
  photos: number;
}

export interface RecapSpecies {
  species: SpeciesInfo;
  cover: ThumbRef;
}

export interface MetaEntry {
  key: string;
  value: string;
}

export const BIRDTHUMB_ORIGIN = IS_WINDOWS ? "http://birdthumb.localhost" : "birdthumb://localhost";

// 缩略图按 id 寻址，而高清替换沿用 id、删除后 id 会复用：改过数据就换地址，免得用到缓存旧图。
// Thumbnails are addressed by id, which an upgrade keeps and a delete frees, so any edit changes the address.
let thumbVersion = Date.now();

async function changingThumbs<T>(command: string, args: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(command, args);
  } finally {
    thumbVersion += 1;
  }
}

/** URL for an archived artwork (`a`) or right-clicked field record (`r`) thumbnail. */
export function atlasThumbUrl(kind: "a" | "r", id: number, size: "s" | "m" | "l" = "s"): string {
  return `${BIRDTHUMB_ORIGIN}/${kind}-${id}-${size}?v=${thumbVersion}`;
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

/** 选过片的照片，裁到鸟周围 / A culled photo cropped to its bird. */
export function culledBirdUrl(photoPath: string): string {
  return `${BIRDTHUMB_ORIGIN}/bird-${toBase64Url(photoPath)}`;
}

/**
 * 这张高清版要替换掉的作品；所选鸟种和那件作品不同、或用户要两张都留时为 null，按新作品入库。
 * The artwork a sharper export replaces; null when another species is chosen or both are kept,
 * so it is added.
 */
export function upgradeTarget(
  relation: DuplicateRelation | null,
  classId: number | null,
  keepBoth = false,
): number | null {
  if (keepBoth || relation?.kind !== "upgrade_existing" || classId === null) return null;
  return relation.existingClassId === classId ? relation.existingArtworkId : null;
}

/**
 * 文件自己写着、却被用户改掉的鸟种，它的关键词要从归档文件里去掉；其他来源的猜测没写在文件里。
 * The species the file itself names and the user changed, whose keywords have to go. Guesses from
 * elsewhere are not written in the file.
 */
export function replacedSpecies(
  guess: Pick<IngestCandidate, "guessSource" | "suggestedSpecies">,
  classId: number,
): number | null {
  const named = guess.guessSource === "xmp" ? (guess.suggestedSpecies?.classId ?? null) : null;
  return named === classId ? null : named;
}

/**
 * 只是画面像、证明不了是同一次曝光（可能是连拍的另一张）时，默认两张都留。
 * Photos that only look alike may be two burst frames, so both are kept unless the user replaces one.
 */
export function keepsBothByDefault(relation: DuplicateRelation | null): boolean {
  return relation?.kind === "upgrade_existing" && !relation.certain;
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

/** 核对窗里要提醒看一眼的：没鸟种，或识别（包括选片时的识别）把握不到 80%。
 *  Rows to look at again: no species, or a Bird ID, now or while culling, below 80%. */
export function needsSpeciesCheck(hasSpecies: boolean, source: GuessSource, confidence: number | null): boolean {
  return !hasSpecies || ((source === "ai" || source === "culled") && (confidence ?? 1) < 0.8);
}

/** 识别把握；手动改过的（100%）不写 / Bird ID confidence; not shown when set by hand (100%). */
export function culledConfidence(confidence: number | null): string {
  return confidence === null || confidence >= 1 ? "" : ` ${Math.round(confidence * 100)}%`;
}

export function attributionEntries(meta: readonly MetaEntry[]): MetaEntry[] {
  return meta.filter((m) => m.key.startsWith("attribution_") || m.key.startsWith("source_"));
}

export function atlasErrorText(err: unknown, t: TFunction): string {
  const raw = errorText(err);
  if (raw === "archive_root_not_set") return t("atlas.errors.archiveRootNotSet");
  if (raw === "archive_root_offline") return t("atlas.errors.archiveRootOffline");
  if (raw.startsWith("trash_failed|")) {
    return t("atlas.errors.trashFailed", { path: raw.slice("trash_failed|".length) });
  }
  const missing = ": file not found";
  if (raw.endsWith(missing)) return t("atlas.errors.fileNotFound", { path: raw.slice(0, -missing.length) });
  if (raw === "atlas_unavailable") return t("atlas.errors.unavailable");
  return raw;
}

export const TOP_COUNTRY_CODES = ["CN", "AU", "US", "JP", "TW", "HK", "GB", "MY", "SG", "ID", "BR"] as const;

/** 生命之树能选的地区：只列拍到过鸟的，正在看的总在其中。
 *  Regions offered in the tree: those with birds, and always the current one. */
export function litRegions(
  regions: readonly RegionInfo[],
  counts: readonly RegionCount[],
  scope: TreeScope,
  current: string,
): { region: RegionInfo; species: number }[] {
  const lit = new Map(counts.map((c) => [c.code, c.masteredSpecies + (scope === "all" ? c.recordOnlySpecies : 0)]));
  return regions
    .map((region) => ({ region, species: lit.get(region.code) ?? 0 }))
    .filter((r) => r.species > 0 || r.region.code === current);
}

/** 批量补选地区：只填没有地区的行，以及上一次批量填的行。
 *  Batch region: fills rows without a region and rows filled by an earlier batch choice. */
export function batchRegionRows<T extends { country: string | null; region: string | null; batchRegion?: boolean }>(
  rows: T[],
  code: string,
): T[] {
  const country = code ? code.split("-")[0] : null;
  const region = code.includes("-") ? code : null;
  return rows.map((r) =>
    !r.batchRegion && (r.country || r.region) ? r : { ...r, country, region, batchRegion: code !== "" },
  );
}

/** 编辑框内容 → 保存请求；表单没有的字段原样带回（后端是整行覆盖）。
 *  Form → save request. The backend overwrites the whole row, so untouched fields go back as they were. */
export function artworkUpdate(
  art: Pick<ArtworkMetaUpdate, "id" | "isFlying" | "placeNote" | "country" | "region">,
  form: { rating: number; caption: string; tags: string },
): ArtworkMetaUpdate {
  const { id, isFlying, placeNote, country, region } = art;
  const tags = form.tags.split(/[,，]/).map((s) => s.trim()).filter(Boolean);
  return {
    id,
    isFlying,
    placeNote,
    country,
    region,
    rating: form.rating,
    caption: form.caption.trim() || null,
    tags: [...new Set(tags)],
  };
}

// ---- Tauri commands ----

export const atlasGetConfig = () => invoke<AtlasConfig>("atlas_get_config");
export const atlasSetConfig = (config: AtlasConfig) => invoke<AtlasConfig>("atlas_set_config", { config });
export const atlasScanInbox = () => invoke<InboxSummary>("atlas_scan_inbox");
export const atlasPrepareFiles = (paths: string[], runAi: boolean, recentFolders: string[], spConfig?: SuperPickyConfig) =>
  invoke<PrepareResult>("atlas_prepare_files", { paths, runAi, spConfig, recentFolders });
export const atlasCancelPrepare = () => invoke<void>("atlas_cancel_prepare");
export const atlasIgnoreInboxFile = (sourcePath: string) => invoke<void>("atlas_ignore_inbox_file", { sourcePath });
export const atlasCommitIngest = (items: CommitItem[]) => changingThumbs<CommitResult>("atlas_commit_ingest", { items });
export const atlasListArtworks = (filter: ArtworkFilter) => invoke<ArtworkItem[]>("atlas_list_artworks", { filter });
export const atlasPortfolioFacets = () => invoke<PortfolioFacets>("atlas_portfolio_facets");
export const atlasUpdateArtwork = (update: ArtworkMetaUpdate) => invoke<ArtworkItem>("atlas_update_artwork", { update });
export const atlasReassignSpecies = (artworkId: number, newClassId: number) =>
  invoke<ReassignResult>("atlas_reassign_species", { artworkId, newClassId });
export const atlasSetSpeciesCover = (classId: number, artworkId: number) =>
  invoke<void>("atlas_set_species_cover", { classId, artworkId });
export const atlasDeleteArtwork = (artworkId: number, trashFile: boolean) =>
  changingThumbs<void>("atlas_delete_artwork", { artworkId, trashFile });
export const atlasAddFieldRecord = (request: AddFieldRecordRequest) =>
  changingThumbs<AddFieldRecordResult>("atlas_add_field_record", { request });
/** 取消时返回 null / Null once cancelled. */
export const atlasPlanRecords = (folder: string | null, paths: string[]) =>
  invoke<RecordPlan | null>("atlas_plan_records", { folder, paths });
export const atlasCommitRecords = (items: BatchRecordItem[]) =>
  changingThumbs<BatchRecordResult>("atlas_commit_records", { items });
export const atlasCancelRecords = () => invoke<void>("atlas_cancel_records");
/** 给了年份就只取那一年，"all" 是全部；数字都同回顾页 / With a year only that year, or "all"; numbers then match the recap. */
export const atlasOpening = (since: string | null, year: string | null = null) =>
  invoke<Opening>("atlas_opening", { since, year });
export const atlasDemoSpecies = (classIds: number[]) => invoke<SpeciesInfo[]>("atlas_demo_species", { classIds });
/** 视频按原始字节送过去，不转 base64；路径放在请求头里 / The bytes go as they are; the path travels in a header. */
export const atlasSaveVideo = (path: string, video: ArrayBuffer) =>
  invoke<string>("atlas_save_video", video, { headers: { "x-path": toBase64Url(path) } });
export const atlasSaveImage = (path: string, jpeg: ArrayBuffer) =>
  invoke<string>("atlas_save_image", jpeg, { headers: { "x-path": toBase64Url(path) } });
export const atlasCopyImage = (jpeg: ArrayBuffer) => invoke<void>("atlas_copy_image", jpeg);
export interface FontFamily {
  name: string;
  /** 字体自带的中文名 / The Chinese name the font gives itself. */
  zh: string | null;
  hans: boolean;
  hant: boolean;
  latin: boolean;
}
export const atlasCardFonts = () => invoke<FontFamily[]>("atlas_card_fonts");
export const atlasCardFont = (family: string, bold: boolean) => invoke<ArrayBuffer>("atlas_card_font", { family, bold });
export const atlasShareAuthor = () => invoke<string | null>("atlas_share_author");
export const atlasSetShareAuthor = (author: string | null) => invoke<void>("atlas_set_share_author", { author });
export const atlasOpeningPhoto = () => invoke<number | null>("atlas_opening_photo");
export const atlasSetOpeningPhoto = (artworkId: number | null) =>
  invoke<void>("atlas_set_opening_photo", { artworkId });
export const atlasRecordBatches = () => invoke<RecordBatch[]>("atlas_record_batches");
export const atlasUndoRecordBatch = (batchId: string) =>
  changingThumbs<number>("atlas_undo_record_batch", { batchId });
export const atlasDeleteFieldRecord = (recordId: number) => changingThumbs<void>("atlas_delete_field_record", { recordId });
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
export const atlasRegionMapStats = (year: string | null) => invoke<RegionMapStats>("atlas_region_map_stats", { year });
/** year：null 为最近有成片的一年，"all" 为全部 / null is the latest year with artworks, "all" is everything. */
export const atlasRecap = (year: string | null) => invoke<Recap>("atlas_recap", { year });
export const atlasRegionNeeds = (regionCode: string, year: string | null) =>
  invoke<RegionNeedsSnapshot>("atlas_region_needs", { regionCode, year });
export const atlasSearchSpecies = (query: string) => invoke<SpeciesInfo[]>("atlas_search_species", { query });
export const atlasMatchSpeciesName = (name: string) => invoke<SpeciesInfo | null>("atlas_match_species_name", { name });
export const atlasRefMeta = () => invoke<MetaEntry[]>("atlas_ref_meta");
export const atlasClearThumbCache = () => invoke<number>("atlas_clear_thumb_cache");
