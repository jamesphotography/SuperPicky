# 5.0 外壳：实验室页 + 报告 / eBird 导出 开发文档 / Labs Page, Report and eBird Export in the 5.0 Shell

> 给 Antigravity 的实现文档，与 `docs/plans/2026-12-19-multi-folder-culling-shell.md`（多目录选片）同批交付。Claude 写、Claude 审。完成后写 `app/docs/DELIVERY-<日期>-labs-export.md`。
> Implementation brief for Antigravity, delivered together with the multi-folder brief. Write a delivery note when done.

**建议顺序**：先做多目录选片（不依赖本文），再做本文。两份都会改 `SuperPickyDialog.tsx` 的完成面板，后做的要在先做的基础上改，不要各自从旧版本改。
**Order**: multi-folder first, then this; both touch the dialog's completion panel.

## 1. 背景与目标 / Background and goal

4.6.5 的旧窗口里，结果浏览器有「导出报告」（HTML，带照片预览）和「导出 eBird 清单」（eBird Record Format CSV），两者受实验室开关 `lab_report_export` / `lab_ebird_export` 控制。5.0 换成 Tauri 外壳后入口没了。用户 2026-12-19 拍板：**5.0 要有，放进 5.0 自己的实验室页**。

引擎已经有这两条命令（PR#170，与旧窗口共用 `core/report_export.py`、`core/ebird_export.py`），12-19 用打包版 5.0 引擎在副本上实测可用：

```
SuperPickyEngine report       <dir> -o <out.html> [--force] [--title T] [--text-only]
SuperPickyEngine export-ebird <dir> -o <out.csv> --location L [--country CC] [--include-gps] [--force]
```

- `<dir>` 必须是**直接含 `.superpicky/report.db` 的那个文件夹**（一个选片批次的根），不是它的星级子目录，也不会合并多个批次。
- 成功：退出码 0，stdout 一行「…已保存…」；失败：退出码 1，stderr 一行原因（已翻译，跟随 `--lang`）。
- 输出先写临时文件再发布；不加 `--force` 时目标已存在会失败。
- eBird 默认**不写坐标**（精确点位可能暴露敏感地点），`--include-gps` 才写照片的中位坐标；不联网、不上传。
- `--country` 是两位国家代码，可省略。

目标：外壳设置窗口新增「实验室」页（5.0 实验室的第一批内容就是这两项），打开开关后，在选过的文件夹上能导出报告和 eBird 清单。

## 2. 现状（必读的代码）/ What exists today

| 位置 | 作用 |
|---|---|
| `superpicky_cli.py:164` | `version --json` 的能力列表。**目前没有** `report`、`export-ebird`。 |
| `tools/cli_exports.py` | 两条导出命令的实现（只读打开 report.db，不初始化、不迁移）。**不改。** |
| `tests/test_engine_no_qt.py:38` | 检查能力列表的测试，照它的写法加断言。 |
| `app/engine.lock.json` | `required_capabilities`；`app/scripts/check_engine.py` 与 `embed-engine.sh` 按它校验打包引擎。 |
| `app/src-tauri/src/superpicky_run.rs:377` | `engine_command(cfg)`：所有引擎命令都由它建（前置参数、`--lang`）。`reset`（约 575–604 行）是「同步跑一条命令、取 stderr 报错」的现成范例。 |
| `app/src-tauri/src/lib.rs` 约 1367 行 | `superpicky_reset` 的 `#[tauri::command]` 写法（`resolve_config` + `spawn_blocking`）；约 1955 行已有 `reveal`（在 Finder / 资源管理器中显示）。 |
| `app/src/SettingsWindow.tsx:11` | `SETTINGS_PAGES = ["general", "apps", "superpicky", "about"]`，页面导航由这个列表驱动。 |
| `app/src/settings.ts` | 外壳自己的设置（`Settings` 接口 + `DEFAULTS`，存 localStorage）。 |
| `app/src/panels/FolderPanel.tsx` 约 1019 行 | 目录树右键菜单里的「选片…」，新入口照它加。 |
| `app/src/SuperPickyDialog.tsx` | 选片完成面板（「查看结果」所在）。 |
| `app/src/api.ts` 约 808–830 行 | `EngineCountry` / `superpickyCountries`：国家列表（eBird 国家下拉可用）；`reveal` / `openDefault`：在 Finder 中显示、用默认程序打开（约 272 行）。 |
| `@tauri-apps/plugin-dialog` | 已在依赖里；保存对话框用它的 `save`。 |

## 3. 产品规则 / Product rules

