import { describe, expect, it } from "vitest";
import {
  superpickyBurstStacks,
  buildStackedTiles,
  stackDisplayOrder,
  burstControlMode,
  burstForKey,
  burstGapThresholdMs,
  countBurstControlItems,
  detectBurstStacks,
  pickStackCompareIndices,
  type BurstEntry,
  type BurstMark,
  type BurstStack,
} from "./burstStack";
import { parseTaken } from "./sortOrder";

describe("parseTaken subsecond support", () => {
  it("parses whole seconds and 1..6 digit subseconds into ms", () => {
    const base = parseTaken("2026:03:15 08:10:00");
    expect(base).not.toBeNull();
    expect(parseTaken("2026:03:15 08:10:00.5")).toBe(base! + 500);
    expect(parseTaken("2026:03:15 08:10:00.05")).toBe(base! + 50);
    expect(parseTaken("2026:03:15 08:10:00.034")).toBe(base! + 34);
    expect(parseTaken("2026:03:15 08:10:00.123999")).toBe(base! + 123);
  });
});

describe("detectBurstStacks", () => {
  it("leaves finished pictures out: they share a frame's time but are not frames", () => {
    const entries = ["A.NEF", "B.NEF", "B.tif", "B.png"].map((rel) => ({ rel, kind: "image" }));
    const taken = entries.map(() => "2026:03:15 08:10:00.000");
    const visible = [0, 1, 2, 3];
    expect(detectBurstStacks(visible, entries, taken, () => undefined, { fps: 10, minCount: 3 })).toEqual([]);
    expect(detectBurstStacks(visible, entries, taken, () => undefined, { fps: 10, minCount: 2 })[0].members).toEqual([0, 1]);
  });

  it("groups a 30fps burst (33-35ms gaps) and separates distinct bursts", () => {
    const entries: BurstEntry[] = [
      { rel: "DSC_0001.NEF", kind: "image" },
      { rel: "DSC_0002.NEF", kind: "image" },
      { rel: "DSC_0003.NEF", kind: "image" },
      { rel: "DSC_0004.NEF", kind: "image" },
      { rel: "DSC_0005.NEF", kind: "image" }, // 500ms later, standalone
    ];
    const taken = [
      "2026:03:15 08:10:00.000",
      "2026:03:15 08:10:00.033",
      "2026:03:15 08:10:00.067",
      "2026:03:15 08:10:00.101",
      "2026:03:15 08:10:00.600",
    ];
    const marks: Record<number, BurstMark> = {
      2: { rating: 3, pick: 1 },
    };
    const stacks = detectBurstStacks([0, 1, 2, 3, 4], entries, taken, (i) => marks[i], {
      fps: 30,
      minCount: 4,
    });
    expect(stacks).toHaveLength(1);
    expect(stacks[0].members).toEqual([0, 1, 2, 3]);
    expect(stacks[0].coverIndex).toBe(2);
    expect(stacks[0].durationMs).toBe(101);
    expect(stacks[0].approxFps).toBe(30);
  });

  describe("a burst with frames deleted or filtered out", () => {
    // 15 fps, one frame every 66 ms.
    const shoot = (names: string[], frames: number[]) => ({
      entries: names.map((rel) => ({ rel, kind: "image" })),
      taken: frames.map((n) => `2026:03:15 08:10:0${Math.floor((n * 66) / 1000)}.${String((n * 66) % 1000).padStart(3, "0")}`),
    });
    const groups = (names: string[], frames: number[]) => {
      const { entries, taken } = shoot(names, frames);
      return detectBurstStacks(names.map((_, i) => i), entries, taken, () => undefined, { fps: 10, minCount: 2 }).map((s) => s.members);
    };
    const nef = (n: number) => `DSC_${String(n).padStart(4, "0")}.NEF`;

    it("stays one stack, whether one frame or several are gone", () => {
      expect(groups([1, 2, 4, 5].map(nef), [1, 2, 4, 5])).toEqual([[0, 1, 2, 3]]);
      expect(groups([1, 2, 9, 10].map(nef), [1, 2, 9, 10])).toEqual([[0, 1, 2, 3]]);
      expect(groups(["a/DSC_0001.NEF", "b/DSC_0002.NEF", "a/DSC_0004.NEF"], [1, 2, 4])).toEqual([[0, 1, 2]]);
    });

    it("still splits when the pause is longer than the missing frames explain", () => {
      expect(groups([1, 2, 4, 5].map(nef), [1, 2, 9, 10])).toEqual([[0, 1], [2, 3]]);
    });

    it("does not read a clock time, another camera or a counter reset as missing frames", () => {
      expect(groups(["20260315_081000.jpg", "20260315_081001.jpg", "20260315_081009.jpg", "20260315_081010.jpg"], [1, 2, 9, 10])).toEqual([[0, 1], [2, 3]]);
      expect(groups(["DSC_0001.NEF", "DSC_0002.NEF", "IMG_0009.CR3", "IMG_0010.CR3"], [1, 2, 9, 10])).toEqual([[0, 1], [2, 3]]);
      expect(groups(["DSC_9998.NEF", "DSC_9999.NEF", "DSC_0001.NEF", "DSC_0002.NEF"], [1, 2, 3, 4])).toEqual([[0, 1, 2, 3]]);
    });
  });

  it("reunites frames from the same burst across different rating subfolders", () => {
    const entries: BurstEntry[] = [
      { rel: "0星_淘汰/DSC_0001.NEF", kind: "image" },
      { rel: "0星_淘汰/DSC_0003.NEF", kind: "image" },
      { rel: "3星_精选/DSC_0002.NEF", kind: "image" },
      { rel: "2星_良好/DSC_0004.NEF", kind: "image" },
    ];
    const taken = [
      "2026:03:15 08:10:00.000",
      "2026:03:15 08:10:00.180",
      "2026:03:15 08:10:00.090",
      "2026:03:15 08:10:00.270",
    ];
    const marks: Record<number, BurstMark> = {
      0: { rating: 0, pick: -1 },
      1: { rating: 0, pick: -1 },
      2: { rating: 3, pick: 1 },
      3: { rating: 2, pick: 0 },
    };
    const stacks = detectBurstStacks([0, 1, 2, 3], entries, taken, (i) => marks[i], {
      fps: 10,
      minCount: 4,
    });
    expect(stacks).toHaveLength(1);
    // Members sorted chronologically regardless of subfolder path
    expect(stacks[0].members).toEqual([0, 2, 1, 3]);
    expect(stacks[0].coverIndex).toBe(2);
  });

  it("prefers SuperPicky sharpness for cover when present, then rating, then filename", () => {
    const entries: BurstEntry[] = [
      { rel: "DSC_0004.NEF", kind: "image" },
      { rel: "DSC_0001.NEF", kind: "image" },
      { rel: "DSC_0002.NEF", kind: "image" },
      { rel: "DSC_0003.NEF", kind: "image" },
    ];
    const taken = [
      "2026:03:15 08:10:00.000",
      "2026:03:15 08:10:00.050",
      "2026:03:15 08:10:00.100",
      "2026:03:15 08:10:00.150",
    ];
    // 1) With sharpness: highest sharpness wins even over higher rating.
    const withSharp = detectBurstStacks(
      [0, 1, 2, 3],
      entries,
      taken,
      (i) => ({ rating: i === 0 ? 5 : 2, pick: 0, sharpness: i === 2 ? 92.5 : 70.0 }),
      { fps: 10, minCount: 4 },
    );
    expect(withSharp[0].coverIndex).toBe(2);

    // 2) Without sharpness or rating: lowest filename (DSC_0001.NEF at index 1) wins.
    const unmarked = detectBurstStacks([0, 1, 2, 3], entries, taken, () => undefined, {
      fps: 10,
      minCount: 4,
    });
    expect(unmarked[0].coverIndex).toBe(1);
  });

  it("ignores videos and runs shorter than minCount", () => {
    const entries: BurstEntry[] = [
      { rel: "A.NEF", kind: "image" },
      { rel: "B.NEF", kind: "image" },
      { rel: "C.NEF", kind: "image" },
      { rel: "V.MP4", kind: "video" },
    ];
    const taken = [
      "2026:03:15 08:10:00.000",
      "2026:03:15 08:10:00.050",
      "2026:03:15 08:10:00.100",
      "2026:03:15 08:10:00.150",
    ];
    expect(detectBurstStacks([0, 1, 2, 3], entries, taken, () => undefined, { fps: 10, minCount: 4 })).toEqual([]);
    expect(burstGapThresholdMs(30)).toBe(37);
    expect(burstGapThresholdMs(10)).toBe(103);
  });
});

