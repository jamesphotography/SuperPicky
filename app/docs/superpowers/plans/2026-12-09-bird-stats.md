# 鸟类统计 / 生涯鸟种 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 独立的「鸟类统计」页面：手动扫描图库根目录下所有 `.superpicky/report.db`，导入 Birdsville 自己的统计库，用户确认鸟种后生成生涯鸟种、按时间、按地区的统计。

**Architecture:** Rust 端新增 `src-tauri/src/stats/` 模块：`birdstats.sqlite`（可写，ATTACH 随包只读的 `species_ref.sqlite` 为 `ref`）。扫描只写 `sp_photo`/`source_db`，确认只写 `confirmation`，统计只从 `confirmation` 出发。前端 `src/stats/` 一个页面 + 若干标签，图片走新协议 `birdthumb://`。

**Tech Stack:** Rust 2024 + rusqlite 0.32 (bundled) + Tauri 2；React 19 + TS + vitest；Python 3（构建参考库脚本）。

**Spec:** `docs/superpowers/specs/2026-12-09-bird-stats-design.md`

**执行分工（用户决定）：** 本地 Qwen4（`Qwen4-35B-A3B-oQ4e-mtp`，oMLX `http://127.0.0.1:18432`）做 Task 1、2、3、12，Claude 编译/测试/审核（预计 2–3 轮来回）；Claude 自己做 Task 4、6、13；其余由 Sonnet 子代理实现、Claude 审核，Task 5（只读保证）、7（编号 SQL）、10（交互）重点审。做完先构建 + 截图给用户试用，**用户说提交才提交**——下面每个 Task 的 Commit 步骤指"本地暂存一个提交点"，推送与否等用户决定。

## Global Constraints

- 原片文件夹只读：打开 `report.db` 一律 `file:<path>?mode=ro&immutable=1`（`SQLITE_OPEN_READ_ONLY | SQLITE_OPEN_URI`），不得创建或修改 `-shm`/`-wal`。`-wal` 文件存在且非空的库本次跳过，状态记为 `busy`。
- **扫描永远不写 `confirmation` 表**；统计查询只计 `confirmation.class_id IS NOT NULL` 的照片。
- 统计库：`app_data_dir()/birdstats.sqlite`（`com.birdsville.app`），`PRAGMA user_version = 1`；缩略图缓存目录 `app_data_dir()/birdthumbs/`，上限 2 GB。
- 参考库随包：`src-tauri/resources/species_ref.sqlite`，在 `tauri.conf.json` `bundle.resources` 中声明，运行时以 `BaseDirectory::Resource` 解析。
- 解析不可信输入不得 panic，循环/分配有上限：扫描深度 ≤ 8 层、文件夹总数 ≤ 50,000；单个 `report.db` 读取行数 ≤ 200,000。
- 图像进 WebView 只走自定义协议（`birdthumb://`），不走 base64 IPC。
- 生涯编号、年鸟不入库，每次查询现算。
- UI 文案全部走 i18n（`src/i18n/locales/{zh-CN,zh-TW,en}.json`），新 key 统一放在 `"stats"` 命名空间下。
- 第一版不做"一键确认全部"、地图、"地区还缺哪些鸟"、年度报告。
- 命令：`export PATH=/opt/homebrew/opt/rustup/bin:$PATH`；`cargo test`、`cargo clippy --all-targets`、`pnpm test`、`pnpm tauri build --no-bundle`。

## Review Focus

1. **SuperPicky 重跑后把照片挪进别的鸟种子文件夹** → 已确认的鸟种不变，照片路径更新到新位置（Task 4 `photo_key` 测试 + Task 6 `rescan_keeps_confirmation_after_move`）。
2. **扫描时 SuperPicky 正在写这个库**（`-wal` 非空）→ 跳过并提示"稍后再扫"，不读半截数据，也不碰 `-shm`（Task 5 `skips_db_with_nonempty_wal`、`immutable_open_leaves_shm_untouched`）。
3. **盘或 NAS 离线时打开统计页 / 重新扫描** → 统计照常显示，之前导入的库不被标 `missing`，确认不丢（Task 5 `offline_root_keeps_sources`）。
4. **嵌套的 `report.db` 与两个重叠的根目录** → 同一张照片只算一次（Task 5 `nested_db_nearest_wins`、`overlapping_roots_no_double_count`）。
5. **没有拍摄时间、没有 GPS、鸟种名对不上参考库的照片** → 仍可确认并计入鸟种；生涯编号排在最后、地区记"未知"、队列显示"未匹配：<原名>"（Task 7 `undated_photos_number_last`，Task 3 `unmatched_name_is_none`，Task 6 `unmatched_group_listed`）。

---

## File Structure

| 文件 | 职责 |
|---|---|
| `scripts/build_species_ref.py` | 从慧眼观鸟 `Resources/` 生成 `species_ref.sqlite`（Task 1） |
| `src-tauri/resources/species_ref.sqlite` | 生成物，提交入库 |
| `src-tauri/src/stats/mod.rs` | `StatsState`、Tauri 命令（Task 9） |
| `src-tauri/src/stats/geo.rs` | 经纬度 → 国家/省州（Task 2） |
| `src-tauri/src/stats/refdata.rs` | 鸟种名称匹配、查询、搜索；测试用参考库夹具（Task 3） |
| `src-tauri/src/stats/catalog.rs` | 统计库 schema/迁移、`photo_key`、`volume_key`（Task 4） |
| `src-tauri/src/stats/scan.rs` | 发现、变化检测、immutable 导入（Task 5） |
| `src-tauri/src/stats/confirm.rs` | 待确认分组、确认/改种/排除/撤销（Task 6） |
| `src-tauri/src/stats/query.rs` | 总览、生涯、时间、地区、单种详情（Task 7） |
| `src-tauri/src/stats/thumbs.rs` | `birdthumb://` + 磁盘缓存（Task 8） |
| `src-tauri/src/superpicky.rs` | 改为默认 immutable 打开（Task 5） |
| `src/stats/statsApi.ts` | 类型 + invoke 包装 + 纯函数（Task 9） |
| `src/stats/StatsPage.tsx` | 页面框架、根目录、扫描进度、标签（Task 9） |
| `src/stats/ConfirmQueue.tsx`、`SpeciesPicker.tsx` | 待确认队列、鸟种搜索（Task 10） |
| `src/stats/Overview.tsx`、`LifeList.tsx`、`TimeStats.tsx`、`RegionStats.tsx`、`SpeciesDetail.tsx` | 统计页面（Task 11） |

