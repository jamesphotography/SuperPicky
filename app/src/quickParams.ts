/** 选片台的参数，从引擎设置读出 / The workbench's quick parameters, read from the engine's settings. */
import { parseBirdIdLocation } from "./birdidLocation";
import { toFolderLayout, type SpFolderLayout } from "./spQueue";

export interface QuickParams {
  loaded: boolean;
  skillLevel: string;
  ratingAlgorithm: "v2" | "v1";
  flightCheck: boolean;
  burstCheck: boolean;
  birdidAuto: boolean;
  /** 识鸟手选国家代码（null = 自动 GPS）/ Manual Bird-ID country code (null = auto GPS). */
  birdidCountry: string | null;
  /** 识鸟手选省州代码（null = 整个国家）/ Manual Bird-ID region code (null = entire country). */
  birdidRegion: string | null;
  quota3: number;
  quota2: number;
  /** Aesthetics share of the V2 ranking, %. */
  aesShare: number;
  sharpness: number;
  aesthetics: number;
  /** Where photos go after culling; "flat" leaves them in place. */
  folderLayout: SpFolderLayout;
  /** Metadata settings, only to warn when stars will not be written into the photos. */
  metadataMode: string;
  metadataRating: boolean;
}

export const DEFAULT_PARAMS: QuickParams = {
  loaded: false,
  skillLevel: "intermediate",
  ratingAlgorithm: "v2",
  flightCheck: true,
  burstCheck: true,
  birdidAuto: true,
  birdidCountry: null,
  birdidRegion: null,
  quota3: 15,
  quota2: 25,
  aesShare: 35,
  sharpness: 400,
  aesthetics: 5.0,
  folderLayout: "species-first",
  metadataMode: "embedded",
  metadataRating: true,
};

/** Takes engine setting values over into the quick parameters; other keys are ignored. */
export function applyEngineValues(prev: QuickParams, vals: Record<string, unknown>): QuickParams {
  const pick = <T,>(key: string, convert: (v: unknown) => T, old: T): T =>
    vals[key] !== undefined && vals[key] !== null ? convert(vals[key]) : old;
  const loc = vals["birdid_location"] !== undefined ? parseBirdIdLocation(vals["birdid_location"]) : null;
  return {
    ...prev,
    skillLevel: pick("skill_level", String, prev.skillLevel),
    ratingAlgorithm: pick("rating_algorithm", (v) => (v === "v1" ? "v1" : "v2"), prev.ratingAlgorithm),
    flightCheck: pick("flight_check", Boolean, prev.flightCheck),
    burstCheck: pick("burst_check", Boolean, prev.burstCheck),
    birdidAuto: pick("birdid_auto_identify", Boolean, prev.birdidAuto),
    birdidCountry: loc ? loc.country : prev.birdidCountry,
    birdidRegion: loc ? loc.region : prev.birdidRegion,
    quota3: pick("rating_quota3", Number, prev.quota3),
    quota2: pick("rating_quota2", Number, prev.quota2),
    aesShare: pick("v2_aesthetics_weight", Number, prev.aesShare),
    sharpness: pick("rating_sharpness", Number, prev.sharpness),
    aesthetics: pick("rating_aesthetics", Number, prev.aesthetics),
    folderLayout: pick("folder_layout", toFolderLayout, prev.folderLayout),
    metadataMode: pick("metadata_write_mode", String, prev.metadataMode),
    metadataRating: pick("metadata_write_rating", Boolean, prev.metadataRating),
  };
}

/**
 * 选片台一项设置存盘时的 `key=value`。引擎的选项值（如 `flat`）要原样发，套 JSON 会多出引号而被拒绝。
 *
 * The `key=value` pair that stores one quick setting. The engine takes choices such as `flat` as they
 * are; JSON would add quotes and the engine would refuse the value.
 */
export function quickPair(key: string, value: string | boolean): [string, string] {
  return [key, String(value)];
}
