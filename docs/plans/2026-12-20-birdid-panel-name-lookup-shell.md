# 5.0 正式版补齐：识鸟面板 + 鸟名查询 + 多目录易用性 开发文档 / BirdID Panel, Bird-name Lookup and Multi-folder Usability

> 给 Antigravity 的实现文档。Claude 写、Claude 审。预计 3–4 天。
> 分支：从 `sp5` 新开 `feat/birdid-panel`。完成后写 `app/docs/DELIVERY-<日期>-birdid-panel.md`（**必须交**，含手测截图；上一批漏交了）。
> Implementation brief for Antigravity (about 3–4 days). Branch `feat/birdid-panel` off `sp5`. The delivery note with screenshots is mandatory.

## 0. 总览与顺序 / Overview and order

5.0.0-rc1 的发布说明写明「识鸟面板和鸟名查询正式版前补上」。4.x 旧窗口里这两样是常用功能（`ui/birdid_dock.py` 2846 行、`ui/birdname_search_widget.py` 961 行），5.0 外壳里没有。另外，用户实测多目录选片时**完全不知道怎么用**：选了一个只有子文件夹的上级目录，引擎提示「请分别选择这些子文件夹」，而「添加文件夹…」按钮藏在对话框里看不出来。

三部分，按顺序做（每部分完成都能单独审）：

| 部分 | 内容 | 改动范围 | 估计 |
|---|---|---|---|
| A | 多目录易用性 + 上一批两条审核小意见 | 引擎 1 处、前端 | 0.5 天 |
| B | 识鸟面板 | 引擎新增 `identify --json`、Rust、前端 | 1.5–2 天 |
| C | 鸟名查询 | 引擎新增 `species` 命令、Rust、前端 | 1–1.5 天 |

### 已定的方向（Claude 定，用户可否决）/ Decisions

1. **两个新功能都走引擎命令，外壳不直读 Python 的数据库。** 理由：罕见度、IUCN、简介、国家保护等级、拼音、eBird 代码 / 四字母代码搜索、按省州过滤这些逻辑全在 Python 里（`core/rarity_tier.py`、`core/china_protection.py`、`tools/pinyin_names.py`、`birdid/`），外壳再写一份就是两套规则、两份数据（外壳现有 `species_ref.sqlite` 是 12-09 的旧副本，已缺 #178 加拿大省级名录）。实测打包版引擎启动 0.16–0.4 s、识鸟一张 2.4 s（含 YOLO + 按州过滤），可以接受。以后 Rust 化时只换后端，接口不变。
2. **识鸟面板不写照片**：只显示结果、可复制名字。给已选片照片改鸟种继续走现有「改鸟种…」对话框（会写回 report.db）。面板里不出现 `--write-exif`。
3. **截图**：mac 用系统 `screencapture -i`（交互框选）；Windows 打开系统截图工具（`ms-screenclip:`），截完后用户在面板里按 Ctrl+V。不自己实现截图。
4. **鸟名查询只用默认名录版本**，不做 4.x 的 IOC 版本下拉（非目标）。
5. **多目录**：上级目录没有照片、子文件夹有照片时，提示旁给一个按钮「把这 N 个子文件夹加入列表」，点一下就变成多目录选片。仍然**不做**「选父目录自动递归」——顺序和范围要让用户看得见。

## A. 多目录易用性 / Multi-folder usability

### A.1 引擎：plan 返回子文件夹列表（Python，小改）

- `core/process_plan.py:280` 现在只给 `subfolders_with_photos`（个数）。新增 `subfolders: list[str]`：**直接子文件夹**中顶层有照片的那些（与现有计数同一判定，按名称排序，绝对路径），最多 200 个（超出时截断并设 `subfolders_truncated: true`）。计数字段保留不变（兼容）。
- `--jsonl` 的 plan 事件同步带上这两个字段（查 `superpicky_cli.py` 里 plan 事件的组装处）。
- Rust `SuperPickyPlan`（`app/src-tauri/src/superpicky_engine.rs` / `superpicky_run.rs` 里 plan 的结构体）与 `api.ts` 的 `SuperPickyPlan` 加 `subfolders?: string[]`、`subfoldersTruncated?: boolean`，旧引擎没有时为空。
- 测试：`tests/test_cli_plan.py` 加：两个子文件夹有照片、一个没有 → 列表恰为前两个；危险目录不返回列表。

