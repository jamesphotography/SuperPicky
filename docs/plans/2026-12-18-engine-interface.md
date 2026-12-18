# 整合第 3 步：引擎接口（请求 / 返回格式）

> 2026-12-18。承接 `2026-12-17-integration-step3-feature-inventory.md` 末尾「第 3 步开始前要先定的引擎接口」六项。
> 目的：第 3 步先用「一次一启动」的命令行跑通，第 2 步换成常驻进程时，**请求和返回一个字段都不改**，Birdsville 只换传输方式。
> 现状按 2026-12-18 sp5 `c1dae1ed` 和 Birdsville main `f965fc5` 的代码核对。标「待拍板」的是要你定的。

## 0. 现状（不改的部分）

- 入口：`SuperPicky --cli <命令>`（源码模式 `python3 main.py --cli <命令>`）。Birdsville 已在用：`version --json`、`process --jsonl`、写回五命令（`set-rating` / `set-species` / `merge-species` / `reidentify` / `forget-missing`）。
- 事件协议（`tools/jsonl_events.py`，`JSONL_API_VERSION = 1`）：stdout 每行一个 UTF-8 JSON 事件，人看的文字全走 stderr；事件有 `start` / `progress` / `result` / `candidates` / `warning` / `error` / `done`，`done` 每次必发且只发一次，`status` 为 `ok` / `partial` / `paused` / `failed`。取消：Birdsville 往 stdin 写取消指令，管道断开也算取消。
- Birdsville 侧（`superpicky_run.rs`）：**不认识的事件直接忽略**（`parse_event` 返回 None，有测试），**单行上限 64 KiB**（`MAX_LINE_BYTES`）。
- 能力探测：`version --json` 返回 `{"version","api","capabilities":[...]}`，Birdsville 看 `capabilities` 决定显示哪些功能。

## 1. 总原则

1. **所有新命令都用同一套 `--jsonl` 事件协议**，不另起一种格式。查询类命令（读设置、识鸟、搜鸟名、体检）= 一条或几条结果事件 + 一条 `done`。
2. **只加不改**：已有事件、字段、命令一个不删不改名；新内容靠新事件、新字段、新命令。`api` 保持 1，每个新功能加一个能力名进 `capabilities`；Birdsville 遇到旧引擎缺这个能力，就隐藏对应入口并提示升级（写回命令已经这么做）。
3. **单行 ≤ 64 KiB**：大块数据拆成多条事件（例如设置按小节一条一条发），不靠调大 Birdsville 的上限。
4. **文字由引擎翻译好再给**：界面上要显示的标签、说明、错误信息由引擎按 `--lang` 翻好放进 JSON，Birdsville 不再另存一份翻译（否则三语要两边维护）。**数据字段不翻译**（`cn_name` / `en_name` / 学名 / 代码原样给）。
5. **引擎是唯一做规则的地方**：取值范围的限制、联动（改阈值 → 档位变成「自定义」）、配额之和 ≤ 95 这类规则只在 Python 里实现；Birdsville 只显示引擎给的范围，提交后以引擎返回的值为准。
6. **错误**：沿用 `error` 事件，新增可选的 `code` 字段（英文短标识，如 `unknown_key`、`file_missing`），供 Birdsville 按情况处理；`message` 是翻译好的文字。错误信息要写出是哪个模块出的错（`YOLO` / `BirdID` / `ExifTool` / `Config` 等，CLAUDE.md 规定）。
7. **退出码**：0 成功，1 失败，130 暂停（已有）。Birdsville 以 `done.status` 为准，退出码只作兜底。

## 2. 第 2 步常驻模式的外壳（现在就定，第 3 步不实现）

为了保证「换传输不改格式」，常驻模式**直接复用命令行参数**，不另设计方法名：

- 启动：`SuperPicky --cli serve`（只走 stdin / stdout，不开端口）。
- 请求（Birdsville → stdin，一行一个）：`{"id":"17","argv":["identify","/tmp/a.png","--top","5"]}`，`argv` 就是第 3 步要传的命令行参数（不含 `--cli`、`--jsonl`，常驻模式默认就是 jsonl）。
- 返回：这条命令原本会输出的每条事件原样加上 `"id":"17"`。
- 取消：`{"id":"17","cancel":true}`。
- 同一时间可以有多个请求在跑（例如选片进行中搜鸟名），各自按 `id` 区分；选片和识鸟共用模型时怎么排队，第 2 步再设计。

