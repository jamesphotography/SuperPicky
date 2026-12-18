# 整合第 3 步：Qt 界面功能清单（搬进 Birdsville 前逐项定）

> 2026-12-17。用途：5.0 整合（一个 App = Birdsville 外壳 + 内置 SuperPicky 引擎）阶段 1 的第 3 步——
> 先把 Qt 界面里还有用的功能搬进 Birdsville，之后才能去掉 PySide6（第 1 步）。
> 顺序已定：3 → 1，4（对外接口不变）贯穿每一步。原第 2 步「常驻模式」2026-12-18 取消（见文末第三轮）。
>
> 结果浏览器本身的对齐清单在 `2026-12-12-superpicky5-roadmap.md` 4.3 节，本文不重复，
> 只补那里漏掉的浏览器功能（见 F 节）。
>
> 「建议」是 Claude 的建议，**每一项都待拍板**。Birdsville 现状按 2026-12-17 本地代码核对；
> 标「未核实」的是没在代码里确认的。

## 建议的四种处理

- **已有**：Birdsville 已经能做，不用搬。
- **搬**：在 Birdsville 里重做界面，数据和逻辑仍在 SuperPicky 引擎（经命令行 / 以后的常驻进程调用）。
- **引擎内**：不需要界面，引擎自己处理（或改成启动参数 / 设置项）。
- **砍**：不再提供。

## A. 主窗口：选片流程（`ui/main_window.py`，7028 行）

| 功能 | Birdsville 现状 | 建议 | 需要的引擎接口 |
|---|---|---|---|
| 选文件夹（浏览 / 拖放 / 输入路径）、最近目录 | 已有：目录树、欢迎页、最近文件夹 | 已有 | — |
| 开始选片、进度、取消 | 已有：`SuperPickyDialog` + `superpicky_run.rs`（`process --jsonl`） | 已有 | `process --jsonl`（已有） |
| 选片选项：整理目录 / 自动识鸟 / 飞鸟 / 续跑 / 重置后重跑 / 只重置 / 增量（#161） | 已有：对话框里都有 | 已有 | 已有 |
| 首页快速参数：锐度、美学滑块；飞鸟、连拍、识鸟开关；精选配额 | 只有飞鸟、识鸟开关；**没有锐度、美学、连拍、配额** | 搬（放进选片对话框，改的是同一份设置，见 B 节） | 读写设置（新） |
| 技能档位（新手 / 进阶 / 高手 / 自定义）与首次运行选档 | 没有 | 搬（选片对话框里一个下拉，首次运行时问一次） | 读写设置（新） |
| 开始前确认（文件数、格式、整理方式、连拍说明） | 部分：对话框显示文件夹和选项 | 搬（简化成对话框里的摘要） | `process --dry-run` 或 `info`（新，或复用 `_prescan` 逻辑） |
| 目录体检、提示续跑、已处理过的提示 | 已有：已处理提示、续跑选项 | 已有 | 已有 |
| 多目录队列（实验室） | 没有 | 搬（Birdsville 目录树多选后逐个跑；纯逻辑在 `core/folder_queue.py`） | 已有（逐个调 `process`） |
| 日志控制台、日志恢复 | 只显示进度和警告数 | 搬（可折叠的日志区，读 `--jsonl` 里的日志事件） | `--jsonl` 输出日志事件（核对是否已有） |
| 完成面板：统计（几星各多少、精选、飞鸟）、完成提示音 | 已有：完成摘要（总数、精选、淘汰）；提示音未核实 | 已有；统计项补齐到与旧版一致 | 已有 |
| 处理完自动打开结果 | 已有（就在 Birdsville 里） | 已有 | — |
| 重置目录、快速还原 | 已有：只重置 | 已有 | `reset`（已有） |
| 防休眠（mac `caffeinate`） | 未核实 | 引擎内（引擎处理期间自己防休眠，界面不用管） | — |
| Lightroom 使用指引 | 没有 | 随 E 节 LR 插件的去留一起定 | — |

## B. 设置中心（`ui/settings_center.py`，4017 行，常用 / 高级 / 实验室 / 关于四页）

设置的唯一存储仍是 `advanced_config.json`（CLAUDE.md 设置中心约定）。Birdsville 只做编辑界面，**不另存一份**，否则两边会分叉。

