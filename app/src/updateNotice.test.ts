import { afterEach, describe, expect, it, vi } from "vitest";
import type { UpdateCheckResult } from "./api";
import { loadSettings } from "./settings";
import { versionToAnnounce } from "./updateNotice";

const result = (patch: Partial<UpdateCheckResult> = {}): UpdateCheckResult => ({
  currentVersion: "5.0.1",
  latestVersion: "5.0.2",
  hasUpdate: true,
  downloadUrl: "https://superpicky.app/#download",
  releaseNotes: null,
  updatePackage: null,
  error: null,
  ...patch,
});

describe("versionToAnnounce", () => {
  it("announces a newer version", () => {
    expect(versionToAnnounce(result(), "")).toBe("5.0.2");
  });
  it("stays silent when up to date or when the check failed", () => {
    expect(versionToAnnounce(result({ hasUpdate: false }), "")).toBeNull();
    expect(versionToAnnounce(result({ hasUpdate: false, latestVersion: null, error: "offline" }), "")).toBeNull();
  });
  it("stays silent for the version the user dismissed, but not for the next one", () => {
    expect(versionToAnnounce(result(), "5.0.2")).toBeNull();
    expect(versionToAnnounce(result({ latestVersion: "5.0.3" }), "5.0.2")).toBe("5.0.3");
  });
});

describe("autoCheckUpdates setting", () => {
  afterEach(() => vi.unstubAllGlobals());
  const stored = (value: object) =>
    vi.stubGlobal("localStorage", { getItem: () => JSON.stringify(value), setItem: () => {} });

  it("is on for users upgrading from a version without it", () => {
    stored({ theme: "dark" });
    expect(loadSettings().autoCheckUpdates).toBe(true);
    expect(loadSettings().dismissedUpdate).toBe("");
  });
  it("stays off once turned off", () => {
    stored({ autoCheckUpdates: false });
    expect(loadSettings().autoCheckUpdates).toBe(false);
  });
});
