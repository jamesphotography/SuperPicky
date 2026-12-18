# 交付记录：Birdsville 代码并入 SuperPicky 仓库 + 改名 SuperPicky（5.0）

- 日期：2026-12-18
- 仓库：`~/Documents/JamesAPPS/SuperPicky2026`
- 分支：`feat/superpicky-app`（基于 `sp5` 合并 `feat/settings-format-label` 后的最新提交）
- 对应开发文档：`docs/plans/2026-12-18-merge-app-and-rename.md`
- Birdsville 来源：`main` 原始 hash **`730c362`**（`730c362756f2cf976320a7c4435d6f505e5922f6`，已合并 `feat/embedded-engine` 与 `feat/polish-batch1`；Birdsville 原仓库未改动、未推送）

---

## 1. 前置合并记录（任务 1 收尾）

1. **Birdsville**：
   - 在 `feat/polish-batch1` 提交审核记录 `docs/REVIEW-2026-12-18-polish-batch1.md`（`b02893b`）。
   - 切回 `main` 执行 `git merge --no-ff feat/polish-batch1`，合并提交为 `730c362`。
   - `main` 全量验证：`pnpm test`（43 文件 / 227 通过）、`pnpm build` 通过、`cargo test`（438 通过，0 失败，13 忽略）；跟踪文件数 318（其中 `.github/` 2 个）。
2. **SuperPicky2026**：
   - 切回 `sp5` 执行 `git merge --no-ff feat/settings-format-label`。
   - `python3 -m pytest tests/test_cli_config.py -q`：`56 passed in 2.04s`。

---

## 2. `feat/superpicky-app` 提交清单（含改动文件与行号）

| 顺序 | Commit | 说明与改动文件/行号 |
|---|---|---|
| 1 | `7c9c5fb4` | 提交开发文档 `docs/plans/2026-12-18-merge-app-and-rename.md`（L1-224） |
| 2 | `e3e6c920` | `merge: 并入 Birdsville 外壳代码到 app/（保留历史，来源 Birdsville main 730c362）`（临时副本 `git filter-repo --to-subdirectory-filter app --force` 后零冲突合入，318 个文件，全部历史保留） |
| 3 | `a00133dd` | 合并后整理：删除 `app/.github/workflows/{ci,release}.yml`；`tests/test_exit_shutdown.py`（L25 `_SKIP_DIRS` 增加 `"app"`）；根目录 `CLAUDE.md`（L210-219）与 `AGENTS.md`（L217-226）新增双语「5.0 外壳 `app/`」小节；`app/CLAUDE.md`（L3）顶部加前身说明 |
| 4 | `fd24579a` | 2.1 身份改名：`app/src-tauri/tauri.conf.json`（L3, L5, L15）、`app/src-tauri/Cargo.toml`（L2, L9）、`app/src-tauri/src/main.rs`（L5）、`app/Cargo.lock`（`cargo build` 自动更新）、`app/package.json`（L2）、`app/index.html`（L6）、`app/src-tauri/src/superpicky_run.rs`（L1137-1155 测试路径） |
| 5 | `3a60bbee` | 2.2 & 2.3 界面与写入文件/系统名改名：<br>- `app/src/App.tsx`（将 `APP_NAME` 移到全部 import 之后 L154 并改为 `"SuperPicky"`；L2318 顶栏改为 `SuperPicky`）<br>- `app/src/SettingsWindow.tsx`（L84 `SuperPicky {version ?? ""}`）<br>- `app/src/export/watermarks.ts`（L146 `© {year} SuperPicky`）<br>- `app/src/i18n/locales/{en,zh-CN,zh-TW}.json`（`app.name`、`spRun.notInstalledBody`、`spRun.needsUpgradeBody`、`aesthetics.dbOnlyNote`）<br>- `app/crates/bv-xmp/src/lib.rs`（L222）与 `meta.rs`（L395）：`x:xmptk="SuperPicky"`<br>- `app/src-tauri/src/pano/dng.rs`（L201, L406, L498）、`pipeline.rs`（L279, L830, L842）、`frame_meta.rs`（L338）、`toolchain.rs`（L243）<br>- `app/src-tauri/src/camera_win.rs`（L161 WPD 客户端名 `"SuperPicky"`）<br>- `app/src-tauri/src/lib.rs`（L596 `Pictures/SuperPicky`、L1727/1743 临时目录 `superpicky`、L1827 macOS 应用菜单 `"SuperPicky"`）<br>- `app/scripts/embed-engine.sh`（L2, L5, L16, L90 注释与用法改为 `SuperPicky.app`） |
| 6 | `9542b386` | 2.4 图标替换：由 `../img/icon.png` 运行 `pnpm tauri icon ../img/icon.png`，删除多余平台图标，只保留并替换 `app/src-tauri/icons/` 原有 7 个文件（`32x32.png`、`64x64.png`、`128x128.png`、`128x128@2x.png`、`icon.icns`、`icon.ico`、`icon.png`） |
| 7 | `41dc88e6` | 2.5 新增 `app/src/branding.test.ts`（L1-40）：断言 `tauri.conf.json` 身份配置与三语 `app.name` 及全文不含 `Birdsville`/`.birdsville` |
| 8 | （本提交） | 新增交付记录 `docs/DELIVERY-2026-12-18-merge-app-and-rename.md` |

