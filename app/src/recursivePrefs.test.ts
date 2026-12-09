import { beforeEach, describe, expect, it } from "vitest";
import type { FolderNode } from "./api";
import {
  _resetRecursivePrefsForTest,
  defaultRecursiveFor,
  getSavedRecursive,
  logicalDepthOf,
  removeRecursivePrefix,
  renameRecursivePrefix,
  resolveRecursiveFor,
  setSavedRecursive,
} from "./recursivePrefs";

const mkRoot = (path: string, kind: FolderNode["kind"]): FolderNode => ({
  name: path,
  path,
  kind,
  hasChildren: true,
  imageCount: 0,
  countCapped: false,
  counted: true,
  hasSuperpicky: false,
  aestheticsStatus: null,
});

const ROOTS: FolderNode[] = [
  mkRoot("/", "system"),
  mkRoot("/Volumes/PhotoSSD", "volume"),
  mkRoot("/Volumes/NAS", "network"),
];

describe("recursivePrefs", () => {
  beforeEach(() => {
    _resetRecursivePrefsForTest();
  });

  it("computes logical depth for external volumes and macOS system user folders", () => {
    const vol = ROOTS[1];
    expect(logicalDepthOf("/Volumes/PhotoSSD", vol)).toBe(0);
    expect(logicalDepthOf("/Volumes/PhotoSSD/2026", vol)).toBe(1);
    expect(logicalDepthOf("/Volumes/PhotoSSD/2026/12", vol)).toBe(2);
    expect(logicalDepthOf("/Volumes/PhotoSSD/2026/12/Day1", vol)).toBe(3);

    const sys = ROOTS[0];
    expect(logicalDepthOf("/Users/james/Pictures", sys)).toBe(0);
    expect(logicalDepthOf("/Users/james/Pictures/2026", sys)).toBe(1);
    expect(logicalDepthOf("/Users/james/Pictures/2026/12", sys)).toBe(2);
    expect(logicalDepthOf("/Users/james/Pictures/2026/12/Day1", sys)).toBe(3);
  });

  it("enables default recursive at depth >= 3 on fast drives, but keeps network shares off", () => {
    expect(defaultRecursiveFor("/Volumes/PhotoSSD/2026/12", ROOTS)).toBe(false);
    expect(defaultRecursiveFor("/Volumes/PhotoSSD/2026/12/Day1", ROOTS)).toBe(true);
    expect(defaultRecursiveFor("/Users/james/Pictures/2026/12", ROOTS)).toBe(false);
    expect(defaultRecursiveFor("/Users/james/Pictures/2026/12/Day1", ROOTS)).toBe(true);
    // Network share stays off by default regardless of depth.
    expect(defaultRecursiveFor("/Volumes/NAS/2026/12/Day1/Z9", ROOTS)).toBe(false);
  });

  it("remembers explicit user preference and follows rename/move/delete", () => {
    const p = "/Volumes/PhotoSSD/2026/12/Day1";
    expect(resolveRecursiveFor(p, ROOTS)).toBe(true);

    setSavedRecursive(p, false);
    expect(getSavedRecursive(p)).toBe(false);
    expect(resolveRecursiveFor(p, ROOTS)).toBe(false);

    // Explicit opt-in on NAS overrides slow-drive default.
    const nas = "/Volumes/NAS/2026/12/Day1";
    setSavedRecursive(nas, true);
    expect(resolveRecursiveFor(nas, ROOTS)).toBe(true);

    // Rename/move updates stored prefix.
    renameRecursivePrefix("/Volumes/PhotoSSD/2026", "/Volumes/PhotoSSD/2026-Archive");
    expect(getSavedRecursive(p)).toBeUndefined();
    expect(getSavedRecursive("/Volumes/PhotoSSD/2026-Archive/12/Day1")).toBe(false);

    // Delete cleans up stored prefix.
    removeRecursivePrefix("/Volumes/PhotoSSD/2026-Archive");
    expect(getSavedRecursive("/Volumes/PhotoSSD/2026-Archive/12/Day1")).toBeUndefined();
  });
});
