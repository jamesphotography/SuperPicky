import { beforeEach, describe, expect, it } from "vitest";
import {
  _resetCompletedFoldersForTest,
  isFolderCompleted,
  removeCompletedPrefix,
  renameCompletedPrefix,
  setFolderCompleted,
  toggleFolderCompleted,
} from "./completedFolders";

describe("completedFolders", () => {
  beforeEach(() => {
    _resetCompletedFoldersForTest();
  });

  it("toggles and normalizes trailing slashes", () => {
    expect(isFolderCompleted("/Volumes/SSD/2026/Day1")).toBe(false);
    expect(toggleFolderCompleted("/Volumes/SSD/2026/Day1/")).toBe(true);
    expect(isFolderCompleted("/Volumes/SSD/2026/Day1")).toBe(true);
    expect(toggleFolderCompleted("/Volumes/SSD/2026/Day1")).toBe(false);
    expect(isFolderCompleted("/Volumes/SSD/2026/Day1")).toBe(false);
  });

  it("follows folder rename, move, and delete prefixes", () => {
    setFolderCompleted("/Volumes/SSD/2026/Day1", true);
    setFolderCompleted("/Volumes/SSD/2026/Day1/Z9", true);
    setFolderCompleted("/Volumes/SSD/2026/Day2", true);

    renameCompletedPrefix("/Volumes/SSD/2026/Day1", "/Volumes/SSD/Archive/Day1");
    expect(isFolderCompleted("/Volumes/SSD/2026/Day1")).toBe(false);
    expect(isFolderCompleted("/Volumes/SSD/Archive/Day1")).toBe(true);
    expect(isFolderCompleted("/Volumes/SSD/Archive/Day1/Z9")).toBe(true);
    expect(isFolderCompleted("/Volumes/SSD/2026/Day2")).toBe(true);

    removeCompletedPrefix("/Volumes/SSD/Archive");
    expect(isFolderCompleted("/Volumes/SSD/Archive/Day1")).toBe(false);
    expect(isFolderCompleted("/Volumes/SSD/Archive/Day1/Z9")).toBe(false);
    expect(isFolderCompleted("/Volumes/SSD/2026/Day2")).toBe(true);
  });
});