describe("buildStackedTiles and pickStackCompareIndices", () => {
  it("collapses to coverIndex and expands contiguously in chronological order", () => {
    const entries: BurstEntry[] = [
      { rel: "00.NEF", kind: "image" },
      { rel: "01.NEF", kind: "image" },
      { rel: "02.NEF", kind: "image" },
      { rel: "03.NEF", kind: "image" },
      { rel: "04.NEF", kind: "image" },
    ];
    const taken = [
      "2026:03:15 08:09:00.000",
      "2026:03:15 08:10:00.000",
      "2026:03:15 08:10:00.080",
      "2026:03:15 08:10:00.160",
      "2026:03:15 08:10:00.240",
    ];
    const marks: Record<number, BurstMark> = { 3: { rating: 4, pick: 0 } };
    const stacks = detectBurstStacks([0, 1, 2, 3, 4], entries, taken, (i) => marks[i], {
      fps: 10,
      minCount: 4,
    });

    const collapsed = buildStackedTiles([0, 1, 2, 3, 4], stacks, new Set());
    expect(collapsed.map((t) => t.index)).toEqual([0, 3]);
    expect(collapsed[1].isCover).toBe(true);
    expect(collapsed[1].expanded).toBe(false);

    const expanded = buildStackedTiles([0, 1, 2, 3, 4], stacks, new Set([stacks[0].id]));
    expect(expanded.map((t) => t.index)).toEqual([0, 1, 2, 3, 4]);
    expect(expanded[3].isCover).toBe(true);
    expect(expanded[1].expanded).toBe(true);
  });

  it("orders an expanded burst by the chosen sort, ties by capture order", () => {
    const stack = { id: "a", members: [1, 2, 3, 4], coverIndex: 3, durationMs: 300, approxFps: 10 };
    const sharp: Record<number, number> = { 1: 200, 2: 500, 3: 700, 4: 200 };
    const bySharpness = (a: number, b: number) => sharp[b] - sharp[a];
    const tiles = buildStackedTiles([3, 0, 2, 1, 4], [stack], new Set(["a"]), bySharpness);
    expect(tiles.map((t) => t.index)).toEqual([3, 2, 1, 4, 0]);
    expect(tiles.map((t) => t.stackPos)).toEqual([0, 1, 2, 3, 0]);
    expect(tiles.filter((t) => t.isCover).map((t) => t.index)).toEqual([3]);
    // Sorted by time or name there is no culling order: capture order stays.
    expect(stackDisplayOrder(stack, null)).toEqual([1, 2, 3, 4]);
    // Compare samples the burst over time, so the stack itself keeps capture order.
    expect(stack.members).toEqual([1, 2, 3, 4]);
  });

  it("samples up to 6 frames for Compare with cover first", () => {
    const stack = {
      id: "01.NEF",
      members: [10, 11, 12, 13, 14, 15, 16, 17, 18, 19],
      coverIndex: 14,
      durationMs: 300,
      approxFps: 30,
    };
    const picked = pickStackCompareIndices(stack, 6);
    expect(picked).toHaveLength(6);
    expect(picked[0]).toBe(14);
    expect(new Set(picked).size).toBe(6);
  });
});

