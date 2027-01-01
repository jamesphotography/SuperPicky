# 网格缩略图磁盘缓存 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 慢盘（测速 < 500 MB/s 或未测）上看过的网格缩略图落盘，再次打开文件夹时从本机缓存出图，不碰原片所在的盘。

**Architecture:** 把 `stats/thumbs.rs` 里的磁盘缓存（SQLite 索引 + 分桶 JPEG 文件 + LRU 淘汰）抽成通用 `src-tauri/src/diskcache.rs`，鸟图缓存改用它（文件路径和表不变），网格 `thumbs.rs` 新建一份实例。`thumb://` 请求顺序：内存 LRU → 磁盘缓存（2 个独立线程）→ 现有 LIFO 生成栈；生成成功写回内存和磁盘。是否启用由前端按测速结果决定，随 `open_folder` 传入，测速结果变化时再更新。

**Tech Stack:** Rust（rusqlite 0.32 bundled、xxhash-rust xxh3、Tauri 2）、React 19 + TS。

**Spec:** `docs/superpowers/specs/2026-12-10-thumb-disk-cache-design.md`

## Global Constraints

- 原片只读：缓存只写 `app_cache_dir()/thumbs/`，查缓存不 stat、不打开原文件。
- key = `绝对路径 + 文件大小 + mtime(ms) + 方向覆盖`，大小/mtime 用扫描结果（`scanner::Entry`）。
- 上限 5 GB（`5 << 30`），超出按 `last_used` 删到 90%。
- 多少天没看就删：选项 30 / 90 / 180 / 365 / 永不，默认 90；启动后后台清理一次、改设置时立即清理；只作用于网格缓存，鸟图缓存不按天数删。
- 不缓存：no-preview SVG、视频占位 SVG、生成失败。
- 盘测过且 ≥ 500 MB/s（`LIST_SLOW_MBPS`）→ 不读不写缓存；其余都缓存。
- 写入：临时文件 + rename；失败只是不缓存，不报错给用户。
- 鸟图缓存已有文件和 `birdstats.sqlite` 的 `thumb_cache` 表原样保留：同一 key 必须映射到同一文件路径 `<birdthumbs>/crop/<h[..2]>/<h>.jpg`，`h = format!("{:016x}", xxh3_64(key))`。
- 解析不可信文件不 panic；edition 2024（`gen` 是保留字）。
- 非交互 shell 先 `export PATH=/opt/homebrew/opt/rustup/bin:$PATH`。

## Review Focus

1. 原片被外部软件改写（同路径，大小或 mtime 变了）→ 不能拿到旧图（Task 3 `key_changes_with_size_mtime_orientation`）。
2. 用户在 App 里旋转 → 下次打开显示转后的图（同上 + Task 3 `rotation_uses_new_key`）。
3. 缓存文件被手动删掉或残缺（0 字节）→ 当未命中，重新生成（Task 1 `missing_or_empty_file_is_miss`）。
4. 快盘文件夹（disk = false）→ 一个缓存文件都不写（Task 3 `disabled_writes_nothing`）。
5. mtime 未知（扫描结果为 0）→ key 不可靠，不缓存（Task 3 `unknown_mtime_not_cached`）。

---

### Task 1: 通用磁盘缓存 `diskcache.rs`

**Files:**
- Create: `src-tauri/src/diskcache.rs`
- Modify: `src-tauri/src/lib.rs`（`mod diskcache;`）
- Modify: `src-tauri/src/stats/catalog.rs`（`impl IndexDb for Catalog`）

