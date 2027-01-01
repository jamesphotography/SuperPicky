# 交付记录：Birdsville 内置 SuperPicky 引擎（macOS，第一部分）

- 日期：2026-12-18
- 分支：`feat/embedded-engine`（基于 `main` `5314700`）
- 对应开发文档：`docs/superpowers/plans/2026-12-18-embedded-engine.md`

---

## 1. 提交清单

| Commit | 一句话说明 |
|---|---|
| `ae3e4d6` | Rust `superpicky_run.rs` 实现 `bundled_engine_path`、`select_engine` 与新的 `resolve_config` 查找逻辑及 7 项单元测试 |
| `da07c0f` | 删除不再使用的 Tauri 命令 `superpicky_open_download` 和 `superpicky_default_config` 及 `invoke_handler` 注册 |
| `d2bf608` | 前端移除外部 SuperPicky 路径/参数设置项与下载按钮，更新三语内置引擎文案、`loadSettings` 旧键丢弃及对应单测 |
| `7f46b38` | 新增引擎版本锁文件 `engine.lock.json` 与 macOS 内置脚本 `scripts/embed-engine.sh` |
| `4b35500` | 新增开发者文档 `docs/embedded-engine.md` 说明三种开发与验证方式 |
| （本提交） | 新增交付记录 `docs/DELIVERY-2026-12-18-embedded-engine.md` |

---

## 2. 改动文件清单

### Rust（`src-tauri/`）
- `src-tauri/src/superpicky_run.rs`
  - **新增函数**：`pub fn bundled_engine_path(current_exe: &Path) -> Option<PathBuf>`、`pub fn select_engine(override_program: Option<&str>, override_args: Option<&str>, bundled: Option<&Path>, bundled_exists: bool) -> (String, Vec<String>)`
  - **修改函数**：`resolve_config`（仅在 `cfg!(debug_assertions)` 读取 `SUPERPICKY_ENGINE` / `SUPERPICKY_ENGINE_ARGS`，忽略前端传入的 `program` / `prefix_args`，保留 `lang`，移除 `.app` 路径展开逻辑）；`default_config()` 改为直接调用 `resolve_config(None)` 并添加 `#[allow(dead_code)]`
  - **新增/更新测试**：`bundled_engine_path_macos`、`bundled_engine_path_windows`、`select_engine_uses_override_and_ignores_blank`、`select_engine_uses_bundled_when_exists`、`select_engine_returns_expected_path_when_bundled_missing`、`select_engine_returns_empty_when_bundled_none`、`blank_program_keeps_the_language`、`resolve_config_ignores_frontend_program_and_prefix_args`（均不修改全局环境变量）
- `src-tauri/src/lib.rs`
  - **删除命令及注册**：`superpicky_open_download`、`superpicky_default_config`

### 前端（`src/`）
- `src/settings.ts`：从 `Settings` 与 `DEFAULTS` 删除 `superpickyProgram`、`superpickyPrefixArgs`；导出 `loadSettings()` 并在读取 localStorage 时解构丢弃这两个历史键
- `src/settings.test.ts`：新增 `loadSettings` 丢弃 `superpickyProgram` / `superpickyPrefixArgs` 的测试
- `src/superpickyRunner.ts`：`getSuperPickyConfig(lang = currentUiLanguage())` 固定返回 `{ program: "", prefixArgs: [], lang }`
- `src/superpickyRunner.test.ts`：按新语义更新 `getSuperPickyConfig` 测试
- `src/api.ts`：**删除** `superpickyDefaultConfig`、`superpickyOpenDownload`
- `src/EditorsSettings.tsx`：**删除**整个 SuperPicky 设置区块、相关 state/effect/函数、`normalizeDashes` 及已无用的 import
- `src/editorsSettings.test.ts`：**删除**（该文件仅测试 `normalizeDashes`）
- `src/SuperPickyDialog.tsx`：移除下载按钮与 `specifyPath` 按钮、移除 `superpickyOpenDownload` / `Download` / `Settings2` 引用；在 `needsUpgrade` 卡片中展示 `probe.detail`；更新 `getSuperPickyConfig` 调用和 `useEffect` 依赖
- `src/EngineSettingsPage.tsx`：更新 `getSuperPickyConfig` 调用，移除 `useSettings` 及 `superpickyProgram` / `superpickyPrefixArgs` 依赖
- `src/EngineDoctorPanel.tsx`：更新 `getSuperPickyConfig` 调用，移除 `useSettings`
- `src/App.tsx`：更新 6 处 `getSuperPickyConfig()` 调用
- `src/i18n/locales/en.json`、`src/i18n/locales/zh-CN.json`、`src/i18n/locales/zh-TW.json`：
  - **修改文案 key**：`spRun.notInstalledTitle`、`spRun.notInstalledBody`、`spRun.needsUpgradeTitle`、`spRun.needsUpgradeBody`（未新增 key）

