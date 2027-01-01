# 5.0 外壳：多目录选片 开发文档 / Multi-folder Culling in the 5.0 Shell

> 给 Antigravity 的实现文档。Claude 写、Claude 审。完成后在本仓库 `app/docs/DELIVERY-<日期>-multi-folder.md` 写交付说明。
> 同批还有 `docs/plans/2026-12-19-labs-report-ebird-shell.md`（实验室页 + 报告 / eBird 导出），**先做本文**，再做那份（两份都改选片完成面板）。
> Implementation brief for Antigravity; reviewed by Claude. Do this one before the labs / export brief. Write a delivery note in `app/docs/DELIVERY-<date>-multi-folder.md` when done.

## 1. 背景与目标 / Background and goal

4.6.5 的旧 Python 窗口有「多目录选片」：一次添加多个任意位置的文件夹，按添加顺序逐个选片（设计见 `docs/plans/2026-11-07-labs-and-multi-folder.md`，纯逻辑在 `core/folder_queue.py`）。5.0 换成 Tauri 外壳后，选片对话框一次只能选一个文件夹，前一个在跑时也不能排队，**这个功能在 5.0 里丢了**。用户 2026-12-19 拍板：5.0 要补上。

目标：在外壳的选片对话框里可以加入多个文件夹，按顺序逐个调用引擎处理，最后给出每个文件夹的结果汇总。**引擎（Python）与 Rust 端都不改**——引擎一次处理一个目录的命令已经齐全（`process`、`process --plan`、`reset`、续跑），队列完全在前端编排。

Goal: let the culling dialog take several folders and run the engine on them one after another, then show a per-folder summary. **No engine (Python) or Rust changes**: the per-folder commands already exist; the queue lives in the front end.

## 2. 现状（必读的代码）/ What exists today

| 位置 | 作用 |
|---|---|
| `app/src/SuperPickyDialog.tsx` | 选片对话框：`dir` 单个文件夹；选项（整理 / 识鸟 / 飞版 / 续跑）；开始前摘要（`superpickyPlan`，250 ms 防抖）；「重置并重新选鸟」「仅重置目录」；运行中进度、日志；完成面板「查看结果」。`SuperPickyRunState` 与 `applySuperPickyEvent` 也在这里。 |
| `app/src/App.tsx` 约 1495–1600 行 | `openSuperPickyFor(dir)`（已有运行时只把对话框调出来）、`handleStartSuperPicky(dir, options)`（`flushMarks` → `superpickyStart` → 刷新目录树 / 当前视图）、`handleResetSuperPicky`、`handleCancelSuperPicky`、`handleViewSuperPickyResults`。约 1364 行监听 `superpicky-progress` 事件；约 2362 行最小化后的顶栏小条。 |
| `app/src/api.ts` 约 655–900 行 | `SuperPickyRunOptions`、`SuperPickyRunOutcome`（`status: "ok" \| "paused" \| "failed"`）、`SuperPickyPlan`（含 `blocked`、`photos.total`、`resumeAvailable`、`processed`）、`superpickyFolderStatus(dir)`（`hasReportDb` / `hasCheckpoint`）、`superpickyStart`、`superpickyCancel`。 |
| `app/src/superpickyRunner.ts` | `isPathUnderRunningSuperPicky`（运行中的目录及其子目录禁止改标记）。 |
| `app/src/panels/FolderPanel.tsx` 约 406 行 | 系统选文件夹对话框 `pickDirDialog({ directory: true, multiple: false, ... })` 的用法可照抄（这里要 `multiple: true`）。 |
| `app/src-tauri/src/superpicky_run.rs` | 一次只允许一个运行（互斥锁）；`superpicky_start` 跑完一个目录才返回 outcome。**不改。** |

## 3. 产品规则（与 4.x 对齐）/ Product rules

