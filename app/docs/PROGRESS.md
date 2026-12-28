# Birdsville 开发进度

> 用于跨会话交接。新会话开始时先读本文件、`CLAUDE.md`，再按需读 `docs/Design.md`。
> 最后更新：2026-12-18（SuperPicky 引擎接线三步完成：选片对话框、设置窗口、体检、按 SuperPicky 连拍组堆叠；本地提交未推送，待真机实测）

---

## 当前状态：M0–M2 与路线图批次 1–6 已完成；剩余为压力测试、待用户实测项和暂缓项

| 步骤 | 内容 | 状态 |
|---|---|---|
| 0 | 项目骨架：git、Cargo workspace、CLAUDE.md、.gitignore | ✅ 完成 |
| 1 | 内嵌 JPEG 抽取库 `crates/bv-preview` + 命令行测速 | ✅ 完成 |
| 2 | Tauri 最小原型：打开文件夹 → 虚拟滚动网格 → `thumb://` 加载缩略图 | ✅ 完成，三项指标均达标 |
| 3 | 满卡混合文件夹压力测试 | ⏭ 大部分已在第 2 步测过；剩余项见「以后再做」 |
| 4 | raw-survey：批量统计更多机型的内嵌预览 | ⬜ 往后放（主力机型已覆盖） |

M1（布局、XMP、单张、胶片条、对比、多选、目录树）、M2（发送到编辑器、文件管理、导卡、元数据预设）以及鸟类统计、接片、视频封面、磁盘缓存均已完成，见下方各节。

**git**：已推送到 https://github.com/jamesphotography/birdsville（public，AGPL-3.0）。

---

## Windows 5.0.0-rc1 选片失败：ExifTool timeout (5s)（2026-12-19，已修，待 Windows 重新打包 + mac 实测）

- **现象**：Windows 安装包（ci.4，327191b8）装好后在外壳里选片，引擎报「ExifTool不可用 / ExifTool timeout (5s)」直接失败；引擎单独跑、CI 检查都通过。
- **根因**：外壳以 stdin 管道一直开着的方式启动 `process --jsonl`（`superpicky_run.rs` 留着发 `cancel`），引擎的 stdin 取消监听线程阻塞在 `readline()`。Windows 上同步句柄的 I/O 串行，任何继承这个 stdin 的子进程（`exiftool -ver`、`attrib`、RAW 预览提取……）启动时都被卡住。CI 的 `check_engine.py` 用 DEVNULL 启动引擎，所以没测出来。macOS/Linux 不受影响。
- **修复**：`tools/jsonl_events.py` 的 `_isolate_stdin_from_children()`——Windows 上把 fd 0 的句柄设为不可继承，再用 `SetStdHandle` 把进程的 STD_INPUT_HANDLE 设成一个常开的 NUL 句柄（subprocess 给子进程的默认 stdin 取自这里），监听线程照旧读 sys.stdin；任何一步失败都还原并记一行日志。只在 Windows、只在读真实 stdin 时生效；mac 代码路径不变。
  - 第一版（b3d874aa）用 `os.dup2` 把 fd 0 换成 NUL，源码跑通过，但打包版 CI 报 `WinError 6 句柄无效`：UCRT 的 dup2 只在认定是控制台程序时才顺带 `SetStdHandle`，PyInstaller 引导程序不声明，STD_INPUT_HANDLE 留着已关闭的旧句柄。第二版不再依赖 CRT，本地 PyInstaller 打包后按外壳方式检查通过。
- **CI 补洞**：`app/scripts/check_engine.py` 的 process 检查改成和外壳一样「stdin 管道开着」启动（`run_engine_like_shell`）；对旧安装包跑这个检查会如实失败。
- **测试**：`tests/test_stdin_listener_child_spawn.py`（按外壳方式起子进程 → 孙进程不能卡住、`cancel` 与管道 EOF 仍能取消），修复前失败、修复后通过；源码引擎按外壳方式在英文/中文目录实跑通过（DirectML，XMP 评星与中文标题回读正确）。
- **待办**：Windows 重新打包后装机复测界面选片；mac 上实测选片与取消。

## 设置窗口 + SuperPicky 设置 / 体检 + 按 SuperPicky 连拍组堆叠（2026-12-18，本地提交，未推送，待真机实测）

- **设置窗口**（`SettingsWindow.tsx`）取代工具栏的设置弹出框：左侧四页「通用 / 外部应用 / SuperPicky 选片 / 关于」，Esc 关闭，打开时全局快捷键不作用于网格。通用页 = 原弹出框内容（除外部编辑器）；外部应用页 = `EditorsSettings`（含 SuperPicky 程序路径）；选片对话框的「设置」打开到外部应用页。
- **SuperPicky 选片页**（`EngineSettingsPage.tsx`）完全按引擎 `config get` 渲染：标签、说明、范围、选项、显示/可用条件都来自引擎（`engineSettings.ts` 纯逻辑 + 测试），引擎新增设置不用改 Birdsville。控件：开关、滑块（停 0.4 s 后保存）、分段/下拉、格式多选、识鸟国家/省州（`regions`，常用国家在前）。每次修改经引擎 `config set`（档位联动、配额之和等规则在引擎里），然后重新读取；引擎修正或联动改了别的项时显示一行提示。底部「恢复默认设置」（引擎先备份）。**不显示 labs 页（视频）**：Birdsville 经命令行选片，命令行不处理视频，显示出来会误导。
- **关于页**：Birdsville 版本 + 引擎体检（`EngineDoctorPanel.tsx`，打开即快速检查；「深度检查」逐个加载模型，显示每个模型用的是 CoreML/DirectML 还是 CPU、退回 CPU 的原因）。
- Rust：`superpicky_engine.rs` 加 `config_get/set/restore`、`regions`、`doctor`（均按能力判断，老引擎返回 None），lib.rs 注册 5 个命令。
- **连拍堆叠**（用户 12-18 拍板）：有 SuperPicky 记录的照片按 report.db 的 `burst_id` 分组（`superpickyBurstStacks`，按 `burst_position` 排序，与引擎评星/整组搬一致）；没有记录的照片仍用 Birdsville 的亚秒时间检测。`burst_id` 只在一个 report.db 内唯一，递归视图合并多个批次时按 `(batch, burst_id)` 分组——`superpicky.rs` 给每条记录加 `batch`（库序号）。注意：引擎没开连拍检测时 report.db 里没有 `burst_id`，这些照片就不堆叠（以引擎判定为准）。
- 测试：cargo test 全绿（新增批次序号、事件提取）、clippy 0、tsc 通过、vitest 218 通过、`pnpm build` 通过。
- **待真机实测**（与上一节一起）：设置窗口四页、SuperPicky 设置改动后在 SuperPicky 旧界面 / `config get` 里核对、体检与深度检查、递归打开多个选过的日期文件夹看连拍堆叠。

## SuperPicky 选片对话框接入引擎新接口（2026-12-18，本地提交，未推送，待真机实测）

- 背景：整合第 3 步（SuperPicky 仓库 `docs/plans/2026-12-18-engine-interface.md`），引擎已提供 `--lang`、`process --plan`、`log` 事件、完成统计（SuperPicky sp5 8797cc94）。本批为 Birdsville 接线第 1 步；第 2 步设置窗口（`config get/set` + `regions`），第 3 步关于页体检（`doctor`）+ 有 report.db 的文件夹按 `burst_id` 堆叠。
- **语言**：`SuperPickyConfig` 新增 `lang`（前端取 `<html lang>`，即 Birdsville 界面语言）。所有引擎命令统一由 `superpicky_run::engine_command` 建：前置参数后加 `--lang <lang>`，**只有引擎报告 `lang` 能力时才加**（老引擎会拒绝未知参数）；能力按「程序 + 前置参数」缓存，每次成功的 `probe` 刷新，未知时探测一次。没设程序时 `resolve_config` 用平台默认程序但保留语言。写回、重置、选片都走它。
- **开始前摘要**：新模块 `superpicky_engine.rs`（一次性查询，之后的 config/regions/doctor 也放这里），命令 `superpicky_plan`；对话框选项（整理 / 识鸟 / 飞鸟）变化后 250 ms 重新查询，显示照片数与各格式、会搬到哪些目录、引擎给的提示（已选过、可续跑、不搬文件、飞鸟、识鸟国家、连拍、格式筛选、存储卡）。危险目录或顶层没有照片时显示原因、禁用「开始」和「清除并重选」。引擎太旧（没有 `plan` 能力）时不显示，行为同前。
- **日志**：`Event::Log`；运行中与完成后显示最近 300 行（`spRunLog.ts`），警告 / 错误也进日志并着色。
- **完成统计**：`RunSummary` 加 `stars` / `noBird` / `flying` / `bursts` / `elapsedSec`（兼容引擎的下划线字段名），完成面板多一行明细；老引擎没有时不显示。
- 新文件：`src-tauri/src/superpicky_engine.rs`、`src/SuperPickyRunPanels.tsx`、`src/spRunLog.ts`（+ 测试）。
- 测试：cargo test 全绿（新增 lang 传递 / 空程序保留语言 / 统计与日志解析 / plan 事件提取）、clippy 0、tsc 通过、vitest 211 通过。
- **待真机实测**：设置 → SuperPicky 程序填 `python3`、前置参数填 `<SuperPicky 仓库>/main.py --cli`，在**副本**文件夹上打开选片对话框。

## 改星级 / 改鸟种写回 SuperPicky（2026-12-17，本地提交 3d7c66f / 36b91e9 / 7019802，未推送，待真机实测）

- 起因：SuperPicky 整合阶段 B。在 SuperPicky 选过的目录里，星级不只是 XMP：SuperPicky 还把它记在 report.db、题注首行写「手动改为 N★」，整理过的批次还要把照片（连同边车，连拍组整组）搬进对应星级目录。只有 SuperPicky 能把三者一起做对，所以 Birdsville 调 SuperPicky 新增的命令行写回命令（SuperPicky sp5 4e48fead）。
- **改星级**：`marks.ts` 的 `setRatingChangeHandler` 收到每次改星（键盘、点星、批量都经 `updateMark`）；`App.tsx` 只把**有 SuperPicky 记录**的照片交给 `spWriteback.ts`：停 0.7 s 后批量发送，同一张以最后一次为准，按星级分组、一次一个调用；发送前先 `flushMarks()`，保证 SuperPicky 搬走的边车里已是新星级。Birdsville 自己照常写 XMP 星级（即时反馈）。SuperPicky 写回时**不碰旗标**（`pick=None`），Birdsville 打的留用 / 排除、色标保留（真机副本 exiftool 读回确认）。
- **改鸟种**：信息面板 SuperPicky 卡片「改鸟种…」→ `SpeciesEditDialog.tsx`：搜鸟种参考库（`stats_search_species`），或「用 SuperPicky 重新识别」当前照片取候选；可勾「改掉本批次全部该鸟种」（整种合并）。作用范围同星级快捷键（网格=选中项，单张=当前张）。
- Rust `superpicky_writeback.rs`：按文件上方的 report.db 分组（递归视图可跨多个批次），没有 report.db 的文件不发送；`version --json` 的能力只探测一次并缓存（设置里重新检测或打开 SuperPicky 对话框时清缓存）；SuperPicky 缺失或太旧 → `unsupported`，提示一次，不算错误（XMP 已照常写）。
- 写回后：有文件被搬 → 保持位置重新列目录（同 Birdsville 自己移动文件）；没搬 → 只重读 report.db。
- 顺带修：照片已被外部程序搬走时保存标记不再在原处生成孤儿 `.xmp`（报错提示重新加载）；`launch_open` 测试临时目录改用计数器（并行测试偶发互删）。
- 测试：`spWriteback.test.ts` 7 项、`marks.test.ts` 新 1 项、Rust 写回 8 项 + 1 项 `#[ignore]` 真机端到端（`BV_SP_E2E_PROGRAM/ARGS/FILE`，用源码版 SuperPicky 跑通，0.43 s 一次）、marks 孤儿边车 1 项。cargo test 423 通过、clippy 0 警告、tsc 通过、vitest 204 通过。
- **未做（待真机实测）**：界面未在真窗口里点过（用户外出，无法授权屏幕操作）。测试方法：设置 → SuperPicky 程序填 `python3`、前置参数填 `<SuperPicky 仓库>/main.py --cli`（打包版 4.7.0 RC2 没有写回命令，会提示升级），在**副本**目录上改星级 / 改鸟种。
- 已知限制：文件夹刚打开、SuperPicky 数据还没读完时改的星级不会写回（只写 XMP）；退出前 0.7 s 内改的星级可能来不及写回。
- **2026-12-17 用户拍板（第二轮）**：
  - 手动改星级 = 旗标作废：SuperPicky 写回时 XMP 写「无旗标」、report.db 精选清 0（旧浏览器同样清库里精选）；Birdsville 对 SuperPicky 照片在同一次按键里清掉留用/排除（`marks.ts` `setRatingClearsFlag`，星级没变或同时指定旗标时不清）。
  - 删除同步（用户：功能对齐里最关键）：Birdsville 移到废纸篓 / 永久删除成功后调 SuperPicky `forget-missing`，删掉文件已不在的 report.db 记录（文件还在的一律保留，可重复调用），然后重新列目录。没装够新的 SuperPicky 时只提示一次升级。
  - 旧 Python 浏览器的其余对齐项不再追（路线图里最终整体替代）。

