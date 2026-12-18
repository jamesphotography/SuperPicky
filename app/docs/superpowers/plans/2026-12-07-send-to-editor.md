# 发送到编辑器 + 临时工作区 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 右键 / 工具栏 / ⌘E 把选中的照片发送到用户设定的编辑器；慢盘先复制到本地批次文件夹，修完手动"写回"成果（`_bv`）和 `.dop`，然后删除批次。

**Architecture:** 后端新模块 `src-tauri/src/staging.rs`：纯文件逻辑（批次清单、复制、分类、写回计划、执行），不依赖 Tauri，用临时目录做单元测试。`src-tauri/src/editors.rs`：默认编辑器和 `open -a`。`lib.rs` 只加薄命令层。前端：`settings.ts` 存编辑器列表和工作区设置，`drives.ts` 提供"是否慢盘"，`src/sendto.ts` 负责发送和批次列表，`src/Batches.tsx` 是工作区面板和写回确认。

**Tech Stack:** Rust（std、serde_json、libc），Tauri 2 事件，React 19 + TS。

**Spec:** `docs/superpowers/specs/2026-12-07-workspace-design.md`（前置：`2026-12-07-multi-select-design.md`，先完成多选计划）

> 命名：代码里叫 **staging / batch**，不要叫 workspace。`src/Workspace.tsx` 已经是布局组件。

## Global Constraints

- 默认工作区 `~/Pictures/Birdsville/`；可在设置中改。
- 慢盘阈值 **100 MB/s**：最近测速 < 100 → 走工作区；网络盘未测速 → 走工作区；本地盘未测速 → 直接打开。设置"使用工作区：自动（默认）/ 总是 / 从不"。
- 一次发送只要有一张来自慢盘，整批走工作区。
- 成果文件名：`<stem>_bv.<ext>`，重名依次 `_bv-2`、`_bv-3`…；**绝不覆盖成果**。
- `.dop`：原名写回原片旁；NAS 上的 `.dop` 若在发送后变了（或发送时不存在、现在存在），默认不覆盖，需用户勾选。
- 不写回：清单上的 RAW 副本、任何 `.xmp`、清单文件、隐藏 / 临时文件（`.` 开头、`~` 结尾）。
- 所有写入：同目录下 `.` 开头的临时名 → 核对大小 → rename。
- 写回全部成功才删除批次（直接删，不进回收站）；有失败就保留，重试跳过已写的。
- 编辑器按 `.app` 路径保存并用 `open -a <路径>` 打开；默认 `DxO PhotoLab 10` = `/Applications/DXOPhotoLab10.app`，`Photoshop 2027` = `/Applications/Adobe Photoshop 2027/Adobe Photoshop 2027.app`，不存在则不加入。
- 快捷键：⌘E 第一个编辑器，⌘⌥E 第二个；同步 `ShortcutBar.tsx` 和三种语言 i18n。
- 用户照片文件夹只读：所有测试用 `samples/` 下的副本，并把模式设为"总是"。
- 不自行提交（用户规则：构建 + 截图 → 用户试用 → 用户要求时才提交）。
- 解析清单按不可信输入处理：解析失败 = 损坏批次，不 panic。
- 非交互 shell 先 `export PATH=/opt/homebrew/opt/rustup/bin:$PATH`。

## Review Focus

1. NAS 在复制或写回途中断开：报错、批次保留，重试只写剩下的。→ Task 3 测试 `write_back_resumes_after_failure`。
2. NAS 上已有同名 `_bv` 文件（上一轮写回过）：得到 `_bv-2`，原文件不变。→ Task 2 测试 `bv_name_never_overwrites`。
3. 写回中途退出 App：清单里的 `written` 已逐个落盘；残留的 `.` 临时文件不显示、重试时覆盖。→ Task 3 测试 `written_persisted_per_file`。
4. 批次被用户手动清空或清单被改坏：显示"损坏"，不能写回也不会误删。→ Task 1 测试 `list_marks_broken_batch`。
5. 递归浏览时选了不同子文件夹、文件名含中文和空格：批次保留子目录，成果写回对应子目录。→ Task 1 测试 `create_batch_keeps_subfolders` + Task 2 测试 `plan_maps_subfolders`。

