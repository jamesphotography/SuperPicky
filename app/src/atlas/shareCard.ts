/**
 * 分享卡上写什么、选哪几张、怎么排。都是纯函数，不碰画布和界面。
 * What a share card says, which photos it takes and how they are laid out. Pure functions only.
 */
import type { TFunction } from "i18next";
import type { Language } from "../i18n";
import {
  familyDisplayName,
  formatShortDate,
  regionDisplayName,
  speciesName,
  type ArtworkItem,
  type FontFamily,
  type Recap,
  type RegionInfo,
} from "./atlasApi";
import { openingOrderName } from "./openingText";

export const CARD_SHAPES = ["portrait", "landscape"] as const;
export const CARD_TONES = ["dark", "light"] as const;
export const SINGLE_STYLES = ["gallery", "cover", "plate", "plumage"] as const;
export const YEAR_STYLES = ["mosaic", "rings", "checklist"] as const;
export const CARD_SIZES = ["small", "standard", "large"] as const;
/** auto 是款式自带的字体 / "auto" keeps the style's own face. */
export const HAN_FACES = ["auto", "sans", "song", "kai"] as const;
export const LATIN_FACES = ["auto", "poppins", "palatino", "georgia"] as const;
export type CardSize = (typeof CARD_SIZES)[number];
/** 用户自己装的字体，后面是字体名 / A font the user installed, followed by its name. */
export type OwnFace = `font:${string}`;
export type HanFace = (typeof HAN_FACES)[number] | OwnFace;
export type LatinFace = (typeof LATIN_FACES)[number] | OwnFace;
export type CardShape = (typeof CARD_SHAPES)[number];
export type CardTone = (typeof CARD_TONES)[number];
export type SingleStyle = (typeof SINGLE_STYLES)[number];
export type YearStyle = (typeof YEAR_STYLES)[number];

/** 单张卡上可以不显示的项 / What a single card can leave out. */
export interface CardShow {
  otherName: boolean;
  /** 学名和分类 / Scientific name and classification. */
  sci: boolean;
  date: boolean;
  place: boolean;
  /** 器材和曝光 / Gear and exposure. */
  gear: boolean;
}

/** 文字用哪种语言、字体和大小；分享卡和影集共用 / Language, faces and size of the words, for cards and reels alike. */
export interface TextOptions {
  /** 没选过就跟着界面 / Follows the interface until chosen. */
  lang: "zh" | "en" | null;
  size: CardSize;
  han: HanFace;
  latin: LatinFace;
}

export interface CardOptions extends TextOptions {
  shape: CardShape;
  tone: CardTone;
  single: SingleStyle;
  year: YearStyle;
  show: CardShow;
  /** 软件名 / The app's name. */
  credit: boolean;
}

export const DEFAULT_TEXT: TextOptions = { lang: null, size: "standard", han: "auto", latin: "auto" };

export const DEFAULT_OPTIONS: CardOptions = {
  shape: "portrait",
  tone: "dark",
  single: "gallery",
  year: "mosaic",
  show: { otherName: true, sci: true, date: true, place: true, gear: true },
  credit: true,
  ...DEFAULT_TEXT,
};

/** 卡上用哪种语言；选中文时，繁体界面仍用繁体 / The card's language; Chinese stays Traditional for a Traditional interface. */
export const cardLanguage = (chosen: CardOptions["lang"], ui: Language): Language =>
  chosen === null ? ui : chosen === "en" ? "en" : ui === "zh-TW" ? "zh-TW" : "zh-CN";

const OWN = "font:";
export const ownFace = (name: string): OwnFace => `font:${name}`;
/** 是用户自己的字体就给出名字 / The name when it is one of the user's own fonts. */
export const ownName = (face: string): string | null => (face.startsWith(OWN) && face.length > OWN.length ? face.slice(OWN.length) : null);

/** 字体名里什么字符都可能有，样式里改用这个代号 / Font names may hold any character, so styles use this instead. */
export const faceAlias = (name: string) => `own-${[...name].map((c) => c.codePointAt(0)!.toString(36)).join("-")}`;

/** 列给用户挑的字体：中文要写得出卡上的简体或繁体，英文不要带汉字的。
 *  The fonts to choose from: Chinese ones must write the card's script, Latin ones must hold no Chinese. */
export function fontsFor(
  kind: "han" | "latin",
  fonts: readonly FontFamily[],
  card: Language,
  ui: Language,
): { name: string; label: string }[] {
  return fonts
    .filter((f) => (kind === "latin" ? f.latin && !f.hans && !f.hant : card === "zh-TW" ? f.hant : f.hans))
    .map((f) => ({ name: f.name, label: ui !== "en" && f.zh && /\p{Script=Han}/u.test(f.zh) ? f.zh : f.name }))
    .sort((a, b) => a.label.localeCompare(b.label, ui));
}

