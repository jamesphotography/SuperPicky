/**
 * 主界面和选鸟部分之间的约定。主界面只认识这里的类型，看图版用空实现代替。
 * The contract between the app and its culling part. The viewer edition uses an empty implementation.
 */
import type { ReactNode, RefObject } from "react";
import type { Opened, SuperPickyFolder } from "../api";
import type { BurstEntry, BurstMark, BurstStack } from "../burstStack";
import type { Selection } from "../selection";

/** 渲染时要用的主界面状态 / App state the culling part renders from. */
export interface CullingState {
  folder: Opened | null;
  view: "grid" | "loupe" | "compare";
  /** 当前照片 / The current photo. */
  selected: number | null;
  sel: Selection;
}

/**
 * 选鸟部分可以调用的主界面能力，每次渲染更新，只在事件和副作用里读取。
 * What the culling part may do to the app. Refreshed on every render; read it only in events and effects.
 */
export interface CullingHost {
  /** 当前文件夹的最新值（异步结果据此判断是否过期）/ The latest open folder, to drop stale results. */
  folder(): Opened | null;
  /** 清掉普通筛选，只留最低星级 / Resets the ordinary filter, keeping only a minimum star rating. */
  setMinRating(min: number): void;
  /** 顶部的普通提示和错误提示 / The notice and error bars at the top. */
  notify(text: string): void;
  fail(text: string): void;
  /** 改动文件期间暂停标记快捷键 / Pauses mark keys while photo files change. */
  whileBusy<T>(run: () => Promise<T>): Promise<T>;
  /** 重新读取当前文件夹并保持位置 / Re-lists the open folder, keeping the position. */
  relist(): Promise<void>;
}

export interface FolderOpenedOptions {
  /** 重新读取同一个文件夹，筛选保持不变 / Re-listing the same folder: filters stay. */
  refresh: boolean;
  /** 刷新后也套用选片结果的默认筛选 / Apply the default view of culling results even on a refresh. */
  applyDefaults?: boolean;
}

export interface Culling {
  /** 每张照片的选片记录；没有结果时为 null / Culling record per photo, or null without results. */
  records: SuperPickyFolder | null;
  /** 有筛选或排序在起作用 / A filter or sort order here changes the list. */
  filterActive: boolean;
  matches(idx: number): boolean;
  /** null = 用普通排序 / null = the ordinary order. */
  compare: ((a: number, b: number) => number) | null;
  /** 筛选要用的结果是否已读完 / The results a set filter needs have been read. */
  filterReady(generation: number): boolean;
  /** 引擎已分好的连拍组；没有记录的照片不在内 / Burst groups made by the engine, for photos with a record. */
  groupBursts(
    items: number[],
    entries: BurstEntry[],
    mark: (idx: number) => BurstMark,
    taken: (string | null)[] | null,
    fps: number,
  ): BurstStack[];
  hasBirdCrops: boolean;
  /** 正在选这个文件夹，暂时不能改标记 / This folder is being culled: marks are read-only for now. */
  marksLocked: boolean;
  notifyMarksLocked(): void;
  /** 立刻送出还在排队的星级改动 / Sends star changes still waiting to be written back. */
  flushWriteback(): Promise<void>;
  /** 照片删除或移走后清掉它们的选片记录 / Drops the records of photos deleted or moved away. */
  onPhotosRemoved(paths: string[], movedTo?: string): Promise<void>;
  onFolderOpened(opened: Opened, opts: FolderOpenedOptions): void;
  /** 收藏夹是跨文件夹的，不读选片结果 / Collections span folders and carry no culling results. */
  onCollectionOpened(generation: number, refresh: boolean): void;
  /** 结果文件读不了的提示 / Notice that a results file could not be read. */
  banner: ReactNode;
  dialogs: ReactNode;
}

export type CullingHostRef = RefObject<CullingHost>;
