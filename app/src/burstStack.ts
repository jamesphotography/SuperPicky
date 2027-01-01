import { parseTaken } from "./sortOrder";

export const DEFAULT_BURST_FPS = 10;
export const MIN_BURST_FPS = 3;
export const MAX_BURST_FPS = 30;
export const DEFAULT_BURST_MIN_COUNT = 4;
export const MIN_BURST_MIN_COUNT = 2;
export const MAX_BURST_MIN_COUNT = 10;

export interface BurstEntry {
  rel: string;
  kind: string;
}

export interface BurstMark {
  rating: number;
  pick: number;
  /** Optional SuperPicky sharpness score (`adjSharpness ?? headSharp`) used for cover selection when available. */
  sharpness?: number | null;
}

export interface BurstOptions {
  /** Minimum frames per second to treat consecutive shots as one burst (3..30, default 10). */
  fps: number;
  /** Minimum consecutive frames required to form a burst stack (2..10, default 4). */
  minCount: number;
}

export interface BurstStack {
  /** Stable identifier (chronologically first frame's `rel`) so expand/collapse survives mark edits. */
  id: string;
  /** Folder entry indices in chronological order. */
  members: number[];
  /** Best representative frame index shown when collapsed. */
  coverIndex: number;
  /** Total span from first to last frame in milliseconds. */
  durationMs: number;
  /** Estimated burst rate (fps) over the span. */
  approxFps: number;
}

export interface StackedTile {
  /** Folder entry index rendered in this grid slot. */
  index: number;
  /** Stack this tile belongs to, or null for standalone photos/videos. */
  stack: BurstStack | null;
  /** True when this tile is the cover frame of its stack. */
  isCover: boolean;
  /** 0-based position within the stack as shown (0 for standalone). */
  stackPos: number;
  /** True when this tile is part of an expanded stack. */
  expanded: boolean;
}

export function clampBurstFps(fps: number): number {
  if (!Number.isFinite(fps)) return DEFAULT_BURST_FPS;
  return Math.max(MIN_BURST_FPS, Math.min(MAX_BURST_FPS, Math.round(fps)));
}

export function clampBurstMinCount(minCount: number): number {
  if (!Number.isFinite(minCount)) return DEFAULT_BURST_MIN_COUNT;
  return Math.max(MIN_BURST_MIN_COUNT, Math.min(MAX_BURST_MIN_COUNT, Math.round(minCount)));
}

/**
 * Maximum inter-frame gap in milliseconds for a given FPS threshold.
 * Adds a 3ms rounding tolerance so 30fps (~33.33ms, written as 33–35ms by cameras)
 * does not split on subsecond rounding jitter.
 */
export function burstGapThresholdMs(fps: number): number {
  const clamped = clampBurstFps(fps);
  return Math.ceil(1000 / clamped) + 3;
}

/**
 * 两张之间拍了几张（含后一张）：按相机的 4–5 位文件号算，算不出时为 1。
 * Frames shot from `a` to `b`, by the camera's 4–5 digit file number; 1 when the names do not tell.
 */
function framesBetween(a: string, b: string): number {
  const split = (rel: string) => /^(|.*\D)(\d{4,5})\.[^.]+$/.exec(rel.slice(Math.max(rel.lastIndexOf("/"), rel.lastIndexOf("\\")) + 1));
  const from = split(a);
  const to = split(b);
  if (!from || !to || from[1] !== to[1]) return 1;
  return Math.max(1, Number(to[2]) - Number(from[2]));
}

/**
 * Picks the cover frame for a burst stack:
 * 1. When SuperPicky sharpness is present on any frame in the stack: highest sharpness wins.
 * 2. Otherwise: highest Birdsville rating > Picked (+1) > Unflagged (0) > Rejected (-1).
 * 3. Tie-breaker / unmarked fallback: lowest filename (`rel`) ascending.
 */
export function pickStackCover(
  members: readonly number[],
  entries: readonly BurstEntry[],
  getMark: (index: number) => BurstMark | undefined,
): number {
  const anySharp = members.some((idx) => {
    const s = getMark(idx)?.sharpness;
    return typeof s === "number" && Number.isFinite(s);
  });

  let best = members[0];
  let bestSharp = -Infinity;
  let bestRating = -1;
  let bestPick = -2;
  let bestRel = entries[best]?.rel ?? "";

  for (const idx of members) {
    const m = getMark(idx);
    const sharp = typeof m?.sharpness === "number" && Number.isFinite(m.sharpness) ? m.sharpness : -Infinity;
    const rating = m?.rating ?? 0;
    const pick = m?.pick ?? 0;
    const rel = entries[idx]?.rel ?? "";

    const better = anySharp
      ? sharp > bestSharp ||
        (sharp === bestSharp &&
          (rating > bestRating ||
            (rating === bestRating && (pick > bestPick || (pick === bestPick && rel < bestRel)))))
      : rating > bestRating ||
        (rating === bestRating && (pick > bestPick || (pick === bestPick && rel < bestRel)));

    if (better || idx === best) {
      if (better) {
        best = idx;
        bestSharp = sharp;
        bestRating = rating;
        bestPick = pick;
        bestRel = rel;
      } else if (bestSharp === -Infinity && bestRating === -1) {
        // Initialize from first member.
        bestSharp = sharp;
        bestRating = rating;
        bestPick = pick;
        bestRel = rel;
      }
    }
  }
  return best;
}

