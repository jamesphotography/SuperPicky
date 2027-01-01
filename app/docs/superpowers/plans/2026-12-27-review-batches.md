# 待复核 实现计划

> 在当前会话内逐项执行。用户 2026-12-27 批准设计并要求「按已批准的设计做第 3 步，『完成复核』先不做」。提交由用户决定，任务里不含提交步骤。

**目标：** 导入过的照片成为一批「待复核」，能跨日期打开、记住看到哪里、分几次看完。

**做法：** 批次和已看记录放进现有的 `workflow.sqlite`。打开一批时后端把各日期文件夹列成一份清单，用虚拟根 `batch://<id>`，条目的 `rel` 是完整路径（与收藏夹相同），所以选鸟记录、改星、改名等按完整路径工作的功能不用另写。

**设计：** `docs/superpowers/specs/2026-12-27-import-cull-review-flow-design.md` 第 3 节和「边界情况」。

## 约束

- 不做收尾：没有「完成复核…」，不清理任何照片。没有它批次就没有出口，所以卡片上提供「从列表移除」（只删批次记录，照片、文件夹、已看进度都不动）。
- 公共文案不提鸟；选鸟按钮只经 `@culling` 进来。三种语言齐全。
- 测试不写死 Unix 路径；数据库里比较用规范化路径，打开用原样路径（Windows 的规范化路径带 `\\?\`，不能给界面用）。
- 不碰原片目录，实测只用副本。

## 实现者的决定

- **「不建子目录」的导入不建批次**：根目录里可能是整个图库，会全部变成「待复核」。
- **已看的键** = 日期文件夹 + 文件名（不分大小写）。照片在任何视图里看过都算，不限于从批次打开。同一位置重新导入了另一张照片时清掉旧记录。
- **「未看」筛选用打开筛选那一刻的已看名单**，看过的照片不会当场从列表里消失；重新点一次才更新。
- **`B` 跟随**：不依赖引擎返回的新旧路径（连拍会带着没选中的照片一起搬），而是搬动后检查收藏里不见了的照片，在同一个选鸟文件夹里找同名文件，恰好一个才更新。改名用现成的新旧对照。
- 批次视图不监控文件夹变化；工具栏的刷新可用。

## 重点留意

1. 筛选「未看」时改星导致重新列出：位置不能跳过没看的照片。→ 任务 4
2. 一批里一天在选鸟、另一天空闲：整批锁定标记，不误写。→ 任务 3
3. 硬盘没接上时打开选片台：批次要留着，不能当成「没有照片」。→ 任务 1
4. 「整个鸟种一起改」在跨天批次里要改到每一天。→ 任务 3
5. 同一天再次导入：并进原来那批，已看进度保留。→ 任务 1

## 任务 1：后端批次与已看

**文件：** 新建 `src-tauri/src/review.rs`；`import_ledger.rs`（建表，`record` 清已看，`renamed` 带着已看走）；`lib.rs`（命令、导入后建批次、`Opened.review`）。

**接口：**
```rust
impl Ledger {
  pub fn add_to_review(&self, dirs: &[PathBuf]);
  pub fn reviews(&self) -> Vec<Review>;            // Review { id, dirs }，新的在前
  pub fn close_review(&self, id: i64);
  pub fn see(&self, paths: &[PathBuf]);            // 不在任何批次文件夹里的忽略
  pub fn seen_in(&self, dir: &Path) -> HashSet<String>;
}
pub fn dir_state(dir: &Path) -> DirState;          // ok | offline | missing
pub fn list_batch(dirs, show_hidden) -> Listing;   // rel 是完整路径，嵌套文件夹不重复
```
命令：`review_batches`、`review_open`、`review_seen`、`review_remove`；导入后发 `review-changed`。

## 任务 2：收藏跟随

**文件：** `src-tauri/src/cull_folder.rs`（`relocate`）、`culling.rs`（命令 `relocate_moved`）；`src/collections.ts`（`movePhotosInCollections(pairs)`、`isVirtualRoot`）。

- [ ] 恰好一个同名 → 更新；没有、两个同名、不在选鸟文件夹里、硬盘断开 → 不动。

## 任务 3：批次视图

**文件：** `src/review.ts`（纯逻辑 + 状态）、`entryPath.ts`、`App.tsx`、`culling/useCulling.tsx`、`sendto.ts`、`QuickExportDialog.tsx`、`GridPanel.tsx`、`marks.ts`（标记变化通知）。

**接口：** `folderRoots(opened): string[]`、`commonDir(dirs): string`、`batchName(dirs): string`、`photoKey(dirs, rel): string`。

## 任务 4：已看进度和「未看」筛选

- [ ] 单张 / 对比停留 0.5 秒，或打星、旗标、色标 → 记为已看。
- [ ] 工具栏「已看 320 / 1204」；筛选「未看」；打开时定位到第一张没看的。

## 任务 5：「待复核」卡片

**文件：** 新建 `src/ReviewCard.tsx`；接入 `SuperPickyWorkbench.tsx` 最上方和 `Welcome.tsx`（摄影版）；三种语言；`docs/使用帮助.md`。

- [ ] 状态：开始 / 继续复核、选鸟（没选过）、正在选鸟、磁盘未连接、找不到文件夹。