---

## 3. 1.3 扫描类测试排查与 2.2 `grep` 结果

### 1.3 全仓扫描测试排查（`git grep -n -E "rglob|os\.walk" -- tests conftest.py`）
- 仅 `tests/test_exit_shutdown.py:38` 扫描仓库根目录（`REPO_ROOT.rglob("*.py")`），已在 `_SKIP_DIRS` 中加入 `"app"`；安装 `app/node_modules` 后运行 `python3 -m pytest tests/test_exit_shutdown.py -q` 用时 3.96s（5 passed）。
- 其余命中（`test_cli_plan.py`、`test_cli_resume.py`、`test_directory_reset_safety.py`、`test_jpeg_only_move.py`）均只扫描测试临时目录 `tmp_path`，不扫仓库根。

### 2.2 `grep -rn "Birdsville" src index.html src-tauri/tauri.conf.json`（在 `app/` 下执行）
仅剩代码注释（第 0 节规定不动）及澳大利亚小镇地名测试数据（`src/metadata/presets.test.ts:95,98`），三语文件、`index.html`、`tauri.conf.json` 及所有可见字符串均已清零：

```text
src/App.tsx:943:  // moved as one group; other photos use Birdsville's own detection from EXIF millisecond
src/App.tsx:1183:  // SuperPicky record are sent; the XMP rating is written by Birdsville as usual.
src/spWriteback.test.ts:44:    expect(order[0]).toBe("flush"); // Birdsville's XMP writes finish first
src/styles.css:2: * Birdsville design tokens and base styles.
src/settings.ts:48:  /** null = defaultStagingDir() (~/Pictures/Birdsville). */
src/api.ts:127:/** A folder another program (SuperPicky) or the system asked Birdsville to open. */
src/api.ts:640:  /** Birdsville's UI language, passed as the engine's `--lang` when it supports it. */
src/marks.ts:133: * Flushes pending Birdsville writes, then stats & re-reads any XMP files changed
src/superpickyRunner.ts:10: * Used to pause Birdsville XMP/rotation writes while SuperPicky is mutating metadata in `runningDir`.
src/superpickyRunner.ts:25: * Birdsville's UI language, read from `<html lang>` (kept in step by `i18n/index.ts`) so this
src/superpickyRunner.ts:33: * Builds the `SuperPickyConfig` with Birdsville's UI language, which the bundled engine
src/superpickyRunner.ts:35: * new folder names match Birdsville. `program` and `prefixArgs` are always left empty so
src/marks.test.ts:49:// Birdsville shows SuperPicky's star there, and never writes it into the file.
src/burstStack.ts:78: * 2. Otherwise: highest Birdsville rating > Picked (+1) > Unflagged (0) > Rejected (-1).
src/engineSettings.ts:7: * Engine pages Birdsville shows. `labs` (video while culling) is left out: Birdsville runs
src/SettingsWindow.tsx:17: * Birdsville's settings window: a page list on the left, one page on the right.
src/SettingsWindow.tsx:18: * `general` and `apps` are Birdsville's own settings (passed in, since they use app state);
src/spWriteback.ts:8: * Before each run, Birdsville's own XMP writes are flushed, so a sidecar that
src/spWriteback.ts:79:  /** Waits for Birdsville's own pending XMP writes. */
src/metadata/presets.test.ts:95:    const pl = { id: "1", name: "Birdsville", lat: -25.9, lon: 139.3, countryCode: "AU" };
src/metadata/presets.test.ts:98:    expect(toPlaceUpdate(pl)).toEqual({ lat: -25.9, lon: 139.3, location: "Birdsville", countryCode: "AU" });
src/EngineSettingsPage.tsx:29: * engine setting appears here without a Birdsville change. Every edit is saved by the
```

---

## 4. 自动检查结果（1.4 & 3.1）

### 1.4 并库后自检
- `git log --oneline -n 5 -- app/src-tauri/src/launch_open.rs`：可见原 Birdsville 提交 `8f50bb90`、`498f9fde`。
- `git ls-files app | wc -l`：`316`（等于 Birdsville `main` 318 减去删除的 `.github/` 2 个文件）。
- `git ls-files -ci --exclude-standard app | wc -l`：`0`。
- `cd app && pnpm install && pnpm test && pnpm build`：43 文件 / 227 通过，build 270ms。
- `cd app/src-tauri && cargo test`：438 通过，0 失败，13 忽略。

