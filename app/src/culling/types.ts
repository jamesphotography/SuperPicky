/**
 * 主界面和选鸟部分之间的约定。主界面只认识这里的类型，看图版用空实现代替。
 * The contract between the app and its culling part. The viewer edition uses an empty implementation.
 */
import type { SpeciesView } from "../speciesView";
import type { SpeciesMenu } from "./PhotoMenu";
import type { ReactNode, RefObject } from "react";
import type { Opened, SuperPickyFolder } from "../api";
import type { AutoCullResult } from "../autoCull";
import type { BurstEntry, BurstMark, BurstStack } from "../burstStack";
import type { HelpDialogProps } from "../HelpDialog";
import type { HomeRightPanelProps } from "../HomeRightPanel";
import type { InfoPanelProps } from "../panels/InfoPanel";
import type { FolderPanelProps } from "../panels/FolderPanel";
import type { GridPanelProps } from "../panels/GridPanel";
import type { KeptSelection, Selection } from "../selection";
import type { ReviewCull } from "../ReviewCard";
import type { Settings } from "../settings";
import type { SettingsPage, SettingsWindowProps } from "../SettingsWindow";

/** 渲染时要用的主界面状态 / App state the culling part renders from. */
export interface CullingState {
  folder: Opened | null;
  view: "grid" | "loupe" | "compare";
  /** 当前照片 / The current photo. */
  selected: number | null;
  sel: Selection;
  /** 正在显示首页 / The home page is shown over an open folder. */
  home: boolean;
  recursive: boolean;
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
  recursive(): boolean;
  setRecursive(on: boolean): void;
  load(path: string, recursive: boolean, opts?: LoadOptions): void;
  /** 按记住的「含子文件夹」设置打开 / Opens with the saved subfolder choice. */
  openAt(path: string): void;
  /** 文件夹树要重新读取 / The folder tree must re-read its folders. */
  treeChanged(): void;
  setHome(home: boolean): void;
  exitFullscreen(): void;
  /** 退出专注模式，面板恢复显示 / Leaves focus mode so the panels are back. */
  exitFocus(): void;
  setView(view: CullingState["view"]): void;
  /** 展开左右两侧面板 / Opens both side panels. */
  showPanels(): void;
  /** 筛选、排序后显示的照片序号 / Indices of the photos shown, filtered and sorted. */
  items(): number[];
  /** 刷新后还在等着恢复选中位置 / A refresh is still waiting to restore the selection. */
  restoring(): boolean;
  select(indices: number[]): void;
  /** 当前文件夹里多了一个文件：刷新并选中它 / A file was added to the open folder: re-list and select it. */
  showNewFile(path: string): void;
  /** 打开照片所在的文件夹并选中它 / Opens a photo's folder and selects the photo. */
  openPhoto(dir: string, fileName: string): void;
  /** 在结果浏览器里打开一种鸟的照片，先看 `path` / Opens a species in the results browser, at `path`. */
  openSpecies(view: SpeciesView, path: string): void;
  /** null = 关闭设置窗口 / null closes the settings window. */
  openSettings(page: SettingsPage | null): void;
  openHelp(): void;
  /** 顶部的普通提示和错误提示 / The notice and error bars at the top. */
  notify(text: string): void;
  fail(text: string): void;
  /** 改动文件期间暂停标记快捷键 / Pauses mark keys while photo files change. */
  whileBusy<T>(run: () => Promise<T>): Promise<T>;
  /** 重新读取当前文件夹并保持位置 / Re-lists the open folder, keeping the position. */
  relist(): Promise<void>;
}

/** `App` 读取文件夹时的选项 / Options of the app's folder loading. */
export interface LoadOptions {
  refresh?: boolean;
  keepPos?: number;
  kept?: KeptSelection;
  keepHome?: boolean;
  applySpDefaults?: boolean;
}

export interface FolderOpenedOptions {
  /** 重新读取同一个文件夹，筛选保持不变 / Re-listing the same folder: filters stay. */
  refresh: boolean;
  /**
   * 是否套用选片结果的默认筛选；不填时只有新打开的文件夹套用。
   * Apply the default view of culling results; when left out, only a newly opened folder does.
   */
  applyDefaults?: boolean;
}

export type CullingGridProps = Pick<
  GridPanelProps,
  | "sp" | "spFilter" | "onSpFilter" | "onRunSuperPicky" | "spRunning" | "spProgressPct"
  | "aesthetics" | "aeFilter" | "onAeFilter" | "onRunAesthetics" | "aeRunning" | "aeProgressPct"
>;
export type CullingFolderProps = Pick<
  FolderPanelProps,
  | "onRunSuperPicky" | "spRunningDir" | "canExportReport" | "canExportEbird" | "onExport"
  | "onRunAesthetics" | "showAesthetics"
>;
export type CullingInfoProps = Pick<
  InfoPanelProps,
  "sp" | "aesthetics" | "marksLocked" | "onMarksLocked" | "onEditSpecies" | "onIdentifyBird"
>;
export type CullingHomePanelProps = Pick<
  HomeRightPanelProps,
  | "spRun" | "onOpenBirdId" | "onOpenSpeciesLookup" | "onOpenBest" | "onOpenStats" | "onOpenVideoAnalysis"
  | "canIdentify" | "canLookupSpecies"
