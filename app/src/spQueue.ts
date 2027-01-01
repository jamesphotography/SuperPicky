import type { SuperPickyRunOutcome, SuperPickyRunOptions } from "./api";

/**
 * 多目录选片队列的纯逻辑模块（无 React 依赖）：路径规范化与重叠校验、
 * 文件夹状态与动作推导、引擎运行选项组装、队列总进度计算，
 * 以及依赖注入式的串行队列编排 runQueue。
 *
 * Pure logic for the multi-folder culling queue (no React): path
 * canonicalisation and overlap checks, folder state / action mapping,
 * engine run-option assembly, overall queue progress, and the
 * dependency-injected sequential queue runner runQueue.
 */

/** 平台类型，决定路径比较是否忽略大小写。Platform kind, decides whether path comparison is case-insensitive. */
export type SpPlatform = "windows" | "mac" | "linux";
/** 文件夹状态：新 / 有断点可续跑 / 已选过。Folder state: fresh / resumable checkpoint / already processed. */
export type SpFolderState = "fresh" | "resume" | "processed";
/** 文件夹动作：正常处理 / 续跑 / 只补跑新照片 / 重置后重选 / 跳过。Folder action: process / resume / only new photos / reset and reprocess / skip. */
export type SpFolderAction = "process" | "resume" | "incremental" | "reprocess" | "skip";
/** 队列中单个文件夹的最终结果。Final result of one folder in the queue. */
export type SpFolderResult = "done" | "skipped" | "failed" | "stopped" | "not_started";
/** 加入文件夹被拒的原因：重复或与已有文件夹重叠。Why a folder was rejected: duplicate or overlapping an existing one. */
export type SpRejectReason = { code: "duplicate" } | { code: "overlap"; with: string };
/** 被拒的文件夹及原因。A rejected folder with its reason. */
export type SpRejectedFolder = SpRejectReason & { dir: string };

/** 所有文件夹共用的选片选项（整理 / 识鸟 / 飞版）。Options shared by every folder (organize / auto-identify / flight). */
export interface SpSharedOptions {
  organize: boolean;
  autoIdentify: boolean;
  flight: boolean | null;
}

/** 设置里的「组织方式」（folder_layout）/ The "Organize by" setting (folder_layout). */
export type SpFolderLayout = "species-first" | "rating-first" | "flat";

/** 引擎给的值转成组织方式；不认识的按引擎默认（先鸟种）。Engine value to layout; unknown ones fall back to the engine's default. */
export function toFolderLayout(value: unknown): SpFolderLayout {
  return value === "flat" || value === "rating-first" ? value : "species-first";
}

/**
 * 选片台的参数转成引擎选项：是否搬照片只看「组织方式」，平铺就不搬。
 * Quick parameters to engine options: only the layout setting decides whether photos are moved.
 */
export function sharedOptionsFrom(params: {
  folderLayout: SpFolderLayout;
  birdidAuto: boolean;
  flightCheck: boolean;
}): SpSharedOptions {
  return { organize: params.folderLayout !== "flat", autoIdentify: params.birdidAuto, flight: params.flightCheck };
}

/** 判断规范化键是否为根目录（"/" 或 "C:/"），根目录不去末尾分隔符。True for root keys ("/" or "C:/"), which keep the trailing separator. */
function isRootKey(key: string): boolean {
  return key === "/" || /^[A-Za-z]:\/$/.test(key);
}

/**
 * 把路径规范化为比较键：\ 与 / 统一成 /，去掉末尾的 /（根目录保留），
 * Windows 与 macOS 文件系统默认不区分大小写，转小写。
 *
 * Canonicalise a path into a comparison key: unify "\" and "/" to "/",
 * strip trailing slashes (roots keep theirs), lowercase on Windows/mac.
 *
 * @param path - 原始路径 / Raw path.
 * @param platform - 平台，决定是否忽略大小写 / Platform, decides case sensitivity.
 * @returns 规范化后的键 / The canonicalised key.
 */
export function folderKey(path: string, platform: SpPlatform): string {
  let key = path.replace(/\\/g, "/");
  if (!isRootKey(key)) {
    while (key.length > 1 && key.endsWith("/")) key = key.slice(0, -1);
  }
  return platform === "linux" ? key : key.toLowerCase();
}