| 小节（`_sec_*`） | 内容 | 建议 | 需要的引擎接口 |
|---|---|---|---|
| `_sec_skill` | 技能档位 | 搬 | 读写设置 |
| `_sec_rating` | 锐度 / 美学阈值、配额、评星规则 | 搬 | 读写设置（setter 的取值范围要传给界面，保证一致） |
| `_sec_detect_basic` / `_sec_detect_extra` | 飞鸟、连拍、曝光、对焦等检测开关 | 搬 | 读写设置 |
| `_sec_ai_confidence` | 鸟检测置信度 | 搬 | 读写设置 |
| `_sec_birdid_basic` / `_sec_birdid_extra` | 识鸟开关、阈值、国家 / 区域、eBird 过滤 | 搬 | 读写设置 + 国家 / 区域列表（新） |
| `_sec_output_basic` / `_sec_output_metadata` | 整理目录布局、文件名格式、元数据字段开关（#153）、RAW 写入方式 | 搬 | 读写设置 |
| `_sec_storage` | 临时文件、缓存清理 | 搬 | 读写设置 + 缓存占用（新） |
| `_sec_video` | 视频处理（实验室，绑 `video_auto_process_in_main`） | 随 G 节视频一起定 | 读写设置 |
| `_sec_apps` | 外部应用 | 砍：Birdsville 已有「发送到编辑器」，比它完整 | — |
| 关于页「恢复默认设置」 | 备份后恢复，`PRESERVE_ON_RESET` 里的字段保留 | 搬 | `config restore-defaults`（新，内部调 `AdvancedConfig.restore_defaults()`） |
| 界面语言（菜单栏） | Birdsville 已有简体 / 繁体 / 英文 | 已有；引擎跟随 Birdsville 的语言（启动参数传入） | 语言参数（新） |

建议做法：引擎提供 `config get --json` 返回全部字段、当前值、默认值、取值范围、所属小节；`config set 字段=值` 走现有 setter（clamp 在引擎里）。Birdsville 按这份描述渲染设置页，以后加设置项不用两边都改。

## C. 识鸟面板与鸟名查询（`ui/birdid_dock.py` 2846 行、`ui/birdname_search_widget.py` 961 行）

| 功能 | Birdsville 现状 | 建议 | 需要的引擎接口 |
|---|---|---|---|
| 拖入 / 选择照片识鸟，显示候选、置信度、裁剪预览 | 只有对已选片照片「重新识别」（改鸟种对话框） | 搬（独立的识鸟面板，可拖任意照片） | 识鸟服务 `/recognize`（5156 端口，已常驻） |
| 截图识鸟（mac `screencapture`、Windows 截图工具）、粘贴剪贴板 | 没有 | 搬（截图和剪贴板在 Rust 侧做，拿到图片再交给识鸟服务） | 同上 |
| 国家 / 区域 / eBird 过滤快捷控件 | 没有 | 搬（与 B 节的识鸟设置共用字段） | 国家 / 区域列表 |
| 鸟名查询：拼音、罕见度、IUCN、简介、国家保护等级（仅中文界面） | 有鸟种参考库搜索（`stats_search_species`，统计页用），**没有**罕见度 / IUCN / 简介 / 保护等级 | 搬 | Birdsville 直接读合并后的那一份库（见下） |

**鸟名库（2026-12-17 已定：合成一份）**。核对结果：Birdsville `src-tauri/resources/species_ref.sqlite` 是 12-09 由 `scripts/build_species_ref.py` 从慧眼（SuperBirdCount）资源生成的**另一份副本**。按 `BirdCountInfo.id` 比，SuperPicky 的 10965 种全在，学名、中文名 0 处不同、英文名 1 处不同，另多 394 种（IOC 补漏）；但区域数据已分叉：SuperPicky 12-16 为 #178 加了加拿大 13 个省，Birdsville 这份加拿大省级为 0。做法：打包时由 SuperPicky `birdid/data/`（`bird_reference.sqlite`、`ebird_regions.db`）生成 Birdsville 用的库，App 里只带这一份来源。

## D. 首次运行、初始化、更新

