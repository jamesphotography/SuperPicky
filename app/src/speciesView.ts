/**
 * 在结果浏览器里打开的一种鸟：虚拟根 `species://<key>`，条目的 `rel` 是完整路径，和收藏夹、待复核的批次一样。
 * 刷新时只知道根，所以这里记着名字、排序和筛选。
 *
 * One species open in the results browser. Its virtual root is `species://<key>` and every `rel` is a
 * full path, as in collections and batches. A refresh knows only the root, so the name, order and
 * filters are remembered here.
 */
import { invoke } from "@tauri-apps/api/core";
import type { Opened } from "./api";
import { SPECIES_ROOT_PREFIX } from "./collections";
import type { BestQuery } from "./library/libraryApi";

export interface SpeciesView {
  key: string;
  title: string;
  query: BestQuery;
  /** 其中一个文件夹，用来判断硬盘快慢 / One of its folders, to tell how fast the drive is. */
  dir: string;
}

const views = new Map<string, SpeciesView>();

/** 记下这次怎么看，返回它的虚拟根 / Remembers how the species is viewed; returns its virtual root. */
export function rememberSpecies(view: SpeciesView): string {
  const root = `${SPECIES_ROOT_PREFIX}${encodeURIComponent(view.key)}`;
  views.set(root, view);
  return root;
}

export const speciesOfRoot = (root: string | null | undefined): SpeciesView | null => (root && views.get(root)) || null;

/** `before`：刷新前的列表，还在的照片保持顺序 / The listing being refreshed: its photos keep their order. */
export const openSpecies = (root: string, view: SpeciesView, before: Opened | null, diskCache: boolean) =>
  invoke<Opened>("species_open", {
    root,
    key: view.key,
    query: view.query,
    before: before?.root === root ? before.entries.map((e) => e.rel) : [],
    diskCache,
  });