---

### Task 1: 参考库构建脚本（Qwen）

**Files:**
- Create: `scripts/build_species_ref.py`、`scripts/test_build_species_ref.py`
- Create（生成物）: `src-tauri/resources/species_ref.sqlite`

**Interfaces:**
- Produces: `species_ref.sqlite`，表结构（后续所有 Rust 代码以此为准）：
  ```sql
  species(class_id INTEGER PRIMARY KEY, en TEXT NOT NULL, zh TEXT, zh_tw TEXT, sci TEXT, ebird_code TEXT, pinyin TEXT)
  species_alias(alias TEXT NOT NULL, class_id INTEGER NOT NULL, PRIMARY KEY(alias, class_id))   -- alias 存小写
  taxon(class_id INTEGER PRIMARY KEY, order_sci TEXT, family_sci TEXT, family_en TEXT, family_zh TEXT, genus TEXT, genus_zh TEXT, ioc_sort INTEGER)
  rarity(class_id INTEGER PRIMARY KEY, iucn TEXT, gbif_rarity_100 REAL, china_protection TEXT)
  region(code TEXT PRIMARY KEY, parent TEXT, name_en TEXT NOT NULL, name_zh TEXT NOT NULL)
  boundary(region TEXT NOT NULL, level INTEGER NOT NULL, ring_id INTEGER NOT NULL, is_hole INTEGER NOT NULL,
           min_lat REAL, max_lat REAL, min_lon REAL, max_lon REAL, area REAL NOT NULL, coords BLOB NOT NULL)
  meta(key TEXT PRIMARY KEY, value TEXT)
  CREATE INDEX idx_species_en ON species(lower(en));
  ```
  `boundary.coords` = **已解压**的小端 int32 序列（lon×100, lat×100, …）；`area` = 该环在 ×100 坐标下的鞋带公式面积绝对值。

- [ ] **Step 1: 写测试** `scripts/test_build_species_ref.py`（`python3 -I -m pytest scripts/test_build_species_ref.py`），对生成物断言：
  - `species` 行数 == 源库 `BirdCountInfo` 行数（当前 11359）；
  - `select class_id from species where lower(en)='crescent honeyeater'` 有结果，`zh='月斑澳蜜鸟'`；
  - 从 `/Volumes/990PRO4TB/2026/*/.superpicky/report.db` 读到的全部 `bird_species_en`（盘不在就 skip）在 `species.en`（不分大小写）或 `species_alias` 中 100% 命中；
  - `taxon` 中 Crescent Honeyeater 的 `family_sci='Meliphagidae'`、`family_zh` 非空；
  - `region` 有 `AU`、`AU-NSW`；`boundary` 行数 == 源库 2254；`AU-NSW` 某环 `len(coords) % 8 == 0`，第一个点约为 (15351, -2815)；
  - 文件大小 < 15 MB；`meta` 含 `source_bird_reference`、`source_ebird_regions`、`built_at`、eBird/Natural Earth/GBIF 署名。
- [ ] **Step 2: 运行，确认失败**（脚本不存在）。
- [ ] **Step 3: 实现** `build_species_ref.py --src <SuperBirdCount Resources 目录> --out src-tauri/resources/species_ref.sqlite`，默认 `--src ../SuperBirdCount/SuperBirdCount/SuperBirdCount/Resources`。源库一律 `?mode=ro` URI 打开。要点：
  - `species`：`BirdCountInfo(id→class_id, english_name, chinese_simplified, chinese_traditional, scientific_name, ebird_code)` + `pinyin` 表（看源表结构，按 bird id 关联）。
  - `species_alias`：`name_alias(alias, bird_id)`，alias 小写去空格。
  - `taxon`：`bird_ioc` 中 `(subspecies IS NULL OR subspecies='') AND birdcount_info_id IS NOT NULL` 的行；缺失的用 `region_freq.db` `species_taxon_fallback` 补；`family_zh`/`genus_zh` 来自 `region_freq.db`。
  - `rarity`：`iucn_status`、`gbif_rarity_100`、`china_protection` 按 `scientific_name` join。
  - `boundary`：`coords` 用 `zlib.decompress` 解压后写入，并算 `area`。
  - 最后 `VACUUM`。
- [ ] **Step 4: 运行脚本生成库，跑测试通过**。
- [ ] **Step 5: 在 `src-tauri/tauri.conf.json` 加 `"bundle": {"resources": {"resources/species_ref.sqlite": "resources/species_ref.sqlite"}}`（与现有 bundle 段合并），提交脚本、测试和生成物。**

---

### Task 2: `stats/geo.rs` 经纬度 → 国家/省州（Qwen 起稿，测试由 Claude 写）

**Files:** Create `src-tauri/src/stats/geo.rs`（含 `#[cfg(test)]`）

**Interfaces:**
- Consumes: `ref.boundary`（Task 1）。
- Produces:
  ```rust
  pub struct Geo { /* rings */ }
  impl Geo {
      pub fn load(conn: &rusqlite::Connection, table: &str) -> rusqlite::Result<Geo>; // table = "ref.boundary" 或测试用 "boundary"
      pub fn empty() -> Geo;
      pub fn locate(&self, lat: f64, lon: f64) -> Located;
  }
  #[derive(Debug, Clone, PartialEq, Default)]
  pub struct Located { pub country: Option<String>, pub region: Option<String> }  // region = 省州代码如 "AU-NSW"
  ```

