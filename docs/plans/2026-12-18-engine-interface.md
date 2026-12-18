# 整合第 3 步：引擎接口（请求 / 返回格式）

> 2026-12-18。承接 `2026-12-17-integration-step3-feature-inventory.md` 末尾「第 3 步开始前要先定的引擎接口」六项。
> 目的：第 3 步（选片流程搬进 Birdsville）要用到的引擎命令，全部是「一次一启动」的命令行。
> 2026-12-18 第三轮修订：识鸟面板、鸟名查询延后，常驻模式取消（理由见功能清单文末），原第 2、5 节与第 6 节前三小节已删。
> 现状按 2026-12-18 sp5 `c1dae1ed` 和 Birdsville main `f965fc5` 的代码核对。标「待拍板」的是要你定的。

## 0. 现状（不改的部分）

- 入口：`SuperPicky --cli <命令>`（源码模式 `python3 main.py --cli <命令>`）。Birdsville 已在用：`version --json`、`process --jsonl`、写回五命令（`set-rating` / `set-species` / `merge-species` / `reidentify` / `forget-missing`）。
- 事件协议（`tools/jsonl_events.py`，`JSONL_API_VERSION = 1`）：stdout 每行一个 UTF-8 JSON 事件，人看的文字全走 stderr；事件有 `start` / `progress` / `result` / `candidates` / `warning` / `error` / `done`，`done` 每次必发且只发一次，`status` 为 `ok` / `partial` / `paused` / `failed`。取消：Birdsville 往 stdin 写取消指令，管道断开也算取消。
- Birdsville 侧（`superpicky_run.rs`）：**不认识的事件直接忽略**（`parse_event` 返回 None，有测试），**单行上限 64 KiB**（`MAX_LINE_BYTES`）。
- 能力探测：`version --json` 返回 `{"version","api","capabilities":[...]}`，Birdsville 看 `capabilities` 决定显示哪些功能。

## 1. 总原则

1. **所有新命令都用同一套 `--jsonl` 事件协议**，不另起一种格式。查询类命令（读设置、区域列表、体检、选片摘要）= 一条或几条结果事件 + 一条 `done`。
2. **只加不改**：已有事件、字段、命令一个不删不改名；新内容靠新事件、新字段、新命令。`api` 保持 1，每个新功能加一个能力名进 `capabilities`；Birdsville 遇到旧引擎缺这个能力，就隐藏对应入口并提示升级（写回命令已经这么做）。
3. **单行 ≤ 64 KiB**：大块数据拆成多条事件（例如设置按小节一条一条发），不靠调大 Birdsville 的上限。
4. **文字由引擎翻译好再给**：界面上要显示的标签、说明、错误信息由引擎按 `--lang` 翻好放进 JSON，Birdsville 不再另存一份翻译（否则三语要两边维护）。**数据字段不翻译**（`cn_name` / `en_name` / 学名 / 代码原样给）。
5. **引擎是唯一做规则的地方**：取值范围的限制、联动（改阈值 → 档位变成「自定义」）、配额之和 ≤ 95 这类规则只在 Python 里实现；Birdsville 只显示引擎给的范围，提交后以引擎返回的值为准。
6. **错误**：沿用 `error` 事件，新增可选的 `code` 字段（英文短标识，如 `unknown_key`、`file_missing`），供 Birdsville 按情况处理；`message` 是翻译好的文字。错误信息要写出是哪个模块出的错（`YOLO` / `BirdID` / `ExifTool` / `Config` 等，CLAUDE.md 规定）。
7. **退出码**：0 成功，1 失败，130 暂停（已有）。Birdsville 以 `done.status` 为准，退出码只作兜底。

## 3. 语言参数（清单第 6 项）

- 新增**全局**参数 `--lang`，放在子命令前：`SuperPicky --cli --lang zh-TW config get --jsonl`。
- 接受 Birdsville 的写法 `en` / `zh-CN` / `zh-TW`，也接受 SuperPicky 的 `en_US` / `zh_CN` / `zh_TW`，引擎内部统一成后者。
- 只影响这一次输出的文字（标签、说明、错误、日志、`display_name`），**不写入** `advanced_config.language`（那是旧 Qt 界面的选项）。
- 不传时沿用现在的顺序：设置里的语言 → 系统语言（`tools/i18n.py` 的 `apply_saved_language`）。
- 不认识的语言：`error`（`code: bad_lang`）+ `done failed`，退出码 1。
- **注意**：语言同样决定新建整理目录的名字（`3星_优选` / `3-Star…`），与旧界面换语言时一样。所以 Birdsville 对同一批照片的**所有命令**（含 `process`、写回）都要传同一个 `--lang`；用户在 Birdsville 里换了界面语言后，已整理好的目录与新命令算出的目录名会不同——这是旧界面就有的行为，整合时不在这一步处理。
- 能力名：`lang`。

