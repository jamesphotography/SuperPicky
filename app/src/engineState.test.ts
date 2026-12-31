import { describe, expect, it } from "vitest";
import type { SuperPickyProbeStatus } from "./api";
import { engineState, probeDetail, scanErrors } from "./engineState";

const broken: SuperPickyProbeStatus = { status: "needsUpgrade", path: "C:\\e.exe", detail: "exit code: 0xc0000135" };

describe("engineState", () => {
  it("is never ready when the version check failed", () => {
    expect(engineState(broken, { phase: "ready", warmed: ["cull"] })).toBe("unavailable");
  });

  it("tells a failed warm-up from a ready engine", () => {
    expect(engineState(null, { phase: "ready", warmed: [], error: "cull: no DLL" })).toBe("failed");
    expect(engineState(null, { phase: "ready", warmed: ["cull"], error: null })).toBe("ready");
    expect(engineState(null, { phase: "warming", warmed: [], error: "old" })).toBe("warming");
  });

  it("says nothing before the engine started", () => {
    expect(engineState(null, null)).toBeNull();
    expect(engineState(null, { phase: "stopped", warmed: [] })).toBeNull();
  });
});

describe("error details", () => {
  it("shows what the version check failed on", () => {
    expect(probeDetail(broken)).toBe("exit code: 0xc0000135");
    expect(probeDetail({ status: "notInstalled", path: "C:\\e.exe" })).toBe("C:\\e.exe");
    expect(probeDetail(null)).toBe("");
  });

  it("lists failed folders, each reason once", () => {
    const text = scanErrors([
      { dir: "E:/a", error: "boom" },
      { dir: "E:/ok", error: null },
      { dir: "E:/b", error: "boom" },
      { dir: "E:/c", error: "other" },
    ]);
    expect(text).toBe("E:/a\nE:/b\nboom\n\nE:/c\nother");
    expect(scanErrors([{ dir: "E:/ok", error: null }])).toBe("");
  });
});