---

### Task 1: 批次清单与发送复制（`staging.rs` 第一部分）

**Files:**
- Create: `src-tauri/src/staging.rs`（含 `#[cfg(test)] mod tests`，临时目录照 `scanner.rs` 的 `std::env::temp_dir().join(format!("bv-staging-{name}-{}", std::process::id()))` 写法）
- Modify: `src-tauri/src/lib.rs`（`mod staging;`）

**Interfaces:**
- Produces:
  ```rust
  pub const MANIFEST: &str = ".birdsville-batch.json";
  #[derive(Serialize, Deserialize, Clone)] #[serde(rename_all = "camelCase")]
  pub struct Manifest { pub version: u32 /*=1*/, pub source_root: PathBuf, pub editor: String, pub created_ms: u64,
                        pub files: Vec<FileRec>, pub written: Vec<String> /*已写回的批次内相对路径*/ }
  #[derive(Serialize, Deserialize, Clone)] #[serde(rename_all = "camelCase")]
  pub struct FileRec { pub rel: String /*'/' 分隔*/, pub size: u64, pub mtime_ms: u64,      // 批次里副本的状态
                       pub src_size: u64, pub src_mtime_ms: u64 }                           // 发送时来源文件的状态
  pub fn sidecars_of(primary: &Path) -> Vec<PathBuf>; // 同目录下 <stem>.xmp（任意大小写）和 <文件名>.dop（任意大小写）
  pub fn create_batch(workspace: &Path, label: &str, source_root: &Path, editor: &str,
                      files: &[PathBuf] /*绝对路径：主文件 + sidecars*/, cancel: &AtomicBool,
                      progress: &mut dyn FnMut(u64, u64)) -> io::Result<PathBuf>;
  pub fn read_manifest(batch: &Path) -> Option<Manifest>;
  pub fn save_manifest(batch: &Path, m: &Manifest) -> io::Result<()>; // 临时名 + rename
  #[derive(Serialize)] #[serde(rename_all = "camelCase")]
  pub struct BatchInfo { pub path: String, pub name: String, pub source_root: Option<String>, pub editor: Option<String>,
                         pub created_ms: u64, pub photos: usize, pub outputs: usize, pub bytes: u64, pub broken: bool }
  pub fn list_batches(workspace: &Path) -> Vec<BatchInfo>;
  pub fn free_bytes(path: &Path) -> io::Result<u64>; // macOS: libc::statvfs，f_bavail*f_frsize；其他平台返回 u64::MAX
  ```
- 规则：批次目录 = `workspace/<清理后的 label>`，已存在则加 ` 2`、` 3`；label 里的 `/ : \0` 和控制字符换成 `-`，长度截到 80 字符。文件在批次里的路径 = 相对 `source_root` 的路径（不在 `source_root` 下的文件返回 `InvalidInput`）。`photos` = 清单中非 sidecar（扩展名不是 xmp/dop）的文件数；`outputs` = Task 2 `classify` 的成果数。取消时删除整个半成品批次并返回 `ErrorKind::Interrupted`。

- [ ] **Step 1: 写失败测试**：`create_batch_keeps_subfolders`（源 `a/鸻 1/DSC_1.NEF` + `b/DSC_2.NEF` + `a/鸻 1/DSC_1.xmp` + `a/鸻 1/DSC_1.NEF.dop`，批次中路径相同、大小相同，清单 4 条、`src_size` 正确）；`label_sanitised_and_deduped`（label `"2026-12-07 1530 a/b"` 两次 → `…a-b` 和 `…a-b 2`）；`cancel_removes_batch`；`sidecars_found_any_case`（`DSC_1.XMP`、`DSC_1.nef.DOP`）；`list_marks_broken_batch`（批次目录里清单是 `{oops` → `broken: true`）；`file_outside_root_rejected`。
- [ ] **Step 2:** `cargo test -p birdsville staging` → FAIL。
- [ ] **Step 3: 实现** 上面的函数。复制：目标目录下 `.bv-tmp-<name>` → `std::fs::copy` → 比较大小 → rename；用 1 MiB 块自写复制循环以便报进度和检查 `cancel`。
- [ ] **Step 4:** `cargo test -p birdsville staging` → PASS；`cargo clippy --all-targets` 无警告。