| 功能 | 现状 | 建议 |
|---|---|---|
| 欢迎向导（`welcome_onboarding_dialog.py`，选档位、功能介绍） | Birdsville 有欢迎页 | 搬（并入 Birdsville 首次启动，只问档位） |
| 初始化 / 环境修复（`initialization_manager.py` 2139 行，模型下载、运行库检查） | 4.7 起模型随包发 | 引擎内：改成 `doctor --json` 命令，Birdsville 在设置里显示结果；先查清 4.7 打包版还有哪些初始化步骤是必须的 |
| 检查更新 / 安装包更新（`installer_update_dialog.py`、`tools/update_checker.py`） | SuperPicky 4.3.0 起不检测更新、走官网；Birdsville `Design.md` 11 节写了 Tauri updater，代码里还没做 | **最后再定**（2026-12-17）：全部做完、看打包体积后再考虑。若包能压到 500MB 以内，就不做程序内下载安装；是否提示「有新版本」到时一起定 |
| 关于（版本、许可证） | Birdsville 有设置页 | 搬（关于里同时显示引擎版本） |

## E. 常驻服务与 Lightroom 插件

| 功能 | 现状 | 建议 |
|---|---|---|
| 识鸟服务常驻（`birdid_server.py`，5156 端口），给 LR 插件和识鸟面板用 | 由 SuperPicky 主窗口启动 | 对外服务去掉（LR 插件改走命令行，见下一行）。Birdsville 识鸟面板第 3 步先用它，第 2 步改走常驻引擎进程；只在 Birdsville 开着时运行，退出时确定关掉（CLAUDE.md：常驻外部进程必须在退出时清理） |
| 系统托盘（关窗后留在后台继续提供识鸟服务） | Birdsville 没有托盘 | **砍**（2026-12-17 已定：Birdsville 就是用来取代 Lightroom 的） |
| LR 插件安装与说明、Lightroom 使用指引 | 插件随包发，经 `LrHttp` 调 `http://127.0.0.1:5156`（`LibraryMenuItem.lua:40`、`SuperBirdIDExportServiceProvider.lua:54`） | **插件**（2026-12-17 已定）：改为 Lua `LrTasks.execute` 直接调引擎 `identify --json`，不再依赖常驻服务；每次要加载模型，慢多少待实测。先随主包发，以后可单独在官网下载 |

## F. 结果浏览器里、路线文档 4.3 节没列的功能

| 功能 | 现状 | 建议 |
|---|---|---|
| 导入「照片」App（`apple_photos_importer.py`，1665 行，PR#108，RAW 优先、去重、中文元数据，经 osascript 小助手导入） | Birdsville 没有 | **插件**（2026-12-17 已定保留）：做成 Birdsville「发送到…」的一个目标，由独立小程序执行；导入逻辑先从 `ui/` 移到无 Qt 的模块。仅 macOS |
| 纠错样本打包（`submission_review_dialog.py`：改过鸟种的照片打包成 zip 回传） | Birdsville 没有 | **砍**（2026-12-17 已定）。删除时一起查 `core/submission_builder.py`、`core/correction_tracker.py` 还有没有别处用 |
| 对比查看（`comparison_viewer.py`） | Birdsville 有对比视图 | 已有 |
| Crop Studio / 裁剪建议 | 4.3 节已建议交给 Lightroom / Photoshop | 按 4.3 节 |

## G. 其他

| 功能 | 现状 | 建议 |
|---|---|---|
| 视频分析窗口（`video_analyzer_window.py`）+ 主流程里的视频处理（实验室） | Birdsville 有视频封面和预览条，没有视频分析 | **插件边界，但不单独打包**（2026-12-17 已定保留）：要用同一套模型和 Python/OpenCV，单独打包等于再带一份几百 MB。保留为引擎的 `video` 命令，代码收进独立目录，每次单独进程；入口放 Birdsville 实验室，仍绑 `video_auto_process_in_main`；`core/video_analyzer.py`、`tools/video_organizer.py` 里的 Qt 依赖要先去掉 |
| 菜单：识鸟、最近目录、设置、语言、帮助 | Birdsville 有自己的菜单 | 按上面各项归入 Birdsville 菜单 |

## 插件边界（2026-12-17 已定）

插件的含义是**边界**，不是先拆成单独下载：

