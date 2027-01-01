# 导入后自动选鸟 实现计划

> 在当前会话内逐项执行。用户 2026-12-27 批准设计并要求「按已批准的设计做第 2 步：导入后自动选鸟，复核收尾先不做」。提交由用户决定，任务里不含提交步骤。

**目标：** 勾选「导入后自动选鸟」后，新照片一导完就开始选鸟，不清掉任何已有结果。

**做法：** 后端报告本次写入过照片的日期文件夹；前端用独立的纯函数规划每个文件夹做什么，再交给现有的选鸟流程。界面只经 `@culling` 接入，摄影版没有这一项。

**设计：** `docs/superpowers/specs/2026-12-27-import-cull-review-flow-design.md` 第 2 节。

## 约束

- 自动流程的动作只能是 `process` / `resume` / `incremental` / `skip`，不复用 `planStart` 的结果。
- 默认不勾，记住上次选择；摄影版不显示，公共文案不提鸟。
- 三种语言齐全；测试不写死 Unix 路径；不碰原片目录。
- 不做待复核和完成复核。

## 重点留意（设计没写明、用户最可能碰到）

1. 导入有失败、点「重试」成功：两次写入的文件夹都要选。→ 任务 3
2. 导入途中把「日期子目录」改掉：按开始导入时的设置判断。→ 任务 3
3. 一部分文件夹没有可选的照片（格式被过滤）：跳过它，其余照选。→ 任务 2
4. 规划要几秒，期间用户自己开始了选鸟：再查一次，不抢。→ 任务 2
5. 选鸟搬动照片时点「核对内容」会误报失败：选鸟期间禁用。→ 任务 3

## 任务 1：导入报告带上日期文件夹

**文件：** `src-tauri/src/ingest.rs`、`src/api.ts`。

**接口：** `IngestReport.photo_dirs: Vec<String>`（前端 `photoDirs: string[]`）：真正写入过照片的日期文件夹，去重、有序，不含 `Video`；一组文件里部分失败也算，跳过的不算。

- [ ] 测试 `report_lists_the_day_folders_that_got_new_photos`：两天照片加一个视频 → 两个日期文件夹；再导一次 → 空；只补一张 → 只有那一天。
- [ ] 实现。

## 任务 2：规划与启动

**文件：** 新建 `src/autoCull.ts`、`src/autoCull.test.ts`；新建 `src/quickParams.ts`（从 `SuperPickyWorkbench.tsx` 搬出 `QuickParams`、`DEFAULT_PARAMS`、`applyEngineValues`，两处共用）。

**接口：**
```ts
export type AutoCullAction = Exclude<SpFolderAction, "reprocess">;
export type AutoCullReason = "flat" | "busy" | "engine" | "standards" | "folder";
export type AutoCullResult =
  | { kind: "started"; photos: number }
  | { kind: "nothing" }
  | { kind: "workbench"; reason: AutoCullReason };
export function importVerdict(r: Pick<IngestReport, "cancelled" | "failed">, dirs: string[]): "none" | "ask" | "go";
export function planAutoCull(plans: SuperPickyPlan[], aesShare: number | null):
  { items: AutoCullItem[] } | { reason: AutoCullReason };
export async function startAutoCull(dirs: string[], flat: boolean, deps: AutoCullDeps): Promise<AutoCullResult>;
```

- [ ] 测试：设计表格每行一个；穷举断点 / 已选 / 新照片数 / 占比的组合，断言没有 `reprocess`；第 3、4 条留意项；引擎或设置读不出来 → `engine`。
- [ ] 实现。

## 任务 3：接上界面

**文件：** 新建 `src/culling/AutoCull.tsx`（`useAutoCull`：勾选项、结果提示、累计文件夹）；`src/culling/{index,stub,types}.ts`、`useCulling.tsx`（`cullImported`、`openWorkbench`、`running`；选片台一次可填多个文件夹）；`IngestDialog.tsx`、`App.tsx`、`ingest.ts`（`autoCull` 偏好）；`i18n/locales/culling/*.json`；`docs/使用帮助.md`。

- [ ] 启动后留在导入窗口（还要弹出或清空存储卡），显示「正在后台选鸟」和「查看进度」。
- [ ] 不启动时填好选片台并说明原因；取消或有失败时给「仍然选鸟」。

## 验证

- [ ] 两版 Rust 与前端测试、tsc、两版构建。
- [ ] 虚拟卡 + 真实引擎：导入 → 自动选鸟 → 再拍几张再导入 → 只补新照片，已有星级不变。