### 3.1 改名后全量自动检查
- `app/`：`pnpm test` → **44 test files, 231 passed**（含 `src/branding.test.ts` 4 passed，566ms）。
- `app/`：`pnpm build`（含 `tsc && vite build`）→ 通过（`✓ 2362 modules transformed`）。
- `app/`：`cargo test --workspace` → `bv-preview` 16 + 6 + 13 + 1 doc-test、`bv-xmp` 32、`superpicky` **438 passed, 0 failed, 13 ignored**。
- `app/src-tauri`：`cargo clippy --all-targets -- -D warnings` → **0 warnings**。
- 仓库根目录：`python3 -m py_compile tests/test_exit_shutdown.py` → 退出码 0；全量 `python3 -m pytest -q`（系统 `python3`）→ **2311 passed, 1 skipped, 8 warnings**（11m54s）。

---

## 5. 真机验证结果（3.2，macOS 调试版）

- **调试版位置**：`/Users/jameszhenyu/Documents/JamesAPPS/SuperPicky2026/app/target/debug/bundle/macos/SuperPicky.app`（未拷进 `/Applications`，仅用完整路径 `open` 打开，测试后保留在原位）
- **可执行文件**：`SuperPicky.app/Contents/MacOS/superpicky`
- **内置引擎**：`scripts/embed-engine.sh target/debug/bundle/macos/SuperPicky.app ~/Documents/JamesAPPS/engine-builds/SuperPickyEngine-4.7.0RC2-0f20a427/SuperPickyEngine` 成功（`36` 个符号链接、`567` 个文件、引擎 `709M`、App `779M`、`codesign --verify --deep --strict` 及包内 `doctor` 均通过）

逐项验证结果：
1. **名称、图标与菜单**：窗口标题 `SuperPicky`、顶栏文字 `SuperPicky`、关于页 `SuperPicky 0.3.2`、macOS 应用菜单 `SuperPicky`（`关于 SuperPicky` / `隐藏 SuperPicky` / `隐藏其他` / `全部显示` / `退出 SuperPicky`）均为 SuperPicky，图标已替换为 SuperPicky 图标（截图 `sp5-1-about.png`）。
2. **数据目录隔离**：
   - `~/Library/Application Support/com.jamesphotography.superpicky/` 已生成 `birdstats.sqlite`、`birdthumbs/`（`Dec 18 21:46`）。
   - `~/Library/Caches/com.jamesphotography.superpicky/` 已生成 `WebKit/`、`capture.sqlite`、`thumbs/`（`Dec 18 21:46`）。
   - `~/Library/Application Support/com.birdsville.app` 修改时间测试前后均为 `2026-12-10 15:28:28`，未被改动。
3. **设置 → SuperPicky 选片（只读，未修改任何设置）**：正常读取 4.x `advanced_config.json`（3★ 10%、2★ 20%、脱焦线 520、置信度 0.60、连拍 10、只处理下面勾选的格式，截图 `sp5-2-settings-readonly.png`）。
4. **关于页体检**：`SUPERPICKY 引擎` / `一切正常`，显示 `SuperPicky 4.7.0RC2 · darwin-arm64`、`ONNX Runtime 1.24.1 · CoreML`、`ExifTool`、5 个模型全部 `已就绪`。
5. **照片副本选片**：用临时副本目录 `/tmp/sp5-verify-photos`（6 张 NEF 副本，测完已删除）运行选片，完成后网格正常显示 `SuperPicky (6)` 筛选栏、每张照片的排除/星级标记及右侧 SuperPicky 详情面板（截图 `sp5-3-cull-grid.png`）。

---

## 6. 偏离与说明

- 无设计偏离或未解决问题。
- 真机第 5 项所选 6 张副本 NEF 为夜间无鸟测试样张（引擎均标为无鸟/排除），因此未触发连拍堆叠分组，但选片全流程、网格渲染、SuperPicky 筛选栏和面板元数据均已实测通过。

---

## 7. 第 6 节审核清单自查

- [x] 历史：`git log -- app/src-tauri/src/launch_open.rs` 可见原 Birdsville 提交；合并提交写明原始 hash `730c362`；Birdsville 原仓库未改动（`git -C ~/Documents/JamesAPPS/Birdsville log -1` 仍为 `730c362` 且工作区干净）。
- [x] `app/.github` 已删；扫描类测试 `tests/test_exit_shutdown.py` 已排除 `app`；`CLAUDE.md` / `AGENTS.md` / `app/CLAUDE.md` 说明准确、双语。
- [x] 2.1 身份四处一致（`productName`、`identifier`、窗口标题、Cargo 包名 / lib 名）；`.app` 内可执行文件为 `superpicky`。
- [x] 2.2 grep 只剩代码注释与地名测试数据；第 0 节「不改」项零改动。
- [x] 2.3 全部已改，Rust workspace 测试全绿，未删测试。
- [x] 图标只替换原有 7 个文件，无多余平台图标进库。
- [x] `pnpm test`、`pnpm build`、`cargo test`、`cargo clippy --all-targets -- -D warnings`、全量 pytest 全绿，clippy 0 警告。
- [x] 真机 3.2 每项均有验证结果；`com.birdsville.app` 目录未改动；未向 `/Applications` 拷贝任何文件；未推送、未合并 `feat/superpicky-app`。
