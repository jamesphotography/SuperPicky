# 审核修复实施方案（2026-12-08）

来源：Claude 对 `docs/REVIEW-2026-12-08.md` 所列未提交改动的审核结论。
执行者按任务顺序做，**每个任务先写失败测试，再改代码，再跑通**。任务之间互不依赖，可单独提交，但请等用户手动试用确认后再 commit。

通用要求：
- 环境：`export PATH=/opt/homebrew/opt/rustup/bin:$PATH`
- 每个任务完成后跑：`cargo test --workspace`、`cargo clippy --workspace --all-targets`（0 warning）、`pnpm tsc --noEmit`、`pnpm vitest run`
- 不要改动与任务无关的代码，不要重排格式。
- 用户照片目录（`/Volumes/990PRO4TB/...`、`/Volumes/Lightroom`）只读，测试一律用 `std::env::temp_dir()` 下的临时目录。

---

## P0 —— 必须修

### 任务 1：跨盘合并取消/出错时残留半截文件

**文件**：`src-tauri/src/fileops.rs`

**问题**：`copy_file_xxh3`（约 810 行）用 `File::create(dst)` 先创建目标文件再开始复制；`copy_and_verify_merge`（约 1093 行）在 `copy_file_xxh3` **成功返回后** 才 `created_files.push(dst_path)`。复制中途取消或 IO 出错时，半截文件留在用户原有的目标目录里，回滚不会删它。另外 `File::create` 会截断已存在文件：规划后、复制前若出现同名文件会被覆盖。

**改法**：
1. `copy_file_xxh3` 改用 `OpenOptions::new().write(true).create_new(true).open(dst)`（已存在则返回 `AlreadyExists`，不覆盖）。
2. `copy_file_xxh3` 内部：打开目标成功后，若后续任何一步失败（读、写、长度不符、`sync_all`、取消），在返回 `Err` 前 `let _ = fs::remove_file(dst);`。用一个内部闭包 + `if res.is_err() { remove }` 实现，与 `ingest.rs` 的 `copy_single_read_dual_write` 写法一致。
   - 注意：`create_new` 失败（文件已存在）时**绝不能**删除 dst —— 那是用户的文件。只有在本函数成功创建之后的失败才删。
3. `copy_and_verify_into_fresh` 不受影响（它回滚时整个 `remove_dir_all` 新目录），但同样会用到改过的 `copy_file_xxh3`，确认测试仍过。

**测试**（加在 `fileops.rs` 的 `mod tests`）：
- `merge_cancel_mid_file_leaves_no_partial`：源目录放一个 3 MiB 文件（大于 1 MiB 缓冲），目标已存在且含 `keep.jpg`。`on_progress` 回调里在 phase=="copying" 且 `bytes_done > 0` 时把 `cancel` 置 true（`AtomicBool` 用 `&` 共享即可）。断言：返回 `Err`；目标里不存在那个大文件；`keep.jpg` 仍在且内容不变；源文件仍在。
- `copy_file_xxh3_refuses_existing_target`：目标路径预先写入 `b"user"`，调用 `copy_file_xxh3` 应返回 `AlreadyExists`，且目标内容仍为 `b"user"`。

---

### 任务 2：读回校验必须绕过系统缓存

**文件**：`src-tauri/src/fileops.rs`、`src-tauri/src/ingest.rs`，新建一个小的共享函数

**问题**：`fileops::hash_file_xxh3`（约 856 行）和 `ingest::verify_file_xxh3`（约 909 行）用普通 `File::open` 读回刚写完的文件，macOS 会从 unified buffer cache 返回数据，校验的是内存而非磁盘。导入完成后 UI 会据此提示"可以安全格式化存储卡"。

**改法**：
1. 新建 `src-tauri/src/uncached.rs`（`lib.rs` 里 `mod uncached;`），把 `drives.rs` 里的 `open_uncached` 逻辑移过去并改为 `pub(crate) fn open_uncached(path: &Path) -> io::Result<File>`；`drives.rs` 改为调用它（删除自己的副本）。
   - macOS：`fcntl(fd, F_NOCACHE, 1)`。
   - Windows / 其他：暂时直接 `File::open`（加注释说明 Windows 可后续用 `FILE_FLAG_NO_BUFFERING`，那需要扇区对齐缓冲，本次不做）。
2. `fileops::hash_file_xxh3` 与 `ingest::verify_file_xxh3` 的读回改用 `open_uncached`。
3. 写入端已有 `sync_all`，不用改。

**测试**：F_NOCACHE 行为无法在单测里证明，只需保证现有 `verify_detects_corrupted_target`、`folder_copy_and_verify_*`、`ingest_dual_backup_*` 测试全过。在 `uncached.rs` 加一个简单测试：写文件 → `open_uncached` → 读出内容一致。

