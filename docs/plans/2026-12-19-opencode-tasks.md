# opencode 分步指令：多目录选片 + 实验室导出

> 用法：先把「0. 每次会话开头粘贴」整段发给 opencode，然后**一次只发一个任务**（M1、M2…）。
> 一个任务做完、命令全绿、提交之后，再开新会话（或清空上下文）发下一个。
> 设计依据是两份开发文档，遇到本文没写清的地方以它们为准：
> - `docs/plans/2026-12-19-multi-folder-culling-shell.md`（下称「多目录文档」）
> - `docs/plans/2026-12-19-labs-report-ebird-shell.md`（下称「导出文档」）

---

## 0. 每次会话开头粘贴

```
你在 SuperPicky 仓库工作（/Users/jameszhenyu/Documents/JamesAPPS/SuperPicky2026）。
规则，必须遵守：
1. 只做我这次给你的那一个任务，不要顺手改别的文件、不要重构、不要改格式。
2. 先读任务里列出的文件，再动手。任务没列的文件不要改。
3. 外壳代码在 app/ 目录。所有 pnpm / cargo 命令都先 cd app 再运行。
   cargo 之前先运行：export PATH=/opt/homebrew/opt/rustup/bin:$PATH
4. Python 用系统 python3，不要用 .venv。改了 .py 就跑 python3 -m py_compile <文件>。
5. 文件一律 UTF-8。中文文件不要用 sed/awk 改，用你的编辑工具或 Python。
6. 新函数写 docstring / JSDoc，中文一句 + 英文一句。
7. 界面文字必须三个语言包都加：app/src/i18n/locales/zh-CN.json、zh-TW.json、en.json。
8. 样式：不要写 text-[12px] 这类像素字号、不要写数字图标尺寸（用 ICON.sm 等）、
   不要写 bg-red-500 这类原始颜色或十六进制颜色（app/src/styleGuard.test.ts 会失败）。
9. 绝不在用户的照片文件夹上运行选片；测试只用临时目录或副本。
10. 任务最后列出的验收命令必须全部通过才算完成。不通过就修，修不好就停下，
    把错误原文和你的判断告诉我，不要删测试、不要跳过测试、不要加 eslint-disable / #[allow]。
11. 完成后：git add 只加你改的文件，用任务给的提交信息 git commit。不要 git push。
12. 最后回复我：改了哪些文件、每个文件大概哪几行、验收命令的结果。
```

开工前（只做一次，你自己在终端里做）：

```bash
cd /Users/jameszhenyu/Documents/JamesAPPS/SuperPicky2026
```

```bash
git switch sp5 && git pull && git switch -c feat/multi-folder-labs
```

---

## 第一部分：多目录选片（M1–M6）

### M1 纯逻辑模块 spQueue.ts + 测试

