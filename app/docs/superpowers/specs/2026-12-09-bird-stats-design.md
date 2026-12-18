# 鸟类统计 / 生涯鸟种（设计，2026-12-09）

## 目的

用户的照片分散在很多日期文件夹里，每个文件夹被 SuperPicky 处理后有一个 `.superpicky/report.db`。
单看一个文件夹只能知道"这次拍了什么"。用户要的是**整个图库**的鸟种统计，尤其是一份**生涯鸟种清单**。
这份统计参照用户自己的 iOS App「慧眼观鸟」（`../SuperBirdCount/SuperBirdCount`），并补上摄影师关心的维度（最佳照片、星级、飞版）。

**核心原则：只有用户确认过的鸟种才进入统计。** SuperPicky 的识别只作为"建议"。确认结果存在 Birdsville 自己的数据库里，
之后 SuperPicky 重跑、改了识别结果，都**不会改变**已确认的统计。

## 已有数据（2026-12-09 实测）

- `/Volumes/990PRO4TB/2026/` 下有 17 个 `report.db`，`schema_version=10`，共约 4,750 行、8.4 MB；全部读一遍做聚合约 50 ms。
- `photos` 表一行一张照片（RAW 和同名 JPG 共用一行）：`filename`（不含扩展名的 stem）、`current_path`（相对库所在文件夹，
  SuperPicky 会把照片挪进 `鸟种/N星_xx/burst_xxx/`）、`bird_species_cn/en`、`birdid_confidence`、`alt_species_*`、`rating`、`picked`、
  `is_flying`、`head_sharp`、`aesthetic_index`、`date_time_original`（`YYYY:MM:DD HH:MM:SS`，相机本地时间）、`gps_*`、`camera_model`、
  `lens_model`、`focal_length` 等。`meta.directory_path` 是库所在文件夹。
- `country`、`city` 全部为空，但大部分照片有 GPS。
- 有的库鸟种全空（`2026-10-24`：440 张有鸟、0 个鸟种），有的库是空库（`2026-10-14`）。
- SuperPicky 的 101 个英文鸟种名，在慧眼观鸟的 `bird_reference.sqlite` `BirdCountInfo.english_name` 中 **101/101 全部匹配**。

## 目标 / 非目标 / 反目标

**目标（第一版）**
- 独立的「鸟类统计」页面，从顶栏按钮进入，和「打开文件夹」并列，不依赖当前打开的文件夹。
- 用户手动管理「图库根目录」列表，**点「扫描」才扫描**，没有任何自动扫描。
- 扫描：在根目录下找 `report.db`，导入 Birdsville 自己的统计库；没变的库跳过；有进度，可取消。
- **鸟种确认**：待确认队列 → 整组确认 / 改鸟种 / 排除，也可以逐张处理。只有已确认的照片计入统计。
- 统计页面：总览、生涯鸟种墙（生涯编号 + 最佳照片）、按时间（年 → 月，每月新增鸟种、年鸟）、
  按地区（国家 → 省州）、单种鸟详情（所有已确认照片，点照片跳到所在文件夹）。
- 盘离线时也能看统计，缩略图也能看（统计库自带小缩略图缓存）。

**非目标（第一版不做）**
- 地区还缺哪些鸟（`region_freq.db` + eBird 名录）、科/属完成度——放第二版，第一版只把科/属数据准备好。
- 地图（观测地图、科属地图）、年度报告和分享卡、PDF。
- 把确认结果写回 SuperPicky 或 XMP。
- 统计非 SuperPicky 处理过的照片（没有 `report.db` 的文件夹不会出现）。

**反目标（即使跑通也算失败）**
- 修改原片文件夹里的任何文件，**包括 `report.db-shm`/`-wal`**（见「只读」一节）。
- SuperPicky 重跑后，已确认的鸟种或生涯编号悄悄变了。
- NAS 慢扫描卡住 UI；或者盘离线时统计页打不开。

## 用户决定

