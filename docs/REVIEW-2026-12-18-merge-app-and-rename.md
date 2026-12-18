# 审核记录：Birdsville 代码并入 + 改名 SuperPicky

- 日期：2026-12-18
- 审核：Claude
- 对象：SuperPicky2026 `feat/superpicky-app`（`7c9c5fb4` … `470e99a1`，共 8 个提交）
- 依据：`docs/plans/2026-12-18-merge-app-and-rename.md` 第 6 节审核清单

## 1. 结论

**通过，可以合并进 `sp5`。** 没有必须修改的问题。第 3 节是记录在案的小问题和后续工作。

## 2. 逐条核对（第 6 节）

| # | 项 | 结果 |
|---|---|---|
| 1 | 历史保留；合并提交写了原始 hash；Birdsville 仓库未被改动 | 通过。`git log -- app/src-tauri/src/launch_open.rs` 能看到原提交 `498f9fde`、`8f50bb90`；合并提交 `e3e6c920` 注明来源 Birdsville `main` `730c362`；Birdsville `main` 最新仍是 `730c362`，工作区干净。 |
| 2 | `app/.github` 已删；扫描类测试排除 `app`；三份说明准确、双语 | 通过。`app/.github` 两个文件已删；`tests/test_exit_shutdown.py:25` 的 `_SKIP_DIRS` 加了 `"app"`；全仓另一处 `rglob`（`test_cli_plan.py:50`）扫的是临时目录，不涉及。根目录 `CLAUDE.md` / `AGENTS.md` 新增小节双语、内容与文档一致。 |
| 3 | 身份四处一致；可执行文件名 | 通过。`productName`、`identifier`、窗口标题、Cargo 包名 / lib 名都已改；调试版 `SuperPicky.app/Contents/MacOS/superpicky`，`Info.plist` 包标识 `com.jamesphotography.superpicky`。`Cargo.lock` 只有包名 `birdsville`→`superpicky` 一处差别，依赖版本无变化（逐包比对）。 |
| 4 | 界面里只剩地名；「不改」项未被改 | 通过。`src/`、`index.html`、`tauri.conf.json`、语言文件里剩下的 `Birdsville` 全部在注释里，或是 `presets.test.ts` 的地名；`.birdsville/`、`.birdsville-batch.json`、`*.birdsville-tmp`、拖放 MIME、`bv-*` crate 名、版本号 `0.3.2` 都没动。 |
| 5 | 2.3 每处已改、测试期望同步、无删测试 | 通过。XMP `xmptk`、DNG Software、全景说明、WPD 客户端名、默认工作区 `~/Pictures/SuperPicky`、临时目录名、`embed-engine.sh` 说明都已改。`APP_NAME` 已挪到 import 之后（上一轮审核建议 3.2）。 |
| 6 | 图标只换原有 7 个文件 | 通过。`app/src-tauri/icons/` 仍是原来 7 个文件，没有多余的平台图标进库。 |
| 7 | 测试 / 构建 / clippy | 通过，复跑结果见第 4 节。 |
| 8 | 真机 | 以交付记录为准（图标、菜单、标题、关于页、数据目录、设置只读核对、体检、6 张 NEF 副本选片）。本次审核确认：调试版在仓库的 `app/target/` 里，`/Applications/SuperPicky.app` 仍是 4.6.5RC11，没有被覆盖。**真窗口没有复测。** |

## 3. 记录在案

### 3.1 扫描测试仍会遍历 `app/target`（不改）

`test_exit_shutdown.py` 用 `REPO_ROOT.rglob("*.py")` 先列出全部文件再过滤，`app/target`（本机 7.1 GB）和 `app/node_modules` 仍会被遍历，只是结果被丢掉。实测这个测试 3.4 秒，可以接受。以后如果变慢，改成用 `os.walk` 遇到跳过的目录直接剪枝。

### 3.2 后续工作（不在本分支）

- **界面文案**：约 45 条把 SuperPicky 当成「另一个程序」的说法（「使用 SuperPicky 选片」「这台电脑上的 SuperPicky 版本较旧」等），由 Claude 另写文案文档。
- **连拍浮层「其余 N 张」把视频算进去了**（上一轮审核建议 3.1），放进下一批界面修改。
- **CI 移植、签名公证、Windows Inno Setup（沿用原 AppId 覆盖升级）、真机确认 4.x 的系统权限能否沿用**：由 Claude 做。
- `app/CLAUDE.md` 的标题还是 `# Birdsville`，正文也多处按「SuperPicky 是另一个程序」写。顶部已加说明，暂不重写；等外壳约定稳定后再整体更新。

## 4. 复跑结果（审核时）

- `app/`：`pnpm test` 44 个文件 / 231 个测试通过；`pnpm build` 通过；`cargo test --workspace` 508 个通过、0 失败；`cargo clippy --all-targets -- -D warnings` 0 警告。
- 仓库根目录：`tests/test_exit_shutdown.py` 5 个通过（3.4 秒，`app/target` 和 `app/node_modules` 都在）；全量 `python3 -m pytest -q` 2311 通过、1 跳过（11 分 41 秒，退出码 0），与交付记录一致。

## 5. 合并说明

- `feat/superpicky-app` → `sp5`（`--no-ff`）。合并后 `app/` 就是 5.0 外壳唯一的开发位置，Birdsville 仓库从此各走各的。
- 推送由负责人决定。