1. **入口不变**：网格上的「选片」按钮、目录树右键「选片…」仍打开同一个对话框，第一个文件夹就是入口传进来的那个。只有 1 个文件夹时，界面和行为必须与现在**完全一致**（包括重置按钮、续跑开关、摘要卡片）。
2. **添加文件夹**：对话框里加一个「添加文件夹…」按钮（系统选择器，可多选）。列表按添加顺序显示，每行可移除；第一个文件夹也可以移除，只要列表里还剩至少一个。**不做拖拽排序**（顺序 = 添加顺序，与 4.x 一致）。
3. **加入时校验**（顺序同 4.x `validate_new_folder`），被拒时在对话框里显示一行原因，不弹系统窗：
   1. 已在列表里（规范化后相同）→「已在列表中」；
   2. 与列表里某个文件夹互相包含（相同、父子）→「与 X 重叠」；**兄弟前缀**（`/p/ab` 与 `/p/a`）不算；
   3. 危险目录或顶层没有照片 → 用引擎 `superpickyPlan(dir).blocked.message` 的文字（引擎负责判断，前端不要复制这套规则）。
4. **选项共用**：整理 / 识鸟 / 飞版三个选项对所有文件夹相同。
5. **每个文件夹的动作**（开始前就算好，与 4.x `classify_folder` 相同）：
   - 有断点（`hasCheckpoint`）→ 续跑（`resume: true`）；
   - 没有断点但有结果（`hasReportDb`）→ **默认跳过**；勾「已选过的也重新处理」后 → 先重置再选（`resetFirst: true`，与单目录「重置并重新选鸟」同一路径）；
   - 都没有 → 正常处理。
   多于 1 个文件夹时，单目录的「续跑」开关和两个重置按钮**隐藏**，改为列表每行显示状态标签（新 / 续跑 / 已选过·跳过 / 已选过·重新处理）和照片数（来自 plan 的 `photos.total`）。
6. **开始前摘要**：多文件夹时摘要卡片只显示合计：文件夹数、照片总数（只算会处理的）、会不会搬文件（任一文件夹 `movesFiles`）。逐个文件夹的引擎提示不展开（太长），但任一文件夹 `blocked` 时「开始」禁用并指出是哪个。
7. **严格顺序执行**：一个文件夹完成（含整理、搬文件、写元数据，即 `superpickyStart` 返回）后才开始下一个，**不并行**。
8. **进度**：显示「第 i / n 个：<文件夹名>」，进度条按「已完成文件夹的照片数 + 当前文件夹 done」/ 照片总数换算。日志沿用现有日志面板，在每个文件夹开始时插一行 `[i/n] <完整路径>`。最小化顶栏小条也显示 `i/n`。
9. **单个文件夹失败**：`outcome.status === "failed"` → 记为失败（带 `stderrTail` 最后几行），**继续下一个**。
10. **引擎起不来**：`superpickyStart` 抛异常（引擎缺失、无法启动）→ 整个队列停止，剩下的记为「未开始」，显示错误（后面的也必然失败，没必要逐个试）。
11. **取消**：点取消 → 当前文件夹照常走现有取消（引擎留断点，outcome `paused`），记为「已停止（可续跑）」；后面的不再开始，记为「未开始」。**只要用户点过取消，当前文件夹一律记「已停止」**——引擎 15 秒不退出被强制结束时 outcome 可能是 `failed` + `forceKilled`，不能记成「失败」。
12. **每个文件夹完成后**：照现在单目录的做法刷新目录树；如果用户当前正在看的就是这个文件夹（或其子目录），刷新视图（复用 `handleStartSuperPicky` 里那段逻辑，抽成函数复用，不要复制粘贴）。
13. **完成汇总**：每个文件夹一行：名字、状态（完成 / 跳过 / 失败 / 已停止 / 未开始）、张数和 3/2/1/0 星（`summary.stars`），完成的那行有「查看结果」按钮（调用现有 `onViewResults(dir, organized)`）。总耗时一行。
14. **标记锁定**：运行中禁止改标记的范围 = **当前正在处理的那个文件夹**（`spRun.dir` 始终是当前文件夹）。排队中的、已完成的文件夹可以照常打标记。
15. **不记最近目录组**（4.x 的 `recent_directory_groups` 不搬，非目标）。
16. **默认支持，不加实验室开关**（用户 2026-12-19 拍板）：入口只是对话框里一个「添加文件夹…」按钮，不打扰单目录用户。4.x 受 `lab_multi_folder` 控制，5.0 不读这个字段。5.0 以后会有自己的实验室页，放哪些功能另定，与本功能无关。

## 4. 实现 / Implementation