所以第 3 步 Birdsville 写的「解析某命令的事件」那部分代码，第 2 步原样复用，只换成按 `id` 分发。

## 3. 语言参数（清单第 6 项）

- 新增**全局**参数 `--lang`，放在子命令前：`SuperPicky --cli --lang zh-TW config get --jsonl`。
- 接受 Birdsville 的写法 `en` / `zh-CN` / `zh-TW`，也接受 SuperPicky 的 `en_US` / `zh_CN` / `zh_TW`，引擎内部统一成后者。
- 只影响这一次输出的文字（标签、说明、错误、日志、`display_name`），**不写入** `advanced_config.language`（那是旧 Qt 界面的选项）。
- 不传时沿用现在的顺序：设置里的语言 → 系统语言（`tools/i18n.py` 的 `apply_saved_language`）。
- 能力名：`lang`。

## 4. 设置（清单第 1 项）

### 4.1 `config get`

`SuperPicky --cli --lang zh-CN config get --jsonl`

每个小节发一条 `settings_section` 事件，最后发 `done`：

```json
{"event":"settings_section","schema":1,"page":"common","id":"rating","title":"评星","order":2,
 "fields":[
  {"key":"skill_level","type":"enum","value":"intermediate","default":"intermediate",
   "label":"摄影水平","help":"……",
   "choices":[{"value":"beginner","label":"新手"},{"value":"intermediate","label":"进阶"},
              {"value":"master","label":"高手"},{"value":"custom","label":"自定义"}]},
  {"key":"custom_sharpness","type":"int","value":380,"default":380,"min":100,"max":600,"step":10,
   "label":"锐度阈值","unit":"","visible_when":{"key":"skill_level","equals":"custom"}},
  {"key":"custom_quota3","type":"int","value":20,"default":20,"min":5,"max":50,"step":1,
   "label":"3★ 配额","unit":"%","constraint":"quota_sum_le_95"}
 ]}
{"event":"done","status":"ok","summary":{"sections":12,"fields":58}}
```

- `page`：`common` / `advanced` / `labs`，与现在的设置中心一致（关于页由 Birdsville 自己做）。`order` 决定小节顺序；高级页的折叠块用 `group` 字段（`rating` 默认展开，其余默认折叠），与 CLAUDE.md 设置中心约定一致。
- `type`：`bool` / `int` / `float` / `enum` / `string` / `string_list` / `country_region`（识鸟国家+省州一对，见 4.4）。Birdsville 只认这七种，**认不出的类型整个字段不显示**，旧 Birdsville 遇到新引擎也不会坏。
- `visible_when` / `enabled_when`：只支持「某字段等于某值」这一种条件，够用且 Birdsville 好实现。
- `constraint`：跨字段的规则名，只用于 Birdsville 显示提示；真正的检查在 `config set` 里。

### 4.2 `config set`

`SuperPicky --cli config set --jsonl custom_sharpness=420 flight_check=true`

- 值按字段类型解析（`true/false`、数字、字符串；`string_list` 用 JSON 数组）。参数由 Rust 的 `Command` 直接传，不经过 shell，引号不用转义。
- **全部生效或全部不生效**：任一键不认识、类型不对，或不在 `config get` 列出的字段里（窗口位置、初始化状态等内部字段不许外部改），就发 `error`（`code: unknown_key` / `bad_value`）+ `done failed`，什么都不写。
- 执行：**先从磁盘重新读一遍配置**，按顺序调用现有 setter（数值限制仍在 setter 里），再跑联动规则，最后**写一次盘**（先写临时文件再替换）。
- 返回一条 `settings_changed`，列出**所有实际改了的字段**（包括联动改的和被限制修正的），Birdsville 用它更新界面：

```json
{"event":"settings_changed","changed":{"custom_sharpness":420,"skill_level":"custom"},
 "clamped":[],"linked":["skill_level"]}
```

