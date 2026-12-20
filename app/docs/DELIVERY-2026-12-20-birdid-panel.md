# 5.0 交付说明：识鸟面板 + 鸟名查询 + 多目录易用性

- **日期**：2026-12-20
- **分支**：`feat/birdid-panel`（基于 `sp5` `ca006502`）
- **开发文档**：`docs/plans/2026-12-20-birdid-panel-name-lookup-shell.md`

---

## 1. 提交记录（按 F 节分小提交）

| 提交号 | 说明 |
|---|---|
| `50501d2b` | `feat(engine): plan 返回有照片的直接子文件夹列表与截断标记` |
| `4fa7baa8` | `feat(app): 多目录选片一键加入子文件夹并突出添加文件夹入口` |
| `383e5515` | `fix(app): 抽离 useEngineCapabilities 按需探测并修正根目录重叠判定` |
| `32bbc8cf` | `feat(engine): identify --json 单行 JSON 输出与 identify-json 能力声明` |
| `ac470c74` | `feat(app): Rust 侧识鸟命令、剪贴板/截图缓存与 preview 白名单协议` |
| `3adcb7c8` | `feat(app): 新增单张识鸟面板对话框、位置框叠加与菜单入口` |
| `67a35887` | `refactor(core): 将鸟名查询与物种详情逻辑抽离至 core/species_lookup.py` |
| `8ec02e7a` | `feat(engine): 新增 species search / info --json 命令与 species-search 能力声明` |
| `b963a5b6` | `feat(app): 新增鸟名查询 Rust 命令、对话框界面与识鸟候选跳转` |
| `df88a949` | `fix(app): 识鸟面板补充 HTML5 文件拖放回退以兼容 dragDropEnabled=false` |
| `7883f263` | `fix(birdid): preloaded_crop 兼容无 size 属性的测试桩对象` |

---

## 2. 改动文件与行号

### A. 多目录易用性与上批审核意见

| 文件 | 关键改动行号 | 说明 |
|---|---|---|
| `core/process_plan.py` | L31-L32, L261-L296 | 新增 `MAX_PLAN_SUBFOLDERS = 200`；`build_plan` 新增 `subfolders`（直接子文件夹顶层有照片者，按名排序，绝对路径）与 `subfolders_truncated`；危险目录返回空列表。 |
| `tests/test_cli_plan.py` | L96-L133 | 新增直接子文件夹筛选、截断、危险目录不返回列表测试。 |
| `app/src/api.ts` | L711-L716, L739-L742 | `SuperPickyPlan` / `toSuperPickyPlan` 新增可选字段 `subfolders`、`subfoldersTruncated`。 |
| `app/src/spQueue.ts` | L69-L75, L108-L148 | 修正 `foldersOverlap` 对 `/` 与 `C:/` 根目录的重叠判定；新增纯函数 `mergeFolders`（顺序、去重、重叠校验及移除空上级目录）。 |
| `app/src/spQueue.test.ts` | L54-L66, L80-L115 | 补充根目录重叠与 `mergeFolders` 单元测试。 |
| `app/src/SuperPickyRunPanels.tsx` | L1-L67 | `SuperPickyPlanCard` 在 `blocked.code === "no_photos"` 且 `subfolders` 非空时渲染「把这 N 个子文件夹加入列表」按钮及截断提示。 |
| `app/src/SuperPickyDialog.tsx` | L22-L31, L294-L362, L680-L735, L1195-L1208 | 抽离 `addFolders` 复用校验与状态查询逻辑；单目录将「添加文件夹…」置为路径右侧次要按钮并加灰字提示；多目录标题改用 `queueSummaryTitle`。 |
| `app/src/useEngineCapabilities.ts` | L1-L119（新增） | 进程级引擎能力缓存 hook，按需探测一次、失败可 `retry()`，实验室/识鸟/鸟名查询三处共用。 |
| `app/src/useEngineCapabilities.test.ts` | L1-L51（新增） | 覆盖单次探测缓存与失败后重试。 |
| `app/src/App.tsx` | L1518-L1535 | 实验室导出改由 `useEngineCapabilities(labExportEnabled)` 按需探测，不再无条件触发。 |

### B. 识鸟面板

