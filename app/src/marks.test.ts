import { expect, test, vi } from "vitest";

const events: string[] = [];

vi.mock("./api", () => ({
  loadMarks: vi.fn(async () => []),
  saveMark: vi.fn(async (_gen: number, idx: number, mark: { rating: number }) => {
    await new Promise((r) => setTimeout(r, 25));
    events.push(`saved:${idx}:${mark.rating}`);
  }),
}));

import { flushMarks, openMarks, updateMark } from "./marks";

test("flushMarks waits for queued XMP writes before move runs", async () => {
  events.length = 0;
  await openMarks(1);
  updateMark(0, { rating: 5 });
  await flushMarks();
  events.push("moved:0");
  expect(events).toEqual(["saved:0:5", "moved:0"]);
});