1. **实验室页**：设置窗口新增第 5 页「实验室」，位置在「SuperPicky 选片」与「关于」之间。页头一句说明：「这里是还在完善的功能，默认关闭。」两项开关：
   - 「导出报告」：选过的文件夹可以导出一份 HTML 报告（鸟种、星级统计和照片预览）。
   - 「导出 eBird 清单」：选过的文件夹可以导出 eBird 可导入的 CSV，只保存在本机，不上传。
   默认都**关**。开关存在外壳 `settings.ts`（`labReportExport`、`labEbirdExport`），**不读 4.x 的 `lab_*` 字段**（那是旧窗口的设置）。以后实验室加功能也放这一页。
2. **入口只在开关打开且文件夹有结果时出现**（关掉开关，所有入口立即消失）：
   - 目录树右键：在「选片…」下面加「导出报告…」「导出 eBird 清单…」，只在**这个文件夹本身**有 `.superpicky/report.db` 时显示（用 `superpickyFolderStatus(dir).hasReportDb`）。
   - 选片完成面板：状态为完成时，在「查看结果」旁加这两个按钮，导出的就是刚选完的文件夹。多目录选片的汇总里，每个「完成」行同样加（依赖多目录先完成）。
   - 不加到原生菜单栏（要改 Rust 菜单，非目标）。
3. **引擎太旧不显示**：引擎能力列表里没有 `report` / `export-ebird` 时，对应入口不显示（同现有能力判断方式），实验室页对应开关下面写一行「当前选片引擎不支持，请更新」。
4. **导出报告对话框**（小对话框，沿用 `DialogShell`）：
   - 标题（默认 = 文件夹名）；
   - 「不嵌入照片预览（文件更小）」开关，默认关（对应 `--text-only`）；
   - 「导出…」按钮 → 系统保存对话框，默认文件名 `<文件夹名>-SuperPicky报告.html`（英文界面 `<name>-SuperPicky-report.html`），默认位置 = 该文件夹；
   - 用户在保存对话框里确认覆盖后传 `--force`（系统对话框已问过，不要再问一次）。
5. **导出 eBird 对话框**：
   - 地点名称（必填，默认空，占位提示「例如：Kakadu NP – Yellow Water」；不能含换行，引号会被引擎去掉）；
   - 国家（可选下拉，选项来自 `superpickyCountries` 的国家列表，默认「不填」）；
   - 「写入照片坐标（中位位置）」开关，默认**关**，下面一行灰字：「精确坐标可能暴露敏感地点，例如繁殖地。」；
   - 「导出…」→ 保存对话框，默认 `<文件夹名>-eBird.csv`。
6. **导出过程**：按钮变「导出中…」并禁用；报告带预览时可能要几十秒，不能卡住界面（Rust 端 `spawn_blocking`）。成功后对话框里显示一行「已保存到 <路径>」加两个按钮「在 Finder 中显示」（Windows：「在资源管理器中显示」，用现有 `reveal`）和「打开」（报告用默认浏览器打开；CSV 不提供「打开」）。失败显示引擎 stderr 的那一行原因（`ErrorBanner`）。
7. **与选片互斥**：这个文件夹（或其上级）正在选片时，导出入口禁用并提示「正在选片，完成后再导出」（用 `isPathUnderRunningSuperPicky`）。导出时引擎只读 report.db，但选片中途数据不完整，导出来没意义。
8. **不改照片、不改 report.db**：导出只读；只写用户选定的那一个输出文件。

## 4. 实现 / Implementation

### 4.1 引擎（Python，极小改动）
- `superpicky_cli.py:164` 能力列表末尾加 `"report", "export-ebird"`。
- `tests/test_engine_no_qt.py` 加断言：两项都在能力列表里。
- **不改** `tools/cli_exports.py`。
- `py_compile` 改动文件；跑 `python3 -m pytest tests/test_engine_no_qt.py tests/test_cli_exports.py tests/test_report_export.py tests/test_ebird_export.py`。
- `app/engine.lock.json` **先不改**：内置引擎要由 Claude 重建后才有这两项能力，锁文件随重建一起更新，否则 CI 打包校验会失败。交付说明里提醒这一点。

### 4.2 Rust（`app/src-tauri/src`）
- `superpicky_run.rs` 新增 `pub fn export(&self, cfg, kind: ExportKind, dir: &Path, output: &Path, opts: &ExportOptions) -> Result<String, String>`，照 `reset` 的写法：`engine_command(cfg)` + 子命令参数，`stdin` 置空，等结束；成功返回 stdout 最后一行，失败返回 stderr（为空时用 stdout）最后一行。
  - `ExportKind::{Report, Ebird}`；`ExportOptions { title: Option<String>, text_only: bool, location: Option<String>, country: Option<String>, include_gps: bool, force: bool }`（serde camelCase）。
  - **不**占用选片的单运行互斥锁（导出与选片互斥由前端第 3 节第 7 条保证；导出彼此之间可以并发，各自独立进程）。
  - 文件夹不存在、引擎路径为空时立即返回错误（同 `reset`）。
  - 参数逐个 `.arg()` 传，**不拼字符串、不经 shell**（地点名是用户输入）。