/**
 * 判断两个文件夹是否相同或互为父子目录：按路径段比较，
 * 兄弟前缀（"/p/ab" 与 "/p/a"）与不同盘符（"C:/x" 与 "D:/x"）都不算重叠。
 *
 * True when two folders are equal or one contains the other: compared by
 * path segments; sibling prefixes ("/p/ab" vs "/p/a") and different Windows
 * drives ("C:/x" vs "D:/x") never overlap.
 *
 * @param a - 第一个路径 / First path.
 * @param b - 第二个路径 / Second path.
 * @param platform - 平台 / Platform.
 * @returns 是否重叠 / Whether the folders overlap.
 */
export function foldersOverlap(a: string, b: string, platform: SpPlatform): boolean {
  const ka = folderKey(a, platform);
  const kb = folderKey(b, platform);
  if (ka === kb) return true;
  // 根目录（"/" 或 "C:/"）与其下任何路径都重叠，但不同盘符（"C:/" 与 "D:/x"）不重叠。
  // A root ("/" or "C:/") overlaps any path beneath it, but not another drive ("C:/" vs "D:/x").
  if (isRootKey(ka)) return kb.startsWith(ka);
  if (isRootKey(kb)) return ka.startsWith(kb);
  const segsA = ka.split("/");
  const segsB = kb.split("/");
  const [shorter, longer] = segsA.length <= segsB.length ? [segsA, segsB] : [segsB, segsA];
  if (shorter.length === longer.length) return false;
  return shorter.every((seg, i) => longer[i] === seg);
}

/**
 * 校验新文件夹能否加入列表：先查重复（规范化后相同），再查与已有文件夹的重叠；
 * 都不中返回 null（可加入）。危险目录与无照片由引擎 plan 判断，不在这里复制。
 *
 * Check whether a folder may join the list: duplicates first (same
 * canonical key), then overlaps with existing folders; null means accepted.
 * Dangerous dirs and empty folders are the engine plan's job, not here.
 *
 * @param existing - 已有文件夹的原始路径列表 / Existing folders, as given.
 * @param next - 待加入的原始路径 / The candidate raw path.
 * @param platform - 平台 / Platform.
 * @returns 被拒原因，可加入则为 null / The rejection reason, or null when accepted.
 */
export function validateNewFolder(
  existing: string[],
  next: string,
  platform: SpPlatform,
): SpRejectReason | null {
  const nextKey = folderKey(next, platform);
  for (const dir of existing) {
    if (folderKey(dir, platform) === nextKey) return { code: "duplicate" };
  }
  for (const dir of existing) {
    if (foldersOverlap(dir, next, platform)) return { code: "overlap", with: dir };
  }
  return null;
}

/**
 * 把一批待加入路径按顺序校验并合并到现有列表；可选先移除一个目录（例如把无照片的上级目录
 * 替换为它的子文件夹）。重复或重叠的项记入 rejected，顺序与去重都与逐个 validateNewFolder 一致。
 * 若没有一个通过且指定了 removeDir，保留原列表避免变成空列表。
 * replaceable 里的目录（引擎判定不能选片的，如磁盘根目录）不挡新目录：新目录通过后，
 * 与它重叠的这类目录让出位置；新目录没通过则它们原样保留。
 *
 * Validate and merge a batch of candidate paths into the existing list in
 * order, optionally removing one folder first (e.g. replacing an empty parent
 * with its subfolders). Duplicates and overlaps are collected in `rejected`.
 * If none are accepted while `removeDir` was set, keeps `existing` non-empty.
 * Folders in `replaceable` (the engine cannot cull them, e.g. a drive root) never
 * shut out a new one: once it is accepted, those it overlaps give up their place;
 * if it is rejected they stay.
 *
 * @param existing - 已有文件夹列表 / Existing folders.
 * @param incoming - 待加入文件夹列表（按顺序）/ Incoming folders in order.
 * @param platform - 平台 / Platform.
 * @param removeDir - 可选：合并前先移除的目录 / Optional directory to remove first.
 * @param replaceable - 可选：可被重叠的新目录替换的已有目录 / Optional existing folders an overlapping new one may replace.
 * @returns 合并后的列表、通过的项、被拒原因 / Merged list, accepted items, rejection reasons.
 */
