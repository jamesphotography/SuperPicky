# 交付记录：界面文案改写 + 连拍浮层视频计数

- 日期：2026-12-18
- 仓库：`~/Documents/JamesAPPS/SuperPicky2026`
- 分支：`feat/copy-rewrite`（基于 `sp5` `1afaad94`）
- 对应开发文档：`docs/plans/2026-12-18-copy-rewrite.md`

---

## 1. 提交清单

| 顺序 | Commit | 说明 |
|---|---|---|
| 1 | `2c25c66f` | 提交开发文档 `docs/plans/2026-12-18-copy-rewrite.md` |
| 2 | `d4300673` | 第 1、2、5 节：三语语言文件逐字改写（保留 key 顺序，仅新增 `sp.sectionTitle`）、替换 `Grid.tsx:493` 与 `InfoPanel.tsx:463` 写死的 `SuperPicky`、`branding.test.ts` 新增三语 `SuperPicky` 白名单测试 |
| 3 | `2cab42b2` | 第 3 节：`burstStack.ts` 新增 `countBurstControlItems` 排除视频，`App.tsx` 改用该函数，`burstStack.test.ts` 新增 3 条单测 |
| 4 | `9fbafe54` | 第 4 节：`superpicky_run.rs` 与 `superpicky_writeback.rs` 报错字符串改用 `the culling engine` / `please reinstall SuperPicky` |
| 5 | （本提交） | 新增交付记录 `docs/DELIVERY-2026-12-18-copy-rewrite.md` |

---

## 2. 第 1 节：三语语言文件 `SuperPicky` 搜索结果

`git grep -n "SuperPicky" -- app/src/i18n/locales/`（仅剩白名单 8 个 key × 3 种语言）：

```text
app/src/i18n/locales/en.json:3:    "name": "SuperPicky"
app/src/i18n/locales/en.json:461:    "notInstalledBody": "The installation package may be incomplete. Please reinstall SuperPicky.",
app/src/i18n/locales/en.json:463:    "needsUpgradeBody": "Please reinstall SuperPicky. If the problem persists, send us the error details below.",
app/src/i18n/locales/en.json:1031:    "spKwPicked": "Picked tag (SuperPicky)",
app/src/i18n/locales/en.json:1326:    "unsupported": "The built-in culling engine does not match this version: ratings were written to XMP only, not to the culling records (report, rating folders). Please reinstall SuperPicky.",
app/src/i18n/locales/en.json:1346:    "unsupported": "The built-in culling engine does not match this version and cannot change species. Please reinstall SuperPicky.",
app/src/i18n/locales/en.json:1363:    "unsupported": "The built-in culling engine does not match this version, so settings cannot be changed here. Please reinstall SuperPicky.",
app/src/i18n/locales/en.json:1384:    "unsupported": "The built-in culling engine does not match this version and cannot run a health check. Please reinstall SuperPicky."
app/src/i18n/locales/zh-CN.json:3:    "name": "SuperPicky"
app/src/i18n/locales/zh-CN.json:442:    "notInstalledBody": "安装包可能不完整，请重新安装 SuperPicky。",
app/src/i18n/locales/zh-CN.json:444:    "needsUpgradeBody": "请重新安装 SuperPicky。如果问题仍在，请把下面的错误信息发给我们。",
app/src/i18n/locales/zh-CN.json:994:    "spKwPicked": "精选标签 (SuperPicky)",
app/src/i18n/locales/zh-CN.json:1289:    "unsupported": "内置选片引擎版本不匹配，星级只写进了 XMP，没有同步到选片记录（报告、星级目录）。请重新安装 SuperPicky。",
app/src/i18n/locales/zh-CN.json:1307:    "unsupported": "内置选片引擎版本不匹配，不支持改鸟种。请重新安装 SuperPicky。",
app/src/i18n/locales/zh-CN.json:1323:    "unsupported": "内置选片引擎版本不匹配，不能在这里改设置。请重新安装 SuperPicky。",
app/src/i18n/locales/zh-CN.json:1344:    "unsupported": "内置选片引擎版本不匹配，不支持体检。请重新安装 SuperPicky。"
app/src/i18n/locales/zh-TW.json:3:    "name": "SuperPicky"
app/src/i18n/locales/zh-TW.json:442:    "notInstalledBody": "安裝包可能不完整，請重新安裝 SuperPicky。",
app/src/i18n/locales/zh-TW.json:444:    "needsUpgradeBody": "請重新安裝 SuperPicky。如果問題仍在，請把下面的錯誤訊息發給我們。",
app/src/i18n/locales/zh-TW.json:924:    "spKwPicked": "精選標籤 (SuperPicky)",
app/src/i18n/locales/zh-TW.json:1289:    "unsupported": "內建選片引擎版本不符，星級只寫進了 XMP，沒有同步到選片記錄（報告、星級資料夾）。請重新安裝 SuperPicky。",
app/src/i18n/locales/zh-TW.json:1307:    "unsupported": "內建選片引擎版本不符，不支援改鳥種。請重新安裝 SuperPicky。",
app/src/i18n/locales/zh-TW.json:1323:    "unsupported": "內建選片引擎版本不符，不能在這裡改設定。請重新安裝 SuperPicky。",
app/src/i18n/locales/zh-TW.json:1344:    "unsupported": "內建選片引擎版本不符，不支援健檢。請重新安裝 SuperPicky。"
```