逐行移植慧眼观鸟 `EBirdRegionFilter.locate`（`../SuperBirdCount/SuperBirdCount/SuperBirdCount/EBirdRegionFilter.swift` 199–315 行）：先在国家级（level 0）找包含点的环 → 再在该国的省州级（level 1）找；都不包含时用"离岸容差"（370 km）找最近的环；有多个外环包含时取面积最小的；被 `is_hole` 环包含的 region 排除。坐标比较在 ×100 的整数空间中进行。非有限值（NaN/inf）或超出 ±90/±180 直接返回 `Located::default()`。

- [ ] **Step 1: 写测试**（用真实 `species_ref.sqlite`，文件不存在就 skip）：
  - `sydney`: (-33.87, 151.21) → `AU` / `AU-NSW`
  - `beijing`: (39.90, 116.40) → `CN` / `CN-11`（以库中北京实际代码为准，先查库确认）
  - `alice_springs`: (-23.70, 133.88) → `AU` / `AU-NT`
  - `coastal_offshore`: (-33.90, 151.40)（悉尼外海 ~20 km）→ `AU`（走离岸容差）
  - `mid_pacific`: (0.0, -150.0) → 无国家
  - `invalid`: (f64::NAN, 0.0) 和 (95.0, 0.0) → `Located::default()`
  - `hole`: 用一个手造的内存表（外环正方形 + 洞），点在洞里 → 不属于该 region
  - `perf`: 加载后 `locate` 10,000 个随机点总耗时 < 1 s（release 下）
- [ ] **Step 2: `cargo test -p birdsville stats::geo` 确认失败。**
- [ ] **Step 3: 实现；`mod stats;` 先在 `lib.rs` 声明，`stats/mod.rs` 暂只 `pub mod geo;`。**
- [ ] **Step 4: 测试通过，`cargo clippy --all-targets` 无新警告。**
- [ ] **Step 5: 提交。**

---

### Task 3: `stats/refdata.rs` 名称匹配与鸟种查询（Qwen）

**Files:** Create `src-tauri/src/stats/refdata.rs`

**Interfaces:**
- Consumes: `ref.*` 表（Task 1）。所有函数接收已 ATTACH `ref` 的连接。
- Produces:
  ```rust
  #[derive(Serialize, Clone, Debug, PartialEq)] #[serde(rename_all = "camelCase")]
  pub struct SpeciesInfo {
      pub class_id: i64, pub en: String, pub zh: Option<String>, pub zh_tw: Option<String>, pub sci: Option<String>,
      pub family_sci: Option<String>, pub family_zh: Option<String>, pub family_en: Option<String>,
      pub genus: Option<String>, pub ioc_sort: Option<i64>,
      pub iucn: Option<String>, pub gbif_rarity: Option<f64>, pub china_protection: Option<String>,
  }
  pub fn class_id_for_name(conn: &Connection, en: &str) -> Option<i64>;      // trim + 小写；先 species.en 再 species_alias
  pub fn species(conn: &Connection, class_id: i64) -> Option<SpeciesInfo>;
  pub fn search(conn: &Connection, q: &str, limit: usize) -> Vec<SpeciesInfo>; // 匹配 en/zh/zh_tw/pinyin/sci，前缀优先，limit ≤ 50
  pub fn region_name(conn: &Connection, code: &str) -> Option<(String, String)>; // (name_en, name_zh)
  #[cfg(test)] pub fn test_conn() -> Connection; // 内存库：ATTACH 一个内存 ref，建 Task 1 的表并插入 5 个鸟种
                                                  // (Crescent Honeyeater, Laughing Kookaburra, Sacred Kingfisher,
                                                  //  Musk Lorikeet, Crimson Rosella) + 别名 "kookaburra" + AU/AU-NSW 区域
  ```
- [ ] **Step 1: 写测试**：`exact_name`（"Crescent Honeyeater" 命中）、`case_and_space`（"  crescent HONEYEATER " 命中同一 id）、`alias`（"Kookaburra" 命中笑翠鸟）、`unmatched_name_is_none`（"Unknown Bird" → None，"" → None）、`search_by_zh_prefix`（"月斑" 返回月斑澳蜜鸟排第一）、`search_limit`（limit 100 时返回 ≤ 50）、`species_joins_taxon_and_rarity`。
- [ ] **Step 2: 确认失败。** - [ ] **Step 3: 实现。** - [ ] **Step 4: 测试通过 + clippy。** - [ ] **Step 5: 提交。**

---

### Task 4: `stats/catalog.rs` 统计库与照片身份（Claude）

**Files:** Create `src-tauri/src/stats/catalog.rs`