export function mergeFolders(
  existing: string[],
  incoming: string[],
  platform: SpPlatform,
  removeDir?: string,
  replaceable: string[] = [],
): { next: string[]; accepted: string[]; rejected: SpRejectedFolder[] } {
  const removeKey = removeDir !== undefined ? folderKey(removeDir, platform) : null;
  let proposed =
    removeKey !== null ? existing.filter((d) => folderKey(d, platform) !== removeKey) : [...existing];
  const accepted: string[] = [];
  const rejected: SpRejectedFolder[] = [];
  const givesWay = new Set(replaceable.map((d) => folderKey(d, platform)));
  for (const path of incoming) {
    const kept = proposed.filter(
      (d) => !(givesWay.has(folderKey(d, platform)) && foldersOverlap(d, path, platform)),
    );
    const reason = validateNewFolder(kept, path, platform);
    if (reason === null) {
      accepted.push(path);
      proposed = [...kept, path];
      // 刚加入的要重新扫描，不再算不能选片 / Just added and about to be rescanned: no longer known as unusable
      givesWay.delete(folderKey(path, platform));
    } else {
      rejected.push({ ...reason, dir: path });
    }
  }
  return {
    next: accepted.length > 0 ? proposed : existing,
    accepted,
    rejected,
  };
}

/**
 * 由引擎的文件夹状态推导队列状态：有断点→续跑，否则有结果库→已选过，否则新。
 *
 * Derive the queue state from engine status: checkpoint → resume,
 * otherwise report DB → processed, otherwise fresh.
 *
 * @param s - 引擎返回的状态（结果库 / 断点）/ Engine folder status (report DB / checkpoint).
 * @returns 文件夹状态 / The folder state.
 */
export function folderState(s: { hasReportDb: boolean; hasCheckpoint: boolean }): SpFolderState {
  if (s.hasCheckpoint) return "resume";
  if (s.hasReportDb) return "processed";
  return "fresh";
}

/**
 * 状态加「已选过的也重新处理」开关决定动作：续跑；已选过的有新照片就只补跑新照片、
 * 没有就跳过，勾选后重置重选；新文件夹正常处理。
 *
 * Map state plus the reprocess-all switch to an action: resume; processed culls
 * only its new photos (skips when there are none) and reprocesses when ticked;
 * fresh always processes.
 *
 * @param state - 文件夹状态 / Folder state.
 * @param reprocessAll - 是否对已选过的也重新处理 / Whether to reprocess already-processed folders.
 * @param newPhotos - 已选过的文件夹里还没选过的照片数 / Photos of a processed folder not culled yet.
 * @returns 动作 / The action.
 */
export function folderAction(state: SpFolderState, reprocessAll: boolean, newPhotos = 0): SpFolderAction {
  if (state === "resume") return "resume";
  if (state === "processed") {
    if (reprocessAll) return "reprocess";
    return newPhotos > 0 ? "incremental" : "skip";
  }
  return "process";
}

/** 点「开始」时列表里的一个文件夹。One listed folder at the moment Start is pressed. */
export interface SpStartEntry {
  dir: string;
  /** 有可续跑的断点。Has a checkpoint to continue from. */
  resumable: boolean;
  /** 已有结果：已选 / 未选 / 手动改过星级的张数。Existing results: culled / not culled / manually rated. */
  processed: { existing: number; new: number; manual?: number } | null;
  /** 顶层照片总数。Photos at the folder's top level. */
  total: number;
  /** 整理过但没有记录：只能重置后重选。Organized without records: only a reset and a full cull will do. */
  unrecorded?: string[];
  /** 用户选了「全部重选」。The user chose a full rerun. */
  rerun: boolean;
  /** 旧照片定星用的美学占比（%），未知为空。Aesthetics share (%) behind the older stars, if known. */
  previousShare?: number | null;
  /** 旧照片是用旧排名算法定的星。The older stars came from another ranking formula. */
  olderFormula?: boolean;
}

/** 补跑会让新旧照片标准不一样的文件夹。Folders where culling only new photos mixes two standards. */
export interface SpShareChange {
  /** 占比或算法变了的全部文件夹。Every affected folder, by share or formula. */
  dirs: string[];
  /** 其中算法变了的。Those rated with another formula. */
  formulaDirs: string[];
  /** 旧照片用过、与现在不同的占比（去重），没有则为空。The distinct shares used before that differ; may be empty. */
  previous: number[];
  /** 占比变了的文件夹数。How many folders had another share. */
  shareFolders: number;
  now: number;
}

/** 重选会清掉的内容，开始前必须给用户确认。What a full rerun clears; must be confirmed first. */
export interface SpRerunConfirm {
  folders: number;
  photos: number;
  manual: number;
  /** 没有记录的文件夹里会被拆开的子文件夹（去重）。Subfolders taken apart where there are no records. */
  unrecorded: string[];
}

