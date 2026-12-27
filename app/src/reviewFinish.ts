/** 「完成复核」里的计算 / The arithmetic behind "Finish review". */
import type { Opened, ReviewFinishCheck } from "./api";
import { fullPathOfEntry, normalizePhotoPath } from "./collections";

export interface FinishChoice {
  rejected: boolean;
  noBird: boolean;
}

/** 勾选之后要清理哪些、留下多少 / What goes with these boxes ticked, and how many photos stay. */
export function finishPlan(check: ReviewFinishCheck, choice: FinishChoice) {
  const rejected = choice.rejected ? check.rejected.paths : [];
  const noBird = choice.noBird ? check.noBird.paths : [];
  const count = rejected.length + noBird.length;
  return { rejected, noBird, count, stay: check.total - count };
}

export interface NextGroups {
  /** 有留用旗标的 / Photos flagged as picks. */
  kept: number[];
  /** 其中由选片引擎选出的张数 / How many of them the engine picked. */
  enginePicks: number;
  /** 快速收藏里属于这一批的 / This batch's part of the Quick Collection. */
  quick: number[];
}

/** 可以接着编辑或导出的照片（条目序号），不含视频 / The photos (entry numbers) to edit or export next, no videos. */
export function nextGroups(
  cur: Opened,
  flagOf: (idx: number) => string | null,
  enginePicked: (idx: number) => boolean,
  quickPaths: readonly string[],
): NextGroups {
  const quick = new Set(quickPaths.map(normalizePhotoPath));
  const photos = cur.entries.map((_, i) => i).filter((i) => !cur.entries[i].isVideo);
  const kept = photos.filter((i) => flagOf(i) === "pick");
  return {
    kept,
    enginePicks: kept.filter(enginePicked).length,
    quick: photos.filter((i) => quick.has(normalizePhotoPath(fullPathOfEntry(cur.root, cur.entries[i].rel)))),
  };
}