## 未打星照片显示 SuperPicky 星级（2026-12-17，CI 包实测通过）

- 起因：SuperPicky 关掉「输出星级」时 XMP 边车没有 `xmp:Rating`，Birdsville 网格全是 0 星，旧浏览器读 report.db 却有星级。用户选方案：文件里**没写**星级时显示 SuperPicky 星级（report.db），写了（含刻意清成 0）以 XMP 为准。
- `bv-xmp`：`Update.rating` 改 `Option<u8>`，`None` 不写 `xmp:Rating`。`marks.rs`：`Mark.no_rating`（文件无星级；请求里缺省为 false）；保存时 `no_rating` 为真就按**保存那一刻**文件里的星级原样保留（没写的不写、外部程序后写的不删）。前端 `marks.ts`：`getMark` 对 `noRating` 项填 SuperPicky 星级（结果缓存，对象稳定），`setSuperPickyRatings(gen, …)` 由 `App.tsx` 在 SuperPicky 数据加载后调用；只有改星级的操作清 `noRating`；显式 0 星也存进标记表（否则会被当成未打星）。
- 只是显示：Birdsville 改星级仍只写 XMP，不改 report.db、不搬目录（要等 SuperPicky 的 `set-rating` 写回命令）。
- 测试：bv-xmp `absent_rating_is_not_written`、marks.rs 两项、`marks.test.ts` 三项；真机副本 5 张星级与 report.db 一致，打开不改写 XMP。

## 启动时打开指定文件夹（2026-12-17，已提交 aef1f21；SuperPicky 整合阶段 A 的 Birdsville 侧第 1 项）

- 新模块 `src-tauri/src/launch_open.rs`：三种来源——启动参数（`birdsville DIR`，相对路径按当前目录，文件取所在目录，跳过 `-` 开头参数和 `-psn_…`）；macOS `RunEvent::Opened`（`open -a Birdsville DIR`）；**单实例**（`tauri-plugin-single-instance` 2.x，三平台都启用，必须是第一个插件：已开着时再启动，参数交给现有窗口后新进程退出，无目录参数只把窗口提到前面）。
- `LaunchState` 一把锁管「前端未就绪时暂存最新一个请求 / 就绪后直接发 `open-folder-request` 事件」，前端先 `listen` 再调 `launch_request`，不丢不重。带 `.superpicky/report.db`（含上级目录）的文件夹默认包含子文件夹（用户对该文件夹存过选择时以存的为准）。
- 已实测（mac release 二进制）：冷启动 `birdsville 文件夹A`（相对路径、中文名）打开正确；已开着时 `birdsville FolderB` 立即退出（exit 0），原窗口切到 FolderB，只剩一个进程。`cargo test --workspace`、clippy、tsc、vitest 193 项全过。
- 已实测打包 `.app`：`open -a Birdsville DIR` 冷启动打开正确；已开着时再 `open -a` 另一目录，原窗口（同一进程）切换过去。
- 待测：Windows `Birdsville.exe DIR` 单实例；Dock 拖文件夹需在 Info.plist 声明 `public.folder` 文档类型（未做，SuperPicky 用不到）。

## 审核修复（2026-12-16，未提交，待用户试用）

- **导卡「可格式化」误判**（`ingest.rs`）：原判定只要有一个文件校验过就显示「已校验，可以格式化」，默认不校验视频时，照片+视频卡也会亮绿盾。新增 `IngestReport.unverified_files`（复制了但没读回的文件数），大于 0 就不算可格式化；`IngestDialog` 改显示黄色「已复制，但有 N 个文件未读回校验…暂不要格式化」。旧 e2e 测试原来把这个误判当成正确行为，已改。「全部已存在而跳过」仍按大小+修改时间（±2 s）判定为可格式化，未改。
- **exiftool 参数注入**（`focus.rs`）：对焦点读取把路径原样写进 `-stay_open` 参数流，文件名带换行就能注入参数（已用测试复现：能改写旁边的原片）。`argfile_line()` 拒绝含 CR/LF、非 UTF-8、非绝对路径的文件；每次查询 15 s 超时，超时杀掉 exiftool 并缓存为无对焦点（原来 exiftool 卡住会一直占着锁）；单次回复限 1 MB。
- **第二批（同日）**：
  - 跨盘移动照片（`fileops.rs` `move_bundle_via_copy`）：改为先写隐藏临时文件、读回比对 xxh3（不走缓存）、确认目标仍空才改名，全部成功才删源；任何一步失败删副本、保留原片。
  - 文件夹移到废纸篓 / 永久删除：后端 `guard_deletable_folder` 拒绝系统目录（`/System`、`/Library`、`/usr`…）、`/`、`/Users`、`/Volumes`、家目录及其标准子目录（Pictures、Desktop…）、卷根（与上级不同设备）、符号链接、含 `..` 的路径；按真实路径（解析上级符号链接）再判一次。
  - 批量改名 / 撤销：第二阶段改用 `rename_noreplace`（macOS `renamex_np(RENAME_EXCL)`、Linux `renameat2(RENAME_NOREPLACE)`，不支持时先检查再改名），目标已存在就整批回滚。
  - 对焦距离筛选（`filter_index.rs`）：拆出 `focus_distances_chunk`，不看 exiftool 退出码（一张出错它就返回 1），照常解析输出。
  - SuperPicky / 美学数据库：`SuperPickyFolder` / `AestheticsFolder` 新增 `unreadable`（存在但读不了的库）；前端单独一条提示（`dbNotice`，不带「打开文件夹失败」前缀），换文件夹时清掉。已截图验证（损坏的 report.db）。
- **第三批（同日）**：
  - 主错误条不再统一加「打开文件夹失败」前缀：`error` 存完整文案，调用方各写各的（`error.openFailed` / `marksLoadFailed` / `openExternalFailed` / `rotateFailed` / `renameUndoFailed`，用 `i18n.t` 免得窄依赖的回调拿到旧语言）。
  - 新模块 `replace.rs` 的 `replace_file()` 取代 `marks.rs`、`meta_editor.rs`、`ingest_meta.rs` 三套「临时文件再替换」：临时文件 `create_new`，替换后保留权限和（macOS）扩展属性与 ACL（Finder 标签、颜色），可选保留修改时间（改标记时不保留，让 Lightroom 发现变化；元数据编辑和导卡写 JPEG 时保留，跟以前一样）。
  - `meta_apply_xmp` 改成每个文件单独拿写锁，长批量不再挡住期间的打分（每次写都重新去磁盘找 sidecar，不丢中途新建的）。
- 审核剩余待办（未修）：没有装 ESLint；`App.tsx` 过大（3100+ 行）；`csp: null`；约 207 个可能无用的翻译键；「全部已存在而跳过」时导卡仍判定可格式化（只按大小和修改时间）；鸟类统计、接片、相机直连的 `unsafe` 未逐行审。

## 发布流程：mac 改在 CI 签名公证（2026-12-16，未提交，待设 secrets 后试跑）

- `.github/workflows/release.yml` 重写：打 `v*.*.*` tag 时 mac + Windows 都在 CI 打包，不再在本地签 mac 包。
  - plan：tag 必须和 `tauri.conf.json` 版本一致（`-rc` 后缀忽略），否则直接失败。
  - mac：证书导入临时钥匙串 → `tauri build`（设 `APPLE_SIGNING_IDENTITY` + `APPLE_ID/PASSWORD/TEAM_ID`，Tauri 签 app、开 hardened runtime、公证并装订）→ DMG 再签名 + `notarytool` 公证 + 装订（和本地 v0.3.0 的 DMG 一样）→ `codesign --verify`、`spctl` 检查 app 和 DMG。tag 构建缺 secrets 时直接失败，不会发出未签名的 DMG；手动运行缺 secrets 时打未签名包并给警告。
  - 两个平台都成功后，`release` job 才建 Draft Release 并上传安装包（重跑会覆盖），不再用 `tauri-action`。
  - Windows 仍未做代码签名（SmartScreen 首次运行会提示）。
- 需要在 Birdsville 仓库设 5 个 secrets（和 SuperPicky 同名，值读不出来，不能跨仓库复制）：`MACOS_CERTIFICATE`（Developer ID Application 证书加私钥的 .p12，base64）、`MACOS_CERTIFICATE_PWD`、`APPLE_ID`、`APPLE_APP_PASSWORD`、`MACOS_TEAM_ID`。
- CI 里 macOS 偶尔失败是 GitHub 的 macOS ARM 机器排不上队（"job was not acquired"），重跑即可，不是代码问题。

## 界面字号 / 颜色 / 图标整理（分支 `feat/ui-type-scale`，已提交）

spec `docs/superpowers/specs/2026-12-11-ui-type-scale-design.md`，plan `docs/superpowers/plans/2026-12-11-ui-type-scale.md`。

- 字号 token 全部改 rem（2xs 11 / xs 12 / sm 13 / base 14 / md 15 / lg 17 / xl 21 px），默认整体大一档；去掉所有 `text-[Npx]`。
- 设置里新增「界面大小」：标准 1 / 大 1.125 / 特大 1.25（`settings.uiSize`，`<html>` 根字号 = 16px × 系数；`uiScale()` / `useUiScale()` 给 JS 用）。照片区、缩略图请求尺寸、单张 100% 不受影响。胶片条高度、生涯列表卡片乘系数。
- 颜色：补 `bg-tertiary`；暗色 `text-tertiary` 128；中灰面板加深（`bg-primary` 仍 112），文字提亮；新增语义色 `warning / success / info / danger`，tsx 里不再有原生色板名和 hex。
- 图标：`src/ui/Icon.tsx` 的 `ICON`（xs/sm/md/lg/hero，rem 字符串）；评分一律 `★` 字符。
- `src/styleGuard.test.ts` 防回退（含 Tailwind 任意值里的 px，圆角和 macOS 红绿灯留白 `pl-[78px]` 除外）。
- 审核修正（2026-12-11）：对焦框颜色改用 `style`（SVG 属性不认 `var()`）；特大档筛选栏、单张/对比信息条、信息栏标签不再折行（`whitespace-nowrap`、筛选组可换行、信息条限宽、文件名截断）；新增截图用 `BV_UI_SIZE` / `BV_THEME`（只作用本次运行，不保存）。
- 已截图验证：网格（暗色标准/大/特大、中灰标准/特大）、单张（暗色特大、中灰标准）、对比（暗色特大、中灰大）。特大档对比视图里文件名会被截没（宽度不够，位置/缩放按钮优先）。

**待用户手动验收**：设置面板切换三档是否即时生效；导入对话框、鸟类统计（新鸟种 / 生涯列表）、各种对话框在特大档下是否有截断；中灰面板颜色是否满意。

---

## 面板开关与专注模式（分支 `feat/ui-type-scale`，已提交）