- 联动规则（照搬现有行为，集中放进一个函数）：手动改锐度 / 美学阈值 → `skill_level="custom"`，并同步 `custom_sharpness` / `custom_aesthetics`；选某个档位 → 阈值跟着档位走（`core.skill_presets`）；3★+2★ 配额之和 ≤ 95。
- 选片进行中改设置：正在跑的这一批不受影响（`process` 在开始时读一次配置），下一批才生效。Birdsville 在选片进行中改设置时提示一句。

### 4.3 `config restore-defaults`

`SuperPicky --cli config restore-defaults --jsonl` → 调 `AdvancedConfig.restore_defaults()`（先备份，`PRESERVE_ON_RESET` 里的字段保留）→ 发 `{"event":"result","ok":true,"backup":"/…/advanced_config.json.bak-20261218-101500"}`，接着把全部小节重新发一遍（同 `config get`），最后 `done`。Birdsville 用新发来的小节重画设置页。

### 4.4 识鸟国家 / 省州字段

现在配置里同时存代码（`birdid_country_code` / `birdid_region_code`）和**保存当时界面语言的显示名**（`birdid_selected_country` / `birdid_selected_region`，例如中文「整个国家」）。显示名跟着保存时的语言走，换语言就对不上，主窗口里已经为此绕过一次（`_build_start_confirm_message` 的注释）。

- 对外只暴露一个 `country_region` 字段：`{"country":"CA","region":"CA-ON"}`，`null` 表示自动（按 GPS）。显示文字由 `regions` 命令现查（第 6 节）。
- `config set birdid_location='{"country":"CA","region":"CA-ON"}'` 内部调 `set_birdid_region`，旧的显示名字段照写，旧 Qt 界面不受影响。

### 4.5 实现位置

- 新模块 `core/settings_schema.py`（不依赖 Qt）：一张表列出每个对外字段的小节、类型、范围、步长、选项、翻译键、显示条件。
- **范围只写一处**：setter 的限制改为读这张表里的常量；测试逐个字段检查 setter(min−1)→min、setter(max+1)→max，并检查表里每个字段都有 setter、`DEFAULT_CONFIG` 里有这个键。这样以后不会再出现「锐度 100–600 / 美学 0–7」那种两边对不上的问题（CLAUDE.md 设置中心约定）。
- 标签直接复用 `locales/` 里设置中心现有的翻译键，不新写翻译。
- 不对外的字段（都不进表）：初始化与运行库状态、更新检查、窗口位置、最近目录、`browser_*`、`external_apps`、`close_action`、`delete_confirm`、遥测以外的一次性标记。

### 4.6 过渡期的已知问题

整合完成前旧 Qt 界面还在。它在**关闭设置中心时会把整份配置写回磁盘**，如果用户同时开着旧界面和 Birdsville，Birdsville 刚改的设置可能被覆盖。第 1 步删掉 Qt 后这个问题自然消失，过渡期不专门处理，只在发版说明里写一句。

能力名：`config`。

## 5. 识鸟（清单第 2 项）

### 5.1 决定修改（待拍板）

清单 C、E 两节原定「第 3 步识鸟面板先用已常驻的 5156 识鸟服务」。核对代码后发现**这条路走不通**：

- 打包版里识鸟服务是旧 Qt 主窗口进程里的一个线程（`server_manager.start_server_thread`），只有在 SuperPicky 窗口开着时才在；整合后没有 Qt 窗口，就没有 5156。
- 要用它，就得先给它写一个「无界面单独启动」的命令，再让 Birdsville 管它的启动和退出；到第 2 步又换成常驻引擎，这部分要整个扔掉。

**建议**：第 3 步识鸟面板直接用一次一启动的命令行 `identify --jsonl`，5156 在第 3 步完全用不到（与 E 节「LR 插件改走命令行、5156 对外服务去掉」方向一致）。

本机实测（源码模式，M 系列 Mac，`img/_Z9W0960.jpg`，2026-12-18）：

| 情况 | 耗时 |
|---|---|
| 命令行冷启动（`version --json`） | 0.05 s |
| 单张识鸟，首次（磁盘冷） | 6.2 s |
| 单张识鸟，再次 | 1.5 s |

