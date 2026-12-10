import { expect, test } from "vitest";
import { diskCacheForSpeed, registerRoots, thumbDiskCacheFor } from "./drives";
import type { FolderNode } from "./api";

const node = (path: string, kind: FolderNode["kind"]): FolderNode => ({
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

test("disk cache only below 500 MB/s or when not measured", () => {
  expect(diskCacheForSpeed(2500)).toBe(false);
  expect(diskCacheForSpeed(500)).toBe(false);
  expect(diskCacheForSpeed(499.9)).toBe(true);
  expect(diskCacheForSpeed(72)).toBe(true);
  expect(diskCacheForSpeed(undefined)).toBe(true);
});

test("unmeasured drives and unknown paths use the disk cache", () => {
  registerRoots([node("/", "system"), node("/Volumes/NAS", "network"), node("/Volumes/HDD", "volume")]);
  expect(thumbDiskCacheFor("/Volumes/NAS/2026/a")).toBe(true);
  expect(thumbDiskCacheFor("/Volumes/HDD/a")).toBe(true);
  expect(thumbDiskCacheFor("/Volumes/HDD")).toBe(true);
  registerRoots([]);
  expect(thumbDiskCacheFor("/anywhere")).toBe(true);
});
