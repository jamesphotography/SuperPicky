import { useEffect, useState } from "react";
import { focusPoint, type FocusInfo } from "./api";

/**
 * In-memory cache of camera autofocus points keyed by `${generation}:${idx}`.
 * Cleared automatically when a new folder generation arrives.
 */
let currentGen = 0;
const cache = new Map<number, FocusInfo | null>();
const inflight = new Map<number, Promise<FocusInfo | null>>();

function ensureGen(generation: number) {
  if (generation !== currentGen) {
    currentGen = generation;
    cache.clear();
    inflight.clear();
  }
}

export function getCachedFocus(generation: number, idx: number): FocusInfo | null | undefined {
  if (generation !== currentGen) return undefined;
  return cache.get(idx);
}

export function loadFocus(generation: number, idx: number): Promise<FocusInfo | null> {
  ensureGen(generation);
  if (cache.has(idx)) return Promise.resolve(cache.get(idx) ?? null);
  const pending = inflight.get(idx);
  if (pending) return pending;

  const p = focusPoint(generation, idx)
    .then((res) => {
      if (generation === currentGen) cache.set(idx, res);
      return res;
    })
    .catch(() => null)
    .finally(() => {
      if (generation === currentGen) inflight.delete(idx);
    });
  inflight.set(idx, p);
  return p;
}

export function prefetchFocus(generation: number, indices: number[]): void {
  ensureGen(generation);
  for (const idx of indices) {
    if (!cache.has(idx) && !inflight.has(idx)) {
      void loadFocus(generation, idx);
    }
  }
}

export function invalidateFocus(generation: number, indices: number[]): void {
  if (generation !== currentGen) return;
  for (const idx of indices) {
    cache.delete(idx);
    inflight.delete(idx);
  }
}

/** Loads the focus point for `(generation, idx)` when `enabled` is true. */
export function useFocusPoint(generation: number, idx: number | null, enabled: boolean, revision = 0): FocusInfo | null {
  const [info, setInfo] = useState<FocusInfo | null>(() =>
    enabled && idx !== null ? (getCachedFocus(generation, idx) ?? null) : null,
  );

  useEffect(() => {
    if (!enabled || idx === null) {
      setInfo(null);
      return;
    }
    const cached = getCachedFocus(generation, idx);
    if (cached !== undefined) {
      setInfo(cached);
      return;
    }
    setInfo(null);
    let live = true;
    void loadFocus(generation, idx).then((res) => {
      if (live) setInfo(res);
    });
    return () => {
      live = false;
    };
  }, [generation, idx, enabled, revision]);

  return info;
}

/** Loads focus points for a small list of indices (e.g. 2–6 compare panes) in parallel. */
export function useFocusPoints(
  generation: number,
  indices: number[],
  enabled: boolean,
  revision = 0,
): (FocusInfo | null)[] {
  const key = indices.join(",");
  const [infos, setInfos] = useState<(FocusInfo | null)[]>(() =>
    enabled ? indices.map((i) => getCachedFocus(generation, i) ?? null) : indices.map(() => null),
  );

  useEffect(() => {
    if (!enabled) {
      setInfos(indices.map(() => null));
      return;
    }
    const initial = indices.map((i) => getCachedFocus(generation, i) ?? null);
    setInfos(initial);
    const missing = indices.filter((i) => getCachedFocus(generation, i) === undefined);
    if (missing.length === 0) return;

    let live = true;
    void Promise.all(indices.map((i) => loadFocus(generation, i))).then((res) => {
      if (live) setInfos(res);
    });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [generation, key, enabled, revision]);

  return infos;
}