1.5 秒对「拖一张图进来识别」可以接受；模型常驻、做到亚秒级是第 2 步的事。**打包版的启动时间还没测**（PyInstaller 解包会更慢，Windows 尤其），第 3 步开工前在两个平台各测一次，如果打包版每次超过 4 秒，再考虑把常驻模式提前。

### 5.2 `identify --jsonl`

`SuperPicky --cli --lang zh-CN identify /path/a.jpg --jsonl [--top 5] [--country CA] [--region CA-ON] [--no-ebird] [--no-gps] [--no-yolo]`

- 国家 / 省州不传时用设置里的（与现在 5156 的行为相同）。
- 截图和剪贴板：Rust 侧把图片存成临时 PNG（放在 Birdsville 自己的临时目录），把路径传给引擎，用完由 Birdsville 删除。**不用 base64 走参数**：Windows 命令行总长上限约 32 K 字符。
- `--jsonl` 模式**只识别、不写元数据**；要把结果写进照片，走已有的 `set-species`（一个写入入口，避免两套写法）。
- 事件：一条 `candidates`，字段在 `reidentify` 现有的 `cn` / `en` / `latin` / `confidence` 之上**只加不改**：

```json
{"event":"candidates","file":"/path/a.jpg","ok":true,
 "candidates":[{"cn":"黑顶山雀","en":"Black-capped Chickadee","latin":"Poecile atricapillus",
   "confidence":92.4,"display_name":"黑顶山雀","pinyin":"hēi dǐng shān què",
   "ebird_match":true,"rarity_100":12.5,"iucn":"LC"}],
 "bird_box":[0.31,0.22,0.40,0.47],
 "geo":{"source":"gps","country":"CA","region":"CA-ON","species_count":412,"warning":null}}
{"event":"done","status":"ok","summary":{"total":1,"failed":0}}
```

- `bird_box`：YOLO 找到的鸟框，按原图宽高换成 0–1 的比例 `[x, y, w, h]`，Birdsville 拿来画裁剪预览；没检测到鸟时为 `null`。
- `geo.source`：`gps`（照片自带）/ `setting`（设置里选的）/ `none`（全球）；`warning` 是降级提示（例如中澳美加的照片只用上国家级名录，沿用 `birdid_server.geo_filter_warning`，实现时移到不依赖 Flask 的模块）。
- 识别失败：`ok:false` + `error`（例如 `"BirdID: 模型加载失败"`），`done` 为 `failed`。
- 旧的给人看的 `identify` 输出保持不变（不带 `--jsonl` 时）。

能力名：`identify`。

## 6. 鸟名查询、国家 / 区域列表（清单第 3 项）

### 6.1 为什么走引擎，不让 Birdsville 直接读库

现在的鸟名搜索不只是查一张表：拼音搜索只在简体界面开、四位代码按前缀匹配（#155）、繁体界面要做简繁转换、还要叠加罕见度分级、自定义罕见度、国家保护等级的多种名字匹配。这些逻辑都在 Python 里（`ui/birdname_search_widget.py`、`tools/birdname_versions.py`、`tools/zh_convert.py`、`core/china_protection.py`）。Birdsville 用 Rust 再写一遍，两边迟早不一致。

实测加载搜索相关模块 0.18 s，Birdsville 输入时等 300 ms 无输入再查，体验可以接受。

Birdsville 统计页现在用的 `species_ref.sqlite` 暂时不动；按清单 C 节，以后打包时由 SuperPicky 的数据生成。

### 6.2 `species search`

`SuperPicky --cli --lang zh-CN species search "hdsq" --jsonl [--limit 30]`

```json
{"event":"result","ok":true,"query":"hdsq","items":[
  {"latin":"Poecile atricapillus","cn":"黑顶山雀","en":"Black-capped Chickadee",
   "display_name":"黑顶山雀","pinyin":"hēi dǐng shān què","code":"bkcchi","matched":"pinyin"}]}
{"event":"done","status":"ok","summary":{"total":1}}
```

`matched`：`name` / `pinyin` / `code` / `latin`，Birdsville 用来高亮。

### 6.3 `species info`

