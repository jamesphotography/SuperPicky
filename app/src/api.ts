import { convertFileSrc, invoke } from "@tauri-apps/api/core";

export interface Entry {
  rel: string;
  size: number;
  mtime: number;
  ext: string;
}

export interface Opened {
  generation: number;
  root: string;
  entries: Entry[];
  listMs: number;
}

export interface ThumbStats {
  generated: number;
  genMsTotal: number;
  cacheHits: number;
  cancelled: number;
  failed: number;
  queued: number;
  cacheMb: number;
  workers: number;
}

export const openFolder = (path: string, recursive: boolean) =>
  invoke<Opened>("open_folder", { path, recursive });

export const setVisible = (generation: number, first: number, last: number) =>
  invoke<void>("set_visible", { generation, first, last });

export const thumbStats = () => invoke<ThumbStats>("thumb_stats");

export const initialFolder = () =>
  invoke<{ path: string; recursive: boolean; bench: boolean } | null>("initial_folder");

export const report = (line: string) => invoke<void>("report", { line });

/** `thumb://localhost/<generation>-<idx>` (or the Windows http form). */
export const thumbUrl = (generation: number, idx: number, attempt: number) =>
  convertFileSrc(`${generation}-${idx}`, "thumb") + (attempt ? `?r=${attempt}` : "");
