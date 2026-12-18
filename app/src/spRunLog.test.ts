import { describe, expect, it } from "vitest";
import { appendLog, formatElapsed, logLevel } from "./spRunLog";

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