| 决定 | 用户选择 |
|---|---|
| 入口 | 单独的「鸟类统计」页面 |
| 扫描 | 不自动扫描；在统计页点「扫描」 |
| 生涯鸟种 | 要，全局统计，参照慧眼观鸟 |
| 计入统计的条件 | **必须经过用户确认**；确认存在 Birdsville 库，SuperPicky 再改也不影响 |
| 第一版范围 | 总览、生涯鸟种墙、按时间、按国家/省州、单种鸟详情；"地区还缺哪些鸟"和地图放第二版 |

**Claude 的决定（可推翻）**
- 拍到就算生涯鸟种，不要求星级；每种鸟同时显示"最好几星"。
- 参考数据从慧眼观鸟资源中精简打包（见下），不在运行时依赖 SuperBirdCount 或 SuperPicky 的安装路径。
- 统计库路径：`~/Library/Application Support/com.birdsville.app/birdstats.sqlite`（Tauri `app_data_dir()`）。

## 架构

```
StatsPage (React)
  ├─ roots / scan          ──►  stats::scan     发现 report.db → 导入 sp_photo（只读、immutable 打开）
  ├─ 待确认队列             ──►  stats::confirm  按 (库, SP 鸟种) 分组；确认/改种/排除 → confirmation 表
  ├─ 总览/生涯/时间/地区    ──►  stats::query    只对 confirmed 照片做 SQL 聚合
  └─ <img src=birdthumb://…> ──►  stats::thumbs  按 photo_id 取图：磁盘缓存 → 原片内嵌 JPEG（bv-preview）

birdstats.sqlite （Birdsville 自有、可写）     species_ref.sqlite（随包只读：鸟种、科属、IUCN、稀有度、行政区边界）
```

新代码放在 `src-tauri/src/stats/`：`catalog.rs`、`refdata.rs`、`geo.rs`、`scan.rs`、`confirm.rs`、`query.rs`、`thumbs.rs`、`mod.rs`（Tauri 命令）。
前端：`src/stats/` 下的 `StatsPage.tsx`、`ConfirmQueue.tsx`、`LifeList.tsx`、`TimeStats.tsx`、`RegionStats.tsx`、`SpeciesDetail.tsx`、`statsApi.ts`。

## 数据模型（`birdstats.sqlite`）

```sql
-- 用户添加的图库根目录
root(id INTEGER PK, path TEXT UNIQUE, volume_key TEXT, label TEXT, added_at TEXT, last_scan_at TEXT)

-- 发现过的每个 report.db
source_db(id INTEGER PK, root_id INT, volume_key TEXT, dir_rel TEXT,      -- 库所在文件夹，相对卷根
          db_mtime INT, db_size INT, wal_mtime INT, wal_size INT,          -- 变化检测
          last_import_at TEXT, row_count INT, status TEXT)                 -- ok / empty / unreadable / missing

-- SuperPicky 的原始建议（每次重新导入时覆盖）
sp_photo(id INTEGER PK, source_db_id INT, volume_key TEXT, path_rel TEXT,  -- 照片相对卷根（由 current_path 拼出）
         stem TEXT, shot_at TEXT,                                          -- ISO 8601 本地时间，无时区
         sp_species_en TEXT, sp_species_cn TEXT, sp_class_id INT, sp_conf REAL,
         alt_species_en TEXT, alt_conf REAL,
         has_bird INT, rating INT, picked INT, is_flying INT,
         head_sharp REAL, aesthetic REAL,
         lat REAL, lon REAL, country_code TEXT, region_code TEXT,         -- 导入时离线算出
         camera TEXT, lens TEXT, focal_mm REAL,
         present INT,                                                      -- 最近一次导入时还在库里
         UNIQUE(volume_key, path_rel))

-- 用户确认（扫描永不改写）
confirmation(photo_key TEXT PK,            -- 见「照片身份」
             class_id INT,                 -- NULL = 排除（不是鸟 / 认不出 / 不计入）
             source TEXT,                  -- accepted（接受 SP 建议）/ reassigned（改种）/ excluded
             sp_species_en_at_confirm TEXT,-- 确认时 SP 的建议，用于检测"SP 后来改了"
             confirmed_at TEXT)

-- 缩略图缓存索引（文件在 app_data_dir/birdthumbs/xx/<photo_key_hash>.jpg）
thumb_cache(photo_key TEXT PK, bytes INT, created_at TEXT)
```

