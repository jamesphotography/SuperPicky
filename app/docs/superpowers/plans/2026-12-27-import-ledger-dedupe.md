# 导入台账与去重 实现计划

> 在当前会话内逐项执行。用户 2026-12-27 批准设计并要求「先写计划并修好重复导入，其余暂不做」。提交由用户决定，任务里不含提交步骤。

**目标：** 选鸟整理、改名或写过元数据之后，再插同一张卡不会把照片重新导一遍；经 SuperPicky 删掉的也不会再导回来。

**做法：** 外壳记一份导入台账（SQLite）。规划导入时依次看：日期文件夹里的同名文件 → 日期文件夹及子文件夹 → 台账。删除和改名时同步台账。

**技术：** Rust（`rusqlite`、`walkdir`，均已在用）、React + TS。

**设计：** `docs/superpowers/specs/2026-12-27-import-cull-review-flow-design.md` 第 1 节。

## 约束

- 宁可多导一份，不能把没导过的照片当成导过；台账读写失败只记日志，不影响导入。
- 台账匹配键：同一目标根目录、同名、同大小、修改时间差 ≤ 2 秒。
- 不放宽「可以格式化」的条件；已丢弃的不阻止该结论，但要写明张数。
- 两个版本（完整版、摄影版）都有；文案不提鸟；三种语言齐全。
- 测试不写死 Unix 路径；不碰原片目录。

## 重点留意（设计没写明、用户最可能碰到）

1. 两台相机同一天有同名照片，第二张存成 `A-2.NEF`：再插卡两张都要认得出。→ 任务 2
2. 照片已整理进子文件夹，另一台相机又导入同名的另一张：要存成 `-2`，否则引擎按文件名认为处理过，不会选它。→ 任务 2
3. 批量改名之后再插卡：台账要跟着改。→ 任务 1、3
4. 写过元数据的 RAW 做「核对内容」：算「内容未核对」，不报「失败」。→ 任务 2
5. 删除途中硬盘断开：文件「不见了」不等于被删，不能记成已丢弃。→ 任务 1

## 任务 1：台账

**文件：** 新建 `src-tauri/src/import_ledger.rs`（含测试）；`src-tauri/src/lib.rs` 加 `mod`。

**接口：**
```rust
pub struct Entry { pub dest_root: PathBuf, pub day_dir: PathBuf, pub name: String, pub size: u64, pub mtime_ms: u64, pub stored: String }
pub struct Known { pub day_dir: PathBuf, pub stored: String, pub discarded: bool }
impl Ledger {
    pub fn open(db: &Path) -> rusqlite::Result<Ledger>;
    pub fn record(&self, e: &Entry);
    pub fn find(&self, dest_root: &Path, name: &str, size: u64, mtime_ms: u64) -> Vec<Known>;
    pub fn discard_gone(&self, paths: &[PathBuf]);
    pub fn renamed(&self, pairs: &[(PathBuf, PathBuf)]);
}
```
主键 `(day_dir, stored)`：同一位置换了别的照片，旧记录自动作废。`discard_gone` 只处理「文件没了但所在文件夹还在」的；文件夹整个删除另给 `discard_under(&[PathBuf])`，由调用方在删除成功后传入删除前列出的文件。

**测试：** 记录后可查到且容差 2 秒；大小或根目录不同查不到；同一位置重新记录顶掉旧的；丢弃在子文件夹里的照片；所在文件夹不在时不算丢弃；重新记录清除丢弃状态；改名后按新名字返回；重开数据库仍在。

## 任务 2：规划与执行

**文件：** `src-tauri/src/ingest.rs`。

**接口：** `plan_ingest(scan, opts, ledger: Option<&Ledger>)`，`run_ingest(plan, opts, ledger, cancel, progress)`；`IngestOptions.reimport_discarded: bool`（serde 默认 false）；`IngestPlan.discarded`、`IngestReport.discarded: usize`；`PlannedUnit.entry: Entry`；`SkippedFile.modified: bool`。

**测试（临时文件夹，先看着失败）：**
- 整理进子文件夹 → 新增 0，核对内容后可以格式化。
- 整理并写过元数据（大小、修改时间都变）→ 新增 0，核对后不可格式化，`failed` 为空。
- 经台账丢弃 → 新增 0、`discarded = 1`；`reimport_discarded` 时重新导入。
- 直接从硬盘删除 → 重新导入。
- 两台相机同名 → 第二次新增 0。
- 子文件夹里有同名的另一张 → 存成 `-2`。
- `skip_existing = false` → 照常导入。

## 任务 3：接线与界面

**文件：** `lib.rs`（打开 `app_data_dir/workflow.sqlite`，失败用内存库；`photos_trash`、`paths_delete_permanently`、`folder_trash`、`folder_delete_permanently`、`ingest_start`）、`batch_rename.rs`（`rename_with_records`）、`src/api.ts`、`src/ingest.ts`、`src/IngestDialog.tsx`、`src/i18n/locales/{zh-CN,zh-TW,en}.json`、`docs/使用帮助.md`、`CLAUDE.md`。

结果区多一行「之前导入后已删除的 N 个没有再导入」，带「重新导入」按钮；`eraseLosses` 加 `discarded`。

## 任务 4：验证

两版 Rust 与前端全量测试、tsc、clippy、两版构建；用真实引擎对样张副本走一遍「导入 → 选鸟整理 → 再导入」，新增必须为 0。
