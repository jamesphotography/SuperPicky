import { expect, test, vi } from "vitest";
import type { StoredMark } from "./api";

const events: string[] = [];
let refreshResponse: [number, StoredMark][] = [];

vi.mock("./api", () => ({
  loadMarks: vi.fn(async () => []),
  saveMark: vi.fn(async (_gen: number, idx: number, mark: { rating: number }) => {
    await new Promise((r) => setTimeout(r, 25));
    events.push(`saved:${idx}:${mark.rating}`);
  }),
  marksRefreshChanged: vi.fn(async () => {
    events.push("refresh");
    return refreshResponse;
  }),
}));

import { flushMarks, getMark, openMarks, refreshChangedMarks, updateMark } from "./marks";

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
