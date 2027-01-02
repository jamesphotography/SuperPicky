import { invoke } from "@tauri-apps/api/core";
import { BIRDTHUMB_ORIGIN, toBase64Url } from "../atlas/atlasApi";
import { birdRatio, type BestSort } from "./best";

export interface LibrarySpecies {
  /** 空的是没认出鸟种的 / Empty for birds without a name. */
  key: string;
  classId: number | null;
  cn: string | null;
  zhTw: string | null;
  en: string | null;
  photos: number;
  folders: number;
}

export interface BestPhoto {
  path: string;
  folder: string;
  chosen: boolean;
  online: boolean;
  rating: number;
  score: number;
  sharpness: number | null;
  aesthetics: number | null;
  flying: boolean;
  speciesCn: string | null;
  speciesEn: string | null;
  /** 0–100 */
  speciesConf: number | null;
  speciesLocked: boolean;
  /** 同一幕的张数，自己算一张 / Photos of that moment, itself included. */
  scenePhotos: number;
  taken: string | null;
  place: string | null;
  bbox: string | null;
  head: string | null;
}

export interface BestQuery {
  sort: BestSort;
  year: string | null;
  place: string | null;
  flying: boolean;
  /** 同一幕只出最好的一张 / Only the best photo of each moment. */
  collapse: boolean;
}

export interface BestPhotos {
  photos: BestPhoto[];
  years: string[];
  places: string[];
  flying: number;
}

export interface LibraryScan {
  folders: number;
  unreadable: string[];
  cancelled: boolean;
}

export const birdLibrarySpecies = () => invoke<LibrarySpecies[]>("bird_library_species");
export const birdLibraryBest = (key: string, query: BestQuery) => invoke<BestPhotos>("bird_library_best", { key, query });
export const birdLibraryChoose = (key: string, path: string | null) => invoke<void>("bird_library_choose", { key, path });
export const birdLibraryScan = (root: string) => invoke<LibraryScan>("bird_library_scan", { root });
export const birdLibraryScanCancel = () => invoke<void>("bird_library_scan_cancel");

/** 按鸟裁剪的小图，看过一次后硬盘没接也能显示 / The bird's crop; once seen it shows without the drive too. */
export const bestThumbUrl = (p: Pick<BestPhoto, "path" | "bbox" | "head">) =>
  `${BIRDTHUMB_ORIGIN}/best/${toBase64Url(p.path)}/${toBase64Url(`${p.bbox ?? ""}|${p.head ?? ""}|${birdRatio(p.bbox)?.toFixed(3) ?? ""}`)}`;
export const wholePhotoUrl = (path: string) => `${BIRDTHUMB_ORIGIN}/full-${toBase64Url(path)}`;
