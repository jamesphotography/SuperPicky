// Pure helpers of the statistics views (life list sorting/filtering, month bars, region labels).
import type { Language } from "../i18n";
import { speciesName, type LifeEntry, type MonthStat, type RegionName, type SpeciesInfo } from "./statsApi";

export type LifeSort = "number" | "family" | "rarity" | "photos";

/** Nulls last; `dir` 1 = ascending, -1 = descending. */
function cmpNullLast(a: number | null, b: number | null, dir: 1 | -1): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return (a - b) * dir;
}

/** A sorted copy. Ties always fall back to the life number. */
export function sortLifeList(
  entries: readonly LifeEntry[],
  infos: ReadonlyMap<number, SpeciesInfo>,
  key: LifeSort,
): LifeEntry[] {
  const c = (e: LifeEntry): number | null => {
    switch (key) {
      case "family":
        return infos.get(e.classId)?.iocSort ?? null;
      case "rarity":
        return infos.get(e.classId)?.gbifRarity ?? null;
      case "photos":
        return e.photos;
      default:
        return e.number;
    }
  };
  const dir = key === "rarity" || key === "photos" ? -1 : 1;
  return [...entries].sort((a, b) => cmpNullLast(c(a), c(b), dir) || a.number - b.number);
}

/** Case-insensitive substring over the shown name, English and scientific name (and the Chinese names). */
export function filterLifeList(
  entries: readonly LifeEntry[],
  infos: ReadonlyMap<number, SpeciesInfo>,
  q: string,
  lang: Language,
): LifeEntry[] {
  const needle = q.trim().toLowerCase();
  if (!needle) return [...entries];
  return entries.filter((e) => {
    const i = infos.get(e.classId);
    if (!i) return false;
    return [speciesName(i, lang), i.en, i.zh, i.zhTw, i.sci].some((s) => !!s && s.toLowerCase().includes(needle));
  });
}

export interface MonthBar {
  month: number;
  /** Life-new height, 0..1 of the tallest bar. */
  life: number;
  /** Year-new height (the light bar behind), 0..1. */
  year: number;
  lifeNew: number;
  yearNew: number;
  photos: number;
}

/** Always 12 bars (missing months are empty), heights relative to the tallest. */
export function monthBars(months: readonly MonthStat[]): MonthBar[] {
  const by = new Map(months.map((m) => [m.month, m]));
  const max = Math.max(0, ...months.map((m) => Math.max(m.yearNew, m.lifeNew)));
  return Array.from({ length: 12 }, (_, i) => {
    const m = by.get(i + 1);
    const lifeNew = m?.lifeNew ?? 0;
    const yearNew = m?.yearNew ?? 0;
    return {
      month: i + 1,
      life: max > 0 ? lifeNew / max : 0,
      year: max > 0 ? yearNew / max : 0,
      lifeNew,
      yearNew,
      photos: m?.photos ?? 0,
    };
  });
}

/** Life-first species of one month, in shot order. */
export function lifeNewInMonth(life: readonly LifeEntry[], year: number, month: number): LifeEntry[] {
  const prefix = `${year}-${String(month).padStart(2, "0")}`;
  return life
    .filter((e) => !!e.firstShotAt && e.firstShotAt.startsWith(prefix))
    .sort((a, b) => (a.firstShotAt ?? "").localeCompare(b.firstShotAt ?? ""));
}

/** zh name in zh-CN/zh-TW, English otherwise; the raw code when unnamed; `unknown` for the null bucket. */
export function regionLabel(
  code: string | null,
  names: ReadonlyMap<string, RegionName>,
  lang: Language,
  unknown: string,
): string {
  if (code === null) return unknown;
  const n = names.get(code);
  if (!n) return code;
  return lang === "en" ? n.nameEn || code : n.nameZh || n.nameEn || code;
}

/** Unknown bucket last, the rest keep their order. */
export function unknownLast<T extends { code: string | null }>(list: readonly T[]): T[] {
  return [...list.filter((r) => r.code !== null), ...list.filter((r) => r.code === null)];
}

/** "Country · region" of a record, either part optional; `unknown` when it has neither. */
export function recordPlaceLabel(
  country: string | null,
  region: string | null,
  names: ReadonlyMap<string, RegionName>,
  lang: Language,
  unknown: string,
): string {
  const parts = [country, region].filter((c): c is string => !!c).map((c) => regionLabel(c, names, lang, unknown));
  return parts.length > 0 ? parts.join(" · ") : unknown;
}