describe("superpickyBurstStacks", () => {
  const entries = ["d1/A.NEF", "d1/B.NEF", "d1/C.NEF", "d2/A.NEF", "d2/B.NEF", "d1/V.MOV", "d1/S.NEF"].map((rel) => ({
    rel,
    kind: rel.endsWith(".MOV") ? "video" : "image",
  }));
  const info = [
    { batch: 0, burstId: 1, burstPos: 2 },
    { batch: 0, burstId: 1, burstPos: 1 },
    { batch: 0, burstId: 1, burstPos: 3 },
    { batch: 1, burstId: 1, burstPos: 1 },
    { batch: 1, burstId: 1, burstPos: 2 },
    { batch: 0, burstId: 1, burstPos: 4 },
    { batch: 0, burstId: null, burstPos: null },
  ];
  const all = entries.map((_, i) => i);

  it("groups by batch and burst id, ordered by burst position, never mixing batches", () => {
    const stacks = superpickyBurstStacks(all, entries, (i) => info[i], () => undefined, null, 10);
    expect(stacks.map((s) => s.members)).toEqual([[1, 0, 2], [3, 4]]);
    expect(stacks[0].id).toBe("d1/B.NEF");
  });

  it("skips videos, photos without a burst id, and groups with one visible frame", () => {
    const stacks = superpickyBurstStacks([0, 3, 6], entries, (i) => info[i], () => undefined, null, 10);
    expect(stacks).toEqual([]);
  });

  it("picks the sharpest frame as cover and uses capture times for the rate", () => {
    const taken = ["2026:12:03 10:00:00.10", "2026:12:03 10:00:00.00", "2026:12:03 10:00:00.20", null, null, null, null];
    const sharp = [10, 50, 20];
    const [s] = superpickyBurstStacks([0, 1, 2], entries, (i) => info[i], (i) => ({ rating: 0, pick: 0, sharpness: sharp[i] }), taken, 10);
    expect(s.coverIndex).toBe(1);
    expect(s.durationMs).toBe(200);
    expect(s.approxFps).toBe(10);
  });
});