**Interfaces:**
- Consumes: `refdata::test_conn` 的建表 SQL（测试中复用）。
- Produces:
  ```rust
  pub struct Catalog { pub conn: Mutex<Connection> }
  impl Catalog {
      pub fn open(db_path: &Path, ref_path: &Path) -> rusqlite::Result<Catalog>; // WAL、foreign_keys、ATTACH ref 只读、迁移
      #[cfg(test)] pub fn open_test() -> Catalog;                               // 内存库 + refdata 夹具
  }
  pub fn photo_key(volume_key: &str, db_dir_rel: &str, stem: &str, shot_at: Option<&str>) -> String;
  pub struct Volume { pub key: String, pub mount: PathBuf }
  pub fn volume_of(path: &Path) -> Option<Volume>;          // 进程内按 mount 缓存
  pub fn rel_to_mount(path: &Path, mount: &Path) -> Option<String>; // '/' 分隔，无前导 '/'
  pub fn parse_exif_datetime(s: &str) -> Option<String>;    // "2026:10:26 08:11:53" → "2026-10-26T08:11:53"；不合法 → None
  ```
  schema（`user_version = 1`）：
  ```sql
  root(id INTEGER PRIMARY KEY, path TEXT NOT NULL UNIQUE, added_at TEXT NOT NULL, last_scan_at TEXT)
  source_db(id INTEGER PRIMARY KEY, volume_key TEXT NOT NULL, dir_rel TEXT NOT NULL,
            db_mtime INTEGER, db_size INTEGER, wal_size INTEGER, row_count INTEGER,
            status TEXT NOT NULL, last_import_at TEXT, UNIQUE(volume_key, dir_rel))   -- status: ok|empty|unreadable|busy|missing
  sp_photo(id INTEGER PRIMARY KEY, photo_key TEXT NOT NULL UNIQUE, source_db_id INTEGER NOT NULL REFERENCES source_db(id),
           volume_key TEXT NOT NULL, path_rel TEXT NOT NULL, stem TEXT NOT NULL, shot_at TEXT,
           sp_species_en TEXT, sp_species_cn TEXT, sp_class_id INTEGER, sp_conf REAL, alt_species_en TEXT, alt_conf REAL,
           has_bird INTEGER NOT NULL, rating INTEGER, picked INTEGER, is_flying INTEGER, head_sharp REAL, aesthetic REAL,
           lat REAL, lon REAL, country TEXT, region TEXT, camera TEXT, lens TEXT, focal_mm REAL,
           present INTEGER NOT NULL DEFAULT 1, UNIQUE(volume_key, path_rel))
  confirmation(photo_key TEXT PRIMARY KEY, class_id INTEGER, source TEXT NOT NULL,   -- accepted|reassigned|excluded
               sp_species_en_at_confirm TEXT, confirmed_at TEXT NOT NULL)
  thumb_cache(photo_key TEXT PRIMARY KEY, bytes INTEGER NOT NULL, last_used TEXT NOT NULL)
  -- 索引：sp_photo(source_db_id), sp_photo(sp_class_id), sp_photo(shot_at), confirmation(class_id)
  ```
  `photo_key` 格式：`{volume_key}|{db_dir_rel}|{stem 小写}|{shot_at 或空}`。
  `volume_key`：macOS 上用 `libc::statfs` 取 `f_mntonname`/`f_mntfromname`/`f_fstypename`；`smbfs|nfs|afpfs|webdav` → `net:{f_mntfromname 去掉 user@}`；否则运行 `diskutil info -plist <mount>` 取 `VolumeUUID` → `uuid:{UUID}`，取不到退回 `path:{mount}`。非 macOS：`path:{mount}`。
- [ ] **Step 1: 写测试**：`migrate_is_idempotent`（打开两次 user_version 都是 1）、`photo_key_ignores_subfolder`（同 stem 同时间、不同 `current_path` → 同 key）、`photo_key_case_insensitive_stem`、`photo_key_without_time`、`parse_exif_datetime`（正常值、`"0000:00:00 00:00:00"`、空串、乱码 → None）、`rel_to_mount`、`volume_of_root_is_stable`（对 `/` 调用两次 key 相同且以 `uuid:` 或 `path:` 开头）、`ref_is_attached_readonly`（向 `ref.species` 写入报错）。
- [ ] **Step 2: 确认失败。** - [ ] **Step 3: 实现。** - [ ] **Step 4: 测试通过 + clippy。** - [ ] **Step 5: 提交。**

---

### Task 5: `stats/scan.rs` 发现与导入 + `superpicky.rs` 改为 immutable（Sonnet，Claude 重点审）

**Files:** Create `src-tauri/src/stats/scan.rs`；Modify `src-tauri/src/superpicky.rs:193-206`（`load_from_db`）

**Interfaces:**
- Consumes: `Catalog`、`photo_key`、`volume_of`、`rel_to_mount`、`parse_exif_datetime`（Task 4）；`Geo::locate`（Task 2）；`refdata::class_id_for_name`（Task 3）。
- Produces:
  ```rust
  #[derive(Serialize, Clone)] #[serde(rename_all = "camelCase")]
  pub struct ScanProgress { pub phase: &'static str /* "discover"|"import"|"done" */, pub folders: usize,
                            pub dbs_found: usize, pub dbs_imported: usize, pub current: Option<String> }
  #[derive(Serialize, Clone, Default)] #[serde(rename_all = "camelCase")]
  pub struct ScanReport { pub dbs_found: usize, pub imported: usize, pub unchanged: usize, pub busy: Vec<String>,
                          pub unreadable: Vec<String>, pub missing: usize, pub offline_roots: Vec<String>,
                          pub photos: usize, pub truncated: bool }
  pub fn find_dbs(root: &Path, cancel: &AtomicBool, on_folder: &mut dyn FnMut(usize)) -> (Vec<PathBuf>, bool /*truncated*/);
  pub fn open_immutable(db: &Path) -> rusqlite::Result<Connection>;   // superpicky.rs 也改用它
  pub fn scan(cat: &Catalog, geo: &Geo, roots: &[PathBuf], cancel: &AtomicBool,
              progress: &mut dyn FnMut(ScanProgress)) -> ScanReport;
  ```
  规则：
  - `find_dbs`：BFS，跳过以 `.` 开头的文件夹（只检查 `<dir>/.superpicky/report.db`）、`*.app`/`*.photoslibrary`/`*.bundle`，深度 ≤ 8，文件夹 ≤ 50,000（到上限置 `truncated`），不跟随符号链接。
  - 变化检测：`(db_mtime, db_size, wal_size)` 与 `source_db` 一致且 status 为 `ok|empty` → `unchanged`。
  - `-wal` 存在且大小 > 0 → `busy`，跳过（不动该库已有的 `sp_photo` 行）。
  - 导入：在单个事务中，读取该库 `photos`（列按 `PRAGMA table_info` 探测，缺的列当 NULL；≤ 200,000 行）；`path_rel = rel_to_mount(db_dir.join(current_path 或 filename))`；`shot_at = parse_exif_datetime(date_time_original)`；`sp_class_id = class_id_for_name(bird_species_en)`；`lat/lon` 有值时 `geo.locate` 得 `country/region`（同一 (lat,lon) 保留 3 位小数缓存）。按 `photo_key` upsert；该库上次有、这次没有的行 `present = 0`。
  - 嵌套库：插入时若 `(volume_key, path_rel)` 已被另一个 `source_db` 占用，保留 `dir_rel` 更长（离照片更近）的那个。
  - 根目录不存在（卷离线）→ 列入 `offline_roots`，其下的 `source_db` 不标 `missing`；根目录在线但库没找到 → `missing`。
  - **任何路径都不写 `confirmation`。**
