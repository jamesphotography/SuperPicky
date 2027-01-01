import { useSyncExternalStore } from "react";
import type { Editor } from "./api";
import { HAS_CULLING } from "./edition";
import { DEFAULT_LEFT_REM, DEFAULT_RIGHT_REM, parseStoredPanelWidth } from "./panelLayout";

export type Theme = "dark" | "grey";
export type StartupMode = "atlas" | "cull" | "browse";
export type UiSize = "standard" | "large" | "xlarge";
export const UI_SCALE: Record<UiSize, number> = { standard: 1, large: 1.125, xlarge: 1.25 };
export type StagingMode = "auto" | "always" | "never";
/** What "fit" means in the single view: the whole picture, or the bird. */
export type LoupeFit = "window" | "bird";
export type InfoOverlayMode = "off" | "compact" | "detail";

export function cycleInfoOverlay(mode: InfoOverlayMode): InfoOverlayMode {
  return mode === "off" ? "compact" : mode === "compact" ? "detail" : "off";
}

export interface Settings {
  theme: Theme;
  /** 启动先打开哪一页，默认作品图鉴；读取用 `startPage()` / The page to start with, the atlas by default; read it with `startPage()`. */
  startupMode: StartupMode;
  /** 用户选过（或关掉过）启动页提示 / The user has answered, or closed, the question about the start page. */
  startPageChosen: boolean;
  /** Show the PS/LR-style photography splash card on app launch (can be disabled for instant entry). */
  showSplash: boolean;
  /** Whether the first-launch lightweight onboarding guide has been completed/dismissed. */
  onboardingCompleted: boolean;
  /** 实验室介绍是否看过；老用户更新后单独看这一页，只看一次。
   *  Whether the Labs page of the guide was seen; shown once on its own after an update. */
  labsIntroSeen: boolean;
  /** Show the rotating single-line feature tip strip on Home. */
  showHomeTips: boolean;
  /** Interface size: scales the root font size (text, buttons, icons), not photos. */
  uiSize: UiSize;
  devHud: boolean;
  /** Show dot folders and folders the OS marks hidden (tree and subfolder scans). */
  showHidden: boolean;
  /** Include `Export` / `darktable_exported` when scanning subfolders. */
  showExports: boolean;
  /** Bottom bar with the current view's shortcuts. */
  shortcutBar: boolean;
  /** Show text labels underneath toolbar action icons in the grid header. */
  showToolbarLabels: boolean;
  /** Left (folders) and right (info) panels; remembered between launches. */
  panelLeft: boolean;
  panelRight: boolean;
  /** Custom side-panel widths in rem; remembered between launches. */
  panelLeftWidth: number;
  panelRightWidth: number;
  /** Measure drive read speed for the folder tree. */
  driveSpeed: boolean;
  /** Delete grid thumbnails on disk not viewed for this many days; null = never. */
  thumbCacheMaxDays: number | null;
  /** Overlay camera AF focus point in loupe and compare views (F). */
  showFocusPoint: boolean;
  /** Overlay highlight (red) and shadow (blue) clipping warnings in loupe and compare views (J). */
  showClipping: boolean;
  /** Show the bird's-eye navigator (docked in the left panel or floating when zoomed). */
  showNavigator: boolean;
  /** EXIF info HUD overlay in single-photo (Loupe) view, cycled with I. */
  infoOverlay: InfoOverlayMode;
  /** Group consecutive high-speed burst shots into stacks in Grid view. */
  burstStackEnabled: boolean;
  /** Minimum frames per second to detect a burst (3..30, default 10). */
  burstFps: number;
  /** Minimum consecutive frames required to form a burst stack (2..10, default 4). */
  burstMinCount: number;
  /** null = first launch, populated from editorDefaults() once and persisted. */
  editors: Editor[] | null;
  /** null = defaultStagingDir() (~/Pictures/Birdsville). */
  stagingDir: string | null;
  stagingMode: StagingMode;
  /** Remember last auto-identify (-i) toggle in the SuperPicky launch dialog. */
  superpickyAutoIdentify: boolean;
  /** Local oMLX HTTP base URL for Q-ReAlign aesthetics scoring. */
  omlxBaseUrl: string;
  /** Target oMLX model ID for Q-ReAlign aesthetics scoring. */
  aestheticsModelId: string;
  /** Automatically unload other resident oMLX models before loading Q-ReAlign. */
  aestheticsAutoUnloadOther: boolean;
  /** Enable the HTML report export entry for culled folders (Labs, default off). */
  labReportExport: boolean;
  /** Enable the eBird CSV checklist export entry for culled folders (Labs, default off). */
  labEbirdExport: boolean;
  /** Enable standalone AI video bird analysis (Labs, default off). */
  labVideoAnalysis: boolean;
  /** Portfolio & Atlas with the Tree of Life (Labs, default on since 5.0.9). */
  labBirdStats: boolean;
  /** 每天第一次打开作品图鉴时播放开场动画 / Plays the atlas opening once a day (default on). */
  atlasOpening: boolean;
  /** 图鉴还空着时用自带照片演示开场 / Shows the opening with bundled photos while the atlas is empty (default on). */
  atlasOpeningDemo: boolean;
  /** Version number tapped 7 times: Labs shows the hidden features (see advancedFeatures.ts). */
  advancedUnlocked: boolean;
  /** Panorama stitching (hidden, default off). Ask `panoramaOn()`, not this field. */
  labPanorama: boolean;
  /** Q-ReAlign aesthetics scoring (hidden, default off). Ask `aestheticsOn()`, not this field. */
  labAesthetics: boolean;
  /** Grid thumbnails of culled photos cropped around the bird, head kept (default on). */
  gridBirdCrop: boolean;
  /** 单张视图上次用的「适合」方式 / The kind of fit last used in the single view (culled folders). */
  loupeFit: LoupeFit;
  /** 适合鸟时自动调亮暗鸟，按住 L 看原亮度；关掉则只在按住 L 时调亮。
   *  Fitted to the bird, a dark one is brightened and L shows the original; off: only while L is held. */
  birdLiftAuto: boolean;
  /** Single view: go to the next photo after a star, flag or colour key. */
  autoAdvance: boolean;
  /** Reload the open folder when other programs add or delete photos. */
  autoRefresh: boolean;
  /** 导入和选片后把照片列入首页的「待复核」，默认关闭 / Lists imported and culled photos for review on Home (default off). */
  reviewEnabled: boolean;
  /** Slideshow: seconds per photo. */
  slideshowSeconds: number;
  /** Look for a new version once per start, in the background (default on). */
  autoCheckUpdates: boolean;
  /** Version whose notice the user closed: not announced again. "" = none. */
  dismissedUpdate: string;
}