>;
export type CullingHelpProps = Pick<
  HelpDialogProps,
  "onOpenOnboarding" | "onSwitchToBrowse" | "onSwitchToCull" | "onOpenBirdId" | "onOpenStats"
>;
export type CullingSettingsProps = Pick<
  SettingsWindowProps,
  "aestheticsRunning" | "onOpenVideoAnalysis" | "onOpenStats"
>;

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
  /** 按主筛选后的候选索引统计鸟种下拉列表（含「其他鸟类」）；无选鸟结果时为 undefined / Counts species dropdown entries (including Other birds) within base-filtered candidates; undefined without culling. */
  speciesFor(indices: readonly number[]): [string, number][] | undefined;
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
  /** 有选鸟正在跑：照片会被改写和搬动 / A cull is running: photos get rewritten and moved. */
  cullRunning: boolean;
  /**
   * 给刚导入的文件夹选鸟，绝不清掉已有结果；不该自己开始时打开选片台并填好文件夹。
   * Culls just-imported folders, never clearing results; opens the workbench when it should not start by itself.
   */
  cullImported(dirs: string[], flat: boolean): Promise<AutoCullResult>;
  openWorkbench(): void;
  /** 给待复核的一批选鸟；没有选鸟功能时为 undefined / Culls a batch to review; undefined without culling. */
  reviewCull?: ReviewCull;
  /** 立刻送出还在排队的星级改动 / Sends star changes still waiting to be written back. */
  flushWriteback(): Promise<void>;
  /** 照片删除或移走后清掉它们的选片记录 / Drops the records of photos deleted or moved away. */
  onPhotosRemoved(paths: string[], movedTo?: string): Promise<void>;
  onFolderOpened(opened: Opened, opts: FolderOpenedOptions): void;
  /** 收藏夹是跨文件夹的，不读选片结果 / Collections span folders and carry no culling results. */
  onCollectionOpened(generation: number, refresh: boolean): void;
  /** 结果文件读不了的提示 / Notice that a results file could not be read. */
  banner: ReactNode;
  /** 鸟类统计占用主区域 / The statistics page fills the main area. */
  statsOpen: boolean;
  /** 有选鸟对话框开着 / One of the culling dialogs is showing. */
  dialogOpen: boolean;
  /** 开着的对话框要独占键盘 / An open dialog here takes the keyboard. */
  keysBlocked: boolean;
  closeStats(): void;
  /** 看的是从「按鸟种看」打开的照片时，回到那一页；不是则返回 false / Back to the By Species page, if these photos came from it. */
  backToSpecies(): boolean;
  /** 改了「启动时显示」设置 / The start-up page setting changed. */
  onStartupMode(mode: Settings["startupMode"]): void;
  /** 处理选鸟相关的菜单项，返回 true 表示已处理 / Handles a culling menu item; true = handled. */
  onMenu(id: string): boolean;
  /** 启动图与首次引导都已结束，可以弹提示 / Splash and first-run guide are over; notices may show. */
  startupDone: boolean;
  canIdentify: boolean;
  /** 打开识鸟面板 / Opens the BirdID panel. */
  identifyPhoto(path: string | null): void;
  /** 选片页右键收录为记录版：一张打开单张窗口，多张打开清单 / Records photos in the Bird Atlas: a form for one, a list for several. */
  recordToAtlas?: (paths: string[]) => void;
  /** 右键菜单的改鸟种；没有选片结果时为 undefined / Species items of the photo menu; undefined without results. */
  speciesMenu?: SpeciesMenu;
  /** 接片所选照片；不能接片时为 undefined / Stitches the selection; undefined when it cannot. */
  stitchSelection?: () => void;
  requestPano(mode: "open" | "preview"): void;
  /** 点了主页按钮：选好要显示哪种首页 / The Home button was used: pick which home page shows. */
  onGoHome(): void;
  gridProps: CullingGridProps;
  folderProps: CullingFolderProps;
  infoProps: CullingInfoProps;
  homePanelProps: CullingHomePanelProps;
  helpProps: CullingHelpProps;
  settingsProps: CullingSettingsProps;
  /** 占用主区域的整页对应的快捷键条 / Shortcut bar of the page that fills the main area. */
  pageView: "stats" | "statsNew" | null;
  /** 占用主区域的整页（鸟类统计）/ The page that fills the main area (bird statistics). */
  renderPage(blocked: boolean): ReactNode | null;
  /** 工具栏左侧：首页切换、统计 / Left of the toolbar: home mode, statistics. */
  toolbarModes: ReactNode;
  /** 工具栏照片按钮：接片 / Photo button in the toolbar: panorama. */
  toolbarPhoto: ReactNode;
  /** 工具栏右侧的选片进度 / Culling progress in the toolbar. */
  toolbarStatus: ReactNode;
  /** 选鸟首页；null = 显示普通首页 / The culling home page, or null for the ordinary one. */
  renderHome(tipsBar: ReactNode, review: ReactNode): ReactNode | null;
  /** 分成几处插入，保持对话框之间的上下层顺序 / Inserted in several places to keep the stacking order. */
  dialogs: Record<"photo" | "species" | "exports" | "video" | "intro" | "top", ReactNode>;
}

export type CullingHostRef = RefObject<CullingHost>;
