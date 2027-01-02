/** 「回顾」分页里不依赖界面的计算 / The Recap page's arithmetic, without any interface. */
import type { RecapBar, RecapPlace, RegionNeedsSnapshot } from "./atlasApi";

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
export const mapPanel = (all: RegionNeedsSnapshot, ofYear: RegionNeedsSnapshot | null) => ({
  lit: ofYear ?? all,
  missing: all.missingByRarity,
  upgrade: all.upgradeList,
  unexplored: all.families.filter((f) => f.masteredCount + f.recordOnlyCount === 0),
});