const KEY = "bv.settings";
const DEFAULTS: Settings = {
  theme: "dark",
  // 看图版没有选片首页、启动画面、新手引导和鸟的裁剪 / The viewer has no culling home, splash, guide or bird crops.
  startupMode: HAS_CULLING ? "atlas" : "browse",
  startPageChosen: !HAS_CULLING,
  showSplash: HAS_CULLING,
  onboardingCompleted: !HAS_CULLING,
  labsIntroSeen: !HAS_CULLING,
  showHomeTips: true,
  uiSize: "standard",
  devHud: false,
  showHidden: false,
  showExports: false,
  shortcutBar: true,
  showToolbarLabels: false,
  panelLeft: true,
  panelRight: true,
  panelLeftWidth: DEFAULT_LEFT_REM,
  panelRightWidth: DEFAULT_RIGHT_REM,
  driveSpeed: true,
  thumbCacheMaxDays: 90,
  showFocusPoint: true,
  showClipping: false,
  showNavigator: true,
  infoOverlay: "off",
  burstStackEnabled: false,
  burstFps: 10,
  burstMinCount: 4,
  editors: null,
  stagingDir: null,
  stagingMode: "auto",
  superpickyAutoIdentify: false,
  omlxBaseUrl: "http://127.0.0.1:18432",
  aestheticsModelId: "Q-ReAlign-Pro-9B-bf16",
  aestheticsAutoUnloadOther: false,
  labReportExport: false,
  labEbirdExport: false,
  labVideoAnalysis: false,
  labBirdStats: HAS_CULLING,
  atlasOpening: true,
  atlasOpeningDemo: true,
  advancedUnlocked: false,
  labPanorama: false,
  labAesthetics: false,
  gridBirdCrop: HAS_CULLING,
  loupeFit: "window",
  birdLiftAuto: true,
  autoAdvance: false,
  autoRefresh: true,
  reviewEnabled: false,
  slideshowSeconds: 4,
  autoCheckUpdates: true,
  dismissedUpdate: "",
};