- 按键：Tab 开关左右两栏（有一栏开着就都关，都关就都开）；Shift+Tab 专注模式（藏工具栏、两栏、快捷键栏、胶片条，macOS 顶部留 28px 拖动条）；F7 左栏、F8 右栏、F6 胶片条。输入框里不触发。
- 记忆：左右栏状态存设置 `panelLeft`/`panelRight`（默认都开）；专注模式和胶片条不记忆。规则在 `src/panelLayout.ts`（有单测）。
- 中间区域左右边缘有收起把手（hover 出现，专注模式和统计页不显示）；打开统计页或回首页自动退出专注模式。
- 已截图验证（新增截图参数 `BV_PANELS=noleft|noright|none|focus`，只作用本次运行、不保存）：只关左栏、两栏都关、专注模式（网格、单张）。
- 待用户实测：按键手感；边缘把手（hover 才出现，截图拍不到）；窄窗口下右侧把手是否挡网格滚动条。

---

## 显示丝滑度优化（2026-12-13，用户试用满意）

- **单张大图无闪烁**（`src/Loupe.tsx`、`src/panels/InfoPanel.tsx`）：`Viewer` 双缓冲（`held`/`cur` + `img.decode()`）消除翻页闪黑和糊一下；`warm()` 对最紧邻的 `+1`/`-1` 预解码；100% 全尺寸图等 `decoded()` 完再显；平移改 `transform: translate3d` + `will-change: transform`（保留精确 `width`/`height` 不牺牲 100% 锐度）；`InfoPanel` 直方图加 60 ms 防抖，长按连拍过图不卡主线程。
- **千图首屏速度**（`src-tauri/src/thumbs.rs`、`src-tauri/src/lib.rs`、`src/Grid.tsx`、`src/App.tsx`、`src/marks.ts`）：`set_visible` 增加严格屏幕内区间 `[visFirst, visLast]`，`worker()` 和 `disk_worker()` 优先弹出视口内格子（左上→右下）再算 overscan（LIFO）；超过 100 项的大目录打开时立刻 `resetMarks(gen)` 并将全量 `captureTimes` / `openMarks` 错峰 120 ms，让首屏缩略图独占开场 I/O。
- **网格滚动瀑布流**（`src/Grid.tsx`、`src/styles.css`）：`dragIndices` 改为稳定的 `getDragIndices` 回调修复 `React.memo(Thumb)` 被击穿；503 取消退避缩为 `35 → 90 → 180 ms` 且滚停 45 ms 立刻 flush 失败格子；`.grid-row` 用 `translate3d` + `contain: layout style`，缩略图淡入缩至 `75ms ease-out`。

## 直连相机导入（macOS + Windows WPD，2026-12-12 / 14）

- `src-tauri/src/camera_device.rs`：跨平台抽象，统一支持 `ic://`（macOS）与 `wpd://`（Windows），含 WPD PnP 卷过滤、OLE/MTP 日期解析与路径拼接跨平台单元测试。
- macOS：`src-tauri/src/camera_mac.rs`（`ImageCaptureCore`）枚举并读取 USB 直连 MTP/PTP 相机（GoPro、DJI Osmo Pocket 等无 `/Volumes` 挂载点的设备），待实机测通。
- Windows：`src-tauri/src/camera_win.rs`（`windows 0.62` WPD `PortableDeviceApi`：`IPortableDeviceManager` 枚举、`IPortableDeviceContent` 递归扫描、`IPortableDeviceResources::GetStream` 分块流式读取与取消），待推送后由 `windows-latest` CI 编译验证与 Windows 真机实测。

## 导入预览与选择性导入（2026-12-14）

- 后端：`ingest.rs` 新增可选 `selected_paths` 过滤与 `plan.unselected` 防误格式化守卫（部分导入时 `verified_safe_to_format` 强制为 `false`）；新增 `src-tauri/src/ingest_thumbs.rs`（`ingestthumb://`，独立 4 线程 + 128 MB 纯内存 LRU，支持 320 px 网格缩略图与 1600 px 灯箱大图，弹窗关闭即释放）。
- 前端：`src/ingestSelection.ts`（+ 单测）、`src/IngestPreviewGrid.tsx`、`src/IngestDialog.tsx` 左右分栏宽弹窗：默认全选、最新日期在上、日期头三态复选框、单击/Shift 连选、双击或空格内置大图灯箱（预解码 `←`/`→` 翻页 + 直接切换勾选）、按日地点与导入计数实时联动。

## 已完成的工作

### 开发环境（M3 Max）
- Rust：用 Homebrew 的 `rustup`（keg-only 安装），PATH 已写入 `~/.zshrc`。**非交互 shell 要先执行** `export PATH=/opt/homebrew/opt/rustup/bin:$PATH`。Homebrew 的 `rust` 已取消链接（未卸载）。
- Node：24.23.0 LTS（`node@24`），替换了 23.7.0（已取消链接）。另有 pnpm 10。
- 原生依赖：`jpeg-turbo`（brew 安装，turbojpeg crate 通过 pkg-config 找到它），另外装了 `libraw` 0.21.4、`cmake`。
- 构建产物（2026-12-12）：暂不打包 iOS/Android，`src-tauri` 的 `crate-type` 从 Tauri 模板默认的 `["staticlib","cdylib","rlib"]` 改为 `["rlib"]`，不再生成几百 MB 的 `libbirdsville_lib.a`/`.dylib`（桌面端用不到）。以后要打移动包时改回来即可。历史遗留的旧哈希目录已清理（`target/` 54 GB → 11 GB）；`cargo clean -p birdsville` 只删当前指纹对应的产物，改过 `Cargo.toml` 后旧目录成孤儿需手动删，日常可用 `cargo-sweep` 清。

### `crates/bv-preview`（纯 Rust 库，不依赖 Tauri）
- 支持格式：NEF（含 HE / HE★）、CR3、ARW、RAF、ORF/ORI、DNG。不用第三方 RAW 库，全部自己解析。
- 模块：`source.rs`（定位读取 + 开头 128 KB 缓存）、`jpeg.rs`（读 SOF 拿尺寸，排除无损 JPEG）、`tiff.rs`（IFD 主链、SubIFD、Exif、尼康和奥巴的 MakerNote）、`cr3.rs`（ISO BMFF：trak1 + PRVW）、`raf.rs`、`thumb.rs`（turbojpeg DCT 缩放解码 → fast_image_resize 缩放 → 编码）。
- API：`RawFile::open(path)` → `info().largest()` / `info().smallest_at_least(px)` → `read(&img)`；缩略图用 `thumb::make_thumbnail(jpeg, long_edge, quality)`。
- 测试：`tests/samples.rs` 共 10 个样片测试 + 1 个单元测试，全部通过；clippy 无警告。
- 命令行：`bv-preview list FILE...` 和 `bv-preview bench DIR [--thumb 800] [--threads N] [--decode-full] [--out DIR]`。

### Tauri 最小原型（M0 第 2 步）
- 根目录：Vite + React 19 + TS（`src/`）；`src-tauri/` 是 workspace 成员，crate 名 `birdsville`，依赖 `bv-preview`。用 `pnpm`。
- `Cargo.toml` 给 dev profile 的所有依赖和 `bv-preview` 开了 `opt-level = 3`，否则 `tauri dev` 下缩略图慢得没法测。
- 后端：
  - `scanner.rs`：只读文件名/大小/mtime，不打开文件；扩展名不分大小写；跳过 `._*` 和点文件；同名 `.orf` 存在时丢掉 `.ori`；可选递归（最多 8 层）。
  - `thumbs.rs`：`thumb://localhost/<generation>-<index>`。命中内存 LRU（512 MB 上限）直接返回；否则压入 **LIFO 栈**，`可用核数-2` 个工作线程处理（M3 Max 上 14 个）。前端每次可见范围变化调用 `set_visible`，后端在范围两侧各加一倍余量，超出的任务回 503 取消；前端 `<img>` 出错且仍挂载时 150 ms 后重试。无预览的文件返回 "no preview" SVG（区别于取消）。`generation` 每次打开文件夹 +1，防止旧网格拿到新文件夹的图。
  - 注意：edition 2024 里 `gen` 是保留字，所以字段叫 `generation`。
- `bv-preview` 新增 `thumb::make_thumbnail_oriented` / `thumb::orient`：按 EXIF orientation 旋转像素（输出的缩略图不带 EXIF，必须先转正）。只有单元测试，**手头没有竖拍样片**（用户 2026 库和 raw.pixls 样片全是 orientation=1）。
- 前端：`Grid.tsx`（TanStack Virtual 按行虚拟化，overscan 3 行，格子大小可调 100–480）、`perf.ts`（fps 计、自动滚动测试）、`App.tsx`（工具栏 + HUD 显示各项耗时和后端统计）。
- 测试模式：`BV_OPEN=<目录> [BV_RECURSIVE=1] [BV_BENCH=1] ./target/release/birdsville`。`BV_BENCH=1` 时首屏填满后自动以 3000 和 12000 px/s 各滚一遍，结果以 `[bv]` 开头打印到 stderr。

#### 实测（release 构建，M3 Max，2026-12-07；系统文件缓存可能是热的，没法不用 sudo 清空）

| 文件夹 | 文件数 | 列目录 | 网格出现 | 首屏 24 张填满 | 3000 px/s 滚动 | 12000 px/s 滚动 |
|---|---|---|---|---|---|---|
| `2026/2026-10-26` | 1440（NEF+JPG） | 3.4 ms | 53 ms | 62 ms | 60 fps，0 掉帧，p99 18 ms | 60 fps，0 掉帧 |
| `2026/`（递归） | 14680 | 156 ms | 179 ms | 193 ms | 60 fps，0 掉帧 | 60 fps，0 掉帧，p99 18 ms |

- 缩略图平均 13–17 ms/张（含整张 JPG 的 1/8 DCT 解码），14 线程约 800 张/秒，12000 px/s 时也几乎不需要取消（只取消了 9 个）。
- 第一版没加余量时，每张新挂载的图都会被误取消一次（请求比 `set_visible` 先到），加了"两侧各一倍"余量后误取消为 0。
- 60 fps 可能是 WKWebView 的 rAF 上限，ProMotion 120 Hz 还没验证。

### UI 基础（M1 第 0 步，部分完成）
- Tailwind v4 + `src/styles.css` 里的设计变量（颜色/字号/圆角，改编自 RapidRAW，文件头注明来源）。主题：深色（默认）、中灰；`data-theme` 切换。打星/旗标/色标颜色固定，不随主题变。
- 字体：Poppins 打包在本地（`@fontsource/poppins`，不走 Google Fonts）；中文按 `<html lang>` 回退苹方 SC/TC、微软雅黑/正黑。
- 组件 `src/ui/`：Button（primary/secondary/ghost）、IconButton、SegmentedControl、Switch、Slider、Kbd、Popover。图标用 lucide-react。
- i18n：`src/i18n/`，react-i18next，zh-CN / zh-TW / en；默认跟随系统（zh-Hant/TW/HK/MO→繁体），设置里可切换，存在 localStorage。
- 设置：`src/settings.ts`（主题、性能数据开关）。性能 HUD 改成 `DevHud.tsx`，默认隐藏。
- macOS 隐藏原生标题栏（`titleBarStyle: Overlay`），红绿灯嵌在工具栏里，工具栏可拖动窗口。
- 截图验证：`screencapture -l<窗口号>` 只截本 App 窗口，窗口号用 CGWindowList 查（别截整屏，会拍到用户的其他窗口）。

### Lightroom 式布局（M1 第 0 步，2026-12-07）
- 用户在草图（https://claude.ai/artifact/LMH2LoB2rFKGEiqYhA72Sc）里选了 A；B（XnView 式）以后作为可切换布局加入。`src/Workspace.tsx` 按"布局 → 面板位置"组织，加 B 时只改这里。
- 左：`panels/FolderPanel.tsx` 目录树（`folder_roots` / `list_folders`，懒加载，自动展开到当前文件夹，显示每个文件夹的图片数，>5000 显示 5000+）。收藏夹、存储卡区块还没做。
- 中：`panels/GridPanel.tsx`：标题（项数、RAW+JPEG 已合并、包含子文件夹开关）、筛选（≥N 星、留用/未标记/排除、色标）、正方形格子网格、状态栏（位置、已打星/留用/排除计数、缩略图大小）。
- 右：`panels/InfoPanel.tsx`：预览、RGB 直方图（前端 canvas 算缩略图）、星级/旗标/色标按钮、EXIF（`file_info`）。
- 扫描时同名 RAW+JPEG（及 ORF+ORI）合并为一项，RAW 为主文件，`Entry.sidecars` 记配对扩展名。
- EXIF：`bv-preview` 的 TIFF walker 顺带读 Make/Model/Lens/曝光/光圈/ISO/焦距/拍摄时间（`PreviewInfo.meta`），JPEG 也从 APP1 读取——**JPG 的 EXIF 方向也因此修好了**。CR3、RAF 的 EXIF 还没读（显示 —）。
- 快捷键（同 Lightroom）：方向键/Home/End 移动，0–5 星，P/X/U 旗标，6–9 红黄绿蓝色标（再按一次清除），Tab 隐藏两侧面板，⌘O 打开文件夹。
- 星级和标记最初只在内存里；现已写入 XMP，见下节。
- 单张 / 对比视图按钮已放上但禁用。
- 实测：720 项 47 ms 出网格；整个 2026 库合并后 12967 项，列目录 231 ms、首屏 276 ms；两种滚动速度都 60 fps、0 掉帧。

