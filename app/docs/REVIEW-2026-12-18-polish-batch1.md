# 审核记录：界面收尾第一批（polish-batch1）

- 日期：2026-12-18
- 审核：Claude
- 对象：
  - Birdsville `feat/polish-batch1`（`17b3d3f` 文档、`14eeb42` A 菜单、`fd9fb6c` C 连拍浮层、`cf65c7d` 交付记录）
  - SuperPicky2026 `feat/settings-format-label`（`c57fb6c3` B 设置表标签）
- 依据：`docs/superpowers/plans/2026-12-18-polish-batch1.md` 第 G 节审核清单

## 1. 结论

**通过，可以合并。** 两个分支都没有必须修改的问题。第 3 节的建议项可以在后续任务里顺手做，不挡合并。

## 2. 逐条核对（第 G 节）

| # | 项 | 结果 |
|---|---|---|
| 1 | 菜单 22 个新 key 三语齐全、与 A.3 一致；`{{app}}` 插值；U+2026 | 通过。三语逐个对照表格一致；`about/hide/quit` 含 `{{app}}`；省略号为单字符。 |
| 2 | `MenuState` 覆盖所有可见菜单项；非 macOS 应用菜单字段为 `None` | 通过。文件 10 项、编辑 7 项、窗口 4 项、macOS 应用菜单 6 项都存了句柄；`#[cfg(not(target_os = "macos"))]` 分支给 6 个 `None`。 |
| 3 | 旧命令全仓无残留 | 通过。`set_file_menu_labels` / `setFileMenuLabels` 已无引用；`invoke_handler` 已换成 `set_menu_labels`；前端以 `{ labels }` 传参，与 Rust 参数名一致。 |
| 4 | 快捷键与原来相同 | 通过。`lib.rs` diff 没有改动任何 `accelerator`。编辑 / 窗口菜单由链式 `.undo()` 等改为先建 `PredefinedMenuItem` 再 `.item()`，顺序与分隔线不变。 |
| 5 | B：只新增 1 个 key、改 1 行标签；重复标签测试改前失败改后通过 | 通过。diff 只有 `settings_schema.py:511` 一行和三语各一行新增；`git diff` 无整文件重排。复跑 `config get` 确认 `format_filter_groups` 的标签是「勾选要处理的格式」。 |
| 6 | C：三种模式判定正确；`culledCount === 0` 时与改动前一样；分组逻辑零改动 | 通过。`burstControlMode` 有三条单测；`normal` 时不显示说明、不禁用；`superpickyBurstStacks` / `detectBurstStacks` 未改。有一处统计口径问题见 3.1（我的文档没写清，不算执行偏差）。 |
| 7 | 测试 / 构建 / clippy | 通过，复跑结果见第 4 节。 |
| 8 | 真机 | 以交付记录为准（三语菜单实时切换、设置页标题、浮层三种状态）。**本次审核没有在真窗口里复测。** |

## 3. 建议（不挡合并）

### 3.1 「其余 N 张」把视频也算进去了

- 位置：`src/App.tsx` 新增的 `culledCount / otherCount`。
- 问题：`otherCount = baseItems.length - culledCount`，`baseItems` 里含视频（`entry.isVideo`）。选过片、但文件夹里还有视频的情况下，浮层会显示「下面两项只影响其余 N 张」，滑块也是可用的，实际上视频永远不参与连拍分组，滑块拖了照样没反应。
- 原因：这是开发文档 C.2 写的口径（「`baseItems.length - culledCount`」），执行方照做了，错在文档。
- 修法：`otherCount` 只统计没有 SuperPicky 记录、且不是视频的条目（与 `detectBurstStacks` 实际处理的范围一致）；`burstControlMode` 不用改。加一条单测：全部照片已选片 + 有视频 → `engineOnly`。
- 安排：放进下一批界面修改里做。

### 3.2 `APP_NAME` 常量夹在两段 import 中间

- 位置：`src/App.tsx:10`。
- 能运行（import 会提升），但读起来像漏了一段 import。挪到所有 import 之后。改名任务里本来就要改这个常量的值，到时一起挪。

### 3.3 新测试缺中英双语 docstring

- 位置：SuperPicky2026 `tests/test_cli_config.py` 新增的 `test_no_duplicate_label_keys_within_section`。
- 本仓库 `CLAUDE.md` 要求函数用中英双语 docstring。补一行即可，下次改到这个文件时顺手补。

### 3.4 开发文档 B.3 的命令写错了（我的错）

- 文档写的是 `python3 main.py --cli config get --json --lang zh_CN`，实际 `--lang` 必须放在子命令前面：`python3 main.py --cli --lang zh_CN config get --json`。按文档原样运行会报参数错误。以后的文档注意。

## 4. 复跑结果（审核时）

- Birdsville：`pnpm test` 43 个文件 / 227 个测试通过；`pnpm build` 通过；`cargo test` 438 个通过、0 失败；`cargo clippy --all-targets -- -D warnings` 0 警告。
- SuperPicky2026：`python3 -m pytest tests/test_cli_config.py -q` 56 个通过。全量 pytest 未复跑，以交付记录（2311 通过、1 跳过）为准。

## 5. 合并说明

- Birdsville：`feat/polish-batch1` → `main`。
- SuperPicky2026：`feat/settings-format-label` → `sp5`。内置引擎是固定构建（`0f20a427`），B 部分要等引擎重新构建才会出现在打包版里，引擎重建由 Claude 做。
- 两个分支都合并后，才能开始「并库 + 改名」任务（`SuperPicky2026/docs/plans/2026-12-18-merge-app-and-rename.md`）。
