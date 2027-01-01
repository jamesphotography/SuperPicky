# 批次 1 变更审核清单：SuperPicky 接入（2026-12-09）

> 对应路线：[docs/superpowers/plans/2026-12-09-roadmap.md](superpowers/plans/2026-12-09-roadmap.md) 第 1–3 节（批次 1A + 1B）。
> 两边仓库均尚未 commit，待用户试用与 Claude 复查确认后提交。

---

## 一、批次 1A：SuperPicky 仓库（`/Users/jameszhenyu/Documents/JamesAPPS/SuperPicky2026`）

### 改动文件
- 新增：[tools/jsonl_events.py](file:///Users/jameszhenyu/Documents/JamesAPPS/SuperPicky2026/tools/jsonl_events.py)
  - `JSONL_API_VERSION = 1`
  - `ensure_cli_stdio()`：规范化 UTF-8 stdout/stderr，Windows PyInstaller 无控制台模式下若 `sys.stdout` 为 `None` 则尝试从 `fd 1/2` 恢复（`os.fdopen(..., closefd=False)`）。
  - `JsonlEmitter`：线程安全逐行输出 UTF-8 JSON 并立即 flush；`progress` 节流至 ≤10 条/秒（阶段变化或最后一张不节流）；`done` 幂等保证只发一次。
  - `start_stdin_cancel_listener()`：后台守护线程读 stdin，收到 `cancel` 行或 EOF 时调用协作取消回调；正常结束前 `.set()` 停止事件防止关闭管道误触发。
- 修改：[main.py](file:///Users/jameszhenyu/Documents/JamesAPPS/SuperPicky2026/main.py)（第 121–150 行）
  - 在导入 PySide6 和 Windows `devnull` 兜底**之前**检查 `sys.argv[1] == "--cli"`，调用 `ensure_cli_stdio()` 后分派至 `superpicky_cli.main(sys.argv[2:])`。
  - 进程退出阶段保持 `sys.stdout = sys.stderr`，防止 `atexit` 钩子向 `--jsonl` / `version --json` 的 stdout 写入非 JSON 日志。
- 修改：[superpicky_cli.py](file:///Users/jameszhenyu/Documents/JamesAPPS/SuperPicky2026/superpicky_cli.py)
  - `main(argv=None)` 支持外部传参；在 `apply_saved_language()` 之前识别 `--jsonl` / `version --json` 并将 `sys.stdout` 重定向到 `sys.stderr`，确保启动配置/语言包日志不污染 stdout。
  - 新增 `version [--json]` 子命令：输出 `{"version":"4.6.5RC10","api":1,"capabilities":["process","resume"]}`，退出码 0。
  - `process` 新增 `--jsonl` 参数：接入 `JsonlEmitter` 与 `start_stdin_cancel_listener`，`try/except/finally` 保证正常/暂停/异常/目录不存在等所有退出路径均先发 `done` 再退出（`ok`→0、`paused`→130、`failed`→1）。
- 修改：[core/photo_processor.py](file:///Users/jameszhenyu/Documents/JamesAPPS/SuperPicky2026/core/photo_processor.py) & [tools/cli_processor.py](file:///Users/jameszhenyu/Documents/JamesAPPS/SuperPicky2026/tools/cli_processor.py)
  - `ProcessingCallbacks` 增加可选 `item_progress` 与 `stage` 回调（默认 `None`，不影响 GUI）。
  - `CLIProcessor` 支持 `jsonl_emitter`、`request_stop()` 与 `SIGTERM`+`SIGINT` 双信号处理，将状态键映射为简短英文 stage（`detect`/`identify`/`score`/`write`/`organize`/`cleanup`）。
  - 确认续跑断点路径：`DIR/.superpicky/resume_state.json`（`version == 1`、`status == "running"` 且 `pending_prefixes` 非空），已回写至路线文档第 3.3 节。
- 修改：[SuperPicky.spec](file:///Users/jameszhenyu/Documents/JamesAPPS/SuperPicky2026/SuperPicky.spec) & [SuperPicky_win64.spec](file:///Users/jameszhenyu/Documents/JamesAPPS/SuperPicky2026/SuperPicky_win64.spec)
  - `hiddenimports` 补充 `superpicky_cli`、`tools.cli_processor`、`tools.cli_settings`、`tools.jsonl_events`。
- 新增测试：[tests/test_cli_jsonl.py](file:///Users/jameszhenyu/Documents/JamesAPPS/SuperPicky2026/tests/test_cli_jsonl.py)（5 个用例全通过）。

### 实测命令输出
1. `python3 main.py --cli version --json`：
   ```json
   {"version":"4.6.5RC10","api":1,"capabilities":["process","resume"]}
   ```
   退出码 `0`，stdout 仅此 1 行合法 JSON。
2. 在 2 张 NEF 副本目录上执行 `python3 main.py --cli process <tmp> --jsonl --no-organize`：
   ```json
   {"event":"start","api":1,"version":"4.6.5RC10","dir":"/var/folders/.../sp-jsonl-smoke-...","total":2}
   {"event":"progress","done":1,"total":2,"current":"_Z9L2337.NEF","stage":"detect"}
   {"event":"progress","done":2,"total":2,"current":"_Z9L2338.NEF","stage":"detect"}
   {"event":"progress","done":2,"total":2,"current":"_Z9L2338.NEF","stage":"identify"}
   {"event":"progress","done":2,"total":2,"current":"_Z9L2338.NEF","stage":"write"}
   {"event":"done","status":"ok","report_db":"/var/folders/.../sp-jsonl-smoke-.../.superpicky/report.db","summary":{"total":2,"picked":0,"rejected":2,"failed":0}}
   ```
   退出码 `0`，`report.db` 已生成，stdout 无任何非 JSON 杂行。

> 待办（需 Windows 实机 / 下次发版）：在 Windows 上用 PyInstaller 窗口模式打包体实测 `--cli version --json` 与管道输出；发版时在 SuperPicky 的 `ChangeLog.md`/README 补充 `--cli` 与 `--jsonl` 说明。

---

## 二、批次 1B：Birdsville 仓库（`/Users/jameszhenyu/Documents/JamesAPPS/Birdsville`）

### 后端
- 新增：[src-tauri/src/superpicky_run.rs](file:///Users/jameszhenyu/Documents/JamesAPPS/Birdsville/src-tauri/src/superpicky_run.rs)
  - 平台默认路径：macOS `/Applications/SuperPicky.app/Contents/MacOS/SuperPicky` + `["--cli"]`；Windows 按 `inno/SuperPicky.iss` 优先 `%LOCALAPPDATA%\Programs\SuperPicky\SuperPicky.exe` 再回退 `C:\Program Files\SuperPicky\SuperPicky.exe`；macOS 选择 `.app` 自动解析到 `Contents/MacOS/SuperPicky`。
  - `probe()`：10 秒超时执行 `version --json`，校验 `api >= 1`。
  - `has_resume_checkpoint(dir)`：检查 `DIR/.superpicky/resume_state.json`。
  - `parse_event(line)`：纯函数解析 5 种事件，未知事件/非法 JSON/缺字段返回 `None`。
  - `SuperPickyRunner`：单任务互斥防重入；无 shell 逐参 `Command` 启动；stdout 64 KiB 行上限（超长截断并发 warning）+ 100 ms 节流 `progress`；stderr 200 行环形缓冲；`cancel()` 写 `cancel\n` + 关闭 stdin 并挂 15 秒强杀看门狗；`cancel_on_exit()` 在应用退出时发取消并最多等待 3 秒；未收到 `done` 时按 `failed` 处理并附 stderr 尾部。
  - 测试：4 个测试全通过（含 Unix 假脚本集成测试覆盖正常事件流、stdin 取消返回 `paused`、缺失 `done` 判 `failed`）。
- 修改：[src-tauri/src/lib.rs](file:///Users/jameszhenyu/Documents/JamesAPPS/Birdsville/src-tauri/src/lib.rs)
  - 注册 `superpicky_default_config`、`superpicky_probe`、`superpicky_has_checkpoint`、`superpicky_start`、`superpicky_cancel`，并在 `RunEvent::Exit` 调用 `cancel_on_exit()`。

### 前端
- 新增：[src/superpickyRunner.ts](file:///Users/jameszhenyu/Documents/JamesAPPS/Birdsville/src/superpickyRunner.ts) & [src/superpickyRunner.test.ts](file:///Users/jameszhenyu/Documents/JamesAPPS/Birdsville/src/superpickyRunner.test.ts)
  - 纯函数 `isPathUnderRunningSuperPicky` 与 `getSuperPickyConfig`（vitest 单测通过）。
- 新增：[src/SuperPickyDialog.tsx](file:///Users/jameszhenyu/Documents/JamesAPPS/Birdsville/src/SuperPickyDialog.tsx)
  - 启动页（目录/张数、版本探测或缺失引导、4 个开关：整理默认关 / 自动识鸟 / 飞版三态默认沿用设置 / 断点续跑）、进度页（进度条/当前文件/阶段/最小化/取消）、结果页（摘要/失败 `ErrorBanner`/查看结果）。
- 修改：[src/EditorsSettings.tsx](file:///Users/jameszhenyu/Documents/JamesAPPS/Birdsville/src/EditorsSettings.tsx)、[src/settings.ts](file:///Users/jameszhenyu/Documents/JamesAPPS/Birdsville/src/settings.ts)、[src/api.ts](file:///Users/jameszhenyu/Documents/JamesAPPS/Birdsville/src/api.ts)、[src/ui/Popover.tsx](file:///Users/jameszhenyu/Documents/JamesAPPS/Birdsville/src/ui/Popover.tsx)
  - 设置面板新增「SuperPicky」小节（路径选择、前缀参数、测试按钮显示探测到的版本）。
- 修改：[src/App.tsx](file:///Users/jameszhenyu/Documents/JamesAPPS/Birdsville/src/App.tsx)、[src/panels/GridPanel.tsx](file:///Users/jameszhenyu/Documents/JamesAPPS/Birdsville/src/panels/GridPanel.tsx)、[src/panels/FolderPanel.tsx](file:///Users/jameszhenyu/Documents/JamesAPPS/Birdsville/src/panels/FolderPanel.tsx)、[src/panels/InfoPanel.tsx](file:///Users/jameszhenyu/Documents/JamesAPPS/Birdsville/src/panels/InfoPanel.tsx)、三语 locale
  - 网格顶栏新增「SuperPicky 选片」按钮、目录树右键新增「用 SuperPicky 处理…」、最小化后顶部状态胶囊显示进度百分比。
  - **写入冲突保护**：启动前 `await flushMarks()`；运行期间对目标目录及其子目录暂停 Birdsville 键盘与信息面板打星/旗标/色标/旋转并弹提示（其他目录不受影响）；完成后自动刷新当前目录的 XMP 与 `report.db`。

---

## 三、自动化验证结果
- SuperPicky2026：`python3 -m py_compile` 通过；`python3 -m pytest tests/test_cli_jsonl.py` 5/5 通过；2 张 NEF 副本实跑 `--cli process --jsonl --no-organize` 通过。
- Birdsville：
  - `cargo test --workspace`：133 项全绿（`birdsville` 93、`bv-preview` 12 + 11 样片 + 1 doctest、`bv-xmp` 14 + 2 样片）
  - `cargo clippy --workspace --all-targets -- -D warnings`：0 警告
  - `pnpm tsc --noEmit`：0 错误
  - `pnpm vitest run`：8 文件 / 30 用例全通过
  - `pnpm tauri build --no-bundle`：release 编译通过（`target/release/birdsville`）

---

## 四、用户试用提示
由于 `/Applications/SuperPicky.app` 尚未重新打包新版本，试用时可以在 Birdsville 设置页的 **SuperPicky** 小节先指向开发版源码运行：
- 路径：`/Library/Frameworks/Python.framework/Versions/3.13/bin/python3`
- 前缀参数：`/Users/jameszhenyu/Documents/JamesAPPS/SuperPicky2026/main.py --cli`
- 点「测试」确认显示 `SuperPicky 4.6.5RC10 (API v1)`，然后按路线文档 3.5 节在副本文件夹上试用 4 项场景。
