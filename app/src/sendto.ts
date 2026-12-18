import { useEffect, useSyncExternalStore } from "react";
import { listen } from "@tauri-apps/api/event";
import {
  batchesList,
  defaultStagingDir,
  editorDefaults,
  sendToEditor,
  type BatchInfo,
  type Editor,
  type Entry,
  type SendProgress,
} from "./api";
import { driveRootOf, isSlow, STAGING_MBPS } from "./drives";
import { getSettings, updateSettings, type Settings } from "./settings";

/** Decides whether a batch of photo paths should go through the local staging area. */
export function needsStaging(paths: string[], mode: Settings["stagingMode"]): boolean {
  if (mode === "always") return true;
  if (mode === "never") return false;
  return paths.some((p) => isSlow(driveRootOf(p), STAGING_MBPS));
}

/** `"2026-12-07 1530 鸻鹬"` */
export function batchLabel(now: Date, root: string): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const time = `${pad(now.getHours())}${pad(now.getMinutes())}`;
  const trimmed = root.replace(/[\\/]+$/, "");
  const name = trimmed.split(/[\\/]/).pop() || "folder";
  return `${date} ${time} ${name}`;
}

let cachedDefaultStaging: string | null = null;
export async function resolveStagingDir(): Promise<string> {
  const custom = getSettings().stagingDir;
  if (custom) return custom;
  if (!cachedDefaultStaging) {
    cachedDefaultStaging = await defaultStagingDir();
  }
  return cachedDefaultStaging;
}

let editorsInitPromise: Promise<void> | null = null;
export function initEditors(): Promise<void> {
  if (getSettings().editors !== null) return Promise.resolve();
  if (!editorsInitPromise) {
    editorsInitPromise = editorDefaults()
      .then((list) => {
        if (getSettings().editors === null) {
          updateSettings({ editors: list });
        }
      })
      .catch(() => {
        if (getSettings().editors === null) updateSettings({ editors: [] });
      });
  }
  return editorsInitPromise;
}

// --- Send progress store ---
let progressState: SendProgress | null = null;
const progressListeners = new Set<() => void>();
let progressSubStarted = false;

function setProgress(next: SendProgress | null) {
  progressState = next;
  progressListeners.forEach((l) => l());
}

function ensureProgressListener() {
  if (progressSubStarted) return;
  progressSubStarted = true;
  void listen<SendProgress>("send-progress", ({ payload }) => {
    setProgress(payload);
  });
}

export function useSendProgress(): SendProgress | null {
  return useSyncExternalStore(
    (l) => {
      progressListeners.add(l);
      return () => progressListeners.delete(l);
    },
    () => progressState,
  );
}

// --- Batches store ---
let batchesState: BatchInfo[] = [];
const batchesListeners = new Set<() => void>();

function setBatches(next: BatchInfo[]) {
  batchesState = next;
  batchesListeners.forEach((l) => l());
}

export async function refreshBatches(): Promise<void> {
  try {
    const dir = await resolveStagingDir();
    const list = await batchesList(dir);
    setBatches(list);
  } catch {
    // Ignore transient read errors; keep last known list.
  }
}

export function useBatches(): { batches: BatchInfo[]; refresh: () => void } {
  const batches = useSyncExternalStore(
    (l) => {
      batchesListeners.add(l);
      return () => batchesListeners.delete(l);
    },
    () => batchesState,
  );
  useEffect(() => {
    void refreshBatches();
    const onFocus = () => void refreshBatches();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, []);
  return { batches, refresh: () => void refreshBatches() };
}

function joinPath(root: string, rel: string): string {
  const sep = root.includes("\\") ? "\\" : "/";
  const base = root.endsWith("/") || root.endsWith("\\") ? root.slice(0, -1) : root;
  return `${base}${sep}${rel}`;
}

/** Filters out videos so "Send to Editor" only sends still photos. */
export function filterSendableIndices(
  indices: readonly number[],
  entries: readonly Pick<Entry, "isVideo">[],
): number[] {
  return indices.filter((i) => {
    const e = entries[i];
    return !!e && !e.isVideo;
  });
}

/** Sends selected photos to `editor`. Returns the staging batch path if staged, or `null` if opened directly. */
export async function sendTo(
  editor: Editor,
  generation: number,
  indices: number[],
  root: string,
  entries: Entry[],
): Promise<string | null> {
  const sendable = filterSendableIndices(indices, entries);
  if (sendable.length === 0) return null;
  ensureProgressListener();
  const paths = sendable.map((i) => entries[i]).filter(Boolean).map((e) => joinPath(root, e.rel));
  const staged = needsStaging(paths, getSettings().stagingMode);
  const workspace = staged ? await resolveStagingDir() : "";
  const label = staged ? batchLabel(new Date(), root) : "";

  if (staged) setProgress({ done: 0, total: 0 });
  try {
    const batchPath = await sendToEditor({
      generation,
      indices: sendable,
      root,
      app: editor.path,
      editor: editor.name,
      staged,
      workspace,
      label,
    });
    if (batchPath) {
      void refreshBatches();
    }
    return batchPath;
  } finally {
    setProgress(null);
  }
}

export function formatBytes(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${bytes} B`;
}
