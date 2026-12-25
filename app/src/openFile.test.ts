import { expect, test } from "vitest";
import type { Entry, OpenRequest } from "./api";
import { indexForFile, OpenQueue, selectionForFiles } from "./openFile";

const entry = (rel: string, sidecars: string[] = []) =>
  ({ rel, ext: rel.slice(rel.lastIndexOf(".") + 1).toLowerCase(), sidecars }) as Entry;
const entries = [entry("A.NEF", ["jpg"]), entry("A.tif"), entry("鸟 1.CR3"), entry("sub/B.NEF"), entry("B.jpg")];
const at = (file: string, root = "/照片/12 月") => indexForFile(entries, root, file);

test("a RAW, its paired JPG and other spellings of the extension are one item", () => {
  expect(at("/照片/12 月/A.NEF")).toBe(0);
  expect(at("/照片/12 月/A.JPG")).toBe(0);
  expect(at("/照片/12 月/A.jpg")).toBe(0);
  expect(at("/照片/12 月/A.nef")).toBe(0);
  expect(at("/照片/12 月/鸟 1.cr3")).toBe(2);
});

test("a finished TIFF next to the RAW is its own item", () => {
  expect(at("/照片/12 月/A.tif")).toBe(1);
  expect(at("/照片/12 月/A.TIF")).toBe(1);
});

test("null when the photo is not listed or is in another folder", () => {
  expect(at("/照片/12 月/C.NEF")).toBeNull();
  expect(at("/照片/12 月/A.png")).toBeNull();
  expect(at("/别处/A.NEF")).toBeNull();
  expect(at("/照片/12 月/B.NEF")).toBeNull();
});

test("Windows paths and drive roots", () => {
  expect(at("D:\\照片\\A.JPG", "D:\\照片")).toBe(0);
  expect(at("D:\\A.NEF", "D:\\")).toBe(0);
  expect(at("/Volumes/CARD/A.NEF", "/Volumes/CARD/")).toBe(0);
});

test("composed and decomposed file names match", () => {
  expect(indexForFile([entry("Caf\u00e9.NEF")], "/p", "/p/Cafe\u0301.NEF")).toBe(0);
});

test("the first photo is current, the others are selected with it, unlisted ones are skipped", () => {
  const files = ["/p/B.jpg", "/p/gone.NEF", "/p/A.JPG", "/p/A.NEF"];
  const s = selectionForFiles(entries, "/p", files)!;
  expect(s.active).toBe(4);
  expect([...s.set]).toEqual([4, 0]);
  expect(selectionForFiles(entries, "/p", ["/p/gone.NEF"])).toBeNull();
});

const req = (path: string, files: string[] = []): OpenRequest => ({ path, superpicky: false, files });

test("while busy requests wait; afterwards only the latest runs", () => {
  const q = new OpenQueue();
  let busy = true;
  const run: OpenRequest[] = [];
  const submit = (r: OpenRequest) => q.submit(r, busy, (x) => run.push(x));
  expect(submit(req("/a", ["/a/1.NEF"]))).toBe("queued");
  expect(submit(req("/b"))).toBe("queued");
  q.drain(busy, (x) => run.push(x));
  expect(run).toEqual([]);
  busy = false;
  q.drain(busy, (x) => run.push(x));
  q.drain(busy, (x) => run.push(x));
  expect(run).toEqual([req("/b")]);
  expect(submit(req("/c"))).toBe("ran");
  expect(run).toEqual([req("/b"), req("/c")]);
});

test("a request that runs at once drops an older waiting one", () => {
  const q = new OpenQueue();
  const run: string[] = [];
  q.submit(req("/old"), true, (r) => run.push(r.path));
  q.submit(req("/new"), false, (r) => run.push(r.path));
  q.drain(false, (r) => run.push(r.path));
  expect(run).toEqual(["/new"]);
});

test("later photos of the batch join the waiting request", () => {
  const q = new OpenQueue();
  const run: OpenRequest[] = [];
  expect(q.add({ path: "/a", files: ["/a/2.NEF"] })).toBe(false);
  q.submit(req("/a", ["/a/1.NEF"]), true, (r) => run.push(r));
  expect(q.add({ path: "/b", files: ["/b/2.NEF"] })).toBe(false);
  expect(q.add({ path: "/a", files: ["/a/2.NEF"] })).toBe(true);
  q.drain(false, (r) => run.push(r));
  expect(run).toEqual([req("/a", ["/a/1.NEF", "/a/2.NEF"])]);
});