### XMP 读写（M1，2026-12-07）
- 新 crate `crates/bv-xmp`（quick-xml 0.42）：读取、合并写回、JPEG APP1 内嵌；字段规则见 Design.md §8。
- `src-tauri/src/marks.rs`：`load_marks`（并行读）/`save_mark`（串行写，临时文件 + rename）。扫描时记录每项的 `.xmp`（任意大小写）。
- 前端 `marks.ts`：打开文件夹时读入，改动按顺序自动写回；写失败显示在顶部错误条。读入不会覆盖用户在读入完成前做的改动。
- 验证（全部在 `samples/xmp-test/` 副本上）：
  - ExifTool 写的 Rating/Label/Pick/Rating=-1、SuperPicky 的中文色标、JPG 内嵌评分都能正确读入；
  - 写入后 ExifTool 读回正确，SuperPicky 的标题和说明保留，JPG 像素逐字节相同、EXIF 完好；
  - 2026 全库 12967 项读标记 226 ms（并行前 1448 ms），不影响首屏和 60 fps。
- 用户已在 Lightroom / DxO 中用 `samples/xmp-test/` 副本验证（Lightroom 需"从文件读取元数据"，DxO 需"从图像读取"或开同步）。
- 已知：保存时会把 SuperPicky 的中文"蓝色"改写成英文"Blue"（用户选定写英文）。
- 用户实测（2026-12-07）：Lightroom 读到星级、红/蓝色标、留用；DxO PhotoLab 10 在"从图像读取"后读到星级和红/黄/绿/蓝色标，读不到留用（DxO 不从 XMP 读旗标，预期内）。
- 修复：Lightroom 不认 `xmp:Rating -1`，而 Birdsville 把它读成排除，用户再按 X 时被当成"没变化"跳过写入。现在每次按键都写，把旧写法改成 `xmpDM:pick -1`。**用户复测：Lightroom 的排除已正常。**
- DxO 开同步时会用自己的格式（XMP Core 5.5.0，元素形式）重写 sidecar，Birdsville 能正常读；两边都会写同一个文件，以最后写入的为准。

### 测试素材
- **用户原片（只读，绝不写入）**：
  - `/Volumes/990PRO4TB/2026/`：188 GB，约 3900 张 NEF、1 万张 JPG、几个 MOV
  - `/Volumes/990PRO4TB/2026/2026-10-26`：720 NEF + 720 JPG + 2 MOV，**用作网格压力测试文件夹**
  - `/Volumes/990PRO4TB/2026-12-03`：187 NEF，已被 SuperPicky 按"鸟种/星级"分到子文件夹，并写好了 XMP
  - 需要写 XMP、移动文件或运行 SuperPicky 的测试，必须先复制一份
- **raw.pixls.us 样片（CC0）**：`samples/raw-pixls/`，共 498 MB，已加入 gitignore。包括 Z8 / Z9（Lossless、HE、HE★）、佳能 R5、索尼 A1、富士 X-H2S、OM-1、OM-1 II（含 .ori）、OM-3、E-M1X。

### 实测结论（详见 Design.md 4.4.1）
- Z8 / Z9 所有压缩方式（包括 HE 和 HE★）都内嵌 **8256×5504 全尺寸 JPEG**，浏览和 100% 查看都不用解 RAW。
- 富士（4416 px）和奥巴（3200 px）的内嵌图不是全尺寸，**100% 查看必须用 LibRaw 解码**。
- 速度：720 张 NEF 全流程 0.70 秒，全库 4101 个文件 3.8 秒；单张读出全尺寸预览约 0.3 ms，800px 缩略图约 9 ms。
- Lightroom 生成的 `-Fill.dng` 没有内嵌预览，需要靠系统解码器兜底。

---

## 已做出的决定（相对 Design.md 的调整）

1. **核心逻辑放在独立 crate 里**（`crates/*`），Tauri 应用只是依赖它，这样核心逻辑可以脱离 App 单独测试和测速。
2. **缩略图从中等预览（约 1620 px）生成**，不从全尺寸图生成。网格缩略图用 **800 px**（Retina），每张约 50 KB。
3. **单张视图解码到屏幕尺寸**，因为全尺寸 8K 解码要约 73 ms。只有放大到 100% 时才用全尺寸。
4. **"内嵌图先显示、LibRaw 后台解码后淡入替换"要在 M1 实现**，不能拖到 M4，因为富士和奥巴用户离不开它。
5. **奥巴的 `.orf` 和 `.ori` 伴随文件在网格里合并为一项**（类似 RAW+JPEG 配对）。
6. 奥巴 MakerNote 里那张 160×120 的小缩略图不去读取，没有用处。
7. **界面与多语言**（详见 Design.md §2.3）：首发支持简体、繁体、英文；外观借鉴 RapidRAW，可直接复用其代码（注明来源），布局和快捷键沿用 Lightroom 习惯。M1 第 0 步先搭主题参数、布局骨架和 i18n 框架，再做功能。
8. **开源**：AGPL-3.0-or-later，GitHub 公开仓库 `jamesphotography/birdsville`。git 作者用 GitHub noreply 邮箱（已写入本仓库的 git config）。
9. 缩略图解码前检查 JPEG 头尺寸（防止恶意文件把内存撑爆）：baseline 上限 2 亿像素；渐进式和非交错式（第一段扫描分量少于图像分量，libjpeg 同样整图缓冲，判断见 `jpeg::buffers_whole_image`）上限 5000 万像素，并要求每 512 像素至少 1 字节数据、扫描次数 ≤ 100，且全局一次只解一张；缩放后的 RGB 缓冲区 ≤ 64 MB。
10. **XMP 互通以 Lightroom Classic 为准**（2026-12-07 定案，字段见 Design.md §8）：Lightroom 星级、色标、留用、排除全通；DxO PhotoLab 只通星级和色标，旗标不管（DxO 不从 XMP 读）。**Bridge 不专门适配**：它只认 `Rating=-1` 为排除、不读 `xmpDM:pick`、默认色标名不同；为了不让 DxO 把 -1 读成 5 星，不写 -1。以后有需要再加"兼容 Bridge"设置。
11. 单独的 JPG 把标记写进文件内（用户选择），RAW 写 sidecar；色标写英文；每次改动自动写入。

---

### 单张视图 Loupe（M1，2026-12-07，提交 02bd531，用户试用满意）
- 后端 `src-tauri/src/previews.rs`：`preview://localhost/<generation>-<index>-<size>`，size 为设备像素长边（前端按 512 取整，最小 1024），0 = 全尺寸。独立 3 线程 LIFO 池（不排在网格缩略图后面），相同请求合并为一个任务，384 MB LRU；`set_preview_wanted(generation, indices)` 之外的排队任务回 503。
  - 方向为 1 且内嵌图不大于所需尺寸时，原样返回相机 JPEG（先过 `thumb::check_source` 的炸弹检查）；否则 `thumb::make_preview_oriented` 解码缩放并转正（解码缓冲上限 256 MB），质量 90。
- `bv-preview/thumb.rs`：尺寸检查抽成 `checked_header`，新增 `check_source`、`make_preview_oriented`。
- 前端 `src/Loupe.tsx`：三层叠放（网格缩略图 → 屏幕尺寸预览 → 100% 时全尺寸），加载完再盖上。图片一律 `image-orientation: none`。
  - 100% = 1 图像像素对 1 物理像素（Retina 上 CSS 缩放 1/dpr）。
  - 鼠标：适合窗口时放大镜（zoom-in），点击处放大到 100% 且该点留在光标下；100% 时手形（grab），拖动平移（grabbing），不拖动的单击回到适合窗口。Z / 空格以当前中心切换，有 160 ms 过渡。
  - 翻页保持缩放和相对中心位置（100% 下连拍对焦检查）。预取顺序 +1、-1、+2、-2，在当前图加载完后才开始；100% 时额外预取下一张全尺寸。
  - 左下角信息条：文件名、位置、缩放、星级/色标/旗标。
- App：G 网格 / E 单张 / 网格中 Enter 或双击格子进入单张 / Esc 返回网格；单张内 ←/→ 翻页，↑/↓ 不动；打星、标记照旧。工具栏"单张"已启用。
- `BV_BENCH=1` 新增单张翻页计时；`BV_LOUPE=fit|full` 启动即进入单张（截图用，因为 osascript 没有发按键的权限）。
- 实测（2026-10-26 文件夹，Z9 NEF，release）：连续快翻 p50 33 / p95 39 ms；按 300 ms 节奏翻（预取生效）p50 15 / p95 17 ms。截图确认适合窗口和 100% 显示正确、清晰。
- 竖拍样片仍然没有。

### 胶片条（M1，2026-12-07，已提交）
- `src/Filmstrip.tsx`：单张视图下方，高 96 px，TanStack Virtual 横向虚拟化，正方形格子；当前张居中高亮，点击切换，竖向滚轮转成横向滚动。格子上显示星级、色标、旗标，排除的变暗。
- 显示时由胶片条负责 `set_visible`（可见范围再加当前张前后 2 张）；F6 隐藏后改由 Loupe 自己报告（`ownsThumbRange`）。
- `Grid.tsx` 抽出 `ThumbImage`（带取消重试的缩略图），网格和胶片条共用。
- 实测：翻页 bench 连续快翻 p50 9 / p95 17 ms，按 300 ms 节奏 p50 14 ms；网格滚动仍 60 fps、0 掉帧。截图确认显示正确。

### 目录树 Finder 化（M1，2026-12-07，已提交）
- 用户反馈：看 Mac 上的图片或文稿目录要点很多层。现在按 Finder 的逻辑：
  - 系统盘（`/Volumes` 里指向 `/` 的符号链接，名称取自它，如 "Macintosh HD"）排第一，路径为 `/`；展开后**先列出图片、影片、文稿、桌面、下载、主目录**，再列出 `/` 下的文件夹。这几个文件夹的名称跟随界面语言（图片/圖片/Pictures）。
  - 其他卷：只显示真正的挂载点（`statfs` 的 `f_mntonname` 等于该路径），并跳过带 `MNT_DONTBROWSE` 标志的卷。Recovery、Time Machine 以及 `/Volumes` 里残留的普通目录都不显示。SMB/AFP/NFS/WebDAV 卷用服务器图标（`kind: network`）。
  - Windows/Linux：用户文件夹放在顶层。
- 隐藏文件夹：点开头的名称 + macOS `UF_HIDDEN` 标志（同 Finder，所以 `/` 下只剩 Applications/Library/System/Users）+ Windows hidden 属性。默认不显示，设置里有"显示隐藏文件夹"开关（`settings.showHidden`）；同时影响目录树和"包含子文件夹"递归扫描（`scanner::list` 的 `show_hidden`，打开的文件夹本身即使是隐藏的也照常列出）。
- `FolderNode.kind`：system/volume/network/home/pictures/movies/documents/desktop/downloads，前端据此选图标和译名。同一文件夹可能出现两次（系统盘下的"图片"和主目录下的 Pictures），所以行的 key 用树中位置。
- 新增 `libc`（仅 macOS）。`folder_roots` 改为 async（网络卷 stat 可能慢）。
- 测试：scanner 新增隐藏文件夹测试；截图确认系统盘展开和卷列表正确。

