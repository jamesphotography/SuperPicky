# 审核记录：内置 SuperPicky 引擎（feat/embedded-engine）

- 审核日期：2026-12-18
- 审核人：Claude（Claude Code）
- 被审分支：`feat/embedded-engine`，`main..feat/embedded-engine` 共 6 个提交（`ae3e4d6` … `f9cafe1`）
- 对照文档：`docs/superpowers/plans/2026-12-18-embedded-engine.md`
- 执行方交付记录：`docs/DELIVERY-2026-12-18-embedded-engine.md`

## 结论

**通过，需小修后合并。** 设计完全按文档实现，没有偏离；测试与真机复测全部通过。下面「必须修」的 2 项都是界面残留，改动很小，修完即可合并，不需要再整体复审（我只看修复那个提交）。

## 1. 我自己复跑的结果

| 项目 | 结果 |
|---|---|
| `pnpm test` | 42 个文件、218 个测试全部通过 |
| `pnpm build`（含 tsc） | 通过，只有原有的 chunk 体积提示 |
| `cargo test` | 437 通过，0 失败 |
| `cargo clippy --all-targets -- -D warnings` | 通过，无警告 |
| `embed-engine.sh`（新构建的调试版 + `engine-builds` 里的引擎） | 成功：36 个符号链接、567 个文件，引擎 709M，App 778M |

真机复测（调试版，10 张 NEF **副本** `scratchpad/rev_photos`）：

| 文档第 4.8 项 | 结果 |
|---|---|
| 2. 关于页体检 | 通过：`Everything looks fine`，`SuperPicky 4.7.0RC2 · darwin-arm64`，ONNX Runtime 1.24.1 · CoreML，ExifTool 13.66，5 个模型 present |
| 4. 选片 | 通过：对话框显示 `SuperPicky 4.7.0RC2 (API v1)` 与开始前摘要；完成统计 10 张 / 入选 1 / 淘汰 9 / 飞版 3 / 连拍 1 组；网格按引擎 `burst_id` 显示 ×5 堆叠 |
| 5. 改星级写回 | 通过：`_Z9W2181` 改 3 星，`report.db` 里 `rating` 已变成 3 |
| 6. 删掉包内引擎 | 通过：显示「Built-in culling engine missing / … reinstall Birdsville」，只有 Retry，无下载按钮；恢复后 `codesign --verify --deep --strict` 仍通过 |

## 2. 逐条核对审核清单（文档第 7 节）

- [x] `resolve_config` 只有一处查找逻辑；前端传入的 `program` / `prefix_args` 不影响结果（`resolve_config_ignores_frontend_program_and_prefix_args` 证明）。
- [x] 正式版不读 `SUPERPICKY_ENGINE*`：读取放在 `if cfg!(debug_assertions)` 分支内（`superpicky_run.rs` `resolve_config`）。
- [x] `bundled_engine_path` macOS / Windows 路径正确，各有按平台编译的测试。
- [x] Rust 单元测试齐全，没有改全局环境变量。
- [x] `superpicky_open_download`、`superpicky_default_config` 及前端对应函数已删，`invoke_handler` 同步。
- [x] 设置页 SuperPicky 区块删干净，`normalizeDashes` 及其测试文件一并删除。
- [x] `loadSettings` 丢弃两个旧键，有测试。
- [x] 三种语言的 4 条文案已改，含义一致。
- [x] `engine.lock.json` 15 项能力覆盖 `engine_supports` 与 `superpicky_writeback.rs` 的 `CAP_*`（我用 grep 复核过）。
- [x] `embed-engine.sh`：`set -euo pipefail`、路径加引号、`ditto`、校验符号链接数和文件数、ad-hoc 重签 + verify、包内 doctor；三种情况的输出已附。
- [x] 四条检查命令全绿。
- [x] 无关文件零改动；仓库里没有引擎产物。

## 3. 必须修（合并前）

### M1. 选片对话框的「Configure… / 打开设置」现在跳到空页面

- 位置：`src/SuperPickyDialog.tsx:417-423`（引擎就绪时那行右侧的按钮），`src/App.tsx:3274-3277`（`onOpenSettings` 里 `setSettingsPage("apps")`）。
- 问题：「外部应用」页已经没有任何 SuperPicky 内容了，点这个按钮会落到一个和选片无关的页面。
- 修法：把 `App.tsx` 里的 `setSettingsPage("apps")` 改成 `setSettingsPage("superpicky")`（设置窗口的「SuperPicky 选片」页，`SettingsWindow.tsx:11` 的 `SETTINGS_PAGES` 里有这个键）。按钮文案 `spRun.openSettings` 三种语言保持不变即可。

### M2. 三种语言里留下 7 个已经没人用的文案 key

已全仓 `grep` 确认没有任何 `t("…")` 引用：

- `spRun.notFoundGuide`（英文原文还写着 "Configure its path in Settings"，已经是错误说明）
- `spRun.downloadBtn`、`spRun.downloadUpdateBtn`、`spRun.specifyPath`
- `settings.superpicky`、`settings.superpickyTest`、`settings.superpickyArgsHint`

修法：从 `src/i18n/locales/en.json`、`zh-CN.json`、`zh-TW.json` 三个文件里同时删掉这 7 个 key。删之前再 `grep -rn '"<key>"\|\.<key>' src` 确认一次没有引用（包括动态拼接的 key）。

修完跑一遍 `pnpm test` 和 `pnpm build`，在交付记录末尾补一节「审核修复」，写上提交 hash 和两条命令的结果。

## 4. 不用修（记录在案）

- **`select_engine` 的 `bundled_exists` 参数实际没有用到**（代码里 `let _ = bundled_exists;`）。这是我文档的问题：按文档要求，内置引擎不存在时也要返回期望路径，所以这个参数不影响结果。保留不影响正确性，以后两仓合一清理接口时一起去掉。
- **`default_config()` 现在没有调用方**，只为了照文档保留而加了 `#[allow(dead_code)]`。同上，以后清理。
- **引擎缺失时，对话框里的「Reset & Re-cull」「Continue / Incremental」按钮看起来仍可点击。** 这是改动前就有的行为（旧版没装 SuperPicky 时也一样），不是本分支引入的，也不在本任务范围内。正式版里引擎缺失只会出现在安装包损坏时，优先级低，另记待办。
- `blank_program_keeps_the_language` 断言 `program` 非空，在 Linux 上会失败（Linux 下 `bundled_engine_path` 返回 `None`）。CI 只跑 macOS 和 Windows，暂不影响；以后如果加 Linux CI 要改这条测试。

## 5. 合并说明（给负责人）

M1、M2 修完后，我看一眼修复提交，没问题就可以把 `feat/embedded-engine` 合进 `main`。签名、公证、CI 自动拉取引擎、Windows 不在本分支里，按计划另做。
