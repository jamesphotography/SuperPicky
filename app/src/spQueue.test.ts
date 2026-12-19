import { describe, expect, it } from "vitest";
import {
  folderAction,
  folderKey,
  folderState,
  foldersOverlap,
  overallProgress,
  runOptionsFor,
  validateNewFolder,
} from "./spQueue";

describe("folderKey", () => {
  it("unifies separators and strips trailing slashes", () => {
    expect(folderKey("/p/a/", "linux")).toBe("/p/a");
    expect(folderKey("D:\\Photos\\Trip\\", "windows")).toBe("d:/photos/trip");
  });

  it("keeps root paths", () => {
    expect(folderKey("/", "linux")).toBe("/");
    expect(folderKey("C:/", "windows")).toBe("c:/");
  });

  it("lowercases only on Windows and mac", () => {
    expect(folderKey("/Photos/A", "mac")).toBe("/photos/a");
    expect(folderKey("/Photos/A", "linux")).toBe("/Photos/A");
  });
});

describe("foldersOverlap", () => {
  it("matches equal, parent and child folders", () => {
    expect(foldersOverlap("/p/a", "/p/a", "linux")).toBe(true);
    expect(foldersOverlap("/p/a", "/p/a/sub", "linux")).toBe(true);
    expect(foldersOverlap("/p/a/sub", "/p/a", "linux")).toBe(true);
  });

  it("does not match sibling prefixes", () => {
    expect(foldersOverlap("/p/ab", "/p/a", "linux")).toBe(false);
  });

  it("ignores trailing separators", () => {
    expect(foldersOverlap("/p/a/", "/p/a", "linux")).toBe(true);
  });

  it("is case-insensitive on Windows and mac but not on Linux", () => {
    expect(foldersOverlap("D:\\Photos\\Trip", "d:\\photos\\trip\\Sub", "windows")).toBe(true);
    expect(foldersOverlap("/Volumes/A", "/volumes/a", "mac")).toBe(true);
    expect(foldersOverlap("/Volumes/A", "/volumes/a", "linux")).toBe(false);
  });

  it("never matches across different Windows drives", () => {
    expect(foldersOverlap("C:\\x", "D:\\x", "windows")).toBe(false);
  });
});

describe("validateNewFolder", () => {
  it("rejects a folder already in the list", () => {
    expect(validateNewFolder(["/p/a"], "/p/a/", "linux")).toEqual({ code: "duplicate" });
  });

  it("rejects an overlap and names the existing folder as given", () => {
    expect(validateNewFolder(["/p/a", "/p/b"], "/p/a/sub", "linux")).toEqual({
      code: "overlap",
      with: "/p/a",
    });
  });

  it("checks duplicates before overlaps", () => {
    expect(validateNewFolder(["/p/a/sub", "/p/a"], "/p/a", "linux")).toEqual({ code: "duplicate" });
  });

  it("accepts a new folder", () => {
    expect(validateNewFolder(["/p/a"], "/p/b", "linux")).toBeNull();
  });
});

describe("folderState", () => {
  it("maps the four engine-status combinations", () => {
    expect(folderState({ hasReportDb: false, hasCheckpoint: false })).toBe("fresh");
    expect(folderState({ hasReportDb: true, hasCheckpoint: false })).toBe("processed");
    expect(folderState({ hasReportDb: false, hasCheckpoint: true })).toBe("resume");
    expect(folderState({ hasReportDb: true, hasCheckpoint: true })).toBe("resume");
  });
});

describe("folderAction", () => {
  it("maps every state with and without reprocessAll", () => {
    expect(folderAction("fresh", false)).toBe("process");
    expect(folderAction("fresh", true)).toBe("process");
    expect(folderAction("resume", false)).toBe("resume");
    expect(folderAction("resume", true)).toBe("resume");
    expect(folderAction("processed", false)).toBe("skip");
    expect(folderAction("processed", true)).toBe("reprocess");
  });
});

describe("runOptionsFor", () => {
  const shared = { organize: true, autoIdentify: false, flight: true };

  it("returns null for skip", () => {
    expect(runOptionsFor("skip", shared)).toBeNull();
  });

  it("carries shared options and sets resume for resume", () => {
    expect(runOptionsFor("resume", shared)).toEqual({
      organize: true,
      autoIdentify: false,
      flight: true,
      resume: true,
    });
  });

  it("sets resetFirst and clears resume for reprocess", () => {
    expect(runOptionsFor("reprocess", shared)).toEqual({
      organize: true,
      autoIdentify: false,
      flight: true,
      resume: false,
      resetFirst: true,
    });
  });

  it("clears resume for process and keeps a null flight value", () => {
    expect(runOptionsFor("process", shared)).toEqual({
      organize: true,
      autoIdentify: false,
      flight: true,
      resume: false,
    });
    expect(runOptionsFor("process", { ...shared, flight: null })).toEqual({
      organize: true,
      autoIdentify: false,
      flight: null,
      resume: false,
    });
  });
});

describe("overallProgress", () => {
  it("returns 0 when the total is 0", () => {
    expect(overallProgress(0, 0, 0)).toBe(0);
    expect(overallProgress(5, 5, 0)).toBe(0);
  });

  it("computes (doneBefore + currentDone) / total", () => {
    expect(overallProgress(10, 5, 20)).toBe(0.75);
    expect(overallProgress(0, 0, 10)).toBe(0);
  });

  it("clamps the result to 0..1", () => {
    expect(overallProgress(30, 5, 20)).toBe(1);
    expect(overallProgress(-5, -5, 20)).toBe(0);
  });
});