### 对比视图 Compare（M1，2026-12-07，已提交）
- `src/Compare.tsx`：左"选择"、右"候选"，两侧共用一个 `useZoom`，缩放和中心位置联动（100% 下两张看同一处）。工具栏"对比"已启用（至少 2 项）。
- `Loupe.tsx` 拆出可复用的 `Viewer`（单张可缩放图像）、`useZoom`（缩放状态 + Z/空格）、`MarkBadges`、`warm`（预取）。
- App：`cmp = {sel, cand, active}`；`selected` 始终等于激活那一侧，所以信息面板、打星/旗标键、胶片条都不用改。点击某一侧即激活（同时照常点击放大）。
  - C 进入：当前照片为选择，下一张为候选，激活选择。
  - ←/→ 换候选（跳过选择）并激活候选；Home/End 第一/最后；↑ 候选设为选择、下一张为新候选；↓ 互换。G / E / Esc 离开（E 进入单张时显示激活的那张）。
  - 胶片条：激活的那张用强调色框，另一张用灰框；点击选择那张激活左侧，点击其他照片设为候选。
  - 预取候选的前后各 1 张（100% 时含全尺寸）。
- `BV_COMPARE=1` 启动即进入对比（截图用，可和 `BV_LOUPE=full` 一起用）。
- 激活框要画在图片之上（单独叠一层 ring），否则被图片盖住。
- 截图确认：适合窗口、100% 联动、激活框正确。键盘和点击操作需用户试。

### 网格标题跟随语言（2026-12-07，已提交）
- `open_folder` 返回 `kind`（`folders::standard_kind`：主目录下的 Pictures/Movies/Documents/Desktop/Downloads），网格标题显示"图片"等译名。

### 底部快捷键栏（2026-12-07，已提交）
- 用户要求：在界面上显示当前页面的快捷键，忘了也能看到。`src/ShortcutBar.tsx`：窗口最底部一行，按视图（网格/单张/对比）列出快捷键，常用的在前，放不下的从右边截掉。鼠标操作（单击、双击、拖动）也以按键样式列出。
- 设置里有"底部显示快捷键"开关（`settings.shortcutBar`，默认开）。
- 对比视图原来的一行提示删掉，缩放状态挪到两侧信息条里。
- 只列当前页面此刻能用的操作（用户要求）：每项可带 `needs`（items / compare / recent），没有照片时不列移动和打标记，少于 2 张不列对比；默认页只列 ⌘O、Enter 继续上次、Tab。
- 以后加快捷键时，要同步更新 `ShortcutBar.tsx` 的 `ITEMS` 和 i18n 的 `keys`。

### 最近打开的文件夹（2026-12-07，已提交）
- `src/recent.ts`：最近 10 个文件夹存在 localStorage（`bv.recent`：路径、是否含子文件夹、打开时间、标准文件夹类型），每次成功打开时更新。
- 默认页 `src/Welcome.tsx`："继续上次"大卡片（Enter 直接打开）+"最近打开"列表（相对时间、悬停出现 × 移除、清空）。不可用的文件夹（如外接盘未接）变灰、不能点击，由新命令 `existing_dirs` 检查。
- 打开文件夹后，工具栏多一个"最近打开"按钮（History 图标）弹出同一列表。`Popover` 的 children 现在可以是 `(close) => …`。
- 重新打开时恢复当时的"包含子文件夹"设置。不自动打开上次的文件夹（用户要的是在默认页显示）。

### 盘速指示（2026-12-07，已提交，用户试用通过）
- 设计：`docs/superpowers/specs/2026-12-07-drive-speed-design.md`；计划：`docs/superpowers/plans/2026-12-07-drive-speed.md`。
- 起因：本地盘已够快，磁盘缓存先搁置。先让用户看到每个盘的读取速度，尤其是两台 NAS。
- 目录树顶层每个盘右侧显示圆点和速度。五档：红 <50、橙 50–200、黄 200–500、绿 500–1000、蓝 ≥1000 MB/s（MB = 10^6 字节）。蓝档用来区分三星 T 系列这类 USB 移动 SSD 和本机盘、雷电硬盘盒。悬停显示打开延迟、测试时间、盘类型。
- 后端 `src-tauri/src/drives.rs`：
  - 只读：用 `F_NOCACHE` 读现有的 ≥16 MiB 文件，从随机位置开始，读到文件末尾后回到开头继续；先读 16 MiB，100 ms 内读完就继续读到 128 MiB。
  - 跳过 iCloud 未下载的文件（`SF_DATALESS`），否则读它会触发下载。
  - 固态盘（`diskutil info` 的 SolidState）启动时测；机械盘、网络盘只在用户展开或打开它的文件夹时测（3 秒后，并先等缩略图队列空闲，最多 20 秒），这样不会唤醒休眠的盘。
  - 每个盘 10 分钟内不重测（找不到大文件时 1 分钟）；同一时间只测一个盘；整次测试 30 秒超时，NAS 卡住也不会拖住后续测速。
- 前端：`src/drives.ts`（结果存 localStorage `bv.drives`，启动时先淡色显示旧结果）；`FolderPanel.tsx` 的 `DriveBadge`；设置里有"测量磁盘速度"开关（默认开）。
- 实测：Macintosh HD 3.2 GB/s、990PRO4TB 2.5 GB/s、Acasis8TB 2.2 GB/s（均为蓝色）；NAS "Lightroom" 72 MB/s（橙色，当时缩略图也在从同一台 NAS 加载，加入"等缩略图空闲"之前测的）。
- 暂缓的小问题：测速失败在悬停提示里没有说明；`/Volumes` 以外挂载的网络盘会被算到系统盘头上；关掉设置不会取消已经排队的测速。

### 慢盘目录树只列名字（2026-12-07，已提交，用户试用通过）
- 实测 NAS：展开 `Lightroom/2025`（157 个子文件夹），只列名字 0.008 秒；原来要逐个进入子文件夹统计图片数，共 47 秒。缩略图 17 张/秒（本机约 800 张/秒），慢在解析文件结构（约 500 ms/张），不在带宽。
- 慢盘 = 测过速且 < 500 MB/s，或者还没测过的网络盘。`list_folders(light)`：只读当前文件夹，每个子文件夹先显示展开箭头，点开后发现是空的就去掉箭头；打开某个文件夹时用 `count_folder` 补上这个文件夹的图片数。网络卷在启动时也不读它的根目录，避免唤醒 NAS。
- 判断子文件夹改用 readdir 自带的类型，只有符号链接才额外 stat。
- 用户的决定：先用几天，再决定做缩略图磁盘缓存还是工作区。工作区（第 2 个项目）已定：写回的是 DNG/TIFF/PSD 等新文件，文件名加 `_bv`；原始 RAW 不动；用户手动点"写回"；Lightroom 以后不碰 NAS。

### 多选（2026-12-07，已提交，用户试用过）
- 设计 `docs/superpowers/specs/2026-12-07-multi-select-design.md`，计划 `docs/superpowers/plans/2026-12-07-multi-select.md`，执行记录 `.superpowers/sdd/2026-12-07-multi-select/progress.md`（gitignore）。
- `src/selection.ts` 纯函数 + vitest（`pnpm test`，14 个测试）。`App.tsx` 用 `sel: Selection`，`selected = sel.active`。
- 规则同 Lightroom：⌘ / Shift 单击、⌘A、⌘D、Shift+方向键；网格里打标记作用于整个选择；单张里主动多选（Shift+方向键、⌘A、胶片条点选）后也作用于全部并提示张数（#189，2026-12-28），从网格带进来的多选只改当前张；对比只改当前张；正好 2 张时 C 对比这两张；Mac 上 Ctrl 单击当右键。
- 多选时（≥2 张）选中的照片左上角有蓝底白勾（`--color-select: #2f6fed`；主题强调色是白色，所以不能用 accent），其他选中照片是细框，当前张是粗框。只选一张不显示勾。
- 实测：2026 全库递归（3914 项）两种速度滚动 60 fps、0 掉帧。⌘A 后滚动和各种点击要用户手动试（osascript 无按键权限）。
- 暂缓的小问题：打开文件夹后直接 Shift 单击从第 1 张开始选；对比视图里 ⌘A 会触发网页全选；快捷键栏缺 Shift+方向键和单张视图的 ⌘A/⌘D。

### 发送到编辑器 + 临时工作区（2026-12-07，Antigravity 按计划实现，待用户实测与 Claude 审核）
- 设计 `docs/superpowers/specs/2026-12-07-workspace-design.md`，计划 `docs/superpowers/plans/2026-12-07-send-to-editor.md`。
- 后端：
  - `src-tauri/src/staging.rs`：批次清单（`.birdsville-batch.json`，不可信输入校验）、分块复制与进度/取消清理、大小写不敏感 sidecar 查找（`.xmp`/`.dop`）、成果分类与过滤、`_bv` 防覆盖命名、`.dop` 冲突检测、逐项持久化 `written` 的原子写回、断点重试、安全放弃（17 个单元测试全通过）。
  - `src-tauri/src/editors.rs`：默认编辑器检测（DxO PhotoLab 10 / Photoshop 2027，按 `.app` 路径保存）、`open -a`、`open -R`（2 个单元测试全通过）。
  - `marks::Store::xmp_path` 与 `lib.rs` 10 个命令（`editor_defaults`、`editor_name`、`default_staging_dir`、`send_to_editor`、`send_cancel`、`batches_list`、`batch_plan`、`batch_write_back`、`batch_discard`、`reveal`）；并发互斥（`busy`）、空间校验（`noSpace`）、节流 `send-progress` 事件。
- 前端：
  - `src/drives.ts` 统一 `registerRoots` / `driveRootOf` / `isSlow(root, mbps)`（`STAGING_MBPS = 100`）；`src/sendto.ts` + `src/sendto.test.ts`（2 个测试通过）。
  - `src/ui/ContextMenu.tsx`、`src/SendMenu.tsx`、`src/EditorsSettings.tsx`、`src/Batches.tsx`：网格/胶片条/单张/对比右键菜单（悬停展开「发送到 ▸」、复制路径 / 多选批量复制路径、在访达/文件资源管理器中显示）、工具栏发送按钮与「临时工作区」角标按钮、`⌘E` / `⌘⌥E` 快捷键、进度条与完成提示条、写回确认表（含 `.dop` 冲突勾选、`sourceMissing` 重选来源、失败重试）与放弃二次确认；`GridPanel` 待写回提示；`ShortcutBar` 与简/繁/英 i18n 同步更新。
  - `.dop` 角标：`scanner.rs` 扫描目录时零额外 I/O 记录 `has_dop`（大小写不敏感），网格、胶片条、单张和对比视图显示 `DOP` 小标记。
- 自动化验证：`cargo test`（89 单元/集成测试 + 1 doctest）、`cargo clippy --all-targets`（0 警告）、`pnpm test`（16/16）、`pnpm build` 全部通过。
- 用户试用：已在真实 DxO 流程验证 `.dop` 写回与右键菜单，反馈通过并提交。

### 对焦点显示与智能 100% 缩放（2026-12-07，已提交，用户试用通过）
- 后端 `src-tauri/src/focus.rs`：常驻 `exiftool -stay_open True -@ -` 进程（自动兜底 `/opt/homebrew/bin/exiftool`）+ 512 条 LRU 缓存；移植 6 大品牌算法（Nikon 含 DX 裁切、Sony、Canon、Olympus/OM、Fujifilm 含主体/眼部框、Panasonic），补齐 `Orientation = 3/6/8` 旋转与宽高互换。3 个单元测试（含 5 张真机 RAW 样片）全部通过。
- 前端：`src/focus.ts`（缓存+预取）、`src/FocusOverlay.tsx`（取景器四角 L 型括号 + 中空微十字 + 暗色外描边，合焦翠绿 / 未合焦琥珀橙虚线 / 眼部亮青 / 主体柔白虚线），接入 `Loupe.tsx` 与 `Compare.tsx`。
- 交互：`F` 键和工具栏准星按钮开关（记忆在 `settings.showFocusPoint`）；`Z` / `空格` 放大到 100% 时，有对焦点以对焦点为中心、无对焦点以鼠标悬停位置为中心。