### 锁定文件、脚本与文档
- `engine.lock.json`（新增）：锁定 `version: "4.7.0RC2"`、`api: 1` 及全部 15 项 `required_capabilities`（已核对覆盖仓库中全部 `engine_supports` 与 `CAP_*` 能力名）
- `scripts/embed-engine.sh`（新增，可执行）：`set -euo pipefail`，参数与锁文件校验、`ditto` 复制、符号链接数与文件数校验、ad-hoc 重签与 `codesign --verify --deep --strict`、包内 `doctor --jsonl` 校验、体积输出
- `docs/embedded-engine.md`（新增）：三种开发与验证方式说明

---

## 3. `scripts/embed-engine.sh` 三种情况实测输出（4.5）

### 情况 1：正常（版本一致）
```text
$ scripts/embed-engine.sh target/debug/bundle/macos/Birdsville.app ~/Documents/JamesAPPS/engine-builds/SuperPickyEngine-4.7.0RC2-0f20a427/SuperPickyEngine
✅ Advanced config loaded: /Users/jameszhenyu/Library/Application Support/SuperPicky/advanced_config.json
✅ Language pack loaded: zh_CN
target/debug/bundle/macos/Birdsville.app: replacing existing signature
✅ Advanced config loaded: /Users/jameszhenyu/Library/Application Support/SuperPicky/advanced_config.json
✅ Language pack loaded: zh_CN
🔍 PyInstaller environment detected
   base_path (sys._MEIPASS): /Users/jameszhenyu/Documents/JamesAPPS/Birdsville/target/debug/bundle/macos/Birdsville.app/Contents/Resources/engine/SuperPickyEngine/_internal
   Checking exiftool...
   Path: /Users/jameszhenyu/Documents/JamesAPPS/Birdsville/target/debug/bundle/macos/Birdsville.app/Contents/Resources/engine/SuperPickyEngine/_internal/exiftools_mac/exiftool
   Exists: True
   ✅ Found exiftool
Embedded SuperPickyEngine 4.7.0RC2 (symlinks: 36, files: 567)
Engine size: 709M
App size:    778M
```

### 情况 2：故意改错 `engine.lock.json` 的 `version`（测完已改回）
```text
$ scripts/embed-engine.sh target/debug/bundle/macos/Birdsville.app ~/Documents/JamesAPPS/engine-builds/SuperPickyEngine-4.7.0RC2-0f20a427/SuperPickyEngine
✅ Advanced config loaded: /Users/jameszhenyu/Library/Application Support/SuperPicky/advanced_config.json
✅ Language pack loaded: zh_CN
Error: engine version mismatch: got '4.7.0RC2', expected '9.9.9-bad' (from /Users/jameszhenyu/Documents/JamesAPPS/Birdsville/engine.lock.json).
exit_code=1
```

### 情况 3：引擎目录路径写错
```text
$ scripts/embed-engine.sh target/debug/bundle/macos/Birdsville.app /nonexistent/path/SuperPickyEngine
Error: engine executable not found or not executable: /nonexistent/path/SuperPickyEngine/SuperPickyEngine
exit_code=1
```

---

## 4. 全量自检命令结果（4.7）

1. `pnpm test`：
   ```text
   Test Files  42 passed (42)
        Tests  218 passed (218)
     Duration  608ms
   ```
