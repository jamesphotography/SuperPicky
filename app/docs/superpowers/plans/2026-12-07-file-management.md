# M2-A 目录与文件管理 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 为 Birdsville 补齐 XnView / Photo Mechanic 风格的目录与文件管理：左侧收藏夹、文件夹右键管理（新建 / 重命名 / 移入废纸篓）、照片整组（主片 + 配对 JPG/ORI + `.xmp` + `.dop`）移动 / 复制 / 拖拽归档 / 移入废纸篓，以及 macOS 顶部菜单栏「文件」菜单。

**Architecture:** 后端新增 `src-tauri/src/fileops.rs`（纯文件操作逻辑，不依赖 Tauri，用临时目录单测），复用 `staging::sidecars_of` 与强化后的 `staging::copy_file_atomic`（补 `sync_all` 和 `File::set_modified`）；引入 `trash` crate 处理系统废纸篓。`lib.rs` 增加薄命令层与 macOS 顶部「文件」菜单。前端新增 `src/favorites.ts`（持久化收藏夹）、`src/FileOpsDialogs.tsx`（目标选择器、确认框、NAS 永久删除二次确认），扩展 `FolderPanel.tsx`、`SendMenu.tsx`、`Grid.tsx`、`App.tsx`。

**Tech Stack:** Rust（std、`trash`、`serde`）、Tauri 2（菜单与事件）、React 19 + TS、Vitest。

**Spec:** `docs/superpowers/specs/2026-12-07-ingest-and-file-mgmt-design.md`（M2-A 部分）

## Global Constraints

- **无破坏性快捷键**：移动、复制、删除**一律不设快捷键**，只通过右键菜单、macOS 顶部菜单栏「文件」菜单及网格拖拽触发。
- **复用现有代码**：查找 `.xmp`/`.dop` 必须复用 `staging::sidecars_of`，不另写一份；文件原子复制复用 `staging::copy_file_atomic`（本计划 Task 1 为其补上 `sync_all()` 与 `File::set_modified` 保留原 mtime）。
- **整组原子（File Bundle）**：对任意照片的移动 / 复制 / 删除，必须把 `主文件 + 配对 JPG/ORI + .xmp + .dop` 打包成一组同步操作；跨卷移动时**等整组全部复制并核对大小后才删来源**，中途任一失败则清理目标新文件、整组保留在来源。
- **不静默覆盖**：目标目录重名时，整组统一加 `-2`、`-3`… 序号后缀（同时保持 `.xmp`/`.dop` 与主片新文件名匹配），或按用户选择跳过。
- **XMP 写入队列防竞争**：`marks.ts` 导出 `flushMarks(): Promise<void>` 等待写入队列清空；所有移动、复制、删除、重命名操作之前必须先 `await flushMarks()`，防止排队中的旧路径写入在原文件夹新建孤立 `.xmp`。
- **NAS / 无废纸篓删除**：本地盘使用 `trash` crate 的 macOS **`DeleteMethod::NsFileManager`**（禁用默认访达 AppleScript，避免权限弹窗及网络卷行为不确定）；进废纸篓失败**绝不静默退回永久删除**，后端返回仍留在原处的文件清单与已进废纸篓计数，前端弹出二次确认并醒目写明「无法恢复」（若有部分文件已进废纸篓一并说明），用户再次确认后才调用永久删除命令。
- **防索引错位与状态保持**：移动 / 删除完成后**绝不在原列表上直接删项**，必须以「操作后刷新」模式重新调用 `load(root, recursive, { refresh: true })`（新 `generation`、不写最近打开列表、不退出当前视图、恢复选中位置 `min(oldPos, newLen - 1)`）。
- **`⌘O` 防双触发**：顶部「文件」菜单保留 `⌘O`，删除 `App.tsx` 中的 `⌘O` 键盘监听，改为响应 `menu-action: "open-folder"` 事件。
- **未写回批次提醒**：重命名或删除文件夹前，检查 `staging::list_batches` 中是否有未写回批次的 `source_root` 位于该文件夹或其子目录下；若有，先弹窗提示。
- **重名序号统一**：文件管理与后续导卡统一使用 `-2`、`-3`… 序号后缀。
- **原片只读与不自行提交**：所有测试用临时目录或 `samples/` 下副本；未获用户指令不执行 `git commit`。
- 非交互 shell 先 `export PATH=/opt/homebrew/opt/rustup/bin:$PATH`。

