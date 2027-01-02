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

/** 银幕、画展、图鉴、快闪、照片墙、多米诺
 *  Full-screen, a gallery, a field guide, quick cuts, a wall of photos, and dominoes. */
export const REEL_STYLES = ["cinema", "gallery", "guide", "quick", "wall", "domino"] as const;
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
  /** 片尾演完这么久才出署名 / How long the ending plays before the signature. */
  endDelay: number;
}
const CALM: Pace = { title: 1.5, shot: 2.8, end: 2.6, change: 0.5, wordsIn: 0.35, wordsOut: 0.3, endDelay: 0 };
const PACE: Record<ReelStyle, Pace> = {
  cinema: CALM,
  gallery: { ...CALM, shot: 3, change: 0.8, wordsOut: 0.2 },
  guide: CALM,
  quick: { title: 1.3, shot: 1.3, end: 2, change: 0, wordsIn: 0.12, wordsOut: 0.06, endDelay: 0 },
  wall: { ...CALM, title: 1.8, shot: 2.9, change: 0.9, end: 3.6, endDelay: 1.9 },
  domino: { ...CALM, title: 1.8, shot: 2.8, change: 1, end: 5, endDelay: 3.5 },
};

const shotStart = (i: number, p: Pace) => p.title + i * p.shot;
export const reelSeconds = (n: number, style: ReelStyle) => shotStart(n, PACE[style]) + PACE[style].end;
/** 第 i 张的字已经全部出来的时刻 / A moment when photo i has all its words. */
export const stillAt = (i: number, style: ReelStyle) => {
  const p = PACE[style];
  return shotStart(i, p) + p.change + p.wordsIn + 0.05;
};

/** 小样停在哪一刻：照片墙和多米诺要看到全貌 / The moment a sample shows: the wall and the dominoes are seen whole. */
export const sampleAt = (style: ReelStyle) => (style === "wall" || style === "domino" ? 0.4 : stillAt(0, style));

/** 某一刻的画面；title、end 和 alpha 是不透明度 / What shows at one moment; `title`, `end` and `alpha` are opacities. */
export interface ReelMoment {
  /** 从下往上画；alpha 也是换过来的进度，into 是这张放到第几成
   *  Painted in order; `alpha` is also how far the change has gone, `into` how much of its time has passed. */
  shots: { index: number; alpha: number; into: number }[];
  title: number;
  caption: { index: number; alpha: number } | null;
  end: number;
  /** 从上一站到这一张走了多少，第一张从片头出发；匀速 0–1
   *  How far along the way to this photo, the first one coming from the title; linear. */
  arrive: number;
  /** 开始换到这一张已经几秒 / Seconds since the change to this photo began. */
  since: number;
  /** 片尾过了几秒 / Seconds into the ending. */
  closing: number;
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
    end: ease(ramp(t, shotStart(n, p) + p.endDelay, 0.7)),
    arrive: ramp(t, from, p.change),
    since: Math.max(0, t - from),
    closing: Math.max(0, t - shotStart(n, p)),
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

/** 把照片按原比例拼成一面宽 w 的墙，每行两头对齐；太高就要整面缩小，所以行数挑缩小后最饱满的。一行往右、下一行往左，相邻的两张总挨着。
 *  Fits whole photos into a wall w wide, every row flush at both ends. A wall taller than h has
 *  to shrink, so the number of rows is the one that fills the space best after that.
 *  Rows run right, then left, so each photo is next to the one before it. */
export function wallTiles(
  photos: readonly { width: number; height: number }[],
  w: number,
  h: number,
  gap: number,
): { tiles: Rect[]; height: number } {
  const ratios = photos.map((p) => p.width / p.height);
  const total = ratios.reduce((a, b) => a + b, 0);
  let best = { tiles: [] as Rect[], height: 0 };
  let most = 0;
  for (let rows = 1; rows <= photos.length; rows++) {
    const split: number[][] = Array.from({ length: rows }, () => []);
    let sum = 0;
    ratios.forEach((r, i) => {
      // 按累计宽度分到各行，行与行差不多长 / Dealt out by running width, so the rows come out alike.
      split[Math.min(rows - 1, Math.floor(((sum + r / 2) / total) * rows))].push(i);
      sum += r;
    });
    if (split.some((row) => !row.length)) continue;
    const tiles: Rect[] = [];
    let y = 0;
    split.forEach((row, k) => {
      const high = (w - gap * (row.length - 1)) / row.reduce((a, i) => a + ratios[i], 0);
      let x = 0;
      for (const i of k % 2 ? [...row].reverse() : row) {
        tiles[i] = { x, y, w: high * ratios[i], h: high };
        x += tiles[i].w + gap;
      }
      y += high + gap;
    });
    // 宁可矮一点，也要尽量撑满宽度 / Rather a little low than narrow.
    const full = Math.min(1, h / (y - gap)) ** 2.5 * (y - gap);
    if (full > most) [best, most] = [{ tiles, height: y - gap }, full];
  }
  return best;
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

/** 标题开头的年份和后面的字分开，版面上各占一行。「2026 年拍鸟回顾」是 2026 和 拍鸟回顾。
 *  Parts a year at the start of a title from the rest, to be set on lines of their own. */
export function splitTitle(title: string): { figure: string; rest: string } {
  const [, figure, rest] = /^((?:19|20)\d\d(?:\s?[–-]\s?(?:19|20)\d\d)?)(?:\s*年|(?=\s|$|·))[\s·,，:：]*(.*)$/.exec(title) ?? [];
  return figure ? { figure, rest } : { figure: "", rest: title };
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
    shape: savedChoice<VideoShape>(o.shape, ["portrait", "threeFour", "landscape"], d.shape),
    show: {
      otherName: savedFlag(show.otherName, d.show.otherName),
      date: savedFlag(show.date, d.show.date),
      place: savedFlag(show.place, d.show.place),
    },
    credit: savedFlag(o.credit, d.credit),
    ...savedText(o),
  };
}
