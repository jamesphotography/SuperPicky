/** Frame timing helpers for the M0 scroll test. */

export interface FrameSummary {
  frames: number;
  seconds: number;
  fps: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
  /** Frames where at least one vsync was missed (delta > 1.5 × median). */
  janky: number;
}

export function summarize(deltas: number[]): FrameSummary {
  const total = deltas.reduce((a, b) => a + b, 0);
  const sorted = [...deltas].sort((a, b) => a - b);
  const q = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] ?? 0;
  const median = q(0.5);
  return {
    frames: deltas.length,
    seconds: total / 1000,
    fps: deltas.length / (total / 1000 || 1),
    p50: median,
    p95: q(0.95),
    p99: q(0.99),
    max: sorted[sorted.length - 1] ?? 0,
    janky: deltas.filter((d) => d > median * 1.5).length,
  };
}

/** Rolling fps over the last second, updated through `onUpdate` twice a second. */
export function startFpsMeter(onUpdate: (fps: number, worstMs: number) => void): () => void {
  const stamps: number[] = [];
  let raf = 0;
  let lastReport = 0;
  const tick = (t: number) => {
    stamps.push(t);
    while (stamps.length && stamps[0] < t - 1000) stamps.shift();
    if (t - lastReport > 500 && stamps.length > 1) {
      lastReport = t;
      let worst = 0;
      for (let i = 1; i < stamps.length; i++) worst = Math.max(worst, stamps[i] - stamps[i - 1]);
      onUpdate(((stamps.length - 1) * 1000) / (stamps[stamps.length - 1] - stamps[0]), worst);
    }
    raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);
  return () => cancelAnimationFrame(raf);
}

/**
 * Scrolls `el` from top to bottom at `pxPerSec` on every animation frame and
 * resolves with the frame-time summary. Thumbnails load while it runs, so this
 * measures the real "fling through a cold folder" case.
 */
export function autoScroll(el: HTMLElement, pxPerSec: number, maxSeconds = 20): Promise<FrameSummary> {
  return new Promise((resolve) => {
    el.scrollTop = 0;
    const deltas: number[] = [];
    let last = 0;
    let start = 0;
    let pos = 0;
    const tick = (t: number) => {
      if (last) {
        const dt = t - last;
        deltas.push(dt);
        pos += (pxPerSec * dt) / 1000;
        el.scrollTop = pos;
      } else {
        start = t;
      }
      last = t;
      const atEnd = el.scrollTop + el.clientHeight >= el.scrollHeight - 1;
      if (atEnd || t - start > maxSeconds * 1000) resolve(summarize(deltas));
      else requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}
