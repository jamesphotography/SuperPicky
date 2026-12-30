import type { SuperPickyProbeStatus, SuperPickyWorkerStatus } from "./api";

/** 控制台右上角显示的引擎状态 / The engine state shown at the console's top right. */
export type EngineState = "unavailable" | "warming" | "failed" | "ready" | null;

/**
 * 引擎现在能不能用；`null` 表示没有可说的（还没启动）。版本检查没通过时，常驻进程活着也不算就绪。
 * Whether the engine can be used now; `null` when there is nothing to say (not started). An
 * engine that failed the version check is not ready, even with a resident process alive.
 */
export function engineState(
  probe: SuperPickyProbeStatus | null,
  worker: SuperPickyWorkerStatus | null | undefined,
): EngineState {
  if (probe && probe.status !== "ready") return "unavailable";
  if (!worker || worker.phase === "stopped") return null;
  if (worker.phase === "warming") return "warming";
  return worker.error ? "failed" : "ready";
}

/** 版本检查失败的具体原因，给用户看和复制 / What the version check failed on, to show and copy. */
export function probeDetail(probe: SuperPickyProbeStatus | null): string {
  if (!probe || probe.status === "ready") return "";
  return probe.status === "notInstalled" ? probe.path : probe.detail;
}

/**
 * 扫描失败的文件夹和原因；同一原因的文件夹排在一起，原因只写一次。
 * The folders that could not be scanned and why; folders with the same reason share one entry.
 */
export function scanErrors(entries: { dir: string; error: string | null }[]): string {
  const byError = new Map<string, string[]>();
  for (const { dir, error } of entries) {
    if (error) byError.set(error, [...(byError.get(error) ?? []), dir]);
  }
  return [...byError].map(([error, dirs]) => `${dirs.join("\n")}\n${error}`).join("\n\n");
}