- [ ] **Step 1: 写测试**（`tempfile` 造目录，库用 Task 4 夹具的 `Catalog::open_test`；测试辅助 `make_report_db(dir, rows)` 按 SuperPicky v10 的列建库，`journal_mode=DELETE`）：
  - `finds_nested_and_skips_hidden`（`.hidden/.superpicky/report.db` 不找；`a/.superpicky` 和 `a/b/.superpicky` 都找到）
  - `depth_and_folder_limits`（第 9 层的库找不到）
  - `imports_rows_with_class_and_geo`（悉尼坐标 → `AU`/`AU-NSW`，英文名 → class_id，时间格式转换）
  - `unchanged_db_is_skipped`（第二次扫描 `unchanged == 1`，`imported == 0`）
  - `skips_db_with_nonempty_wal`（写一个非空 `report.db-wal` → `busy` 包含它，原有行不变）
  - `immutable_open_leaves_shm_untouched`（扫描前后目录文件列表与各文件 mtime 完全一致，不出现 `-shm`）
  - `moved_photo_updates_path`（第二次库中同 stem 同时间的 `current_path` 改到别的子文件夹 → 同一 `photo_key`，`path_rel` 更新）
  - `removed_row_marks_not_present`
  - `nested_db_nearest_wins`、`overlapping_roots_no_double_count`（根 `/x` 与 `/x/a` 都加入 → 照片数不变）
  - `offline_root_keeps_sources`（第二次扫描时根目录被改名 → 原 `source_db` 状态不变、`offline_roots` 有它）
  - `unreadable_db_reported`（写入垃圾字节的 `report.db` → `unreadable`，扫描继续）
  - `scan_never_touches_confirmation`（事先插入一条 confirmation，各种扫描后逐字节相同）
  - `cancel_stops_early`
  - `superpicky::tests` 原有测试在改为 immutable 后仍通过
- [ ] **Step 2: 确认失败。** - [ ] **Step 3: 实现，`superpicky.rs::load_from_db` 改为直接调用 `scan::open_immutable`（去掉普通只读打开那一支）。** - [ ] **Step 4: 测试通过 + clippy。**
- [ ] **Step 5: 用真实数据做只读冒烟（Claude 执行）**：记录 `/Volumes/990PRO4TB/2026/*/.superpicky/*` 的 mtime → 用一个 `#[ignore]` 测试 `real_library_smoke` 扫描 `/Volumes/990PRO4TB/2026` 到临时 catalog → 断言 17 个库、约 4,750 张、mtime 全部不变。
- [ ] **Step 6: 提交。**

---

### Task 6: `stats/confirm.rs` 确认逻辑（Claude）

**Files:** Create `src-tauri/src/stats/confirm.rs`

**Interfaces:**
- Consumes: `Catalog`（Task 4）、`refdata::species`（Task 3）；测试用 Task 5 的 `make_report_db` + `scan`。
- Produces:
  ```rust
  #[derive(Serialize)] #[serde(rename_all = "camelCase")]
  pub struct PendingGroup { pub group_id: String,          // "{source_db_id}|{sp_class_id 或 'unmatched:'+en 或 'unknown'}"
      pub folder: String, pub folder_rel: String, pub sp_species_en: Option<String>, pub sp_species_cn: Option<String>,
      pub class_id: Option<i64>, pub count: usize, pub avg_conf: Option<f64>, pub alt_species_en: Option<String>,
      pub sample_photo_ids: Vec<i64> /* ≤ 6，rating 降序 */, pub earliest: Option<String> }
  #[derive(Serialize)] #[serde(rename_all = "camelCase")]
  pub struct PhotoBrief { pub photo_id: i64, pub stem: String, pub shot_at: Option<String>, pub rating: Option<i64>,
      pub sp_species_en: Option<String>, pub sp_conf: Option<f64>, pub is_flying: bool, pub present: bool }
  #[derive(Deserialize)] #[serde(tag = "kind", rename_all = "camelCase")]
  pub enum Decision { Accept, Reassign { class_id: i64 }, Exclude, Reset }
  pub fn pending_groups(cat: &Catalog, max_conf: Option<f64>) -> Vec<PendingGroup>;   // max_conf: 只列 avg_conf < 它的组
  pub fn group_photos(cat: &Catalog, group_id: &str) -> Vec<PhotoBrief>;              // 组内待确认照片，按 shot_at
  pub fn decide_group(cat: &Catalog, group_id: &str, d: &Decision) -> rusqlite::Result<usize>;
  pub fn decide_photos(cat: &Catalog, photo_ids: &[i64], d: &Decision) -> rusqlite::Result<usize>;
  pub fn changed_since_confirm(cat: &Catalog) -> Vec<PhotoBrief>;                     // SP 建议已变的已确认照片
  pub fn excluded(cat: &Catalog) -> Vec<PhotoBrief>;
  pub fn pending_count(cat: &Catalog) -> usize;
  ```
  规则：只有 `has_bird = 1` 的照片进入待确认；无 `sp_species_en` 的进 `unknown` 组；有名但 `sp_class_id` 为 NULL 的进 `unmatched:<en>` 组。`Accept` 对 `sp_class_id` 为 NULL 的照片返回错误（这类只能 `Reassign`/`Exclude`）。`Reset` = 删除 confirmation 行。每次操作在一个事务里完成，写入 `sp_species_en_at_confirm` 与 `confirmed_at`（UTC ISO 8601）。