**Interfaces:**
- Produces:
  ```rust
  pub trait IndexDb: Send + Sync { fn conn(&self) -> &Mutex<rusqlite::Connection>; }
  impl IndexDb for Mutex<Connection>;           // 网格缓存自己的库
  pub struct DiskCache { /* db: Arc<dyn IndexDb>, table, key_col: &'static str, dir: PathBuf, cap: u64 */ }
  impl DiskCache {
      pub fn new(db: Arc<dyn IndexDb>, table: &'static str, key_col: &'static str, dir: PathBuf, cap: u64) -> Self;
      pub fn open_standalone(dir: PathBuf, cap: u64) -> rusqlite::Result<Self>; // dir/index.sqlite, 表 thumb(key TEXT PRIMARY KEY, bytes INTEGER NOT NULL, last_used TEXT NOT NULL)，WAL，busy_timeout 5 s
      pub fn path_of(&self, key: &str) -> PathBuf;   // dir/<h[..2]>/<h>.jpg
      pub fn get(&self, key: &str) -> Option<Vec<u8>>;
      pub fn put(&self, key: &str, jpeg: &[u8]) -> bool;
      pub fn flush(&self);                            // 写入缓冲的 last_used
      pub fn evict(&self);
      pub fn clear(&self) -> std::io::Result<u64>;
      pub fn total_bytes(&self) -> u64;
      pub fn purge_older_than(&self, days: u32) -> std::io::Result<u64>; // 删 last_used 早于 now - days 天的行和文件，返回释放字节；先 flush
  }
  ```
- 语义照搬 `stats/thumbs.rs` 的 `read_cached` / `write_cached` / `evict` / `clear_cache` / `lru_batch` / `drop_rows`：命中时没有行就补一行（可被淘汰）；文件缺失或为空 → 删行、返回 None；`put` 后 `evict`；删文件时不持有连接锁。
- 唯一新增：`get` 命中时不立刻写 SQLite，把 key 记进缓冲（`Mutex<Vec<String>>`），满 256 条或距上次刷新 ≥ 2 秒时在一个事务里刷新；`put`、`evict`、`clear`、`total_bytes` 前先 `flush`。缺文件的删行和"补行"仍立即执行。

- [ ] **Step 1: 写失败测试**（`diskcache.rs` 的 `#[cfg(test)] mod tests`，用 `tempfile::TempDir` + `open_standalone`）
  - `put_then_get`：`put("a", b"xyz")` 为 true；`get("a") == Some(b"xyz")`；`total_bytes() == 3`。
  - `missing_or_empty_file_is_miss`：put 后删文件 → `get` 为 None 且 `total_bytes() == 0`；另一个 key put 后把文件截成 0 字节 → None。
  - `untracked_file_becomes_tracked`：直接在 `path_of("u")` 写 5 字节 → `get` 命中，`flush()` 后 `total_bytes() == 5`。
  - `evicts_oldest_to_90_percent`：cap = 1000；依次 put 10 个 150 字节（每次之间用 SQL 把前面的 last_used 设成更早，或直接插行），结束后 `total_bytes() <= 900`，最后 put 的 key 仍在，最早的不在（文件也已删除）。
  - `hit_refreshes_last_used`：cap = 450，put a、b、c 各 150（a 最早），`get("a")` + `flush()`，再 put d → b 被淘汰，a 还在。
  - `clear_frees_all`：put 两个共 150 字节 → `clear()? == 150`，目录下没有 .jpg。
  - `purge_older_than_days`：插入 a（last_used = 100 天前）、b（10 天前），各 150 字节且文件存在 → `purge_older_than(90)? == 150`，a 的行和文件都没了，b 还在；`purge_older_than(5)` 再删掉 b。
  - `path_layout_matches_bird_cache`：`path_of("k")` == `dir/<h[..2]>/<h>.jpg`，h 用 `xxh3_64`。

- [ ] **Step 2: 运行确认失败**：`cargo test -p birdsville diskcache` → 编译失败（模块不存在）。

- [ ] **Step 3: 实现** `DiskCache` 和 `IndexDb`；`Catalog` 实现 `IndexDb`（返回 `&self.conn`）。表名和列名是 `&'static str` 常量，拼进 SQL 字符串（不来自用户输入）。