`SuperPicky --cli --lang zh-CN species info "Poecile atricapillus" --jsonl`

```json
{"event":"result","ok":true,"latin":"Poecile atricapillus","cn":"黑顶山雀","en":"Black-capped Chickadee",
 "display_name":"黑顶山雀","pinyin":"hēi dǐng shān què",
 "rarity":{"score":12.5,"tier":"common","label":"常见"},
 "custom_rarity":null,
 "iucn":{"code":"LC","label":"无危"},
 "description":"……",
 "china_protection":null}
```

- `china_protection` 只在 `--lang` 是中文时才返回（与现在「只在中文界面显示」一致），其余语言不带这个字段。
- 以后不再往这里加图鉴类字段（2026-10-31 定的「SuperPicky 的目的是选鸟」）。

### 6.4 `regions`

- `SuperPicky --cli --lang en regions --jsonl` → 一条 `result`：`{"countries":[{"code":"CA","name":"Canada","has_regions":true}],"shortlist":["AU","CN",...]}`（约 250 个国家，单行约 15 KiB）。
- `SuperPicky --cli --lang en regions CA --jsonl` → `{"country":"CA","regions":[{"code":"CA-ON","name":"Ontario"}]}`。
- 数据来源 `core/region_data.py`，与 #178 加拿大 13 省同一份。

能力名：`species`、`regions`。

## 7. 体检 `doctor`（清单第 4 项）

下面 JSON 里的版本号、文件名、大小都是示意。

`SuperPicky --cli doctor --jsonl [--deep]`

```json
{"event":"result","ok":true,
 "engine":{"version":"4.7.0RC2","api":1,"platform":"darwin-arm64","frozen":true},
 "runtime":{"onnxruntime":"1.23.2","providers":["CoreMLExecutionProvider","CPUExecutionProvider"],"selected":"CoreMLExecutionProvider"},
 "models":[{"component":"YOLO","file":"yolo11l-seg.onnx","exists":true,"bytes":110000000}],
 "data":[{"component":"BirdID","file":"bird_reference.sqlite","exists":true}],
 "exiftool":{"path":"…","version":"13.66","ok":true},
 "config":{"path":"…/advanced_config.json","writable":true},
 "problems":[{"component":"ExifTool","severity":"error","message":"……"}]}
```

- 默认只做快速检查（文件在不在、版本、能不能写），**不加载模型**，一秒内返回。
- `--deep`：每个模型在选定的设备上各加载一次、跑一张假图，失败时注明是哪个模型，并说明是否能退回 CPU（CLAUDE.md：模型加载失败要退回 CPU 并留下日志）。
- **不下载、不修复任何东西**。4.7 起模型随包发，`core/initialization_manager.py`（2139 行，torch 时代的下载与运行库安装）里哪些步骤还必要，开工时逐项核对后再决定 `doctor` 要不要多查几项；修复按钮第 3 步不做。
- Birdsville 在设置的「关于」里显示结果，`problems` 非空时在首页提示。

能力名：`doctor`。

## 8. 选片：开始前摘要、日志、完成统计（清单第 5 项）

### 8.1 `process --plan`

`SuperPicky --cli --lang zh-CN process /path/dir --plan --jsonl`

只读：**不创建、不修改** `report.db` 和任何文件（`inspect_directory_delta` 已经是只读的）。发一条 `plan`，然后 `done`：

```json
{"event":"plan","dir":"/path/dir",
 "blocked":null,
 "photos":{"total":1234,"by_format":{"NEF":1200,"JPG":34}},"videos":3,
 "removable":false,
 "resume_available":false,
 "incremental":{"new":120,"existing":1114},
 "settings":{"skill_level":"intermediate","sharpness":380,"aesthetics":4.8,
   "flight":true,"burst":true,"exposure":false,
   "birdid":{"on":true,"country":"CA","region":"CA-ON","label":"加拿大 - 安大略"},
   "folder_layout":"species-first","metadata_mode":"embedded"},
 "notes":["已有 1114 张选过，这次只处理新增的 120 张","连拍：……","只处理勾选的格式：……"]}
```

