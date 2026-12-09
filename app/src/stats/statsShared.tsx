// Small pieces shared by the statistics views: species-info cache, thumbnail, badges, stars.
import { useEffect, useMemo, useRef, useState } from "react";
import { ImageOff, Star } from "lucide-react";
import clsx from "clsx";
import {
  birdThumbUrl,
  statsRegionNames,
  statsSpeciesInfo,
  statsThumbsWanted,
  type RegionName,
  type SpeciesInfo,
} from "./statsApi";

/** Species infos are static reference data: one cache for all views. */
const infoCache = new Map<number, SpeciesInfo>();

/**
 * The infos of `classIds`, fetched in one call for the ids not cached yet.
 * Returns the shared cache snapshot (a new Map each time something arrives).
 */
export function useSpeciesInfos(classIds: readonly number[], onError?: (e: unknown) => void): Map<number, SpeciesInfo> {
  const [, setTick] = useState(0);
  // Callers pass a memoized array, so the (potentially 1,500-long) key is built once per change.
  const key = useMemo(() => [...new Set(classIds)].sort((a, b) => a - b).join(","), [classIds]);
  const errRef = useRef(onError);
  errRef.current = onError;
  useEffect(() => {
    if (!key) return;
    const missing = key.split(",").map(Number).filter((id) => !infoCache.has(id));
    if (missing.length === 0) return;
    let stale = false;
    statsSpeciesInfo(missing)
      .then((r) => {
        for (const i of r) infoCache.set(i.classId, i);
        if (!stale) setTick((n) => n + 1);
      })
      .catch((e) => errRef.current?.(e));
    return () => {
      stale = true;
    };
  }, [key]);
  return infoCache;
}

const regionCache = new Map<string, RegionName>();

/** Names of region codes, one call for the codes not cached yet. */
export function useRegionNames(codes: readonly (string | null)[], onError?: (e: unknown) => void): Map<string, RegionName> {
  const [, setTick] = useState(0);
  const key = useMemo(() => [...new Set(codes.filter((c): c is string => !!c))].sort().join(","), [codes]);
  const errRef = useRef(onError);
  errRef.current = onError;
  useEffect(() => {
    if (!key) return;
    const missing = key.split(",").filter((c) => !regionCache.has(c));
    if (missing.length === 0) return;
    let stale = false;
    statsRegionNames(missing)
      .then((r) => {
        for (const n of r) regionCache.set(n.code, n);
        if (!stale) setTick((n) => n + 1);
      })
      .catch((e) => errRef.current?.(e));
    return () => {
      stale = true;
    };
  }, [key]);
  return regionCache;
}

/** Tells the thumbnail workers what is on screen (never sends an empty list). */
export function useThumbsWanted(ids: readonly number[], active = true) {
  const key = ids.join(",");
  useEffect(() => {
    if (!key || !active) return;
    void statsThumbsWanted(key.split(",").map(Number)).catch(() => {});
  }, [key, active]);
}

const RETRY_MS = 150;
const MAX_RETRIES = 2;

/**
 * A bird thumbnail. A request can arrive before the worker knows the photo is wanted, and a
 * stalled volume can fail once: retry up to twice (with an `attempt` query so the WebView does not
 * reuse the failure), then show the placeholder. No photo also shows the placeholder.
 */
export function BirdThumb({ id, className }: { id: number | null | undefined; className?: string }) {
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => {
    setAttempt(0);
    setFailed(false);
    return () => window.clearTimeout(timer.current);
  }, [id]);
  if (!id || failed) {
    return (
      <div className={clsx("flex items-center justify-center bg-surface text-text-tertiary", className)}>
        <ImageOff size={16} />
      </div>
    );
  }
  return (
    <img
      src={birdThumbUrl(id, "s", attempt)}
      loading="lazy"
      draggable={false}
      alt=""
      onError={() => {
        if (attempt >= MAX_RETRIES) setFailed(true);
        else timer.current = window.setTimeout(() => setAttempt((a) => a + 1), RETRY_MS);
      }}
      className={clsx("bg-surface object-cover", className)}
    />
  );
}

/** IUCN (same look as the info panel) and GBIF rarity badges. */
export function SpeciesBadges({ info }: { info: SpeciesInfo }) {
  return (
    <>
      {info.iucn && (
        <span
          className={clsx(
            "rounded px-1.5 py-px text-[10px] font-semibold",
            ["CR", "EN", "VU"].some((c) => info.iucn?.startsWith(c))
              ? "bg-amber-500/20 text-amber-300"
              : "bg-bg-tertiary text-text-secondary",
          )}
        >
          IUCN {info.iucn}
        </span>
      )}
      {info.gbifRarity !== null && (
        <span className="rounded bg-bg-tertiary px-1.5 py-px text-[10px] font-semibold text-text-secondary tabular-nums">
          R {info.gbifRarity.toFixed(1)}
        </span>
      )}
    </>
  );
}

export function Stars({ n }: { n: number | null }) {
  if (!n || n <= 0) return null;
  return (
    <span className="inline-flex items-center gap-0.5 text-xs text-amber-300 tabular-nums">
      {n}
      <Star size={11} className="fill-current" />
    </span>
  );
}

/** Species display name, with a fallback while the info is loading. */
export function placeLabel(...parts: (string | null)[]): string {
  return parts.filter(Boolean).join(" · ");
}
