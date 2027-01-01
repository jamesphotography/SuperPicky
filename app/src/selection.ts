/**
 * Lightroom-style multi-select over grid items (indices into folder entries).
 * `active` is the current photo (info panel, loupe); `set` holds every
 * selected photo including it; `anchor` is where Shift ranges start.
 * Pure functions returning new objects, so React state updates stay simple.
 */

export interface Selection {
  active: number | null;
  anchor: number | null;
  set: ReadonlySet<number>;
  /**
   * 这组多选是在单图模式里选的（见 `markTargets`）。单击、普通移动或在网格里重选后就没有了。
   * The multi-selection was made in the single view (see `markTargets`); gone after a click, a
   * plain move or a new selection in the grid.
   */
  inLoupe?: boolean;
  /**
   * 单图里左右键只在这些照片里走（从展开的连拍里打开的那一组）；没有选中它们，操作仍只作用于当前照片。
   * The photos ←/→ stay within in the single view (the expanded burst it was opened from). They
   * are not selected: actions still apply to the current photo only.
   */
  scope?: ReadonlySet<number>;
}

export const EMPTY: Selection = Object.freeze({ active: null, anchor: null, set: new Set<number>() });

export function single(idx: number): Selection {
  return { active: idx, anchor: idx, set: new Set([idx]) };
}

/** ⌘ click: add or remove one photo. */
export function toggle(s: Selection, idx: number, items: readonly number[]): Selection {
  const set = new Set(s.set);
  if (!set.has(idx)) {
    set.add(idx);
    return { active: idx, anchor: idx, set };
  }
  // Never empty the selection: the single view would have nothing to show.
  if (set.size === 1) return s;
  set.delete(idx);
  if (s.active !== idx) return { ...s, set };
  const active = nearest(set, idx, items);
  return { active, anchor: active, set };
}

/** The member of `set` closest to `idx` in item order (later ones win ties). */
function nearest(set: ReadonlySet<number>, idx: number, items: readonly number[]): number | null {
  if (set.size === 0) return null;
  const from = items.indexOf(idx);
  if (from < 0) return set.values().next().value ?? null;
  for (let d = 1; d < items.length; d++) {
    for (const p of [from + d, from - d]) {
      if (p >= 0 && p < items.length && set.has(items[p])) return items[p];
    }
  }
  return set.values().next().value ?? null;
}

/** Shift click: everything between the anchor and `idx`, in item order. */
export function range(s: Selection, idx: number, items: readonly number[]): Selection {
  const a = s.anchor === null ? -1 : items.indexOf(s.anchor);
  const b = items.indexOf(idx);
  if (a < 0 || b < 0) return single(idx);
  const [lo, hi] = a <= b ? [a, b] : [b, a];
  return { active: idx, anchor: s.anchor, set: new Set(items.slice(lo, hi + 1)) };
}

/** Shift + arrow: the range from the anchor to the item at `pos`. */
export function extendTo(s: Selection, pos: number, items: readonly number[]): Selection {
  const p = Math.max(0, Math.min(items.length - 1, pos));
  return items.length ? range(s, items[p], items) : s;
}

/** ⌘A: every item in the current (filtered) view. */
export function all(s: Selection, items: readonly number[]): Selection {
  if (items.length === 0) return EMPTY;
  const active = s.active !== null && items.includes(s.active) ? s.active : items[0];
  return { active, anchor: s.anchor ?? active, set: new Set(items) };
}

/** ⌘D: keep only the current photo. */
export function onlyActive(s: Selection): Selection {
  return s.active === null ? EMPTY : single(s.active);
}

/**
 * Drops photos the filter hid. Returns `s` itself when nothing changes.
 * 筛选曾经一张不剩、照片又回来时选中第一张：否则没有当前照片，快捷键全都没反应。
 * With photos in view there is always a current one, or every shortcut would do nothing.
 *
 * 当前照片消失时留在原处（见 `standIn`），不跳回第一张（#181）。
 * When the current photo is the one hidden, stay in its place (see `standIn`), not at the first photo.
 *
 * @param prev 变化前的列表，用来找原来的位置 / The list before the change, to find the old place.
 * @param coverOf 照片所在连拍堆叠的封面 / Cover of the burst stack a photo belongs to.
 */
export function prune(
  s: Selection,
  items: readonly number[],
  prev: readonly number[] = [],
  coverOf?: (idx: number) => number | undefined,
): Selection {
  if (s.active === null && s.set.size === 0) return items.length ? single(items[0]) : s;
  const visible = new Set(items);
  let gone = false;
  for (const i of s.set) if (!visible.has(i)) gone = true;
  const activeGone = s.active !== null && !visible.has(s.active);
  if (!gone && !activeGone) return s;
  if (activeGone && s.active !== null) {
    if (items.length === 0) return EMPTY;
    const next = standIn(s.active, items, visible, prev, coverOf);
    return s.scope?.has(next) ? { ...single(next), scope: s.scope } : single(next);
  }
  const set = new Set([...s.set].filter((i) => visible.has(i)));
  const anchor = s.anchor !== null && visible.has(s.anchor) ? s.anchor : s.active;
  return { ...s, anchor, set };
}

