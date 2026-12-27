import { describe, expect, it } from "vitest";
import type { ScannedFile } from "./api";
import {
  buildDateGroups,
  buildVirtualRows,
  selectOnlyLatestDate,
  setGroupChecked,
  setRangeChecked,
  summarizeSelection,
  togglePath,
  choicesAfterScan,
} from "./ingestSelection";
import { initialDayPlaces } from "./metadata/dayPlaces";

function mkFile(
  path: string,
  date: string,
  category: ScannedFile["category"],
  size = 1000,
): ScannedFile {
  return {
    path,
    fileName: path.slice(path.lastIndexOf("/") + 1),
    size,
    mtimeMs: 1_700_000_000_000,
    date,
    category,
    companions: [],
    videoMeta: [],
    gps: "missing",
  };
}

const ALL_ON = {
  includeRaw: true,
  includeStandaloneJpeg: true,
  includePairedJpeg: false,
  includeVideo: true,
};

describe("ingestSelection", () => {
  it("groups newest date first and preserves original scanIdx", () => {
    const files = [
      mkFile("/c/old1.NEF", "2026-12-10", "raw", 200),
      mkFile("/c/new1.NEF", "2026-12-13", "raw", 500),
      mkFile("/c/skip.JPG", "2026-12-13", "pairedJpeg", 100),
      mkFile("/c/mid1.MOV", "2026-12-12", "video", 900),
      mkFile("/c/new2.JPG", "2026-12-13", "standaloneJpeg", 300),
    ];
    const { groups, ordered } = buildDateGroups(files, ALL_ON);
    expect(groups.map((g) => g.date)).toEqual(["2026-12-13", "2026-12-12", "2026-12-10"]);
    expect(groups[0].items.map((x) => x.scanIdx)).toEqual([1, 4]);
    expect(groups[0].totalBytes).toBe(800);
    expect(ordered.map((x) => x.displayIdx)).toEqual([0, 1, 2, 3]);
  });

  it("flattens virtual rows with headers and chunked item rows", () => {
    const files = [
      mkFile("/c/1.NEF", "2026-12-13", "raw"),
      mkFile("/c/2.NEF", "2026-12-13", "raw"),
      mkFile("/c/3.NEF", "2026-12-13", "raw"),
      mkFile("/c/4.NEF", "2026-12-12", "raw"),
    ];
    const { groups } = buildDateGroups(files, ALL_ON);
    const rows = buildVirtualRows(groups, 2);
    expect(rows.map((r) => r.kind)).toEqual(["header", "row", "row", "header", "row"]);
    expect(rows[1].kind === "row" && rows[1].items.length).toBe(2);
    expect(rows[2].kind === "row" && rows[2].items.length).toBe(1);
  });

  it("handles toggle, Shift range, day group, and only-latest-day selection", () => {
    const files = [
      mkFile("/c/a.NEF", "2026-12-13", "raw", 100),
      mkFile("/c/b.NEF", "2026-12-13", "raw", 200),
      mkFile("/c/c.MOV", "2026-12-12", "video", 400),
      mkFile("/c/d.NEF", "2026-12-12", "raw", 300),
    ];
    const { groups, ordered } = buildDateGroups(files, ALL_ON);

    // Default: everything selected -> selectedPaths is undefined (keeps safe-to-format).
    const s0 = summarizeSelection(ordered, new Set());
    expect(s0.selectedCount).toBe(4);
    expect(s0.selectedBytes).toBe(1000);
    expect(s0.selectedPaths).toBeUndefined();

    // Toggle one off -> selectedPaths becomes explicit allow-list.
    const t1 = togglePath(new Set(), "/c/b.NEF");
    expect(t1.checked).toBe(false);
    const s1 = summarizeSelection(ordered, t1.next);
    expect(s1.selectedCount).toBe(3);
    expect(s1.selectedPaths).toEqual(["/c/a.NEF", "/c/c.MOV", "/c/d.NEF"]);

    // Shift-range uncheck indices 1..3 (reverse order works too).
    const r1 = setRangeChecked(new Set(), ordered, 3, 1, false);
    const s2 = summarizeSelection(ordered, r1);
    expect(s2.selectedCount).toBe(1);
    expect(s2.selectedPaths).toEqual(["/c/a.NEF"]);

    // Only latest date selects 2026-12-13 and excludes 2026-12-12.
    const latest = selectOnlyLatestDate(new Set(), groups);
    const s3 = summarizeSelection(ordered, latest);
    expect(s3.selectedCount).toBe(2);
    expect(s3.selectedPhotoDates).toEqual(new Set(["2026-12-13"]));

    // Re-check older group -> back to all selected -> selectedPaths becomes undefined.
    const allBack = setGroupChecked(latest, groups[1].items, true);
    expect(summarizeSelection(ordered, allBack).selectedPaths).toBeUndefined();
  });
});

describe("choicesAfterScan", () => {
  const f = (path: string, size = 1) => ({ path, size, mtimeMs: 1 });
  const day = { date: "2026-10-27", photos: 2, missingGps: 2, unknownGps: 0, suggested: null };
  const chosen = { excluded: new Set(["b"]), places: { "2026-10-27": { kind: "suggested" as const, lat: 1, lon: 2 } } };

  it("keeps the ticks and places when the card still has the same files, so a retry covers only what was chosen", () => {
    expect(choicesAfterScan([f("a"), f("b")], { files: [f("a"), f("b")], days: [day] }, chosen)).toBe(chosen);
  });

  it("starts afresh for other files, or the first scan", () => {
    for (const before of [null, [f("a")], [f("a"), f("b", 2)]]) {
      const next = choicesAfterScan(before, { files: [f("a"), f("b")], days: [day] }, chosen);
      expect(next.excluded.size).toBe(0);
      expect(next.places).toEqual(initialDayPlaces([day]));
    }
  });
});
