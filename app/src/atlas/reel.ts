/**
 * 影集视频：哪一刻出现什么、照片放在哪里、选了哪几张。都是纯函数，不碰画布和界面。
 * A photo reel: what shows at each moment, where a photo goes and which ones are in it. Pure functions only.
 */
import type { TFunction } from "i18next";
import type { Language } from "../i18n";
import { regionDisplayName, type ArtworkItem, type RegionInfo } from "./atlasApi";
import { DEFAULT_TEXT, savedChoice, savedFlag, savedGroup, savedObject, savedText, type CardShow, type Rect, type TextOptions } from "./shareCard";
import type { VideoShape } from "./videoEncode";

export const REEL_MIN = 5;
export const REEL_MAX = 20;

/** 银幕、画展、图鉴、快闪 / Full-screen, a gallery wall, a field guide, and quick cuts. */
export const REEL_STYLES = ["cinema", "gallery", "guide", "quick"] as const;
export type ReelStyle = (typeof REEL_STYLES)[number];

/** 一种风格的快慢，单位都是秒 / How fast a style goes, in seconds. */
interface Pace {
  title: number;
  shot: number;
  end: number;
  /** 一张换到下一张；0 是直接切 / From one photo to the next; 0 is a straight cut. */
  change: number;
  /** 字淡入、淡出 / The words coming and going. */
  wordsIn: number;
  wordsOut: number;
}
const CALM: Pace = { title: 1.5, shot: 2.8, end: 2.6, change: 0.5, wordsIn: 0.35, wordsOut: 0.3 };
const PACE: Record<ReelStyle, Pace> = {
  cinema: CALM,
  gallery: { ...CALM, shot: 3, change: 0.8, wordsOut: 0.2 },
  guide: CALM,
  quick: { title: 1.3, shot: 1.3, end: 2, change: 0, wordsIn: 0.12, wordsOut: 0.06 },
};

const shotStart = (i: number, p: Pace) => p.title + i * p.shot;
export const reelSeconds = (n: number, style: ReelStyle) => shotStart(n, PACE[style]) + PACE[style].end;
/** 第 i 张的字已经全部出来的时刻 / A moment when photo i has all its words. */
export const stillAt = (i: number, style: ReelStyle) => {
  const p = PACE[style];
  return shotStart(i, p) + p.change + p.wordsIn + 0.05;
};

/** 某一刻的画面；title、end 和 alpha 是不透明度 / What shows at one moment; `title`, `end` and `alpha` are opacities. */
export interface ReelMoment {
  /** 从下往上画；alpha 也是换过来的进度，into 是这张放到第几成
   *  Painted in order; `alpha` is also how far the change has gone, `into` how much of its time has passed. */
  shots: { index: number; alpha: number; into: number }[];
  title: number;
  caption: { index: number; alpha: number } | null;
  end: number;
}

const ramp = (t: number, from: number, length: number) => (length ? Math.min(1, Math.max(0, (t - from) / length)) : Number(t >= from));
const ease = (x: number) => x * x * (3 - 2 * x);

export function reelAt(t: number, n: number, style: ReelStyle): ReelMoment {
  const p = PACE[style];
  const last = n - 1;
  // 加一点点，免得正好落在换片那一刻时算成上一张 / The sliver keeps rounding from giving the photo before.
  const now = Math.min(last, Math.max(0, Math.floor((t - p.title) / p.shot + 1e-9)));
  const from = shotStart(now, p);
  const into = (i: number) => {
    const start = i === 0 ? 0 : shotStart(i, p);
    return ramp(t, start, (i === last ? reelSeconds(n, style) : shotStart(i + 1, p) + p.change) - start);
  };
  const on = now === 0 || !p.change ? 1 : ease(ramp(t, from, p.change));
  const shots = [{ index: now, alpha: on, into: into(now) }];
  if (on < 1) shots.unshift({ index: now - 1, alpha: 1, into: into(now - 1) });
  const words = ease(Math.min(ramp(t, from + p.change, p.wordsIn), 1 - ramp(t, from + p.shot - p.wordsOut, p.wordsOut)));
  return {
    shots,
    title: 1 - ease(ramp(t, p.title - 0.4, 0.4)),
    caption: on === 1 && words > 0 ? { index: now, alpha: words } : null,
    end: ease(ramp(t, shotStart(n, p), 0.7)),
  };
}

/** 铺满会裁掉这么多以上，就整张显示 / A photo that would lose more than this is shown whole instead. */
const MOST_CUT = 0.2;

