# 交付记录：5.0 前界面收尾第一批（菜单汉化 / 设置页重复标题 / 连拍浮层说明）

- 日期：2026-12-18
- 对应开发文档：`docs/superpowers/plans/2026-12-18-polish-batch1.md`
- 仓库与分支：
  - **Birdsville**（A、C 部分）：`feat/polish-batch1`（基于 `main` `a250e99`，已含 `9272f7f`）
  - **SuperPicky2026**（B 部分）：`feat/settings-format-label`（基于 `sp5` `0f20a427`）

---

## 1. 提交清单

### Birdsville（`feat/polish-batch1`）

| Commit | 一句话说明 |
|---|---|
| `17b3d3f` | 提交开发文档 `docs/superpowers/plans/2026-12-18-polish-batch1.md` |
| `14eeb42` | A 部分：原生菜单（文件 / 编辑 / 窗口 / macOS 应用菜单）全部随界面语言实时切换及前后端测试 |
| `fd9fb6c` | C 部分：连拍浮层按 `normal` / `mixed` / `engineOnly` 显示说明并在全选片目录禁用滑块与按钮 |
| （本提交） | 新增交付记录 `docs/DELIVERY-2026-12-18-polish-batch1.md` |

### SuperPicky2026（`feat/settings-format-label`）

| Commit | 一句话说明 |
|---|---|
| `c57fb6c3` | B 部分：`format_filter_groups` 改用独立翻译键 `settings.culling_formats_groups_label`，新增三语翻译与防重复单测 |

---

## 2. 改动文件清单（含行号范围）

### A 部分（Birdsville，`14eeb42`）
- `src-tauri/src/lib.rs`
  - L375-426：`tests::menu_labels_deserializes_from_camel_case_json` 单元测试
  - L892-985：`FileMenuState` 改名为 `MenuState`（纳入文件菜单其余 4 项、编辑/窗口子菜单及预置项、macOS 应用菜单 `Option<PredefinedMenuItem<Wry>>`），新增 `MenuLabels`（`#[serde(rename_all = "camelCase")]`）
  - L1012-1067：`set_file_menu_enabled` 改用 `MenuState`；`set_file_menu_labels` 替换为 `set_menu_labels(labels: MenuLabels, menu: State<'_, MenuState>)`（窗口最大化项按 `cfg!(target_os = "macos")` 选 `zoom` / `maximize`）
  - L1790-1895：编辑、窗口、macOS 应用菜单改用 `PredefinedMenuItem::*` 保存句柄并装入 `MenuState`；原有快捷键未改动
  - L1950：`invoke_handler` 中 `set_file_menu_labels` 替换为 `set_menu_labels`
- `src/api.ts`（L357-390）：导出 `MenuLabels` 接口，`setFileMenuLabels` 替换为 `setMenuLabels`
- `src/App.tsx`（L10, L43, L1751-1786）：顶部新增 `const APP_NAME = "Birdsville"`；`useEffect` 改调 `setMenuLabels`，`about` / `hide` / `quit` 使用 `{{app}}` 插值
- `src/i18n/locales/en.json`（L318-344）、`zh-CN.json`（L309-335）、`zh-TW.json`（L309-335）：`menu` 段新增 22 个 key（单字符 `…` U+2026、`{{app}}` 插值）
- `src/menuLabels.test.ts`（新增，L1-54）：校验三语 22 个新 key 全部存在非空，且 `about`/`hide`/`quit` 含 `{{app}}`

### B 部分（SuperPicky2026，`c57fb6c3`）
- `core/settings_schema.py`（L511）：`format_filter_groups` 标签键改为 `"settings.culling_formats_groups_label"`
- `locales/zh_CN.json`（L682）：新增 `"culling_formats_groups_label": "勾选要处理的格式"`
- `locales/en_US.json`（L682）：新增 `"culling_formats_groups_label": "Formats to include"`
- `locales/zh_TW.json`（L682）：新增 `"culling_formats_groups_label": "勾選要處理的格式"`
- `tests/test_cli_config.py`（L84-94）：新增 `test_no_duplicate_label_keys_within_section`（改前实测失败：`AssertionError: duplicate label_key 'settings.culling_formats_section' in section 'rating': 'format_filter_mode' and 'format_filter_groups'`，改后通过）

