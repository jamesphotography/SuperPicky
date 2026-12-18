import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { listen } from "@tauri-apps/api/event";
import { ingestCards, type CardInfo, type DateLayout, type IngestProgress } from "./api";

export interface IngestPrefs {
  destRoot: string;
  backupEnabled: boolean;
  backupRoot: string;
  dateLayout: DateLayout;
  includePairedJpeg: boolean;
  includeVideoMeta: boolean;
  skipExisting: boolean;
  verifyVideos: boolean;
  metaPresetId: string | null;
}

const KEY = "bv.ingest";

const DEFAULTS: IngestPrefs = {
  destRoot: "",
  backupEnabled: false,
  backupRoot: "",
  dateLayout: "yearDay",
  includePairedJpeg: false,
  includeVideoMeta: false,
  skipExisting: true,
  verifyVideos: false,
  metaPresetId: null,
};

function isDateLayout(v: unknown): v is DateLayout {
  return v === "yearDay" || v === "day" || v === "flat";
}

function load(): IngestPrefs {
  if (typeof localStorage === "undefined") return { ...DEFAULTS };
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    if (!raw || typeof raw !== "object") return { ...DEFAULTS };
    return {
      destRoot: typeof raw.destRoot === "string" ? raw.destRoot : DEFAULTS.destRoot,
      backupEnabled: typeof raw.backupEnabled === "boolean" ? raw.backupEnabled : DEFAULTS.backupEnabled,
      backupRoot: typeof raw.backupRoot === "string" ? raw.backupRoot : DEFAULTS.backupRoot,
      dateLayout: isDateLayout(raw.dateLayout) ? raw.dateLayout : DEFAULTS.dateLayout,
      includePairedJpeg:
        typeof raw.includePairedJpeg === "boolean" ? raw.includePairedJpeg : DEFAULTS.includePairedJpeg,
      includeVideoMeta:
        typeof raw.includeVideoMeta === "boolean" ? raw.includeVideoMeta : DEFAULTS.includeVideoMeta,
      skipExisting: typeof raw.skipExisting === "boolean" ? raw.skipExisting : DEFAULTS.skipExisting,
      verifyVideos: typeof raw.verifyVideos === "boolean" ? raw.verifyVideos : DEFAULTS.verifyVideos,
      metaPresetId: typeof raw.metaPresetId === "string" ? raw.metaPresetId : null,
    };
  } catch {
    return { ...DEFAULTS };
  }
}

let current: IngestPrefs = load();
const listeners = new Set<() => void>();

function save(next: IngestPrefs) {
  current = next;
  if (typeof localStorage !== "undefined") {
    localStorage.setItem(KEY, JSON.stringify(current));
  }
  listeners.forEach((l) => l());
}

export function getIngestPrefs(): IngestPrefs {
  return current;
}

export function updateIngestPrefs(patch: Partial<IngestPrefs>): void {
  save({ ...current, ...patch });
}

export function resetIngestPrefs(): void {
  if (typeof localStorage !== "undefined") {
    localStorage.removeItem(KEY);
  }
  current = { ...DEFAULTS };
  listeners.forEach((l) => l());
}

export function useIngestPrefs(): IngestPrefs {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => current,
  );
}

export function useIngestProgress(): [IngestProgress | null, () => void] {
  const [prog, setProg] = useState<IngestProgress | null>(null);
  useEffect(() => {
    let live = true;
    const un = listen<IngestProgress>("ingest-progress", (ev) => {
      if (live) setProg(ev.payload);
    });
    return () => {
      live = false;
      void un.then((f) => f());
    };
  }, []);
  const clear = useCallback(() => setProg(null), []);
  return [prog, clear];
}

export function useCards(): { cards: CardInfo[]; refresh: () => void } {
  const [cards, setCards] = useState<CardInfo[]>([]);
  const refresh = useCallback(() => {
    void ingestCards()
      .then((list) => setCards(list))
      .catch(() => {});
  }, []);

  useEffect(() => {
    refresh();
    const onFocus = () => refresh();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [refresh]);

  return { cards, refresh };
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(kb < 10 ? 1 : 0)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(mb < 10 ? 1 : 0)} MB`;
  const gb = mb / 1024;
  if (gb < 1024) return `${gb.toFixed(gb < 10 ? 2 : 1)} GB`;
  return `${(gb / 1024).toFixed(2)} TB`;
}
