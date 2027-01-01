import { describe, expect, it } from "vitest";
import { appendLog, consoleLines, formatElapsed, logLevel, runCovers } from "./spRunLog";

describe("appendLog", () => {
  it("keeps only the newest lines", () => {
    let lines = appendLog([], { level: "info", message: "a" }, 2);
    lines = appendLog(lines, { level: "info", message: "b" }, 2);
    lines = appendLog(lines, { level: "warning", message: "c" }, 2);
    expect(lines.map((l) => l.message)).toEqual(["b", "c"]);
  });

  it("does not mutate the input", () => {
    const first = [{ level: "info" as const, message: "a" }];
    appendLog(first, { level: "info", message: "b" });
    expect(first).toHaveLength(1);
  });
});

describe("logLevel / formatElapsed", () => {
  it("maps engine levels", () => {
    expect(logLevel("success")).toBe("success");
    expect(logLevel("info")).toBe("info");
    expect(logLevel("debug")).toBe("info");
  });

  it("formats seconds", () => {
    expect(formatElapsed(0)).toBe("0:00");
    expect(formatElapsed(65)).toBe("1:05");
    expect(formatElapsed(3725)).toBe("1:02:05");
  });
});

describe("consoleLines", () => {
  const line = (message: string) => ({ level: "info" as const, message });
  const runA = { dir: "/a", running: false, log: [line("run a")] };

  it("shows the run's own log for the folder it culled", () => {
    expect(consoleLines(runA, "/a", { dir: "/a", lines: [line("old a")] })).toEqual([line("run a")]);
  });

  it("shows a previously culled folder's saved log", () => {
    expect(consoleLines(null, "/b", { dir: "/b", lines: [line("old b")] })).toEqual([line("old b")]);
    expect(consoleLines(runA, "/b", { dir: "/b", lines: [line("old b")] })).toEqual([line("old b")]);
  });

  it("never replaces the live log while a run is going", () => {
    const live = { ...runA, running: true };
    expect(consoleLines(live, "/b", { dir: "/b", lines: [line("old b")] })).toEqual([line("run a")]);
  });

  it("does not show another folder's saved log, and keeps the last run when there is none", () => {
    expect(consoleLines(null, "/b", { dir: "/c", lines: [line("old c")] })).toEqual([]);
    expect(consoleLines(runA, "/b", { dir: "/b", lines: [] })).toEqual([line("run a")]);
  });

  it("a queue covers every folder that was in it", () => {
    const queue = { ...runA, queue: { items: [{ dir: "/a" }, { dir: "/b" }] } };
    expect(runCovers(queue, "/b")).toBe(true);
    expect(runCovers(queue, "/c")).toBe(false);
    expect(runCovers(null, "/a")).toBe(false);
  });
});
