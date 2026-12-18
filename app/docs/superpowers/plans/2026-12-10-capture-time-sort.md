# 按拍摄时间排序（导出文件跟着原片）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 「按拍摄时间」排序时，派生/导出文件紧跟原片；有 EXIF 拍摄时间的文件按拍摄时间排。

**Architecture:** 前端纯函数（`src/sortOrder.ts`）按文件名找原片、算每项的排序键；后端新模块 `src-tauri/src/capture.rs` 读 EXIF `DateTimeOriginal`（`bv-preview` 的 `Meta.taken`）并在慢盘上缓存到 `app_cache_dir/capture.sqlite`；`App.tsx` 打开文件夹后取拍摄时间，快盘当场读，慢盘只取缓存并启动后台补读。

**Tech Stack:** Rust（rusqlite、bv-preview）、React/TS、vitest。

**Spec:** `docs/superpowers/specs/2026-12-10-capture-time-sort-design.md`

## Global Constraints

- 派生判定：同目录，主名 `S` 以另一项主名 `R` 开头，`S[len(R)]` ∈ `- _ 空格 .`，`R` 非空；取最短的 `R`。主名 = 文件名去掉最后一个扩展名。
- 只影响 `"time"` 排序；`"name"` 不变。
- 拍摄时间字符串 `"YYYY:MM:DD HH:MM:SS"`，前端按本地时区换算成毫秒；无拍摄时间用 `mtime`；`mtime` 0 仍排最后。
- 快慢：`thumbDiskCacheFor(path)` 为 true（慢盘）→ 只用缓存 + 后台补读，当次不重排；否则当场读全部。
- 缓存 key = `path\0size\0mtime`；`mtime` 0 不缓存。只读原文件，读失败 → None。
- 非交互 shell 先 `export PATH=/opt/homebrew/opt/rustup/bin:$PATH`。

## Review Focus

1. 派生文件的原片被筛掉（只看 DNG）→ 仍按原片时间排（Task 1 `derived_uses_hidden_original_time`）。
2. 递归打开时不同子目录同名 → 不跨目录配对（Task 1 `no_cross_folder_pairing`）。
3. 打开文件夹后很快换文件夹 → 旧 generation 的拍摄时间不能套到新列表（Task 3：结果带 generation，不匹配丢弃）。
4. 损坏文件 / 非图片 → None，不 panic（Task 2 `garbage_is_none`）。
5. 慢盘后台补读不能和缩略图抢盘（Task 2：等 `thumbs.busy()` 空闲，逐个读，换文件夹就停）。

---

### Task 1: 前端排序键

**Files:** `src/sortOrder.ts`、`src/sortOrder.test.ts`

**Interfaces — Produces:**
```ts
export function parseTaken(s: string | null | undefined): number | null; // local ms
export interface TimeKey { t: number; group: string; derived: boolean } // t: 0 = unknown
export function buildTimeKeys(entries: readonly SortableEntry[], taken?: readonly (string | null)[]): TimeKey[];
export function compareEntryIndices(entries, a, b, order, keys?: readonly TimeKey[]): number; // keys used for "time"
```
排序：`t`（0 最后）→ `group`（原片 rel）→ 原片先于派生 → `rel`。

- [ ] 失败测试：`groups_exports_after_original`（`Z8A_8564.NEF` mtime 1、`Z8A_8565.NEF` mtime 2、`Z8A_8564-已增强-降噪.dng` mtime 999 → 顺序 8564, 8564-降噪, 8565）；`shortest_original_wins`（`A-x-2.dng` 归 `A` 而非 `A-x`）；`digit_is_not_separator`（`DSC_12` 不归 `DSC_1`）；`no_cross_folder_pairing`（`a/X.NEF` 与 `b/X-edit.jpg` 不配）；`derived_uses_hidden_original_time`（buildTimeKeys 基于全部 entries，比较只排子集仍正确）；`taken_overrides_mtime`；`parseTaken` 本地时间 + 坏字符串 → null。
- [ ] 实现；`pnpm exec vitest run src/sortOrder.test.ts` 通过。
- [ ] 提交 `feat(sort): exports follow their original in time order`

### Task 2: 后端拍摄时间

**Files:** Create `src-tauri/src/capture.rs`；Modify `src-tauri/src/lib.rs`（mod、state、命令）、`src-tauri/src/thumbs.rs`（`pub fn stamp(&self, generation, idx) -> Option<(u64,u64)>`）

**Interfaces — Produces:**
```rust
pub fn read_taken(path: &Path) -> Option<String>;
pub struct Captures { /* Mutex<Connection> to capture.sqlite, Arc<Thumbs> */ }
impl Captures {
    pub fn open(db: &Path, thumbs: Arc<Thumbs>) -> rusqlite::Result<Arc<Self>>;
    pub fn times(&self, generation: u64, read: bool) -> Option<Vec<Option<String>>>; // None: folder changed
    pub fn fill_in_background(self: &Arc<Self>, generation: u64);
}
// commands: capture_times(generation, read) -> Vec<Option<String>>; fill_capture_times(generation)
```
- [ ] 失败测试：`reads_taken_from_sample`（samples nikon-z8 NEF → `Some("20..:..:.. ..:..:..")`，无样片跳过）；`garbage_is_none`；`cached_value_served_without_reading`（`put` 后 `times(gen,false)` 返回缓存值，文件是垃圾也行）；`fill_writes_cache`（同步内部函数 `fill_once(gen)` 后 `times(gen,false)` 有值）；`changed_mtime_misses_cache`。
- [ ] 实现：`times(read=true)` 用 `std::thread::scope` 分块并行读（不写缓存）；`read=false` 只查缓存。`fill_in_background` 起一个线程：等 `thumbs.busy()` 为 false，逐个读缺的项写缓存，每项前检查 generation 仍当前。
- [ ] `cargo test -p birdsville --lib capture` 通过；clippy 干净。
- [ ] 提交 `feat(capture): EXIF capture times with slow-drive cache`

### Task 3: 接到 App

**Files:** `src/api.ts`（`captureTimes(generation, read)`、`fillCaptureTimes(generation)`）、`src/App.tsx`

- [ ] 打开文件夹后（排序为 time 或随时都取，简单起见总是取）：`slow = thumbDiskCacheFor(path)`；`captureTimes(gen, !slow)` → 存 `{generation, taken}`；`slow` 时再 `fillCaptureTimes(gen)`。`useMemo` 算 `timeKeys`（generation 不匹配用 undefined）传给 `compareEntryIndices`。
- [ ] `pnpm test`、`tsc` 通过；release 构建；NAS `/Volumes/Lightroom/2025/2025-02-25` 切到按拍摄时间：第一次（无缓存）降噪 DNG 已紧跟原片（文件名配对）；截图确认。
- [ ] 更新 PROGRESS.md / CLAUDE.md（Layout 加 `capture.rs`）；提交。
