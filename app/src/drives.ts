import { useSyncExternalStore } from "react";
import { listen } from "@tauri-apps/api/event";
import type { DriveEvent, FolderKind, FolderNode } from "./api";

/** Drive read speeds for the folder tree. Last results persist in localStorage. */

export type Tier = "red" | "orange" | "yellow" | "green" | "blue";

export interface DriveSpeed {
  /** Decimal MB/s. */
  mbps: number;
  latencyMs: number;
  smallSample: boolean;
  medium: "solid" | "rotational" | "network" | null;
  /** ms since the epoch. */
  testedAt: number;
}

export interface DriveState {
  last: DriveSpeed | null;
  /** Measured during this launch. */
  fresh: boolean;
  testing: boolean;
  noFile: boolean;
}

/** <50 red, <200 orange, <500 yellow, <1000 green, else blue. */
export function tier(mbps: number): Tier {
  if (mbps < 50) return "red";
  if (mbps < 200) return "orange";
  if (mbps < 500) return "yellow";
  if (mbps < 1000) return "green";
  return "blue";
}

/** 112 → "112 MB/s"; 1834 → "1.8 GB/s"; 6.4 → "6.4 MB/s". */
export function formatSpeed(mbps: number): string {
  if (mbps >= 1000) return `${(mbps / 1000).toFixed(1)} GB/s`;
  if (mbps < 10) return `${mbps.toFixed(1)} MB/s`;
  return `${Math.round(mbps)} MB/s`;
}

const KEY = "bv.drives";

function load(): Record<string, DriveSpeed> {
  if (typeof localStorage === "undefined") return {};
  try {
    const v: unknown = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, DriveSpeed>) : {};
  } catch {
    return {};
  }
}

const EMPTY: DriveState = { last: null, fresh: false, testing: false, noFile: false };
let saved = load();
const states = new Map<string, DriveState>();
const listeners = new Set<() => void>();

function stateOf(root: string): DriveState {
  let s = states.get(root);
  if (!s) {
    const last = saved[root];
    s = last && typeof last.mbps === "number" ? { ...EMPTY, last } : EMPTY;
    states.set(root, s);
  }
  return s;
}

function update(root: string, patch: Partial<DriveState>) {
  states.set(root, { ...stateOf(root), ...patch });
  listeners.forEach((l) => l());
}

let started = false;

/** Subscribes to the backend's results. Safe to call more than once. */
export function initDrives() {
  if (started) return;
  started = true;
  void listen<DriveEvent>("drive-speed", ({ payload: e }) => {
    switch (e.state) {
      case "testing":
        update(e.root, { testing: true });
        break;
      case "done": {
        if (!e.sample) break;
        const last: DriveSpeed = {
          mbps: e.sample.mbps,
          latencyMs: e.sample.latencyMs,
          smallSample: e.sample.smallSample,
          medium: e.medium,
          testedAt: e.testedAt,
        };
        saved = { ...saved, [e.root]: last };
        if (typeof localStorage !== "undefined") localStorage.setItem(KEY, JSON.stringify(saved));
        update(e.root, { last, fresh: true, testing: false, noFile: false });
        break;
      }
      case "noFile":
        update(e.root, { testing: false, noFile: true });
        break;
      case "failed":
        update(e.root, { testing: false });
        break;
    }
  });
}

/** Current state outside React (e.g. to pick how to list a folder). */
export const getDrive = (root: string): DriveState => stateOf(root);

/** Called when any drive's speed state or the list of drive roots changes. */
export function subscribeDrives(l: () => void): () => void {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

export function useDrive(root: string): DriveState {
  return useSyncExternalStore(subscribeDrives, () => stateOf(root));
}

/** Thresholds (MB/s): tree listing switches to name-only below 500; staging activates below 100. */
export const LIST_SLOW_MBPS = 500;
export const STAGING_MBPS = 100;

const DRIVE_KINDS: ReadonlySet<FolderKind> = new Set(["system", "volume", "network"]);
const isDrive = (n: FolderNode) => !!n.kind && DRIVE_KINDS.has(n.kind);

let knownRoots: FolderNode[] = [];

export function registerRoots(roots: FolderNode[]): void {
  knownRoots = roots;
  listeners.forEach((l) => l());
}

/** True when `path` is `dir` itself or lies inside it. */
export function within(path: string, dir: string): boolean {
  if (path === dir) return true;
  const d = dir.endsWith("/") || dir.endsWith("\\") ? dir : dir + (dir.includes("\\") ? "\\" : "/");
  return path.startsWith(d);
}

/** The drive `path` lies on: the longest drive root containing it. */
export function driveRootOf(path: string, roots: FolderNode[] = knownRoots): FolderNode | undefined {
  return roots
    .filter((r) => isDrive(r) && within(path, r.path))
    .sort((a, b) => b.path.length - a.path.length)[0];
}

/** Grid thumbnails use the disk cache unless the drive measured at least `LIST_SLOW_MBPS`. */
export const diskCacheForSpeed = (mbps: number | undefined): boolean => mbps === undefined || mbps < LIST_SLOW_MBPS;

/**
 * Disk cache choice for a folder: by its drive's last measured speed; unmeasured → cache,
 * except the system disk.
 * Before the drive roots are known (a folder opened at launch) → no cache, so nothing is
 * written for a fast drive; `useThumbDiskCache` turns it on once the roots arrive.
 */
export function thumbDiskCacheFor(path: string): boolean {
  const root = driveRootOf(path);
  if (!root) return false;
  const mbps = getDrive(root.path).last?.mbps;
  // Not measured yet: the internal disk is fast; network shares and external drives may not be.
  return mbps === undefined ? root.kind !== "system" : diskCacheForSpeed(mbps);
}

/**
 * Read EXIF capture times for the whole folder right now: only on a drive known to
 * be fast. Before the drive list arrives the folder may be on the NAS, so wait.
 */
export function captureReadNow(path: string): boolean {
  return !!driveRootOf(path) && !thumbDiskCacheFor(path);
}

export type FolderSpeed = "fast" | "slow" | null;

/** Fast = no disk cache needed; slow = cached; null = drive not known yet. */
export function folderSpeed(path: string): FolderSpeed {
  if (!driveRootOf(path)) return null;
  return thumbDiskCacheFor(path) ? "slow" : "fast";
}

/** `folderSpeed(path)`, re-rendering when drive roots or speeds arrive. */
export function useFolderSpeed(path: string | null): FolderSpeed {
  return useSyncExternalStore(subscribeDrives, () => (path === null ? null : folderSpeed(path)));
}

/** `thumbDiskCacheFor(path)`, re-rendering when drive roots or speeds arrive. */
export function useThumbDiskCache(path: string | null): boolean {
  return useSyncExternalStore(subscribeDrives, () => (path === null ? true : thumbDiskCacheFor(path)));
}

/** Network shares (until measured otherwise) and drives measured below `mbps`. */
export function isSlow(root: FolderNode | undefined, mbps: number): boolean {
  if (!root) return false;
  const speed = getDrive(root.path).last?.mbps;
  return speed !== undefined ? speed < mbps : root.kind === "network";
}
