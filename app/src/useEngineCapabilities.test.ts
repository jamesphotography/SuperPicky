import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SuperPickyProbeStatus } from "./api";
import { _resetEngineCapabilitiesCache, probeEngineCapabilities, shouldRetryProbe } from "./useEngineCapabilities";

describe("probeEngineCapabilities", () => {
  beforeEach(() => {
    _resetEngineCapabilitiesCache();
  });

  it("probes once and caches capabilities when ready", async () => {
    const probe = vi.fn<() => Promise<SuperPickyProbeStatus>>().mockResolvedValue({
      status: "ready",
      version: "5.0.0",
      api: 1,
      capabilities: ["report", "identify-json", "species-search"],
      program: "engine",
      prefixArgs: [],
    });

    const [a, b] = await Promise.all([probeEngineCapabilities(probe), probeEngineCapabilities(probe)]);
    const c = await probeEngineCapabilities(probe);

    expect(probe).toHaveBeenCalledTimes(1);
    expect(a.ready).toBe(true);
    expect(b.capabilities).toEqual(["report", "identify-json", "species-search"]);
    expect(c.capabilities).toEqual(["report", "identify-json", "species-search"]);
  });

  it("allows retrying after a failed probe", async () => {
    const probe = vi
      .fn<() => Promise<SuperPickyProbeStatus>>()
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValueOnce({
        status: "ready",
        version: "5.0.0",
        api: 1,
        capabilities: ["identify-json"],
        program: "engine",
        prefixArgs: [],
      });

    const first = await probeEngineCapabilities(probe);
    expect(first.ready).toBe(false);
    expect(first.capabilities).toEqual([]);

    const second = await probeEngineCapabilities(probe);
    expect(second.ready).toBe(true);
    expect(second.capabilities).toEqual(["identify-json"]);
    expect(probe).toHaveBeenCalledTimes(2);
  });

  it("retries when asked again after a failure, but not while ready or in flight", () => {
    expect(shouldRetryProbe({ capabilities: [], probed: true, ready: false })).toBe(true);
    expect(shouldRetryProbe({ capabilities: [], probed: false, ready: false })).toBe(false);
    expect(shouldRetryProbe({ capabilities: ["animate"], probed: true, ready: true })).toBe(false);
  });
});