- `lib.rs` 新增 `#[tauri::command] async fn superpicky_export(kind, dir, output, options, config)`，`spawn_blocking`，在 `generate_handler!` 注册。
- Rust 单元测试：用现有的假引擎脚本方式（见 `superpicky_run.rs` 测试里 `echo '{"event":"done"...}'` 那类写法）验证：参数顺序正确（含 `--include-gps` 只在 true 时出现、`--title` 只在有值时出现）、退出码 1 时返回 stderr 那一行、地点名含空格与中文原样作为一个参数传入。

### 4.3 前端（`app/src`）
- `settings.ts`：`labReportExport: boolean`、`labEbirdExport: boolean`，`DEFAULTS` 为 `false`，读旧存储缺字段时取默认。
- `SettingsWindow.tsx`：`SETTINGS_PAGES` 加 `"labs"`（顺序见第 3 节第 1 条），新组件 `LabsSettingsPage.tsx`。
- `api.ts`：`superpickyExport(kind, dir, output, options, config)` 与类型。
- 新组件 `ExportDialogs.tsx`：`ReportExportDialog`、`EbirdExportDialog`（第 3 节第 4–6 条）。
- `FolderPanel.tsx` 右键菜单、`SuperPickyDialog.tsx` 完成面板加入口（第 3 节第 2 条），能力判断见第 3 条。
- 默认文件名的拼装（去掉文件夹名里系统不允许的字符 `\ / : * ? " < > |`）放纯函数 `exportNames.ts`，带 vitest 测试。

### 4.4 文案
三个语言包 `app/src/i18n/locales/{zh-CN,zh-TW,en}.json` 都加齐：设置页 `settings.labs*`，导出 `export.report*` / `export.ebird*`。短、直白；不写「AI」等营销词。英文里 eBird 保持原样大小写。

## 5. 禁止事项 / Do not

- 不改 `tools/cli_exports.py`、`core/report_export.py`、`core/ebird_export.py`；不在前端或 Rust 里重新实现报告 / CSV。
- 不读写 4.x 的 `lab_report_export` / `lab_ebird_export`。
- 不把引擎命令拼成一个字符串或经 shell 执行。
- eBird 坐标默认必须是关；不能有任何上传。
- 不改 `engine.lock.json`（见 4.1）。
- 手测只用**副本**文件夹。

## 6. 测试 / Tests

### 6.1 自动
- Python：`tests/test_engine_no_qt.py` 新断言通过。
- Rust：第 4.2 节的单元测试；`cargo test`、`cargo clippy --all-targets` 全绿。
- 前端：`exportNames.test.ts`（中文文件名、非法字符替换、英文界面文件名）；设置默认值测试（旧存储没有新字段时为 `false`）；`pnpm test`、`pnpm build` 全绿。
- `styleGuard.test.ts` 不得放宽。

### 6.2 真机手测（写进交付说明，附截图）
在**副本**上选过一个文件夹 A，另有一个没选过的 B。用**源码版引擎**测（设置 → SuperPicky 程序填 `python3`，前置参数填 `<仓库>/main.py --cli`），因为内置引擎还没重建：
1. 实验室页两个开关默认关；关着时右键 A 没有导出项。
2. 打开「导出报告」：右键 A 有「导出报告…」，B 没有；A 的星级子文件夹也没有。
3. 导出报告（带预览）→ 浏览器打开能看到鸟种、星级和照片；「在 Finder 中显示」定位到文件。
4. 勾「不嵌入照片预览」再导出，文件明显变小。
5. 导出到已存在的文件名，系统对话框确认覆盖后成功。
6. 打开「导出 eBird 清单」，地点留空 → 「导出」禁用；填中文地点、不勾坐标 → CSV 里没有经纬度列的值；勾坐标再导出 → 有。
7. 选片进行中右键这个文件夹 → 导出项禁用并有提示。
8. 换成内置引擎（不支持导出）→ 入口不显示，实验室页有「请更新」提示。
9. 英文界面再走一遍 3 和 6。

## 7. 交付 / Delivery

- 分小提交：引擎能力 + 测试 → Rust 命令 + 测试 → 设置与实验室页 → 导出对话框与入口 → 文案。
- 交付说明列出改动文件与行号、新增文案 key、测试结果、手测截图，以及与本文的任何偏离和原因。
- 交付后 Claude 负责：审核、重建内置引擎并更新 `engine.lock.json` 的能力、跑打包 CI。