### 照片身份（photo_key）

确认结果要能在 SuperPicky 重跑、文件被挪进/挪出鸟种子文件夹之后继续对上同一张照片。

- `photo_key = volume_key | 库所在文件夹相对路径 | stem（小写）| shot_at`（用 `|` 分隔，因为 `volume_key` 本身含 `:`）
  （同一个日期文件夹里，stem 加拍摄时间能唯一确定一张照片；相机文件名循环重复也不会撞上，因为拍摄时间不同）。
  **不用 `current_path`**，因为 SuperPicky 重跑会把照片挪到别的子文件夹。
- `volume_key`：本地卷用卷 UUID（`getattrlist` `ATTR_VOL_UUID`，失败时用 `diskutil info -plist`）；
  SMB/NFS 没有 UUID，用 `statfs` 的 `f_mntfromname`（如 `//nas/Lightroom`）。这样盘改名、换挂载点都没关系。
- 卷当前挂载在哪里：每次扫描时由根目录路径反查，存入内存映射 `volume_key → mount point`；
  盘离线时统计照常显示，只是不能跳回原片（缩略图走缓存）。

### 确认的状态

| 状态 | 条件 | 计入统计 |
|---|---|---|
| 待确认 | `sp_photo` 有行，`confirmation` 没有 | 否 |
| 已确认 | `confirmation.class_id` 不为 NULL | 是，鸟种以 `confirmation.class_id` 为准 |
| 已排除 | `confirmation.class_id` 为 NULL | 否，也不再出现在待确认队列 |
| SP 有变化 | 已确认，但当前 `sp_species_en` ≠ `sp_species_en_at_confirm` | 是（按用户确认的鸟种）；只在队列里加一个提示，不改结果 |
| 照片不在了 | 已确认，`sp_photo.present = 0`（SP 库里没有这一行了） | 是（统计看的是"拍到过"）；单种鸟详情里标注"原片未找到" |

规则：**扫描只写 `sp_photo`、`source_db`，永远不碰 `confirmation`。** 所有统计查询从 `confirmation` 出发。

## 参考数据（`species_ref.sqlite`，随包）

由脚本 `scripts/build_species_ref.py` 从慧眼观鸟的 `Resources/` 离线生成，提交生成物（预计 5–10 MB）：

| 表 | 来源 | 用途 |
|---|---|---|
| `species(class_id PK, en, zh, zh_tw, sci, ebird_code, pinyin)` | `bird_reference.sqlite` `BirdCountInfo` + `pinyin` | 名称、搜索 |
| `species_alias(alias, class_id)` | `name_alias` | 英文名对不上时兜底 |
| `taxon(class_id PK, order_sci, family_sci, family_en, family_zh, genus, genus_zh, ioc_sort)` | `bird_ioc` 种级行 + `region_freq.db` `family_zh`/`genus_zh`/`species_taxon_fallback` | 按科/属分组、排序 |
| `rarity(class_id PK, iucn, gbif_rarity_100, china_protection)` | `iucn_status`、`gbif_rarity_100`、`china_protection`（以学名 join） | 徽章、稀有度排序 |
| `region(code PK, parent, name_en, name_zh)` + `boundary(...)` | `ebird_regions.db` `regions`/`boundaries` | GPS → 国家/省州 |

不打包：图片路径、长文本描述、`region_species*`（第二版"地区还缺哪些鸟"再加）。
数据来源与许可（eBird、Natural Earth、GBIF CC BY、IUCN）写进 `meta` 表，并在关于页面注明。

### SP 鸟种 → class_id

`sp_species_en` 转小写、去首尾空格后 = `species.en` 小写 → 命中；否则查 `species_alias`；还不中就是 `sp_class_id = NULL`，
在队列里显示为"未匹配：<原名>"，用户手动选一个鸟种。

