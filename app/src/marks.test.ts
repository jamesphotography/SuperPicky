import { expect, test, vi } from "vitest";
import type { StoredMark } from "./api";

const events: string[] = [];
let refreshResponse: [number, StoredMark][] = [];
let loadResponse: (StoredMark | null)[] = [];
const saved: StoredMark[] = [];

vi.mock("./api", () => ({
  loadMarks: vi.fn(async () => loadResponse),
  saveMark: vi.fn(async (_gen: number, idx: number, mark: StoredMark) => {
    await new Promise((r) => setTimeout(r, 25));
    events.push(`saved:${idx}:${mark.rating}`);
    saved.push({ ...mark });
  }),
  marksRefreshChanged: vi.fn(async () => {
    events.push("refresh");
    return refreshResponse;
  }),
}));

import { flushMarks, getMark, openMarks, refreshChangedMarks, resetMarks, setMarkChangeHandler, setRatingChangeHandler, setRatingClearsFlag, setSuperPickyRatings, toggleLabel, updateMark } from "./marks";

test("flushMarks waits for queued XMP writes before move runs", async () => {
  events.length = 0;
  await openMarks(1);
  updateMark(0, { rating: 5 });
  await flushMarks();
  events.push("moved:0");
  expect(events).toEqual(["saved:0:5", "moved:0"]);
});

test("refreshChangedMarks flushes writes first and applies external updates", async () => {
  events.length = 0;
  refreshResponse = [
    [1, { rating: 4, flag: "pick", label: "blue" }],
    [0, { rating: 0, flag: null, label: null }],
  ];
  await openMarks(2);
  updateMark(0, { rating: 3 });
  const count = await refreshChangedMarks(2);
  expect(count).toBe(2);
  expect(events).toEqual(["saved:0:3", "refresh"]);
  expect(getMark(1)).toEqual({ rating: 4, flag: "pick", label: "blue" });
  expect(getMark(0)).toEqual({ rating: 0, flag: null, label: null });
});

// SuperPicky with "write rating" off: sidecars carry a label but no xmp:Rating.
// Birdsville shows SuperPicky's star there, and never writes it into the file.
test("unrated files show the SuperPicky rating until the user rates them", async () => {
  loadResponse = [
    { rating: 0, flag: null, label: "red", noRating: true }, // SuperPicky sidecar, no rating
    null, // no XMP at all
    { rating: 0, flag: null, label: null }, // explicit xmp:Rating="0": user cleared it
    { rating: 2, flag: null, label: null }, // user's own rating wins
  ];
  await openMarks(10);
  setSuperPickyRatings(10, [3, 2, 3, 5]);
  expect(getMark(0)).toMatchObject({ rating: 3, label: "red" });
  expect(getMark(1).rating).toBe(2);
  expect(getMark(2).rating).toBe(0);
  expect(getMark(3).rating).toBe(2);

  // A label change keeps the file unrated (the backend then leaves xmp:Rating alone).
  saved.length = 0;
  updateMark(0, { label: "green" });
  await flushMarks();
  expect(saved[0]).toMatchObject({ label: "green", noRating: true });
  expect(getMark(0)).toMatchObject({ rating: 3, label: "green" });

  // Rating it, 0 included, makes it the user's own: written, SuperPicky no longer shown.
  updateMark(0, { rating: 0 });
  await flushMarks();
  expect(saved[1]).toMatchObject({ rating: 0, noRating: false });
  expect(getMark(0).rating).toBe(0);
  loadResponse = [];
});

test("SuperPicky ratings only apply to their own folder and never exceed 5 or go below 0", async () => {
  loadResponse = [null, null];
  await openMarks(11);
  setSuperPickyRatings(10, [4, 4]); // stale folder
  expect(getMark(0).rating).toBe(0);
  setSuperPickyRatings(11, [-1, 9]);
  expect(getMark(0).rating).toBe(0);
  expect(getMark(1).rating).toBe(5);
  resetMarks(12);
  expect(getMark(1).rating).toBe(0);
  loadResponse = [];
});

test("getMark returns a stable object between changes", async () => {
  loadResponse = [null];
  await openMarks(13);
  setSuperPickyRatings(13, [3]);
  expect(getMark(0)).toBe(getMark(0));
  loadResponse = [];
});

// The SuperPicky write-back listens here: every rating change, and only those.
test("rating changes reach the rating handler, other marks do not", async () => {
  await openMarks(30);
  const seen: [number, number, number][] = [];
  setRatingChangeHandler((gen, idx, rating) => seen.push([gen, idx, rating]));
  updateMark(0, { rating: 4 });
  updateMark(1, { flag: "pick" });
  toggleLabel(2, "red");
  updateMark(3, { rating: 0 });
  setRatingChangeHandler(null);
  updateMark(4, { rating: 2 });
  await flushMarks();
  expect(seen).toEqual([
    [30, 0, 4],
    [30, 3, 0],
  ]);
});

test("a changed rating clears the flag where SuperPicky manages the photo", async () => {
  saved.length = 0;
  await openMarks(31);
  // Items 0-2 are SuperPicky photos; 3 is not.
  setRatingClearsFlag((idx) => idx < 3);
  updateMark(0, { flag: "pick" });
  updateMark(0, { rating: 4 });
  updateMark(1, { flag: "reject", rating: 2 });
  updateMark(1, { rating: 2 }); // same rating: SuperPicky does nothing, keep the flag
  updateMark(2, { flag: "pick" });
  updateMark(2, { rating: 3, flag: "pick" }); // an explicit flag wins
  updateMark(3, { flag: "pick" });
  updateMark(3, { rating: 5 });
  setRatingClearsFlag(null);
  await flushMarks();
  expect(getMark(0).flag).toBeNull();
  expect(getMark(1).flag).toBe("reject");
  expect(getMark(2).flag).toBe("pick");
  expect(getMark(3).flag).toBe("pick");
  expect(saved[saved.length - 1]).toMatchObject({ rating: 5, flag: "pick" });
});

// A double-clicked photo is item 0 of its own listing until its folder has been read.
test("a star set while the folder is still being read stays on that photo", async () => {
  loadResponse = [null];
  await openMarks(100);
  updateMark(0, { rating: 3 });
  await flushMarks();
  resetMarks(101, { from: 0, to: 2 });
  expect(getMark(2).rating).toBe(3); // no blank moment before the XMP files are read
  expect(getMark(0)).toEqual({ rating: 0, flag: null, label: null, noRating: true });
  loadResponse = [null, null, { rating: 3, flag: null, label: null }];
  await openMarks(101);
  expect(getMark(2).rating).toBe(3);
  expect(getMark(0).rating).toBe(0);
});

test("tells about every mark the user sets, not about loaded ones", async () => {
  const told: [number, number][] = [];
  setMarkChangeHandler((gen, idx) => told.push([gen, idx]));
  loadResponse = [{ rating: 3, flag: null, label: null }];
  await openMarks(90);
  updateMark(1, { flag: "reject" });
  updateMark(2, { rating: 4 });
  toggleLabel(0, "red");
  setMarkChangeHandler(null);
  updateMark(3, { rating: 1 });
  await flushMarks();
  loadResponse = [];
  expect(told).toEqual([[90, 1], [90, 2], [90, 0]]);
});