- [ ] **Step 4: 运行通过**：`cargo test -p birdsville diskcache` 全部 PASS。

- [ ] **Step 5: 提交**：`git commit -m "feat(cache): generic disk thumbnail cache"`

---

### Task 2: 鸟图缓存改用 `DiskCache`

**Files:**
- Modify: `src-tauri/src/stats/thumbs.rs`

**Interfaces:**
- Consumes: Task 1 的 `DiskCache::new(Arc<Catalog> as Arc<dyn IndexDb>, "thumb_cache", "photo_key", cache_dir.join(CACHE_SUBDIR), CACHE_CAP)`。
- Produces: `BirdThumbs` 的公开接口不变（`new`、`handle`、`set_wanted`、`resolve_path`、`clear_cache`、`serve`）。

- [ ] **Step 1**：删除 `read_cached`、`write_cached`、`evict`、`lru_batch`、`drop_rows`、`cache_path`，改调 `self.disk.get/put/clear`；`cap` 字段并入 `DiskCache`。现有测试里直接调 `t.evict()`、`cache_path` 的，改成 `t.disk.evict()`、`t.disk.path_of(..)`，断言不改。
- [ ] **Step 2**：`cargo test -p birdsville stats::thumbs` 全部 PASS（尤其 `cache_hit_without_source`、`eviction_to_target`、`clear_cache_frees_all`、`missing_cache_file_is_miss`）。
- [ ] **Step 3**：`cargo clippy --all-targets` 无警告。
- [ ] **Step 4: 提交**：`git commit -m "refactor(stats): bird thumbs use shared DiskCache"`

---

### Task 3: 网格 `thumbs.rs` 接入磁盘缓存

**Files:**
- Modify: `src-tauri/src/thumbs.rs`
- Modify: `src-tauri/src/lib.rs`（`open_folder` 传 stamps；setup 里 `attach_disk`）

**Interfaces:**
- Consumes: Task 1 `DiskCache::open_standalone`、`get`、`put`。
- Produces:
  ```rust
  pub const DISK_CAP: u64 = 5 << 30;
  pub fn grid_key(path: &Path, size: u64, mtime_ms: u64, orientation: Option<u16>) -> Option<String>; // mtime_ms == 0 → None；否则 "{path}\0{size}\0{mtime}\0{ori.unwrap_or(0)}"
  impl Thumbs {
      pub fn attach_disk(&self, cache: DiskCache);                       // 存进 OnceLock<DiskCache>
      pub fn set_folder(&self, paths: Vec<PathBuf>, stamps: Vec<(u64, u64)>, disk: bool) -> u64; // stamps[i] = (size, mtime_ms)
      pub fn set_disk_enabled(&self, generation: u64, enabled: bool);    // generation 不是当前的就忽略
      pub fn disk_bytes(&self) -> u64;
      pub fn clear_disk(&self) -> std::io::Result<u64>;
      pub fn purge_disk_older_than(&self, days: u32) -> std::io::Result<u64>; // 未 attach 时 Ok(0)
  }
  // Stats 新增 pub disk_hits: u64
  ```
- 流程：`handle` 内存命中直接回；否则若当前文件夹启用磁盘缓存且 `attach_disk` 过 → 压入**磁盘栈**（LIFO，2 个 `thumb-disk-{i}` 线程）；否则压入生成栈。磁盘线程：先做与 `run` 相同的 generation/可见范围检查（不通过回 503/410），命中 → `insert` 内存、`disk_hits += 1`、回 JPEG；未命中 → 把 Job 原样压入生成栈并 `notify_one`。`run` 生成 `MakeItem::Jpeg` 后，若启用且 `grid_key` 有值 → `disk.put`。`Folder` 增加 `stamps` 和 `disk: AtomicBool`。方向用 `self.marks.orientation(generation, idx)`（与生成时一致）。
- lib.rs：`open_folder` 新增参数 `disk_cache: bool`，stamps 由 `listing.entries` 的 `(size, mtime)` 得到（与 `paths` 同序）；setup 里 `app.path().app_cache_dir()` 失败时退回 `temp_dir()/birdsville`，`DiskCache::open_standalone(dir.join("thumbs"), DISK_CAP)` 失败则打印一行到 stderr、不启用磁盘缓存。

