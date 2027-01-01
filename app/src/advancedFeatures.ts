import { NO_AE_FILTER, type AestheticsFilter } from "./culling/filter";
import { HAS_CULLING } from "./edition";
import type { Settings } from "./settings";

/**
 * 默认隐藏的功能（接片、风光美学）：要用户自己装组件，所以要先在「关于」连点版本号解锁，
 * 再到实验室里分别打开。是否生效一律问这里的函数，不要在别处重复拼条件。
 *
 * Features hidden by default (panorama, landscape aesthetics): they need extra components, so
 * the user first unlocks them by tapping the version in About, then turns each on in Labs.
 * Always ask these functions; do not repeat the condition elsewhere.
 */
type HiddenSwitches = Pick<Settings, "advancedUnlocked" | "labPanorama" | "labAesthetics">;

export const panoramaOn = (s: HiddenSwitches): boolean => s.advancedUnlocked && s.labPanorama;
export const aestheticsOn = (s: HiddenSwitches): boolean => s.advancedUnlocked && s.labAesthetics;

/**
 * 实验室里的两个导出入口：各看各的开关，并且引擎要支持。引擎能力是全局缓存的，开关关着也查得到。
 *
 * The two Labs exports: each needs its own switch and engine support. Engine capabilities are
 * cached for the whole app, so they are known even while the switches are off.
 */
export const labExports = (
  s: Pick<Settings, "labReportExport" | "labEbirdExport">,
  caps: { has: (capability: string) => boolean },
): { report: boolean; ebird: boolean } => ({
  report: s.labReportExport && caps.has("report"),
  ebird: s.labEbirdExport && caps.has("export-ebird"),
});

/** 解锁需要连点的次数 / Taps on the version number that unlock the hidden features. */
export const UNLOCK_TAPS = 7;
/** 两次点击最长间隔（毫秒），超过就重新计数 / A longer pause between taps starts the count over. */
export const UNLOCK_GAP_MS = 1500;

export interface TapState {
  count: number;
  last: number;
}

export const NO_TAPS: TapState = { count: 0, last: 0 };

/** 记一次点击 / Counts one tap at time `now` (ms). */
export function nextUnlockTap(prev: TapState, now: number): TapState {
  return { count: now - prev.last <= UNLOCK_GAP_MS ? prev.count + 1 : 1, last: now };
}

/**
 * 界面能看到的风光美学数据和筛选：功能关着时两者都清空，免得照片被看不见的条件藏掉。
 *
 * The aesthetics data and filter the UI may use: both empty while the feature is off, so no
 * photo is hidden by a filter the user cannot see.
 */
export function visibleAesthetics<T>(
  on: boolean,
  data: T | null,
  filter: AestheticsFilter,
): { data: T | null; filter: AestheticsFilter } {
  return on ? { data, filter } : { data: null, filter: NO_AE_FILTER };
}

const TIP_KEYS = [
  "tips.fastBrowser",
  "tips.compare",
  "tips.doubleClickCopy",
  "tips.videoSkim",
  "tips.speciesLock",
  "tips.panoStitch",
  "tips.afPoint",
  "tips.helpShortcut",
];

/** 首页轮换的小贴士，去掉当前用不了的 / Home tips, without those for unavailable features. */
export function tipKeys(o: { panorama: boolean; videoSkim: boolean }): string[] {
  return TIP_KEYS.filter(
    (k) => (o.panorama || k !== "tips.panoStitch") && (o.videoSkim || k !== "tips.videoSkim") && (HAS_CULLING || k !== "tips.speciesLock"),
  );
}

/**
 * 提到视频预览的两处文案：封面和悬停预览目前只有 Mac 自带，其他平台不提 12 帧。
 *
 * The two texts that mention video previews. Posters and hover skim come with the app only on
 * macOS for now, so elsewhere the 12-frame preview is not promised.
 */
export function videoCopyKeys(isMac: boolean): { browsePoint1: string; featBrowseDesc: string } {
  const suffix = isMac ? "" : "NoSkim";
  return { browsePoint1: `onboarding.browsePoint1${suffix}`, featBrowseDesc: `help.featBrowseDesc${suffix}` };
}