---

### 任务 3：跨盘合并"跳过"后的永久删除会丢唯一副本

**文件**：`src-tauri/src/fileops.rs`、`src-tauri/src/lib.rs`、`src/api.ts`、`src/panels/FolderPanel.tsx`、三语 locale

**问题**：跨盘 `Merge + Skip` 时，被跳过的源文件在目标只有"同名但内容可能不同"的文件。第二次确认若废纸篓失败（SMB NAS 常见），会进 `permDelete` 对话框，永久删除整个源目录，提示里不再提跳过的文件。另外，第一次校验到第二次确认之间可能间隔很久，源目录内容可能变了（新文件、XMP 被改写）。

**改法**（后端加一个"只删已校验文件"的命令，前端在源目录有跳过文件或已变化时走它）：

1. `FolderCopyVerifyReport` 增加字段 `verified: Vec<VerifiedEntry>`，`VerifiedEntry { src_rel: String, len: u64, mtime_ms: Option<i64> }`（`#[serde(rename_all="camelCase")]`）。在 `copy_and_verify_into_fresh` 与 `copy_and_verify_merge` 里对每个校验通过的文件记录源相对路径、长度、源 mtime（`modified()` 转毫秒）。
2. 新增 `pub fn remove_verified_sources(src: &Path, verified: &[VerifiedEntry], permanent: bool) -> io::Result<RemoveVerifiedResult>`：
   - 对每个条目：`src.join(src_rel)`；**先核对**当前长度与 mtime 与记录一致，不一致则跳过并计入 `changed`；一致则加入待删列表。
   - `src_rel` 必须是相对路径且不含 `..`（`Component::ParentDir`/`RootDir`/`Prefix` 一律拒绝），防止前端传来恶意路径。
   - `permanent == false`：一次性 `os_trash_paths(&list)`；`true`：逐个 `fs::remove_file`。
   - 然后 `remove_empty_dirs_bottom_up(src)`，返回 `{ removed, changed, source_removed }`。
   - Tauri 命令 `folder_remove_verified_sources(src, verified, permanent)`，走 `spawn_blocking`。
3. 前端 `FolderPanel.tsx` 的 `moveVerifyDelete` 分支（约 497 行）：
   - 若 `report.skippedFiles === 0`：维持现状先 `folderTrash(report.src)`；但在调用前先调一次 `folderFileCount(report.src)`，若数量 ≠ `report.verifiedFiles`（说明源目录变了）则改走第 3 点的"只删已校验"路径并提示。
   - 若 `report.skippedFiles > 0`：**不要**整目录删除，改调 `folderRemoveVerifiedSources(src, report.verified, false)`；废纸篓失败时进入 `permDelete`，但 `permDelete` 的 dialog 携带 `verified` 列表，确认后调 `folderRemoveVerifiedSources(..., true)`，**绝不调用 `folderDeletePermanently`**。
   - `permDelete` 对话框在带 `verified` 时文案改为："将永久删除 N 个已校验复制到目标的源文件；M 个被跳过的文件会保留在源文件夹。"（新 i18n key `fileops.permVerifiedWarn`，三语都加）。
   - 结果 `source_removed === false` 时不要调用 `finalizeFolderMoved`，改为刷新两侧目录并显示 `moveMergePartial` 结果。

**测试**（Rust）：
- `remove_verified_sources_skips_changed_and_rejects_escape`：建源目录含 `a.NEF`、`b.NEF`、`skip.NEF`；verified 只含 a、b；在调用前改写 `b.NEF` 内容（长度变化）。`permanent=true` 调用后：`a` 被删、`b` 仍在（计入 changed）、`skip.NEF` 仍在、`source_removed == false`。再传一个 `src_rel = "../x"` 的条目应返回 `Err` 且什么都不删。

---

### 任务 4：rawler panic 会让预览永久挂起

**文件**：`crates/bv-preview/src/raw_decode.rs`、`src-tauri/src/previews.rs`

**问题**：`previews.rs` 的 `worker()`（约 113 行）调用 `make()`，`make` 内调 `rawler::decode_file`。rawler 对畸形文件可能 panic → 工作线程退出，`pending` 中该 key 的 responder 永不响应，之后同 key 请求被合并进去一起挂起；线程池永久少一个。违反 CLAUDE.md "解析器不得因坏输入 panic"。