### 旋转与 SuperPicky 选鸟结果数据库接入（2026-12-07，已提交，用户试用通过）
- **非破坏性旋转**：
  - `crates/bv-xmp` 支持 `tiff:Orientation` 读写（只打星/标记时保留原有方向）；`marks::Store::rotate` 持久化方向，`thumbs.rs` / `previews.rs` / `focus.rs` 同步按新方向渲染与旋转对焦框。
  - 入口：`⌘[` / `⌘]` 快捷键（网格支持多选）、工具栏按钮、右键菜单；同步更新 `ShortcutBar` 和三份 i18n。
- **SuperPicky `.superpicky/report.db` 只读接入**：
  - `src-tauri/src/superpicky.rs`（`rusqlite` bundled SQLite）：严格只读打开，针对无 `-shm` 的 WAL 数据库自动 fallback 到 `file:...?mode=ro&immutable=1`；自动向上探测祖先目录（如鸟种子目录）并在递归浏览父目录（如 `2026/`）时自动合并多个日期子目录的 `report.db`；动态探测表列兼容旧 schema。
  - 前端：无数据库时零干扰；有数据库时在 `GridPanel` 出现 SuperPicky 筛选与排序条（鸟种、精选、飞版、精焦/合焦/失焦、有鸟/无鸟；按文件名/头部锐度/美学分/罕见度/颜值排序），网格卡片右上角显示精选/飞版/对焦角标，右侧 `InfoPanel` 显示完整 SuperPicky 选鸟详情卡片（含 IUCN、置信度、疑似鸟种、连拍组、选片备注）。
- 验证：`cargo test`（95+1）、`cargo clippy --all-targets`（0 警告）、`pnpm test`（16/16）、`pnpm tauri build --no-bundle` 全部通过；已在真实目录 `/Volumes/990PRO4TB/2026/2026-10-23/` 实测通过。

### M2-A 目录与文件管理（2026-12-08 提交；Claude 两轮审核通过，用户在 NAS 上验证了"无法恢复"二次确认）
- 审核后修复：刷新期间先清空选中、打标记按键暂停到选中按筛选结果里的位置恢复为止（NAS 上 XMP 读几秒，旧序号会指向别的照片）；开着 SuperPicky 筛选时等其结果；打开别的文件夹会解除暂停。
- 设计：`docs/superpowers/specs/2026-12-07-ingest-and-file-mgmt-design.md`；计划：`docs/superpowers/plans/2026-12-07-file-management.md`。
- 后端：
  - `staging::copy_file_atomic` 补齐 `sync_all()` 与 `File::set_modified` 保留原 mtime。
  - `src-tauri/src/fileops.rs`：复用 `staging::sidecars_of` 收集完整 File Bundle（主片 + 配对 JPG/ORI + `.xmp` + `.dop`）；整组统一 `-2` 重名改名；同卷 `rename` 回滚与跨卷整组复制校验完再删源；文件夹新建/重命名/文件计数/未写回批次检测（`affected_batches`）；废纸篓在 macOS 显式使用 `trash` crate `DeleteMethod::NsFileManager`，失败绝不静默永久删除，精确报告 `remaining` 与 `partial_trashed`（8 个单元测试全通过）。
  - `lib.rs`：新增 11 个文件/文件夹命令与 macOS 顶部「文件」菜单（`⌘O` 打开、无快捷键的移动/复制/移入废纸篓，动态随选择启用/禁用）；`tauri.conf.json` 设 `dragDropEnabled: false` 避免拦截内部 HTML5 拖拽。
- 前端：
  - `src/marks.ts` 导出 `flushMarks()`（`marks.test.ts` 验证写入队列排空再移动）；`src/favorites.ts`（`favorites.test.ts`）与 `recent.ts` 的 `renameRecentPrefix` 同步重命名路径。
  - `FolderPanel.tsx` 收藏夹置顶区块、文件夹右键新建/重命名/废纸篓/未写回批次提醒、永久删除二次确认含文件数、拖放高亮；`FileOpsDialogs.tsx` 目标选择器（含 Lightroom/DxO/SuperPicky 提示）、废纸篓确认与 NAS 永久删除二次确认；`SendMenu.tsx` 增加无快捷键的移动/复制/移入废纸篓；`App.tsx` 移除重复 `⌘O` 监听并给 `load()` 增加 `refresh` 刷新模式（保持视图与选中位置、不写最近打开）；`Grid.tsx` 支持拖拽多选到目录树。
- 自动化验证：`cargo test`（103+1）、`cargo clippy --all-targets`（0 警告）、`pnpm test`（20/20，含 `restorePos` 筛选后删除恢复测试）、`pnpm build` 全部通过。
- 复核修正：筛选态刷新后按 `items` 位置精准恢复选中（并退出对比视图）；子文件夹重命名/删除与复制到当前目录内均自动刷新；原生顶部「文件」菜单文字随语言切换同步更新；文件操作期间暂停打标记与旋转按键；`resolve_bundles` 发现过期 `generation` 时返回 `"folder changed"` 错误。
- 待用户真机验证：`samples/fileops-test/` 副本测试拖拽、移动/复制/废纸篓与顶部「文件」菜单，以及在 NAS 上用空测试文件验证「无法恢复」二次确认框。

### M2-B 相机存储卡导入（2026-12-08 完成，已提交并合并；真实存储卡实测待用户有卡时再做）
- 设计：`docs/superpowers/specs/2026-12-07-ingest-and-file-mgmt-design.md`（§3）；计划：`docs/superpowers/plans/2026-12-08-ingest.md`。
- 后端：
  - `src-tauri/src/scanner.rs`：`EXTENSIONS` 与 `rank` 补齐 `hif`/`heif`（含 `recognises_heif` 测试），导进来的 HEIF 在网格中可见。
  - `src-tauri/src/ingest.rs`（9 个单元测试全通过）：
    - `is_camera_card` / `detect_cards`：自动探测外接卷上的 `DCIM`、`PRIVATE/M4ROOT`、`PRIVATE/AVCHD` 并读取容量。
    - `scan_sources`：6 类精准分类（RAW 含 `.ori` 跟随 `.orf`、独立 JPG/HEIF、配对伴随 JPG、视频、可选 `.srt`/Sony `M01.xml`、始终跳过 `.lrf`/`.thm`/`.ctg`/`.mrk`/`._*`/`MISC/`/`AVF_INFO/` 等）；跨双卡槽与目标日期目录联合配对伴随 JPG；复用 `staging::sidecars_of` 携带 `.xmp`/`.dop`；优先读 EXIF `DateTimeOriginal` 定日期，回退本地 `mtime`。
    - `target_dir_for` / `plan_ingest`：支持 `YYYY/YYYY-MM-DD`、`YYYY-MM-DD`、扁平三种日期模板；视频自动分流 `<日期>/Video/`；按文件名 + 大小 + `mtime`（±2s）去重（含双卡槽备份卡去重）；撞名自动加 `-2`（整组伴随文件同步改名，绝不覆盖/跳过）。
    - `check_space` / `run_ingest` / `verify_file_xxh3` / `eject_card`：引入 `xxhash-rust`（`xxh3`）；1 MiB 分块读一次卡同时写主/备盘 `.bv-tmp-*` 并流式算哈希，`flush` + `sync_all` + `set_modified` 保留 mtime + 核对字节数 + `rename`；照片默认读回校验、视频按 `verifyVideos` 可选校验；全部通过报告 `verifiedSafeToFormat`；取消立即清理 `.bv-tmp-*`；macOS `diskutil eject` 安全弹出。
  - `src-tauri/src/lib.rs`：注册 `IngestState` 互斥、`ingest_cards` / `ingest_scan` / `ingest_start`（节流发射 `ingest-progress`） / `ingest_cancel` / `ingest_eject` 5 个命令，顶部「文件」菜单增加「从存储卡导入…」（无快捷键，随语言同步）。
- 前端：
  - `src/ingest.ts`（`ingest.test.ts` 验证默认偏好与持久化）、`src/IngestDialog.tsx`（多卡/手动目录来源、6 类摘要、伴随 JPG 明确提示「跳过了 N 个与 RAW 配对的 JPG」、已忽略文件折叠详情、日期结构/双备份/视频校验选项、实时进度与「已校验，可以格式化存储卡」报告横幅、一键打开目标或安全弹出）。
  - `FolderPanel.tsx` 在收藏夹与文件夹间新增「存储卡」区块（无卡时隐藏，窗口聚焦自动刷新）；`App.tsx` 工具栏新增导入图标按钮与菜单接线，弹窗期间暂停全局快捷键；补齐简/繁/英三份 i18n。
  - 统一全应用可复制报错组件 `src/ui/ErrorBanner.tsx`（开启 `select-text` + 一键「复制」按钮及剪贴板回退），统一替换 `App.tsx`、`Batches.tsx`、`IngestDialog.tsx`、`FolderPanel.tsx`、`FileOpsDialogs.tsx` 中的全部报错提示。
  - `src-tauri/src/folders.rs`：macOS 挂载卷过滤掉 `.dmg` 磁盘映像（`diskutil info -plist` 检测 `BusProtocol == "Disk Image"`），左侧目录树与存储卡检测不再把挂载的 DMG 当成硬盘显示。
  - **品牌图标**：以用户实拍的澳洲紫冠细尾鹩莺（Purple-crowned Fairywren）为原型制作极简几何镜头环图标（变体 3B 白底作为系统应用图标，按 macOS HIG 圆角矩形规范生成全套 `src-tauri/icons/` `.icns`/`.ico`/`.png`；同时保留浅色 [logo-light.svg](assets/logo-light.svg) 与深色 [logo-dark.svg](assets/logo-dark.svg) 两套矢量源文件在 `assets/`）。
- **GitHub Actions CI & 打包发布流程**：
  - `bv-preview` / `birdsville` 新增可选 `vendor-turbojpeg` feature（`turbojpeg/cmake`），配合 `TURBOJPEG_SOURCE=vendor` + `TURBOJPEG_STATIC=1` 静态链接 `libjpeg-turbo`，确保发布的 macOS `.dmg`/`.app` 与 Windows `.msi`/`.exe` 不依赖外部 Homebrew `.dylib` 或系统库；本地开发默认仍走 `pkg-config` 保持编译速度。
  - `.github/workflows/ci.yml`：push/PR 自动跑前端 `pnpm test` + `pnpm build`，并在 `macos-15` 与 `windows-latest` 跑 Rust 测试与 `clippy -D warnings`。
  - `.github/workflows/release.yml`：对齐 SuperPicky 发布习惯——推 `v*.*.*` 标签自动为 macOS（`macos-15` ARM64）与 Windows（`windows-latest` x64）构建安装包并创建 Draft Release（含 `-rc`/`-RC` 自动标 Prerelease）；支持手动 `workflow_dispatch` 按 `all`/`mac`/`windows` 单平台试打包；macOS 签名/公证 Secrets 直接兼容 SuperPicky 命名（`MACOS_CERTIFICATE`、`MACOS_CERTIFICATE_PWD`、`APPLE_ID`、`APPLE_APP_PASSWORD`、`MACOS_TEAM_ID`，未配时自动未签名构建）。
- 验证：`cargo test`（113+1）、`cargo clippy --all-targets`（0 警告）、`pnpm test`（22/22）、`pnpm tauri build --no-bundle` 全部通过；已在 `samples/ingest-test/` 建立双卡槽+无人机模拟副本。真实存储卡插卡自动识别、实测速度与安全弹出待用户手头有卡时再测。
- 审核修复：任务 1–11 已完成（未做任务：无；详见 `docs/superpowers/plans/2026-12-08-review-fixes.md` 与 `docs/REVIEW-2026-12-08.md` 末尾状态表）。

## 下一步

