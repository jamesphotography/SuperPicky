import { useEffect, useState } from "react";
import { thumbStats, type ThumbStats } from "./api";
import { startFpsMeter, type FrameSummary } from "./perf";

export interface OpenTiming {
  listMs: number; // Rust: directory walk
  gridMs?: number; // click → grid painted
  firstScreenMs?: number; // click → every first-screen thumbnail shown
  firstScreenCount?: number;
}

/** Developer overlay: open timings, live fps, thumbnail pipeline stats. */
export function DevHud({ timing, bench }: { timing: OpenTiming | null; bench: FrameSummary | "running" | null }) {
  const [fps, setFps] = useState<{ fps: number; worst: number } | null>(null);
  const [stats, setStats] = useState<ThumbStats | null>(null);

  useEffect(() => startFpsMeter((f, worst) => setFps({ fps: f, worst })), []);
  useEffect(() => {
    const id = window.setInterval(() => void thumbStats().then(setStats), 500);
    return () => window.clearInterval(id);
  }, []);

  const ms = (v?: number) => (v === undefined ? "…" : `${v.toFixed(0)} ms`);
  return (
    <div className="tabular pointer-events-none absolute right-3 bottom-3 flex flex-col gap-0.5 rounded-md bg-black/70 px-2.5 py-1.5 font-mono text-2xs leading-4 text-pick backdrop-blur-sm">
      {timing && (
        <span>
          list {ms(timing.listMs)} · grid {ms(timing.gridMs)} · first screen ({timing.firstScreenCount ?? "?"}){" "}
          {ms(timing.firstScreenMs)}
        </span>
      )}
      {fps && (
        <span>
          {fps.fps.toFixed(0)} fps · worst {fps.worst.toFixed(1)} ms
        </span>
      )}
      {stats && (
        <span>
          thumbs {stats.generated} ({stats.generated ? (stats.genMsTotal / stats.generated).toFixed(1) : "–"} ms,{" "}
          {stats.workers}w) · hits {stats.cacheHits} · disk {stats.diskHits} · cancel {stats.cancelled} · fail {stats.failed} · queue{" "}
          {stats.queued} · {stats.cacheMb.toFixed(0)} MB
        </span>
      )}
      {bench === "running" && <span className="text-star">scroll test…</span>}
      {bench && bench !== "running" && (
        <span className="text-star">
          scroll {bench.fps.toFixed(1)} fps · p95 {bench.p95.toFixed(1)} · p99 {bench.p99.toFixed(1)} · max{" "}
          {bench.max.toFixed(1)} ms · janky {bench.janky}/{bench.frames}
        </span>
      )}
    </div>
  );
}
