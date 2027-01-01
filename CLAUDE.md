# CLAUDE.md (Claude / Anthropic Coding Agents)

本文件即本仓库给 AI 编码助手的规则来源。原 `scripts_dev/AI_CODING_RULES.md` 已于 2026-02-27（e770bd40）删除，其核心条目见下方「Always Enforce」与「Minimum Verification」。
This file is the rule source for AI coding assistants in this repository. The former `scripts_dev/AI_CODING_RULES.md` was deleted on 2026-02-27 (e770bd40); its core rules live in "Always Enforce" and "Minimum Verification" below.

## Always Enforce

- UTF-8 safety first; do not introduce Chinese text corruption.
- ExifTool Chinese metadata writes must use UTF-8 temp files (`-XMP:Title<=tmp.txt`) instead of inline CLI values.
- Keep changes cross-platform (Windows + macOS).
- Any persistent external process must have deterministic cleanup on task/app exit.
- Packaged CUDA failures: prioritize packaging/runtime diagnosis before algorithm refactors.
- Keep Windows Torch/CUDA packaging with `upx=False` unless explicitly requested and validated.
- Model loading: load checkpoints on CPU first (`map_location="cpu"`), then move to the target device; if CUDA init/inference fails, fall back to CPU with a visible log line.
- SQLite + threads: `check_same_thread=False` alone does not make a shared connection safe — serialize access (e.g. `threading.RLock`, as `tools/report_db.py` does) or use per-thread connections. Do not mix manual `commit()` with context-managed transactions on the same connection without that lock; commit only when a transaction is active.
- Business code must not reach into a DB wrapper's private connection (e.g. `report_db._conn.execute/commit`); add a thread-safe method to the wrapper instead.
- Error logs must name the failing component (e.g. `YOLO`, `Keypoint`, `Flight`, `BirdID`); avoid all-or-nothing failure in preload/startup pipelines.
- When rules conflict, priority is: data correctness (metadata, no mojibake) > runtime stability (no crash/leak) > cross-platform compatibility > performance.

## Minimum Verification

- Run `python3 -m py_compile` (Windows: `py -3 -m py_compile`) on changed Python files. The local dev interpreter is the system Python 3.13 configured in PyCharm; the repo's `.venv` is stale and must not be used.
- For metadata changes: write + read-back verification with Chinese sample values.
- For `.spec` changes: packaged startup smoke test.
- For DB/threading changes: run a small multi-thread write/read stress check and confirm no transaction-state errors.

## 测试文件位置 / Test Layout

