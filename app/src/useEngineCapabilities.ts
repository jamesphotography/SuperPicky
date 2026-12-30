import { useCallback, useEffect, useState } from "react";
import { superpickyProbe, type SuperPickyProbeStatus } from "./api";
import { getSuperPickyConfig } from "./superpickyRunner";

/**
 * 进程级引擎能力缓存与 React Hook：同一进程内只在需要时向内置选片引擎探测一次
 * `version --json`，成功后缓存能力列表；失败或未就绪时不锁死，调用 retry() 可重试。
 * 供实验室导出、识鸟面板、鸟名查询三处共用，互不干扰。
 *
 * Process-wide engine capabilities cache and React hook: probes the embedded
 * engine once on demand, caches `capabilities` when ready, and allows retrying
 * after a failure. Shared by Labs export, BirdID panel and Bird-name lookup.
 */

interface CapabilitiesState {
  capabilities: string[];
  probed: boolean;
  ready: boolean;
}

const INITIAL_STATE: CapabilitiesState = { capabilities: [], probed: false, ready: false };

let cached: CapabilitiesState = INITIAL_STATE;
let inFlight: Promise<CapabilitiesState> | null = null;
const listeners = new Set<(s: CapabilitiesState) => void>();

function notify(next: CapabilitiesState): void {
  cached = next;
  for (const fn of listeners) fn(next);
}

/**
 * 触发一次能力探测（已就绪则直接复用缓存；已有探测在进行时复用同一 Promise）。
 * Trigger one capability probe (returns cached result when ready; shares any in-flight request).
 *
 * @param probeFn - 可选注入探测函数，便于测试 / Optional probe function for tests.
 * @returns 最新能力状态 / The resulting capabilities state.
 */
export function probeEngineCapabilities(
  probeFn: () => Promise<SuperPickyProbeStatus> = () => superpickyProbe(getSuperPickyConfig()),
): Promise<CapabilitiesState> {
  if (cached.ready) return Promise.resolve(cached);
  if (inFlight) return inFlight;
  inFlight = probeFn()
    .then((res) => {
      const next: CapabilitiesState =
        res.status === "ready"
          ? { capabilities: res.capabilities, probed: true, ready: true }
          : { capabilities: [], probed: true, ready: false };
      notify(next);
      return next;
    })
    .catch(() => {
      const next: CapabilitiesState = { capabilities: [], probed: true, ready: false };
      notify(next);
      return next;
    })
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
}

/** 上次探测失败才值得再试 / Worth another try only after a failed probe. */
export function shouldRetryProbe(state: CapabilitiesState): boolean {
  return state.probed && !state.ready;
}

/** 仅用于测试重置模块级缓存。Reset module-level cache (tests only). */
export function _resetEngineCapabilitiesCache(): void {
  cached = INITIAL_STATE;
  inFlight = null;
  listeners.clear();
}

/**
 * 订阅内置选片引擎的能力列表。仅当 `enabled` 为真且尚未就绪时才发起探测。
 * Subscribe to the embedded engine's capabilities. Probes only when `enabled`
 * is true and not yet ready.
 *
 * @param enabled - 为 false 时不主动探测（仍可读取已有缓存）/ When false, skips probing (still reflects cache).
 * @returns 能力列表、是否已探测、是否就绪、判断函数与重试回调 / Capabilities, probed/ready flags, `has()`, and `retry()`.
 */
export function useEngineCapabilities(enabled = true): {
  capabilities: string[];
  probed: boolean;
  ready: boolean;
  has: (capability: string) => boolean;
  retry: () => void;
} {
  const [state, setState] = useState<CapabilitiesState>(cached);

  useEffect(() => {
    listeners.add(setState);
    setState(cached);
    return () => {
      listeners.delete(setState);
    };
  }, []);

  useEffect(() => {
    if (!enabled || cached.ready || cached.probed) return;
    void probeEngineCapabilities();
  }, [enabled]);

  const retry = useCallback(() => {
    if (cached.ready) return;
    cached = INITIAL_STATE;
    void probeEngineCapabilities();
  }, []);

  const has = useCallback(
    (capability: string) => state.capabilities.includes(capability),
    [state.capabilities],
  );

  return {
    capabilities: state.capabilities,
    probed: state.probed,
    ready: state.ready,
    has,
    retry,
  };
}
