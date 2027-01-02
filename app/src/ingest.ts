import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { listen } from "@tauri-apps/api/event";
import { ingestCards, type CardInfo, type DateLayout, type IngestProgress, type IngestReport, type ScannedFile } from "./api";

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
  /** 导入后自动选鸟（摄影版不用）/ Cull after importing; unused in the viewer edition. */
  autoCull: boolean;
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
  autoCull: false,
};

/**
 * 目录格式的下拉项，也用来核对保存过的设置；`label` 是路径示意，不分目录的文字由界面翻译。
 * The date folder choices, also what a saved preference is checked against.
 * `label` shows the path; "flat" is named by the UI's translation.
 */
export const DATE_LAYOUTS: readonly { id: DateLayout; label: string }[] = [
  { id: "yearDay", label: "YYYY / YYYY-MM-DD" },
  { id: "yearMonthDay", label: "YYYY / MM / YYYY-MM-DD" },
  { id: "yearMonthDd", label: "YYYY / MM / DD" },
  { id: "day", label: "YYYY-MM-DD" },
  { id: "flat", label: "" },
];

function isDateLayout(v: unknown): v is DateLayout {
  return DATE_LAYOUTS.some((l) => l.id === v);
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
      autoCull: typeof raw.autoCull === "boolean" ? raw.autoCull : DEFAULTS.autoCull,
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

/** `refresh` 返回刚检测到的卡，失败时为 null / `refresh` resolves to the cards just found, null on failure. */
export function useCards(): { cards: CardInfo[]; refresh: () => Promise<CardInfo[] | null> } {
  const [cards, setCards] = useState<CardInfo[]>([]);
  const refresh = useCallback(() => {
    return ingestCards()
      .then((list) => {
        setCards(list);
        return list;
      })
      .catch(() => null);
  }, []);

  useEffect(() => {
    void refresh();
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [refresh]);

  return { cards, refresh };
}

/**
 * 导入后「打开目标文件夹」打开哪里：照片进了哪个日期文件夹就开哪个，有几天时开最近一天；
 * 没有新照片时开目标根目录。日期文件夹按年月日命名，按名称排序就是按日期。
 *
 * What "Open Destination" opens after an import: the day folder the photos went into, the latest
 * of several; the destination itself when no photo was copied. Day folders sort by date by name.
 *
 * @param r - 导入报告 / The import report.
 * @returns 要打开的文件夹 / The folder to open.
 */
export function folderToOpen(r: Pick<IngestReport, "destRoot" | "photoDirs">): string {
  return [...r.photoDirs].sort().pop() ?? r.destRoot;
}

export type IngestOutcome = "safe" | "cancelled" | "failed" | "unsupported" | "excluded" | "unverified" | "skippedUnverified" | "completed";

/**
 * 导入结论：只有后端确认全部校验通过才算「可以格式化」，其余按严重程度给出原因。
 * Import outcome: "safe" only when the backend verified everything; otherwise the most important reason.
 */
export function ingestOutcome(
  r: Pick<
    IngestReport,
    | "verifiedSafeToFormat"
    | "cancelled"
    | "failed"
    | "unsupported"
    | "excluded"
    | "unverifiedFiles"
    | "skippedUnverified"
  >,
): IngestOutcome {
  if (r.verifiedSafeToFormat) return "safe";
  if (r.cancelled) return "cancelled";
  if (r.failed.length > 0) return "failed";
  if (r.unsupported > 0) return "unsupported";
  if (r.excluded > 0) return "excluded";
  if (r.unverifiedFiles > 0) return "unverified";
  if (r.skippedUnverified > 0) return "skippedUnverified";
  return "completed";
}

export type EraseLoss = "failed" | "unsupported" | "excluded" | "unselected" | "paired" | "discarded" | "unverified" | "skipped";

/**
 * 清空存储卡前要提醒的文件：没有副本，或副本没有核对过。
 * What emptying the card may lose: files without a copy, or whose copy was not checked.
 */
export function eraseLosses(
  r: Pick<
    IngestReport,
    | "failed"
    | "unsupported"
    | "excluded"
    | "unselected"
    | "excludedPaired"
    | "discarded"
    | "unverifiedFiles"
    | "skippedUnverified"
  >,
): { kind: EraseLoss; count: number }[] {
  const all: { kind: EraseLoss; count: number }[] = [
    { kind: "failed", count: r.failed.length },
    { kind: "unsupported", count: r.unsupported },
    { kind: "excluded", count: r.excluded },
    { kind: "unselected", count: r.unselected },
    { kind: "paired", count: r.excludedPaired },
    { kind: "discarded", count: r.discarded },
    { kind: "unverified", count: r.unverifiedFiles },
    { kind: "skipped", count: r.skippedUnverified },
  ];
  return all.filter((l) => l.count > 0);
}

/** 收起的导入结果：来源，以及当时插着的卡 / An import result put aside: its sources, and the cards mounted then. */
export interface ParkedImport {
  sources: string[];
  cards: string[];
}

/**
 * 再次打开导入时怎么办：`check` 回到结果并重新核对是不是同一张卡；`keep` 卡已拔掉，直接显示；`new` 新的导入。
 * Opening the import window again: go back to the result and `check` it is the same card, `keep` it as is
 * (the card is gone), or start a `new` import. `requested` is empty when no particular card was clicked.
 */
export function returnToImport(
  parked: ParkedImport | null,
  mounted: string[],
  requested: string[],
): "check" | "keep" | "new" {
  if (!parked) return "new";
  if (requested.some((p) => !parked.sources.includes(p))) return "new";
  if (mounted.some((p) => !parked.cards.includes(p))) return "new";
  const used = parked.sources.filter((p) => parked.cards.includes(p));
  const left = used.filter((p) => mounted.includes(p));
  if (left.length < used.length) return left.length === 0 ? "keep" : "new";
  return parked.sources.length === 0 ? "keep" : "check";
}

/**
 * 两次扫描是不是同一批文件。相机卡常常同名，所以不能只看卡名和路径。
 * Whether two scans found the same files. Cards often share a name, so the path alone proves nothing.
 */
export function sameCardFiles(
  a: Pick<ScannedFile, "path" | "size" | "mtimeMs">[],
  b: Pick<ScannedFile, "path" | "size" | "mtimeMs">[],
): boolean {
  if (a.length !== b.length) return false;
  const key = (f: Pick<ScannedFile, "path" | "size" | "mtimeMs">) => `${f.size}:${f.mtimeMs}:${f.path}`;
  const known = new Set(a.map(key));
  return b.every((f) => known.has(key(f)));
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