- `blocked`：危险目录（系统目录、整个硬盘等）或没有照片时为 `{"code":"dangerous_dir","message":"……"}`，Birdsville 显示原因并禁用「开始」。
- `removable`：照片在存储卡 / 移动盘上（V4.3.0 起的强提醒，防丢照片）。
- `notes`：翻译好的提示句，内容与旧版开始确认框一致（增量、飞鸟、识鸟国家、连拍说明、格式筛选）。
- 实现：把 `ui/main_window.py` 里 `_prescan`、`_is_removable_source`、`_build_start_confirm_message`、`_burst_note`、`_format_filter_summary` 的判断逻辑移到不依赖 Qt 的 `core/process_plan.py`，旧主窗口改为调用它（一份逻辑）。

能力名：`plan`。

### 8.2 日志事件

现在 `--jsonl` 只把警告和错误发出来，普通日志只写进日志文件，Birdsville 的日志区拿不到。新增：

```json
{"event":"log","level":"info","message":"……"}
```

- `level`：`info` / `success`（警告和错误仍用现有的 `warning` / `error` 事件，不重复发）。
- 是否发 `log` 跟随设置里的 `log_level`（`simple` / `detailed`）。
- 旧 Birdsville 不认识 `log` 事件会直接忽略，不会出错（已核对 `parse_event`）。

能力名：`log-events`。

### 8.3 完成统计

`done.summary` 现在有 `total` / `picked` / `rejected` / `failed`，**只加**：

```json
"summary":{"total":1234,"picked":180,"rejected":600,"failed":0,
  "stars":{"3":120,"2":200,"1":314,"0":500},"no_bird":100,"flying":42,"bursts":17,"elapsed_sec":812}
```

与旧版完成面板显示的项目一致。完成提示音由 Birdsville 自己放（跟随 `completion_sound_enabled`）。

### 8.4 防休眠

引擎在 `process` 期间自己防休眠（macOS 用 `caffeinate -w <自己的进程号>`；Windows 用 `SetThreadExecutionState`），进程结束自动失效，不需要清理。命令行用户也能用上。这一项不影响接口格式。

## 9. 能力名汇总

`version --json` 的 `capabilities` 在现有八个之后追加：

| 能力名 | 命令 / 内容 |
|---|---|
| `lang` | 全局 `--lang` |
| `config` | `config get` / `config set` / `config restore-defaults` |
| `identify` | `identify --jsonl` |
| `species` | `species search` / `species info` |
| `regions` | `regions` |
| `doctor` | `doctor` |
| `plan` | `process --plan` |
| `log-events` | `process --jsonl` 输出 `log` 事件、`done.summary` 补全 |

## 10. 测试

每个命令一个 `tests/test_cli_*.py`：

- 事件格式：每行都能解析、只有一条 `done`、单行不超过 64 KiB；`--lang` 三语都跑一遍，中文没有乱码。
- `config set`：全部生效或全部不生效；联动；超范围被修正并列进 `clamped`；改完重读文件一致；用临时配置文件，**不碰真实设置**（根目录 `conftest.py` 已有防线）。
- `process --plan`：前后对比目录内容，确认什么都没写。
- `identify`：用 `img/` 里的样张，检查字段齐全、`bird_box` 在 0–1 之间。
- 写一个 Birdsville 侧的契约测试样本（固定的 JSON 行），两边仓库各留一份，格式一改两边测试都会红。

## 11. 实现顺序建议

1. `--lang` + `config get/set/restore-defaults`（设置页是工作量最大的界面，先定它）。
2. `process --plan` + `log` 事件 + 统计补全（选片对话框用）。
3. `identify --jsonl` + `species` + `regions`（识鸟面板和鸟名查询用）。
4. `doctor`。

每完成一项，Birdsville 就做对应的界面，不用等全部写完。

## 待拍板

1. **第 5.1 节**：第 3 步识鸟面板改用 `identify --jsonl`，不用 5156（清单 C、E 两节随之修改）。
2. **第 6.1 节**：鸟名查询走引擎命令，不让 Birdsville 直接读库。
3. **第 2 节**：第 2 步常驻模式直接复用命令行参数（`{"id","argv"}`），不另设计方法名。
4. 其余格式细节，有要改的直接在文档里标出来。