```
任务 M1：新建 app/src/spQueue.ts 和 app/src/spQueue.test.ts。只建这两个文件。

先读：
- docs/plans/2026-12-19-multi-folder-culling-shell.md 第 3 节、第 4.1 节
- app/src/api.ts 里 SuperPickyRunOptions、SuperPickyFolderStatus、SuperPickyRunOutcome 三个类型（搜索这三个名字）
- app/src/superpickyRunner.test.ts（看现有测试怎么写）

spQueue.ts 导出（不要 import React）：

export type SpPlatform = "windows" | "mac" | "linux";
export type SpFolderState = "fresh" | "resume" | "processed";
export type SpFolderAction = "process" | "resume" | "reprocess" | "skip";
export type SpFolderResult = "done" | "skipped" | "failed" | "stopped" | "not_started";
export type SpRejectReason = { code: "duplicate" } | { code: "overlap"; with: string };
export interface SpSharedOptions { organize: boolean; autoIdentify: boolean; flight: boolean | null }

function folderKey(path, platform): string
  - 把 \ 和 / 都当分隔符，统一成 /；去掉末尾的 /（但 "/" 和 "C:/" 这种根保留）
  - platform 是 windows 或 mac 时转小写（这两个系统默认不区分大小写）
function foldersOverlap(a, b, platform): boolean
  - 按 folderKey 后的路径段比较：相同，或一个是另一个的上级 → true
  - "/p/ab" 和 "/p/a" → false（兄弟前缀不算）
  - 不同盘符 "C:/x" 和 "D:/x" → false
function validateNewFolder(existing: string[], next: string, platform): SpRejectReason | null
  - 先查重复（folderKey 相同）→ {code:"duplicate"}
  - 再查重叠 → {code:"overlap", with: <existing 里那个原始路径>}
  - 都不是 → null
function folderState(s: { hasReportDb: boolean; hasCheckpoint: boolean }): SpFolderState
  - hasCheckpoint → "resume"；否则 hasReportDb → "processed"；否则 "fresh"
function folderAction(state, reprocessAll: boolean): SpFolderAction
  - resume→"resume"；processed→ reprocessAll ? "reprocess" : "skip"；fresh→"process"
function runOptionsFor(action, shared: SpSharedOptions): SuperPickyRunOptions | null
  - skip → null
  - resume → {...shared, resume: true}
  - reprocess → {...shared, resume: false, resetFirst: true}
  - process → {...shared, resume: false}
function overallProgress(doneBefore: number, currentDone: number, total: number): number
  - total <= 0 返回 0；否则 (doneBefore+currentDone)/total，结果夹在 0 到 1 之间

spQueue.test.ts 用 vitest（import { describe, it, expect } from "vitest"），至少这些用例：
- foldersOverlap：相同、父子、子父 → true；"/p/ab" vs "/p/a" → false；
  "/p/a/" vs "/p/a" → true；windows 下 "D:\\Photos\\Trip" vs "d:\\photos\\trip\\Sub" → true；
  "C:\\x" vs "D:\\x" → false；mac 下 "/Volumes/A" vs "/volumes/a" → true；linux 下大小写不同 → false
- validateNewFolder：重复、重叠（with 是已有那个原始路径）、可加入
- folderState 四种组合；folderAction 三种状态 × reprocessAll 真/假
- runOptionsFor 四种动作，并检查 shared 的三个字段原样带上
- overallProgress：total=0、正常值、超过 1 被夹成 1

验收命令（在 app/ 里）：
pnpm test -- spQueue
pnpm build

提交信息：feat(app): 多目录选片纯逻辑 spQueue.ts
```

### M2 队列编排函数 runQueue + 测试

```
任务 M2：在 app/src/spQueue.ts 里新增 runQueue，并在 app/src/spQueue.test.ts 里加测试。只改这两个文件。

先读：
- docs/plans/2026-12-19-multi-folder-culling-shell.md 第 3 节第 7、9、10、11 条和第 6.2 节
- app/src/spQueue.ts（M1 写的）

新增：

export interface SpQueueItem {
  dir: string;
  action: SpFolderAction;
  photos: number;              // 这个文件夹要处理的照片数（来自 plan 的 photos.total；skip 的填 0）
  result?: SpFolderResult;
  outcome?: SuperPickyRunOutcome;
  error?: string;
}
export interface SpQueueDeps {
  start: (dir: string, options: SuperPickyRunOptions) => Promise<SuperPickyRunOutcome>;
  isCancelled: () => boolean;
  onItem: (index: number, item: SpQueueItem) => void;   // 某一项开始或结束时调用，参数是更新后的那一项
}
export async function runQueue(items: SpQueueItem[], shared: SpSharedOptions, deps: SpQueueDeps): Promise<SpQueueItem[]>

规则（逐条实现）：
- 按顺序处理，用 for 循环 + await，一次只有一个 start 在进行。
- 进入某一项前先看 deps.isCancelled()：为 true 则这一项和后面所有项 result = "not_started"，结束。
- action 是 skip：result = "skipped"，不调用 start，继续。
- 调用 start 抛异常：这一项 result = "failed"，error = String(异常)；
  后面所有项 result = "not_started"；结束（引擎起不来，后面也会失败）。
- start 返回后：
  - 如果 deps.isCancelled() 为 true：result = "stopped"（不管 outcome.status 是什么）；后面全部 "not_started"；结束。
  - 否则 outcome.status === "ok" → "done"；"paused" → "stopped"；其它 → "failed"，error = outcome.stderrTail 的最后一行。
  - 失败后继续下一项。
- 每一项开始时调用一次 onItem（result 还没有），结束时再调用一次（有 result）。
- 返回所有项的新数组（不要修改传入的 items 对象，复制一份）。

测试（用假的 start，不要真调引擎）：
- 3 项，第 2 项返回 status "failed" → 结果 [done, failed, done]，start 调用 3 次
- 第 2 项 start 抛异常 → [done, failed, not_started]，start 调用 2 次
- 第 2 项运行中被取消（假 start 里把一个变量设为 true，isCancelled 读它，返回 status "paused"）
  → [done, stopped, not_started]，start 调用 2 次
- 取消后 outcome 是 "failed"（模拟强制结束）→ 仍记 stopped
- 中间一项 action "skip" → 不调用 start，记 skipped
- 并发检查：假 start 里计数器 +1，await 一个 setTimeout(0)，再 -1；断言计数器最大值是 1
- 传给 start 的选项：resume 项带 resume:true，reprocess 项带 resetFirst:true

验收命令（在 app/ 里）：
pnpm test -- spQueue
pnpm build

提交信息：feat(app): 多目录选片队列编排 runQueue
```