## Review Focus

1. 跨卷移动中途失败（如目标目录只读或中途报错）：已复制到目标的新文件被清理，来源整组（含 `.xmp`/`.dop`）完好保留。→ Task 1 测试 `move_bundle_cross_device_rolls_back_on_error`。
2. 复制与跨卷移动保留原 mtime 且落盘 `sync_all`：目标文件 mtime 与源文件一致。→ Task 1 测试 `copy_preserves_mtime_and_bundle_renames_together`。
3. 目标重名整组改名一致性：`DSC_1.NEF` + `DSC_1.xmp` + `DSC_1.NEF.dop` 撞名后一起变成 `DSC_1-2.NEF` + `DSC_1-2.xmp` + `DSC_1-2.NEF.dop`（`.dop` 仍紧跟新文件名）。→ Task 1 测试 `copy_preserves_mtime_and_bundle_renames_together`。
4. 废纸篓失败不静默永久删除：模拟废纸篓不可用返回 `trash_failed` 列表且源文件仍在；只有显式调用 `delete_permanently` 才真正删除。→ Task 2 测试 `trash_failure_never_deletes_permanently`。
5. 重命名/删除文件夹前检测到未写回批次：`affected_batches` 命中精确目录与子目录。→ Task 2 测试 `affected_batches_matches_folder_and_descendants`。
6. 移动/删除后重新 `open_folder` 刷新 `generation` 并保持原选中位置，不出现缩略图/XMP 错位。→ Task 5 & Task 7 验证。

---

### Task 1: 补齐原子复制（`sync_all` + `set_modified`）与 File Bundle 复制/移动（`fileops.rs` 第一部分）

**Files:**
- Modify: `src-tauri/src/staging.rs`（将 `copy_file_atomic` 改为 `pub(crate)`，在 `rename` 前增加 `sync_all()` 与 `File::set_modified(src_mtime)`）
- Create: `src-tauri/src/fileops.rs`（含 `#[cfg(test)] mod tests`）
- Modify: `src-tauri/src/lib.rs`（`mod fileops;`）

**Interfaces:**
- Consumes: `staging::sidecars_of`、`staging::copy_file_atomic`。
- Produces:
  ```rust
  #[derive(Clone, Debug, PartialEq, Eq)]
  pub struct Bundle {
      pub primary: PathBuf,
      /// Paired JPG/ORI + `.xmp` + `.dop` (deduplicated, existing files only).
      pub companions: Vec<PathBuf>,
  }
  #[derive(Serialize, Clone, Debug)] #[serde(rename_all = "camelCase")]
  pub struct OpReport {
      pub succeeded: Vec<String>,
      pub skipped: Vec<String>,
      pub failed: Vec<(String, String)>,
  }
  #[derive(Deserialize, Clone, Copy, Debug, PartialEq, Eq)] #[serde(rename_all = "camelCase")]
  pub enum ConflictPolicy { Rename, Skip }

  pub fn collect_bundle(primary: &Path, paired_exts: &[String]) -> Bundle;
  pub fn plan_bundle_targets(bundle: &Bundle, dest_dir: &Path, policy: ConflictPolicy) -> Option<Vec<(PathBuf, PathBuf)>>;
  pub fn copy_bundles(bundles: &[Bundle], dest_dir: &Path, policy: ConflictPolicy) -> OpReport;
  pub fn move_bundles(bundles: &[Bundle], dest_dir: &Path, policy: ConflictPolicy) -> OpReport;
  ```
- 规则：
  - `collect_bundle`：主文件 + 同目录下 `<stem>.<ext>`（匹配 `paired_exts`，任意大小写）+ `staging::sidecars_of(primary)`，去重且只保留存在的文件。
  - `plan_bundle_targets`：若 `dest_dir` 下任一目标名已存在：`Skip` 返回 `None`；`Rename` 为整组寻找最小序号 `k >= 2`，使主文件 `<stem>-{k}.<ext>`、配对文件 `<stem>-{k}.<pext>`、`.xmp` `<stem>-{k}.xmp`、`.dop` `<stem>-{k}.<ext>.dop` 全部不存在。
  - `move_bundles`：
    - 若目标目录与源目录相同且不改名 → 跳过（`skipped`）。
    - 同卷（先尝试对主文件及每个伴随文件 `fs::rename`；若第一项报 `EXDEV` / 跨设备则走跨卷分支；为了保证同卷也原子，若任一伴随文件 rename 失败，回滚已 rename 的文件）。
    - 跨卷分支（也抽成可单测的内部函数 `move_bundle_via_copy`）：先用 `staging::copy_file_atomic` 复制整组所有文件到目标；全部成功后再逐个 `fs::remove_file` 删除源文件；若复制中途任一文件失败，删除本组已写入的目标新文件，保留全部源文件并返回错误。