---

## 3. 第 4 节：后端报错字符串修改后 `grep` 结果

`grep -n '"[^"]*SuperPicky' src-tauri/src/superpicky_run.rs src-tauri/src/superpicky_writeback.rs`（仅剩 `SuperPickyEngine`、`.app`/`.exe`/测试路径、`please reinstall SuperPicky`）：

```text
src-tauri/src/superpicky_run.rs:184:                .join("Resources/engine/SuperPickyEngine/SuperPickyEngine"),
src-tauri/src/superpicky_run.rs:193:                .join("SuperPickyEngine")
src-tauri/src/superpicky_run.rs:194:                .join("SuperPickyEngine.exe"),
src-tauri/src/superpicky_run.rs:504:            format!("The culling engine exited with status {status}; please reinstall SuperPicky")
src-tauri/src/superpicky_run.rs:521:        .ok_or_else(|| "The culling engine does not support --cli version --json; please reinstall SuperPicky".to_string())?;
src-tauri/src/superpicky_run.rs:525:            "The culling engine CLI API version {} is too old; please reinstall SuperPicky",
src-tauri/src/superpicky_run.rs:1137:        let exe = Path::new("/X/SuperPicky.app/Contents/MacOS/superpicky");
src-tauri/src/superpicky_run.rs:1141:                "/X/SuperPicky.app/Contents/Resources/engine/SuperPickyEngine/SuperPickyEngine"
src-tauri/src/superpicky_run.rs:1149:        let exe = Path::new(r"C:\App\SuperPicky.exe");
src-tauri/src/superpicky_run.rs:1153:                r"C:\App\engine\SuperPickyEngine\SuperPickyEngine.exe"
src-tauri/src/superpicky_run.rs:1160:        let bundled = Path::new("/App/Contents/Resources/engine/SuperPickyEngine/SuperPickyEngine");
src-tauri/src/superpicky_run.rs:1173:        let bundled = Path::new("/App/Contents/Resources/engine/SuperPickyEngine/SuperPickyEngine");
src-tauri/src/superpicky_run.rs:1182:        let bundled = Path::new("/App/Contents/Resources/engine/SuperPickyEngine/SuperPickyEngine");
src-tauri/src/superpicky_run.rs:1211:            program: "/fake/custom/SuperPicky".into(),
src-tauri/src/superpicky_writeback.rs:292:            "The culling engine does not support {cap}; please reinstall SuperPicky"
```

---

## 4. 自动检查结果（第 6 节）

