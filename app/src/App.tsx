import { useCallback, useEffect, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { Grid } from "./Grid";
import { Opened, initialFolder, openFolder, report, thumbStats, ThumbStats } from "./api";
import { autoScroll, FrameSummary, startFpsMeter } from "./perf";

interface OpenTiming {
  listMs: number; // Rust: directory walk
  gridMs?: number; // click → grid painted
  firstScreenMs?: number; // click → every first-screen thumbnail shown
  firstScreenCount?: number;
}

export default function App() {
  const [folder, setFolder] = useState<Opened | null>(null);
  const [recursive, setRecursive] = useState(false);
  const [cellSize, setCellSize] = useState(220);
  const [error, setError] = useState<string | null>(null);
  const [timing, setTiming] = useState<OpenTiming | null>(null);
  const [fps, setFps] = useState<{ fps: number; worst: number } | null>(null);
  const [stats, setStats] = useState<ThumbStats | null>(null);
  const [bench, setBench] = useState<FrameSummary | "running" | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const benchMode = useRef(false);

  // First-screen bookkeeping lives in refs: thumbnails load hundreds of times a second.
  const openStart = useRef(0);
  const firstScreen = useRef<{ count: number; seen: Set<number>; done: boolean }>({
    count: 0,
    seen: new Set(),
    done: true,
  });

  const load = useCallback(async (path: string, rec: boolean) => {
    setError(null);
    setBench(null);
    openStart.current = performance.now();
    firstScreen.current = { count: 0, seen: new Set(), done: false };
    try {
      const opened = await openFolder(path, rec);
      setFolder(opened);
      setTiming({ listMs: opened.listMs });
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          const gridMs = performance.now() - openStart.current;
          setTiming((t) => (t ? { ...t, gridMs } : t));
        }),
      );
    } catch (e) {
      setError(String(e));
    }
  }, []);

  const onFirstScreen = useCallback((count: number) => {
    firstScreen.current.count = count;
    setTiming((t) => (t ? { ...t, firstScreenCount: count } : t));
  }, []);

  const onThumbLoaded = useCallback((idx: number) => {
    const fs = firstScreen.current;
    if (fs.done || (fs.count > 0 && idx >= fs.count)) return;
    fs.seen.add(idx);
    if (fs.count > 0 && fs.seen.size >= fs.count) {
      fs.done = true;
      const ms = performance.now() - openStart.current;
      setTiming((t) => (t ? { ...t, firstScreenMs: ms } : t));
    }
  }, []);

  useEffect(() => {
    void initialFolder().then((init) => {
      if (init) {
        benchMode.current = init.bench;
        setRecursive(init.recursive);
        void load(init.path, init.recursive);
      }
    });
  }, [load]);

  useEffect(() => startFpsMeter((f, worst) => setFps({ fps: f, worst })), []);

  useEffect(() => {
    const id = window.setInterval(() => void thumbStats().then(setStats), 500);
    return () => window.clearInterval(id);
  }, []);

  // BV_BENCH=1: once the first screen is filled, run the scroll test and
  // print everything to the terminal.
  const ranBench = useRef(false);
  useEffect(() => {
    if (!benchMode.current || ranBench.current || !folder || timing?.firstScreenMs === undefined) return;
    ranBench.current = true;
    const t = timing;
    void (async () => {
      await report(
        `open ${folder.root} (${folder.entries.length} files): list ${t.listMs.toFixed(1)} ms, grid ${t.gridMs?.toFixed(0)} ms, ` +
          `first screen (${t.firstScreenCount}) ${t.firstScreenMs?.toFixed(0)} ms`,
      );
      await new Promise((r) => setTimeout(r, 500));
      const el = scrollRef.current!;
      for (const speed of [3000, 12000]) {
        const b = await autoScroll(el, speed);
        const s = await thumbStats();
        await report(
          `scroll ${speed} px/s: ${b.fps.toFixed(1)} fps over ${b.seconds.toFixed(1)} s, p50 ${b.p50.toFixed(1)} / ` +
            `p95 ${b.p95.toFixed(1)} / p99 ${b.p99.toFixed(1)} / max ${b.max.toFixed(1)} ms, janky ${b.janky}/${b.frames}; ` +
            `thumbs ${s.generated} (${(s.genMsTotal / Math.max(1, s.generated)).toFixed(1)} ms avg), ` +
            `cancelled ${s.cancelled}, failed ${s.failed}, hits ${s.cacheHits}, ${s.cacheMb.toFixed(0)} MB`,
        );
      }
      await report("bench done");
    })();
  }, [folder, timing]);

  const pick = async () => {
    const dir = await open({ directory: true, multiple: false });
    if (typeof dir === "string") void load(dir, recursive);
  };

  const runBench = async () => {
    const el = scrollRef.current;
    if (!el) return;
    setBench("running");
    setBench(await autoScroll(el, 3000));
  };

  return (
    <div className="app">
      <header className="toolbar">
        <button onClick={pick}>Open folder…</button>
        <label>
          <input type="checkbox" checked={recursive} onChange={(e) => setRecursive(e.target.checked)} />
          subfolders
        </label>
        {folder && (
          <button onClick={() => void load(folder.root, recursive)} title="Re-open (memory cache is cleared)">
            Reload
          </button>
        )}
        <label>
          size
          <input
            type="range"
            min={100}
            max={480}
            step={10}
            value={cellSize}
            onChange={(e) => setCellSize(Number(e.target.value))}
          />
        </label>
        <button onClick={runBench} disabled={!folder || bench === "running"}>
          Scroll test
        </button>
        <span className="path">{folder ? `${folder.root} · ${folder.entries.length} files` : ""}</span>
      </header>

      <div className="hud">
        {timing && (
          <span>
            list {timing.listMs.toFixed(0)} ms · grid {timing.gridMs?.toFixed(0) ?? "…"} ms · first screen (
            {timing.firstScreenCount ?? "?"}) {timing.firstScreenMs?.toFixed(0) ?? "…"} ms
          </span>
        )}
        {fps && (
          <span>
            {fps.fps.toFixed(0)} fps · worst {fps.worst.toFixed(1)} ms
          </span>
        )}
        {stats && (
          <span>
            thumbs {stats.generated} ({stats.generated ? (stats.genMsTotal / stats.generated).toFixed(1) : "–"}{" "}
            ms avg, {stats.workers} workers) · hits {stats.cacheHits} · cancelled {stats.cancelled} · failed{" "}
            {stats.failed} · queued {stats.queued} · {stats.cacheMb.toFixed(0)} MB
          </span>
        )}
        {bench === "running" && <span>scroll test running…</span>}
        {bench && bench !== "running" && (
          <span className="bench">
            scroll test: {bench.fps.toFixed(1)} fps over {bench.seconds.toFixed(1)} s · p50{" "}
            {bench.p50.toFixed(1)} / p95 {bench.p95.toFixed(1)} / p99 {bench.p99.toFixed(1)} / max{" "}
            {bench.max.toFixed(1)} ms · janky {bench.janky}/{bench.frames}
          </span>
        )}
        {error && <span className="error">{error}</span>}
      </div>

      <div className="scroller" ref={scrollRef}>
        {folder && (
          <Grid
            generation={folder.generation}
            entries={folder.entries}
            cellSize={cellSize}
            scrollRef={scrollRef}
            onThumbLoaded={onThumbLoaded}
            onFirstScreen={onFirstScreen}
          />
        )}
        {!folder && <div className="empty">Open a folder of RAW files to start.</div>}
      </div>
    </div>
  );
}