- [ ] **Step 1: 写测试**：`groups_by_folder_and_species`、`has_bird_zero_not_pending`、`unknown_group_listed`、`unmatched_group_listed`、`accept_group`、`accept_unmatched_is_error`、`reassign_photos`、`exclude_then_reset_returns_to_pending`、`max_conf_filter`、`rescan_keeps_confirmation_after_move`（确认 → 库中照片挪子文件夹且 SP 改了鸟种 → 重新扫描 → confirmation 不变，`changed_since_confirm` 列出该照片）、`removed_photo_still_confirmed`（库中删行 → `present=false` 但仍为已确认）。
- [ ] **Step 2: 确认失败。** - [ ] **Step 3: 实现。** - [ ] **Step 4: 测试通过 + clippy。** - [ ] **Step 5: 提交。**

---

### Task 7: `stats/query.rs` 统计查询（Sonnet，Claude 审 SQL）

**Files:** Create `src-tauri/src/stats/query.rs`

**Interfaces:**
- Consumes: `Catalog`（Task 4）；测试数据通过 Task 6 的 `decide_photos` 构造。
- Produces（全部 `Serialize + camelCase`；"已确认"指 `confirmation.class_id IS NOT NULL`）：
  ```rust
  pub struct Overview { pub photos: usize, pub species: usize, pub countries: usize, pub this_year_species: usize,
                        pub pending: usize, pub recent_life: Vec<LifeEntry> /* 最新 8 个 */, pub top_species: Vec<SpeciesCount> /* 前 10 */ }
  pub struct LifeEntry { pub number: usize, pub class_id: i64, pub first_shot_at: Option<String>,
                         pub first_country: Option<String>, pub first_region: Option<String>,
                         pub photos: usize, pub best_rating: Option<i64>, pub best_photo_id: i64, pub flying: usize }
  pub struct SpeciesCount { pub class_id: i64, pub photos: usize, pub best_photo_id: i64 }
  pub struct MonthStat { pub month: u32, pub life_new: usize, pub year_new: usize, pub photos: usize }
  pub struct YearStats { pub year: i32, pub species: usize, pub life_new: usize, pub months: Vec<MonthStat> /* 12 */ }
  pub struct RegionStat { pub code: Option<String> /* None = 未知 */, pub species: usize, pub photos: usize, pub life_new: usize }
  pub struct SpeciesDetail { pub class_id: i64, pub number: Option<usize>, pub first_shot_at: Option<String>,
                             pub last_shot_at: Option<String>, pub days: usize, pub places: usize,
                             pub best_rating: Option<i64>, pub flying: usize, pub photos: Vec<i64> }
  pub enum PhotoOrder { Time, Rating }
  pub fn overview(cat: &Catalog, today_year: i32) -> Overview;
  pub fn life_list(cat: &Catalog) -> Vec<LifeEntry>;                       // 按 number 升序
  pub fn years(cat: &Catalog) -> Vec<i32>;                                 // 有已确认照片的年份，降序
  pub fn year_stats(cat: &Catalog, year: i32) -> YearStats;
  pub fn regions(cat: &Catalog, parent: Option<&str>) -> Vec<RegionStat>;  // None → 国家级；Some("AU") → 该国省州
  pub fn region_species(cat: &Catalog, code: Option<&str>) -> Vec<SpeciesCount>;
  pub fn species_detail(cat: &Catalog, class_id: i64, order: PhotoOrder) -> Option<SpeciesDetail>;
  ```
  规则（spec「统计」一节）：生涯编号 = 每个 class_id 最早 `shot_at` 升序，相同按 class_id；无时间的种排最后（按 class_id）。年鸟 = 每年每种最早一张。最佳照片 = `rating DESC, aesthetic DESC, head_sharp DESC, shot_at ASC, id ASC`（NULL 排后）。`days` = 不同日期数，`places` = 不同 (country, region) 数（NULL 不计）。
- [ ] **Step 1: 写测试**（手造 3 个鸟种、跨 2 年、含无时间和无 GPS 的照片）：`life_numbers_by_first_shot`、`undated_photos_number_last`、`renumber_after_reassign`（改种后编号重排）、`excluded_and_pending_not_counted`、`year_birds_and_life_new_differ`（第二年再拍到的种：year_new 计、life_new 不计）、`best_photo_order`、`regions_country_then_subnational`、`unknown_region_bucket`、`species_detail_days_places`。
- [ ] **Step 2: 确认失败。** - [ ] **Step 3: 实现。** - [ ] **Step 4: 测试通过 + clippy。** - [ ] **Step 5: 提交。**

---

### Task 8: `stats/thumbs.rs` + `birdthumb://`（Sonnet）

**Files:** Create `src-tauri/src/stats/thumbs.rs`；Modify `src-tauri/src/thumbs.rs:303`（`make` 改为 `pub(crate)`）

**Interfaces:**
- Consumes: `thumbs::make(path, None) -> Option<Vec<u8>>`；`Catalog`；进程内 `volume_key → mount` 映射（`catalog::volume_of` 的缓存，扫描时填充；启动时对 `root` 表里每个路径调用一次 `volume_of` 预热）。
- Produces:
  ```rust
  pub struct BirdThumbs { /* cache_dir, catalog: Arc<Catalog>, 2 线程池, wanted 范围 */ }
  impl BirdThumbs {
      pub fn new(cache_dir: PathBuf, cat: Arc<Catalog>) -> Arc<BirdThumbs>;
      pub fn handle(&self, req: Request<Vec<u8>>, responder: UriSchemeResponder);  // URL: birdthumb://localhost/<photo_id>-<s|m>
      pub fn set_wanted(&self, photo_ids: Vec<i64>);                              // 不在集合里的排队请求取消
      pub fn clear_cache(&self) -> std::io::Result<u64>;                          // 返回释放字节数
      pub fn resolve_path(&self, photo_id: i64) -> Option<PathBuf>;               // 卷离线 → None
  }
  ```
  `s` = 320 px，写缓存 `birdthumbs/<hash 前两位>/<xxh3(photo_key) 十六进制>.jpg` 并更新 `thumb_cache`；超过 2 GB 时按 `last_used` 删到 1.8 GB。`m` = 800 px，不缓存。原片不可用且无缓存 → 404。