### M3 抽出「选完后刷新」函数（不改行为）

```
任务 M3：只改 app/src/App.tsx。把 handleStartSuperPicky 里「选片完成后刷新目录树和当前视图」那段抽成一个函数，行为完全不变。

先读：app/src/App.tsx 中搜索 handleStartSuperPicky，读这个函数完整内容（大约 40 行）。

要做：
- 新建 const refreshAfterRun = useCallback((dir: string, organized: boolean) => { ... }, [load]);
  内容就是 handleStartSuperPicky 里 setTreeVersion((v) => v + 1); 开始、到 void load(...) 结束的那一段，
  把 options.organize 换成参数 organized。
- handleStartSuperPicky 里那段改成调用 refreshAfterRun(dir, options.organize)。
- 依赖数组要正确（handleStartSuperPicky 的依赖里加 refreshAfterRun）。
- 不改任何别的逻辑。

验收命令（在 app/ 里）：
pnpm test
pnpm build

提交信息：refactor(app): 抽出选片完成后的刷新函数 refreshAfterRun
```

### M4 App.tsx 接入队列运行

```
任务 M4：只改 app/src/App.tsx 和 app/src/SuperPickyDialog.tsx 里的 SuperPickyRunState 类型。

先读：
- docs/plans/2026-12-19-multi-folder-culling-shell.md 第 3 节第 8–14 条、第 4.2、4.3 节
- app/src/spQueue.ts
- app/src/App.tsx：搜索 handleStartSuperPicky、handleCancelSuperPicky、refreshAfterRun、"superpicky-progress"、spRun.minimized 附近的顶栏小条
- app/src/SuperPickyDialog.tsx：开头的 SuperPickyRunState 接口

要做：
1. SuperPickyRunState 加一个可选字段：
   queue?: { items: SpQueueItem[]; index: number; totalPhotos: number; doneBefore: number };
   （不加 queue 时一切照旧。）
2. App.tsx 新增 handleStartSuperPickyQueue(items: SpQueueItem[], shared: SpSharedOptions)：
   - 先 await flushMarks() 一次。
   - 用 useRef<boolean> 做取消标志，开始时设为 false。handleCancelSuperPicky 里同时把它设为 true（保留原来的调用）。
   - setSpRun：dir = 第一个非 skip 项的 dir，running: true，queue = {items, index: 0, totalPhotos: 非 skip 项 photos 之和, doneBefore: 0}，其它字段与 handleStartSuperPicky 一样初始化。
   - 调用 runQueue(items, shared, deps)：
     deps.start = (dir, opts) => superpickyStart(dir, opts, getSuperPickyConfig())
     deps.isCancelled = () => 取消标志.current
     deps.onItem = (i, item) => 更新 spRun：
        - item 开始（没有 result）且不是 skip：spRun.dir = item.dir，done=0，total=0，queue.index=i，
          日志追加一行 `[${i+1}/${n}] ${item.dir}`（用 spRunLog.ts 的 appendLog，level "info"）
        - item 结束且 result === "done"：调用 refreshAfterRun(item.dir, shared.organize)，queue.doneBefore += item.photos
        - 每次都把 queue.items[i] 换成新的 item
   - runQueue 返回后：running: false，cancelling: false，dialogOpen: true，queue.items = 返回值。
3. 顶栏最小化小条：spRun.queue 存在时，在现有文字后面加 ` ${index+1}/${n}`。
4. 原来的单目录 handleStartSuperPicky 不改。
5. 这一步还没有界面能触发队列，没关系；先保证编译通过。

验收命令（在 app/ 里）：
pnpm test
pnpm build

提交信息：feat(app): 选片支持按队列逐个文件夹运行
```