/**
 * 顶替消失照片的那张：同一组连拍的封面 > 原列表里后面最近的一张 > 前面最近的一张 > 第一张。
 * What takes a hidden photo's place: its burst's cover, else the nearest one after it in the
 * old list, else the nearest before it, else the first photo. `items` must not be empty.
 */
function standIn(
  gone: number,
  items: readonly number[],
  visible: ReadonlySet<number>,
  prev: readonly number[],
  coverOf?: (idx: number) => number | undefined,
): number {
  const cover = coverOf?.(gone);
  if (cover !== undefined && visible.has(cover)) return cover;
  const from = prev.indexOf(gone);
  if (from >= 0) {
    for (let p = from + 1; p < prev.length; p++) if (visible.has(prev[p])) return prev[p];
    for (let p = from - 1; p >= 0; p--) if (visible.has(prev[p])) return prev[p];
  }
  return items[0];
}

/** Makes `idx` current, keeping the selection when it is part of it (compare view, right click). */
export function setActive(s: Selection, idx: number): Selection {
  return s.set.has(idx) ? { ...s, active: idx } : single(idx);
}

/** Right click: inside the selection keep it, outside select just that photo. */
export const contextPick = setActive;

/** Modifier keys of a selecting click (⌘ on Mac / Ctrl elsewhere adds or removes, Shift selects a range). */
export interface PickMods {
  meta: boolean;
  shift: boolean;
}

/** `null`: not a selecting click (on a Mac, Ctrl-click is the right click). */
export function pickModsOf(e: { metaKey: boolean; ctrlKey: boolean; shiftKey: boolean }, isMac: boolean): PickMods | null {
  if (isMac && e.ctrlKey) return null;
  return { meta: isMac ? e.metaKey : e.ctrlKey, shift: e.shiftKey };
}

/**
 * 网格里一次点击在按下时还是松开时生效。按在多选里的照片上不能马上改选择：按下也是拖动的开始，
 * 要把选中的照片一起拖走（issue #189）。没有拖动时浏览器才发 click，这时再只选这一张。
 *
 * Whether a grid click picks on press or on click. Pressing a photo of a
 * multi-selection must not change it yet, as that is also how a drag of all of
 * them starts; the browser sends `click` only when there was no drag.
 */
export function picksOn(event: "press" | "click", mods: PickMods, inMultiSelection: boolean): boolean {
  const waits = inMultiSelection && !mods.meta && !mods.shift;
  return waits === (event === "click");
}

/** The photos an action applies to, ascending. */
export function targets(s: Selection): number[] {
  if (s.set.size === 0) return s.active === null ? [] : [s.active];
  return [...s.set].sort((a, b) => a - b);
}

/** Remembers that the user selected these photos in the single view. */
export function pickedInLoupe(s: Selection): Selection {
  return { ...s, inLoupe: true };
}

/**
 * 旗标、星级、色标作用的照片，升序。网格：全部选中的。单图：在单图里主动多选的也全部标（#189）；
 * 从网格带进来的多选只标当前这张，免得改了没在看的照片。对比：只标当前这张。
 *
 * The photos a flag, star or colour applies to, ascending. Grid: the whole selection. Single view:
 * a multi-selection made there too (#189), but one brought in from the grid marks only the current
 * photo, so a batch is never changed unseen. Compare: only the current photo.
 */
export function markTargets(s: Selection, view: "grid" | "loupe" | "compare"): number[] {
  if (view === "grid" || (view === "loupe" && s.inLoupe)) return targets(s);
  return s.active === null ? [] : [s.active];
}

/**
 * 单图里左右键能走到的照片，按显示顺序：从网格带进来的多选，或打开时所在的连拍组；否则是整个列表。
 * 在单图里主动多选的（`inLoupe`）不限制，普通移动照旧取消多选。
 *
 * The photos ←/→ reach in the single view, in the order shown: a multi-selection brought in from
 * the grid, else the burst it was opened from, else the whole list. One made in the single view
 * (`inLoupe`) does not limit them: a plain move ends it, as before.
 */
export function loupeItems(s: Selection, items: readonly number[]): readonly number[] {
  const within = loupeWithin(s);
  if (!within || s.active === null || !within.has(s.active)) return items;
  const reach = items.filter((i) => within.has(i));
  return reach.length > 1 ? reach : items;
}

const broughtIn = (s: Selection) => s.set.size > 1 && !s.inLoupe;