- **鸟类统计第一版（2026-12-10，已合并；其「待确认」逐张流程已被下面的「按鸟种确认」改版取代，下面两段中与此相关的条目仅作历史记录）**：设计 `docs/superpowers/specs/2026-12-09-bird-stats-design.md`，计划 `docs/superpowers/plans/2026-12-09-bird-stats.md`。顶栏鸟图标 →「鸟类统计」页：添加图库根目录 → 手动「扫描」（不自动扫）汇总所有 `.superpicky/report.db` → 「待确认」逐组确认/改为…/排除（**只有确认过的鸟种才计入统计**，确认存在 Birdsville 自己的 `birdstats.sqlite`，SuperPicky 重跑不影响）→ 总览 / 生涯鸟种墙（No.N）/ 时间（年、月）/ 地区（国家→州省）/ 单种详情（撤销确认、双击跳原文件夹）。
  - 后端 `src-tauri/src/stats/`：`catalog.rs`（库结构、卷标识、photo_key）· `refdata.rs`（`resources/species_ref.sqlite`：11,359 种、别名、科、稀有度、地区边界，由 `scripts/build_species_ref.py` 从慧眼观鸟数据生成）· `geo.rs`（GPS → 国家/州省，移植自慧眼观鸟）· `scan.rs`（只读：immutable 打开，WAL 新于 10 分钟算 busy 跳过，旧 WAL 复制到私有临时目录再读，读完复查有变化则 busy）· `confirm.rs`（待确认分组与决定；扫描只会在照片标识变化时迁移确认，从不新增/删除）· `query.rs`（生涯编号、年鸟、地区）· `thumbs.rs`（`birdthumb://`，320 px 缓存在 app 数据目录 `birdthumbs/`，上限 2 GB）· `commands.rs`。
  - 实测（990PRO `2026/`，临时库）：17 库 4,431 张 0.35 s；173 组中 157 组匹配到鸟种；全部确认后 101 种，统计查询 23 ms；原片目录 mtime/大小不变。约 1,000 张没有 GPS，地区里归入「未知」。
  - 开发用：`cargo test -p birdsville --lib real_library_smoke -- --ignored --nocapture` 与 `real_library_e2e`（真实库只读 + 临时库）。
  - 已知/以后：20 万张时单种详情约 0.5 s（可加预算的"首次"表）；时间页的月份列表只列生涯新种；v2：地区还缺哪些鸟、地图；界面尚未在真机上逐页看过（开发时屏幕锁定），需用户试用。
- **鸟类统计试用反馈修改（2026-12-10，已合并；逐张待确认/自动确认/未识别页签已被改版取代，仍有效的：扫描提示、原片删除排除、鸟裁剪缩略图、看大图、置信度换算、schema 升级）**：
  - 少审核（用户定的门槛）：≤1 星照片不进待确认，除非该鸟种既没有确认过、也没有未决定的 ≥2 星照片（这时整组照样进，标「仅低星」）；未识别的 ≤1 星照片不列出。已确认过（接受或改为）的鸟种，置信度 ≥ 90% 的未决定照片自动确认（`confirmation.source = 'auto'`），在每次确认/改为之后和扫描结束时运行；新页签「自动确认」可复查，只能排除或改为（恢复待确认会立刻又被自动确认）。按真实库估算：待确认 2410 → 约 1535，自动确认 158 张。
  - 扫描完成后显示提示条：新增 N 张待确认 →「去确认」按钮；同时说明有多少张原片已删除。
  - 原片已删除的照片（`sp_photo.file_missing`，每次扫描对在线根目录逐个检查）不进待确认、不计入任何统计；文件恢复后下次扫描自动回来。实测 990PRO `2026/` 有 527 张（主要是 `2026-10-11` 的 `0星_放弃`）。
  - 缩略图改为鸟的裁剪图：优先读 SuperPicky 新增的 `photos.bird_bbox`（`x,y,w,h,W,H`，W,H 为检测图尺寸，用于判断是否已按 EXIF 转正）；旧库从 `.superpicky/cache/yolo_debug/<stem>.jpg` 里识别红框（真实库 3180/3180 成功），结果写回 `sp_photo.bbox`。裁剪从内嵌 JPEG 按 4:3 加边距（`bbox::frame`），480 px，约 30–40 ms/张，缓存在 `birdthumbs/crop/`（旧的整图缓存启动时删除）。`crop_debug` 图上有蒙版和标记，不用。
  - 「未识别」单独一个页签，不计入待确认；显示 AI 猜测（SuperPicky `alt_species`）并可一键「采用 AI 猜测」，也可手工改为某种。以后的二次识别放这里。
  - 「备选」修正：SuperPicky 的 `alt_species_*` 是「低于阈值的 AI 猜测」，不是第二候选；与推荐鸟种同名时不再显示，改用其置信度当组置信度；不同名时显示「其他可能：中文名（xx%）」。
  - 置信度单位修正：SuperPicky 存百分数（98.4），导入时换算为 0–1；界面显示为百分比，筛选按钮改为 < 90% / 80% / 60%。
  - 点击组的样图，或在展开的照片上双击 / 点右上角放大按钮 → 看大图（`birdthumb` `l` = 2048 px 整图），←/→ 翻页，Enter 确认、R 改为、X 排除、Esc 关闭。
  - 统计库 schema v3：新增 `bbox`、`yolo_rel`、`file_missing`；升级时清空数据库指纹（下次扫描全部重新导入一次）和缩略图缓存。升级前的库备份在 app 数据目录 `backup-2026-12-10/`。
  - SuperPicky2026（`dev` 分支，未提交）：`tools/report_db.py` 新增 `bird_bbox` 列与 `format_bird_bbox`，`ai_model.py` 检测时写入（无鸟时清空），测试 `tests/test_report_db_bird_bbox.py`；全量 2072 测试通过。
  - 开发用：`BV_YOLO_DIR=… cargo test -p birdsville --release --lib yolo_debug_real -- --ignored --nocapture`（红框识别率）、`BV_CROP_ROOT=… BV_CROP_OUT=… cargo test … real_crops`（导出裁剪样图）。
- **鸟类统计改版：按鸟种确认（2026-12-10，用户试用通过，已合并到 main）**：设计 `docs/superpowers/specs/2026-12-10-bird-stats-species-confirm-design.md`，计划 `docs/superpowers/plans/2026-12-10-bird-stats-species-confirm.md`。用户定位：选片看单次 SuperPicky，统计页只做汇总。
  - 「待确认」（逐张、自动确认、≤1 星免审、未识别页签）全部去掉，换成「新鸟种」页签：每个 SuperPicky 鸟种一张卡片（最佳鸟裁剪 + 3 张小图），✓是 / 改为… / 不算，键盘 ←→↑↓ Enter R X Space。✓是 与 不算 对该鸟种永久有效；**改为只管做决定时的那批照片**（用户定），以后同名照片再出现为新卡片。未识别只显示一个数字。
  - 计入 = `has_bird`、`present`、原片在，不设星级/置信度门槛。单种详情改为记录列表（日期 · 地区 · N 张），每条可 不算 / 改为；撤销确认撤销该种所有决定（含移入它的记录）。已排除的记录没有单独恢复入口（只能撤销整种）。
  - schema v4：升级时 `VACUUM INTO` 备份为 app 数据目录 `backup-v3-<日期>.sqlite`，**旧确认不迁移**（用户定），扫描数据与缩略图保留。
  - 后端 `counted.rs`/`records.rs`/`confirm.rs` 重写，114 个 stats 测试通过；前端 `NewSpeciesTab.tsx`，旧 `PendingQueue` 删除。
- 批次 1–3 与 Q-ReAlign 美学打分（设计见 `docs/superpowers/specs/2026-12-09-qrealign-aesthetics-design.md`）均已提交。
- 修复（2026-12-09）：XMP 旋转成竖拍后单张视图默认仍按横图布局——`file_info` 现在优先返回 XMP 的 `tiff:Orientation`；`preview://` 的 "no preview" 占位响应加 `Cache-Control: no-store`，NAS 偶发读失败不再被 WebView 按 URL 缓存成永久无预览（`Z8A_9642.NEF` 案例；偶发失败的根因未定位，若再出现考虑给 NAS 读取加重试）。
- **接片插件（2026-12-09 完成第一版，A 档）**：设计 `docs/superpowers/specs/2026-12-09-panorama-stitch-design.md`，计划 `docs/superpowers/plans/2026-12-09-panorama-stitch.md`。网格多选 ≥2 张 → 工具栏/右键「接片…」→ 5 预设 + 投影 + 6 开关 → 快速预览（内嵌 JPEG）/ 接片并保存（`CIRAWFilter` 16-bit → Hugin → 16-bit Linear DNG/TIFF，存原片旁 `*-Pano.dng`，不覆盖）。只支持 macOS，Hugin 由用户 `brew install hugin`。
  - 实测：法罗群岛 `_Z8L0570–0572`（XMP 竖拍旋转）预览 5 s、高清 8K 出图 17 s，结果与 Lightroom 接片一致；Z8 NEF 全尺寸解码 1.47 s/张。
  - 分工实验：任务 1–3 由本地 Qwen4-35B-A3B 起稿（需 2–3 轮编译/审核来回，审出裁切坐标 bug 和"二进制文件里永远读不到 XMP"的严重 bug），任务 4–9 由 Sonnet 实现，Claude 逐个审核。
  - 已知限制：「高清 8K」限制每张输入长边 4096（PhotoPicky 行为），要和 Lightroom 同尺寸选「原始尺寸」；TIFF 输出不会出现在网格（scanner 不列 `.tif`）；`pano://` 预览地址写死，Windows 版需改；B 档（360° 拖拽取景/小行星/天空隧道）与 AI 补黑边以后再做。
  - 修复（用户试用反馈）：竖向航拍（如 DJI 竖拍三张 -31°→-89°）平面透视投影被拉成放射状条纹——`pano_modify --center` 只调偏航，画面仍对着地平线；现在竖向布局先用两次 `--rotate` 把平均视线转到画面中心（`pto::mean_direction`）。实测 `2025-10-30/PANORAMA/001_0047` 正常，出图 3924×7529。
  - 顶栏 Home 按钮（2026-12-09）：任何时候回到主页（最近文件夹），点当前文件夹直接返回（不重载、保留选择），Enter 继续最近、Esc 返回；主页上网格快捷键不生效。
  - DJI 数据分析：PhotoPicky 只用了云台 yaw/pitch/roll（预对齐 + `--prealigned`）、无控制点帧回填云台姿态、DJI 机型 HFOV 兜底，三项都已移植；Flight 姿态/GPS/高度/LensPosition 两边都未用。可改进：近天底（pitch < -80°）帧的云台 yaw 不可靠，回填时只信 pitch。PhotoPicky 用自研 Metal GPU 融合（重叠区曝光均衡），我们用 enblend——若用户仍觉得接缝/曝光比 PhotoPicky 差，从这里查。
  - 用户决定：打开接片面板**不**自动跑快速预览。
  - 未做：整分支最终审查（SDD 收尾）；「接片并保存」在界面里的保存→刷新→选中流程待用户实测反馈。
  - 开发用：`BV_PANO=1|preview` 启动即全选并打开接片面板（`preview` 自动跑快速预览）。
- **CR3 / RAF 的 EXIF（路线图 ⑤，2026-12-10，用户试用通过，已合并到 main）**：方案 `docs/superpowers/plans/2026-12-09-m2c.md` 任务 4。
  - CR3：`cr3::walk` 顺带记下 `moov/uuid(85c0b687-…)` 里的 `CMT1/2/4`（每个是独立 TIFF，≤1 MiB），交给 `tiff::Walker::run_ifd_at(base, Ifd::Main|Exif|Gps)`，复用现有 EXIF/GPS 解析。RAF：`raf::exif_tiff_offset` 在内嵌 JPEG 前 64 KiB 找 APP1 Exif，再 `run_at`。
  - 连带效果：CR3/RAF 现在也有 EXIF 方向（竖拍缩略图会转正，手头无竖拍样片，未实测）；导卡按日期分组、GPS 统计、按拍摄时间排序对佳能/富士也改用真实拍摄时间。
  - 测试：`tests/samples.rs` 加 `canon_r5_exif_meta`、`fuji_xh2s_exif_meta`（期望值来自 exiftool）；`tests/malformed_meta.rs` 6 个坏输入/对照用例。`cargo test --workspace` 全过。
