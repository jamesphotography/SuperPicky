// Pure helpers of the pending-confirmation queue.
import type { Language } from "../i18n";
import type { PendingGroup } from "./statsApi";

export type ConfFilter = "all" | "lt90" | "lt80" | "lt60";

const LIMITS: Record<ConfFilter, number | null> = { all: null, lt90: 0.9, lt80: 0.8, lt60: 0.6 };

/** The `maxConf` to send to the backend (exclusive), or undefined for "all". */
export function confLimit(filter: ConfFilter): number | undefined {
  return LIMITS[filter] ?? undefined;
}

/** Strict "below the threshold"; a group without a confidence always shows (it needs a look). */
export function confFilterMatches(avgConf: number | null, filter: ConfFilter): boolean {
  const limit = LIMITS[filter];
  if (limit === null || avgConf === null) return true;
  return avgConf < limit;
}

export type GroupKind = "normal" | "unknown" | "unmatched";

export function groupKind(g: PendingGroup): GroupKind {
  const id = g.groupId.slice(g.groupId.indexOf("|") + 1);
  if (id === "unknown") return "unknown";
  if (id.startsWith("unmatched:")) return "unmatched";
  return "normal";
}

export interface GroupLabel {
  kind: GroupKind;
  /** Main name ("" for the unknown group: the UI shows its own text). */
  name: string;
  /** English name under the Chinese one. */
  sub: string | null;
}

export function groupLabel(g: PendingGroup, lang: Language): GroupLabel {
  const kind = groupKind(g);
  if (kind === "unknown") return { kind, name: "", sub: null };
  const en = g.spSpeciesEn ?? "";
  if (kind === "unmatched") return { kind, name: en, sub: null };
  if (lang === "en") return { kind, name: en, sub: null };
  const zh = g.spSpeciesCn;
  return zh && zh !== en ? { kind, name: zh, sub: en || null } : { kind, name: zh || en, sub: null };
}

export function removeGroup(list: readonly PendingGroup[], groupId: string): PendingGroup[] {
  return list.filter((g) => g.groupId !== groupId);
}

export function removePhotos<T extends { photoId: number }>(list: readonly T[], ids: ReadonlySet<number>): T[] {
  return list.filter((p) => !ids.has(p.photoId));
}

/** Cursor position after the item at `idx` was removed from a list that now has `len` items; -1 when empty. */
export function nextIndex(len: number, idx: number): number {
  return len === 0 ? -1 : Math.min(idx, len - 1);
}

export type DecisionKey = "enter" | "x" | "r";
export type QueueAction =
  | "acceptGroup"
  | "pickGroup"
  | "excludeGroup"
  | "acceptSelected"
  | "pickSelected"
  | "excludeSelected"
  | "none";

/**
 * What a decision key does. With photos selected in the expanded current group the keys act on
 * the selection (Enter only for a normal group: unmatched/unknown have nothing to accept, so it
 * does nothing rather than touch the whole group); otherwise on the whole group.
 */
export function decisionAction(key: DecisionKey, kind: GroupKind, hasSelection: boolean): QueueAction {
  if (hasSelection) {
    if (key === "enter") return kind === "normal" ? "acceptSelected" : "none";
    return key === "x" ? "excludeSelected" : "pickSelected";
  }
  if (key === "enter") return kind === "normal" ? "acceptGroup" : "pickGroup";
  return key === "x" ? "excludeGroup" : "pickGroup";
}

export interface KeyEvent {
  key: string;
  repeat: boolean;
}

export interface KeyContext {
  /** The queue's pending view is showing (not changed/excluded). */
  pendingView: boolean;
  /** Focus is in a text field. */
  editable: boolean;
  /** The event target is inside the queue or is document.body (not in another dialog/page). */
  targetOk: boolean;
  /** An app dialog covers the page. */
  blocked: boolean;
  /** A popover (e.g. settings) is open: it closes first on Esc. */
  popoverOpen?: boolean;
}

const ONE_SHOT = new Set(["enter", "x", "r", " "]);

/**
 * "handle": the queue acts on the key; "swallow": eat it without acting (key auto-repeat of a
 * one-shot decision key, so holding Enter can never confirm group after group); "pass": not ours.
 */
export function shouldHandleKey(e: KeyEvent, c: KeyContext): "handle" | "swallow" | "pass" {
  if (!c.pendingView || c.editable || !c.targetOk || c.blocked) return "pass";
  if (e.key === "Escape" && c.popoverOpen) return "pass";
  if (e.repeat && ONE_SHOT.has(e.key.toLowerCase())) return "swallow";
  return "handle";
}
