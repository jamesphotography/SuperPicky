/**
 * Rating write-back to SuperPicky. In a folder SuperPicky culled, a star change
 * is also sent to SuperPicky (`--cli set-rating`), which keeps report.db, the
 * caption and the rating folders in step (it may move the photo).
 *
 * Changes are collected for a short pause (quick culling sends one call, not
 * one per key), the last rating of each file wins, and calls run one at a time.
 * Before each run, Birdsville's own XMP writes are flushed, so a sidecar that
 * SuperPicky moves already holds the new rating.
 */

export interface WritebackItem {
  file: string;
  ok: boolean;
  moved: boolean;
  path: string | null;
  error: string | null;
}

export interface WritebackOutcome {
  status: "ok" | "partial" | "failed" | "unsupported";
  items: WritebackItem[];
  moved: number;
  failed: number;
  unmanaged: string[];
  detail: string | null;
}

/** A species to write; any name may be empty, not all (SuperPicky fills in the rest). */
export interface SpeciesName {
  cn: string;
  en: string;
  latin: string;
}

export interface SpeciesCandidate extends SpeciesName {
  confidence: number | null;
}

export interface ReidPhoto {
  path: string | null;
  file: string;
  ok: boolean;
  error: string | null;
  currentCn: string;
  currentEn: string;
  candidates: SpeciesCandidate[];
}

export interface ReidOutcome {
  status: "ok" | "partial" | "failed" | "unsupported";
  photos: ReidPhoto[];
  unmanaged: string[];
  detail: string | null;
}

/** Species name in the UI language; falls back to whichever name exists. */
export function speciesLabel(lang: string, cn: string, en: string, zhTw?: string | null): string {
  if (lang === "en") return en || cn;
  if (lang === "zh-TW") return zhTw || cn || en;
  return cn || en;
}

/** What one flushed batch did, across all its ratings. */
export interface WritebackReport {
  /** Files sent (managed by SuperPicky). */
  sent: number;
  moved: number;
  failed: WritebackItem[];
  /** Set when SuperPicky is missing or too old (nothing was written back). */
  unsupported: string | null;
  /** Set when a call failed outright (did not start, timed out). */
  error: string | null;
}

export interface WritebackOptions {
  /** Pause after the last change before sending. */
  delayMs: number;
  /** Waits for Birdsville's own pending XMP writes. */
  beforeRun: () => Promise<void>;
  /** Sends one rating for some files. */
  run: (paths: string[], rating: number) => Promise<WritebackOutcome>;
  /** Called after each batch (not called for an empty one). */
  onReport: (report: WritebackReport) => void;
}

export interface RatingWriteback {
  /** Queues `rating` for the file at absolute `path`. */
  enqueue(path: string, rating: number): void;
  /** Sends what is queued now; resolves when every queued batch is done. */
  flush(): Promise<void>;
  /** Drops queued changes and stops the timer (folder closed). */
  dispose(): void;
}

export function createRatingWriteback(opts: WritebackOptions): RatingWriteback {
  let pending = new Map<string, number>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let chain: Promise<void> = Promise.resolve();

  const runBatch = async (batch: Map<string, number>) => {
    if (batch.size === 0) return;
    const byRating = new Map<number, string[]>();
    for (const [path, rating] of batch) {
      const list = byRating.get(rating);
      if (list) list.push(path);
      else byRating.set(rating, [path]);
    }
    const report: WritebackReport = { sent: 0, moved: 0, failed: [], unsupported: null, error: null };
    try {
      await opts.beforeRun();
    } catch {
      // A failed XMP write is reported by the marks store; SuperPicky still gets the rating.
    }
    for (const [rating, paths] of byRating) {
      try {
        const out = await opts.run(paths, rating);
        if (out.status === "unsupported") {
          report.unsupported = out.detail ?? "unsupported";
          break;
        }
        report.sent += paths.length - out.unmanaged.length;
        report.moved += out.moved;
        report.failed.push(...out.items.filter((i) => !i.ok));
        if (out.status === "failed" && out.items.length === 0) report.error = out.detail ?? "failed";
      } catch (e) {
        report.error = String(e);
      }
    }
    if (report.sent > 0 || report.unsupported || report.error || report.failed.length > 0) opts.onReport(report);
  };

  const fire = () => {
    timer = null;
    const batch = pending;
    pending = new Map();
    chain = chain.then(() => runBatch(batch));
    return chain;
  };

  return {
    enqueue(path, rating) {
      pending.set(path, rating);
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(fire, opts.delayMs);
    },
    flush() {
      if (timer !== null) clearTimeout(timer);
      return fire();
    },
    dispose() {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      pending = new Map();
    },
  };
}