### M5 对话框：文件夹列表、状态、合计、开始

```
任务 M5：改 app/src/SuperPickyDialog.tsx、app/src/App.tsx（只为传新 props）、三个语言包。

先读：
- docs/plans/2026-12-19-multi-folder-culling-shell.md 第 3 节第 1–6 条、第 4.4、4.5 节
- app/src/SuperPickyDialog.tsx 全文
- app/src/panels/FolderPanel.tsx 搜索 pickDirDialog，看系统选文件夹怎么调用
- app/src/App.tsx 搜索 IS_MAC，看平台怎么判断

要做：
1. 平台：新建 app/src/platform.ts，导出 const IS_MAC = navigator.userAgent.includes("Mac");
   const IS_WINDOWS = navigator.userAgent.includes("Windows");
   export function spPlatform(): SpPlatform。App.tsx 改为从这里 import IS_MAC（删掉它自己的定义）。
2. 对话框内部状态 folders: string[]，初始 [dir]；dir 变化时重置为 [dir]。
3. 「添加文件夹…」按钮：pickDirDialog({ directory: true, multiple: true })，
   返回可能是 string、string[] 或 null，统一成数组；逐个用 validateNewFolder 校验，
   通过的追加，被拒的在列表下方显示一行原因（文案 rejectDuplicate / rejectOverlap，overlap 显示重叠文件夹的名字）。
4. folders.length === 1 时：界面与现在完全一样，不显示列表（「添加文件夹…」按钮除外）。
5. folders.length > 1 时：
   - 显示列表，每行：文件夹名（title 属性放完整路径）、状态标签、照片数、移除按钮；
     列表剩 1 个时移除按钮禁用。
   - 每个文件夹加入时查 superpickyFolderStatus 和 superpickyPlan；共用选项变化时重新查 plan，
     复用现有的 250 ms 防抖；同时最多 2 个查询在进行（写一个简单的并发限制，不要引入新依赖）。
   - plan.blocked 不为空的行显示 blocked.message（红色用现有 danger 类），并禁用「开始」。
   - 「已选过的也重新处理」开关（reprocessAll），影响 folderAction。
   - 状态标签：fresh→stateFresh，resume→stateResume，processed+skip→stateSkip，processed+reprocess→stateReprocess。
   - 隐藏单目录的「续跑」开关和两个重置按钮。
   - 摘要卡片改为合计：文件夹数、照片总数（只算非 skip 的 plan.photos.total）、任一 movesFiles 时显示会搬文件。
   - 「开始」：组装 SpQueueItem[]（dir、action、photos），调用新 prop onStartQueue(items, shared)。
6. App.tsx：给 SuperPickyDialog 传 onStartQueue={handleStartSuperPickyQueue}。
7. 运行中（spRun.queue 存在）：进度文字用 queueProgress（第 i / n 个：名字），
   进度条用 overallProgress(doneBefore, done, totalPhotos)。
8. 文案（spRun 段，三个语言包都加，英文照意思写）：
   addFolders 添加文件夹… / removeFolder 移除 / reprocessAll 已选过的也重新处理 /
   rejectDuplicate 已在列表中 / rejectOverlap 与 {{name}} 重叠 /
   stateFresh 新 / stateResume 接着上次 / stateSkip 已选过，跳过 / stateReprocess 已选过，重新处理 /
   queueProgress 第 {{i}} / {{n}} 个：{{name}} / queueTotal {{n}} 个文件夹，{{photos}} 张照片

验收命令（在 app/ 里）：
pnpm test
pnpm build

提交信息：feat(app): 选片对话框支持添加多个文件夹
```

### M6 完成汇总面板