/**
 * 决定点「开始」后每个文件夹做什么。只有「全部重选」会清掉已有结果，这时返回 confirm，
 * 调用方必须先让用户确认；补跑新照片、续跑、新文件夹都不需要。全部文件夹都已选完、
 * 没有任何事可做时，改为提议全部重选（同样要确认）。
 *
 * Decide what Start does with each folder. Only a full rerun clears existing results;
 * `confirm` is then set and the caller must ask first. Culling new photos, resuming and
 * fresh folders never need it. When every folder is already done, a full rerun of all
 * of them is offered instead (also confirmed).
 *
 * @param entries - 列表里可以开始的文件夹 / The startable folders.
 * @returns 队列项与需要确认的内容（不需要时为 null）/ Queue items, and what to confirm or null.
 */
export function planStart(entries: SpStartEntry[]): { items: SpQueueItem[]; confirm: SpRerunConfirm | null } {
  let actions = entries.map((e) =>
    // A checkpoint resumes unless the user chose to start over.
    e.unrecorded || (e.resumable && e.rerun)
      ? ("reprocess" as const)
      : folderAction(
          folderState({ hasReportDb: e.processed !== null, hasCheckpoint: e.resumable }),
          e.rerun,
          e.processed?.new ?? 0,
        ),
  );
  if (actions.every((a) => a === "skip")) actions = actions.map(() => "reprocess");
  const items = entries.map((e, i): SpQueueItem => {
    const action = actions[i];
    const photos = action === "skip" ? 0 : action === "incremental" ? (e.processed?.new ?? 0) : e.total;
    return { dir: e.dir, action, photos };
  });
  const cleared = entries.filter((_, i) => actions[i] === "reprocess");
  const confirm =
    cleared.length === 0
      ? null
      : {
          folders: cleared.length,
          photos: cleared.reduce((n, e) => n + e.total, 0),
          manual: cleared.reduce((n, e) => n + (e.processed?.manual ?? 0), 0),
          unrecorded: [...new Set(cleared.flatMap((e) => e.unrecorded ?? []))],
        };
  return { items, confirm };
}

/**
 * 点「开始」是否只会把选过的文件夹全部重选：这时按钮应写「重新选片」。
 *
 * Whether Start would only cull finished folders again, so the button should say so.
 *
 * @param entries - 列表里可以开始的文件夹 / The startable folders.
 * @returns 全部是重选时为 true，空列表为 false / True when every folder is rerun; false for none.
 */
export function rerunsEverything(entries: SpStartEntry[]): boolean {
  return entries.length > 0 && planStart(entries).items.every((i) => i.action === "reprocess");
}

/**
 * 只补跑新照片、而美学占比或排名算法已经变了的文件夹：旧星级不会重排，开始前要让用户选。
 *
 * Folders about to cull only new photos although the aesthetics share or formula changed: their older
 * stars are not re-ranked, so the user must choose before the run starts.
 *
 * @param entries - 列表里可以开始的文件夹 / The startable folders.
 * @param now - 现在的占比（%）；V1 评星不用占比，传 null / Current share; null under V1 rating.
 * @returns 没有这样的文件夹时为 null / null when no folder is affected.
 */
export function shareChange(entries: SpStartEntry[], now: number | null): SpShareChange | null {
  if (now === null) return null;
  const { items } = planStart(entries);
  const mixed = entries.filter((_, i) => items[i].action === "incremental");
  const shareDiffers = (e: SpStartEntry) => e.previousShare != null && e.previousShare !== now;
  // Ranked by aesthetics only both times: the formula change does not touch those stars.
  const formulaDiffers = (e: SpStartEntry) => e.olderFormula === true && !(now === 100 && e.previousShare === 100);
  const changed = mixed.filter((e) => shareDiffers(e) || formulaDiffers(e));
  if (changed.length === 0) return null;
  return {
    dirs: changed.map((e) => e.dir),
    formulaDirs: changed.filter(formulaDiffers).map((e) => e.dir),
    shareFolders: changed.filter(shareDiffers).length,
    previous: [...new Set(changed.filter(shareDiffers).map((e) => e.previousShare as number))],
    now,
  };
}

