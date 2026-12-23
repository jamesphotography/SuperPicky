import { beforeEach, describe, expect, it } from "vitest";
import { getIngestPrefs, ingestOutcome, resetIngestPrefs, updateIngestPrefs } from "./ingest";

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
  const base = { verifiedSafeToFormat: false, cancelled: false, failed: [] as [string, string][], unverifiedFiles: 0 };

  it("says safe only when the backend verified everything", () => {
    expect(ingestOutcome({ ...base, verifiedSafeToFormat: true })).toBe("safe");
    expect(ingestOutcome(base)).toBe("completed");
  });

  it("reports the most important reason when the card is not safe to format", () => {
    expect(ingestOutcome({ ...base, unverifiedFiles: 2 })).toBe("unverified");
    expect(ingestOutcome({ ...base, unverifiedFiles: 2, failed: [["a.NEF", "io"]] })).toBe("failed");
    expect(ingestOutcome({ ...base, cancelled: true, failed: [["a.NEF", "io"]] })).toBe("cancelled");
  });
});