2. `pnpm build`（含 `tsc && vite build`）：
   ```text
   ✓ 2362 modules transformed.
   dist/assets/index-BxxSKXEO.js  1,154.71 kB │ gzip: 337.07 kB
   ✓ built in 222ms
   ```
3. `cd src-tauri && cargo test`：
   ```text
   test result: ok. 437 passed; 0 failed; 13 ignored; 0 measured; 0 filtered out; finished in 4.81s
   ```
4. `cd src-tauri && cargo clippy --all-targets -- -D warnings`：
   ```text
   Finished `dev` profile [unoptimized + debuginfo] target(s) in 0.25s
   ```

---

## 5. 7 项真机验证结果（4.8，macOS 调试版）

所有照片测试均使用临时副本目录 `/tmp/bv-embedded-test-photos`（复制 6 张 NEF，测完已清理），未改动原始照片目录。

1. **设置窗口「外部应用」页**：已确认仅剩 Editors、Staging folder、Use staging area、Aesthetics，**没有** SuperPicky 路径、前置参数和检测按钮。
   - 截图：`/Users/jameszhenyu/.gemini/antigravity/brain/2e617223-ecd7-4c2d-b7a4-1df1d436eccd/verify-1-apps-settings.png`
2. **「关于」页体检**：显示 `Everything looks fine`、`Engine: SuperPicky 4.7.0RC2 · darwin-arm64`、`Runtime: ONNX Runtime 1.24.1 · CoreML`、`ExifTool: 13.66`，5 个模型均为 `present`。
   - 截图：`/Users/jameszhenyu/.gemini/antigravity/brain/2e617223-ecd7-4c2d-b7a4-1df1d436eccd/verify-2-about-doctor.png`
3. **「SuperPicky 选片」设置页**：正常从内置引擎 `config get` 加载；将 `Flight Detection` 开关切换（`advanced_config.json` 中 `flight_check` 变为 `False`），关闭设置窗口再打开后值保持；验证后已切回原值 `True`。
   - 截图：`/Users/jameszhenyu/.gemini/antigravity/brain/2e617223-ecd7-4c2d-b7a4-1df1d436eccd/verify-3-engine-settings.png`
4. **含 NEF 副本目录选片**：打开 `/tmp/bv-embedded-test-photos`（6 张 NEF）→ 选片对话框显示 `SuperPicky 4.7.0RC2 (API v1)` 与开始前检查 → 运行中实时日志正常 → 完成统计显示 `Total 6 / Picked 1 / Rejected 1 / Failed 0`（3★:1, 2★:2, 1★:2, 0★:1, In flight:1, Time 0:33）→ 网格显示每张照片的星级与飞鸟/优选标记。
   - 截图：`verify-4a-plan.png`、`verify-4b-cull-done.png`、`verify-4c-stats.png`、`verify-4d-grid.png`（均在上述 artifact 目录）
5. **星级写回**：将 `_JOW6134.NEF` 从 1★ 改为 5★，界面无错误提示，且查询 `/tmp/bv-embedded-test-photos/.superpicky/report.db` 确认 `_JOW6134` 的 `rating` 已写回为 `5`。
   - 截图：`verify-5-rating-writeback.png`
6. **删除 `.app/Contents/Resources/engine` 后启动**：选片对话框显示 `Built-in culling engine missing` / `The installation package may be incomplete. Please reinstall Birdsville.`，仅保留 `Retry` 按钮，**没有**下载按钮。测完已重新运行 `scripts/embed-engine.sh` 恢复。
   - 截图：`verify-6-missing-engine.png`
7. **调试版环境变量覆盖源码引擎**：在删除包内 `engine` 目录的情况下，以 `SUPERPICKY_ENGINE=python3 SUPERPICKY_ENGINE_ARGS="$HOME/Documents/JamesAPPS/SuperPicky2026/main.py --cli"` 直接运行 `target/debug/bundle/macos/Birdsville.app/Contents/MacOS/birdsville`，命令行直接调用确认源码引擎返回 `"frozen":false`，且 Birdsville「关于」页体检显示 `SuperPicky 4.7.0RC2 · darwin-arm64` / `Everything looks fine`（证明覆盖生效）。测完已退出并重新运行 `scripts/embed-engine.sh` 恢复包内引擎。
   - 截图：`verify-7-source-override.png`