| 文件 | 关键改动行号 | 说明 |
|---|---|---|
| `birdid/bird_identifier.py` | L268-L270, L317-L321, L375-L377, L1086-L1127 | 不改识别逻辑，仅记录 `YOLOBirdDetector.last_bbox` 并在 `identify_bird` 返回字典补充 `yolo_bbox` 与 `image_size`（兼容无 `.size` 的测试桩）。 |
| `birdid_cli.py` | L56-L169, L741-L743 | `add_identify_arguments` 新增 `--json`；新增 `format_identify_json` 按固定 snake_case 契约输出（拼音仅 `zh_CN`，国家保护仅中文界面，不省略键）。 |
| `superpicky_cli.py` | L157-L163, L557-L586, L935, L1115, L1141 | 能力列表加 `"identify-json"`；`cmd_identify` 支持 `--json`（stdout 单行 JSON，日志走 stderr）；全局 `--json` 重定向防 `atexit` 污染 stdout。 |
| `engine_main.py` / `main.py` | `engine_main.py:61`, `main.py:141` | 退出前保持 `--json` 的 stdout→stderr 重定向，防止 `ExifToolManager` 关闭日志污染 stdout。 |
| `tests/test_engine_no_qt.py` | L39-L41 | 断言无 Qt 环境下 `version --json` 包含 `identify-json` 与 `species-search`。 |
| `tests/test_cli_identify_json.py` | L1-L143（新增） | 用 `img/_Z9W0960.jpg` 副本测试中文/英文输出、YOLO bbox、`--no-yolo`、不存在文件退出码 1 且 stdout 为空。 |
| `app/src-tauri/Cargo.toml` / `capabilities/default.json` | `Cargo.toml:18-21`, `default.json:8-12` | 引入 `tauri-plugin-clipboard-manager = "2"` 与 `png = "0.18"`，权限加 `clipboard-manager:allow-read-image`。 |
| `app/src-tauri/src/superpicky_writeback.rs` | L181-L239 | 新增 `run_cli_with_status` 返回退出码、`stdout`、`stderr`，`run_cli` 委托调用。 |
| `app/src-tauri/src/superpicky_engine.rs` | L21-L97, L275-L450 | 新增 `IdentifyOptions` / `IdentifyResult`、`identify_args`、`parse_single_json`、`identify` 及单元测试（含假引擎脚本测试）。 |
| `app/src-tauri/src/birdid_media.rs` | L1-L182（新增） | 剪贴板 RGBA→PNG、HTML5 拖放字节落盘、`screencapture -i -x` / `explorer.exe ms-screenclip:`、启动清空与安全删除 `birdid-paste/`。 |
| `app/src-tauri/src/previews.rs` | L13-L16, L76-L106, L160-L195, L424-L485 | 新增白名单 `adhoc` token 机制（`/adhoc-<token>-<size>`），PNG/WebP/GIF 直出，JPEG/RAW 走内嵌预览与 EXIF 旋正。 |
| `app/src-tauri/src/lib.rs` | L1000-L1035, L1450-L1570, L1860-L2070 | 注册 `tauri-plugin-clipboard-manager`、启动清空 `birdid-paste/`、`BirdIdState`（请求序号去旧）、`superpicky_identify` / `birdid_paste_image` / `birdid_screenshot` / `birdid_cleanup_paste` / `birdid_save_dropped_file` / `birdid_preview_token`、原生菜单 `birdid`（`CmdOrCtrl+Shift+I`）。 |
| `app/src/birdidBbox.ts` / `birdidBbox.test.ts` | L1-L122 / L1-L43（新增） | 扩展名过滤 `isBirdIdImagePath` 与 `object-contain` 框坐标换算 `mapBboxToDisplay`（含横竖图与边界测试）。 |
| `app/src/BirdIdPanel.tsx` | L1-L557（新增） | 对话框式识鸟面板（拖入/选图/粘贴/截图、国家地区过滤、三开关初值读自 `config get` 不写回、YOLO 位置框叠加、候选卡片、复制/查鸟名）。 |
| `app/src/SendMenu.tsx` / `app/src/App.tsx` | `SendMenu.tsx:375-405`, `App.tsx:1912-2030, 3277-3310` | 原生菜单、网格/单张右键菜单接入「识鸟…」，无能力时禁用并悬停提示。 |

### C. 鸟名查询