### A.2 前端：被挡时一键加入子文件夹

`app/src/SuperPickyDialog.tsx`：

- 当前活动文件夹 plan `blocked.code === "no_photos"` 且 `subfolders` 非空时，在提示下方显示按钮「把这 {{n}} 个子文件夹加入列表」。
- 点击：先从列表移除这个上级目录，再按顺序把子文件夹逐个走 `validateNewFolder`（被拒的照现有逻辑显示原因），加入后查状态与 plan——**复用 `handleAddFolders` 的后半段**，抽成 `addFolders(paths: string[])`，不要复制。
- `subfoldersTruncated` 为真时按钮下加一行「只列出了前 200 个」。
- 加入后自然进入多目录模式（列表 > 1）；只有 1 个子文件夹时就是单目录，入口文件夹换成它。

### A.3 前端：让「添加文件夹…」看得见

- 单目录时，「添加文件夹…」放在文件夹路径那一行的右侧（与路径同一行，次要按钮样式），下面一行灰字「可以加入多个文件夹，按顺序一个个选片」。只要对话框处于配置状态就显示；运行中隐藏。
- 列表 > 1 时，标题改为「{{n}} 个文件夹」（已有 `queueSummaryTitle` 可复用）。
- 单目录的其余界面与行为保持不变。

### A.4 上一批审核的两条小意见

1. `App.tsx` 启动即调用 `superpickyProbe`，不论实验室开关：改为 `settings.labReportExport || settings.labEbirdExport` 为真时才探测（开关打开后第一次探测；结果缓存，引擎不会在运行期间变）。B、C 两部分需要的能力判断见各自小节，**另外**走一次探测并缓存，不要和实验室混在一起——建议抽一个 `useEngineCapabilities()` hook（进程内只探测一次，失败可重试），三处共用。
2. `spQueue.foldersOverlap`：根目录（`/`、`C:/`）与其下任何文件夹应判为重叠。补测试。

## B. 识鸟面板 / BirdID panel

### B.1 引擎：`identify --json`（Python）

- `birdid_cli.add_identify_arguments` 加 `--json`：标准输出**只输出一行 JSON**（其余日志一律走 stderr——注意现有 `print` 与 ExifTool 管理器的关闭日志会写 stdout，`--json` 时要重定向到 stderr，参考 `version --json` / `regions --json` 的做法），退出码 0 = 识别流程跑完（哪怕没有结果），1 = 出错（stderr 一行原因，已翻译，跟随 `--lang`）。
- 输出格式（字段名固定，camelCase 不用，跟现有 `--json` 命令一致用 snake_case）：

```json
{
  "image": "/abs/path.jpg",
  "results": [
    {"cn_name": "鸡尾鹦鹉", "en_name": "Cockatiel", "scientific_name": "Nymphicus hollandicus",
     "confidence": 99.8, "ebird_code": "cockat", "class_id": 123,
     "pinyin": "jī wěi yīng wǔ", "rarity_tier": "common", "iucn": "LC", "china_protection": null}
  ],
  "bbox": [x0, y0, x1, y1],
  "image_size": [w, h],
  "gps": {"lat": -13.81, "lon": 131.84, "country_code": "AU", "subnational_code": "AU-NT"},
  "geo_filter": {"enabled": true, "tier": "subnational", "region_code": "AU-NT", "species_count": 451}
}
```

  - `results` 来自 `identify_bird(...)["results"]`，按置信度降序，最多 `--top` 个；字段取自现有结果字典与 #114/#115 已有的拼音 / 罕见度 / IUCN（`all_results` 那套）。拼音只在 `--lang zh_CN` 时给，否则 `null`；`china_protection` 只在中文界面给（与 4.x 一致：「国家一级 / 国家二级」），否则 `null`。没有的字段给 `null`，**不要省略键**。
  - `bbox` 是 YOLO 框在**原图坐标**里的位置（未检测到为 `null`）；`gps` / `geo_filter` 照 `identify_bird` 的 `gps_info` / `geo_info` 转换，没有时 `null`。
