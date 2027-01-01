/**
 * 「适合鸟」要对准的矩形：和网格保头裁剪相同，当前和相邻照片提前取好。
 * The rectangle "fit bird" shows, the same as the grid's crop, fetched ahead for the neighbours.
 */
import { useCallback, useEffect, useState } from "react";
import { imageVersion, quickExportBirdCrops } from "../api";
import type { Rect } from "../birdLift";

export type BirdTokenOf = (idx: number) => string | null;
/** undefined：还没取到；null：没有可用的鸟框 / undefined: not known yet; null: no usable box. */
export type BirdRectOf = (frameKey: string, idx: number) => Rect | null | undefined;

const CACHE_MAX = 512;
const cache = new Map<string, { token: string; rect: Rect | null }>();
const keyOf = (generation: number, idx: number) => `${generation}-${idx}-${imageVersion(generation, idx)}`;

/**
 * @param wanted 当前照片和相邻的 / the current photo and its neighbours
 * @param on 关掉时不发请求，也没有矩形 / off: no requests and no rectangles
 */
export function useBirdFrames(generation: number, wanted: number[], tokenOf: BirdTokenOf, on: boolean): BirdRectOf {
  const [, setLoaded] = useState(0);
  // Keys carry the rotation, tokens the culling result: either one changing asks again.
  const missing = on
    ? wanted.filter((i) => {
        const token = tokenOf(i);
        return token !== null && cache.get(keyOf(generation, i))?.token !== token;
      })
    : [];
  const request = missing.map((i) => `${keyOf(generation, i)}|${tokenOf(i)}`).join(" ");
  useEffect(() => {
    if (missing.length === 0) return;
    let live = true;
    const asked = missing.map((idx) => ({ idx, key: keyOf(generation, idx), token: tokenOf(idx)! }));
    quickExportBirdCrops(generation, missing)
      .catch(() => missing.map(() => null))
      .then((crops) => {
        asked.forEach(({ idx, key, token }, n) => {
          if (key !== keyOf(generation, idx)) return; // turned meanwhile
          const c = crops[n];
          cache.delete(key);
          if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!);
          cache.set(key, { token, rect: c ? [c.x, c.y, c.w, c.h] : null });
        });
        if (live) setLoaded((n) => n + 1);
      });
    return () => {
      live = false;
    };
    // `request` stands for `missing`, `generation` and `tokenOf`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request]);

  return useCallback(
    (frameKey, idx) => {
      if (!on) return null;
      const known = cache.get(frameKey);
      return known ? known.rect : tokenOf(idx) === null ? null : undefined;
    },
    [on, tokenOf],
  );
}