```
任务 M6：改 app/src/SuperPickyDialog.tsx 和三个语言包。

先读：
- docs/plans/2026-12-19-multi-folder-culling-shell.md 第 3 节第 13 条
- app/src/SuperPickyDialog.tsx 完成面板部分（搜索 onViewResults）
- app/src/SuperPickyRunPanels.tsx 的 SuperPickySummaryDetail（看单目录怎么显示星级）

要做：
1. spRun.queue 存在且 running === false 时，显示汇总而不是单目录完成面板：
   标题 queueSummaryTitle（{{n}} 个文件夹），每个文件夹一行：
   名字、结果标签（resultDone/resultSkipped/resultFailed/resultStopped/resultNotStarted）、
   有 outcome.summary 时显示张数与 3/2/1/0 星；failed 的显示 error（一行，可截断）；
   result === "done" 的行有「查看结果」按钮，调用现有 onViewResults(item.dir, spRun.organized)。
2. 关闭或「再选一次」后，对话框列表回到 [dir]。
3. 文案三个语言包都加：queueSummaryTitle、resultDone 完成、resultSkipped 跳过、
   resultFailed 失败、resultStopped 已停止，可接着选、resultNotStarted 未开始。

验收命令（在 app/ 里）：
pnpm test
pnpm build
export PATH=/opt/homebrew/opt/rustup/bin:$PATH && cargo test && cargo clippy --all-targets -- -D warnings

提交信息：feat(app): 多目录选片完成汇总
```

**M6 之后你（人）做**：按多目录文档第 6.4 节在副本上手测，有问题把现象发给 opencode 修，或者交给 Claude 审。

---

## 第二部分：实验室页 + 报告 / eBird 导出（L1–L6）

### L1 引擎声明导出能力（Python）

```
任务 L1：只改 superpicky_cli.py 和 tests/test_engine_no_qt.py。

先读：
- superpicky_cli.py 搜索 "regions-system-country"，那是 version --json 的能力列表
- tests/test_engine_no_qt.py 第 30–45 行左右

要做：
1. 能力列表末尾加 "report", "export-ebird" 两项。不改别的。
2. tests/test_engine_no_qt.py 里在检查 "regions-system-country" 的那条断言旁边，
   加断言 "report" 和 "export-ebird" 都在 payload["capabilities"] 里。
3. 不要改 app/engine.lock.json。

验收命令（在仓库根目录）：
python3 -m py_compile superpicky_cli.py
python3 -m pytest tests/test_engine_no_qt.py tests/test_cli_exports.py tests/test_report_export.py tests/test_ebird_export.py -q

提交信息：feat(engine): version 能力列表声明 report / export-ebird
```

### L2 Rust 导出命令