- [ ] **Step 1: 写失败测试**：`collect_bundle_gathers_paired_and_sidecars`（`A.NEF` + `A.JPG` + `A.XMP` + `A.nef.DOP` → 1 主 + 3 伴随）；`copy_preserves_mtime_and_bundle_renames_together`（目标已有 `A.NEF` → 复制整组为 `A-2.NEF`、`A-2.JPG`、`A-2.xmp`、`A-2.NEF.dop`，且 mtime 与原文件一致）；`move_bundle_same_volume_moves_all_companions`；`move_bundle_cross_device_rolls_back_on_error`（通过 `move_bundle_via_copy` 让第二个伴随文件失败 → 目标干净无残留，源整组 4 个文件都在）；`skip_policy_skips_existing`。
- [ ] **Step 2:** `cargo test -p birdsville fileops` → FAIL。
- [ ] **Step 3: 实现** `staging.rs` 补 `sync_all` + `set_modified`，并实现 `fileops.rs` 第一部分。
- [ ] **Step 4:** `cargo test -p birdsville fileops && cargo test -p birdsville staging && cargo clippy --all-targets` → PASS。

---

### Task 2: 文件夹操作、未写回批次检测、废纸篓与显式永久删除（`fileops.rs` 第二部分）

**Files:**
- Modify: `src-tauri/Cargo.toml`（添加 `trash = "5"`）
- Modify: `src-tauri/src/fileops.rs`

**Interfaces:**
- Consumes: Task 1 的 `Bundle`；`staging::list_batches`。
- Produces:
  ```rust
  #[derive(Serialize, Debug)] #[serde(rename_all = "camelCase")]
  pub struct PartialTrashFailure {
      pub label: String,
      /// Files still remaining on disk that failed to move to trash.
      pub remaining: Vec<String>,
      /// How many companion/primary files in this bundle were already moved to trash before failure.
      pub partial_trashed: usize,
      pub error: String,
  }
  #[derive(Serialize, Debug)] #[serde(rename_all = "camelCase")]
  pub struct TrashReport {
      pub trashed: Vec<String>,
      /// Bundles whose OS trash failed — never auto-deleted.
      pub need_permanent: Vec<PartialTrashFailure>,
  }
  pub fn create_folder(parent: &Path, name: &str) -> io::Result<PathBuf>;
  pub fn rename_folder(folder: &Path, new_name: &str) -> io::Result<PathBuf>;
  pub fn count_files_in_folder(folder: &Path) -> usize; // 永久删除文件夹确认框显示文件数
  pub fn affected_batches(workspace: &Path, folder: &Path) -> Vec<String>; // 命中该目录或其子目录的未写回批次名
  pub fn trash_bundles(bundles: &[Bundle]) -> TrashReport;
  pub fn delete_paths_permanently(paths: &[PathBuf]) -> OpReport;
  pub fn trash_folder(folder: &Path) -> Result<(), String>; // macOS 用 DeleteMethod::NsFileManager；失败返回错误原因，不永久删除
  pub fn delete_folder_permanently(folder: &Path) -> io::Result<()>;
  ```