/**
 * 动作转成传给引擎的运行选项：skip 不调用引擎返回 null；
 * 其余在共用选项（整理 / 识鸟 / 飞版）基础上设 resume、incremental 或 resetFirst。
 *
 * Turn an action into engine run options: skip returns null (never starts);
 * the others merge the shared options with resume, incremental or resetFirst.
 *
 * @param action - 文件夹动作 / Folder action.
 * @param shared - 共用选项 / Options shared by all folders.
 * @param allowDeep - 用户确认过要重置层数较深的文件夹 / The user confirmed resetting a deep folder.
 * @returns 运行选项，skip 为 null / Run options, or null for skip.
 */
export function runOptionsFor(
  action: SpFolderAction,
  shared: SpSharedOptions,
  allowDeep = false,
): SuperPickyRunOptions | null {
  switch (action) {
    case "skip":
      return null;
    case "resume":
      return { ...shared, resume: true };
    case "incremental":
      return { ...shared, resume: false, incremental: true };
    case "reprocess":
      return { ...shared, resume: false, resetFirst: true, ...(allowDeep && { allowDeepReset: true }) };
    case "process":
      return { ...shared, resume: false };
  }
}

/**
 * 队列总进度：已完成文件夹的照片数加当前文件夹的 done，除以照片总数，
 * 结果夹在 0 到 1 之间；总数 ≤ 0 时返回 0。
 *
 * Overall queue progress: photos done in earlier folders plus the current
 * folder's done, divided by the photo total, clamped to 0..1; total ≤ 0
 * yields 0.
 *
 * @param doneBefore - 之前文件夹已完成并计入总数的照片数 / Photos finished in earlier folders.
 * @param currentDone - 当前文件夹已处理张数 / Photos done in the current folder.
 * @param total - 全部要处理的照片总数 / Total photos to process.
 * @returns 0 到 1 之间的进度 / Progress in 0..1.
 */
export function overallProgress(doneBefore: number, currentDone: number, total: number): number {
  if (total <= 0) return 0;
  const ratio = (doneBefore + currentDone) / total;
  return Math.min(1, Math.max(0, ratio));
}

/** 队列中的一项：目录、动作、照片数，以及运行后填上的结果 / 引擎回执 / 错误。One queue entry: folder, action, photo count, plus the result / engine outcome / error filled in after the run. */
export interface SpQueueItem {
  dir: string;
  action: SpFolderAction;
  /** 这个文件夹要处理的照片数（来自 plan 的 photos.total；skip 的填 0）。Photos this folder will process (plan's photos.total; 0 for skip). */
  photos: number;
  /** 用户确认过要重置层数较深的文件夹 / The user confirmed resetting a deep folder. */
  allowDeep?: boolean;
  result?: SpFolderResult;
  outcome?: SuperPickyRunOutcome;
  error?: string;
}

/**
 * 引擎动过这个文件夹没有：停止或失败前也可能已经打了一部分星级、搬了一部分照片，都要刷新。
 * Whether the engine ran on the folder: before stopping or failing it may already have rated or
 * moved photos, so the views must reload then too.
 */
export function folderWasTouched(result: SpFolderResult | undefined): boolean {
  return result === "done" || result === "stopped" || result === "failed";
}

/** runQueue 的依赖注入：启动引擎、查询取消、逐项回调。Dependency injection for runQueue: start the engine, query cancellation, per-item callback. */
export interface SpQueueDeps {
  /** 启动一次引擎选片（一次只调用一个）。Start one engine run (only one at a time). */
  start: (dir: string, options: SuperPickyRunOptions) => Promise<SuperPickyRunOutcome>;
  /** 用户是否已点取消。Whether the user has cancelled. */
  isCancelled: () => boolean;
  /** 某一项开始或结束时调用，参数是更新后的那一项；未开始的项不回调。Fired when an item starts or ends with the updated item; never-started items are not fired. */
  onItem: (index: number, item: SpQueueItem) => void;
}

/**
 * 取 stderr 尾巴的最后一行非空内容，作为失败原因。
 *
 * Take the last non-empty line of the stderr tail as the failure reason.
 *
 * @param tail - 引擎返回的 stderrTail / The outcome's stderrTail.
 * @returns 最后一行非空文本，全空则为空串 / The last non-empty line, or "" when all blank.
 */
function lastLogLine(tail: string): string {
  const lines = tail.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim();
    if (line) return line;
  }
  return "";
}

