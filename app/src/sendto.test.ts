import { expect, test } from "vitest";
import { registerRoots } from "./drives";
import { batchLabel, filterSendableIndices, needsStaging } from "./sendto";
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

test("batchLabel formats date, time and folder name", () => {
  expect(batchLabel(new Date(2026, 11, 7, 15, 30), "/Volumes/NAS/2026/鸻鹬")).toBe("2026-12-07 1530 鸻鹬");
  expect(batchLabel(new Date(2026, 0, 5, 8, 4), "/Volumes/NAS/2026/a/")).toBe("2026-01-05 0804 a");
});

test("needsStaging respects auto, always, never and unmeasured drives", () => {
  registerRoots([node("/", "system"), node("/Volumes/NAS", "network")]);

  // always / never override drive speed
  expect(needsStaging(["/Users/me/Photos/a.nef"], "always")).toBe(true);
  expect(needsStaging(["/Volumes/NAS/2026/a.nef"], "never")).toBe(false);

  // auto: unmeasured network drive -> true; unmeasured local drive -> false
  expect(needsStaging(["/Volumes/NAS/2026/a.nef"], "auto")).toBe(true);
  expect(needsStaging(["/Users/me/Photos/a.nef"], "auto")).toBe(false);

  // auto: mixed batch with any slow/network photo -> whole batch staged
  expect(needsStaging(["/Users/me/Photos/a.nef", "/Volumes/NAS/2026/b.nef"], "auto")).toBe(true);
});

test("filterSendableIndices excludes videos", () => {
  const entries = [{ isVideo: false }, { isVideo: true }, { isVideo: false }];
  expect(filterSendableIndices([0, 1, 2], entries)).toEqual([0, 2]);
  expect(filterSendableIndices([1], entries)).toEqual([]);
});
