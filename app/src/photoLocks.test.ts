import { afterEach, describe, expect, it } from "vitest";
import { assertPhotosFree, cullingDirs, photosLockedBy, setPhotoLocks } from "./photoLocks";
import type { SpQueueItem } from "./spQueue";

describe("photosLockedBy", () => {
  const locks = { culling: ["/p/a", "/q/later"], aesthetics: "/s" };
  it("covers the folder itself, what is inside it and the folders above it", () => {
    expect(photosLockedBy(["/p/a"], locks, "mac")).toBe("culling");
    expect(photosLockedBy(["/p/a/3star/x.NEF"], locks, "mac")).toBe("culling");
    expect(photosLockedBy(["/p"], locks, "mac")).toBe("culling");
    expect(photosLockedBy(["/s/x.jpg"], locks, "mac")).toBe("aesthetics");
  });
  it("covers folders of the queue that have not started yet", () => {
    expect(photosLockedBy(["/free/x.jpg", "/q/later/x.jpg"], locks, "mac")).toBe("culling");
  });
  it("leaves siblings alone, also with a common prefix", () => {
    expect(photosLockedBy(["/p/ab/x.jpg", "/p/b"], locks, "mac")).toBeNull();
    expect(photosLockedBy([], locks, "mac")).toBeNull();
  });
  it("compares Windows paths regardless of case and separators", () => {
    expect(photosLockedBy(["d:/Photos/trip/x.nef"], { culling: ["D:\\photos\\Trip"], aesthetics: null }, "windows")).toBe(
      "culling",
    );
  });
});

describe("cullingDirs", () => {
  const item = (dir: string, over: Partial<SpQueueItem> = {}): SpQueueItem => ({ dir, action: "process", photos: 1, ...over });
  it("is empty when nothing runs", () => {
    expect(cullingDirs(null)).toEqual([]);
    expect(cullingDirs({ running: false, dir: "/a" })).toEqual([]);
  });
  it("is the running folder, or every unfinished folder of the queue", () => {
    expect(cullingDirs({ running: true, dir: "/a" })).toEqual(["/a"]);
    const items = [item("/a", { result: "done" }), item("/b"), item("/c", { action: "skip" }), item("/d")];
    expect(cullingDirs({ running: true, dir: "/b", queue: { items } })).toEqual(["/b", "/d"]);
  });
});

describe("assertPhotosFree", () => {
  afterEach(() => setPhotoLocks({ culling: [], aesthetics: null }));
  it("throws only while the photos are in use", () => {
    expect(() => assertPhotosFree(["/a/x.jpg"])).not.toThrow();
    setPhotoLocks({ culling: ["/a"], aesthetics: null });
    expect(() => assertPhotosFree(["/a/x.jpg"])).toThrow();
    expect(() => assertPhotosFree(["/b/x.jpg"])).not.toThrow();
  });
});
