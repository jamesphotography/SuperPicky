import { expect, test, vi } from "vitest";

const calls: string[][] = [];
vi.mock("./api", () => ({
  thumbCacheFolders: (dirs: string[]) => {
    calls.push(dirs);
    return Promise.resolve(dirs.map((d) => ({ cached: d.endsWith("2025") ? 1 : 0, total: null })));
  },
}));

test("every requested folder gets its counts, across batches", async () => {
  vi.useFakeTimers();
  const { requestFolderCache, peekFolderCache } = await import("./folderCache");
  requestFolderCache("/V/2025");
  await vi.advanceTimersByTimeAsync(60);
  requestFolderCache("/V/1904");
  requestFolderCache("/V/2005");
  await vi.advanceTimersByTimeAsync(60);
  expect(peekFolderCache("/V/2025")).toEqual({ cached: 1, total: null });
  expect(peekFolderCache("/V/1904")).toEqual({ cached: 0, total: null });
  expect(peekFolderCache("/V/2005")).toEqual({ cached: 0, total: null });
  vi.useRealTimers();
});