### C 部分（Birdsville，`fd9fb6c`）
- `src/burstStack.ts`（L328-338）：新增 `BurstControlMode` 类型与纯函数 `burstControlMode(culled, others)`
- `src/burstStack.test.ts`（L5, L218-232）：新增 `burstControlMode` 三种情况单测
- `src/BurstStackPopover.tsx`（L6, L22-23, L55-57, L102-182）：`BurstStackControlProps` 新增 `culledCount` / `otherCount`；按 `burstControlMode` 在滑块上方显示 `engineMixed` / `engineAll` 说明，`engineOnly` 时禁用两个滑块、5/10/15/20/30 预设按钮与「恢复默认」并加 `opacity-40`；`normal` 模式保持原样
- `src/App.tsx`（L981-984, L2942-2943）：计算 `culledCount` / `otherCount` 并传入 `burstControl`
- `src/i18n/locales/en.json`（L1282-1283）、`zh-CN.json`（L1245-1246）、`zh-TW.json`（L1175-1176）：`burstStack` 段新增 `engineMixed`、`engineAll`（已核对三语 `settingsWindow.superpicky` 分别为 `SuperPicky culling` / `SuperPicky 选片` / `SuperPicky 選片`，与文档文案完全一致）

---

## 3. 自动检查结果（D.1 / B.3）

### Birdsville
1. `pnpm test`：
   ```text
   Test Files  43 passed (43)
        Tests  227 passed (227)
     Duration  618ms
   ```
2. `pnpm build`（含 `tsc && vite build`）：
   ```text
   ✓ 2362 modules transformed.
   dist/assets/index-DP7j_Tzo.js  1,157.24 kB │ gzip: 337.83 kB
   ✓ built in 227ms
   ```
3. `cd src-tauri && cargo test`：
   ```text
   test result: ok. 438 passed; 0 failed; 13 ignored; 0 measured; 0 filtered out; finished in 4.69s
   ```
4. `cd src-tauri && cargo clippy --all-targets -- -D warnings`：
   ```text
   Finished `dev` profile [unoptimized + debuginfo] target(s) in 0.43s
   ```

### SuperPicky2026（系统 `python3`）
1. `python3 -m py_compile core/settings_schema.py`：退出码 0，无报错。
2. `python3 -m pytest tests/test_cli_config.py -q`：`56 passed in 3.17s`。
3. `python3 main.py --cli --lang zh_CN config get --json`：
   ```text
   format_filter_mode => 处理的文件格式
   format_filter_groups => 勾选要处理的格式
   ```
   （注：文档 B.3 命令行示例把 `--lang zh_CN` 写在 `config get` 后面，CLI 实际要求全局参数 `--lang` 位于子命令 `config` 之前。）
4. 全量 `python3 -m pytest -q`：
   ```text
   2311 passed, 1 skipped, 8 warnings in 705.38s (0:11:45)
   ```

---

## 4. 真机检查结果（D.2，macOS 调试版）

使用 `pnpm tauri build --debug --bundles app` 构建后，以 `SUPERPICKY_ENGINE=python3 SUPERPICKY_ENGINE_ARGS="/Users/jameszhenyu/Documents/JamesAPPS/SuperPicky2026/main.py --cli" target/debug/bundle/macos/Birdsville.app/Contents/MacOS/birdsville` 启动，测试照片使用临时副本 `/tmp/bv-polish-test`（测完已清理）：