### GPS → 国家/省州（`geo.rs`）

点在多边形内判定（射线法），先用每个环的 bbox 过滤，`is_hole` 环要扣掉；先查省州级（AU/CN/US 有），再查国家级；
都不中（海上、边界数据缺失）记为 NULL。结果在导入时写进 `sp_photo`，同一坐标（保留 3 位小数）在一次扫描里缓存。

## 扫描（`scan.rs`）

1. 对每个根目录做广度优先遍历：跳过隐藏文件夹（`.superpicky` 除外，只检查它下面有没有 `report.db`）、
   `.app` 等 bundle、`nobrowse` 卷；深度上限 8 层，文件夹总数上限 50,000（超出就停下并提示）。
2. 对比 `source_db` 的 `(db_mtime, db_size, wal_mtime, wal_size)`，没变就跳过。
3. 变了或是新库：**一律用 `file:…?mode=ro&immutable=1` 打开**（不创建、不修改 `-shm`），复用 `superpicky.rs` 的列探测逻辑，
   一次读完 `photos` 表，在一个事务里替换该库在 `sp_photo` 中的行：存在的 upsert，不存在的置 `present=0`。
   - `immutable=1` 读不到 WAL 里还没 checkpoint 的数据。如果 `-wal` 文件非空，就把这个库标成"SuperPicky 可能正在运行，稍后再扫"，
     本次跳过，不尝试普通只读打开。
4. 遍历之前的 `source_db`：这次没找到的标 `missing`（所在卷离线时不标，保持原状）。
5. 进度事件 `stats-scan-progress {phase, folders, dbs_found, dbs_imported, current}`，可取消（`AtomicBool`）；
   在后台线程运行，同一时间只允许一个扫描。

**顺带修复**：现有 `superpicky.rs::load_from_db` 先用普通只读方式打开，WAL 库会被写入 `-shm`
（已在 `2026-10-26/.superpicky/report.db-shm` 观察到 mtime 晚于 `report.db`）。改为与扫描相同的策略：默认 `immutable=1`。
网格里正在跑 SuperPicky 的文件夹另有 `superpicky_run.rs` 管理，不受影响。

## 确认流程（`confirm.rs` + `ConfirmQueue.tsx`）

队列按 **(库所在文件夹, SP 建议的鸟种)** 分组，例如"2026-10-26 · 月斑澳蜜鸟 · 391 张 · 平均置信度 0.93"。
每组显示 6 张代表照片（按评分高到低），以及 SP 的备选鸟种。

| 操作 | 结果 |
|---|---|
| 确认整组 | 组内所有待确认照片 → `accepted`，`class_id = sp_class_id` |
| 整组改为… | 打开鸟种搜索（中文 / 英文 / 拼音 / 学名），所有照片 → `reassigned` |
| 整组排除 | `class_id = NULL`，`excluded` |
| 展开逐张处理 | 网格多选（复用 `selection.ts`），对选中的照片做上面三种操作 |
| 撤销 | 已确认/已排除的照片可在单种鸟详情或"已排除"列表中改回待确认 |

- 没有鸟种的照片（`has_bird=1` 但 `sp_species_en` 为空）单独成组"未识别"，只能"改为…"或排除。
- `has_bird=0` 的照片不进队列。
- 顶部提供"按置信度筛选"（例如只看 < 0.8 的组），方便先处理有疑问的组。
  **第一版不做一键确认全部**，等用户用过之后再决定是否加。
- 每次确认都在一个事务里完成，并立即刷新相关统计。

## 统计（`query.rs`）

所有查询只基于 `confirmation.class_id IS NOT NULL` 的照片，按需联结 `sp_photo`、`species_ref`。

- **总览**：已确认照片数、鸟种数、国家数、今年鸟种数、待确认照片数（带跳转）。
- **生涯编号**：每个 class_id 取最早的 `shot_at`，按时间排序编号 1..N；时间相同按 class_id 排序，保证稳定。
  没有拍摄时间的照片计入鸟种，排在最后。**生涯编号不入库**，每次计算（参照慧眼观鸟 `LifeListNumberManager`），
  所以改了确认结果后编号会正确重排。