- 插件跑在自己的进程里，崩了不拖垮核心；只经写成文档的接口（命令行 + JSON、Birdsville「发送到…」）和核心交互。
- 核心代码不 import 插件，核心测试不依赖插件。
- 现在插件仍随主包发；分开下载安装（版本对应、Mac 逐个签名公证、Windows SmartScreen、分发与更新）等最后定更新策略时再决定。边界划好后拆出去不用改代码。

| 插件 | 接口 | 是否可单独下载 |
|---|---|---|
| LR 插件 | 引擎 `identify --json` | 可以（以后放官网） |
| 「照片」App 导入 | Birdsville「发送到…」→ 独立小程序 | 可以 |
| 视频分析 | 引擎 `video` 命令 + Birdsville 实验室入口 | 不单独打包（共用模型和运行环境） |

核心只剩：选片、评星、识鸟、写元数据、整理目录。

## 第 3 步开始前要先定的引擎接口

第 3 步先用一次一启动的命令行跑通，第 2 步再换成常驻进程，所以**请求和返回的格式现在就要定好**，换成常驻进程时 Birdsville 不用再改：

1. `config get --json` / `config set` / `config restore-defaults`（B 节）
2. 识鸟：沿用 `birdid_server` 的 HTTP 接口（已常驻，C 节）
3. 鸟名查询、国家 / 区域列表（C 节，或 Birdsville 直接读同一份库）
4. `doctor --json`（D 节）
5. `process` 的确认摘要、日志事件（A 节）
6. 语言参数（B 节）

## 已定（2026-12-17）

- 托盘常驻：砍。
- 「照片」App 导入：保留（搬）。纠错样本打包：砍。视频分析：保留（搬）。
- 鸟名库：合成一份（以 SuperPicky `birdid/data/` 为来源）。
- 更新策略：最后再定，看打包体积（D 节）。
- 插件：先划边界、随主包发（见「插件边界」）；LR 插件改走引擎命令行，5156 对外服务与托盘一起去掉。
- 打包体积：模型占大头（5 个 ONNX 共 752MB，去掉 Qt 只省约 80MB），先单独做「模型权重 FP16 存储、FP32 计算」的 A/B 验证。

## 已定（2026-12-18，第二轮）

- 设置页：引擎描述、Birdsville 自动渲染。引擎提供 `config get --json`（字段、当前值、默认值、取值范围、所属小节、显示文字），`config set` 走现有 setter（clamp 只在引擎里）；Birdsville 不手写各设置页，也不另存设置。
- 识鸟面板：全部搬（拖任意照片、截图、粘贴剪贴板、国家 / 区域 / eBird 过滤）。截图和剪贴板在 Rust 侧拿到图片，再交给识鸟服务。
- 鸟名查询：搬鸟名搜索（含拼音）和现有四项：罕见度、IUCN、简介、国家保护等级（只在中文界面显示）。Birdsville 读合并后的那一份库；以后不再加新的图鉴类信息（沿用 2026-10-31「SuperPicky 的目的是选鸟」）。
- 其余各行：全部按「建议」列通过（A 节首页参数、技能档位并入选片对话框，多目录队列、日志区、开始前摘要；B 节外部应用砍；D 节欢迎页只问档位，初始化改 `doctor --json`，关于页显示引擎版本；防休眠放进引擎，等等）。

## 已定（2026-12-18，第三轮，取代前两轮里与之冲突的条目）

- **第 3 步只做选片流程**。C 节识鸟面板（拖图 / 截图 / 剪贴板）**延后**，与 LR 插件一样不在 5.0 范围；5156 端口这一轮不碰。选片时的自动识鸟在 `process` 里，不受影响。
- **鸟名查询延后，以后在 Birdsville 里自己做**（它已有 `stats/refdata.rs` 的 `search()`，改鸟种对话框在用），不由引擎出命令。前提不变：鸟名数据只有一个来源，打包时由 SuperPicky `birdid/data/` 生成 `species_ref`。
- **常驻模式取消**：剩下的调用要么本身很长（`process`），要么不加载模型（`config` / `plan` / 写回），只有偶尔的 `reidentify` 每次多 1.5–6 s，可接受。阶段 1 = 第 3 步 → 第 1 步。
- **设置分两步**：5.0 在 Birdsville 里做一个正式设置窗口（替换现在的工具栏弹出框），自己的分类手写，「选片 / 识鸟 / 输出与元数据 / 实验室」按引擎 `config get` 渲染；存储仍分两处、各管各的（选片设置在 `advanced_config.json`，规则只在引擎）。5.x 哪个模块 Rust 化，它的设置就随之搬进 Birdsville，`core/settings_schema.py` 那张表就是搬迁清单。
- **连拍**：照片分组显示归 Birdsville，选片时的连拍判定（分组、选最佳、整理目录、#173 整组随最高星级搬）归引擎。一致性规则见接口文档「待拍板」。

