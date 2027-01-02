import { beforeEach, describe, expect, it } from "vitest";
import { DATE_LAYOUTS, eraseLosses, folderToOpen, getIngestPrefs, ingestOutcome, resetIngestPrefs, returnToImport, sameCardFiles, updateIngestPrefs } from "./ingest";

describe("ingest prefs", () => {
  beforeEach(() => {
    resetIngestPrefs();
  });

  it("uses safe defaults matching M2-B spec", () => {
    const p = getIngestPrefs();
    expect(p.dateLayout).toBe("yearDay");
    expect(p.includePairedJpeg).toBe(false);
    expect(p.includeVideoMeta).toBe(false);
    expect(p.skipExisting).toBe(true);
    expect(p.verifyVideos).toBe(false);
    expect(p.backupEnabled).toBe(false);
    expect(p.destRoot).toBe("");
    expect(p.backupRoot).toBe("");
  });

  it("updates and persists preferences", () => {
    updateIngestPrefs({
      destRoot: "/Volumes/990PRO4TB",
      backupEnabled: true,
      backupRoot: "/Volumes/Backup",
      dateLayout: "day",
      verifyVideos: true,
    });
    const p = getIngestPrefs();
    expect(p.destRoot).toBe("/Volumes/990PRO4TB");
    expect(p.backupEnabled).toBe(true);
    expect(p.backupRoot).toBe("/Volumes/Backup");
    expect(p.dateLayout).toBe("day");
    expect(p.verifyVideos).toBe(true);
    expect(p.includePairedJpeg).toBe(false);
  });
});

describe("date folder layouts", () => {
  // Also what a saved preference is checked against after a restart.
  it("offers every layout the backend knows", () => {
    expect(DATE_LAYOUTS.map((l) => l.id)).toEqual(["yearDay", "yearMonthDay", "yearMonthDd", "day", "flat"]);
  });
});

describe("ingestOutcome", () => {
  const base = { verifiedSafeToFormat: false, cancelled: false, failed: [] as [string, string][], unverifiedFiles: 0, skippedUnverified: 0, excluded: 0, unsupported: 0 };

  it("says safe only when the backend verified everything", () => {
    expect(ingestOutcome({ ...base, verifiedSafeToFormat: true })).toBe("safe");
    expect(ingestOutcome(base)).toBe("completed");
  });

  it("reports the most important reason when the card is not safe to format", () => {
    expect(ingestOutcome({ ...base, unverifiedFiles: 2 })).toBe("unverified");
    expect(ingestOutcome({ ...base, unverifiedFiles: 2, failed: [["a.NEF", "io"]] })).toBe("failed");
    expect(ingestOutcome({ ...base, skippedUnverified: 3 })).toBe("skippedUnverified");
    expect(ingestOutcome({ ...base, unsupported: 1, excluded: 1 })).toBe("unsupported");
    // 卡上还有没导入的照片或视频时，先说这个：核对内容解决不了 / Checking contents cannot fix this one.
    expect(ingestOutcome({ ...base, excluded: 1, skippedUnverified: 3, unverifiedFiles: 2 })).toBe("excluded");
    expect(ingestOutcome({ ...base, cancelled: true, failed: [["a.NEF", "io"]] })).toBe("cancelled");
  });
});

describe("eraseLosses", () => {
  const none = {
    unsupported: 0,
    excluded: 0,
    unselected: 0,
    excludedPaired: 0,
    discarded: 0,
    failed: [] as [string, string][],
    unverifiedFiles: 0,
    skippedUnverified: 0,
  };

  it("has nothing to warn about after a fully checked import", () => {
    expect(eraseLosses(none)).toEqual([]);
  });

  it("lists every kind of file without a checked copy, paired JPEGs included", () => {
    expect(
      eraseLosses({
        unsupported: 1,
        excluded: 2,
        unselected: 3,
        excludedPaired: 4,
        discarded: 5,
        failed: [["a.NEF", "io"]],
        unverifiedFiles: 6,
        skippedUnverified: 7,
      }).map((l) => [l.kind, l.count]),
    ).toEqual([
      ["failed", 1],
      ["unsupported", 1],
      ["excluded", 2],
      ["unselected", 3],
      ["paired", 4],
      ["discarded", 5],
      ["unverified", 6],
      ["skipped", 7],
    ]);
  });
});

describe("going back to an import result", () => {
  const parked = { sources: ["A", "/photos"], cards: ["A", "B"] };

  it("checks the card again while it is still mounted", () => {
    expect(returnToImport(parked, ["A", "B"], [])).toBe("check");
    expect(returnToImport(parked, ["A"], ["A"])).toBe("check");
    expect(returnToImport({ sources: ["/photos"], cards: [] }, [], [])).toBe("check");
  });

  it("just shows the result once the card is gone", () => {
    expect(returnToImport(parked, ["B"], [])).toBe("keep");
    expect(returnToImport({ sources: [], cards: ["A"] }, [], [])).toBe("keep");
  });

  it("starts a new import for another card", () => {
    expect(returnToImport(parked, ["A", "C"], [])).toBe("new");
    expect(returnToImport(parked, ["A", "B"], ["B"])).toBe("new");
  });

  it("starts a new import when only some of the cards are left", () => {
    expect(returnToImport({ sources: ["A", "B"], cards: ["A", "B"] }, ["A"], [])).toBe("new");
  });

  it("starts a new import when nothing was put aside", () => {
    expect(returnToImport(null, ["A"], [])).toBe("new");
  });
});

describe("sameCardFiles", () => {
  const f = (path: string, size: number, mtimeMs = 1) => ({ path, size, mtimeMs });

  it("ignores the order", () => {
    expect(sameCardFiles([f("a", 1), f("b", 2)], [f("b", 2), f("a", 1)])).toBe(true);
  });

  it("notices another card with the same file names, new photos and deleted ones", () => {
    expect(sameCardFiles([f("a", 1)], [f("a", 2)])).toBe(false);
    // Uncompressed RAW files are all the same size.
    expect(sameCardFiles([f("a", 1, 5)], [f("a", 1, 6)])).toBe(false);
    expect(sameCardFiles([f("a", 1)], [f("a", 1), f("b", 2)])).toBe(false);
    expect(sameCardFiles([f("a", 1), f("b", 2)], [f("a", 1)])).toBe(false);
  });
});

describe("folderToOpen", () => {
  it("is the day folder the photos went into, the latest one for several days (#220)", () => {
    expect(folderToOpen({ destRoot: "C:\\Pictures", photoDirs: ["C:\\Pictures\\2027\\01\\01"] })).toBe("C:\\Pictures\\2027\\01\\01");
    expect(folderToOpen({ destRoot: "/p", photoDirs: ["/p/2027/01/01", "/p/2026/12/29"] })).toBe("/p/2027/01/01");
  });

  it("is the destination when no photo was copied", () => {
    expect(folderToOpen({ destRoot: "/p", photoDirs: [] })).toBe("/p");
  });
});