- 规则：
  - `validate_folder_name`：拒绝空名、`.`、`..`、含 `/` `\` `:` `\0` 或控制字符的名称（返回 `InvalidInput`）。
  - `trash_bundles` / `trash_folder`：在 macOS 上通过 `trash::TrashContext` + `TrashContextExtMacos::set_delete_method(DeleteMethod::NsFileManager)` 执行（抽成可注入函数 `trash_with` 以便单元测试模拟全部失败与部分失败）；失败时**绝不调用 `remove_file`**，检查该组哪些文件仍留在磁盘上，仅把仍存在的文件放入 `remaining`，并记下 `partial_trashed`。
  - `affected_batches`：调用 `staging::list_batches(workspace)`，筛选 `!b.broken` 且 `b.source_root` 等于 `folder` 或位于 `folder` 之下（按路径组件前缀匹配，避免 `/a/b` 误匹配 `/a/bc`）。

- [ ] **Step 1: 写失败测试**：`create_and_rename_folder_validates_names`（非法名拒绝、正常新建与重命名成功、重名拒绝）；`affected_batches_matches_folder_and_descendants`（命中本身与子目录，不误匹配同前缀兄弟目录 `/a/bc`）；`trash_failure_never_deletes_permanently`（注入返回 Err 的 trash 函数 → `need_permanent` 非空且源整组文件完好）；`delete_bundles_permanently_removes_whole_bundle`。
- [ ] **Step 2:** `cargo test -p birdsville fileops` → FAIL。
- [ ] **Step 3: 实现** 上述函数。
- [ ] **Step 4:** `cargo test -p birdsville fileops && cargo clippy --all-targets` → PASS。

---

### Task 3: Tauri 命令与 macOS 顶部「文件」菜单栏

**Files:**
- Modify: `src-tauri/src/lib.rs`、`src/api.ts`

**Interfaces:**
- Consumes: Task 1–2；`Thumbs::path`；`scanner::Entry::sidecars`（由前端或后端传入配对扩展名）。
- Produces（Rust 命令 + `api.ts` 同名 camelCase 封装）：
  - `folder_create(parent: String, name: String) -> Result<String, String>`
  - `folder_rename(path: String, new_name: String) -> Result<String, String>`
  - `folder_trash(path: String) -> Result<usize, String>`（成功返回 `Ok(0)`；失败返回 `Err(reason)`，前端再查 `folder_file_count` 展示二次确认）
  - `folder_file_count(path: String) -> Result<usize, String>`
  - `folder_delete_permanently(path: String) -> Result<(), String>`
  - `folder_affected_batches(workspace: String, path: String) -> Result<Vec<String>, String>`
  - `photos_move(generation: u64, items: Vec<(u32, Vec<String>)>, dest: String, policy: ConflictPolicy) -> Result<OpReport, String>`
  - `photos_copy(generation: u64, items: Vec<(u32, Vec<String>)>, dest: String, policy: ConflictPolicy) -> Result<OpReport, String>`
  - `photos_trash(generation: u64, items: Vec<(u32, Vec<String>)>) -> Result<TrashReport, String>`
  - `paths_delete_permanently(paths: Vec<String>) -> Result<OpReport, String>`（精确删除 `need_permanent.remaining` 中仍留在原处的文件）
  - `set_file_menu_enabled(has_selection: bool)`：动态启用/禁用顶部「文件」菜单里的「移动到…」「复制到…」「移入废纸篓」。
- macOS 顶部菜单栏（`lib.rs` `.setup` 中构建）：
  - 保留标准 App / Edit / Window 菜单，在「文件（File）」子菜单中添加：
    - 打开文件夹…（`⌘O`，发事件 `menu-action: "open-folder"`）
    - 分隔线
    - 移动到…（**无快捷键**，发事件 `menu-action: "move-photos"`）
    - 复制到…（**无快捷键**，发事件 `menu-action: "copy-photos"`）
    - 移入废纸篓（**无快捷键**，发事件 `menu-action: "trash-photos"`）

- [ ] **Step 1:** 在 `lib.rs` 实现命令、顶部菜单构建与 `on_menu_event` 转发；在 `api.ts` 添加对应 TypeScript 类型与包装函数。
- [ ] **Step 2:** `cargo test && cargo clippy --all-targets && pnpm build` → 全部通过且零警告。

---

### Task 4: 前端：收藏夹与左侧目录树管理

**Files:**
- Create: `src/favorites.ts`、`src/favorites.test.ts`
- Modify: `src/panels/FolderPanel.tsx`、`src/App.tsx`、i18n 三份

**Interfaces:**
- Consumes: Task 3 的 `folderCreate` / `folderRename` / `folderTrash` / `folderDeletePermanently` / `folderAffectedBatches` / `reveal`；`existingDirs`。
- Produces:
  ```ts
  // favorites.ts（localStorage key: "bv.favorites"）
  export interface Favorite { path: string; name: string }
  export function useFavorites(): Favorite[];
  export function addFavorite(path: string, name?: string): void;
  export function removeFavorite(path: string): void;
  export function moveFavorite(path: string, dir: -1 | 1): void;
  export function isFavorite(path: string): boolean;
  export function renameFavoritePrefix(oldPath: string, newPath: string): void;
  ```
- 行为：
  - `FolderPanel` 顶部新增「收藏夹」区块（有收藏时显示，点击直接打开，不可用时灰显，右键可上移/下移/移除）。
  - 目录树任意非卷根文件夹右键菜单（复用 `ContextMenu`）：
    - 加入收藏夹 / 移出收藏夹
    - 新建子文件夹…
    - 重命名…（执行前先查 `folderAffectedBatches`，有未写回批次先弹窗确认）
    - 移入废纸篓…（先查 `folderAffectedBatches`；若 `folderTrash` 失败，弹出「无法恢复」二次确认，确认后才调 `folderDeletePermanently`）
    - 在访达中显示 / 复制路径
  - 重命名/删除的若是当前打开的目录（或其上级），通知 `App.tsx` 更新当前路径并重新 `load`（删除当前目录则回到默认页）；同时调用 `renameFavoritePrefix` 和 `recent.ts` 的 `renameRecentPrefix` 同步更新收藏夹与最近打开列表。
  - 文件夹永久删除二次确认框显示 `folderFileCount`（如「将永久删除文件夹 `<name>` 及其中的 N 个文件，无法恢复」）。

- [ ] **Step 1:** 写 `src/favorites.test.ts`（添加去重、移除、排序、`renameFavoritePrefix` 更新子路径）→ `pnpm test` → FAIL。
- [ ] **Step 2:** 实现 `src/favorites.ts` → `pnpm test` → PASS。
- [ ] **Step 3:** 在 `FolderPanel.tsx` 接入收藏夹区块、文件夹右键菜单与新建/重命名/删除弹窗。
- [ ] **Step 4:** `pnpm test && pnpm build` → PASS。

---

### Task 5: 前端：照片移动 / 复制 / 移入废纸篓与顶部「文件」菜单

**Files:**
- Create: `src/FileOpsDialogs.tsx`
- Modify: `src/SendMenu.tsx`、`src/App.tsx`、i18n 三份

**Interfaces:**
- Consumes: Task 3 的 `photosMove` / `photosCopy` / `photosTrash` / `photosDeletePermanently` / `setFileMenuEnabled`；Task 4 的 `useFavorites`；`recent.ts` 的 `useRecent`。
- 行为：
  - **右键菜单（`SendMenu.tsx`）**：增加「移动到…」「复制到…」「移入废纸篓」（**不显示任何快捷键**）。
  - **顶部「文件」菜单（`App.tsx`）**：删除 `App.tsx` 原有的 `⌘O` 键盘监听，改为统一响应 `menu-action: "open-folder"` 事件；选中状态变化时调用 `setFileMenuEnabled(targets(sel).length > 0)`。
  - **XMP 写入队列同步（`marks.ts`）**：导出 `flushMarks(): Promise<void>`；所有移动 / 复制 / 删除 / 重命名操作执行前先 `await flushMarks()`；在 `marks.test.ts` 中写测试验证「改标记后立即 `flushMarks()` 再移动，XMP 跟着照片走、原位置无残留」。
  - **目标选择对话框（`FileOpsDialogs.tsx`）**：
    - 列出收藏夹 + 最近打开的文件夹 + 「浏览其他文件夹…」（`open({ directory: true })`）。
    - 重名处理选项：自动加序号（默认）/ 跳过。
    - 提示小字：「移动后，Lightroom / DxO 中指向原路径的记录会显示找不到文件，SuperPicky 的选鸟结果也不会跟着移动。」
  - **删除确认与 NAS 永久删除二次确认**：
    - 第一步确认：「将 N 张照片（含配对与附属文件）移入废纸篓？」
    - 若 `photosTrash` 返回 `needPermanent.length > 0`（如 NAS 无废纸篓或失败），**不自动删**，弹出红色警告二次确认框：「以下 N 项无法移入废纸篓，是否永久删除？**此操作无法恢复。**」（若有 `partialTrashed > 0`，明确提示「其中已有 M 个文件进入废纸篓」），确认后仅对 `remaining` 路径调用 `pathsDeletePermanently`。
  - **完成后刷新（防索引错位与状态保持）**：
    - `load(path, rec, opts?: { refresh?: boolean; keepPos?: number })`：`refresh: true` 时不写最近打开列表、不退出当前视图（单张/对比在条目足够时保留），并把选中位置恢复到 `Math.min(keepPos, newEntries.length - 1)`。
    - 同时刷新目标/源文件夹在 `FolderPanel` 中的计数（或触发树刷新版本号）。

- [ ] **Step 1:** 实现 `src/FileOpsDialogs.tsx`（目标选择器、确认框、NAS 永久删除二次确认、结果/错误提示条）。
- [ ] **Step 2:** 更新 `SendMenu.tsx` 和 `App.tsx`（右键入口、顶部「文件」菜单事件监听与启用状态同步、操作后重列目录并保持选中位置）。
- [ ] **Step 3:** `pnpm test && pnpm build` → PASS。

---

### Task 6: 前端：网格拖拽照片到左侧目录树 / 收藏夹 + 三份 i18n

**Files:**
- Modify: `src/Grid.tsx`、`src/panels/FolderPanel.tsx`、`src/App.tsx`、`src/i18n/locales/zh-CN.json`、`zh-TW.json`、`en.json`

**Interfaces:**
- 行为：
  - `Grid.tsx` 照片卡片支持 HTML5 Drag（`draggable`）：
    - 若拖动的照片已在当前多选中，则拖动整个多选 `targets(sel)`；若不在，先单选它再拖。
    - 自定义拖拽载荷 `application/x-birdsville-indices`（存选中下标列表）与轻量拖拽提示。
  - `FolderPanel.tsx` 的每个文件夹行和收藏夹行作为 Drop Target：
    - `onDragOver` 高亮边框；显示「移动到 `<文件夹名>`」（按住 `⌥` 显示「复制到 `<文件夹名>`」）。
    - `onDrop` 调用 `App.tsx` 的 `onDropPhotos(indices, targetPath, e.altKey ? "copy" : "move")`，走与 Task 5 相同的整组移动/复制与重列目录刷新逻辑。
  - 补全简体、繁体、英文三份 i18n 文案。

- [ ] **Step 1:** 实现网格拖拽与 `FolderPanel` 拖放高亮与回调。
- [ ] **Step 2:** 补全三份 i18n 文案；确认 `ShortcutBar.tsx` 不含移动/复制/删除快捷键。
- [ ] **Step 3:** `pnpm test && pnpm build && cargo test && cargo clippy --all-targets` → 全部通过。

---

### Task 7: 副本端到端验证（全部在 `samples/` 副本上）

- [ ] **Step 1:** 在 `samples/` 下准备 `samples/fileops-test/`（复制 4 张 NEF + 1 张配对 JPG + 1 个 `.xmp` + 1 个 `.dop`，含子文件夹 `A` 和 `B`）。
- [ ] **Step 2:** `pnpm tauri build --no-bundle`，启动打开 `samples/fileops-test/`：
  - 验证文件夹右键新建子文件夹、重命名、收藏夹添加/跳转/移除。
  - 验证选中带配对 JPG + `.xmp` + `.dop` 的照片 → 右键「移动到…」到子文件夹 `B` → 4 个文件一起移动、原目录重列后选中位置不乱、缩略图与星级正常。
  - 验证同名复制 → 整组自动改名为 `-2` 且 mtime 保留。
  - 验证拖拽多选照片到左侧文件夹（真机实测 HTML5 拖拽是否有效，确认 `tauri.conf.json` 的 `dragDropEnabled` 不拦截网页内部拖拽；普通拖动=移动，按住 `⌥` 拖动=复制）。
  - 验证顶部菜单栏「文件 → 移动到… / 复制到… / 移入废纸篓」可用且无选中时灰显；按 `⌘O` 只弹出一个选目录窗口（不双触发）。
  - 验证本地移入废纸篓（检查系统废纸篓内整组文件都在）；**在 NAS 上用测试空文件（非照片）验证**：弹出「无法恢复」二次确认框，绝不直接静默删除。
  - 验证文件夹存在未写回工作区批次时，重命名/删除前弹出提醒。
- [ ] **Step 3:** 截图（`screencapture -x -o -l<窗口号>`）：收藏夹 + 文件夹右键、移动目标弹窗、顶部「文件」菜单。
- [ ] **Step 4:** 更新 `docs/PROGRESS.md` 和 `CLAUDE.md`（不执行 `git commit`，交用户试用和 Claude 审核）。