```
任务 L2：只改 app/src-tauri/src/superpicky_run.rs 和 app/src-tauri/src/lib.rs。

先读：
- docs/plans/2026-12-19-labs-report-ebird-shell.md 第 1 节（引擎命令格式）和第 4.2 节
- superpicky_run.rs：搜索 pub fn engine_command、pub fn reset（reset 是要照抄的范例）、
  以及文件末尾 #[cfg(test)] 里用假脚本测试的写法（搜索 "status":"paused"）
- lib.rs：搜索 async fn superpicky_reset 和 generate_handler!

要做：
1. superpicky_run.rs 新增：
   #[derive(Deserialize, Clone, Copy, Debug)] #[serde(rename_all = "camelCase")]
   pub enum ExportKind { Report, Ebird }
   #[derive(Deserialize, Clone, Debug, Default)] #[serde(rename_all = "camelCase")]
   pub struct ExportOptions { pub title: Option<String>, pub text_only: bool, pub location: Option<String>,
                              pub country: Option<String>, pub include_gps: bool, pub force: bool }
   一个纯函数 fn export_args(kind, dir, output, opts) -> Vec<OsString>，按顺序生成：
     Report: ["report", dir, "-o", output] + 有非空 title 时 ["--title", title] + text_only 时 ["--text-only"] + force 时 ["--force"]
     Ebird:  ["export-ebird", dir, "-o", output, "--location", location] + 有非空 country 时 ["--country", country]
             + include_gps 时 ["--include-gps"] + force 时 ["--force"]
     Ebird 的 location 为空或全是空白 → 返回错误（所以函数返回 Result<Vec<OsString>, String>）
   在 impl SuperPickyRunner 里新增 pub fn export(&self, cfg, kind, dir: &Path, output: &Path, opts: &ExportOptions) -> Result<String, String>：
     照 reset 的写法：检查 dir 存在、cfg.program 非空；engine_command(cfg) 后 .args(export_args(..)?)；
     stdin null、stdout/stderr piped；.output()；
     成功返回 stdout 最后一个非空行；失败返回 stderr 最后一个非空行（stderr 为空用 stdout，都空用退出状态）。
     不要拿选片的运行锁。每个参数用 .arg/.args 传，不要拼字符串，不要经过 shell。
2. 单元测试（放在同文件的 tests 模块）：
   - export_args：Report 只给必填项；Report 给 title + text_only + force；Ebird 带中文含空格的地点
     "卡卡杜 Yellow Water" 是一个独立参数；Ebird 不带 country 时没有 "--country"；
     include_gps=false 时没有 "--include-gps"；location 为空 → Err
   - 用假脚本（仿照现有测试）验证 export 在退出码 1 时返回 stderr 的最后一行；退出码 0 时返回 stdout 最后一行
     （这两个测试只在 unix 上跑：#[cfg(unix)]，和现有假脚本测试一样）
3. lib.rs 新增：
   #[tauri::command]
   async fn superpicky_export(kind: superpicky_run::ExportKind, dir: String, output: String,
       options: superpicky_run::ExportOptions, config: Option<superpicky_run::SuperPickyConfig>,
       runner: State<'_, Arc<superpicky_run::SuperPickyRunner>>) -> Result<String, String>
   照 superpicky_reset 写（resolve_config + spawn_blocking）。在 generate_handler! 里 superpicky_reset 后面注册。

验收命令（在 app/ 里）：
export PATH=/opt/homebrew/opt/rustup/bin:$PATH
cargo test -p superpicky --lib superpicky_run
cargo test
cargo clippy --all-targets -- -D warnings

提交信息：feat(app): 新增 superpicky_export 命令（调用引擎 report / export-ebird）
```

### L3 设置开关 + 实验室页

```
任务 L3：改 app/src/settings.ts、app/src/SettingsWindow.tsx，新建 app/src/LabsSettingsPage.tsx，改三个语言包。

先读：
- docs/plans/2026-12-19-labs-report-ebird-shell.md 第 3 节第 1、3 条
- app/src/settings.ts（Settings 接口和 DEFAULTS）
- app/src/SettingsWindow.tsx 全文（SETTINGS_PAGES、PAGE_ICON、页面渲染）
- app/src/api.ts 搜索 superpickyProbe 和 SuperPickyProbeStatus（能力列表 capabilities 在 status "ready" 时有）

要做：
1. settings.ts：Settings 加 labReportExport: boolean; labEbirdExport: boolean;（各加一行英文注释），DEFAULTS 都是 false。
   确认读取旧存储（没有这两个字段）时得到 false。
2. SettingsWindow.tsx：SETTINGS_PAGES 改为 ["general", "apps", "superpicky", "labs", "about"]；
   PAGE_ICON 给 labs 用 lucide 的 FlaskConical；page === "labs" 时渲染 <LabsSettingsPage />。
3. LabsSettingsPage.tsx：
   - 顶部一行说明 labsIntro（「这里是还在完善的功能，默认关闭。」）
   - 两个 Switch（用现有 ./ui 的 Switch），绑定 labReportExport / labEbirdExport（useSettings + updateSettings），
     每个下面一行灰色说明。
   - 挂载时调用 superpickyProbe(getSuperPickyConfig())；status 是 "ready" 但 capabilities 不含 "report"（或 "export-ebird"）时，
     对应开关下面再显示一行 labsEngineTooOld（「当前选片引擎不支持，请更新」）。
4. 在 app/src/ 里加一个测试（可以放进已有的 settings 相关测试文件，没有就新建 settingsLabs.test.ts）：
   localStorage 里只有旧字段时，loadSettings() 的 labReportExport 和 labEbirdExport 是 false。
5. 文案三个语言包：settingsWindow.labs（实验室）、settings.labsIntro、settings.labReportExport（导出报告）、
   settings.labReportExportDesc（选过的文件夹可以导出一份 HTML 报告：鸟种、星级统计和照片预览）、
   settings.labEbirdExport（导出 eBird 清单）、settings.labEbirdExportDesc（选过的文件夹可以导出 eBird 可导入的 CSV，只保存在本机，不上传）、
   settings.labsEngineTooOld。

验收命令（在 app/ 里）：
pnpm test
pnpm build

提交信息：feat(app): 设置窗口新增实验室页（报告 / eBird 导出开关）
```