- 回归测试一律放 `tests/`，文件名 `test_*.py`，并纳入版本控制。**禁止在仓库根目录新建 `test_*.py`**（issue #135：根目录曾堆积 142 个）。
  Regression tests go in `tests/` as `test_*.py` and are committed. Never create `test_*.py` at the repo root (issue #135).
- 一次性排查 / 临时验证脚本放 scratchpad（不入库），不要用 `test_` 前缀。
  One-off or exploratory scripts go to a scratchpad (untracked), never with a `test_` prefix.
- 测试里需要仓库根目录时用 `Path(__file__).resolve().parent.parent`（或 `os.path.dirname(os.path.dirname(os.path.abspath(__file__)))`），不要用 `Path(__file__).parent`——那是 `tests/` 自己，扫描类测试会因此只扫 `tests/` 而静默假绿。
  To reach the repo root from a test use `Path(__file__).resolve().parent.parent`; `Path(__file__).parent` is `tests/` itself, and a scan-the-repo test would silently pass.
- 在仓库根目录运行 `python3 -m pytest`（`pytest.ini` 的 `testpaths = tests`）；共享夹具与全局防线在根目录 `conftest.py`。
  Run `python3 -m pytest` from the repo root (`pytest.ini` sets `testpaths = tests`); shared fixtures live in the root `conftest.py`.

## Bug 排查流程 / Bug Investigation Workflow

1. **先写测试复现**：在 `tests/` 写一个能复现的失败测试——这步不能省，修好后它留作回归测试。
   Reproduce first with a failing test in `tests/`; it stays as the regression test.
2. **看得懂就直接修**：失败信息 + 读相关代码能确定原因时，直接修，不必上调试器。
   If the failure message plus the code explain the cause, fix it directly.
3. **看不懂再上调试器**（PyCharm Debugger MCP）：分支多、状态在哪一步变坏不明确、跨多个函数时，在该测试上用日志断点（`log_message` + `suspend_policy="none"`）或条件断点（`condition`）定位，用 `evaluate_expression` 当场验证假设，不要反复加 print 再跑。
   Otherwise debug that test with logpoints / conditional breakpoints and verify hypotheses with `evaluate_expression` instead of print-and-rerun loops.
4. **修复 → 测试转绿 → 跑全量**，按「Minimum Verification」收尾。
   Fix, make the test pass, run the full suite, then follow Minimum Verification.

调试器要点 / Debugger notes:
- pytest 运行配置写在 `.run/<名字>.run.xml`（`type="tests" factoryName="py.test"`，`_new_target` 指测试文件，`_new_keywords` 填 `-k`），PyCharm 立即识别；`.idea/runConfigurations/` 运行中新增不会被识别。`.run/` 是本机文件，不入库。
  Put pytest run configs in `.run/<name>.run.xml` (picked up live); `.run/` is local, not committed.
- 调试旧版本（修复前）用 scratchpad 里的 `git worktree`，运行配置须设 `ADD_CONTENT_ROOTS` / `ADD_SOURCE_ROOTS` 为 `false`，否则导入的是当前工作区的代码。
  To debug an old revision use a scratchpad `git worktree` and turn off content/source roots, or the current checkout's code is imported.
- `step_over` / `resume` 立即返回 running，必须接 `wait_for_pause` 再读状态；会话结束后控制台读不到，结果要在结束前读或用命令行复跑。
  Follow every step/resume with `wait_for_pause`; read console output before the session ends.
- 断点暂停会改变时序（C++ 层的 `QThread.wait(ms)` 计时照走），超时/竞争类问题优先用日志断点。`suspend_policy="thread"` 实测无效，暂停时整个进程停。
  Pausing perturbs timing; prefer logpoints for timeout/race bugs. `suspend_policy="thread"` does not work here — the whole process stops.
- 调试 `main` 会读写用户真实配置与日志：只查看，不 `set_variable`。`stop_debug_session` 返回 stopped 后仍可能残留进程（主程序 + `birdid_server` 占 5156 端口），须用 `list_debug_sessions` 与 `ps` 复核并清理；用完删除自建断点与临时 worktree。
  Debugging `main` touches real user config — inspect only. After stopping, verify no leftover processes (main + birdid_server on 5156) and remove your breakpoints / worktrees.
- 调试器只适用于本机可复现的问题；用户机器、打包版、Windows 现场问题仍靠日志与复现测试。
  The debugger only helps with locally reproducible bugs; field / packaged / Windows issues still rely on logs and repro tests.

## 设置中心架构 / Settings Center Architecture

所有用户设置统一由「设置中心」管理。改动任何设置相关代码前必读以下约定（违反这些约定正是本次重构前的混乱根源）：
All user settings are managed by the unified Settings Center. Read these conventions before touching any settings code:

- **单一事实源 / SSOT**：`advanced_config`（`advanced_config.json`）是所有设置的唯一存储。新增设置项 = 在 `DEFAULT_CONFIG` 加字段 + 加 `@property`/`set_*`；**setter 的 clamp 范围必须与 UI 控件范围一致**。**禁止**再引入独立 json 或控件本地状态。
  `advanced_config` is the only store. Add a setting via DEFAULT_CONFIG + property/setter; the setter's clamp range MUST match the UI widget range. Never add separate json files or widget-local state.
- **设置中心 / Settings Center**：`ui/settings_center.py` 的 `SettingsCenter`（左侧分类导航 + 右侧 4 页：常用/高级/实验室/关于，`PAGE_ORDER = ["common", "advanced", "labs", "about"]`）。页面与导航项都由 `PAGE_ORDER` 这一个列表驱动，增删页面改它即可。各页由 `_sec_*` 小节方法 `(self, lay, cfg)` 经 `_scroll_page` 组装；高级页把小节归入 `_collapsible(...)` 折叠块（评星默认展开；识鸟 / 输出与元数据 / 外部应用 / 存储默认折叠）；四页在同一轮全部构建（`done()` 的 hasattr 兜底保存与档位→评星联动都依赖每个小节存在）。旧页键（`culling`/`birdid`/`output` → `common`，`video` → `labs`，`apps` → `advanced`）由 `_LEGACY_PAGE_KEY` 在 `show_page` 里映射，旧调用方不会落错页。界面语言只在菜单栏「设置 → 语言」，设置中心内不再有语言选择器。主窗口经 `_open_settings_center(start_page)` 打开；关闭后调用 `_refresh_skill_chip()` + `_refresh_param_panel()` 刷新首页。
  `SettingsCenter` has a left nav and 4 pages on the right: Common / Advanced / Labs / About (`PAGE_ORDER = ["common", "advanced", "labs", "about"]`). Both the nav items and the stacked pages come from the single `PAGE_ORDER` list. Pages are assembled from `_sec_*` section methods `(self, lay, cfg)` via `_scroll_page`; the Advanced page groups sections into `_collapsible(...)` blocks (Rating expanded; Bird ID / Output & metadata / External apps / Storage collapsed); all four pages are built in one pass (the `done()` hasattr flush and the skill-preset to rating sync rely on every section existing). Legacy page keys (`culling`/`birdid`/`output` to `common`, `video` to `labs`, `apps` to `advanced`) are mapped by `_LEGACY_PAGE_KEY` in `show_page`, so old callers do not land on the wrong page. UI language lives only in the menu bar (Settings > Language); the Settings Center has no language picker.
- **下架 UI 入口时必须同时处理已有配置 / Removing a UI entry point must account for existing config**：4.5.0 的 ExtremeSimple 把 `"video"` 从 `PAGE_ORDER` 摘掉以下架视频功能，但主流程的 `video_auto_process_in_main` 守卫和全部视频代码都保留着，而该字段存在 `advanced_config.json` 里、升级不会重置——结果升级前开过的老用户照常在用，没开过的人却永远打不开，同一版本上行为不一致；「参数设置可开启」的日志还指向一个已不存在的入口。4.6 已把该页加回；2026-11 起视频移入「实验室」页，仍绑定同一字段 `video_auto_process_in_main`。**摘 UI 入口前先想清楚：残留的配置值会让功能对一部分用户继续生效。**
  Stripping a UI entry point while leaving the feature's config guard intact splits users by their pre-upgrade config value; 4.6 restored the video page; since 2026-11 video lives on the Labs page, bound to the same `video_auto_process_in_main` field.
- **恢复默认设置 / Restore defaults**：关于页「恢复默认设置…」调用 `AdvancedConfig.restore_defaults()`（先备份为 `advanced_config.json.bak-<时间>`，再按 `DEFAULT_CONFIG` 深拷贝恢复，写盘失败内存也还原），随后 `SettingsCenter._rebuild_pages()` 原地重建各页——`done()` 关闭时会把控件值兜底写回配置，不重建会把旧值写回去。**新增运行状态 / 一次性标记 / 迁移标记 / 个人选择类字段时，必须加进 `AdvancedConfig.PRESERVE_ON_RESET`**，否则恢复默认会重跑初始化（Windows 可能重下 CUDA 运行库）、重新导入旧识鸟设置或重弹一次性提示。
  Restore Defaults backs up, deep-copies `DEFAULT_CONFIG`, then rebuilds the pages (the close-time flush would otherwise write old values back). New runtime-state / one-time / migration / personal-choice fields MUST be added to `AdvancedConfig.PRESERVE_ON_RESET`.
- **首页快速面板 / Home quick panel**：`main_window._create_parameters_section`（2 滑块：锐度/美学 + 3 开关：飞行/连拍/识鸟）是 `advanced_config` 的快捷编辑器，与设置中心**双向同步**。两处编辑同一字段，**滑块范围必须一致且对齐 setter clamp**——否则会静默截断或默认值漂移（已踩坑：锐度 100-600、美学 0-70）。
- **技能等级 / Skill level**：用 `core.skill_presets`（无 Qt 依赖）做 档↔阈值 换算。手动改阈值 → `skill_level="custom"` 并同步 `custom_sharpness`/`custom_aesthetics`（高级页评星、常用页档位与首页都遵循此协同，避免 GUI/CLI 路径发散）。
- **开关样式 / Checkbox style**：统一用 `ui.icon_utils.checkbox_indicator_qss`（圆圈=未选 / 带勾圆圈=选中），勿用全局默认方块。
- **识鸟设置 / BirdID**：`birdid_*` 字段在 `advanced_config`；启动时 `migrate_birdid_dock_settings()` 从旧 `birdid_dock_settings.json` 幂等迁移（接线在 `main.py`）；区域数据加载用 `core/region_data.py`；识鸟面板 `birdid_dock` 只负责运行时 UI（选图/截图/结果）。
- **实验室 / Labs**：设置中心「实验室」页（`PAGE_ORDER` 中 `labs`）放先锋功能与默认隐藏的功能。新增此类功能用 `lab_*` 开关（`DEFAULT_CONFIG` 默认 `False`），入口必须按开关隐藏（参考结果浏览器 `_refresh_lab_entries`）；`lab_*` 是用户设置，**不进** `PRESERVE_ON_RESET`。多目录选鸟的纯逻辑在 `core/folder_queue.py`，主窗口按列表顺序逐个复用单目录流程（`_prescan` / `_launch_worker`），不得对两个用户目录求 `relpath`。**例外**：视频处理放在实验室页，但直接绑定既有字段 `video_auto_process_in_main`，不新增 `lab_video`（该字段已守卫主流程，再加一个开关需迁移且两个字段必须同时判断）；首次视频提示与 `video_first_run_prompted` 已删除。
  The Settings Center "Labs" page (`labs` in `PAGE_ORDER`) hosts pioneer / hidden-by-default features. Add such a feature behind a `lab_*` switch (`False` in `DEFAULT_CONFIG`) and hide its entry points by that switch (see the results browser's `_refresh_lab_entries`); `lab_*` are user settings and MUST NOT go into `PRESERVE_ON_RESET`. Multi-folder culling keeps its pure logic in `core/folder_queue.py`; the main window runs folders one by one through the single-folder flow (`_prescan` / `_launch_worker`) and must never compute `relpath` between two user folders. **Exception**: video processing lives on the Labs page but binds to the existing `video_auto_process_in_main` field instead of a new `lab_video` (that field already guards the main flow; a second switch would need a migration and both fields checked together); the first-run video prompt and `video_first_run_prompted` were removed.
- **对外设置表 / Public settings schema**：Birdsville 的设置窗口经 `--cli config get/set` 读写设置，字段表在 `core/settings_schema.py`（无 Qt）。**新增引擎会用到的设置（影响选片、元数据、整理、视频）时同时加进这张表**，范围与 setter clamp 一致（`tests/test_cli_config.py` 会逐项检查）；纯界面状态、一次性标记、`PRESERVE_ON_RESET` 里的字段不进表。档位联动与配额之和规则只在 `apply_changes` 里实现。一次改多项要用 `AdvancedConfig.hold_saves()` 暂停 setter 自带的存盘，全部成功后再 `save()`。
  Birdsville's settings window reads/writes through `--cli config get/set`; the field table is `core/settings_schema.py`. Add every new engine-used setting there with the setter's clamp range (checked by `tests/test_cli_config.py`); UI state, one-time flags and `PRESERVE_ON_RESET` fields stay out. Use `AdvancedConfig.hold_saves()` for multi-field edits, then `save()` once.
- **已删除 / Removed**：`ui/about_dialog.py`、`ui/advanced_settings_dialog.py`（内容并入设置中心）。`ui/skill_level_dialog.py` 仅保留被复用的 `SkillLevelCard`/`SkillLevelSelector`/`get_skill_level_thresholds`。
- 设计与计划文档 / Design & plan docs：`docs/specs/2026-06-24-settings-center-design.md`、`docs/plans/2026-06-24-settings-center.md`。

## 第一性原理 / First Principles

请使用第一性原理思考。你不能总是假设我非常清楚自己想要什么和该怎么得到。请保持审慎，从原始需求和问题出发，如果动机和目标不清晰，停下来和我讨论。
Please use first principles thinking. You should not assume that I always know exactly what I want or how to achieve it. Be cautious and start from the original needs and problems. If the motivation and goals are unclear, stop and discuss with me.

## 技术方案规范 / Technical Solution Specifications

当需要你给出修改或者重构方案时必须符合以下规范：
The following specifications must be followed when giving modification or refactoring plans:

* 你是技术专家，所以设计方案时要使用各种工具查询网络资料，确定基本事实，不要给出虚假观点。
  You are a technical expert, so when designing solutions, use various tools to check online resources and ensure the basic facts are correct. Do not provide false opinions.
* 除非我很确定，不然不能随意迁就我的观点，因为我的观点很可能是错的，需要基于基本事实有理有据的说服我同意你的新观点。
  Unless I am very sure, do not easily accommodate my opinions because they may be wrong. You need to convince me to agree with your new views based on facts.
* 给出兼容性或者补丁性的方案时需要给出确定性的理由与我讨论。
  When proposing compatibility or patch solutions, provide definitive reasons for discussion.
* 必须确保方案的逻辑正确，必须经过全链路的逻辑验证。
  Ensure that the solution is logically correct and has been verified across the entire system.

## 编码规范 / Coding Specifications

所有文件读写均需要满足如下规范：
All file reading and writing must meet the following specifications:

* 使用UTF-8编码，强制所有的中文输出，均为UTF-8。
  Use UTF-8 encoding, and enforce all Chinese output to be UTF-8.
* 在PowerShell中读取含有中文的文件时，限制性** **`chcp 65001`并设置UTF-8输出。
  When reading Chinese files in PowerShell, use** **`chcp 65001` and set UTF-8 output.
* 读取时用** **`open(file, 'r', encoding='utf-8')`方式读取。
  Use** **`open(file, 'r', encoding='utf-8')` to read files.
* 不要使用shell脚本（如sed/awk）处理含中文的文件，优先使用Python（Python 3.x），如果Python环境无法满足需求，再考虑其他语言，最后才考虑PowerShell。
  Do not use shell scripts (like sed/awk) to handle files with Chinese characters. Prefer Python (Python 3.x), and if Python environment cannot meet the requirements, consider other languages, and only as a last resort consider PowerShell.

## 代码规范 / Code Specifications

所有代码增删查改均需要满足如下规范：
All code changes (addition, deletion, modification) must meet the following specifications:

* 先阅读相关代码段落，预先评估代码修改量，如果发现改动文件过多，或者改动量很大，提前分成几个小部分进行修补，避免系统拒绝修补。
  First, read the relevant code sections, assess the extent of the changes, and if too many files are affected or the changes are too large, break them down into smaller parts to avoid rejection by the system.
* 代码按照逻辑顺序进行修补，避免改完之后又回头改。
  Make code changes in logical order to avoid having to go back and modify things again.
* 代码改动完毕后要重新整体阅读全链路，避免出现变量函数未定义未声明导致编译不通过。
  After code changes, review the entire system to ensure there are no undefined or undeclared variables or functions that could cause compilation errors.

## 注释规范 / Commenting Specifications

所有注释增删查改均需要满足如下规范：
All comment changes (addition, deletion, modification) must meet the following specifications:

* 如果没有额外指定，请使用UTF-8编码的中文注释 + 相同格式的英文注释。
  If not otherwise specified, use UTF-8 encoded Chinese comments + corresponding English comments in the same format.
* 需要给出详细且必要的功能说明，增加可维护性，让不熟悉相关类型代码的人也能看懂。
  Provide detailed and necessary functional descriptions to increase maintainability, so that those unfamiliar with the relevant code can understand it.
* 使用docstring格式进行函数、类注释，确保清晰描述函数的功能、参数、返回值及可能的异常。
  Use docstring format for function and class comments, ensuring clear descriptions of the function's functionality, parameters, return values, and possible exceptions.

```python
def example_function(param: int) -> str:
    """
    这是一个示例函数，接受一个整数作为输入，返回字符串。

    参数:
    param (int): 输入的整数

    返回:
    str: 返回一个简单的字符串，表示输入的平方值

    This is a sample function that takes an integer as input and returns a string.

    Parameters:
    param (int): The integer to input

    Return:
    str: Returns a simple string representing the square of the input.
    """

    return f"The square is {param ** 2}"
```

## 总结汇报规范 / Summary Reporting Specifications

所有的总结汇报均需要满足如下规范：
All summary reports must meet the following specifications:

* 改动部分请加上具体文件的行号，如果涉及多个跨行的改动，给出相关段落，方便进行查找。
  Specify the line numbers of the changed parts, and provide relevant sections for easy search if multiple lines are involved.
* 对于Python项目，考虑到代码可能涉及模块导入、功能封装等，需要明确指出哪些模块或类的修改或新增影响了其他模块的功能。
  For Python projects, since the code may involve module imports and function encapsulation, clearly indicate which module or class changes or additions affect the functionality of other modules.

## Python使用规范 / Python Usage Specifications

* **类型注解 / Type Annotations**：函数入参与返回值均标注类型；避免过于宽泛的标注
  （Python 无 `any` 类型）。
  Annotate parameter and return types; avoid overly broad annotations.
* **严格使用 UTF-8 / Strict UTF-8**：遵循 PEP 686，文件、标准输入输出与管道一律 UTF-8。
  Follow PEP 686 — UTF-8 for files, stdio, and pipes.
* **操作用户文件 / User File Operations**：配置文件集中存放于单一目录，不要在用户目录
  各处散落零星文件。
  Keep config files in one directory; do not scatter files across the user's home.

## Python 3 环境配置与工具使用规范 / Python 3 Environment Setup and Tool Usage Specifications

为了避免Python 3工具默认使用系统中的Python环境（可能导致许多不可预料的问题），请务必采用以下规范进行配置：

* **使用虚拟环境 / Virtual Environment** ：优先使用 `venv`或 `conda`等工具创建独立的Python环境，避免使用系统全局环境。
  Prefer using** **`venv` or** **`conda` to create isolated Python environments, avoiding the use of the system's global environment.
* **确保包管理一致性 / Ensure Package Management Consistency** ：在项目中使用 `pip`来管理依赖，确保依赖版本的一致性，避免版本冲突和意外问题。
  Use** **`pip` to manage dependencies in the project, ensuring version consistency and avoiding conflicts and unexpected issues.
* **工具使用推荐 / Recommended Tool Usage** ：为了避免依赖于系统环境的Python，建议使用虚拟环境中的解释器进行构建和运行。
  To avoid relying on the system environment's Python, it is recommended to use the interpreter in the virtual environment for builds and executions.

## 多系统规范 / Multi-System Specifications

* **路径**：用 `os.path` / `pathlib` 处理路径，不得硬编码分隔符。
  Use `os.path` / `pathlib`; never hard-code separators.
* **权限**：Linux/macOS 与 Windows 的文件权限模型不同（POSIX 位 vs ACL），涉及
  文件读写权限的设计需两边都验证。
  POSIX bits vs Windows ACLs differ; verify permission-sensitive code on both.
* **避免 PowerShell**：跨平台项目中不要依赖 PowerShell；必须用时以
  `platform.system() == "Windows"` 守卫。
  Avoid PowerShell in cross-platform code; guard with `platform.system()` when unavoidable.

## 分支规则 / Branches

- `dev`：日常开发，外部 PR 也提到这里。
  `dev`: day-to-day development; external PRs target it.
- `master`：默认分支，只放已发布的版本；每次发版后从 `dev` 用普通合并（保留历史）合入。
  `master`: the default branch, released versions only; merge `dev` into it (merge commit) after each release.
- `4.6.x`：从 `v4.6.5` 建立，只给仍用 4.6.x 的 Intel Mac 用户修问题，不与 `dev` 互相合并。
  `4.6.x`: branched from `v4.6.5`, fixes for Intel Mac users only; never merged with `dev`.
- `sp5` 与 `nightly` 已于 2027-01-02 并入 `dev` 并删除，不要重建；旧文档里的 `sp5` 即现在的 `dev`。
  `sp5` and `nightly` were folded into `dev` and deleted on 2027-01-02; do not recreate them. `sp5` in older docs means today's `dev`.

## 5.0 外壳 `app/` / 5.0 Shell `app/`

- `app/` 是 SuperPicky 5.0 的外壳（Rust + Tauri + React），2026-12 从 Birdsville 并入，保留历史；外壳自己的约定见 `app/CLAUDE.md`。
  `app/` is the SuperPicky 5.0 desktop shell (Rust + Tauri + React), merged from Birdsville in 2026-12 with full history; see `app/CLAUDE.md` for shell-specific conventions.
- 外壳的命令都在 `app/` 里运行：`pnpm install`、`pnpm test`、`pnpm build`、`cargo test`、`pnpm tauri build --debug --bundles app`。
  Run shell commands inside `app/`: `pnpm install`, `pnpm test`, `pnpm build`, `cargo test`, `pnpm tauri build --debug --bundles app`.
- Python 测试的扫描类代码必须排除 `app/`。
  Repo-scanning Python tests must exclude `app/`.
- Birdsville 原仓库 `jamesphotography/birdsville` 已于 2026-12-19 存档（只读，README 写明已并入本仓库 `app/`），不再同步。将来它可能重新独立发展为与选鸟无关的通用看图浏览器。外壳测试用的样张在 `app/samples/`（不入库，从原仓库本机目录复制而来）。
  The original Birdsville repository was archived on 2026-12-19 (read-only; its README points here) and is no longer synced. It may one day continue as a standalone, non-birding image browser. Shell test samples live in `app/samples/` (untracked, copied from the old local checkout).

## 5.0 发版与在线更新规范 / 5.0 Release & Online Update SOP

SuperPicky 5.0 采用「**模型外置到用户数据目录 + 两种安装包（完整包 / 轻量更新包）**」的发布模式：

1. **版本号同步**：发版前统一更新 `app/src-tauri/tauri.conf.json`、`app/src-tauri/Cargo.toml`、`app/package.json` 中的版本号（如 `5.0.0`），并确保 `app/engine.lock.json` 与引擎 `version --json` 能力列表一致。升到新的大小版本（5.1 → 5.2）时换一张启动画面：改 `app/src/splashPhoto.ts`，不换前端测试会失败；补丁版不换。
2. **两种安装包都由 CI 打**（推 `v5.*` tag；测试打包推 `app-v*` tag，只打 Mac 和 Windows 完整包，不打轻量包和摄影版）：
   - 摄影版（SuperPicky Photo，Mac 是 `.dmg`，Windows 是 NSIS）由 `build-viewer.yml` 同时打；仓库变量 `VIEWER_PUBLIC` 为 `true` 才进 Release 草稿，失败不影响完整版。
   - Mac 是带引导页面的 `.pkg`（模板 `app/packaging/mac/`，用 Developer ID Installer 证书签），装完由 `postinstall` 以当前用户身份跑一次体检，把模型放进用户目录；Windows 是 NSIS 安装器。
   - **完整安装包（Full，首次安装用，含 5 个 `.onnx` 模型）**：引擎第一次真正运行时，`engine_main.py` 会把随包模型同步到用户数据目录（macOS `~/Library/Application Support/SuperPicky/models/`、Windows `%LOCALAPPDATA%\SuperPicky\models\`）。
   - **轻量更新包（Update，应用内升级用，不含模型）**：同一份代码以 `SUPERPICKY_BUNDLE_MODELS=0` 打引擎，外壳不重编。CI 会把它覆盖安装到完整包上再选一张片，验证能沿用用户目录里的模型。
3. **Release 草稿**：`release-app.yml` 上传完整包、`SuperPicky-<版本>-update-arm64.pkg`、`SuperPicky-<版本>-update-x64.exe`、`SHA256SUMS.txt` 和 `update_packages.json`，不用手工算校验值。
4. **更新官网发布清单 `https://superpicky.app/downloads_github.json`**：把 Release 附件 `update_packages.json` 的内容并进 `latest`，再改 `tag`、`notes`、`proxies`：
   ```json
   {
     "latest": {
       "tag": "v5.0.1",
       "notes": "本次更新说明…",
       "proxies": ["https://gh-proxy.com", "https://dl.superpicky.app"],
       "update_packages": {
         "macos_arm64": {
           "filename": "SuperPicky-5.0.1-update-arm64.pkg",
           "url": "https://github.com/jamesphotography/SuperPicky/releases/download/v5.0.1/SuperPicky-5.0.1-update-arm64.pkg",
           "sha256": "<64位小写sha256>",
           "size": 52428800,
           "models": { "yolo11l-seg.onnx": "<sha256>", "...": "..." }
         },
         "windows_x64": { "...": "..." }
       }
     }
   }
   ```
   - `models` 是新版要用的模型及 SHA-256。客户端逐个核对本机模型，全部一致才给轻量包；缺模型、模型换过、或清单缺校验值时，引导用户去官网下载完整包。**这一段不能省**，省了就没人能用轻量包。
   - 客户端「检查更新」自动按「GitHub 直连 → `proxies` 依次（`https://dl.superpicky.app` Cloudflare 反代总在其中）」顺序下载并校验 SHA-256；断开、卡住或太慢会换下一条并接着已下载的部分继续（5.0.3 起）；全部失败时引导用户前往官网下载完整安装包覆盖安装；官网不放轻量更新包，它只走应用内下载。
   - Cloudflare 下载反代脚本位于 `infra/cf-dl-proxy/worker.js`（仅白名单转发 `jamesphotography/SuperPicky` Release 下载）。