export function loadSettings(): Settings {
  if (typeof localStorage === "undefined") return DEFAULTS;
  try {
    const parsed = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    // Drop legacy external SuperPicky fields from older versions so they are not written back.
    const {
      superpickyProgram: _legacyProg,
      superpickyPrefixArgs: _legacyArgs,
      // 5.0 RC1 实验室开关：未动过也会存成 false，不能沿用。
      // RC1's Labs switch: saved as false even if never touched, so it is not carried over.
      labGridBirdCrop: _legacyCrop,
      ...rest
    } = parsed && typeof parsed === "object" ? parsed : {};
    void _legacyProg;
    void _legacyArgs;
    void _legacyCrop;
    // 5.0.8 及更早的设置里，作品图鉴没动过也存成了 false：更新后打开一次。
    // 之后任何一次保存都会写入 labsIntroSeen，用户再关掉就一直是关的。
    // Up to 5.0.8 the atlas switch was saved as false even if never touched, so turn it on once.
    // Any later save writes labsIntroSeen, so switching it off again sticks.
    if (!("labsIntroSeen" in rest)) delete rest.labBirdStats;
    // 5.1 之前默认是选鸟，没动过也会存下来：改用新默认一次。当时特意选了快速看图的不动。
    // Before 5.1 culling was the default and saved even if untouched: move to the new default once.
    // Quick browse was a deliberate choice and stays.
    if (!("startPageChosen" in rest) && rest.startupMode === "cull") delete rest.startupMode;
    return {
      ...DEFAULTS,
      ...rest,
      panelLeftWidth: parseStoredPanelWidth("left", rest.panelLeftWidth),
      panelRightWidth: parseStoredPanelWidth("right", rest.panelRightWidth),
    };
  } catch {
    return DEFAULTS;
  }
}

let current = loadSettings();
const listeners = new Set<() => void>();

export function uiScaleOf(size: unknown): number {
  return typeof size === "string" && Object.prototype.hasOwnProperty.call(UI_SCALE, size) ? UI_SCALE[size as UiSize] : 1;
}

function applyDom() {
  if (typeof document === "undefined") return;
  document.documentElement.dataset.theme = current.theme;
  document.documentElement.style.fontSize = `${16 * uiScaleOf(current.uiSize)}px`;
}
applyDom();

/** 启动先打开哪一页；作品图鉴在实验室里关掉时退回选鸟 / The start page; culling while the atlas is switched off in Labs. */
export const startPage = (s: Pick<Settings, "startupMode" | "labBirdStats">): StartupMode =>
  s.startupMode === "atlas" && !s.labBirdStats ? "cull" : s.startupMode;

export const getSettings = (): Settings => current;

export function updateSettings(patch: Partial<Settings>) {
  current = { ...current, ...patch };
  if (typeof localStorage !== "undefined") {
    localStorage.setItem(KEY, JSON.stringify(current));
  }
  applyDom();
  listeners.forEach((l) => l());
}

export function useSettings(): Settings {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => current,
  );
}

/** Changes settings for this run only, without saving (BV_UI_SIZE / BV_THEME screenshots). */
export function overrideSettingsForSession(patch: Partial<Settings>) {
  current = { ...current, ...patch };
  applyDom();
  listeners.forEach((l) => l());
}

/** Current interface scale factor (1 / 1.125 / 1.25). */
export const uiScale = (): number => uiScaleOf(current.uiSize);

export function useUiScale(): number {
  return uiScaleOf(useSettings().uiSize);
}