### Task 2: 成果分类与写回计划（`staging.rs` 第二部分）

**Files:**
- Modify: `src-tauri/src/staging.rs`

**Interfaces:**
- Consumes: Task 1 的 `Manifest`、`FileRec`。
- Produces:
  ```rust
  #[derive(Serialize, Clone, PartialEq, Debug)] #[serde(rename_all = "camelCase")]
  pub enum ItemKind { Output, Dop { conflict: bool } }
  #[derive(Serialize, Clone, Debug)] #[serde(rename_all = "camelCase")]
  pub struct WriteItem { pub rel: String /*批次内*/, pub to: PathBuf, pub kind: ItemKind, pub size: u64, pub done: bool }
  pub fn classify(batch: &Path, m: &Manifest) -> io::Result<Vec<(String, u64)>>; // 成果和需写回 .dop 的 (rel, size)
  pub fn bv_name(dir: &Path, file_name: &str) -> PathBuf;
  pub fn plan_writeback(batch: &Path, m: &Manifest, source_root: &Path) -> io::Result<Vec<WriteItem>>;
  ```
- 分类：递归走批次（深度 ≤ 8，条目 ≤ 10000），跳过 `.` 开头、`~` 结尾、扩展名 `xmp`（不分大小写）和清单。`.dop`：不在清单上 → 写回；在清单上且大小或 mtime 与 `FileRec.size/mtime_ms` 不同 → 写回；其余清单上的文件不写回。
- `bv_name`：`DSC_1_DxO.jpg` → `DSC_1_DxO_bv.jpg`；无扩展名 → `name_bv`；存在则 `_bv-2`…（上限 999，超过返回最后一个候选让写入时报错）。
- 冲突：`.dop` 目标存在且（清单里没有这个 `.dop` 的记录，或目标当前大小/mtime ≠ `src_size/src_mtime_ms`）→ `conflict: true`。
- `done` = `rel` 在 `m.written` 中。

- [ ] **Step 1: 写失败测试**：`classify_finds_new_files`（批次里新增 `x/DSC_1_DxO.jpg`、`DSC_1.psd`、`.DS_Store`、`DSC_1.xmp`、`tmp~` → 只有前两个）；`dop_changed_is_written`（清单里的 `.dop` 被改大 → 出现；未改 → 不出现）；`bv_name_never_overwrites`（目标已有 `a_bv.jpg` → `a_bv-2.jpg`）；`plan_maps_subfolders`（`鸻 1/DxO/a.jpg` → `<root>/鸻 1/DxO/a_bv.jpg`）；`dop_conflict_detected`（发送后改了源 `.dop` → `conflict: true`；未改 → false）。
- [ ] **Step 2:** 跑测试 → FAIL。
- [ ] **Step 3:** 实现。
- [ ] **Step 4:** 跑测试 → PASS；clippy 干净。

### Task 3: 执行写回、放弃批次（`staging.rs` 第三部分）

**Files:**
- Modify: `src-tauri/src/staging.rs`

**Interfaces:**
- Produces:
  ```rust
  #[derive(Serialize)] #[serde(rename_all = "camelCase")]
  pub struct WriteReport { pub written: Vec<String>, pub failed: Vec<(String, String)>, pub skipped_conflicts: Vec<String>, pub removed: bool }
  pub fn write_back(batch: &Path, source_root: &Path, overwrite: &HashSet<String> /*用户勾选覆盖的 .dop rel*/) -> io::Result<WriteReport>;
  pub fn discard(batch: &Path) -> io::Result<()>; // 只删除含合法清单的目录；无清单的目录返回 InvalidInput
  ```