- [ ] **Step 1: 写失败测试**（`thumbs.rs` tests；需要样片的用现有的 sample 跳过方式，样片缺失时 return）
  - `key_changes_with_size_mtime_orientation`：同路径，改 size / mtime / orientation(Some(6)) 任一 → key 不同；相同输入 → 相同。
  - `unknown_mtime_not_cached`：`grid_key(p, 10, 0, None) == None`；对 mtime 0 的项 `run` 后 `disk_bytes() == 0`。
  - `generated_is_written_then_served_from_disk`：样片 NEF，`attach_disk`（TempDir），`set_folder(vec![nef], vec![(size, mtime)], true)`，`run((g,0))` 返回 200 → `disk_bytes() > 0`；新建一个 `Thumbs`（内存为空）挂同一目录，`set_folder` 同样参数，经磁盘查找函数（把磁盘线程的单次处理抽成 `fn disk_lookup(&self, key: Key) -> DiskOutcome { Hit(Response), Miss, Cancelled(Response) }`）得到 Hit，且 `stats().disk_hits == 1`。
  - `disabled_writes_nothing`：同上但 `disk = false` → `run` 后 `disk_bytes() == 0`。
  - `rotation_uses_new_key`：缓存写入后，marks 里把方向覆盖设成 6，`disk_lookup` → Miss。
  - `no_preview_not_cached`：一个随便写几字节的 `.nef` 文件 → `run` 返回 no-preview，`disk_bytes() == 0`。
  - `out_of_range_disk_lookup_cancelled`：`set_wanted(g, 100, 110)` 后对 idx 0 `disk_lookup` → Cancelled（503）。

- [ ] **Step 2: 运行确认失败**：`cargo test -p birdsville thumbs::` → 编译失败。
- [ ] **Step 3: 实现**上述接口和 lib.rs 改动（`open_folder` 的前端调用在 Task 4 一起改，这一步先让 Rust 编译通过）。
- [ ] **Step 4: 运行通过**：`cargo test -p birdsville` 全部 PASS；`cargo clippy --all-targets` 无警告。
- [ ] **Step 5: 提交**：`git commit -m "feat(thumbs): disk cache for grid thumbnails on slow drives"`

---

### Task 4: 命令、前端开关、设置项

**Files:**
- Modify: `src-tauri/src/lib.rs`（命令 `set_thumb_disk_cache`、`thumb_cache_size`、`clear_thumb_cache`，注册到 `invoke_handler`）
- Modify: `src/api.ts`、`src/drives.ts`、`src/App.tsx`、`src/DevHud.tsx`、`src/i18n/` 三个语言文件
- Test: `src/drives.test.ts`（vitest）

**Interfaces:**
- Consumes: Task 3 的 `set_disk_enabled`、`disk_bytes`、`clear_disk`、`Stats.disk_hits`。
- Produces:
  - Rust：`set_thumb_disk_cache(generation: u64, enabled: bool)`；`thumb_cache_size() -> u64`；`clear_thumb_cache() -> Result<u64, String>`、`purge_thumb_cache(days: u32) -> Result<u64, String>`（都用 `spawn_blocking`）。
  - `settings.ts`：`thumbCacheMaxDays: number | null`（null = 永不），默认 90。
  - TS：`openFolder(path, recursive, showHidden, diskCache: boolean)`；`setThumbDiskCache(generation, enabled)`；`thumbCacheSize()`；`clearThumbCache()`。
  - `drives.ts`：`export function thumbDiskCacheFor(path: string): boolean` = 所在盘 `getDrive(root).last?.mbps` 存在且 ≥ `LIST_SLOW_MBPS` 时 false，其余 true（找不到所在盘也 true）。

