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

const TITLE_SECONDS = 1.5;
const SHOT_SECONDS = 2.8;
const END_SECONDS = 2.6;
/** 一张换到下一张 / From one photo to the next. */
const FADE = 0.5;

export const reelSeconds = (n: number) => TITLE_SECONDS + n * SHOT_SECONDS + END_SECONDS;
/** 第 i 张从什么时候开始换上；第一张的字在片头之后 / When photo i comes in; the first one's words follow the title. */
export const shotStart = (i: number) => TITLE_SECONDS + i * SHOT_SECONDS;

/** 某一刻的画面；title、end 和 alpha 是不透明度 / What shows at one moment; `title`, `end` and `alpha` are opacities. */
export interface ReelMoment {
  /** 从下往上画；into 是这张放大到第几成 / Painted in order; `into` is how far its slow zoom has gone, 0 to 1. */
  shots: { index: number; alpha: number; into: number }[];
  title: number;
  caption: { index: number; alpha: number } | null;
  end: number;
}

const ramp = (t: number, from: number, length: number) => Math.min(1, Math.max(0, (t - from) / length));
const ease = (x: number) => x * x * (3 - 2 * x);

export function reelAt(t: number, n: number): ReelMoment {
  const last = n - 1;
  const now = Math.min(last, Math.max(0, Math.floor((t - TITLE_SECONDS) / SHOT_SECONDS)));
  const into = (i: number) => {
    const from = i === 0 ? 0 : shotStart(i);
    return ramp(t, from, (i === last ? reelSeconds(n) : shotStart(i + 1) + FADE) - from);
  };
  const on = now === 0 ? 1 : ease(ramp(t, shotStart(now), FADE));
  const shots = [{ index: now, alpha: on, into: into(now) }];
  if (on < 1) shots.unshift({ index: now - 1, alpha: 1, into: into(now - 1) });
  const from = shotStart(now);
  const words = ease(Math.min(ramp(t, from + FADE, 0.35), 1 - ramp(t, from + SHOT_SECONDS - 0.3, 0.3)));
  return {
    shots,
    title: 1 - ease(ramp(t, TITLE_SECONDS - 0.4, 0.4)),
    caption: words > 0 ? { index: now, alpha: words } : null,
    end: ease(ramp(t, shotStart(n), 0.7)),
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
  shape: VideoShape;
  show: ReelShow;
  /** 软件名 / The app's name. */
  credit: boolean;
}

export const DEFAULT_REEL: ReelOptions = {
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
