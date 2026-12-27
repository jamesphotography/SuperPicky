import { beforeEach, describe, expect, it } from "vitest";
import { eraseLosses, getIngestPrefs, ingestOutcome, resetIngestPrefs, updateIngestPrefs } from "./ingest";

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