describe("burstControlMode", () => {
  it("returns normal when no photos were culled by SuperPicky", () => {
    expect(burstControlMode(0, 0)).toBe("normal");
    expect(burstControlMode(0, 25)).toBe("normal");
  });

  it("returns mixed when some photos are culled and others are not", () => {
    expect(burstControlMode(10, 5)).toBe("mixed");
  });

  it("returns engineOnly when all photos were culled by SuperPicky", () => {
    expect(burstControlMode(10, 0)).toBe("engineOnly");
  });
});

describe("countBurstControlItems", () => {
  it("excludes videos when all photos have records (engineOnly)", () => {
    const items = [0, 1, 2, 3, 4];
    const records = new Set([0, 1, 2]);
    const videos = new Set([3, 4]);
    const counts = countBurstControlItems(items, (i) => records.has(i), (i) => videos.has(i));
    expect(counts).toEqual({ culled: 3, others: 0 });
    expect(burstControlMode(counts.culled, counts.others)).toBe("engineOnly");
  });

  it("counts only unculled non-video photos in others (mixed)", () => {
    const items = [0, 1, 2, 3, 4, 5];
    const records = new Set([0, 1]);
    const videos = new Set([2, 3]);
    const counts = countBurstControlItems(items, (i) => records.has(i), (i) => videos.has(i));
    expect(counts).toEqual({ culled: 2, others: 2 });
    expect(burstControlMode(counts.culled, counts.others)).toBe("mixed");
  });

  it("returns culled 0 when no photos have records (normal)", () => {
    const items = [0, 1, 2];
    const videos = new Set([2]);
    const counts = countBurstControlItems(items, () => false, (i) => videos.has(i));
    expect(counts).toEqual({ culled: 0, others: 2 });
    expect(burstControlMode(counts.culled, counts.others)).toBe("normal");
  });
});

describe("burstForKey", () => {
  const st = { id: "b1", members: [3, 4], coverIndex: 3 } as unknown as BurstStack;
  const byMember = new Map([[3, st], [4, st]]);

  it("is the burst of the current photo", () => {
    expect(burstForKey(4, byMember, false)).toBe(st);
    expect(burstForKey(9, byMember, false)).toBeUndefined();
    expect(burstForKey(null, byMember, false)).toBeUndefined();
  });

  it("is none during a slideshow, which would otherwise be limited to that burst", () => {
    expect(burstForKey(4, byMember, true)).toBeUndefined();
  });
});