- 行为：`plan_writeback` → 跳过 `done` 和未勾选的冲突项 → 每项写到 `to` 的同目录临时名 `.bv-tmp-<name>`、核对大小、rename（`.dop` 允许覆盖，成果目标若刚好被占用则重新 `bv_name`）→ 每成功一项就把 `rel` 加入 `written` 并 `save_manifest`。没有失败、没有被跳过的冲突、且成果+`.dop` 至少一项已写 → `remove_dir_all(batch)`，`removed: true`。成果为 0 时不删除，返回空报告。

- [ ] **Step 1: 写失败测试**：`write_back_copies_and_removes`；`written_persisted_per_file`（让第二项失败：目标目录换成同名文件 → 清单里 `written` 含第一项，批次还在）；`write_back_resumes_after_failure`（修复后重跑 → 只写第二项，然后删除批次）；`conflict_skipped_unless_overwrite`；`zero_outputs_keeps_batch`；`discard_refuses_non_batch`。
- [ ] **Step 2:** 跑测试 → FAIL。
- [ ] **Step 3:** 实现。
- [ ] **Step 4:** 跑测试 → PASS；clippy 干净。

### Task 4: 编辑器与 Tauri 命令

**Files:**
- Create: `src-tauri/src/editors.rs`
- Modify: `src-tauri/src/lib.rs`、`src-tauri/src/marks.rs`（加 `pub fn xmp_path(&self, generation: u64, idx: usize) -> Option<PathBuf>`）、`src/api.ts`

**Interfaces:**
- Consumes: Task 1–3；`Thumbs::path(generation, idx)`。
- Produces（Rust）：
  ```rust
  #[derive(Serialize, Deserialize, Clone)] pub struct Editor { pub name: String, pub path: String }
  pub fn defaults() -> Vec<Editor>;                       // 上面两项中存在的
  pub fn open_with(app: &Path, files: &[PathBuf]) -> io::Result<()>; // macOS: Command::new("open").arg("-a").arg(app).args(files)；其他平台 Unsupported
  pub fn display_name(app: &Path) -> String;               // .app 去掉扩展名的文件名
  ```
- 命令（`api.ts` 同名包装，camelCase）：
  - `editor_defaults() -> Vec<Editor>`；`editor_name(path) -> String`
  - `default_staging_dir() -> String`（`$HOME/Pictures/Birdsville`）
  - `send_to_editor(generation, indices: Vec<u32>, root: String, app: String, editor: String, staged: bool, workspace: String, label: String) -> Result<Option<String>, String>`：`staged=false` → 直接 `open_with` 主文件，返回 `None`；`true` → 收集主文件 + `sidecars_of`（xmp 优先用 `marks::Store::xmp_path`），检查 `free_bytes(workspace) > 总大小 + 256 MiB`（否则错误 `"noSpace:<需要>:<可用>"`），`spawn_blocking` 里 `create_batch`，进度通过事件 `send-progress { done, total }` 发出（≤ 10 次/秒），完成后 `open_with` 副本，返回批次路径。同一时间只允许一个发送（`AtomicBool`，忙时错误 `"busy"`）。
  - `send_cancel()`
  - `batches_list(workspace) -> Vec<BatchInfo>`
  - `batch_plan(batch, source_root: Option<String>) -> Result<Vec<WriteItem>, String>`：来源目录不存在时错误 `"sourceMissing"`。
  - `batch_write_back(batch, source_root: Option<String>, overwrite: Vec<String>) -> Result<WriteReport, String>`
  - `batch_discard(batch) -> Result<(), String>`
  - `reveal(path)`：`open -R <path>`
- `editors.rs` 测试：`display_name_strips_app`；`defaults_only_existing`（把路径表做成参数化的内部函数 `defaults_from(&[(&str,&str)])` 来测）。

- [ ] **Step 1:** 写 `editors.rs` 的失败测试 → 跑 → FAIL。
- [ ] **Step 2:** 实现 `editors.rs`、`marks::Store::xmp_path`、命令和 `api.ts` 包装；`generate_handler!` 注册。
- [ ] **Step 3:** `cargo test && cargo clippy --all-targets && pnpm build` → 全部通过。

### Task 5: 前端：设置、慢盘判断、发送入口

