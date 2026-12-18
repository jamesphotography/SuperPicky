import { expect, test } from "vitest";
import { captureReadNow, diskCacheForSpeed, folderSpeed, registerRoots, subscribeDrives, thumbDiskCacheFor } from "./drives";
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

test("unmeasured drives use the disk cache, except the system disk", () => {
  registerRoots([node("/", "system"), node("/Volumes/NAS", "network"), node("/Volumes/HDD", "volume")]);
  expect(thumbDiskCacheFor("/Users/me/Pictures/2026")).toBe(false);
  expect(thumbDiskCacheFor("/Volumes/NAS/2026/a")).toBe(true);
  expect(thumbDiskCacheFor("/Volumes/HDD/a")).toBe(true);
  expect(thumbDiskCacheFor("/Volumes/HDD")).toBe(true);
});

test("no disk cache until the drive roots are known", () => {
  registerRoots([]);
  expect(thumbDiskCacheFor("/Volumes/990PRO4TB/2026")).toBe(false);
});

test("registering drive roots notifies subscribers", () => {
  let calls = 0;
  const off = subscribeDrives(() => calls++);
  registerRoots([node("/Volumes/NAS", "network")]);
  expect(calls).toBe(1);
  off();
  registerRoots([]);
  expect(calls).toBe(1);
});

test("folder speed class: unmeasured system disk is fast, unknown drive is null", () => {
  registerRoots([node("/", "system"), node("/Volumes/NAS", "network")]);
  expect(folderSpeed("/Users/me/Pictures")).toBe("fast");
  expect(folderSpeed("/Volumes/NAS/2025")).toBe("slow");
  registerRoots([]);
  expect(folderSpeed("/Volumes/NAS/2025")).toBe(null);
});

test("capture times are read on open only for a known fast drive", () => {
  registerRoots([]);
  // Drive list not loaded yet: could be the NAS, so never read the whole folder now.
  expect(captureReadNow("/Volumes/NAS/2026/a")).toBe(false);
  registerRoots([node("/", "system"), node("/Volumes/NAS", "network")]);
  expect(captureReadNow("/Users/me/Pictures/2026")).toBe(true);
  expect(captureReadNow("/Volumes/NAS/2026/a")).toBe(false);
  registerRoots([]);
});
