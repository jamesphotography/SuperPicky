/**
 * 导入后自动选鸟的规划（无 React）：每个文件夹做什么，什么时候不该自己开始。
 * 这里绝不产生「重置重选」，所以不用 `planStart`：那是给用户点「开始」用的，
 * 全部选过时会提议重选。
 *
 * Planning for the cull that follows an import (no React). It never plans a rerun, which is why it
 * does not use `planStart`: that one serves the Start button and offers a rerun when all is done.
 */
import type { IngestReport, SuperPickyPlan } from "./api";
import {
  folderAction,
  folderState,
  shareChange,
  type SpFolderAction,
  type SpQueueItem,
  type SpSharedOptions,
} from "./spQueue";

export type AutoCullAction = Exclude<SpFolderAction, "reprocess">;
export type AutoCullItem = SpQueueItem & { action: AutoCullAction };

/** 为什么交给用户决定 / Why it is left to the user. */
export type AutoCullReason =
  /** 不建日期子目录，根目录里可能有很多旧照片 / No date folders: the root may hold many older photos. */
  | "flat"
  /** 已有选鸟在跑 / Another cull is running. */
  | "busy"
  /** 引擎没就绪，或读不出设置、计划 / Engine not ready, or its settings or plan unreadable. */
  | "engine"
  /** 旧照片用的是另一套评星标准 / The older stars follow another standard. */
  | "standards"
  /** 引擎拒绝这个文件夹 / The engine refuses the folder. */
  | "folder";

export type AutoCullResult =
  | { kind: "started"; photos: number }
  /** 没有需要选的照片 / Nothing left to cull. */
  | { kind: "nothing" }
  | { kind: "workbench"; reason: AutoCullReason };

/**
 * 导入结束后要不要选鸟：没有新照片就不选；导入不完整时先问用户。
 * Whether to cull after an import: not without new photos, and only when asked after an incomplete one.
 */
export function importVerdict(
  report: Pick<IngestReport, "cancelled" | "failed">,
  dirs: string[],
): "none" | "ask" | "go" {
  if (dirs.length === 0) return "none";
  return report.cancelled || report.failed.length > 0 ? "ask" : "go";
}

/**
 * 按引擎对各文件夹的计划决定动作；有一个要用户决定，就都不开始。
 * What to do with each folder; when one of them needs a decision, none is started.
 *
 * @param aesShare - 现在的美学占比（%），V1 评星传 null / Current aesthetics share; null under V1 rating.
 */
export function planAutoCull(
  plans: SuperPickyPlan[],
  aesShare: number | null,
): { items: AutoCullItem[] } | { reason: AutoCullReason } {
  // 只是没有可选的照片（例如格式被过滤）不算拒绝 / No photos to cull (say, a filtered format) is no refusal.
  if (plans.some((p) => p.blocked && p.blocked.code !== "no_photos")) return { reason: "folder" };
  const entries = plans
    .filter((p) => !p.blocked)
    .map((p) => ({
      dir: p.dir,
      resumable: p.resumeAvailable,
      processed: p.processed,
      total: p.photos.total,
      rerun: false,
      previousShare: p.previousAestheticsWeight,
      olderFormula: p.olderRatingFormula,
    }));
  if (shareChange(entries, aesShare)) return { reason: "standards" };
  const items = plans.map((p): AutoCullItem => {
    if (p.blocked) return { dir: p.dir, action: "skip", photos: 0 };
    const state = folderState({ hasReportDb: p.processed !== null, hasCheckpoint: p.resumeAvailable });
    const fresh = p.processed?.new ?? 0;
    const action = folderAction(state, false, fresh) as AutoCullAction;
    return { dir: p.dir, action, photos: action === "skip" ? 0 : action === "incremental" ? fresh : p.photos.total };
  });
  return { items };
}

export interface AutoCullDeps {
  isBusy: () => boolean;
  engineReady: () => Promise<boolean>;
  /** 选片台当前的参数 / The workbench's current parameters. */
  readParams: () => Promise<{ shared: SpSharedOptions; aesShare: number | null }>;
  plan: (dir: string, shared: SpSharedOptions) => Promise<SuperPickyPlan | null>;
  start: (items: AutoCullItem[], shared: SpSharedOptions) => void;
  /** 打开选片台并填好文件夹 / Opens the workbench with these folders listed. */
  openWorkbench: (dirs: string[]) => void;
}

/** 规划并开始选鸟；不该自己开始时打开选片台 / Plans and starts the cull, or opens the workbench instead. */
export async function startAutoCull(dirs: string[], flat: boolean, deps: AutoCullDeps): Promise<AutoCullResult> {
  const leaveToUser = (reason: AutoCullReason): AutoCullResult => {
    deps.openWorkbench(dirs);
    return { kind: "workbench", reason };
  };
  if (flat) return leaveToUser("flat");
  if (deps.isBusy()) return leaveToUser("busy");
  try {
    if (!(await deps.engineReady())) return leaveToUser("engine");
    const { shared, aesShare } = await deps.readParams();
    const plans: SuperPickyPlan[] = [];
    for (const dir of dirs) {
      const p = await deps.plan(dir, shared);
      if (!p) return leaveToUser("engine");
      plans.push({ ...p, dir });
    }
    const planned = planAutoCull(plans, aesShare);
    if ("reason" in planned) return leaveToUser(planned.reason);
    const items = planned.items.filter((i) => i.action !== "skip");
    if (items.length === 0) return { kind: "nothing" };
    // 规划要几秒，期间用户可能自己开始了 / Planning takes seconds; the user may have started one meanwhile.
    if (deps.isBusy()) return leaveToUser("busy");
    deps.start(items, shared);
    return { kind: "started", photos: items.reduce((n, i) => n + i.photos, 0) };
  } catch {
    return leaveToUser("engine");
  }
}
