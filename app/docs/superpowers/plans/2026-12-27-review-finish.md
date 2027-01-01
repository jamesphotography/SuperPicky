# 完成复核（5.1 第 4 步）实施计划

> **For agentic workers:** 按任务顺序执行，先写测试。本轮不提交。

**Goal:** 从「待复核」收尾一批照片：只把用户排除的移入废纸篓，留用的送编辑或导出。

**Architecture:** 后端新模块 `review_finish.rs` 分类并清理，每次都从磁盘重读旗标和选片记录。前端 `ReviewFinishDialog.tsx` 只负责显示；从卡片进入时先打开这一批，再开对话框，所以「查看」「发送」「导出」都沿用现有功能。

**Tech Stack:** Rust / Tauri 2、rusqlite、React 19、vitest。

**Spec:** `docs/superpowers/specs/2026-12-27-import-cull-review-flow-design.md` 第 4 节

## Global Constraints

- 用户没有亲自排除的照片不能在默认勾选下进废纸篓；拿不准一律留下。
- 不提供永久删除；视频不动；照片和文件夹不移动。
- 公共文案不提鸟，鸟相关文案由 `ReviewCull` 传入；三种语言齐全。
- 不碰未提交的提示音改动；不提交、不推送。

## Review Focus

1. 给「没有鸟」的照片补了鸟种但没打星：引擎的排除旗标还在，`has_bird` 已是 1。看记录星级仍为 -1，按「救回来的」留下。
2. 选片刚中断，`report.db-wal` 里还有没合并的记录：普通读取会漏掉，那些照片就成了「没有记录」。清理用严格读取，正在写入就当读不出。
3. 确认后旗标又变了：只处理用户确认过、且此刻仍符合同一类的照片。
4. 摄影版打开完整版选过的文件夹：读不了记录，整个文件夹不清理。
5. 一张照片只有部分文件进了废纸篓：列出来，不当作成功。

---

### Task 1: 严格读取选片记录

**Files:** Modify `src-tauri/src/superpicky.rs`、`src-tauri/src/marks.rs`（测试同文件）

**Interfaces:**
- `superpicky::judgements(paths: &[PathBuf]) -> Vec<Judgement>`
- `enum Judgement { None, Unreadable(PathBuf /* 选片文件夹 */), Bird { rating: i64 }, NoBird { rating: i64 } }`
- `marks::mark_on_disk(path: &Path) -> Option<Mark>`

- [ ] 测试：正常读出三种结果；损坏的库、缺 `has_bird` 列、有新鲜 WAL 时都是 `Unreadable`
- [ ] 实现；任何一行读错就算整个库读不出

### Task 2: 分类与清理

**Files:** Create `src-tauri/src/review_finish.rs`；Modify `src-tauri/src/lib.rs`、`src-tauri/src/fileops.rs`

**Interfaces:**
- `check(ledger, dirs, show_hidden) -> io::Result<FinishCheck>`：`total`、`unseen`、`rejected`/`noBird`（`paths`、`bytes`）、`rescued`、`unreadable: [{dir, photos}]`
- `finish(ledger, dirs, show_hidden, chosen: &Chosen{rejected, no_bird}, trash) -> io::Result<FinishReport>`：`trashed`、`recorded`（有选片记录、需要清记录的路径）、`failed`、`changed`
- 命令 `review_finish_check(id, showHidden)`、`review_finish(id, showHidden, rejected, noBird)`

- [ ] 测试设计「验证 / 收尾」一节的每一条，以及上面 Review Focus 的 1–5
- [ ] 实现，登记命令

### Task 3: 界面

**Files:** Create `src/ReviewFinishDialog.tsx`、`src/reviewFinish.ts`、`src/reviewFinish.test.ts`；Modify `src/api.ts`、`src/App.tsx`、`src/ReviewCard.tsx`、`src/culling/types.ts`、`src/culling/useCulling.tsx`、三种语言文件

- [ ] 纯函数测试：`plan(check, {rejected, noBird})` 给出要清理的张数、字节数和「其余 N 张」；`keptOf` 给出留用、引擎精选和快速收藏
- [ ] 对话框两步：确认 → 结果；卡片与工具栏入口；正在选鸟时拒绝
- [ ] 使用帮助、`app/CLAUDE.md`

### Task 4: 验证

- [ ] 用虚拟卡副本实测；两版全量测试、clippy、构建；打 test57