/** 存下来的选择可能是任何东西，逐项确认 / Saved choices may hold anything, so each is checked. */
export const savedChoice = <T extends string>(v: unknown, known: readonly T[], other: T): T => known.find((k) => k === v) ?? other;
export const savedFlag = (v: unknown, other: boolean) => (typeof v === "boolean" ? v : other);
export const savedGroup = (v: unknown) => (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
export function savedObject(saved: string | null): Record<string, unknown> {
  try {
    return savedGroup(JSON.parse(saved ?? "null"));
  } catch {
    // 当作没存过 / As if nothing had been saved.
    return {};
  }
}
export function savedText(o: Record<string, unknown>): TextOptions {
  const face = <T extends string>(v: unknown, known: readonly T[]) =>
    typeof v === "string" && ownName(v) ? (v as OwnFace) : savedChoice(v, known, known[0]);
  return {
    lang: o.lang === "zh" || o.lang === "en" ? o.lang : DEFAULT_TEXT.lang,
    size: savedChoice(o.size, CARD_SIZES, DEFAULT_TEXT.size),
    han: face(o.han, HAN_FACES),
    latin: face(o.latin, LATIN_FACES),
  };
}

/** 上次的选择；读不懂的逐项退回默认 / The last choices; whatever makes no sense falls back one by one. */
export function parseOptions(saved: string | null): CardOptions {
  const o = savedObject(saved);
  const show = savedGroup(o.show);
  const d = DEFAULT_OPTIONS;
  return {
    shape: savedChoice(o.shape, CARD_SHAPES, d.shape),
    tone: savedChoice(o.tone, CARD_TONES, d.tone),
    single: savedChoice(o.single, SINGLE_STYLES, d.single),
    year: savedChoice(o.year, YEAR_STYLES, d.year),
    show: {
      otherName: savedFlag(show.otherName, d.show.otherName),
      sci: savedFlag(show.sci, d.show.sci),
      date: savedFlag(show.date, d.show.date),
      place: savedFlag(show.place, d.show.place),
      gear: savedFlag(show.gear, d.show.gear),
    },
    credit: savedFlag(o.credit, d.credit),
    ...savedText(o),
  };
}

/** 要写在卡上的字；空字符串不画，也不留空行 / The words on a card; an empty one is not drawn and leaves no gap. */
export interface SingleWords {
  name: string;
  otherName: string;
  sci: string;
  taxon: string;
  date: string;
  place: string;
  gear: string;
  exposure: string;
}

const dotted = (parts: (string | number | null | undefined | false)[]) => parts.filter(Boolean).join(" · ");

/** 地点只到省州，没有省州写国家；坐标、地点备注、说明和标签一律不用。
 *  The place stops at the state or province, else the country. Coordinates, place notes, captions and
 *  tags are never used. */
export function singleWords(a: ArtworkItem, regions: readonly RegionInfo[], lang: Language, show: CardShow): SingleWords {
  const sp = a.species;
  const name = speciesName(sp, lang);
  const otherName = sp ? (lang === "en" ? (sp.zh ?? "") : sp.en) : "";
  return {
    name,
    otherName: show.otherName && otherName !== name ? otherName : "",
    sci: (show.sci && sp?.sci) || "",
    taxon:
      show.sci && sp
        ? dotted([
            sp.orderSci && openingOrderName(sp.orderSci, sp.orderZh, lang),
            familyDisplayName(sp.familySci, sp.familyEn, sp.familyZh, lang),
          ])
        : "",
    date: show.date ? formatShortDate(a.shotAt) : "",
    place: show.place ? regionDisplayName(a.region || a.country, regions, lang) : "",
    gear: show.gear ? dotted([a.camera, a.focalMm && `${Math.round(a.focalMm)}mm`]) : "",
    exposure: show.gear ? dotted([a.aperture, a.shutter, a.iso && `ISO ${a.iso}`]) : "",
  };
}

export interface YearWords {
  title: string;
  species: string;
  unit: string;
  /** 「新增 44 种」；看全部时为空 / Blank for every year. */
  fresh: string;
  stats: string[];
  names: { name: string; isNew: boolean }[];
  /** 各月或各年的鸟种数 / Species per month or year. */
  bars: { label: string; species: number }[];
}

/** 某年是月份名，全部是年份 / The name of a month, or the year itself when all are shown. */
export const barLabel = (recap: Recap, key: string, lang: Language) =>
  recap.year ? new Date(2000, Number(key) - 1, 1).toLocaleDateString(lang, { month: "short" }) : key;

export const yearTitle = (recap: Recap, t: TFunction) =>
  recap.year ? t("atlas.share.yearTitle", { year: recap.year }) : t("atlas.share.myTree");

/** 数字全部取自回顾页，卡片和页面不会两样 / Every number is the page's own, so the two always agree. */
export function yearWords(recap: Recap, lang: Language, t: TFunction, title: string): YearWords {
  const fresh = new Set(recap.fresh.map((f) => f.species.classId));
  return {
    title: title.trim() || yearTitle(recap, t),
    species: recap.species.toLocaleString(),
    unit: t("atlas.recap.species", { count: recap.species }),
    fresh: recap.newSpecies ? t("atlas.recap.newSpecies", { count: recap.newSpecies }) : "",
    stats: [
      recap.artworks > 0 && t("atlas.opening.artworks", { count: recap.artworks }),
      recap.records > 0 && t("atlas.opening.records", { count: recap.records }),
      recap.places.length > 0 && t("atlas.opening.places", { count: recap.places.length }),
    ].filter((s) => s !== false),
    names: recap.seen.map((s) => ({ name: speciesName(s, lang), isNew: fresh.has(s.classId) })),
    bars: recap.bars.map((b) => ({ label: barLabel(recap, b.key, lang), species: b.species })),
  };
}

const MOST_WORKS = 9;

/** 好的在前：星级、封面、拍得晚的；每种鸟先各取一张，再轮到第二张。同一张照片的两个版本只算一张。
 *  Best first: rating, cover, then the latest. One of each species comes before any second one, and two
 *  exports of the same shot count as one. */
export function rankCandidates(artworks: readonly ArtworkItem[], year: string | null): ArtworkItem[] {
  // 年份只认拍摄时间，和回顾页一致 / Only the time of the shot decides the year, as on the Recap page.
  const sorted = artworks
    .filter((a) => year === null || a.shotAt?.startsWith(year))
    .sort(
      (a, b) =>
        b.rating - a.rating ||
        Number(b.isCover) - Number(a.isCover) ||
        (b.shotAt ?? "").localeCompare(a.shotAt ?? "") ||
        b.id - a.id,
    );
  const shots = new Set<string>();
  const seen = new Map<number, number>();
  return sorted
    .filter((a) => {
      const shot = `${a.classId} ${a.shotAt}`;
      if (a.shotAt && shots.has(shot)) return false;
      shots.add(shot);
      return true;
    })
    .map((a) => {
      const round = seen.get(a.classId) ?? 0;
      seen.set(a.classId, round + 1);
      return { a, round };
    })
    .sort((x, y) => x.round - y.round)
    .map(({ a }) => a);
}

export const pickWorks = (ranked: readonly ArtworkItem[]): ArtworkItem[] => ranked.slice(0, MOST_WORKS);

/** 只把第 i 格换成后面没用上的一张，到头了从最前面接着找；没有别的可换就原样返回。
 *  Swaps place i alone for the next unused photo, going around at the end; returns the same list when
 *  there is no other. */
export function swapWork(
  works: readonly ArtworkItem[],
  i: number,
  ranked: readonly ArtworkItem[],
  broken: ReadonlySet<number>,
): readonly ArtworkItem[] {
  const used = new Set(works.map((a) => a.id));
  const at = ranked.findIndex((a) => a.id === works[i].id);
  const next = [...ranked.slice(at + 1), ...ranked.slice(0, at + 1)].find((a) => !used.has(a.id) && !broken.has(a.id));
  return next ? works.map((a, k) => (k === i ? next : a)) : works;
}

/** 0–1，0.5 居中 / 0 to 1, with 0.5 in the middle. */
export interface Focus {
  x: number;
  y: number;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 一到九张各排几行，每行几张 / Rows for one to nine photos. */
const GRID_ROWS = [[], [1], [1, 1], [1, 2], [2, 2], [2, 3], [2, 2, 2], [2, 2, 3], [2, 3, 3], [3, 3, 3]];

export function gridCells(n: number, area: Rect, gap: number): Rect[] {
  const rows = GRID_ROWS[Math.min(n, MOST_WORKS)];
  const h = (area.h - gap * (rows.length - 1)) / rows.length;
  return rows.flatMap((count, row) => {
    const w = (area.w - gap * (count - 1)) / count;
    return Array.from({ length: count }, (_, i) => ({ x: area.x + i * (w + gap), y: area.y + row * (h + gap), w, h }));
  });
}

/** 填满一格要从照片里取的那一块 / The part of a picture that fills a cell. */
export function coverCrop(iw: number, ih: number, cell: Rect, focus: Focus): Rect {
  const k = Math.min(iw / cell.w, ih / cell.h);
  const w = cell.w * k;
  const h = cell.h * k;
  return { x: (iw - w) * focus.x, y: (ih - h) * focus.y, w, h };
}

/** 放不下先缩小，缩到最小还放不下就截断 / Shrinks to fit, and cuts once it cannot shrink further. */
export function fitText(
  text: string,
  size: number,
  minSize: number,
  room: number,
  measure: (text: string, size: number) => number,
): { text: string; size: number } {
  const wide = measure(text, size);
  if (wide <= room) return { text, size };
  const smaller = (size * room) / wide;
  if (smaller >= minSize) return { text, size: smaller };
  const chars = [...text];
  const cut = () => `${chars.join("").trimEnd()}…`;
  while (chars.length > 1 && measure(cut(), minSize) > room) chars.pop();
  return { text: cut(), size: minSize };
}

/** 鸟名分行：行数尽量少，各行尽量一样长；中文按字断，夹在里面的英文词不拆，英文按词和连字符断。
 *  Breaks a name into as few lines as fit, as even as possible: between characters in Chinese (never inside a Latin word), and at
 *  spaces and hyphens otherwise. */
export function wrapName(name: string, most: number, fits: (line: string) => boolean): string[] {
  const parts = /\p{Script=Han}/u.test(name) ? (name.match(/[\p{Script=Latin}\p{N}'’.-]+|[^]/gu) ?? []) : name.split(/(?<=[\s-])/);
  const split = (from: number, lines: number): string[] => {
    if (lines === 1) return [parts.slice(from).join("").trim()];
    let best: string[] = [];
    let least = Infinity;
    for (let to = from + 1; to <= parts.length - lines + 1; to++) {
      const all = [parts.slice(from, to).join("").trim(), ...split(to, lines - 1)];
      const longest = Math.max(...all.map((l) => l.length));
      if (longest < least) [best, least] = [all, longest];
    }
    return best;
  };
  const top = Math.min(most, parts.length);
  for (let lines = 1; lines < top; lines++) {
    const all = split(0, lines);
    if (all.every(fits)) return all;
  }
  return split(0, top);
}

/** 从缩小的照片里取几种主要颜色。鸟多半在中间，所以四周有的颜色要扣分，鲜艳的加分。
 *  A few main colours of a shrunken photo. The bird is mostly in the middle, so colours also found around
 *  the edge lose out and vivid ones gain. */
export function plumageOf(px: Uint8ClampedArray, w: number, h: number, most = 5): string[] {
  const bins = new Map<number, { n: number; sum: [number, number, number] }>();
  const edge = new Map<number, number>();
  const centre: [number, number, number] = [0, 0, 0];
  let inner = 0;
  let outer = 0;
  const near = (r: number, g: number, b: number) => ((r >> 6) << 4) | ((g >> 6) << 2) | (b >> 6);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const d = Math.hypot((x / w - 0.5) * 2, (y / h - 0.5) * 2);
      const [r, g, b] = [px[i], px[i + 1], px[i + 2]];
      if (d > 0.75) {
        outer += 1;
        edge.set(near(r, g, b), (edge.get(near(r, g, b)) ?? 0) + 1);
      } else if (d < 0.42) {
        inner += 1;
        const key = ((r >> 5) << 6) | ((g >> 5) << 3) | (b >> 5);
        const bin = bins.get(key) ?? { n: 0, sum: [0, 0, 0] };
        bin.n += 1;
        [r, g, b].forEach((v, k) => {
          bin.sum[k] += v;
          centre[k] += v;
        });
        bins.set(key, bin);
      }
    }
  const ranked = [...bins.values()]
    .map(({ n, sum }) => {
      const rgb = sum.map((v) => v / n);
      const [high, low] = [Math.max(...rgb), Math.min(...rgb)];
      const vivid = high ? ((high - low) / high) ** 2 * (high / 255) : 0;
      const around = (edge.get(near(rgb[0], rgb[1], rgb[2])) ?? 0) / Math.max(1, outer);
      return { rgb, share: n / inner, score: (Math.sqrt(n / inner) * (0.25 + 1.6 * vivid)) / (1 + 14 * around) };
    })
    .filter((c) => c.share > 0.004)
    .sort((a, b) => b.score - a.score);
  const out: number[][] = [];
  // 先挑差别大的，不够再放宽 / Clearly different colours first, then closer ones if more are needed.
  for (const apart of [75, 45])
    for (const { rgb } of ranked)
      if (out.length < most && out.every((o) => Math.hypot(...o.map((v, k) => v - rgb[k])) > apart)) out.push(rgb);
  if (!out.length) out.push(centre.map((v) => v / Math.max(1, inner)));
  return out.map((c) => `#${c.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("")}`);
}

/** 两个系统都能用的文件名 / A file name both systems accept. */
export function cardFileName(parts: readonly string[], ext = "jpg"): string {
  const name = parts
    .filter(Boolean)
    // eslint-disable-next-line no-control-regex
    .map((s) => s.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_"))
    .join("-");
  return `${name || "SuperPicky"}.${ext}`;
}