### 4.1 纯逻辑 `app/src/spQueue.ts`（新建，无 React）

```ts
export type SpFolderState = "fresh" | "resume" | "processed";
export type SpFolderAction = "process" | "resume" | "reprocess" | "skip";
export type SpFolderResult = "done" | "skipped" | "failed" | "stopped" | "not_started";
export type SpRejectReason = { code: "duplicate" } | { code: "overlap"; with: string };

/** 规范化：去末尾分隔符；Windows 与 macOS 比较时不分大小写（文件系统默认不区分）。 */
export function folderKey(path: string, platform: "windows" | "mac" | "linux"): string;
/** 相同或父子（按路径段比较，兄弟前缀不算；分隔符 / 与 \ 都认）。 */
export function foldersOverlap(a: string, b: string, platform: ...): boolean;
/** 校验第 1、2 条（第 3 条交给引擎 plan）。null = 可加入。 */
export function validateNewFolder(existing: string[], next: string, platform: ...): SpRejectReason | null;
export function folderState(status: { hasReportDb: boolean; hasCheckpoint: boolean }): SpFolderState;
export function folderAction(state: SpFolderState, reprocessAll: boolean): SpFolderAction;
/** 动作 → 传给 superpickyStart 的选项（共用选项 + resume / resetFirst）。skip 不调用。 */
export function runOptionsFor(action: SpFolderAction, shared: { organize: boolean; autoIdentify: boolean; flight: boolean | null }): SuperPickyRunOptions | null;
/** 总进度：已完成文件夹照片数之和 + 当前 done，除以总数；总数 0 时返回 0。 */
export function overallProgress(doneBefore: number, currentDone: number, total: number): number;
```

平台判断沿用现有写法：`App.tsx:155` 的 `IS_MAC = navigator.userAgent.includes("Mac")`；把它和 Windows 判断（`userAgent.includes("Windows")`）挪到一个小模块共用，`spQueue.ts` 的函数仍以参数接收平台，便于测试。

### 4.2 状态

- `SuperPickyRunState` 增加可选字段 `queue?: { items: SpQueueItem[]; index: number }`，`SpQueueItem = { dir; action; photos; result?: SpFolderResult; outcome?: SuperPickyRunOutcome; error?: string }`。没有 `queue` 时一切按现状。
- `spRun.dir` 永远是**当前**文件夹（标记锁定、事件监听、顶栏小条都依赖它）。

### 4.3 `App.tsx`

- 新增 `handleStartSuperPickyQueue(items, shared)`：`flushMarks()` 一次；`for` 循环逐个 `await superpickyStart(...)`；`skip` 的直接记 `skipped`；取消标志用 `useRef`（`handleCancelSuperPicky` 置位后，当前一个返回就退出循环）；按第 3 节 9–12 条处理结果。
- 单目录 `handleStartSuperPicky` 保持不变；对话框只有 1 个文件夹时仍走它。
- 「完成后刷新目录树 / 当前视图」抽成 `refreshAfterRun(dir, organized)`，两条路径共用。

### 4.4 `SuperPickyDialog.tsx`

- `dir: string` 保留（入口文件夹），内部维护 `folders: string[]`（初始 `[dir]`）。
- 多于 1 个时：列表（每行：名字、完整路径 tooltip、状态标签、照片数、移除按钮、被拒或 blocked 的原因）、「已选过的也重新处理」开关、合计摘要；隐藏续跑开关与重置按钮。
- 每个文件夹的 `superpickyFolderStatus` 与 `superpickyPlan` 在加入时查一次；共用选项改变时对所有文件夹重新查 plan（沿用现有 250 ms 防抖；并发数限制为 2，避免一次起 N 个引擎进程）。
- 运行中与完成面板见第 3 节 8、13 条。完成面板「再选一次」/关闭后列表清空回到 `[dir]`。

### 4.5 文案