## 4. 设置（清单第 1 项）

### 4.1 `config get`

`SuperPicky --cli --lang zh-CN config get --jsonl`

每个小节发一条 `settings_section` 事件，最后发 `done`（下面是 2026-12-18 实际输出的节选）：

```json
{"event":"settings_section","schema":1,"page":"common","id":"culling","title":"选片","order":1,"collapsed":false,
 "fields":[
  {"key":"skill_level","type":"enum","value":"intermediate","default":"intermediate","label":"摄影水平",
   "choices":[{"value":"beginner","label":"新手"},{"value":"intermediate","label":"初级"},
              {"value":"master","label":"大师"},{"value":"custom","label":"自选"}]},
  {"key":"flight_check","type":"bool","value":false,"default":false,"label":"飞鸟检测"}]}
{"event":"settings_section","schema":1,"page":"advanced","id":"rating","title":"评星","order":4,"collapsed":false,
 "fields":[
  {"key":"rating_quota3","type":"int","value":30,"default":30,"label":"3★ 配额","help":"……",
   "min":5,"max":50,"step":1,"unit":"%","visible_when":{"key":"rating_algorithm","equals":"v2"},
   "constraint":"quota_sum_le_95"},
  {"key":"burst_fps","type":"int","value":10,"default":10,"label":"连拍速度 (张/秒)",
   "min":4,"max":20,"step":1,"enabled_when":{"key":"burst_check","equals":true}}]}
{"event":"done","status":"ok","summary":{"sections":8,"fields":42}}
```

- `page`：`common` / `advanced` / `labs`，与现在的设置中心一致（关于页由 Birdsville 自己做）。`order` 决定小节顺序；`collapsed` 是默认是否折叠（高级页只有评星展开，与 CLAUDE.md 设置中心约定一致）。目前 8 个小节、42 个字段，单行最大约 3.7 KiB。
- `type`：`bool` / `int` / `float` / `enum` / `string` / `string_list` / `country_region`（识鸟国家+省州一对，见 4.4）。Birdsville 只认这七种，**认不出的类型整个字段不显示**，旧 Birdsville 遇到新引擎也不会坏。
- `visible_when` / `enabled_when`：两种写法——`{"key":k,"equals":v}` 或 `{"key":k,"in":[v1,v2]}`（例如元数据字段开关在「不写元数据」时隐藏）。
- `constraint`：跨字段的规则名，只用于 Birdsville 显示提示；真正的检查在 `config set` 里。
- **评星四个字段是「当前生效的值」**：`rating_quota3` / `rating_quota2` / `rating_sharpness` / `rating_aesthetics`。选了某个档位时显示该档位的值（新手 3★ 40%…），不是 `custom_*` 里存的值。改其中任一个就切到自定义档，另外三个保持原样不跳（先把当前生效值记进 `custom_*`）。这样 Birdsville 只要画四个控件，不用知道档位表。
- 选项文字：品牌名（Canon、Sony…）不翻译，其余都按 `--lang` 翻好。

### 4.2 `config set`

`SuperPicky --cli config set --jsonl rating_quota3=25 flight_check=true`

- 值按字段类型解析（`true/false`、数字、字符串；`string_list` 用 JSON 数组）。参数由 Rust 的 `Command` 直接传，不经过 shell，引号不用转义。
- **全部生效或全部不生效**：任一键不认识、类型不对，或不在 `config get` 列出的字段里（窗口位置、初始化状态等内部字段不许外部改），就发 `error`（`code: unknown_key` / `bad_value`）+ `done failed`，什么都不写。
- 执行：**先从磁盘重新读一遍配置**，按顺序调用现有 setter（数值限制仍在 setter 里），再跑联动规则，最后**写一次盘**（先写临时文件再替换）。
- 返回一条 `settings_changed`，列出**所有实际改了的字段**（包括联动改的和被限制修正的），Birdsville 用它更新界面：