/**
 * Detects burst stacks purely from EXIF subsecond capture timestamps (`DateTimeOriginal`
 * + `SubSecTimeOriginal`), independent of directory boundaries so frames from the same
 * burst across different rating folders reunite automatically.
 */
export function detectBurstStacks(
  visibleIndices: readonly number[],
  entries: readonly BurstEntry[],
  taken: readonly (string | null)[] | null,
  getMark: (index: number) => BurstMark | undefined,
  options: BurstOptions,
): BurstStack[] {
  if (!taken || visibleIndices.length === 0) return [];
  const minCount = clampBurstMinCount(options.minCount);
  const maxGapMs = burstGapThresholdMs(options.fps);

  const dated: { index: number; ms: number; rel: string }[] = [];
  for (const idx of visibleIndices) {
    const e = entries[idx];
    // An edited TIFF keeps its RAW's capture time, but is not a frame of the burst.
    if (!e || e.kind !== "image" || /\.(tiff?|png|webp)$/i.test(e.rel)) continue;
    const ms = parseTaken(taken[idx]);
    if (ms === null) continue;
    dated.push({ index: idx, ms, rel: e.rel });
  }
  if (dated.length < minCount) return [];

  dated.sort((a, b) => {
    if (a.ms !== b.ms) return a.ms - b.ms;
    if (a.rel !== b.rel) return a.rel < b.rel ? -1 : 1;
    return a.index - b.index;
  });

  const stacks: BurstStack[] = [];
  let runStart = 0;
  const flush = (endExclusive: number) => {
    const len = endExclusive - runStart;
    if (len < minCount) return;
    const slice = dated.slice(runStart, endExclusive);
    const members = slice.map((s) => s.index);
    const durationMs = Math.max(0, slice[slice.length - 1].ms - slice[0].ms);
    const approxFps =
      durationMs > 0
        ? Math.min(99, Math.max(1, Math.round(((members.length - 1) * 1000) / durationMs)))
        : clampBurstFps(options.fps);
    stacks.push({
      id: slice[0].rel,
      members,
      coverIndex: pickStackCover(members, entries, getMark),
      durationMs,
      approxFps,
    });
  };

  for (let i = 1; i < dated.length; i++) {
    const gap = dated[i].ms - dated[i - 1].ms;
    // 中间的照片被删掉或筛掉时，剩下的仍是同一组 / Frames deleted or filtered out must not split the burst.
    if (gap > maxGapMs * framesBetween(dated[i - 1].rel, dated[i].rel)) {
      flush(i);
      runStart = i;
    }
  }
  flush(dated.length);
  return stacks;
}

/** The SuperPicky burst fields of one photo (from its report.db record). */
export interface SpBurstInfo {
  batch: number;
  burstId: number | null;
  burstPos: number | null;
}

/**
 * Burst stacks as SuperPicky decided them: photos sharing `(batch, burstId)` form one
 * stack, ordered by `burstPos` then name. Used for photos SuperPicky has culled, so the
 * grid shows the same groups the engine rated and moved together (#168 / #173); photos
 * with a record but no `burstId` stay single. The engine only writes ids for real groups,
 * so there is no minimum count here. `taken` (EXIF times, optional) fills duration / fps.
 */