三个语言包 `app/src/i18n/locales/{zh-CN,zh-TW,en}.json` 的 `spRun` 段都加齐。文案短、直白，不写「AI」字样以外的营销词。示例（zh-CN）：
- `addFolders`「添加文件夹…」、`removeFolder`「移除」、`reprocessAll`「已选过的也重新处理」
- `rejectDuplicate`「已在列表中」、`rejectOverlap`「与 {{name}} 重叠」
- 状态：`stateFresh`「新」、`stateResume`「接着上次」、`stateSkip`「已选过，跳过」、`stateReprocess`「已选过，重新处理」
- `queueProgress`「第 {{i}} / {{n}} 个：{{name}}」
- 结果：`resultDone`「完成」、`resultSkipped`「跳过」、`resultFailed`「失败」、`resultStopped`「已停止，可接着选」、`resultNotStarted`「未开始」
- `queueSummaryTitle`「{{n}} 个文件夹」

## 5. 禁止事项 / Do not

- 不改 Python 引擎、不改 Rust（`superpicky_run.rs` 等）；若发现必须改，先停下写在交付说明里问。
- 不并行跑两个文件夹；不同时起多个 `process`。
- 不对两个用户文件夹求相对路径；重叠判断只按路径段比较。
- 不在前端复制危险目录 / 无照片规则（用引擎 plan 的 `blocked`）。
- 不改单目录的任何现有行为与文案。
- 测试与手测只用**副本**文件夹，绝不在用户原片目录上运行（选片会搬文件）。
- 不用 `text-[Npx]`、数字图标尺寸、原始调色板颜色（`styleGuard.test.ts` 会拦）。

## 6. 测试 / Tests

### 6.1 单元测试 `app/src/spQueue.test.ts`（vitest）
- `foldersOverlap`：相同、父子、子父为真；兄弟前缀 `/p/ab` vs `/p/a` 为假；末尾分隔符；Windows `D:\Photos\Trip` vs `d:\photos\trip\Sub` 为真；不同盘符为假；macOS 大小写不同视为相同。
- `validateNewFolder`：重复、重叠（返回重叠对象）、可加入。
- `folderState` / `folderAction`：四种组合 × `reprocessAll`。
- `runOptionsFor`：resume → `resume: true`；reprocess → `resetFirst: true, resume: false`；process → 都为假；skip → `null`；共用选项原样带上。
- `overallProgress`：总数 0、正常、上限 1。

### 6.2 队列编排测试
把 `handleStartSuperPickyQueue` 的循环抽成可注入依赖的函数（`runQueue(items, deps)`，`deps.start / deps.isCancelled / deps.onItem`），在 vitest 里用假 `start` 测：
- 3 个文件夹顺序调用，第 2 个 `failed` → 第 3 个照跑，结果 `[done, failed, done]`；
- 第 2 个时 `start` 抛异常 → 停止，结果 `[done, failed, not_started]`；
- 第 2 个运行中取消 → 第 2 个 `stopped`（outcome `paused`），第 3 个 `not_started`，`start` 只被调用 2 次；
- skip 的不调用 `start`；
- 一次只有一个 `start` 在进行（假 `start` 里检查并发计数）。

### 6.3 必须全绿
`pnpm test`、`pnpm build`、`cargo test`、`cargo clippy --all-targets`（外壳全部命令在 `app/` 里跑）。

### 6.4 真机手测（写进交付说明，附截图）
在**副本**上准备三个文件夹：A 新、B 已选过、C 中途取消过（有断点）。
1. 单个文件夹：与改动前逐项相同（截图对比）。
2. 加入 A、B、C：状态标签分别为新 / 已选过·跳过 / 接着上次；合计照片数只算 A、C。
3. 再加 A 的子目录 → 显示「与 A 重叠」；再加 A 本身 → 「已在列表中」。
4. 开始：顺序处理 A、C，B 跳过；顶栏小条显示 `i/n`；处理 A 时可以在 C 里打星标，A 里不行。
5. 勾「已选过的也重新处理」再跑：B 先重置再选。
6. 跑到第 2 个时取消：汇总里第 2 个「已停止，可接着选」、第 3 个「未开始」。
7. 完成汇总每行「查看结果」能打开对应文件夹。

## 7. 交付 / Delivery

- 分小提交：纯逻辑 + 测试 → 对话框列表 → 队列运行 → 汇总面板 → 文案。
- 交付说明列出：改了哪些文件哪些行、新增文案 key、测试结果、手测截图、与本文的任何偏离及原因。
- 审核按本文第 3、5、6 节逐条对照。