### L4 文件名纯函数 + api 封装

```
任务 L4：新建 app/src/exportNames.ts、app/src/exportNames.test.ts；在 app/src/api.ts 加 superpickyExport。

先读：docs/plans/2026-12-19-labs-report-ebird-shell.md 第 3 节第 4、5 条；app/src/api.ts 搜索 superpickyReset 看写法。

要做：
1. exportNames.ts：
   export function safeFileStem(name: string): string  —— 把 \ / : * ? " < > | 和控制字符换成 "_"，去掉首尾空格和末尾的点；空了返回 "SuperPicky"
   export function reportFileName(folderName: string, zh: boolean): string  —— zh ? `${stem}-SuperPicky报告.html` : `${stem}-SuperPicky-report.html`
   export function ebirdFileName(folderName: string): string  —— `${stem}-eBird.csv`
2. 测试：中文文件夹名原样保留；含 : 和 ? 被替换；全是非法字符时得到 "SuperPicky…"；中英文报告名。
3. api.ts 加：
   export type ExportKind = "report" | "ebird";
   export interface ExportOptions { title?: string | null; textOnly?: boolean; location?: string | null; country?: string | null; includeGps?: boolean; force?: boolean }
   export const superpickyExport = (kind: ExportKind, dir: string, output: string, options: ExportOptions, config?: SuperPickyConfig | null) =>
     invoke<string>("superpicky_export", { kind, dir, output, options, config: config ?? null });

验收命令（在 app/ 里）：
pnpm test -- exportNames
pnpm build

提交信息：feat(app): 导出文件名与 superpickyExport 接口
```

### L5 两个导出对话框

```
任务 L5：新建 app/src/ExportDialogs.tsx，改三个语言包。还不接入口。

先读：
- docs/plans/2026-12-19-labs-report-ebird-shell.md 第 3 节第 4、5、6 条
- app/src/FileOpsDialogs.tsx 里的 DialogShell（对话框外壳）
- app/src/ui 里的 Button、Switch、ErrorBanner（搜索 export function）
- app/src/api.ts 的 superpickyCountries、EngineCountryList、superpickyExport、reveal、openDefault（后两个是现成的「在 Finder 中显示」和「用默认程序打开」）
- app/src/superpickyRunner.ts 的 getSuperPickyConfig

要做：
1. export function ReportExportDialog({ dir, onClose }: { dir: string; onClose: () => void })
   - 标题输入框（默认文件夹名），「不嵌入照片预览（文件更小）」开关
   - 「导出…」：用 @tauri-apps/plugin-dialog 的 save({ defaultPath: <dir>/<reportFileName>, filters: [{ name: "HTML", extensions: ["html"] }] })；
     用户取消就什么都不做；拿到路径后调用 superpickyExport("report", dir, path, { title, textOnly, force: true })
     （force: true 是因为系统保存对话框已经问过是否覆盖）
   - 导出中按钮显示 exporting 并禁用
   - 成功：显示「已保存到 <路径>」和两个按钮：在 Finder 中显示（Windows 文案「在资源管理器中显示」，用 platform.ts 的 IS_WINDOWS 判断）、打开（用 api.ts 现成的 openDefault(path)）。「显示」用 api.ts 的 reveal(path)。不要新增任何依赖
   - 失败：ErrorBanner 显示返回的错误
2. export function EbirdExportDialog({ dir, onClose })
   - 地点名称输入框（必填，去掉首尾空格后为空则「导出…」禁用；输入里的换行直接去掉）
   - 国家下拉：挂载时 superpickyCountries(getSuperPickyConfig())，选项 = 第一项「不填」+ shortlist + countries（按名字，去掉与 shortlist 重复的）；默认「不填」；引擎太旧返回 null 时只显示「不填」
   - 「写入照片坐标（中位位置）」开关，默认关；下面灰字 ebirdGpsWarning
   - 「导出…」：save 默认 <dir>/<ebirdFileName>，filters CSV；调用 superpickyExport("ebird", dir, path, { location, country, includeGps, force: true })
   - 成功只提供「在 Finder 中显示」，不提供「打开」
3. 文案（export 段，三个语言包）：reportTitle 导出报告 / reportTitleField 报告标题 / reportTextOnly 不嵌入照片预览（文件更小）/
   ebirdTitle 导出 eBird 清单 / ebirdLocation 地点名称 / ebirdLocationPlaceholder 例如：Kakadu NP – Yellow Water /
   ebirdCountry 国家 / ebirdCountryNone 不填 / ebirdIncludeGps 写入照片坐标（中位位置）/
   ebirdGpsWarning 精确坐标可能暴露敏感地点，例如繁殖地。/ exportBtn 导出… / exporting 导出中… /
   savedTo 已保存到 {{path}} / revealMac 在 Finder 中显示 / revealWin 在资源管理器中显示 / open 打开

验收命令（在 app/ 里）：
pnpm test
pnpm build

提交信息：feat(app): 报告与 eBird 导出对话框
```