**Files:**
- Modify: `src/settings.ts`、`src/drives.ts`、`src/panels/FolderPanel.tsx`、`src/App.tsx`、`src/Grid.tsx`、`src/Filmstrip.tsx`、`src/Loupe.tsx`/`src/Compare.tsx`（右键）、`src/ShortcutBar.tsx`、i18n 三份
- Create: `src/sendto.ts`、`src/ui/ContextMenu.tsx`、`src/SendMenu.tsx`、`src/EditorsSettings.tsx`、`src/sendto.test.ts`

**Interfaces:**
- Consumes: Task 4 的 api 包装；多选计划的 `Selection`、`targets`、`contextPick`、`onContext(idx, x, y)`。
- Produces:
  ```ts
  // settings.ts
  editors: Editor[] | null;          // null = 首次启动，用 editorDefaults() 填入后保存
  stagingDir: string | null;         // null = defaultStagingDir()
  stagingMode: "auto" | "always" | "never";
  // drives.ts（从 FolderPanel 移来 rootOf / isSlow，FolderPanel 改为调用这里）
  export function registerRoots(roots: FolderNode[]): void;
  export function driveRootOf(path: string): FolderNode | undefined;
  export function isSlow(root: FolderNode | undefined, mbps: number): boolean; // 现有语义，阈值做参数
  export const STAGING_MBPS = 100;
  // sendto.ts
  export function needsStaging(paths: string[], mode: Settings["stagingMode"]): boolean; // always→true，never→false，auto→任一 isSlow(driveRootOf(p), STAGING_MBPS)
  export function batchLabel(now: Date, root: string): string; // "2026-12-07 1530 <root 的最后一级名>"
  export async function sendTo(editor: Editor, generation: number, indices: number[], root: string, entries: Entry[]): Promise<void>;
  export function useSendProgress(): { done: number; total: number } | null;
  ```
- `sendto.test.ts`：`batchLabel(new Date(2026,11,7,15,30), "/Volumes/NAS/2026/鸻鹬") === "2026-12-07 1530 鸻鹬"`；`needsStaging` 三种模式（`registerRoots` 注入一个 network 根，未测速 → auto 为 true；本地根未测速 → false）。

- [ ] **Step 1:** 写 `sendto.test.ts` → `pnpm test` → FAIL。
- [ ] **Step 2:** 实现 `drives.ts` 迁移（FolderPanel 行为不变）、`sendto.ts`。
- [ ] **Step 3:** `ContextMenu`（定位在鼠标处、Esc / 外部点击关闭、超出窗口时翻转）和 `SendMenu`（"发送到 ▸"子菜单，列出 `settings.editors`；路径失效的项灰显，用启动时和打开菜单时的 `existingDirs` 结果判断）。网格、胶片条、单张、对比的 `onContext` 打开它；工具栏加"发送到"按钮（`Send` 图标）弹出同一列表。
- [ ] **Step 4:** ⌘E / ⌘⌥E：在 `App.tsx` 键盘处理里、`metaKey` 早退之前处理，发送 `targets(sel)` 到第 0 / 1 个编辑器。发送中显示进度条（可取消）；成功走工作区后显示提示条：批次位置 +"复制路径""在访达中显示"；错误 `noSpace`、`busy` 给出翻译后的说明。
- [ ] **Step 5:** `EditorsSettings`：设置弹窗里新增"编辑器"一节——列表（名称可编辑、上下移动、删除；路径失效的项标红并提示"找不到，请重新选择"，点它可重新选 `.app`）、"添加…"（`open({ filters: [{ name: "App", extensions: ["app"] }], defaultPath: "/Applications" })`，名称取 `editorName`）；"工作区位置"（显示路径，"更改…"用目录选择框；有未写回批次时禁用并说明原因）；"使用工作区"三段选择。
- [ ] **Step 6:** 快捷键栏（网格、单张、对比都加 `[[`${MOD}E`, `${MOD}⌥E`], "sendTo", "items"]` 和 `@rightClick`）与 i18n。
- [ ] **Step 7:** `pnpm test && pnpm build` → PASS。

### Task 6: 前端：工作区面板与写回