---

## 6. 与开发文档的差异说明及未解决问题

### 细微差异（均不改变既定设计）
1. `SuperPickyDialog.tsx` 在 `notInstalled` 与 `needsUpgrade` 卡片中除删除下载按钮外，也一并删除了 `specifyPath`（「已安装？指定路径…」）按钮，因为「外部应用」设置页已彻底移除路径配置；同时在 `needsUpgrade` 卡片中按 3.4 节要求展示了 `probe.detail`。
2. `src-tauri/src/superpicky_run.rs` 的 `default_config()` 按 3.3 节保留并委托给 `resolve_config(None)`，因删除 `superpicky_default_config` 后在非测试 lib 目标中无调用方，添加了 `#[allow(dead_code)]` 以通过 `cargo clippy --all-targets -- -D warnings`。
3. `src/settings.ts` 将原先未导出的 `load()` 导出为 `loadSettings()`，供 `src/settings.test.ts` 直接测试旧字段丢弃行为。
4. 真机第 4 项所用 6 张 NEF 副本时间间隔未形成连拍组（统计中 `Bursts: 0`），其余开始前摘要、实时日志、完成统计、网格星级及写回均已实测通过。

### 未解决问题
- 无。

---

## 7. 第 7 节审核清单自查

- [x] `resolve_config` 只有一处查找逻辑；前端传入的 `program` / `prefix_args` 不影响结果。
- [x] 正式版不读 `SUPERPICKY_ENGINE*`（`cfg!(debug_assertions)` 仅在调试版读取）。
- [x] `bundled_engine_path` macOS / Windows 路径正确，有对应平台测试。
- [x] Rust 单元测试覆盖全部 7 类场景，且不改全局环境变量。
- [x] `superpicky_open_download`、`superpickyOpenDownload`、`superpicky_default_config`、`superpickyDefaultConfig` 已删干净，`invoke_handler` 同步。
- [x] 设置页 SuperPicky 区块删干净，无残留未用 import / state（`pnpm build` 无警告）。
- [x] `loadSettings` 丢弃旧键，有测试。
- [x] 三种语言文案都已修改，含义一致。
- [x] `engine.lock.json` 能力列表覆盖 Birdsville 实际用到的全部 `engine_supports` / `CAP_*` 名字。
- [x] `embed-engine.sh`：`set -euo pipefail`、路径加引号、用 `ditto`、校验符号链接数与文件数、ad-hoc 重签 + verify、包内 `doctor` 验证；三种情况输出已附。
- [x] `pnpm test`、`pnpm build`、`cargo test`、`cargo clippy --all-targets -- -D warnings` 全绿。
- [x] 真机 7 项全部通过。
- [x] 无关文件零改动；仓库里没有引擎产物；`~/Documents/JamesAPPS/engine-builds/` 与 SuperPicky 仓库均未改动。

---

## 8. 审核修复

对照 `docs/REVIEW-2026-12-18-embedded-engine.md` 第 3 节仅修复 M1、M2：

- **修复提交**：`45a5e30`（`fix(ui): open SuperPicky culling settings from dialog and drop unused i18n keys`）
  - **M1**：`src/App.tsx` 中 `SuperPickyDialog` 的 `onOpenSettings` 将 `setSettingsPage("apps")` 改为 `setSettingsPage("superpicky")`，使「前往设置… / Configure…」直接打开「SuperPicky 选片」设置页。
  - **M2**：全仓 `grep` 复核无引用后，从 `src/i18n/locales/en.json`、`zh-CN.json`、`zh-TW.json` 同步删除 7 个未用 key：`spRun.notFoundGuide`、`spRun.downloadBtn`、`spRun.downloadUpdateBtn`、`spRun.specifyPath`、`settings.superpicky`、`settings.superpickyTest`、`settings.superpickyArgsHint`。
- **检查命令结果**：
  - `pnpm test`：`Test Files 42 passed (42)`，`Tests 218 passed (218)`（588ms）
  - `pnpm build`（含 `tsc && vite build`）：`✓ 2362 modules transformed.`，`✓ built in 217ms`

