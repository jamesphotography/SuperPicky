/** One line of the SuperPicky run log shown in the culling dialog. */
export interface SpLogLine {
  level: "info" | "success" | "warning" | "error";
  message: string;
}

/** Lines kept in memory; older lines scroll away (the engine keeps the full log file). */
export const SP_LOG_MAX = 300;

/** Appends `line`, keeping only the newest `max` lines. Returns a new array. */
export function appendLog(lines: readonly SpLogLine[], line: SpLogLine, max: number = SP_LOG_MAX): SpLogLine[] {
  const next = lines.length >= max ? lines.slice(lines.length - max + 1) : lines.slice();
  next.push(line);
  return next;
}

/** Normalizes the engine's log level (`info` / `success`; anything else counts as info). */
export function logLevel(level: string): SpLogLine["level"] {
  return level === "success" ? "success" : "info";
}

/** Seconds → "m:ss" or "h:mm:ss". */
export function formatElapsed(totalSec: number): string {
  const s = Math.max(0, Math.round(totalSec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}

interface RunLogView {
  dir: string;
  running: boolean;
  log: SpLogLine[];
  queue?: { items: { dir: string }[] };
}

/** Whether the run (or any folder of its queue) is about `dir`. */
export function runCovers(run: Pick<RunLogView, "dir" | "queue"> | null, dir: string): boolean {
  if (!run) return false;
  return run.dir === dir || Boolean(run.queue?.items.some((i) => i.dir === dir));
}

/**
 * What the console shows for `shownDir`: the live log while running and for folders of the
 * last run, else the log saved in that folder by an earlier cull (`saved`).
 */
export function consoleLines(
  run: RunLogView | null,
  shownDir: string | null,
  saved: { dir: string; lines: SpLogLine[] } | null,
): SpLogLine[] {
  const live = run?.log ?? [];
  if (run?.running || !shownDir || (live.length > 0 && runCovers(run, shownDir))) return live;
  return saved?.dir === shownDir && saved.lines.length > 0 ? saved.lines : live;
}