- **年鸟**：每年每种取最早一张；"今年新增"和"生涯新增"分开统计。
- **每月新增**：按年选择，12 个月的生涯新种数和年鸟数。
- **每种鸟的最佳照片**：`rating` 降序 → `aesthetic` 降序 → `head_sharp` 降序 → `shot_at` 升序，取第一张。
- **按地区**：国家 → 省州的鸟种数、照片数、生涯新种数；没有 GPS 的照片计入"未知"。
- **单种鸟详情**：第一次/最近一次拍摄、拍摄天数、地点数、最好几星、飞版数，以及照片列表（按时间，可切换按评分）。

数据量预估：全图库 10 万张以内，每个查询直接 SQL 聚合都在毫秒级，不需要另做缓存表；需要的索引在 `catalog.rs` 中建好。

## 缩略图（`birdthumb://`）

现有 `thumb://` 绑定在当前打开的文件夹上（`generation-index`），统计页的照片来自很多文件夹，所以另做一个协议：

- `birdthumb://localhost/<photo_id>-<size>`，`size` 取 `s`（320 px）或 `m`（800 px）。
- 先查磁盘缓存（`s` 永久缓存，`m` 不缓存）；未命中就由 `photo_id` 查到原片路径，用 `bv-preview` 抽内嵌 JPEG 缩放，写入缓存。
  原片离线且无缓存时返回 404，前端显示占位图。
- 独立的小线程池（2 个线程），按页面可见范围取消请求，做法同 `thumbs.rs`。
- 缓存上限 2 GB，超出按 LRU 淘汰；设置里可以清空缓存。
- 跳回原片：调用现有的打开文件夹逻辑，打开该照片所在文件夹并选中这张照片。

## 界面

```
顶栏：[文件夹] [鸟类统计] …
鸟类统计页
├─ 头部：图库根目录（+ 添加 / 移除） · [扫描] · 上次扫描时间 · 扫描进度
├─ 标签：总览 | 待确认 (1,234) | 生涯鸟种 | 时间 | 地区
├─ 总览：5 个数字卡 + 最近新增的 8 个生涯鸟种 + 拍摄最多的 10 个鸟种
├─ 生涯鸟种：卡片墙（No.N、最佳照片、中/英名、首次拍摄日期与地点、最好几星、IUCN/稀有度徽章）
│           排序：生涯编号 / 科（IOC 顺序）/ 稀有度 / 照片数；搜索
├─ 时间：年份选择 → 12 个月柱状图（新增鸟种）+ 月份列表
├─ 地区：国家列表 → 省州 → 鸟种列表
└─ 单种鸟详情（从任意位置点鸟种进入）：信息头 + 照片网格（birdthumb）+ 撤销确认
```

- 视觉沿用现有组件（`src/ui/`）；图表用简单的 SVG 柱状图，不引入图表库。
- 文案走 i18n（`zh-CN`、`zh-TW`、`en`）；鸟种名按界面语言显示（简中 / 繁中 / 英文）。
- 快捷键：在 `ShortcutBar.tsx` 中增加统计页的说明（Esc 返回、待确认队列里 Enter = 确认整组、X = 排除）。

## 错误与边界

- 库打不开、表结构不认识：`source_db.status = unreadable`，扫描结果里列出来，不中断扫描。
- 根目录不存在 / 卷离线：跳过，统计照常显示。
- 两个根目录重叠：按 `photo_key` 唯一，不会重复计数。
- 嵌套的 `report.db`（父文件夹和子文件夹各有一个）：两个库都导入，`photo_key` 带库所在文件夹，所以同一张照片可能出现两次。
  按 `(volume_key, path_rel)` 去重：已有行的照片以离照片最近的那个库为准。
- `date_time_original` 解析失败：`shot_at = NULL`。
- 统计库 schema 带 `user_version`，以后只做向前迁移。

## 测试