/**
 * 把 results 中 from 及之后的项统一记为 not_started。
 *
 * Mark every entry from `from` onwards as not_started.
 *
 * @param results - 已在复制后的队列数组 / The copied queue array being filled in.
 * @param from - 起始下标（含）/ Index to start from (inclusive).
 */
function markNotStarted(results: SpQueueItem[], from: number): void {
  for (let i = from; i < results.length; i++) {
    results[i] = { ...results[i], result: "not_started" };
  }
}

/**
 * 串行运行队列：一次只有一个 start 在进行；进入每项前先查取消（已取消则本项
 * 及之后全部记 not_started 并结束）；skip 不调引擎直接记 skipped；start 抛异常
 * 记 failed 并停止整个队列；取消后当前项一律记 stopped（哪怕 outcome 是
 * failed / 被强制结束），之后全部 not_started；其余按 outcome.status 记
 * done / stopped / failed（failed 继续下一项）。每项开始时回调一次 onItem
 * （无 result），结束时再回调一次（有 result）；返回新数组，不改传入的 items。
 *
 * Run the queue sequentially: only one start at a time; check cancellation
 * before each entry (cancelled → this and all later entries not_started,
 * stop); skip never calls start; a throwing start marks failed and stops
 * the whole queue; after cancellation the current entry is always stopped
 * (even a failed / force-killed outcome) and the rest not_started;
 * otherwise map outcome.status to done / stopped / failed (failed continues
 * to the next). onItem fires once at the start (no result) and once at the
 * end (with result) of each processed entry; returns a new array and never
 * mutates the input.
 *
 * @param items - 队列项（不会被修改）/ Queue entries (never mutated).
 * @param shared - 共用选片选项 / Options shared by all folders.
 * @param deps - start / isCancelled / onItem 依赖 / The injected dependencies.
 * @returns 带结果的队列新数组 / A new array of entries with results.
 */
export async function runQueue(
  items: SpQueueItem[],
  shared: SpSharedOptions,
  deps: SpQueueDeps,
): Promise<SpQueueItem[]> {
  const results: SpQueueItem[] = items.map((item) => ({ ...item }));

  for (let i = 0; i < results.length; i++) {
    // 进入每一项之前先查取消：已取消则本项及之后全部记未开始。
    // Check cancellation before entering an entry: cancelled → this and all later entries are not started.
    if (deps.isCancelled()) {
      markNotStarted(results, i);
      break;
    }

    const entry = results[i];

    // skip：不调用引擎，直接记为已跳过。
    // skip: never calls the engine, records skipped directly.
    if (entry.action === "skip") {
      deps.onItem(i, { ...entry });
      results[i] = { ...entry, result: "skipped" };
      deps.onItem(i, results[i]);
      continue;
    }

    // 该项开始：回调一次（此时还没有 result）。
    // The entry starts: fire onItem once (no result yet).
    deps.onItem(i, { ...entry });

    try {
      const outcome = await deps.start(entry.dir, runOptionsFor(entry.action, shared, entry.allowDeep)!);

      // 用户取消过：当前项一律记「已停止」（强制结束时 outcome 可能是 failed），之后全部未开始。
      // Cancelled: the current entry is always stopped (a force-killed outcome may read failed); the rest are not started.
      if (deps.isCancelled()) {
        results[i] = { ...entry, result: "stopped", outcome };
        deps.onItem(i, results[i]);
        markNotStarted(results, i + 1);
        break;
      }

      if (outcome.status === "ok") {
        results[i] = { ...entry, result: "done", outcome };
      } else if (outcome.status === "paused") {
        // 未取消但引擎暂停（留了断点）：记已停止，继续下一项。
        // Not cancelled but the engine paused (checkpoint kept): stopped, continue with the next entry.
        results[i] = { ...entry, result: "stopped", outcome };
      } else {
        // 单个文件夹失败：记失败与 stderr 最后一行，继续下一项。
        // A single folder failed: record it with the last stderr line and continue.
        results[i] = { ...entry, result: "failed", outcome, error: lastLogLine(outcome.stderrTail) };
      }
      deps.onItem(i, results[i]);
    } catch (e) {
      // 引擎起不来：本项记失败，后面的必然也失败——全部记未开始并结束队列。
      // The engine cannot start: this entry fails, the rest would fail too → not_started, queue stops.
      results[i] = { ...entry, result: "failed", error: String(e) };
      deps.onItem(i, results[i]);
      markNotStarted(results, i + 1);
      break;
    }
  }

  return results;
}