## 已定（2026-12-18，第四轮：连拍归属，取代第三轮「连拍」条目里的一致性部分）

- **连拍分组只由引擎决定**：V2 评星的「连拍组内三星封顶」要用同一份分组，所以不在 Birdsville 另算。引擎在每次处理结束时把分组写进 report.db 的 `burst_id` / `burst_position`：整不整理都写，所有检测到的组都写；整批重跑先清旧组，增量选片只追加。Birdsville 只读、只显示。
- 老文件夹（引擎没写过分组的）不处理，重跑一次即可。
- #173（改星级整组随最高星级换目录）保留，靠库里的 `burst_id`，只对 `burst_NNN` 目录里的照片生效。
- 完成统计里的「连拍组」= 写进库的组数（`stats['burst_detected']`）；主窗口原来的口径（建了目录的组）不变。
- 在 Birdsville 里手动改星级，不重新套用三星封顶。

## 进度（2026-12-18 收工时）

**第 3 步（选片流程搬进 Birdsville）基本完成，下一步是第 1 步（引擎去 PySide6、PyInstaller 打 sidecar 进 Birdsville.app）。**

- 引擎接口全部做完：`--lang`、`config get/set/restore-defaults`、`regions`、`process --plan`、`--jsonl` 日志事件、`doctor`、防休眠、写回命令（改星 / 改种 / 整种合并 / 重新识别 / 删除后清记录）。
- Birdsville 接线三步完成：设置窗口、选片对话框（开始前摘要、日志区、完成统计）、体检、连拍堆叠。
- **第一次真机测试**（调试版 Birdsville + 源码引擎，41 张 NEF 副本）全部流程通过：设置四页渲染与写回、体检、启动打开文件夹、开始前摘要、完成统计、改星级（库 + XMP）、改鸟种（XMP 中文无乱码）、删除后清记录。
- 测试中修掉：引擎从不写 `burst_id`（Birdsville 不堆叠、连拍组 = 0，见第四轮）；旧浏览器单目录不再清空引擎分组；Birdsville 检测超时 10→30 s（冷启动误报「需要升级」）；「沿用设置」被截断；前置参数框把系统换成的破折号还原成 `--`；评星算法说明同时讲 V1 / V2。复测 7 组连拍与库一致，星级分布与上一轮相同。
- 提交（均未推送）：SuperPicky sp5 `86c05c14`；Birdsville main `b6a4c16`。
- **已排除**：处理后「查看结果」网格缩略图空白——普通「重新载入」也一样，且窗口回到前台不做任何操作就自动填满，是电脑操作在后台控制窗口时 WebKit 对后台窗口的节流，用户正常前台使用不会出现，不修。

**遗留（不挡第 1 步）**：

- Birdsville「文件」菜单 Quick Export… / Batch Rename… / Edit Metadata / EXIF… / Metadata Filter 未汉化。
- 引擎设置页「处理的文件格式」标题出现两次（`format_filter_mode` 与 `format_filter_groups` 共用 `settings.culling_formats_section`）。
- Birdsville 连拍浮层里的「连拍速度 / 最少张数」对已有 SuperPicky 记录的照片不起作用（分组以引擎为准），容易让人以为调了没反应。
- 旧浏览器合并视图仍按 `burst_NNN` 目录重编组号，会清掉没整理过的子目录里的引擎分组（旧浏览器以后整体被替换，接受）。
- 引擎 `--json` 的标准输出里混有非 JSON 日志行（Birdsville 能容忍）。
- 启动时打开指定文件夹未在 Windows 上测。

## 待拍板

见 `2026-12-18-engine-interface.md` 末尾。