export function superpickyBurstStacks(
  visibleIndices: readonly number[],
  entries: readonly BurstEntry[],
  info: (index: number) => SpBurstInfo | null | undefined,
  getMark: (index: number) => BurstMark | undefined,
  taken: readonly (string | null)[] | null,
  fps: number,
): BurstStack[] {
  const groups = new Map<string, { index: number; pos: number; rel: string }[]>();
  for (const idx of visibleIndices) {
    const e = entries[idx];
    const r = info(idx);
    if (!e || e.kind !== "image" || !r || r.burstId === null || r.burstId === undefined) continue;
    const key = `${r.batch}:${r.burstId}`;
    const list = groups.get(key) ?? [];
    list.push({ index: idx, pos: r.burstPos ?? Number.MAX_SAFE_INTEGER, rel: e.rel });
    groups.set(key, list);
  }
  const stacks: BurstStack[] = [];
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    list.sort((a, b) => a.pos - b.pos || (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
    const members = list.map((m) => m.index);
    const times = taken
      ? members.map((m) => parseTaken(taken[m])).filter((ms): ms is number => ms !== null)
      : [];
    const durationMs = times.length >= 2 ? Math.max(0, Math.max(...times) - Math.min(...times)) : 0;
    const approxFps =
      durationMs > 0
        ? Math.min(99, Math.max(1, Math.round(((members.length - 1) * 1000) / durationMs)))
        : clampBurstFps(fps);
    stacks.push({
      id: list[0].rel,
      members,
      coverIndex: pickStackCover(members, entries, getMark),
      durationMs,
      approxFps,
    });
  }
  return stacks;
}

/** 按当前排序比较两张照片；按时间或文件名排时为 null / The chosen culling sort; null for time or name. */
export type StackCompare = ((a: number, b: number) => number) | null;

/**
 * 展开后组内的显示顺序：跟随当前排序（锐度、美学等），相同时按拍摄顺序。
 * The order an expanded stack is shown in: the chosen sort, ties in capture order.
 */
export function stackDisplayOrder(stack: BurstStack, compare: StackCompare): number[] {
  return compare ? [...stack.members].sort(compare) : stack.members;
}

/**
 * Projects `visibleIndices` into grid tiles with collapsed/expanded burst stacks.
 * Each stack appears once at the slot of its first visible member; when collapsed it
 * renders `coverIndex`, and when expanded all `members` appear contiguously in
 * `stackDisplayOrder`.
 */
export function buildStackedTiles(
  visibleIndices: readonly number[],
  stacks: readonly BurstStack[],
  expandedStackIds: ReadonlySet<string>,
  compare: StackCompare = null,
): StackedTile[] {
  if (stacks.length === 0) {
    return visibleIndices.map((index) => ({
      index,
      stack: null,
      isCover: false,
      stackPos: 0,
      expanded: false,
    }));
  }

  const byMember = new Map<number, BurstStack>();
  for (const st of stacks) {
    for (const m of st.members) byMember.set(m, st);
  }

  const emitted = new Set<string>();
  const out: StackedTile[] = [];
  for (const idx of visibleIndices) {
    const st = byMember.get(idx);
    if (!st) {
      out.push({ index: idx, stack: null, isCover: false, stackPos: 0, expanded: false });
      continue;
    }
    if (emitted.has(st.id)) continue;
    emitted.add(st.id);
    if (expandedStackIds.has(st.id)) {
      stackDisplayOrder(st, compare).forEach((m, pos) => {
        out.push({
          index: m,
          stack: st,
          isCover: m === st.coverIndex,
          stackPos: pos,
          expanded: true,
        });
      });
    } else {
      out.push({
        index: st.coverIndex,
        stack: st,
        isCover: true,
        stackPos: 0,
        expanded: false,
      });
    }
  }
  return out;
}

/**
 * Selects up to `maxCount` (default 6) representative frames from a stack for
 * Focus-Aligned Multi-Compare, always including `coverIndex` first and sampling
 * evenly across the burst if the stack has more than `maxCount` frames.
 */
export function pickStackCompareIndices(stack: BurstStack, maxCount = 6): number[] {
  if (stack.members.length <= maxCount) {
    return [stack.coverIndex, ...stack.members.filter((m) => m !== stack.coverIndex)];
  }
  const picked = new Set<number>([stack.coverIndex]);
  const others = stack.members.filter((m) => m !== stack.coverIndex);
  const need = maxCount - 1;
  for (let i = 0; i < need; i++) {
    const pos = need === 1 ? 0 : Math.round((i * (others.length - 1)) / (need - 1));
    picked.add(others[pos]);
  }
  return [stack.coverIndex, ...stack.members.filter((m) => m !== stack.coverIndex && picked.has(m))];
}

export type BurstControlMode = "normal" | "mixed" | "engineOnly";

/**
 * Determines whether the burst-stack popover sliders apply to all items (`normal`),
 * only non-SuperPicky items (`mixed`), or none (`engineOnly`, all items grouped by SuperPicky).
 */
export function burstControlMode(culled: number, others: number): BurstControlMode {
  if (culled <= 0) return "normal";
  return others > 0 ? "mixed" : "engineOnly";
}

/**
 * Counts the photos the burst popover talks about: `culled` = photos with a
 * SuperPicky record, `others` = photos without one that are not videos
 * (videos never join a burst stack).
 */
export function countBurstControlItems(
  items: readonly number[],
  hasRecord: (index: number) => boolean,
  isVideo: (index: number) => boolean,
): { culled: number; others: number } {
  let culled = 0;
  let others = 0;
  for (const idx of items) {
    if (hasRecord(idx)) {
      culled += 1;
    } else if (!isVideo(idx)) {
      others += 1;
    }
  }
  return { culled, others };
}

/**
 * 按 S 时要展开 / 折叠的连拍组：当前照片所在的那一组。放映时没有，否则放映会被限制在这一组里。
 * The burst that S expands or collapses: that of the current photo. None during a slideshow, which would otherwise be limited to that burst.
 */
export function burstForKey(
  selected: number | null,
  stackByMember: ReadonlyMap<number, BurstStack>,
  slideshow: boolean,
): BurstStack | undefined {
  return slideshow || selected === null ? undefined : stackByMember.get(selected);
}