```json
{"event":"settings_changed","changed":{"skill_level":"custom","rating_quota3":45,"rating_quota2":50},
 "clamped":[{"key":"rating_quota2","requested":55,"value":50}],"linked":[]}
```

- 联动规则（`core/settings_schema.py` 的 `apply_changes`）：改评星四个值之一 → `skill_level="custom"`，其余三个不跳；选某个档位 → 四个值跟着档位走；直接选 `custom` → 恢复上次自定义的值；3★+2★ 配额之和 ≤ 95，超了压低 2★（只改了 3★ 时 2★ 记入 `linked`，改了 2★ 时记入 `clamped`）；每次都把旧主窗口读的 `min_sharpness` / `min_nima` 同步成当前生效值。
- 按请求顺序依次应用，所以同一次里先 `skill_level=master` 再 `rating_quota3=45`，结果是自定义档（从大师档的值起步）。
- 有些 setter 会自己存盘（配额、算法、识鸟开关等）；`AdvancedConfig.hold_saves()` 在应用期间把它们暂停，保证全部校验通过、全部改完才写一次。`AdvancedConfig.save()` 本身也改为先写临时文件再替换（Windows 上目标被占用时退回直接覆盖）。
- 选片进行中改设置：正在跑的这一批不受影响（`process` 在开始时读一次配置），下一批才生效。Birdsville 在选片进行中改设置时提示一句。

### 4.3 `config restore-defaults`

`SuperPicky --cli config restore-defaults --jsonl` → 调 `AdvancedConfig.restore_defaults()`（先备份，`PRESERVE_ON_RESET` 里的字段保留）→ 发 `{"event":"result","ok":true,"backup":"/…/advanced_config.json.bak-20261218-101500"}`，接着把全部小节重新发一遍（同 `config get`），最后 `done`。Birdsville 用新发来的小节重画设置页。

### 4.4 识鸟国家 / 省州字段

现在配置里同时存代码（`birdid_country_code` / `birdid_region_code`）和**保存当时界面语言的显示名**（`birdid_selected_country` / `birdid_selected_region`，例如中文「整个国家」）。显示名跟着保存时的语言走，换语言就对不上，主窗口里已经为此绕过一次（`_build_start_confirm_message` 的注释）。

- **（与 `regions` 一起做，2026-12-18 第一批未实现）** 对外只暴露一个 `country_region` 字段：`{"country":"CA","region":"CA-ON"}`，`null` 表示自动（按 GPS）。显示文字由 `regions` 命令现查（第 6 节）。数据源（eBird / 全球）已作为 enum 字段 `birdid_source` 先放出。
- `config set birdid_location='{"country":"CA","region":"CA-ON"}'` 内部调 `set_birdid_region`，旧的显示名字段照写，旧 Qt 界面不受影响。

### 4.5 实现位置

- 新模块 `core/settings_schema.py`（不依赖 Qt）：一张表列出每个对外字段的小节、类型、范围、步长、选项、翻译键、显示条件。
- **范围由测试锁住**：setter 仍是真正做限制的地方（没改成读表，免得动几十个 setter）；`tests/test_cli_config.py` 逐个字段检查 min−1→min、max+1→max，并检查表里的键都在 `DEFAULT_CONFIG`、不含 `PRESERVE_ON_RESET` 等内部字段。两边一旦对不上测试就红（CLAUDE.md 设置中心约定）。
- 为视频选项新增了 setter（`set_video_species_mode` / `set_video_max_frames` 30–240 / `set_video_yolo_threshold` 0.3–0.9 / `set_video_enable_species_id` / `set_video_enable_flight`，范围与实验室页控件一致），以及只改数据源的 `set_birdid_use_geo_filter`。
- 标签复用 `locales/` 里设置中心现有的翻译键；只新增了 `settings.quota3_label` / `quota2_label` / `quota_hint`（设置中心是一根拖动条，没有分开的两个标签）和 `cli.config_*` 提示语。
- **只收引擎会用到的设置**（影响选片、写元数据、整理目录、视频分析）。不进表的：初始化与运行库状态、更新检查、窗口位置、最近目录、`browser_*`、`external_apps`、`close_action`、一次性标记；纯界面行为 `completion_sound_enabled`、`delete_confirm` 归 Birdsville 自己管；`lab_*` 四个开关只控制旧界面的入口，Birdsville 有对应功能时再定；遥测、自定义罕见指数（要导入文件）、常用国家列表以后单独定。