- [ ] **Step 1: 写测试**：`parse_url`（`12-s`、`12-m` 有效；`12-x`、`abc-s`、空 → 无效）、`cache_hit_without_source`（先用 `samples/raw-pixls` 中一个 NEF 生成缓存，再把路径指向不存在的卷 → 仍返回缓存）、`missing_source_404`、`eviction_to_target`（用小上限构造）。
- [ ] **Step 2: 确认失败。** - [ ] **Step 3: 实现，在 `lib.rs` 注册 `register_asynchronous_uri_scheme_protocol("birdthumb", …)`。** - [ ] **Step 4: 测试通过 + clippy。** - [ ] **Step 5: 提交。**

---

### Task 9: Tauri 命令 + `statsApi.ts` + 页面框架（Sonnet）

**Files:** Create `src-tauri/src/stats/mod.rs`（命令部分）、`src/stats/statsApi.ts`、`src/stats/statsApi.test.ts`、`src/stats/StatsPage.tsx`；Modify `src-tauri/src/lib.rs`（manage、命令注册）、`src/App.tsx`（顶栏按钮、页面切换）、`src/i18n/locales/zh-CN.json`

**Interfaces:**
- Consumes: Task 4–8 的全部函数。
- Produces（Rust 命令名 → TS 包装，参数和返回值即上面各 Task 的类型）：
  `stats_roots() -> Vec<RootInfo{path, lastScanAt, online}>`、`stats_add_root(path)`、`stats_remove_root(path)`（只删 root 行，导入的数据保留）、
  `stats_scan() -> ScanReport`（后台线程，事件 `stats-scan-progress: ScanProgress`；已有扫描在跑 → 错误 `"busy"`）、`stats_scan_cancel()`、
  `stats_overview()`、`stats_life_list()`、`stats_years()`、`stats_year(year)`、`stats_regions(parent?)`、`stats_region_species(code?)`、`stats_species(classId, order)`、
  `stats_pending(maxConf?)`、`stats_group_photos(groupId)`、`stats_decide_group(groupId, decision)`、`stats_decide_photos(photoIds, decision)`、`stats_changed()`、`stats_excluded()`、
  `stats_species_info(classIds: Vec<i64>) -> Vec<SpeciesInfo>`、`stats_search_species(q)`、`stats_region_names(codes) -> Vec<{code, nameEn, nameZh}>`、
  `stats_thumbs_wanted(photoIds)`、`stats_clear_thumb_cache() -> u64`、`stats_photo_location(photoId) -> Option<{folder, fileName}>`（卷离线 → null）。
  `StatsState { catalog: Arc<Catalog>, geo: Arc<Geo>, thumbs: Arc<BirdThumbs>, scanning: AtomicBool, cancel: Arc<AtomicBool> }`，在 `setup` 中用 `app_data_dir()` 与 Resource 路径创建；参考库缺失时 `Geo::empty()` 且名称匹配全部为 None（不 panic）。
  TS 纯函数（`statsApi.ts`）：`birdThumbUrl(photoId: number, size: "s" | "m"): string`（Windows 走 `http://birdthumb.localhost/`，同 `api.ts` 的 `thumb://` 写法）、`speciesName(info: SpeciesInfo, lang: Language): string`（zh-CN → zh ?? en；zh-TW → zh_tw ?? zh ?? en；en → en）、`formatShotDate(iso: string | null, lang): string`。
  App 集成：`App.tsx` 新增 `const [statsOpen, setStatsOpen] = useState(false)`；顶栏 Home 按钮旁加「鸟类统计」按钮（图标 `Bird`，lucide）；`statsOpen` 时主区域渲染 `<StatsPage onOpenPhoto={(folder, fileName) => …} onClose={…} />`，`onOpenPhoto` 调现有的打开文件夹逻辑并选中该文件，然后关闭统计页；打开任何文件夹时 `setStatsOpen(false)`。
  `StatsPage`：头部（根目录列表 + 添加按钮用 `@tauri-apps/plugin-dialog` 选目录、移除、[扫描]/[取消]、进度文字、上次扫描时间、扫描报告中 busy/unreadable/offline 的提示）+ `SegmentedControl` 标签：总览 | 待确认 (N) | 生涯鸟种 | 时间 | 地区；本 Task 中各标签放占位组件。
- [ ] **Step 1: 写 vitest**：`birdThumbUrl`（mac/Windows 两种形式）、`speciesName` 三种语言及回退、`formatShotDate(null)` → "—"。
- [ ] **Step 2: 确认失败。** - [ ] **Step 3: 实现命令与页面框架；zh-CN 文案加到 `"stats"` 下。**
- [ ] **Step 4: `pnpm test`、`cargo test`、`cargo clippy --all-targets`、`pnpm tauri build --no-bundle` 通过；启动应用，添加一个复制出来的测试根目录并扫描，截图。**
- [ ] **Step 5: 提交。**

---

### Task 10: 待确认队列 UI（Sonnet，Claude 审交互）

**Files:** Create `src/stats/ConfirmQueue.tsx`、`src/stats/SpeciesPicker.tsx`；Modify `src/ShortcutBar.tsx`、`src/i18n/locales/zh-CN.json`

