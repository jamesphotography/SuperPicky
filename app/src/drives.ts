import { useSyncExternalStore } from "react";
import { listen } from "@tauri-apps/api/event";
import type { DriveEvent } from "./api";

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
        localStorage.setItem(KEY, JSON.stringify(saved));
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

export function useDrive(root: string): DriveState {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => stateOf(root),
  );
}
