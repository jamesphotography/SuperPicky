/**
 * 看清暗鸟：L 键、测光和缓存。单张视图用，只改显示。
 * Seeing a dark bird: the L key, the metering and its cache, for the single view. Display only.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { birdBox, imageVersion, thumbUrl } from "../api";
import { birdMedian, liftFactor, nextHeld } from "../birdLift";
import { shortcutKey } from "../shortcutKey";
import type { BirdTokenOf } from "./useBirdFrames";

export interface BirdLift {
  /** 某个画面（`generation-idx-version`）现在的调亮倍数，1 为原样 / Brightness factor of a frame right now; 1 is untouched. */
  factorOf: (frameKey: string) => number;
  /** 给用户的一句话 / One line for the user. */
  note: string | null;
}

interface Reading {
  /** 测光时的鸟框标识；重新选片后会变 / The bird box it was measured with; changes after a re-cull. */
  token: string;
  /** null：鸟框用不上 / the box is unusable. */
  factor: number | null;
}

const CACHE_MAX = 256;
const cache = new Map<string, Reading>();
function remember(key: string, reading: Reading) {
  cache.delete(key);
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!);
  cache.set(key, reading);
}

function loadPixels(url: string): Promise<ImageData> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onerror = () => reject(new Error("thumbnail"));
    img.onload = () => {
      try {
        const canvas = document.createElement("canvas");
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
        ctx.drawImage(img, 0, 0);
        resolve(ctx.getImageData(0, 0, canvas.width, canvas.height));
      } catch (e) {
        reject(e);
      }
    };
    img.src = url;
  });
}

async function measure(generation: number, idx: number): Promise<number | null> {
  const [rect, px] = await Promise.all([birdBox(generation, idx), loadPixels(thumbUrl(generation, idx, 0))]);
  const median = rect && birdMedian(px.data, px.width, px.height, rect);
  return median === null ? null : liftFactor(median);
}

/**
 * @param idx 当前照片；视频或没有照片时为 null / the current photo; null for a video or none
 * @param near 相邻照片，提前测好，翻过去时不会先暗后亮 / neighbours, metered ahead so a flip does not flash dark
 * @param tokenOf 记录里的 `birdCrop`，没有鸟框时为 null / the record's `birdCrop`, null without a bird box
 * @param enabled 有对话框或在放幻灯片时为 false / false under a dialog or in a slideshow
 * @param auto 平时就调亮，按住 L 看原亮度 / brightened by itself, L shows the original
 */
export function useBirdLift(
  generation: number,
  idx: number | null,
  near: number[],
  tokenOf: BirdTokenOf,
  { enabled, auto }: { enabled: boolean; auto: boolean },
): BirdLift {
  const { t } = useTranslation();
  const [held, setHeld] = useState(false);
  /** 测完一张就重画 / Bumped to redraw when a reading arrives. */
  const [, setMeasured] = useState(0);
  /** 读不到的照片，再按一次会重试 / Unreadable photos; pressing again retries. */
  const failed = useRef(new Set<string>());

  useEffect(() => {
    if (!enabled) return;
    const release = () => setHeld(false);
    const onKey = (e: KeyboardEvent) => {
      const key = shortcutKey(e);
      const typing = !!(e.target as Element | null)?.closest?.("input, textarea, select, [contenteditable]");
      const mod = e.metaKey || e.ctrlKey || e.altKey;
      // Handled here, or macOS beeps for every repeat.
      if (e.type === "keydown" && key === "l" && !mod && !typing) {
        e.preventDefault();
        if (!e.repeat) failed.current.clear();
      }
      const ev = { type: e.type as "keydown" | "keyup", key, repeat: e.repeat, shift: e.shiftKey, mod, typing };
      setHeld((h) => nextHeld(h, ev));
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", onKey);
    window.addEventListener("blur", release);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onKey);
      window.removeEventListener("blur", release);
      release();
    };
  }, [enabled]);

  const lifted = auto !== held;
  const keyOf = (i: number) => `${generation}-${i}-${imageVersion(generation, i)}`;
  const unread = (i: number) => {
    const token = tokenOf(i);
    return token !== null && cache.get(keyOf(i))?.token !== token && !failed.current.has(keyOf(i));
  };
  // One at a time, the photo on screen first.
  const next = lifted && idx !== null ? [idx, ...near].find(unread) : undefined;
  const job = next === undefined ? null : `${keyOf(next)}|${tokenOf(next)}`;

  useEffect(() => {
    if (next === undefined) return;
    const key = keyOf(next);
    const token = tokenOf(next)!;
    let live = true;
    measure(generation, next)
      .then((factor) => {
        // Turned meanwhile: the box and the picture may not belong together.
        if (key === keyOf(next)) remember(key, { token, factor });
      })
      .catch(() => failed.current.add(key))
      .finally(() => {
        if (live) setMeasured((n) => n + 1);
      });
    return () => {
      live = false;
    };
    // `job` stands for `next`, `generation` and `tokenOf`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [job]);

  // The outgoing frame of the double buffer asks with its own key, so it keeps its own factor.
  const factorOf = useCallback((frameKey: string) => (lifted ? (cache.get(frameKey)?.factor ?? 1) : 1), [lifted]);

  let note: string | null = null;
  if (idx !== null && (held || auto)) {
    const token = tokenOf(idx);
    const reading = cache.get(keyOf(idx));
    const factor = token === null ? null : reading?.token === token ? reading.factor : undefined;
    if (factor === null) note = t("birdLift.noBird");
    else if (!lifted) note = t("birdLift.original");
    else if (failed.current.has(keyOf(idx))) note = t("birdLift.failed");
    // By itself, a bird bright enough needs no remark; asked for with L it does.
    else if (factor === 1) note = held ? t("birdLift.bright") : null;
    else if (factor !== undefined) note = t("birdLift.on", { factor: factor.toFixed(1) });
  }
  return { factorOf, note };
}