- Rust 单元测试：`geo.rs`（几个已知坐标：悉尼、北京、海上、某个国家的"洞"）、名称匹配、`photo_key` 生成、
  生涯编号/年鸟（手造数据）、扫描时的变化检测、**重新导入不改 confirmation**（关键回归测试）、immutable 打开不产生 `-shm`。
- 集成测试：用 `samples/xmp-test` 风格的临时目录造 2–3 个小 `report.db`（含嵌套、含空库、含 WAL 非空的库）。
- 真机验证：复制 `/Volumes/990PRO4TB/2026` 中几个文件夹的 `.superpicky/` 到临时位置做扫描测试；
  对原片目录的只读扫描必须先确认 `-shm` 的 mtime 不变。
- 前端：`statsApi.ts` 的纯函数（格式化、排序）用 vitest。

## 实现分工

参照全景接片的做法：本地 Qwen4（`Qwen4-35B-A3B-oQ4e-mtp`，oMLX `http://127.0.0.1:18432`）适合**边界清楚、能用测试验收的独立小模块**，
通常需要 2–3 轮编译/审核来回；Sonnet 子代理做**有现成模式可抄的常规模块和 UI**；Claude 负责**决定数据正确性的核心**、审核和整合。

| # | 任务 | 执行 | 理由 |
|---|---|---|---|
| 1 | `scripts/build_species_ref.py`：从慧眼观鸟资源生成 `species_ref.sqlite` | **Qwen** | 独立脚本，输入输出明确，可用行数和抽查验收 |
| 2 | `stats/geo.rs`：经纬度 → 国家/省州（点在多边形内 + bbox + 洞） | **Qwen** 起稿，Claude 写测试用例 | 纯函数，测试能完全验收；几何边界情况由 Claude 把关 |
| 3 | `stats/refdata.rs`：读参考库、英文名/别名 → class_id、鸟种搜索 | **Qwen** | 小而独立 |
| 4 | `stats/catalog.rs`：统计库 schema、迁移、`photo_key`、`volume_key` | **Claude** | 身份规则错了，确认结果会丢或串，是整个功能的地基 |
| 5 | `stats/scan.rs`：发现、变化检测、immutable 导入、进度/取消；修 `superpicky.rs` 的 `-shm` 问题 | **Sonnet**，Claude 重点审 | 有 `folders.rs`/`superpicky.rs` 可参照；只读保证由 Claude 审 |
| 6 | `stats/confirm.rs`：队列分组、确认/改种/排除/撤销、SP 变化检测 | **Claude** | 用户定的核心规则（扫描永不改确认） |
| 7 | `stats/query.rs`：总览、生涯编号、年鸟、每月新增、地区、单种详情 | **Sonnet**，Claude 审 SQL | 常规 SQL；编号规则由 Claude 核对 |
| 8 | `stats/thumbs.rs` + `birdthumb://` 协议 + 磁盘缓存 | **Sonnet** | 照抄 `thumbs.rs`/`previews.rs` 模式 |
| 9 | Tauri 命令 + `statsApi.ts` + 页面框架、根目录管理、扫描进度 | **Sonnet** | 常规接线 |
| 10 | `ConfirmQueue.tsx`：分组列表、展开逐张、多选、鸟种搜索 | **Sonnet**，Claude 审交互 | 有 `Grid.tsx`/`selection.ts` 可复用 |
| 11 | 总览 / 生涯鸟种墙 / 时间 / 地区 / 单种详情页面 | **Sonnet** | 纯展示 |
| 12 | i18n：`en`、`zh-TW` 文案补齐 | **Qwen** | 翻译类工作，按 key 对照即可验收 |
| 13 | 整合、真实数据端到端验证、更新 `CLAUDE.md`/`PROGRESS.md` | **Claude** | |

顺序：1–4 可并行 → 5、6 → 7、8 → 9 → 10、11 → 12 → 13。
每个任务完成后由 Claude 运行 `cargo test`、`cargo clippy --all-targets`、`pnpm test` 并审核，再进入下一个。
按用户习惯：做完先构建并截图，用户自己试用，**用户说提交时才提交**。
