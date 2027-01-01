/** 开场动画里的文字，屏幕上和导出的视频共用 / The words of the opening, shared by the screen and the exported video. */
import type { TFunction } from "i18next";
import type { Language } from "../i18n";
import {
  formatShortDate,
  orderDisplayName,
  regionDisplayName,
  speciesName,
  type Opening,
  type OpeningPhoto,
  type RegionInfo,
} from "./atlasApi";
import { countUp } from "./openingPlan";

export const photoDetails = (p: OpeningPhoto, regions: readonly RegionInfo[], lang: Language) =>
  [regionDisplayName(p.region ?? p.country, regions, lang), formatShortDate(p.shotAt)].filter(Boolean).join(" · ");

export function openingOrderName(sci: string, zh: string | null, lang: Language): string {
  const name = orderDisplayName(sci, zh, lang);
  return lang === "en" ? name.charAt(0) + name.slice(1).toLowerCase() : name;
}

/** 「83 张成片 · 12 个地区 · …」，跟着落下的鸟数上去 / Counts up with the landings. */
export function totalsText(o: Opening, landed: number, all: number, t: TFunction): string {
  const parts: string[] = [];
  if (o.artworks) parts.push(t("atlas.opening.artworks", { count: countUp(o.artworks, landed, all) }));
  if (o.records) parts.push(t("atlas.opening.records", { count: countUp(o.records, landed, all) }));
  if (o.places) parts.push(t("atlas.opening.places", { count: countUp(o.places, landed, all) }));
  parts.push(t("atlas.opening.families", { count: countUp(o.families, landed, all) }));
  return parts.join(" · ");
}

/** 「新增 3 种：…」，没有新鸟种时为空 / Empty when nothing is new. */
export function freshText(o: Opening, lang: Language, t: TFunction): string {
  if (o.newSpecies === 0) return "";
  const names = new Map(o.photos.filter((p) => p.isNew).map((p) => [p.species.classId, speciesName(p.species, lang)]));
  return (
    t("atlas.opening.newSpecies", { count: o.newSpecies }) +
    [...names.values()].slice(0, 6).join(lang === "en" ? ", " : "、") +
    (o.newSpecies > 6 ? "…" : "")
  );
}