- `cd app && pnpm test`：**44 test files, 237 passed**（593ms，含 `branding.test.ts` 7 passed、`burstStack.test.ts` 16 passed）。
- `cd app && pnpm build`：`tsc && vite build` 通过（`✓ 2362 modules transformed`）。
- `cd app && cargo test --workspace`：全部通过（`superpicky` 438 passed / 0 failed / 13 ignored、`bv-xmp` 32 passed、`bv-preview` 16 + 6 + 13 + 1 doc-test passed）。
- `cd app/src-tauri && cargo clippy --all-targets -- -D warnings`：**0 warnings**。
- `git diff --stat sp5`：仅改动第 7 节允许的 `app/` 内 11 个文件 + 本次开发文档与交付记录，`app/` 以外无代码改动。

---

## 5. 真机验证结果（第 6 节，macOS 调试版）

使用完整路径打开 `app/target/debug/bundle/macos/SuperPicky.app`（已通过 `scripts/embed-engine.sh` 放入内置引擎 `4.7.0RC2`），测试目录为临时副本 `/tmp/sp5-copy-test`（3 张鸟类 NEF 副本 + 1 段 1 秒视频 `test_clip.mp4`，测完已清理）：

1. **网格工具栏、文件夹右键菜单、选片对话框标题（简体中文）**：
   - 网格工具栏按钮显示 `选片`（AXCheckBox `"选片"`）；
   - 文件夹树右键菜单显示 `选片…`；
   - 选片对话框标题为 `选片`，检测中提示 `正在检查选片引擎…`（截图 `copy-1-dialog.png`）。
2. **运行选片（照片副本）**：
   - 运行中对话框标题为 `正在选片…`（截图 `copy-2-running.png`）；
   - 完成后标题为 `选片完成`。
3. **设置窗口左侧与「关于」页**：
   - 简体中文：左侧导航 `选片`，关于页 `选片引擎`（截图 `copy-3-settings-zhcn.png`）；
   - 繁体中文：左侧导航 `選片`，关于页 `選片引擎`；
   - 英文：左侧导航 `Culling`，关于页 `CULLING ENGINE`，网格工具栏 `Cull`，信息面板 `CULLING`。
4. **信息面板与精选皇冠**：
   - 信息面板选片数据区标题为 `选片结果`；
   - `_Z9W1525.NEF`（3★ 入选）显示精选皇冠图标，悬停 `title` 为 `精选`（截图 `copy-4-grid-info.png`）。
5. **含视频的已选片目录连拍浮层**：
   - `/tmp/sp5-copy-test` 含 3 张已选片 NEF + 1 段 `test_clip.mp4`；
   - 打开连拍浮层显示 `本文件夹的连拍分组在选片时已经确定。要改分组，请到「设置 → 选片」调整连拍参数后重新选片。`（`engineAll`），且滑块、预设按钮与「恢复默认」全部禁用（截图 `copy-5-burst-video.png`）。

---

## 6. 偏离与说明

- 无任何偏离，所有文案严格逐字照抄文档第 1 节表格，未增删或重排 key。

---

## 7. 第 9 节审核清单自查

- [x] 表格里每个 key 三种语言逐字一致；英文复数两种形式都已修改；无 key 重排、无多余增删。
- [x] 三语搜 `SuperPicky` 只剩白名单 8 个 key；`branding.test.ts` 白名单测试已加并会在多出一条时失败。
- [x] `Grid.tsx:493` 与 `InfoPanel.tsx:463` 两处写死文字已改；`sp.sectionTitle` 三语齐全。
- [x] 视频计数：`countBurstControlItems` 纯函数 + 3 条单测；`burstControlMode` 未改；选过片且有视频的文件夹实测显示 `engineOnly`。
- [x] 后端错误字符串按规则改完，测试全绿未删测试。
- [x] `pnpm test`、`pnpm build`、`cargo test --workspace`、`cargo clippy --all-targets -- -D warnings` 全绿；`app/` 以外无代码改动。
- [x] 真机 5 项（含繁体、英文快速复核）全部通过。