- 能力列表（`superpicky_cli.py:164`）加 `"identify-json"`；`tests/test_engine_no_qt.py` 加断言。
- 测试 `tests/test_cli_identify_json.py`：用 `img/_Z9W0960.jpg` 的**副本**跑源码版 `identify --json`，stdout 恰一行、能解析、`results[0].scientific_name == "Nymphicus hollandicus"`、`bbox` 四个数且在图内；`--no-yolo` 时 `bbox` 为 `null`；不存在的文件 → 退出码 1、stdout 为空。测试里要隔离用户设置（根目录 `conftest.py` 已有防线，确认生效）。
- **不改** `birdid/bird_identifier.py` 的识别逻辑。

### B.2 Rust（`app/src-tauri/src`）

- `superpicky_engine.rs` 新增 `identify(cfg, image: &Path, opts: &IdentifyOptions) -> Result<IdentifyResult, String>`：`engine_command(cfg)` + `identify <image> --json --top N`，按选项加 `--no-yolo` / `--no-gps` / `--no-ebird` / `--country CC` / `--region RR`；stdin 置空；取 stdout 最后一行解析。失败返回 stderr 最后一行。参数逐个 `.arg()`。
- `lib.rs`：`#[tauri::command] async fn superpicky_identify(image, options, config)`，`spawn_blocking`；注册进 `generate_handler!`。**不**占用选片互斥锁，但同一时间只允许一个识鸟请求（新请求到来时，上一次的结果丢弃即可，不必杀进程）。
- 剪贴板图片：用 `tauri-plugin-clipboard-manager` 的读图（查官方文档确认 Tauri 2 的 API 与权限配置，写进交付说明），写成 PNG 到应用缓存目录 `…/birdid-paste/<时间戳>.png`，返回路径。面板关闭或下一次粘贴时删除旧文件；应用启动时清空该目录。**不要**把图片经 IPC 传 base64（`app/CLAUDE.md` 规则）。
- 截图：`superpicky_screenshot()`——mac 运行 `screencapture -i -x <缓存目录>/<时间戳>.png`，用户取消（文件不存在）返回 `None`；Windows 运行 `explorer.exe ms-screenclip:` 后立即返回 `None`（前端提示「截好后按 Ctrl+V」）。其他平台返回错误。
- 识鸟结果里的图片显示：用现有 `preview://` 协议显示面板里的照片（RAW 也走内嵌预览），粘贴 / 截图的 PNG 同样经协议读（确认 `previews.rs` 能读缓存目录里的 PNG，不能的话加白名单而不是放开任意路径）。
- 单元测试：参数组装（各开关出现 / 不出现、国家地区成对）、stdout 混有非 JSON 行时只取最后一行、退出码 1 返回 stderr 行；用现有假引擎脚本写法。

### B.3 前端

- 新组件 `BirdIdPanel.tsx`：以**对话框**形式打开（沿用 `DialogShell`，宽一些，`max-w-3xl`），不做常驻侧栏（侧栏布局改动大，非目标）。
- 入口：
  1. 原生菜单新增「识鸟…」（`lib.rs` 菜单里加一项 `birdid`，快捷键 mac `⌘⇧I` / Windows `Ctrl+Shift+I`，先查与现有快捷键是否冲突；三语菜单文案照 `menuLabels` 的做法加）；
  2. 网格 / 单张右键菜单「识鸟…」：带当前照片打开。
