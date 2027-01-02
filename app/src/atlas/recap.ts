/** 「回顾」分页里不依赖界面的计算 / The Recap page's arithmetic, without any interface. */
import type { RecapBar, RecapPlace, RegionInfo, RegionNeedsSnapshot } from "./atlasApi";

/** 足迹先列这么多，其余点开再看 / So many places are listed; the rest open on request. */
const PLACES_SHOWN = 8;
/** 有鸟的月份再少也看得见 / The shortest bar that still shows. */
const MIN_BAR = 4;

export const splitPlaces = (places: readonly RecapPlace[]) => ({
  shown: places.slice(0, PLACES_SHOWN),
  more: places.slice(PLACES_SHOWN),
});

/** 柱高百分比，鸟种最多的是 100 / Bar heights in percent; the one with most species is 100. */
export function barHeights(bars: readonly RecapBar[]): number[] {
  const most = Math.max(1, ...bars.map((b) => b.species));
  return bars.map((b) => (b.species ? Math.max(MIN_BAR, (b.species / most) * 100) : 0));
}

/**
 * 地图右侧按年份看时：已拍的取那一年，缺的仍按全部年份，往年拍过的鸟不算缺。
 * The map's panel for one year: what was photographed is that year's, while what is missing still
 * covers every year, so a bird from an earlier year is never listed as missing.
 */
export function mapPanel(all: RegionNeedsSnapshot, ofYear: RegionNeedsSnapshot | null) {
  const lit = ofYear ?? all;
  return {
    lit,
    /** 拍到了但不在当地常规名录里 / Photographed, but not on the regional checklist. */
    offList: lit.vagrants,
    /** 拍到的全部鸟种，和地图上的数字一致 / Every species photographed, the number the map shows. */
    litCount: lit.masteredCount + lit.recordOnlyCount + lit.vagrants.length,
    missing: all.missingByRarity,
    upgrade: all.upgradeList,
    unexplored: all.families.filter((f) => f.masteredCount + f.recordOnlyCount === 0),
  };
}

/** 有省州数据的国家直接出现，说明那些照片只知道国家。
 *  A country that has provinces shows up by itself only for photos whose province is unknown. */
export const placeKind = (code: string, regions: readonly RegionInfo[]): "place" | "countryOnly" =>
  regions.some((r) => r.parent === code) ? "countryOnly" : "place";

/** 从回顾跳到地图要看的地方；world 为真时镜头停在全球 / Where the recap sends the map; `world` keeps the whole world in view. */
export interface MapTarget {
  region: string;
  world: boolean;
}

/** 地图打开时的样子：从回顾来的先看拍到的，自己打开的先看容易拍到的。
 *  How the map opens: on what was photographed when sent by the recap, else on what is easiest to find. */
export const mapStart = (target: MapTarget | null, lastRegion: string | null) =>
  target
    ? { region: target.region, world: target.world, tab: "lit" as const }
    : { region: lastRegion, world: !lastRegion, tab: "easy" as const };