### L6 接入口（右键菜单 + 完成面板）

```
任务 L6：改 app/src/panels/FolderPanel.tsx、app/src/SuperPickyDialog.tsx、app/src/App.tsx、三个语言包。

先读：
- docs/plans/2026-12-19-labs-report-ebird-shell.md 第 3 节第 2、3、7 条
- FolderPanel.tsx 搜索 onRunSuperPicky（右键菜单里「选片…」那段）
- SuperPickyDialog.tsx 完成面板（单目录的「查看结果」和 M6 的汇总行）
- app/src/superpickyRunner.ts 的 isPathUnderRunningSuperPicky
- app/src/api.ts 的 superpickyFolderStatus、superpickyProbe

要做：
1. App.tsx：状态 exportDialog: { kind: "report" | "ebird"; dir: string } | null；渲染对应对话框；
   一个 openExport(kind, dir) 回调传给 FolderPanel 和 SuperPickyDialog。
   App 里维护引擎是否支持：用已有的 probe 结果或调用一次 superpickyProbe，得到 canReport / canEbird（capabilities 里有对应项）。
2. FolderPanel.tsx 右键菜单：在「选片…」下面加两项，同时满足才显示：
   对应 lab 开关开着、引擎支持、这个文件夹 superpickyFolderStatus(path).hasReportDb 为 true
   （右键打开菜单时查一次，查询中不显示）。
   这个文件夹正在选片（isPathUnderRunningSuperPicky(path, 运行中的 dir)）时，两项禁用，title 显示 exportBusy。
3. SuperPickyDialog.tsx：单目录完成且 status "ok"、以及多目录汇总里每个 done 行，在「查看结果」旁边加
   「导出报告…」「导出 eBird 清单…」，同样受开关和引擎支持控制。
4. 文案：spRun.exportReport 导出报告… / spRun.exportEbird 导出 eBird 清单… / export.exportBusy 正在选片，完成后再导出

验收命令（在 app/ 里）：
pnpm test
pnpm build
export PATH=/opt/homebrew/opt/rustup/bin:$PATH && cargo test && cargo clippy --all-targets -- -D warnings

提交信息：feat(app): 实验室开关打开后可导出报告与 eBird 清单
```

**L6 之后你（人）做**：按导出文档第 6.2 节手测（用源码版引擎：设置 → SuperPicky 程序填 `python3`，前置参数填 `<仓库>/main.py --cli`），然后告诉 Claude「做完了」，Claude 审核、重建内置引擎、更新 `engine.lock.json`、跑 CI。

---

## 出问题时

- 验收命令失败、opencode 修了两次还不过：停下，把命令输出原文发给 Claude。
- opencode 改了任务没列的文件：`git diff --stat` 看一下，不该改的用 `git checkout -- <文件>` 还原。
- 某个任务做坏了想重来：`git reset --hard HEAD`（只丢掉还没提交的改动），重新发这个任务。