- 面板内容：
  - 图片来源：拖入文件（Tauri 拖放事件，只认图片与 RAW 扩展名）、「选择照片…」、「粘贴」（按钮 + 面板内 ⌘V / Ctrl+V）、「截图」。
  - 左侧图片预览，有 `bbox` 时画框（坐标按 `image_size` 换算到显示尺寸；预览图方向与原图坐标不一致的情况——竖拍 RAW——要处理，参考现有 `stats/bbox.rs` 与 `FocusOverlay.tsx` 的方向换算，交付说明里写清楚用了哪个）。
  - 右侧候选列表：中文名 / 英文名（按界面语言主次）、学名、置信度条、中文界面显示拼音与国家保护等级、罕见度与 IUCN 标签；每行「复制」（复制主名称）和「查鸟名」（打开 C 部分的鸟名查询并定位到这个种）。
  - 过滤控件：一行「国家 / 地区」下拉（复用 `superpickyCountries` / `superpickyRegions`，默认「自动（按照片 GPS / 设置）」），开关「用照片 GPS」「按 eBird 名录过滤」「先找鸟（YOLO）」，默认值与引擎设置一致（读 `config get` 里对应字段；只在面板里临时改，**不写回设置**）。
  - 显示 `geo_filter` 说明一行，例如「按 北领地 名录过滤（451 种）」；`gps` 有值时显示坐标。
  - 识别中显示「识别中…」，按钮禁用；失败用 `ErrorBanner` 显示引擎那一行。
- 引擎没有 `identify-json` 能力时：菜单项和右键项禁用，悬停提示「当前选片引擎不支持，请更新」。
- 文案三语齐全（`birdid.*`）。

## C. 鸟名查询 / Bird-name lookup

### C.1 引擎：`species search` / `species info`（Python）

- 先把 `ui/birdname_search_widget.py` 里**与界面无关**的查询逻辑（搜索 SQL、拼音匹配、eBird 代码前缀、北美四字母代码、英文别名、罕见度分档、IUCN 格式化、自定义罕见指数、国家保护等级）抽到新模块 `core/species_lookup.py`（无 Qt），旧窗口改为调用它（旧窗口行为不变；抽完跑一遍旧窗口相关测试）。
- 新命令（`superpicky_cli.py`，子命令 `species`）：
  - `species search <query> --json [--limit 30]` → 一行 JSON：`{"query": "...", "results": [{"key": "...", "cn_name", "en_name", "scientific_name", "ebird_code", "pinyin", "match": "cn|en|sci|pinyin|ebird|4letter"}]}`。`key` 用学名（或现有库里的稳定 id，二选一，交付说明写明理由）。
  - `species info <key> --json` → 一行 JSON：名字、学名、科 / 目（库里有就给）、`rarity_tier`、`iucn`、`intro`（简介，按界面语言取，没有给 `null`）、`china_protection`（仅中文界面）、`pinyin`（仅中文界面）、`ebird_code`。
  - stdout 只有那一行 JSON，日志走 stderr；规则同 B.1。
- 能力列表加 `"species-search"`；测试 `tests/test_cli_species.py`：中文「鸡尾」、拼音「jiwei」、英文「cockat」、eBird 代码「cockat」、四字母「GWTE」（应得 Green-winged Teal，#140）、学名，各至少命中预期的种；`info` 字段齐全；中英文界面切换后拼音 / 保护等级的有无正确。

### C.2 Rust 与前端

- Rust：`superpicky_species_search(query, limit, config)`、`superpicky_species_info(key, config)`，照 B.2 的写法；不需要互斥。
- 前端 `BirdNameLookup.tsx`：对话框形式。顶部搜索框（300 ms 防抖，过期回答丢弃——照 `SuperPickyDialog` 里 plan 的 `stale` 写法），左侧结果列表，右侧详情（`species info`）。详情每个名字可点击复制。
- 入口：原生菜单「鸟名查询…」（mac `⌘⇧F` / Windows `Ctrl+Shift+F`，同样先查冲突）；B 部分候选行的「查鸟名」直接打开并定位。
- 现有统计页的 `searchSpeciesRef` / `species_ref.sqlite` **不改**（那是统计页自己的数据，本任务不动）。
- 引擎没有 `species-search` 能力时菜单项禁用并提示。

