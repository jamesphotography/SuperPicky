import { beforeEach, expect, test, vi } from "vitest";
import type { Opened } from "./api";

const invoke = vi.hoisted(() => vi.fn(async (_cmd: string, _args: { before: string[] }) => null));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

import { fullPathOfEntry, isVirtualRoot } from "./collections";
import { indexForFile, selectionForFiles } from "./openFile";
import { folderRoots, insideFolder, spansFolders } from "./review";
import { openSpecies, rememberSpecies, speciesOfRoot, type SpeciesView } from "./speciesView";

const view: SpeciesView = {
  key: "name:robin",
  title: "Robin",
  query: { sort: "newest", year: null, place: null, flying: false, collapse: false },
  dir: "/p/a",
};
const entry = (rel: string) => ({ rel, size: 1, mtime: 1, ext: "nef", sidecars: [], hasDop: false, isVideo: false });
const opened = (root: string): Opened => ({
  generation: 1,
  root,
  kind: null,
  entries: ["/p/a/2star/A.NEF", "/p/b/A.NEF"].map(entry),
  listMs: 0,
  species: { dirs: ["/p/a", "/p/b"], chosen: null },
});

beforeEach(() => invoke.mockClear());

test("a species opens under a virtual root of full paths", () => {
  const root = rememberSpecies(view);
  expect(isVirtualRoot(root)).toBe(true);
  expect(fullPathOfEntry(root, "/p/b/A.NEF")).toBe("/p/b/A.NEF");
  expect(speciesOfRoot(root)).toBe(view);
  expect(speciesOfRoot("/p/a")).toBeNull();
});

test("the clicked photo is found among same-named ones", () => {
  const cur = opened(rememberSpecies(view));
  expect(indexForFile(cur.entries, cur.root, "/p/b/A.NEF")).toBe(1);
  expect(selectionForFiles(cur.entries, cur.root, ["/p/b/A.NEF"])?.active).toBe(1);
  expect(indexForFile(cur.entries, cur.root, "/p/c/A.NEF")).toBeNull();
});

test("changes in any of its folders concern it", () => {
  const cur = opened(rememberSpecies(view));
  expect(spansFolders(cur)).toBe(true);
  expect(folderRoots(cur)).toEqual(["/p/a", "/p/b"]);
  expect(insideFolder("/p/b/3star", cur, false)).toBe(true);
  expect(insideFolder("/p/c", cur, false)).toBe(false);
});

test("only a refresh of the same species keeps the order", async () => {
  const root = rememberSpecies(view);
  await openSpecies(root, view, opened(root), false);
  expect(invoke.mock.calls[0][1].before).toEqual(["/p/a/2star/A.NEF", "/p/b/A.NEF"]);
  await openSpecies(root, view, opened("/p/a"), false);
  expect(invoke.mock.calls[1][1].before).toEqual([]);
});
