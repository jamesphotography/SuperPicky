# 批次 2 变更审核清单：按拍摄时间排序 + 外部修改 XMP 后自动重读（2026-12-09）

> 对应路线：[docs/superpowers/plans/2026-12-09-roadmap.md](superpowers/plans/2026-12-09-roadmap.md) 批次 2；详细方案：[docs/superpowers/plans/2026-12-09-m2c.md](superpowers/plans/2026-12-09-m2c.md) 任务 2、3。
> 本批尚未 commit，待用户手动试用与 Claude 复查确认后提交。

---

## 一、任务 2：按拍摄时间排序

### 改动文件
- 新增：[src/sortOrder.ts](file:///Users/jameszhenyu/Documents/JamesAPPS/Birdsville/src/sortOrder.ts) & [src/sortOrder.test.ts](file:///Users/jameszhenyu/Documents/JamesAPPS/Birdsville/src/sortOrder.test.ts)
  - 纯函数 `compareEntryIndices` / `sortEntryIndices`：按 `Entry.mtime` 升序排列（零额外文件 IO），未知 `mtime === 0` 排到末尾，同 `mtime`（同秒连拍）按 `rel`（文件名）稳定破平。
  - 全局持久化：`loadSortOrder` / `saveSortOrder` 读写 `localStorage` 键 `bv.sortOrder`（默认 `"name"`）。
  - 4 个 vitest 单测覆盖：mtime 升序与同秒文件名破平、`mtime === 0` 置末、递归多目录混排、`bv.sortOrder` 持久化与非法值回退。
- 修改：[src/App.tsx](file:///Users/jameszhenyu/Documents/JamesAPPS/Birdsville/src/App.tsx)
  - 纯前端排序 `items` 下标数组，不改后端、不改 `generation`、不重扫目录；所有选中/标记/预览继续使用原始下标。
  - 与 SuperPicky 排序协作：`spFilter.sort !== "name"` 时优先按 SuperPicky 分数降序（同分时用当前通用排序破平）；`spFilter.sort === "name"` 时按通用排序（文件名/拍摄时间）。
- 修改：[src/panels/GridPanel.tsx](file:///Users/jameszhenyu/Documents/JamesAPPS/Birdsville/src/panels/GridPanel.tsx) & 三语 locale（`zh-CN.json` / `zh-TW.json` / `en.json`）
  - 网格顶栏筛选区右侧新增通用排序下拉（按文件名 / 按拍摄时间）；SuperPicky 排序生效时视觉弱化以提示当前由 SuperPicky 排序主导。
  - SuperPicky 排序下拉的 `name` 选项文案改为「默认排序 / 預設排序 / Default sort」。

---

## 二、任务 3：外部修改 XMP 后自动重读

### 改动文件
- 修改：[src-tauri/src/marks.rs](file:///Users/jameszhenyu/Documents/JamesAPPS/Birdsville/src-tauri/src/marks.rs)
  - `Folder` 记录每项 XMP 来源的 `FileStamp { mtime, len }`（RAW 为 sidecar `.xmp`/`.XMP`，独立 JPG 为文件自身）及 `written` / `loaded` 标记。
  - `Store::load` 并行加载时同步记录各条目 stamp（不覆盖并发 `save`/`rotate` 已写入的 stamp）。
  - `Store::save` 与 `Store::rotate` 写盘完成后立即更新该条目的 `stamps`（在 `self.write` 锁保护下），准确区分「外部修改」与「Birdsville 自身写入」。
  - 新增 `Store::refresh_changed(generation) -> Vec<(u32, Mark)>`：
    - `AtomicBool` + RAII `RefreshGuard` 防重入，并发调用直接返回空。
    - 先短持 `self.write` 等挂起写入完成再快照 `(paths, xmp, stamps)`，未完成初始 `load` 时直接返回空。
    - 多线程（最多 8 线程）只做 `stat`，仅对 `mtime` 或 `len` 变化的条目重读 XMP；自动识别外部新建的 `.xmp`/`.XMP` sidecar 以及外部删除 sidecar（标记清空）。
    - 写回内存状态前再次核对 `f.stamps[idx] == old_stamp`，防止覆盖扫描期间 Birdsville 刚完成的写入。
  - 新增 3 个 Rust 单测：`refresh_detects_external_change`、`refresh_ignores_own_write`、`refresh_handles_new_and_deleted_sidecar`。
- 修改：[src-tauri/src/lib.rs](file:///Users/jameszhenyu/Documents/JamesAPPS/Birdsville/src-tauri/src/lib.rs)
  - 注册异步命令 `marks_refresh_changed`（`spawn_blocking` 执行，不阻塞主线程）。
- 修改：[src/api.ts](file:///Users/jameszhenyu/Documents/JamesAPPS/Birdsville/src/api.ts)、[src/marks.ts](file:///Users/jameszhenyu/Documents/JamesAPPS/Birdsville/src/marks.ts)、[src/marks.test.ts](file:///Users/jameszhenyu/Documents/JamesAPPS/Birdsville/src/marks.test.ts)
  - 新增 `refreshChangedMarks(gen)`：先 `await flushMarks()` 排空本地写入队列，再调用 `marksRefreshChanged(gen)`，按返回值增量更新内存标记并触发 UI 刷新（单测覆盖写入排空顺序与清空逻辑）。
- 修改：[src/App.tsx](file:///Users/jameszhenyu/Documents/JamesAPPS/Birdsville/src/App.tsx)、[src/panels/GridPanel.tsx](file:///Users/jameszhenyu/Documents/JamesAPPS/Birdsville/src/panels/GridPanel.tsx) & 三语 locale
  - 监听 `window` `focus` 事件（至少 2 秒节流；当前目录正由 SuperPicky 处理时跳过）。
  - 有变更时在网格底部状态栏（单张/对比视图则在顶部轻提示条）短暂显示「已从磁盘重新载入 N 个标记」（`marks.reloaded`），4 秒后自动消失；无变更不提示。

---

## 三、希望 Claude 重点复查的点
1. `marks.rs` 中 `refresh_changed` 与 `load` / `save` / `rotate` 的锁序（均为先 `self.write` 再 `self.folder`，无死锁风险）以及扫描期间并发写入的 `old_stamp` 乐观校验。
2. 大小写敏感文件系统（NAS SMB / Linux）下，外部新建 sidecar 通过 `.xmp` / `.XMP` 探测的覆盖度。
3. 通用排序下拉与 SuperPicky 排序下拉的优先级和交互清晰度。

---

## 四、自动化验证结果
- `cargo test --workspace`：136 项全绿（`birdsville` 96、`bv-preview` 12 + 11 样片 + 1 doctest、`bv-xmp` 14 + 2 样片）
- `cargo clippy --workspace --all-targets -- -D warnings`：0 警告
- `pnpm tsc --noEmit`：0 错误
- `pnpm vitest run`：9 文件 / 35 用例全通过
- `pnpm tauri build --no-bundle`：release 编译通过（`target/release/birdsville`）

---

## 五、用户试用清单
1. **按拍摄时间排序**：打开多机/多目录副本文件夹，在网格顶栏切换「按文件名」/「按拍摄时间」，确认顺序即时切换且重启后保持；如有 SuperPicky 结果，切到「按锐度降序」再切回「默认排序」，确认联动清晰。
2. **外部修改 XMP 自动重读**：在 Lightroom 中对副本文件夹内几张照片改星级并 `⌘S` 保存元数据，切回 Birdsville，确认星级自动更新且状态栏提示「已从磁盘重新载入 N 个标记」；再在 Birdsville 改旗标，回 Lightroom「从文件读取元数据」，确认星级仍保持 LR 所改值。