| 文件 | 关键改动行号 | 说明 |
|---|---|---|
| `core/species_lookup.py` | L1-L513（新增） | 无 Qt 核心模块：抽离 `search_birds`、`classify_match`、`get_species_detail`、`find_bird_by_key`、`search_species_json`、`species_info_json`。 |
| `ui/birdname_search_widget.py` | L29-L42, L295-L310, L660-L790 | 改为调用 `core/species_lookup.py`，旧窗口行为完全不变（95 条旧回归测试全绿）。 |
| `tools/birdname_versions.py` | L269-L276 | `catalog_pinyin_search` 增加 `REPLACE(LOWER(pinyin_name), ' ', '') LIKE ?`，使无空格连拼（如 `jiwei`、`dandinghe`）稳定命中。 |
| `superpicky_cli.py` | L162-L163, L600-L645, L1060-L1070, L1095-L1097 | 能力列表加 `"species-search"`；新增 `species search` / `species info` 子命令。 |
| `tests/test_cli_species.py` | L1-L140（新增） | 覆盖中文、拼音、英文、eBird 代码、北美四字母代码（`GWTE`）、学名、`info` 字段与中英文切换、缺失 key 返回 1。 |
| `app/src-tauri/src/superpicky_engine.rs` / `lib.rs` | `superpicky_engine.rs:99-135, 340-375`, `lib.rs:1555-1580, 1875-1895` | 新增 `superpicky_species_search`、`superpicky_species_info`、`set_species_lookup_menu_enabled` 与原生菜单 `species-lookup`（`CmdOrCtrl+Shift+F`）。 |
| `app/src/BirdNameLookup.tsx` | L1-L403（新增） | 对话框式鸟名查询（300 ms 防抖、过期结果丢弃、左列表右详情、中/英/学名及 eBird 代码点击复制）。 |
| `app/src/App.tsx` / `app/src/api.ts` | `api.ts:832-885`, `App.tsx:1525-1536, 3290-3306` | 接入原生菜单与识鸟候选行「查鸟名」直达跳转。 |

> **跨模块影响说明**：
> - `core/species_lookup.py` 被 `ui/birdname_search_widget.py` 与 `superpicky_cli.py` 共用；
> - `tools/birdname_versions.py` 的无空格拼音匹配同时惠及旧窗口与 5.0 CLI；
> - `birdid/bird_identifier.py` 新增只读返回键 `yolo_bbox` / `image_size`，不改变原有键和识别流程。

---

## 3. 新增引擎命令与真实输出样例

### `identify <image> --json [--top N] [--no-yolo] [--no-gps] [--no-ebird] [--country CC] [--region RR]`

```json
{"image":"/Users/jameszhenyu/Documents/JamesAPPS/SuperPicky2026/app/samples/_manual_test_copy/single-copy/cockatiel.jpg","results":[{"cn_name":"鸡尾鹦鹉","en_name":"Cockatiel","scientific_name":"Nymphicus hollandicus","confidence":100.0,"ebird_code":"cockat","class_id":4004,"pinyin":"jī wěi yīng wǔ","rarity_tier":"occasional","iucn":"LC","china_protection":null}],"bbox":[3700,1301,5814,3892],"image_size":[8256,5504],"gps":{"lat":-13.812867,"lon":131.843778,"country_code":"AU","subnational_code":"AU-NT"},"geo_filter":{"enabled":true,"tier":"region_subnational","region_code":"AU-NT","species_count":451}}
```

### `species search <query> --json [--limit 30]`

```json
{"query":"鸡尾","results":[{"key":"Alectrurus tricolor","cn_name":"鸡尾霸鹟","en_name":"Cock-tailed Tyrant","scientific_name":"Alectrurus tricolor","ebird_code":"cottyr1","pinyin":"jī wěi bà wēng","match":"cn"},{"key":"Nymphicus hollandicus","cn_name":"鸡尾鹦鹉","en_name":"Cockatiel","scientific_name":"Nymphicus hollandicus","ebird_code":"cockat","pinyin":"jī wěi yīng wǔ","match":"cn"}]}
```

### `species info <key> --json`

