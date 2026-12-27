import { beforeEach, describe, expect, it } from "vitest";
import {
  _resetCollectionsForTest,
  addToNamedCollection,
  clearQuickCollection,
  collectionIdOfRoot,
  createNamedCollection,
  deleteNamedCollection,
  fullPathOfEntry,
  getCollectionPaths,
  getCollections,
  isCollectionRoot,
  movePhotosInCollections,
  QUICK_COLLECTION_ID,
  removeFromNamedCollection,
  renameNamedCollection,
  saveQuickAsNamed,
  toggleQuickCollection,
} from "./collections";

function installMemoryStorage() {
  const map = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => {
        map.set(k, v);
      },
      removeItem: (k: string) => {
        map.delete(k);
      },
      clear: () => map.clear(),
    },
  });
}

describe("collections store", () => {
  beforeEach(() => {
    installMemoryStorage();
    _resetCollectionsForTest();
  });

  it("toggles quick collection in batch and removes when all are already present", () => {
    expect(toggleQuickCollection(["/a/1.NEF", "/b/2.NEF"])).toEqual({ added: 2, removed: 0 });
    expect(getCollections().quick).toEqual(["/a/1.NEF", "/b/2.NEF"]);

    // Mixed selection adds only missing ones
    expect(toggleQuickCollection(["/a/1.NEF", "/c/3.NEF"])).toEqual({ added: 1, removed: 0 });
    expect(getCollections().quick).toEqual(["/a/1.NEF", "/b/2.NEF", "/c/3.NEF"]);

    // All already present -> removes them
    expect(toggleQuickCollection(["/a/1.NEF", "/c/3.NEF"])).toEqual({ added: 0, removed: 2 });
    expect(getCollections().quick).toEqual(["/b/2.NEF"]);
  });

  it("saves quick collection to a named collection with optional clear", () => {
    toggleQuickCollection(["/d1/a.NEF", "/d2/b.NEF"]);
    const saved = saveQuickAsNamed("澳洲精选", true);
    expect(saved.name).toBe("澳洲精选");
    expect(saved.paths).toEqual(["/d1/a.NEF", "/d2/b.NEF"]);
    expect(getCollections().quick).toEqual([]);
    expect(getCollectionPaths(saved.id)).toEqual(["/d1/a.NEF", "/d2/b.NEF"]);
  });

  it("supports creating, renaming, adding, removing, and deleting named collections", () => {
    const col = createNamedCollection("测试", ["/a/1.NEF"]);
    expect(addToNamedCollection(col.id, ["/a/1.NEF", "/b/2.NEF"])).toBe(1);
    renameNamedCollection(col.id, "参赛投稿");
    expect(getCollections().named[0].name).toBe("参赛投稿");
    expect(removeFromNamedCollection(col.id, ["/a/1.NEF"])).toBe(1);
    expect(getCollectionPaths(col.id)).toEqual(["/b/2.NEF"]);
    deleteNamedCollection(col.id);
    expect(getCollections().named).toEqual([]);
    clearQuickCollection();
    expect(getCollectionPaths(QUICK_COLLECTION_ID)).toEqual([]);
  });

  it("resolves entry paths for both folders and virtual collections", () => {
    expect(isCollectionRoot("collection://quick")).toBe(true);
    expect(collectionIdOfRoot("collection://col-1")).toBe("col-1");
    expect(fullPathOfEntry("collection://quick", "/Volumes/SSD/a.NEF")).toBe("/Volumes/SSD/a.NEF");
    expect(fullPathOfEntry("/Volumes/SSD/birds", "sub/a.NEF")).toBe("/Volumes/SSD/birds/sub/a.NEF");
  });
});

describe("photos that were moved", () => {
  beforeEach(() => {
    installMemoryStorage();
    _resetCollectionsForTest();
  });

  it("follows them in every collection, keeping the order", () => {
    toggleQuickCollection(["/d/A.NEF", "/d/B.NEF", "/d/C.NEF"]);
    const col = createNamedCollection("Best", ["/d/B.NEF"]);
    movePhotosInCollections([["/d/B.NEF", "/d/Robin/B.NEF"], ["/d/X.NEF", "/d/Y.NEF"]]);
    expect(getCollections().quick).toEqual(["/d/A.NEF", "/d/Robin/B.NEF", "/d/C.NEF"]);
    expect(getCollectionPaths(col.id)).toEqual(["/d/Robin/B.NEF"]);
  });

  it("handles swapped names, Windows paths and a target already listed", () => {
    toggleQuickCollection(["C:/d/A.NEF", "C:/d/B.NEF"]);
    movePhotosInCollections([["C:\\d\\A.NEF", "C:\\d\\B.NEF"], ["C:\\d\\B.NEF", "C:\\d\\A.NEF"]]);
    expect(getCollections().quick).toEqual(["C:/d/B.NEF", "C:/d/A.NEF"]);
    movePhotosInCollections([["C:/d/B.NEF", "C:/d/A.NEF"]]);
    expect(getCollections().quick).toEqual(["C:/d/A.NEF"]);
  });

  it("changes nothing when no photo is listed", () => {
    toggleQuickCollection(["/d/A.NEF"]);
    const before = getCollections();
    movePhotosInCollections([["/d/Z.NEF", "/d/Q.NEF"]]);
    expect(getCollections()).toBe(before);
  });
});