**改法**：
1. 在 `raw_decode::decode_raw_to_jpeg` 内部用 `std::panic::catch_unwind(AssertUnwindSafe(|| ...))` 包住 rawler 解码 + develop 部分，panic 转成 `DecodeError::Raw("rawler panicked".into())`。这样所有调用方都受保护。
2. 防御第二层：`previews.rs` 的 `worker()` 里把 `self.run(key)` 也包进 `catch_unwind`，panic 时 `reply = Err(Fail::NoPreview)`，保证 `pending` 一定被清理并回复。`thumbs.rs` 的 `worker()` 同样处理（panic 时 `responder.respond(no_preview 或 500)`）。
3. 若 workspace `Cargo.toml` 的 release profile 设了 `panic = "abort"`，catch_unwind 无效——检查一下；若是，向用户报告而不是擅自改 profile。

**测试**：`raw_decode.rs` 加测试：写一个 4 KiB 随机/伪 DNG 头（`b"II*\0"` + 垃圾）的临时文件，`decode_raw_to_jpeg` 返回 `Err` 且测试本身不 panic。

---

## P1 —— 建议修

### 任务 5：rawler 解码内存峰值限流

**文件**：`src-tauri/src/previews.rs`、`src/Compare.tsx`、`src/Loupe.tsx`

**问题**：60MP RAW 经 rawler develop 后峰值约 1 GB；`WORKERS = 3` 可同时解 3 张；Compare 放大时对所有邻居预取 `size=0`。

**改法**：
1. `previews.rs` 加一个全局 `static RAW_DECODE: Mutex<()>`（或 `std::sync::Mutex<()>` 放在 `Previews` 结构里），`make()` 里每次调用 `decode_raw_to_jpeg` 前 `let _g = lock;`，保证同一时刻最多 1 个 rawler 解码。
2. 解码前再检查一次 `wanted`（获得锁时用户可能已翻走），不想要了就直接返回 `SERVICE_UNAVAILABLE`。需要把 wanted 判断提成一个小函数供 `make` 前调用；`make` 是自由函数，可改为在 `run()` 里决定是否允许 rawler（给 `make` 加参数 `allow_raw_decode: &dyn Fn() -> bool` 或类似）。
3. 前端预取：`Compare.tsx:72` 改为只给邻居预取 `size` 层，不预取 `0` 层（与 Loupe 只预取下一张一致）。`Loupe.tsx` 现状保留（只预取 n===0）。

**测试**：无需新增单测；手动验证 DJI DNG 文件夹放大翻页不卡死、活动监视器内存不超过约 1.5 GB。

---

### 任务 6：合并重命名时按"主文件名"判断冲突

**文件**：`src-tauri/src/fileops.rs`（`merge_group_stem` 约 599 行、`plan_merge_files` 约 636 行）

**问题**：
- 只比较完整文件名。目标有 `DSC_0001.JPG` + `DSC_0001.xmp`，源只有 `DSC_0001.NEF` → 原名搬入，NEF 会读到别人的 XMP 标记。
- `1.NEF.xmp`（darktable 式 sidecar）的组键是 `1.nef`，与 `1.NEF` 的组键 `1` 不同，会被拆散。

**改法**：
1. `merge_group_stem`：剥掉 `.dop` 之后，**若剩余部分以 `.xmp` 结尾且去掉 `.xmp` 后仍有扩展名**（如 `1.NEF.xmp`），再剥一层；最后取 `file_stem` 小写。即 `1.NEF.xmp`、`1.NEF.dop`、`1.NEF`、`1.xmp`、`1.JPG` 都归到组 `1`。
2. `suffixed_file_name` 对 `1.NEF.xmp` 同样生成 `1-2.NEF.xmp`（与 `.dop` 同样的处理，提一个公共函数处理"双扩展名 sidecar"：`.dop`、`.xmp`）。
3. `plan_merge_files` 的 `Rename` 分支：预先对目标根下每个涉及到的子目录做一次 `read_dir`，建立 `HashSet<(parent_rel, stem_lower)>`（只扫计划涉及的目录，且每目录只扫一次，用 `HashMap<PathBuf, HashSet<String>>` 缓存）。`try_suffix(k)` 的冲突条件改为：`(parent_rel, 候选stem_lower)` 已在目标 stem 集合中 **或** 已被本次 `reserved` 占用（`reserved` 也改为存 `(parent_rel, stem_lower)`）。候选 stem 为 `stem` 或 `stem-k`。
4. `Skip` 分支保持按完整文件名判断（语义就是"已存在的文件不动"），但同样要用新的组逻辑：**整组跳过**——组内任一文件在目标已存在，则整组跳过，避免 RAW 跳过而 XMP 搬入造成错配。`skipped` 计数按文件数累加。

