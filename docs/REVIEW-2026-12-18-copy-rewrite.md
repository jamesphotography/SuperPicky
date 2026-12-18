# 审核记录：界面文案改写 + 连拍浮层视频计数

- 日期：2026-12-18
- 审核：Claude
- 对象：SuperPicky2026 `feat/copy-rewrite`（`2c25c66f` 文档、`d4300673` 文案、`2cab42b2` 视频计数、`9fbafe54` 后端报错、`bc900be0` 交付记录）
- 依据：`docs/plans/2026-12-18-copy-rewrite.md` 第 9 节审核清单

## 1. 结论

**通过，可以合并进 `sp5`。** 没有需要修改的问题。

## 2. 逐条核对（第 9 节）

| # | 项 | 结果 |
|---|---|---|
| 1 | 三语逐字一致；英文复数两种形式；无 key 重排、无多删多加 | 通过。用脚本把开发文档第 1 节表格解析出来，和分支上三个语言文件逐条比对：**零差异**。三个文件的 key 顺序与 `sp5` 完全相同；唯一新增的 key 是 `sp.sectionTitle`，没有删除。 |
| 2 | 三语只剩白名单里的 SuperPicky；白名单测试有效 | 通过。`branding.test.ts` 新测试遍历三个语言文件的全部值，凡含 `SuperPicky` 而不在 8 个白名单 key 里的就失败。 |
| 3 | 两处写死文字；`sp.sectionTitle` 三语齐全 | 通过。`Grid.tsx:493` 皇冠提示改为 `t("sp.picked")`；`InfoPanel.tsx:463` 标题改为 `t("sp.sectionTitle")`（选片结果 / 選片結果 / Culling）。 |
| 4 | 视频计数：纯函数 + 测试；`burstControlMode` 未改 | 通过。`countBurstControlItems` 与文档签名一致：有记录算 `culled`，没记录的视频两边都不算；`App.tsx` 的 `useMemo` 依赖加了 `folder`；`burstControlMode` 未动。 |
| 5 | 后端错误字符串按规则改、测试期望同步、未删测试 | 通过。`superpicky_run.rs` / `superpicky_writeback.rs` 里剩下的 `SuperPicky` 只有 `please reinstall SuperPicky`、`SuperPickyEngine` 路径和测试路径。**另外核对了改字会不会破坏逻辑**：前端没有任何地方按这些英文原句判断状态；后端唯一按文字判断的是 `superpicky_run.rs:423`，`detail.contains("not found")` 时认为引擎没装。新句子 `culling engine not found: …` 仍然包含 `not found`，判断结果不变。 |
| 6 | 测试 / 构建 / clippy；`app/` 以外无改动 | 通过，复跑结果见第 3 节。`app/` 以外只有开发文档和交付记录。 |
| 7 | 真机五项 | 以交付记录为准（简 / 繁 / 英，包括带视频的已选片文件夹显示 `engineAll`、滑块禁用）。**本次审核没有在真窗口复测。** |

## 3. 复跑结果（审核时）

- `app/`：`pnpm test` 44 个文件 / 237 个测试通过（比上一轮多 6 个：白名单 3 个、视频计数 3 个）；`pnpm build` 通过；`cargo test --workspace` 508 个通过、0 失败；`cargo clippy --all-targets -- -D warnings` 0 警告。
- 本任务没有改 Python，没跑全量 pytest。

## 4. 记录在案

- `app/CLAUDE.md` 仍按改名前的情况写（标题 `# Birdsville`，「SuperPicky (separate Python project)」，crate 名 `birdsville`，`target/release/birdsville`，`BV_*` 环境变量）。顶部已有一行说明，这次不在范围内。等 5.0 RC 前另做一次整体更新。

## 5. 合并说明

`feat/copy-rewrite` → `sp5`（`--no-ff`）。合并后，给 Antigravity 设计的任务全部完成，它手上暂时没有任务。
