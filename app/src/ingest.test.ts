import { beforeEach, describe, expect, it } from "vitest";
import { getIngestPrefs, resetIngestPrefs, updateIngestPrefs } from "./ingest";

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