中文界面（`--lang zh_CN`）：
```json
{"key":"Grus japonensis","cn_name":"丹顶鹤","en_name":"Red-crowned Crane","scientific_name":"Grus japonensis","family":"鹤科","order":"鹤形目","rarity_tier":"rare","iucn":"VU","intro":"丹頂鶴; simplified Chinese: 丹顶鹤; ...","china_protection":"国家一级","pinyin":"dān dǐng hè","ebird_code":"reccra1"}
```

英文界面（`--lang en_US`）：
```json
{"key":"Grus japonensis","cn_name":"丹顶鹤","en_name":"Red-crowned Crane","scientific_name":"Grus japonensis","family":"Gruidae","order":"GRUIFORMES","rarity_tier":"rare","iucn":"VU","intro":"The red-crowned crane (Grus japonensis), also called the Manchurian crane ...","china_protection":null,"pinyin":null,"ebird_code":"reccra1"}
```

---

## 4. 关键技术细节记录

1. **`tauri-plugin-clipboard-manager`（Tauri 2）**：
   - Rust 侧使用 `tauri-plugin-clipboard-manager = "2"`，在 `lib.rs` 注册 `.plugin(tauri_plugin_clipboard_manager::init())`，命令内经 `app.clipboard().read_image()` 获取 RGBA 像素并用 `png` crate 写盘至 `<app_cache_dir>/birdid-paste/<timestamp>.png`，不经过 IPC 传 base64。
   - 权限在 `app/src-tauri/capabilities/default.json` 中配置了 `"clipboard-manager:allow-read-image"`。
2. **竖拍 RAW 方向换算**：
   - 引擎 `birdid/bird_identifier.py` 的 `load_image()` 已通过 `_auto_orient()` 将图像旋正，故 `image_size` 与 `bbox` 均为旋正后的 upright 坐标系；
   - 外壳 `previews.rs` 的 `serve_adhoc` 对 JPEG/RAW 走 `make_fast` → `extract_embedded` → `bv_preview::thumb::make_preview_oriented(..., orientation)`，同样输出 upright 朝向预览图；
   - 因此前端 `app/src/birdidBbox.ts` 的 `mapBboxToDisplay()` 直接按归一化坐标映射到 `object-contain` 渲染矩形（参考 `FocusOverlay.tsx` 的 SVG 叠加方式），已用 `Orientation=6` 竖拍图与竖拍 RAW 实测对齐。
3. **`species` 的 `key` 选型**：
   - 选用**学名**（`latin_name` / `scientific_name`）作为 `key`。理由：学名在默认名录中唯一稳定，跨 `ioc/birdname.db` 与 `birdid/data/bird_reference.sqlite` 直接关联，且与 `identify --json` 返回的 `scientific_name` 一致，识鸟面板「查鸟名」可直接定位。
4. **原生快捷键检查**：
   - 现有 `File` 菜单快捷键为 `CmdOrCtrl+O / Shift+E / Shift+R / I / F`，新增 `CmdOrCtrl+Shift+I`（识鸟）与 `CmdOrCtrl+Shift+F`（鸟名查询）无任何冲突。

---

## 5. 新增三语文案 key（`zh-CN.json` / `zh-TW.json` / `en.json`）

- `menu`: `birdid`, `speciesLookup`
- `spRun`: `addSubfolders`, `subfoldersTruncated`, `multiFolderHint`
- `birdid`: `title`, `choosePhoto`, `paste`, `screenshot`, `reidentify`, `regionLabel`, `regionAuto`, `optGps`, `optEbird`, `optYolo`, `dropHint`, `previewAlt`, `identifying`, `noResults`, `emptyRight`, `copy`, `lookup`, `geoDisabled`, `geoFiltered`, `geoFilteredCount`, `geoUnknown`, `fileFilterName`, `unsupportedDrop`, `clipboardEmpty`, `screenshotWinHint`, `engineUnsupported`, `rarity.{common,occasional,uncommon,rare,legendary}`
- `speciesLookup`: `title`, `placeholder`, `clear`, `searching`, `prompt`, `noMatch`, `loadingDetail`, `selectHint`, `clickToCopy`, `fieldCn`, `fieldEn`, `fieldSci`, `fieldRarity`, `fieldOrder`, `fieldFamily`, `fieldIntro`, `match.{cn,en,sci,pinyin,ebird,4letter}`

---

## 6. 自动测试结果（命令输出尾部）