## D. 禁止事项 / Do not

- 不改识别、评星、选片逻辑；不改 `tools/cli_exports.py`、`core/process_plan.py` 除 A.1 外的判定。
- 识鸟面板不写任何照片和 report.db；不出现 `--write-exif`。
- 不在前端或 Rust 里重新实现罕见度 / 拼音 / 保护等级 / 名录过滤。
- 引擎命令参数逐个 `.arg()`，不拼字符串、不经 shell（搜索词、路径都是用户输入）。
- 不改 `app/engine.lock.json`（Claude 重建引擎后再改，否则 CI 打包校验失败）。
- 测试与手测只用副本；`/Volumes/990PRO4TB/...` 是原片，只读。
- 不用 `text-[Npx]`、数字图标尺寸、原始调色板颜色（`styleGuard.test.ts`）；不得放宽它。
- 测试不写死 Unix 路径（Windows 也跑 `cargo test`）。

## E. 测试 / Tests

### E.1 自动（全部必须绿）
- Python：`py_compile` 改动文件；`python3 -m pytest tests/test_engine_no_qt.py tests/test_cli_identify_json.py tests/test_cli_species.py` 加 plan 测试，以及抽取 `core/species_lookup.py` 后旧鸟名查询相关测试；最后跑一次**全量** `python3 -m pytest`（约 12 分钟，一次只跑一轮）。
- 前端：`pnpm test`、`pnpm build`（`app/` 里）。新增纯函数（bbox 换算、子文件夹加入的顺序与去重）要有 vitest。
- Rust：`cargo test`、`cargo clippy --all-targets -- -D warnings`。

### E.2 真机手测（源码版引擎，写进交付说明并附截图）
用调试版外壳 + 源码引擎（`SUPERPICKY_ENGINE=python3 SUPERPICKY_ENGINE_ARGS="<仓库>/main.py --cli"`，见 `app/docs/embedded-engine.md`）：
1. 上级目录只有子文件夹（**副本**，例如复制 `2026` 下三个子文件夹到一个新目录）→ 选片 → 提示下出现「把这 3 个子文件夹加入列表」→ 点击后列表 3 行、状态与照片数正确 → 跑完汇总正确。
2. 单目录对话框能一眼看到「添加文件夹…」和说明行。
3. 识鸟：拖入 JPG、拖入一张竖拍 RAW（框的位置对）、粘贴截图、mac 截图按钮、切换国家 / 关掉 eBird 过滤后结果变化；中文界面有拼音和保护等级，英文界面没有。
4. 鸟名查询：中文、拼音、英文、eBird 代码、四字母代码、学名各搜一次；从识鸟候选「查鸟名」跳转。
5. 换成内置引擎（旧引擎没有新能力）→ 两个菜单项禁用并提示。
6. 英文界面再走一遍 3、4。
7. Windows 有条件就测 Ctrl+V 粘贴与截图工具入口；没条件在交付说明里写明「未测 Windows」。

## F. 交付 / Delivery

- 分小提交：A.1 引擎 plan → A.2/A.3 前端 → A.4 → B.1 引擎 → B.2 Rust → B.3 前端 → C.1 引擎（先抽 `core/species_lookup.py` 单独一个提交）→ C.2 → 文案。
- 交付说明 `app/docs/DELIVERY-<日期>-birdid-panel.md`：改动文件与行号、新增引擎命令与输出样例、新增文案 key、测试结果（贴命令输出尾部）、手测截图、与本文的任何偏离及原因、需要 Claude 做的事（重建引擎、lock 加 `identify-json` / `species-search`、打包 CI）。
- 审核按本文 A–E 逐条对照。