- **导卡元数据预设（路线图 ④，2026-12-10 用户实测通过，已合并到 main）**：设计 `docs/superpowers/specs/2026-12-10-ingest-metadata-preset-design.md`，计划 `docs/superpowers/plans/2026-12-10-ingest-metadata-preset.md`。按用户决定只做元数据，**不做重命名模板**。
  - 导卡对话框「元数据」区：预设（署名、版权、联系方式、关键词）+ 按拍摄日期给缺 GPS 的照片选地点（常用地点 / 照片里的建议位置 / 新建）。地点编辑器：Leaflet + OSM 地图点选、粘贴坐标、Nominatim 搜索，`locate_point` 离线补国家/州。
  - 写入：校验拷贝之后，RAW 写/合并 `.xmp` 旁车，JPG 嵌入 APP1；卡上原件不动。照片自带 GPS 的不覆盖。
  - 试用反馈修改：每次扫描卡后各日期地点清空（不沿用上一张卡）；编辑过的常用地点按 id 取最新值；**一次性地点只要坐标即可，名称可空**（「保存为常用地点」默认不勾，勾上才必须起名；名称空时不写 IPTC Location）。
  - 端到端：`samples/ingest-e2e/`（6 张 Z9 NEF 副本，三天：无 GPS / 有 GPS / 无 GPS），两轮导入后 XMP 字段正确、源文件 shasum 不变、主备份逐字节一致；用户在 Lightroom 中检查通过。关键词写入未在真实导入里验证（试用时预设未填关键词，单元测试覆盖）。
  - 拖文件夹到导卡对话框当来源：试做后用户决定放弃（需在 macOS 原生层替换 WryWebView 的拖放方法，因 `dragDropEnabled: false` 保护内部 HTML5 拖拽）。选文件夹窗口可用 ⌘⇧G 输入路径。
- **网格缩略图磁盘缓存（路线图 ⑥，2026-12-10，已合并到 main）**：设计 `docs/superpowers/specs/2026-12-10-thumb-disk-cache-design.md`，计划 `docs/superpowers/plans/2026-12-10-thumb-disk-cache.md`。用户选方案 A：只缓存看过的；后台预热（B）以后单独做。
  - `src-tauri/src/diskcache.rs`：通用磁盘缓存（SQLite 索引 + `xx/<xxh3>.jpg` 分桶文件，LRU 到 90%，按天数清理，命中时间批量写）。鸟图缓存改用它，文件和 `thumb_cache` 表不变。
  - 网格：`app_cache_dir()/thumbs/`（`~/Library/Caches/com.birdsville.app/thumbs/`），上限 5 GB；key = 路径 + 大小 + mtime + 方向覆盖（取自扫描结果，查缓存不碰原文件；mtime 未知不缓存）；`thumb://` 内存未命中 → 2 个磁盘查找线程 → 生成栈。no-preview / 视频占位不缓存。
  - **只缓存慢盘**（用户定）：所在盘测过且 ≥ 500 MB/s 不缓存；未测速的缓存；盘列表还没加载时不缓存，加载后由 `useThumbDiskCache` 切换（实测中发现自动打开时盘列表还没到，快盘被写了缓存，已修复）。
  - 设置：缓存占用 + 清空；「超过 30/90/180 天/1 年/永不 没看过的自动删除」（默认 90 天，启动时清理一次、改设置时立即清理；只作用于网格缓存，鸟图不按天数删）。DevHud 显示 disk 命中数。
  - 实测（release）：NAS `/Volumes/Lightroom/2025/2025-02-25`（338 项）首屏 9 张：真冷 30.9 s → 再次打开 226 ms（另一轮 SMB 已热时 752 ms → 51 ms）。990PRO4TB 递归打开 2026（4095 项）缓存文件 0 个。
  - 整分支审查后修复：XMP 旋转过的照片在标记加载完后刷新缩略图/预览（`refresh_oriented`，否则再次打开会从缓存拿到未旋转的图）；缓存文件不是完整 JPEG（SOI…EOI）视为未命中；未测速的系统盘不缓存；磁盘查找线程 panic 退回生成；清理时索引删不掉就报错退出（原来会死循环）。
  - 小问题也已修（用户要求）：缓存总量在内存里记账（不再每次写入都 SUM）；命中时间在磁盘线程空闲和退出时写入；缓存开启前已排队的任务先查磁盘；清空时删残留 `.tmp`；`formatBytes` 复用 `sendto.ts`。未改：未命中时的 SQLite DELETE（删 0 行不写 WAL，且鸟图要靠它清理旧行）。
  - **目录树缓存标记**（用户定三种）：慢盘上的文件夹，图标颜色（用户 2026-12-10 改定）：**蓝色（同测速圆点的蓝）= 快盘**（≥ 500 MB/s 或未测速的系统盘，不需要缓存）；**黄绿 = 慢盘且该文件夹或子文件夹里有缓存**（悬停「已缓存 N / M 张」，M 是上次打开时的张数）；**灰色 = 慢盘没有缓存**（「没有缓存，打开会慢」）；盘列表未加载时不着色；盘本身和图片/文稿等标准位置不着色。网格缓存索引多记 `dir` 列，另有 `folder_total` 表；命令 `thumb_cache_folders`；前端 `src/folderCache.ts` 批量请求、每 10 秒和打开文件夹/清空后刷新。截图确认 NAS 上 2025 黄绿、其他年份灰色，990PRO 上文件夹蓝色。
  - 未做：设置里缓存一行的截图（osascript 无按键权限，需用户手动看）；`BV_BENCH` 的 "grid undefined ms" 在首屏极快时出现，是原有计时竞争，不影响功能。
- **视频封面帧 + 网格划过预览（2026-12-10，用户试用通过，已合并到 main）**：设计 `docs/superpowers/specs/2026-12-10-video-poster-skim-design.md`，计划 `docs/superpowers/plans/2026-12-10-video-poster-skim.md`。
  - `video.rs` 取帧时间（封面 min(1 s, 时长/2)，12 帧取每段中点，异常时长按 1 s）、拼 12×1 条（每帧长边 320）；`video_mac.rs` AVFoundation（应用旋转，帧画进 8 位 sRGB 位图——Z9 10 位 HEVC 给的是 16 位半精度浮点像素）；`video_ffmpeg.rs` 回退（按扩展名固定 demuxer、只允许 file 协议、20 s 超时、输出 ≤ 32 MB）。
  - `thumbs.rs`：视频封面和 `thumb://localhost/<gen>-<idx>-strip` 走独立 2 线程视频队列（排队时封面优先于条）；条和封面一样离开可见范围就取消；条不计入目录树的已缓存张数；慢盘缓存同规则，条的 key 加 `\0strip`；失败回占位图不缓存。
  - 前端 `src/skim.ts` + `Grid.tsx` `VideoSkim`：首次悬停请求条，鼠标横向位置选帧，底部 2 px 进度线；离开恢复封面。
  - 实测（release，990PRO Z9 4K HEVC）：封面约 33 ms，12 帧条约 0.4 s（修复前走 ffmpeg 回退是 1.5 s / 10 s）。截图确认 2026-10-26 两个 MOV 显示真实封面。划过预览需要用户手动试。
- **单张/对比视图滚轮与捏合缩放（2026-12-10，用户试用通过，已合并到 main）**：设计 `docs/superpowers/specs/2026-12-10-loupe-wheel-zoom-design.md`。`src/wheelZoom.ts` 纯函数（区分捏合/鼠标/触控板，触控板一次滑动内 300 ms 锁定为触控板；鼠标每格 ×1.2；捏合连续；上限 300%，但从 Z 的智能放大继续放大不会变小；≤ 适合 → 回到适合）；`Loupe.tsx` `Frame` 非 passive 监听 `wheel` + WebKit `gesturestart/change/end`（WKWebView 的捏合可能走这条），以指针为锚点；放大时触控板双指平移；适合时滑动不处理（不翻页）；翻页带过去的比例不会小于新图的适合比例。缩放灵敏度、鼠标/触控板判别需用户试用确认。
- **按拍摄时间排序：导出文件跟着原片（2026-12-10，用户试用通过，已合并到 main）**：设计 `docs/superpowers/specs/2026-12-10-capture-time-sort-design.md`。前端 `sortOrder.ts` `buildTimeKeys`：同目录主名以原片主名 + `-`/`_`/空格/`.` 开头的文件归到原片（取最短原片），用原片时间、紧跟其后；时间 = EXIF `DateTimeOriginal`（本地时区）否则 mtime。后端 `capture.rs`：快盘打开时并行读全部拍摄时间（不缓存）；慢盘只用 `app_cache_dir/capture.sqlite` 里的缓存（key 路径+大小+mtime），缩略图空闲时后台补读，下次打开生效。NAS `2025-02-25` 实测：`Z8A_8564` 的降噪 DNG/PSD 从最后移到原片后面。
- **下一步（新会话从这里接）**：
  1. ~~分支 `fix/open-folder-view`~~：2026-12-11 已合并到 main（从单张/对比视图打开另一个文件夹时回到网格）。
  2. 压力测试还剩两项要用户手动做：冷缓存/慢存储、触控板快速滑动与 120 Hz（混合格式和竖拍已通过，见「以后再做」）。
  3. 待用户实测：真实存储卡导入、接片保存→刷新→选中流程、滚轮缩放灵敏度、导卡关键词写入。
  4. main 比 origin 超前若干提交，**未推送**（用户没要求推送）。
- **路线图批次 1–6 全部完成**（见 [docs/superpowers/plans/2026-12-09-roadmap.md](superpowers/plans/2026-12-09-roadmap.md)）：SuperPicky 接入、按拍摄时间排序 + XMP 重读、视频进网格、导卡元数据预设（重命名模板不做）、CR3/RAF EXIF、缩略图磁盘缓存。
- 用户已决定不做：M2-C XnView 式布局、机内星级（用户自己不用，暂缓）、缩略图预热、更多视频功能。视频封面帧和划过预览已完成（见上）。

开发用环境变量汇总：`BV_OPEN=目录`、`BV_RECURSIVE=1`、`BV_BENCH=1`（打印网格滚动和单张翻页计时）、`BV_LOUPE=fit|full`、`BV_COMPARE=1`（启动即进入对应视图，截图用；osascript 没有发按键的权限）。截图：`screencapture -x -o -l<窗口号>`，窗口号用 CGWindowList 按 PID 查（不要截整屏）。注意：用 `BV_OPEN` 启动也会写入用户的"最近打开"列表。

## 以后再做

- 单张视图：放大倍率选择（1:2、2:1 等）、富士/奥巴 100% 用 LibRaw 解码（决定 4；滚轮缩放已完成）。
- 相机机内评分（NEF 内嵌 XMP 的 Rating，暂缓）。XnView 式布局已决定不做；磁盘缓存、收藏夹、存储卡区块、对比视图已完成。
- M0 第 3 步剩余压力测试（2026-12-11 做了一部分）：
  1. 冷缓存 / 慢存储（读卡器，或请用户 `sudo purge` 后测）——**待用户做**。
  2. ~~混合格式~~（2026-12-11 通过）：副本文件夹 40 项（ORF/ORI、ARW、CR3、RAF、Z8/Z9 的 NEF 含 HE/HE★、真实 NEF、JPG、2 个 MOV）加 4 个损坏文件（0 字节 CR3、随机内容 ARW、截断 NEF、手工造的无预览 DNG）。各品牌缩略图和 EXIF 正常；4 个损坏文件都显示 "no preview"、不崩溃、不 panic、不影响别的格子；滚动 3000 / 12000 px/s 都 60 fps、0 掉帧（`failed 4` 恰好是这 4 个）。注意：`samples/raw-pixls` 里没有 DNG，Lightroom 的 `-Fill.dng` 用无内嵌 JPEG 的 TIFF+DNGVersion 模拟，没有真文件。
  3. ~~竖拍~~（2026-12-11 通过，合成）：用户库（990PRO 全部 4086 张 NEF、NAS 一个文件夹）和样片里没有任何方向≠1 的 RAW；改用 exiftool 把 Z8 样片的副本写成 Orientation=6 / 8，应用里的缩略图正确转正（天空位置符合方向）。CR3/RAF 的竖拍仍无样片，读取走同一套代码。
  4. 用户亲手用触控板快速滑动；检查 120 Hz——**待用户做**。

## 待定问题

- ~~正式产品名称~~：2026-12-11 用户定案——**就叫 Birdsville，不起中文名**（同 Photoshop，中文界面也直接用英文名；介绍里用一句中文副标题说明用途，如"RAW 快速选片"）。以后想加中文名只需改界面文案和宣传材料。
- HE RAW 在 Windows 上的解码方案。由于内嵌全尺寸 JPEG 足够用，优先级已降低。
- 插件结果是只写 XMP，还是同时维护一个共享 SQLite。
- 首发是否包含 Linux。
- 用户实际的存储卡读取速度（M2 导卡阶段用 CFexpress 卡实测）。