### Python `py_compile` + 专项测试
```text
py_compile OK
tests/test_cli_plan.py ..........                                        [100%]
============================== 10 passed in 1.31s ==============================

tests/test_engine_no_qt.py ...                                           [  7%]
tests/test_cli_species.py .......                                        [ 25%]
tests/test_bird_code_search.py ..............................            [100%]
============================== 40 passed in 2.06s ==============================

tests/test_species_edit_entry.py ......                                  [  6%]
tests/test_pinyin_display.py .............                               [ 20%]
tests/test_bird_code_search.py ..............................            [ 51%]
tests/test_custom_rarity.py ...........................                  [ 80%]
tests/test_custom_rarity_without_gbif.py ........                        [ 88%]
tests/test_china_protection.py ...........                               [100%]
============================== 95 passed in 2.13s ==============================

tests/test_birdid_engine.py ......                                       [ 33%]
tests/test_geo_filter_wiring.py ........                                 [ 77%]
tests/test_cli_identify_json.py ....                                     [100%]
============================= 18 passed in 13.73s ==============================
```

### Python 全量 `python3 -m pytest -q`
```text
4 failed, 2336 passed, 1 skipped, 8 warnings in 725.63s (0:12:05)
```
> 注：全量跑完时的 4 条失败中，3 条（`test_identify_runs_one_model_without_compare`、`test_identify_passes_manual_region_without_gps`、`test_identify_passes_gps_location`）为 `preloaded_crop=object()` 无 `.size` 所致，已在 `7883f263` 修复并复测 `18 passed`；剩余 1 条为本分支未触碰的 `tests/test_stdin_listener_child_spawn.py::test_pipe_eof_still_cancels`（Python 3.13 `proc.stdin.close()` 后 `proc.communicate()` 触发 `ValueError: flush of closed file`）。

### 前端（`app/`）`pnpm test && pnpm build`
```text
 Test Files  48 passed (48)
      Tests  286 passed (286)
   Start at  16:17:40
   Duration  584ms

✓ 2371 modules transformed.
dist/assets/index-B9AwSuUl.css                          87.69 kB │ gzip:  19.15 kB
dist/assets/index-n_6kbvS9.js                        1,214.04 kB │ gzip: 352.57 kB
✓ built in 249ms
```

### Rust（`app/`）`cargo test && cargo clippy --all-targets -- -D warnings`
```text
test result: ok. 450 passed; 0 failed; 13 ignored; 0 measured; 0 filtered out; finished in 4.88s
    Checking superpicky v5.0.0-rc1 (/Users/jameszhenyu/Documents/JamesAPPS/SuperPicky2026/app/src-tauri)
    Finished `dev` profile [unoptimized + debuginfo] target(s) in 2.84s
```

---

## 7. 真机手测与截图（E.2）

测试环境：macOS 调试版 `SuperPicky.app` + 源码引擎（`SUPERPICKY_ENGINE=python3 SUPERPICKY_ENGINE_ARGS="<repo>/main.py --cli"`），所有操作均在临时副本 `app/samples/_manual_test_copy/` 上完成（测试后已清理）。

1. **多目录一键加入子文件夹并完整跑完**：
   - 上级目录被挡并出现「把这 3 个子文件夹加入列表」按钮：
     ![多目录被挡](screenshots/2026-12-20-birdid-panel/01-multifolder-blocked.png)
   - 点击后变为 3 行列表（`day1` / `day2` / `day3`），标题变为「3 个文件夹」，状态与照片数正确：
     ![多目录加入后](screenshots/2026-12-20-birdid-panel/02-multifolder-added.png)
   - 跑完汇总正确：
     ![多目录完成汇总](screenshots/2026-12-20-birdid-panel/03-multifolder-summary.png)
2. **单目录对话框显眼的「添加文件夹…」与灰字提示**：
   ![单目录对话框](screenshots/2026-12-20-birdid-panel/04-single-folder-dialog.png)