function loupeWithin(s: Selection): ReadonlySet<number> | undefined {
  return broughtIn(s) ? s.set : s.scope;
}

/** 单图里换到 `idx`：还在范围内就保留范围，否则只剩这一张 / Shows `idx`, staying in the reach of `loupeItems` when it is inside. */
export function moveInLoupe(s: Selection, idx: number): Selection {
  if (!loupeWithin(s)?.has(idx)) return single(idx);
  return broughtIn(s) ? { ...s, active: idx } : { ...single(idx), scope: s.scope };
}

/**
 * 从网格打开单图：多选原样带进去；只选了一张而它在展开的连拍里时，左右键限在这一组。
 * Opens the single view: a multi-selection comes along; a single photo of an expanded burst
 * limits ←/→ to that burst.
 *
 * @param burst 展开的那一组，不在展开的组里时不给 / The expanded burst `idx` is in, if any.
 */
export function openInLoupe(s: Selection, idx: number, burst?: readonly number[]): Selection {
  if (s.set.size > 1 && s.set.has(idx)) return { ...s, active: idx };
  return burst ? { ...single(idx), scope: new Set(burst) } : single(idx);
}

export function isMulti(s: Selection): boolean {
  return s.set.size > 1;
}

/** What was selected, by file, to find it again in a new listing of the same folder. */
export interface KeptSelection {
  active: string | null;
  selected: ReadonlySet<string>;
  inLoupe?: boolean;
  scope?: ReadonlySet<string>;
}

export function keepSelection(s: Selection, entries: readonly { rel: string }[]): KeptSelection {
  const rel = (i: number) => entries[i]?.rel;
  const rels = (set: ReadonlySet<number>) => new Set([...set].map(rel).filter((r): r is string => r !== undefined));
  return {
    active: s.active === null ? null : (rel(s.active) ?? null),
    selected: rels(s.set),
    inLoupe: s.inLoupe,
    scope: s.scope && rels(s.scope),
  };
}

/**
 * 删除或移走 `removed` 之后该选中什么：当前照片还在就不动；否则依次是收起的同组连拍里剩下的、
 * 左右键范围内的下一张（没有就上一张）、整个列表里的下一张（没有就上一张）。
 *
 * What to select once `removed` are gone. The current photo when it stays; else what is left of its
 * collapsed burst, else the next photo ←/→ would reach (or the one before), else the next in the list.
 *
 * @param reach `loupeItems` 或整个列表 / `loupeItems`, or the whole list.
 * @param collapsed 当前照片是收起的连拍封面时，那一组 / The burst the current photo is the collapsed cover of.
 */
export function selectionAfterRemoval(
  s: Selection,
  removed: ReadonlySet<number>,
  items: readonly number[],
  reach: readonly number[],
  collapsed?: readonly number[],
): Selection {
  if (s.active === null) return s;
  const stays = (i: number) => !removed.has(i);
  const near = (list: readonly number[]) => {
    const from = list.indexOf(s.active!);
    return list.slice(from + 1).find(stays) ?? list.slice(0, Math.max(0, from)).reverse().find(stays);
  };
  const active = stays(s.active) ? s.active : (collapsed?.find(stays) ?? near(reach) ?? near(items));
  if (active === undefined) return EMPTY;
  const set = new Set([...s.set].filter(stays));
  if (set.has(active)) return { ...s, active, anchor: active, set };
  return s.scope?.has(active) ? { ...single(active), scope: s.scope } : single(active);
}

/**
 * The same photos in the new listing; when the current one is gone, whatever took its place.
 *
 * @param coverOf 照片所在连拍堆叠的封面；当前照片收在里面时选封面 / Cover of the burst a photo is in, selected when the current one is hidden inside.
 */
export function restoreKept(
  kept: KeptSelection,
  entries: readonly { rel: string }[],
  items: readonly number[],
  pos: number,
  coverOf?: (idx: number) => number | undefined,
): Selection {
  const set = new Set(items.filter((i) => kept.selected.has(entries[i].rel)));
  const active = [...set].find((i) => entries[i].rel === kept.active);
  if (active === undefined) {
    const cover = coverOf?.(entries.findIndex((e) => e.rel === kept.active));
    return cover !== undefined && items.includes(cover) ? single(cover) : restorePos(items, pos);
  }
  const scope = kept.scope && new Set(entries.flatMap((e, i) => (kept.scope!.has(e.rel) ? [i] : [])));
  return { active, anchor: active, set, inLoupe: kept.inLoupe, scope };
}

/** Restores selection to `pos` within the (possibly filtered) `items` list after a refresh. */
export function restorePos(items: readonly number[], pos: number): Selection {
  if (items.length === 0) return EMPTY;
  const p = Math.min(Math.max(0, pos), items.length - 1);
  return single(items[p]);
}