/** 照片放在哪里：铺满，或整张显示、四周另外垫底。两种都缓缓放大，整张显示的到最后也不出画面。
 *  Where a photo goes: filling the frame, or whole with something behind it. Either way it grows slowly,
 *  and a whole one never leaves the frame. */
export function placeShot(pw: number, ph: number, w: number, h: number, into: number): { rect: Rect; whole: boolean } {
  const fill = Math.max(w / pw, h / ph);
  const fit = Math.min(w / pw, h / ph);
  const whole = 1 - fit / fill > MOST_CUT;
  const k = whole ? fit * (0.94 + 0.06 * into) : fill * (1 + 0.06 * into);
  // 鸟多半略高于正中，裁的时候多留一点上面 / Birds mostly sit a little above the middle, so less is cut there.
  const up = whole ? 0.5 : 0.45;
  return { rect: { x: (w - pw * k) / 2, y: (h - ph * k) * up, w: pw * k, h: ph * k }, whole };
}

/** 按拍摄时间，没有时间的在最后 / By time of the shot, undated ones last. */
export const byTime = (works: readonly ArtworkItem[]): ArtworkItem[] =>
  [...works].sort((a, b) => (a.shotAt ?? "\uffff").localeCompare(b.shotAt ?? "\uffff") || a.id - b.id);

export function moveWork<T>(list: readonly T[], from: number, to: number): readonly T[] {
  if (from === to || !(from in list) || !(to in list)) return list;
  const rest = list.filter((_, i) => i !== from);
  rest.splice(to, 0, list[from]);
  return rest;
}

/** 给影集选照片选到哪一步；整条记录存下来，换筛选、换分页都不会丢。
 *  How far choosing photos for a reel has got; whole items are kept, so no filter or tab loses them. */
export interface ReelDraft {
  works: readonly ArtworkItem[];
  /** 用户排过顺序，就不再按时间重排 / Once put in order by hand, they are not sorted again. */
  arranged: boolean;
  /** 影集窗口开着 / The reel window is open. */
  open: boolean;
}
export const NEW_REEL: ReelDraft = { works: [], arranged: false, open: false };

/** 一年的精选放几张，不到 40 秒 / Photos in the best of a year: under 40 seconds. */
export const BEST_OF_YEAR = 12;

/** 点一下选上，再点一下去掉；满了就不再加 / Chosen with one click, dropped with the next; a full list takes no more. */
export function toggleWork(chosen: readonly ArtworkItem[], a: ArtworkItem): readonly ArtworkItem[] {
  if (chosen.some((c) => c.id === a.id)) return chosen.filter((c) => c.id !== a.id);
  return chosen.length < REEL_MAX ? [...chosen, a] : chosen;
}

/** 「2026 · 北领地」；地点不止一处就只写年份 / The place is left out unless every photo shares it. */
export function reelTitle(works: readonly ArtworkItem[], regions: readonly RegionInfo[], lang: Language, t: TFunction): string {
  const years = works.flatMap((a) => a.shotAt?.slice(0, 4) ?? []).sort();
  const first = years[0];
  const last = years[years.length - 1];
  const places = new Set(works.map((a) => regionDisplayName(a.region || a.country, regions, lang)));
  const parts = [first && (first === last ? first : `${first}–${last}`), places.size === 1 && [...places][0]];
  return parts.filter(Boolean).join(" · ") || t("atlas.share.myTree");
}

/** 影集字幕可以不显示的项 / What the captions of a reel can leave out. */
export type ReelShow = Pick<CardShow, "otherName" | "date" | "place">;

export interface ReelOptions extends TextOptions {
  style: ReelStyle;
  shape: VideoShape;
  show: ReelShow;
  /** 软件名 / The app's name. */
  credit: boolean;
}

export const DEFAULT_REEL: ReelOptions = {
  style: "cinema",
  shape: "portrait",
  show: { otherName: true, date: true, place: true },
  credit: true,
  ...DEFAULT_TEXT,
};

export function parseReelOptions(saved: string | null): ReelOptions {
  const o = savedObject(saved);
  const show = savedGroup(o.show);
  const d = DEFAULT_REEL;
  return {
    style: savedChoice(o.style, REEL_STYLES, d.style),
    shape: savedChoice<VideoShape>(o.shape, ["portrait", "landscape"], d.shape),
    show: {
      otherName: savedFlag(show.otherName, d.show.otherName),
      date: savedFlag(show.date, d.show.date),
      place: savedFlag(show.place, d.show.place),
    },
    credit: savedFlag(o.credit, d.credit),
    ...savedText(o),
  };
}