**Interfaces:**
- Consumes: `stats_pending`、`stats_group_photos`、`stats_decide_group`、`stats_decide_photos`、`stats_changed`、`stats_excluded`、`stats_search_species`、`stats_species_info`、`birdThumbUrl`；`selection.ts` 的多选逻辑。
- Produces: `<ConfirmQueue onChanged={() => void} />`（任何决定后调用，让 StatsPage 刷新计数）；`<SpeciesPicker open onPick={(classId) => void} onClose />`。

  行为（spec「确认流程」）：
  - 列表每行一组：文件夹名、SP 建议鸟种（中英）、张数、平均置信度（< 0.8 标黄）、备选鸟种、6 张代表缩略图；按钮：确认整组 / 改为… / 排除。`unknown` 组只显示"改为…/排除"；`unmatched` 组标"未匹配：<原名>"。
  - 顶部：置信度筛选（全部 / < 0.9 / < 0.8 / < 0.6）、"SP 有变化 (N)"、"已排除 (N)" 两个切换视图（后两者里可"恢复待确认"= `Reset`）。
  - 展开一组 → 缩略图网格，点击/Shift/⌘ 多选，对选中照片做三种操作。
  - 键盘：↑/↓ 切换组，Enter 确认当前组，X 排除，R 打开改种，Space 展开/收起，Esc 收起或返回。更新 `ShortcutBar.tsx`。
  - 每次操作后乐观移除该组/照片，失败时恢复并显示 `ErrorBanner`。
  - `SpeciesPicker`：输入即搜（防抖 150 ms），显示中文、英文、学名、科；↑/↓/Enter 选择。
- [ ] **Step 1: 写 vitest**（抽出纯函数到 `ConfirmQueue.tsx` 同目录的 `confirmQueue.ts`）：`confFilterMatches(avgConf, filter)`、`groupLabel(group, lang)`（unknown/unmatched/正常三种）、`removeGroup(list, groupId)`。
- [ ] **Step 2: 确认失败。** - [ ] **Step 3: 实现。** - [ ] **Step 4: 测试 + 构建通过；用复制的测试库确认几组、改种一组、排除一组、恢复一组，截图。** - [ ] **Step 5: 提交。**

---

### Task 11: 总览 / 生涯鸟种 / 时间 / 地区 / 单种详情（Sonnet）

**Files:** Create `src/stats/Overview.tsx`、`LifeList.tsx`、`TimeStats.tsx`、`RegionStats.tsx`、`SpeciesDetail.tsx`、`src/stats/statsView.ts`（纯函数）+ `statsView.test.ts`；Modify `src/stats/StatsPage.tsx`、`src/i18n/locales/zh-CN.json`

**Interfaces:**
- Consumes: Task 9 的查询命令、`birdThumbUrl`、`speciesName`、`stats_photo_location`。
- Produces: 各组件接收 `onSpecies(classId)`（进入单种详情）；`SpeciesDetail` 接收 `onOpenPhoto(folder, fileName)`，以及 `onReset(photoIds)`（撤销确认）。

  内容（spec「界面」）：
  - 总览：5 个数字卡（照片、鸟种、国家、今年鸟种、待确认——点击跳到待确认标签）+ 最近 8 个生涯新种 + 拍摄最多的 10 种（带最佳照片缩略图）。
  - 生涯鸟种：卡片墙（TanStack Virtual），卡片 = 最佳照片 + `No.N` + 名称 + 首次日期与地点 + 最好几星 + IUCN/稀有度徽章（沿用 `InfoPanel` 现有徽章样式）；排序：编号 / 科（`ioc_sort`）/ 稀有度（`gbif_rarity` 降序）/ 照片数；搜索框过滤名称。
  - 时间：年份选择 → 12 根 SVG 柱（生涯新增，叠加年鸟新增浅色）+ 月份列表（点击月份列出当月新增鸟种）。
  - 地区：国家列表（中文/英文名，鸟种数、照片数、生涯新增）→ 点击进入省州 → 点击列出鸟种；"未知"放最后。
  - 单种详情：信息头（名称、学名、科、徽章、编号、首次/最近、天数、地点数、最好几星、飞版数）+ 照片网格（时间/评分切换），照片悬浮显示"原片未找到"或可双击跳到原文件夹；多选后"撤销确认"。
- [ ] **Step 1: 写 vitest**（`statsView.ts`）：`sortLifeList(entries, infos, key)` 四种排序（含 `ioc_sort`、`gbif_rarity` 为 null 排最后）、`filterLifeList(entries, infos, q, lang)`（中/英/学名子串）、`monthBars(months)` 归一化高度（全 0 时不除零）。
- [ ] **Step 2: 确认失败。** - [ ] **Step 3: 实现。** - [ ] **Step 4: 测试 + 构建通过；用测试库逐页截图。** - [ ] **Step 5: 提交。**

---

### Task 12: i18n 补齐 `en`、`zh-TW`（Qwen）

**Files:** Modify `src/i18n/locales/en.json`、`src/i18n/locales/zh-TW.json`

- [ ] **Step 1: 写 vitest** `src/i18n/statsKeys.test.ts`：三个语言文件 `"stats"` 下的 key 集合完全相同，且没有空字符串值。
- [ ] **Step 2: 确认失败。** - [ ] **Step 3: 由 zh-CN 翻译补齐（繁体用台湾用语；鸟类术语：生涯鸟种 → Life list / 生涯鳥種，年鸟 → Year bird / 年鳥）。** - [ ] **Step 4: 测试通过。** - [ ] **Step 5: 提交。**

---

### Task 13: 整合、真实数据验证、文档（Claude）

**Files:** Modify `CLAUDE.md`（Layout 增加 `stats/` 与 `src/stats/`、Rules 注明 immutable 打开）、`docs/PROGRESS.md`

- [ ] **Step 1: 全量 `cargo test`、`cargo clippy --all-targets`、`pnpm test`、`pnpm tauri build --no-bundle` 通过。**
- [ ] **Step 2: 真实数据（只读）**：记录 `/Volumes/990PRO4TB/2026/*/.superpicky/` 下所有文件的 mtime → 在应用里添加根目录 `/Volumes/990PRO4TB/2026` 并扫描 → 预期 17 个库（`2026-10-14` 为 empty），约 4,750 张，101 个建议鸟种全部匹配到 class_id，`2026-10-24` 出现在"未识别" → 再比对 mtime 完全不变。
- [ ] **Step 3: 确认几组后检查生涯编号、按年、按地区（多数应落在 AU 各州），断开 990PRO 后重开统计页确认数据与缩略图仍在；截图交给用户试用。**
- [ ] **Step 4: 更新 `CLAUDE.md` 与 `PROGRESS.md`；等用户说提交再提交。**
