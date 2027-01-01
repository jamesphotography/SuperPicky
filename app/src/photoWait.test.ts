import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PhotoWait } from "./photoWait";

describe("waiting for an opened photo", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  const start = () => {
    const wait = new PhotoWait();
    const lines: string[] = [];
    const go = vi.fn();
    void wait.report(3, 0, "opened", (line) => void lines.push(line)).then(go);
    return { wait, lines, go };
  };

  it("reports a photo that shows in time and lets the caller go on", async () => {
    const { wait, lines, go } = start();
    await vi.advanceTimersByTimeAsync(500);
    wait.shown(3, 0);
    await vi.advanceTimersByTimeAsync(5000);
    expect(lines).toEqual(["photo shown (opened): 500 ms"]);
    expect(go).toHaveBeenCalledTimes(1);
  });

  it("lets the caller go on after 2 s and still reports the photo when it shows later", async () => {
    const { wait, lines, go } = start();
    await vi.advanceTimersByTimeAsync(2000);
    expect(go).toHaveBeenCalledTimes(1);
    expect(lines).toEqual(["photo not shown after 2 s (opened)"]);
    await vi.advanceTimersByTimeAsync(1500);
    wait.shown(3, 0);
    wait.shown(3, 0);
    expect(lines[1]).toBe("photo shown (opened): 3500 ms");
    expect(lines).toHaveLength(2);
  });

  it("follows the photo into the listing of its folder", async () => {
    const { wait, lines } = start();
    await vi.advanceTimersByTimeAsync(2500);
    wait.follow({ generation: 3, idx: 0 }, { generation: 4, idx: 7 });
    wait.shown(4, 0);
    expect(lines).toHaveLength(1);
    wait.shown(4, 7);
    expect(lines[1]).toBe("photo shown (opened): 2500 ms");
  });

  it("ignores other photos, and a photo that another one has replaced", async () => {
    const { wait, lines, go } = start();
    wait.shown(3, 1);
    wait.shown(2, 0);
    expect(lines).toEqual([]);
    void wait.report(5, 0, "opened", (line) => void lines.push(line));
    wait.shown(3, 0);
    expect(lines).toEqual([]);
    await vi.advanceTimersByTimeAsync(2000);
    expect(go).toHaveBeenCalledTimes(1);
  });

  it("counts from the moment the photo was asked for", async () => {
    const wait = new PhotoWait();
    const line = vi.fn();
    const asked = performance.now();
    await vi.advanceTimersByTimeAsync(300);
    void wait.report(1, 0, "opened", line, asked);
    await vi.advanceTimersByTimeAsync(200);
    wait.shown(1, 0);
    expect(line).toHaveBeenCalledWith("photo shown (opened): 500 ms");
  });
});