- [ ] **Step 1: 写失败测试** `src/drives.test.ts`（准备盘和测速的方式照 `src/sendto.test.ts` / `src/recursivePrefs.test.ts`）：注册一个 volume 根 `/Volumes/Fast`（存 localStorage 测速 2500）、一个 network 根 `/Volumes/NAS`（72）、一个未测的 volume `/Volumes/HDD`：`thumbDiskCacheFor("/Volumes/Fast/a") === false`，`/Volumes/NAS/a` true，`/Volumes/HDD/a` true，`/Volumes/Fast` 本身 false。
- [ ] **Step 2**：`pnpm test` → 失败（函数不存在）。
- [ ] **Step 3: 实现**
  - `App.tsx` `load()`：`openFolder(path, rec, showHidden, thumbDiskCacheFor(path))`。
  - 订阅 drives 的 listeners（`useDrive(driveRootOf(folder.root)?.path ?? "")`）：当前文件夹打开后该盘结果变化 → `setThumbDiskCache(folder.generation, thumbDiskCacheFor(folder.root))`。
  - 设置面板"测量磁盘速度"开关下方：一行"缩略图缓存 {size}"（打开设置时 `thumbCacheSize()`，按 MB/GB 显示）+ 按钮"清空"，点击后 `clearThumbCache()` 并刷新数字。文案：zh-CN「缩略图缓存」「清空」「仅缓存读取速度低于 500 MB/s 的盘」；zh-TW「縮圖快取」「清空」「僅快取讀取速度低於 500 MB/s 的磁碟」；en "Thumbnail cache" "Clear" "Only for drives slower than 500 MB/s"。
  - 同一区块加一个选择：「超过 [30 天 / 90 天 / 180 天 / 1 年 / 永不] 没看过的自动删除」（zh-TW「超過 … 沒看過的自動刪除」，en "Delete thumbnails not viewed for […]"，选项 en "30 days / 90 days / 180 days / 1 year / Never"）。App 启动时（`thumbCacheMaxDays` 非 null）调用一次 `purgeThumbCache(days)`；改设置时立即调用并刷新占用数字。
  - `DevHud` 显示 `diskHits`。
- [ ] **Step 4**：`pnpm test` PASS；`pnpm exec tsc --noEmit` 无错；`cargo clippy --all-targets` 无警告。
- [ ] **Step 5: 提交**：`git commit -m "feat(ui): thumbnail disk cache toggle by drive speed, settings size/clear"`

---

### Task 5: 实测与文档

**Files:**
- Modify: `docs/PROGRESS.md`、`CLAUDE.md`（Layout 里加 `diskcache.rs`，`thumbs.rs` 说明加"磁盘缓存（慢盘）"）

- [ ] **Step 1**：`pnpm tauri build --no-bundle`。
- [ ] **Step 2**：NAS 文件夹（`/Volumes/Lightroom` 下某个已有文件夹，只读）跑两次 `BV_OPEN=<dir> BV_BENCH=1 ./target/release/birdsville`，记录两次"首屏填满"时间和 DevHud/stderr 里的 disk hits。第二次首屏应显著快于第一次（目标：接近本机盘的数百毫秒级）。NAS 未挂载时记下"待用户实测"。
- [ ] **Step 3**：本机 990PRO4TB 文件夹跑一次，确认 `~/Library/Caches/<bundle-id>/thumbs/` 下没有新增文件。
- [ ] **Step 4**：截图（`screencapture -l<窗口号>`）设置里的缓存一行。
- [ ] **Step 5**：更新 PROGRESS.md（结果、下一步：视频封面帧），提交 `git commit -m "docs: thumbnail disk cache"`。之后交给用户试用，按记忆中的约定：用户试过再合并。