**测试**：
- `merge_rename_avoids_foreign_sidecar`：目标 `A/` 有 `1.JPG`、`1.xmp`；源 `A/` 有 `1.NEF`。`Merge + Rename` 后目标应有 `1-2.NEF`，`1.JPG`/`1.xmp` 不变。
- `merge_rename_keeps_darktable_sidecar`：源有 `1.NEF` + `1.NEF.xmp`，目标有 `1.NEF` → 结果 `1-2.NEF` 与 `1-2.NEF.xmp`。
- `merge_skip_skips_whole_group`：目标有 `1.NEF`；源有 `1.NEF`、`1.xmp` → 两个都不搬，`skipped == 2`。
- 现有 `folder_move_same_volume_merge_and_rename_strategies` 必须仍通过。

---

### 任务 7：纯 HEIF 文件不要列出（暂无解码能力）

**文件**：`src-tauri/src/scanner.rs`

**问题**：`hif`/`heif` 已加入扩展名列表，但 `bv-preview` 与 `thumbs.rs` 都不能解码，HEIF-only 的条目显示灰色 "no preview"。

**改法**：保留 `hif/heif` 作为配对附属文件（rank 2，跟 RAW 成组参与移动/复制/删除，这部分是有用的），但在分组完成后，**主文件扩展名为 `hif`/`heif` 的组直接丢弃**（不进入 entries）。加注释："HEIF decode not supported yet; listed only as RAW companions."

**测试**：改写 `recognises_heif`：`A.HIF` 单独存在 → 不出现在 entries；`B.NEF` + `B.HIF` → 一个条目，主文件 `B.NEF`，`B.HIF` 在其配对列表里（按 scanner 现有结构里的配对字段断言）。

---

### 任务 8：忽略 (0,0) 无效 GPS

**文件**：`crates/bv-preview/src/tiff.rs`（`visit_gps` 约 277 行）

**改法**：
1. 额外读取 `GPSStatus`（tag `0x0009`，ASCII）：值为 `"V"`（void）时不输出坐标。
2. 经纬度绝对值都 `< 1e-6` 时视为无效，不输出坐标（海拔也不输出）。

**测试**：`tiff.rs` 若已有构造 TIFF 的测试辅助函数就复用；没有的话，把判定逻辑提成纯函数 `fn gps_valid(lat: f64, lon: f64, status: Option<&str>) -> bool` 并对其单测：`(0,0,None)`→false，`(-27.47,153.02,None)`→true，`(-27.47,153.02,Some("V"))`→false，`(…,Some("A"))`→true。

---

## P2 —— 小问题（可选，按顺序做到哪算哪）

### 任务 9：同盘移动加防重入
`src-tauri/src/lib.rs` 的 `folder_move_same_volume`：与 `folder_copy_and_verify` 共用 `FolderMoveState.busy`，忙时返回 `"another folder move is already in progress"`，用 `FolderMoveGuard` 释放。

### 任务 10：对比视图缩放比例只取当前活动侧
`src/Compare.tsx` / `src/Loupe.tsx`：`Viewer` 增加 `reportRatio?: boolean` 属性（默认 true）；Compare 中只有 `active` 一侧传 true，另一侧传 false，`Frame` 只在 `reportRatio` 为真时调用 `onRatio`。

### 任务 11：导入最终重命名不覆盖
`src-tauri/src/ingest.rs` 约 890 行：`fs::rename(&primary_tmp, primary_dst)` 前若 `primary_dst.exists()` 则返回 `AlreadyExists`（删除 tmp）；backup 同理。注：这不是原子的，只是兜底；规划阶段已去重。

### 不修（结论：预期行为）
- `⌘1` / `1:1` 按钮按真实 1:1 显示，小图会比"适配"更小 —— 这是 1:1 的字面含义，保留。`Z` 键的"永不缩小"逻辑已覆盖原 bug。
- 同盘合并中途出错不回滚：每个文件是原子 rename，不丢数据；只需保证错误信息里包含已移动数量——可在任务 9 顺手把错误改成 `"moved {n} of {total} files before error: {e}"`。

---

## 完成后
1. 更新 `docs/PROGRESS.md`：在本轮条目下加一行"审核修复：任务 1–N 已完成"，列出未做的任务。
2. 更新 `docs/REVIEW-2026-12-08.md` 末尾追加"审核结论与修复状态"小节，逐项标注已修/未修。
3. `pnpm tauri build --no-bundle` 编译 release，交给用户手动试：
   - 跨盘拖动一个含 RAW+XMP 的文件夹到已存在同名文件夹（合并 + 跳过），在复制中途取消，检查目标无残留。
   - 打开 DJI DNG 文件夹，对比视图放大翻页，观察内存。
   - 存储卡导入一次，确认流程正常。
4. 不要自行 commit，等用户确认。