1. **三语原生菜单实时切换（不重启）**：
   - 切到简体中文：应用菜单（`关于 Birdsville`、`服务`、`隐藏 Birdsville`、`隐藏其他`、`全部显示`、`退出 Birdsville`）、`文件`（`打开文件夹…`、`快速导出…`、`批量重命名…`、`编辑元数据 / EXIF…`、`元数据筛选` 等）、`编辑`（`撤销`、`重做`、`剪切`、`拷贝`、`粘贴`、`全选`）、`窗口`（`最小化`、`缩放`、`关闭窗口`）全部即时切换为简体中文，快捷键保留。
   - 切到繁体中文：菜单即时更新为 `關於 Birdsville`、`服務`、`隱藏 Birdsville`、`顯示全部`、`結束 Birdsville`、`檔案`、`快速匯出…`、`批次重新命名…`、`編輯中繼資料 / EXIF…`、`中繼資料篩選`、`編輯`、`還原`、`剪下`、`視窗`、`縮到最小`、`縮放`、`關閉視窗`。
   - 切回英文：菜单即时恢复英文（`About Birdsville`、`File`、`Quick Export…`、`Edit`、`Window`、`Minimize`、`Zoom`、`Close Window` 等）。
2. **设置 → SuperPicky 选片（源码引擎，只读未改设置）**：
   - 简体中文下「处理的文件格式」只出现一次；当前选项为「只处理下面勾选的格式」，下方勾选列表标题显示为「勾选要处理的格式」。
   - 截图：`/Users/jameszhenyu/.gemini/antigravity/brain/2e617223-ecd7-4c2d-b7a4-1df1d436eccd/polish-b-format-label.png`
3. **连拍浮层三种状态（照片副本 `/tmp/bv-polish-test`）**：
   - **未选片（4 张 NEF 副本）**：打开连拍浮层无说明文字，`Reset defaults` 及滑块均可用（截图 `polish-c1-normal.png`）。
   - **全部已选片（对 4 张副本跑完选片）**：浮层显示 `Bursts in this folder were grouped by SuperPicky during culling. To change them, adjust the burst settings in Settings → SuperPicky culling and cull again.`，且 `Reset defaults`、两个滑块及 `5/10/15/20/30` 预设按钮均为禁用状态（截图 `polish-c2-engine-all.png`）。
   - **混合目录（再拷入 2 张未选片 NEF 副本并刷新）**：浮层显示 `4 culled photos are grouped as SuperPicky decided; the settings below only affect the other 2.`，`Reset defaults` 及滑块恢复可用（截图 `polish-c3-mixed.png`）。

---

## 5. 与开发文档不一致之处 / 未解决问题

- 无设计偏离或未解决问题。仅记录一处命令行参数顺序说明：B.3 验证中 `main.py --cli` 的 `--lang` 为全局选项，需放在 `config get` 之前（`python3 main.py --cli --lang zh_CN config get --json`）。

---

## 6. 第 G 节审核清单自查

- [x] 菜单 22 个新 key 三语齐全、与 A.3 一致；`{{app}}` 插值正确；单字符 `…`（U+2026）。
- [x] `MenuState` 覆盖所有可见菜单项；非 macOS 下应用菜单字段为 `None`，无未使用警告。
- [x] 旧命令 `set_file_menu_labels` / `setFileMenuLabels` 全仓零残留。
- [x] 快捷键与改动前逐项一致。
- [x] B 部分只新增 1 个 key、改 1 行标签；重复标签测试改前失败、改后通过；全量 pytest 全绿。
- [x] C 部分三种模式判定正确；`culledCount === 0` 时浮层与改动前完全一致；分组逻辑零改动。
- [x] `pnpm test`、`pnpm build`、`cargo test`、`cargo clippy --all-targets -- -D warnings` 全绿，clippy 0 警告。
- [x] 真机三项（三语菜单、设置页标题、连拍浮层三种情况）全部按 D.2 验证通过。