**Files:**
- Create: `src/Batches.tsx`
- Modify: `src/App.tsx`（工具栏按钮 + 角标）、`src/panels/GridPanel.tsx`（来源文件夹提示）、`src/sendto.ts`（`useBatches()`：启动、发送后、写回 / 放弃后、窗口获得焦点时刷新）、i18n 三份

**Interfaces:**
- Consumes: Task 4 的 `batchesList` / `batchPlan` / `batchWriteBack` / `batchDiscard` / `reveal`；Task 5 的 settings。
- Produces: `export function useBatches(): { batches: BatchInfo[]; refresh(): void }`。

- [ ] **Step 1:** 工具栏"工作区"按钮（`Inbox` 图标），未写回批次数作角标，0 时不显示按钮。弹出列表：时间、来源文件夹、编辑器、照片数、成果数、占用空间；按钮"写回""在访达中显示""放弃"。损坏批次只有"在访达中显示"。
- [ ] **Step 2:** 写回确认对话框：调用 `batchPlan`，表格"批次内文件 → 目标路径"（`done` 的标为已写回），冲突的 `.dop` 行带默认不勾选的"覆盖"复选框和警告文字；成果为 0 时显示"没找到修好的文件（可能还没导出，或存到了批次外面）"，不提供写回按钮。`sourceMissing` → 显示原路径并提供"选择来源文件夹…"，选好后以该路径重新 `batchPlan`。
- [ ] **Step 3:** 执行 `batchWriteBack`，显示报告；有失败时列出并提供"重试"。成功且当前打开的文件夹是来源文件夹（或其上级、开了"包含子文件夹"）→ 重新 `load`。
- [ ] **Step 4:** "放弃"二次确认；`outputs > 0` 时确认文字为"有 N 个修好的文件将被删除"。
- [ ] **Step 5:** `GridPanel` 标题旁：当前文件夹有来源于它的未写回批次时显示"N 批待写回"，点击打开工作区弹窗。
- [ ] **Step 6:** `pnpm build && cargo clippy --all-targets` → 通过。

### Task 7: 端到端验证（全部在副本上）

- [ ] **Step 1:** 在 `samples/` 下建 `samples/send-test/`（复制几张 NEF，其中一个子文件夹带中文和空格）。设置"使用工作区：总是"，工作区位置改成 `samples/send-staging/`。
- [ ] **Step 2:** `pnpm tauri build --no-bundle`，打开 `samples/send-test`（开"包含子文件夹"），多选 3 张 → ⌘E。期望：批次文件夹按子目录复制、DxO PhotoLab 10 打开副本、工具栏角标 1。
- [ ] **Step 3: `.dop` 实测**（规格"需要实测验证"；DxO 的界面操作由用户来做，Claude 准备好文件并说明步骤）：在 DxO 里调整副本并导出（导出位置"与原片相同"），回到 Birdsville 写回。然后在 DxO 打开 `samples/send-test` 里的原图，看调整是否还在。记录结果；**不通过**就在规格和 PROGRESS.md 里写明，并去掉 `.dop` 写回（保留成果写回），告诉用户。
- [ ] **Step 4:**（Photoshop 里的操作同样由用户来做）Photoshop 2027：⌘⌥E → ACR 打开 → 另存 PSD 到批次 → 写回 → `samples/send-test/…_bv.psd` 出现，批次被删除。再次同名写回 → `_bv-2`。
- [ ] **Step 5:** 失败重试：写回前把目标子文件夹设为只读（`chmod a-w`）→ 报告失败、批次保留 → 恢复权限重试 → 只写剩下的并删除批次。
- [ ] **Step 6:** 截图（`screencapture -x -o -l<窗口号>`）：右键菜单、工作区弹窗、写回确认表。`cargo test && pnpm test` 全绿。
- [ ] **Step 7:** 更新 `docs/PROGRESS.md`（完成内容、`.dop` 实测结论、已知问题）和 `CLAUDE.md` 的 Layout（`staging.rs`、`editors.rs`、`sendto.ts`、`Batches.tsx`、`selection.ts`）。交给用户试用；用户要求时再提交。