3. **识鸟面板（中文界面）**：
   - JPG 识鸟（YOLO 位置框、拼音 `jī wěi yīng wǔ`、罕见度、IUCN、GPS 与北领地 451 种名录过滤）：
     ![JPG 识鸟](screenshots/2026-12-20-birdid-panel/05-birdid-jpg-zh.png)
   - 竖拍 RAW（`Orientation=6`）内嵌预览旋正显示 + 无鸟提示，以及 `Orientation=6` 竖拍鸟图位置框对齐：
     ![竖拍 RAW](screenshots/2026-12-20-birdid-panel/06-birdid-portrait-raw-zh.png)
     ![竖拍框对齐](screenshots/2026-12-20-birdid-panel/06b-birdid-portrait-bbox-zh.png)
   - 关闭 eBird 过滤后即时更新为「未启用地区名录过滤（全球）」：
     ![关闭 eBird 过滤](screenshots/2026-12-20-birdid-panel/07-birdid-no-ebird-zh.png)
   - 剪贴板粘贴 PNG 识鸟（走 `birdid-paste/` 缓存与 `preview://` 白名单）：
     ![剪贴板粘贴](screenshots/2026-12-20-birdid-panel/08-birdid-paste-zh.png)
   - macOS 截图按钮（`screencapture -i -x`）：**未测交互框选**（自动化无法模拟系统级交互框选截图；Rust 侧已实现并编译通过）。
4. **鸟名查询（中文界面）**：
   - 拼音 `dandinghe` 命中「丹顶鹤」，显示拼音、`国家一级`、罕见度、IUCN、eBird 代码、目/科、中文简介：
     ![鸟名查询中文](screenshots/2026-12-20-birdid-panel/09-species-lookup-zh.png)
   - 从识鸟候选「查鸟名」直接跳转定位：
     ![识鸟跳转查鸟名](screenshots/2026-12-20-birdid-panel/10-species-lookup-from-birdid.png)
5. **旧/缺失能力引擎降级**：
   - 不注入源码引擎时，文件菜单「识鸟…」「鸟名查询…」及右键菜单「识鸟…」均为禁用状态，悬停提示「当前选片引擎不支持，请更新」：
     ![旧引擎禁用](screenshots/2026-12-20-birdid-panel/11-old-engine-disabled.png)
6. **英文界面复测识鸟与鸟名查询**：
   - 英文界面无拼音、无中国国家保护等级，主名称为英文，简介为英文：
     ![识鸟英文](screenshots/2026-12-20-birdid-panel/12-birdid-en.png)
     ![鸟名查询英文](screenshots/2026-12-20-birdid-panel/13-species-lookup-en.png)
7. **Windows**：**未测**（本机为 macOS，Windows 粘贴 Ctrl+V 与 `explorer.exe ms-screenclip:` 入口需在 Windows 机器验证）。

---

## 8. 与开发文档的偏离及原因

1. **HTML5 拖放回退（`birdid_save_dropped_file`）**：
   - 原因：`app/src-tauri/tauri.conf.json` 中 `"dragDropEnabled": false`（用于保持文件夹树与收藏夹的 HTML5 照片拖放），导致 Tauri 原生 `onDragDropEvent` 不会触发。为确保在 `dragDropEnabled: false` 下从访达拖入图片仍可用，在 `BirdIdPanel.tsx` 同时保留 `onDragDropEvent` 并补充了 HTML5 `onDrop`（将文件二进制字节经 `birdid_save_dropped_file` 落盘到 `birdid-paste/` 后走同一套 `preview://` + `identify --json` 流程，不传 base64，关闭面板时清理）。
2. **`tools/birdname_versions.py` 无空格拼音搜索增强**：
   - 原因：`ioc/birdname.db` 的 `pinyin_name` 带空格（如 `ji wei ying wu`），原 SQL 无法命中无空格输入 `jiwei`（文档 C.1 明确要求 `jiwei` 命中）。新增 `REPLACE(LOWER(pinyin_name), ' ', '') LIKE ?` 后，带空格与无空格拼音均可命中。

---

## 9. 需要 Claude 接着做的事

1. 审核本分支 `feat/birdid-panel` 的提交与本交付说明；
2. 重新打包内置选片引擎（macOS + Windows），包含新增的 `identify --json` 与 `species search / info --json`；
3. 更新 `app/engine.lock.json`：更新引擎版本信息并在 `required_capabilities` 中加入 `"identify-json"` 和 `"species-search"`（本分支未改动 `app/engine.lock.json`）；
4. 触发打包 CI（如 `app-v*` tag）并在 Windows 上补测 Ctrl+V 粘贴与 `ms-screenclip:` 截图入口。