### 4.6 过渡期的已知问题

整合完成前旧 Qt 界面还在。它在**关闭设置中心时会把整份配置写回磁盘**，如果用户同时开着旧界面和 Birdsville，Birdsville 刚改的设置可能被覆盖。第 1 步删掉 Qt 后这个问题自然消失，过渡期不专门处理，只在发版说明里写一句。

能力名：`config`。

## 6. 国家 / 区域列表（设置里的识鸟国家 / 省州用）

- `SuperPicky --cli --lang en regions --jsonl` → 一条 `result`：`{"countries":[{"code":"CA","name":"Canada","has_regions":true}],"shortlist":["AU","CN",...]}`（约 250 个国家，单行约 15 KiB）。
- `SuperPicky --cli --lang en regions CA --jsonl` → `{"country":"CA","regions":[{"code":"CA-ON","name":"Ontario"}]}`。
- 数据来源 `core/region_data.py`，与 #178 加拿大 13 省同一份。

能力名：`regions`。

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
| `regions` | `regions` |
| `doctor` | `doctor` |
| `plan` | `process --plan` |
| `log-events` | `process --jsonl` 输出 `log` 事件、`done.summary` 补全 |

## 10. 测试

每个命令一个 `tests/test_cli_*.py`：

- 事件格式：每行都能解析、只有一条 `done`、单行不超过 64 KiB；`--lang` 三语都跑一遍，中文没有乱码。
- `config set`：全部生效或全部不生效；联动；超范围被修正并列进 `clamped`；改完重读文件一致；用临时配置文件，**不碰真实设置**（根目录 `conftest.py` 已有防线）。
- `process --plan`：前后对比目录内容，确认什么都没写。
- 写一个 Birdsville 侧的契约测试样本（固定的 JSON 行），两边仓库各留一份，格式一改两边测试都会红。

## 11. 实现顺序建议

1. `--lang` + `config get/set/restore-defaults`（设置页是工作量最大的界面，先定它）。
2. `process --plan` + `log` 事件 + 统计补全（选片对话框用）。
3. `regions`（设置里的国家 / 省州选择用，可与第 1 项一起做）。
4. `doctor`。

每完成一项，Birdsville 就做对应的界面，不用等全部写完。

## 12. 设置窗口的归属（2026-12-18 已定）

- 5.0：Birdsville 一个设置窗口；Birdsville 自己的分类手写，选片相关分类按 `config get` 渲染。存储分两处、每项只有一个主人，不会两边同时写同一字段。
- 5.x：模块 Rust 化时，它的设置随之搬进 Birdsville 存储，引擎改为每次调用时收参数；`core/settings_schema.py` 是搬迁清单。
- 待实测：打包版 `config get` 的启动时间。如果打开设置要等一两秒，Birdsville 先显示上次缓存的结果、后台刷新，不为此做常驻。

## 13. 连拍的分工（2026-12-18 已定）

- 照片分组显示归 Birdsville；选片时的连拍判定（分组、组内选最佳、整理目录、#173 整组随最高星级搬）归引擎。
- 现状核对：Birdsville 网格的连拍堆叠由前端 TypeScript `src/burstStack.ts` 的 `detectBurstStacks` 按亚秒时间间隔算（`burstFps` / `burstMinCount`），**不看** `report.db` 的 `burst_id`（`burst_id` 只在信息面板显示）；引擎按「Sony 序号或时间」分组（#168）。两套规则会分出不同的组。

- **一致性规则（2026-12-18 已定）**：选过片的文件夹（有 `report.db`），Birdsville 网格按 `burst_id` 堆叠；没选过片的文件夹，仍用它自己的亚秒检测和 `burstFps` / `burstMinCount`。理由：在 Birdsville 里给一个堆叠改星级，`set-rating` 按引擎的组整组搬（#173），两边分组不同就会搬走用户没看到的照片，或者漏搬。这是 Birdsville 侧的改动。

## 实施进度

- 2026-12-18 第一批：全局 `--lang` + `config get / set / restore-defaults`（能力名 `lang`、`config`），`tests/test_cli_config.py` 42 项。
- 下一批：`regions` + `country_region` 字段（`birdid_location`）。
