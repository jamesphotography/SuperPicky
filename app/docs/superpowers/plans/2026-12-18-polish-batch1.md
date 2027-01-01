# 开发文档：5.0 前界面收尾第一批（菜单汉化 / 设置页重复标题 / 连拍浮层说明）

- 日期：2026-12-18
- 执行：Antigravity；审核：Claude
- 涉及两个仓库：**A、C 部分在 Birdsville**，**B 部分在 SuperPicky2026**（只改 3 个语言文件和 1 行设置表）。
- 交付记录：`docs/DELIVERY-2026-12-18-polish-batch1.md`（Birdsville 仓库），格式照 `docs/DELIVERY-2026-12-18-embedded-engine.md`。

---

## 0. 开工前

1. 确认 `feat/embedded-engine` 已合进 Birdsville `main`（`git log main` 里能看到 `9272f7f`）。没合就先停下来问负责人。
2. Birdsville：从 `main` 开新分支 `feat/polish-batch1`，先把本文件提交进去（第一个提交只放这份文档）。
3. SuperPicky2026：从 `sp5` 开新分支 `feat/settings-format-label`。

背景：这三项是第一次真机测试留下的问题（记录在 SuperPicky2026 `docs/plans/2026-12-17-integration-step3-feature-inventory.md` 的「遗留」一节），都已经确认要修、怎么修，不需要再讨论。

### 本任务不做（不要碰）

- 应用改名、包标识（`com.birdsville.app`）、图标，以后另排期。菜单里的 `Birdsville` 字样这次**照旧**，只是放进翻译里（见 A.3）。
- 选片对话框里「引擎缺失时按钮还能点」：我已经复查过，`SuperPickyDialog.tsx:504/513/578` 三个按钮在引擎没就绪时**已经是禁用状态**（`opacity-40`），上次审核记录说错了，**不用改**。
- 引擎 `--json` 输出里混着非 JSON 行，Birdsville 能容忍，这次不改。
- 识鸟面板、鸟名查询、签名公证、CI、Windows 打包。

---

## A. Birdsville：原生菜单全部跟随界面语言

### A.1 现状

- 菜单在 `src-tauri/src/lib.rs:1627-1706` 里用英文写死建好。
- 只有 6 项会改成当前语言：前端 `src/App.tsx:1749-1759` 调 `setFileMenuLabels`（`src/api.ts:359-366`），后端 `set_file_menu_labels`（`lib.rs:897-913`）逐项 `set_text`，菜单项句柄存在 `FileMenuState`（`lib.rs:855-862`）。
- 一直是英文的：文件菜单里的 Quick Export… / Batch Rename… / Edit Metadata / EXIF… / Metadata Filter；「Edit」「Window」两个菜单的标题和里面所有项；macOS 应用菜单（About / Services / Hide / Hide Others / Show All / Quit）。

### A.2 怎么改

**后端（`lib.rs`）**

1. `FileMenuState` 改名为 `MenuState`，把**所有**需要翻译的菜单句柄都存进去：
   - 文件菜单：原来 6 个 + `quick_export_item`、`batch_rename_item`、`edit_meta_item`、`meta_filter_item`。
   - `edit_submenu`、`window_submenu`（`Submenu<Wry>`）。
   - 编辑、窗口、应用菜单里的预置项：现在是 `SubmenuBuilder` 的 `.undo()` `.redo()` `.cut()` … 链式写法，拿不到句柄。改成先用 `PredefinedMenuItem::undo(app, None)?` 等创建，存起来，再 `.item(&x)` 放进菜单。`PredefinedMenuItem` 有 `set_text`（tauri 2.13，`menu/predefined.rs:571`）。
   - macOS 应用菜单那几项放在 `#[cfg(target_os = "macos")]` 里的，`MenuState` 里对应字段用 `Option<PredefinedMenuItem<Wry>>`，非 macOS 为 `None`。
   - `set_file_menu_enabled` 改用 `MenuState`，行为不变。
2. 把 `set_file_menu_labels` 换成 `set_menu_labels(labels: MenuLabels, menu: State<'_, MenuState>)`：
   - `MenuLabels` 是 `#[derive(serde::Deserialize)] #[serde(rename_all = "camelCase")]` 的结构体，一个字段对应一个菜单项（字段清单见 A.3）。不要再加一长串参数。
   - 窗口菜单的「最大化」那一项：macOS 用 `labels.zoom`，其他系统用 `labels.maximize`（`cfg!(target_os = "macos")` 选）。
   - 每个 `set_text` 的错误照旧忽略（`let _ =`），和现在一致。
   - 在 `invoke_handler` 里把旧命令名换成新命令名（`lib.rs:1794`）。

**前端**

3. `src/api.ts`：`setFileMenuLabels` 换成 `setMenuLabels(labels: MenuLabels)`，导出 `MenuLabels` 类型，字段和 Rust 一一对应。
4. `src/App.tsx:1749-1759`：改成调用 `setMenuLabels`，所有字段都用 `t(...)` 填；应用名用插值 `t("menu.quit", { app: APP_NAME })`，`APP_NAME` 在 App.tsx 顶部定义成常量 `"Birdsville"`（以后改名只改这一处）。依赖数组不变（`[i18n.language, t]`）。

### A.3 文案（三种语言照抄，key 放在现有 `menu` 段里）

已有的 `menu.file`、`menu.openFolder`、`menu.ingest`、`fileops.moveTo/copyTo/moveToTrash` 不动。新增：

| key | en | zh-CN | zh-TW |
|---|---|---|---|
| `menu.quickExport` | Quick Export… | 快速导出… | 快速匯出… |
| `menu.batchRename` | Batch Rename… | 批量重命名… | 批次重新命名… |
| `menu.editMetadata` | Edit Metadata / EXIF… | 编辑元数据 / EXIF… | 編輯中繼資料 / EXIF… |
| `menu.metadataFilter` | Metadata Filter | 元数据筛选 | 中繼資料篩選 |
| `menu.edit` | Edit | 编辑 | 編輯 |
| `menu.undo` | Undo | 撤销 | 還原 |
| `menu.redo` | Redo | 重做 | 重做 |
| `menu.cut` | Cut | 剪切 | 剪下 |
| `menu.copy` | Copy | 拷贝 | 拷貝 |
| `menu.paste` | Paste | 粘贴 | 貼上 |
| `menu.selectAll` | Select All | 全选 | 全選 |
| `menu.window` | Window | 窗口 | 視窗 |
| `menu.minimize` | Minimize | 最小化 | 縮到最小 |
| `menu.zoom` | Zoom | 缩放 | 縮放 |
| `menu.maximize` | Maximize | 最大化 | 最大化 |
| `menu.closeWindow` | Close Window | 关闭窗口 | 關閉視窗 |
| `menu.about` | About {{app}} | 关于 {{app}} | 關於 {{app}} |
| `menu.services` | Services | 服务 | 服務 |
| `menu.hide` | Hide {{app}} | 隐藏 {{app}} | 隱藏 {{app}} |
| `menu.hideOthers` | Hide Others | 隐藏其他 | 隱藏其他 |
| `menu.showAll` | Show All | 全部显示 | 顯示全部 |
| `menu.quit` | Quit {{app}} | 退出 {{app}} | 結束 {{app}} |

- 「…」是单个字符 U+2026，和现有 `menu.openFolder` 一致，不要写成三个点。
- 快捷键（`accelerator`）一个都不改。
- 建菜单时的英文初始文字保留（应用刚启动、前端还没发翻译前显示的就是它）。

### A.4 测试

- 前端：在现有测试里加一条（放 `src/` 下新文件 `menuLabels.test.ts` 即可）：三种语言文件里 A.3 的 22 个 key 都存在、非空；`about/hide/quit` 三个含 `{{app}}`。
- Rust：`MenuLabels` 能从 camelCase JSON 反序列化（一条单元测试，给全字段的 JSON，断言两三个字段值）。

---

## B. SuperPicky2026：设置页「处理的文件格式」标题出现两次

### B.1 现状

`core/settings_schema.py:506` 的 `format_filter_mode`（全部 / 只处理选中的格式）和 `:511` 的 `format_filter_groups`（格式勾选列表）用的是同一个标签 `settings.culling_formats_section`。Birdsville 的设置页（`EngineSettingsPage.tsx:279-290`）把每个字段的 `label` 都显示出来，所以「处理的文件格式」连着出现两次。

### B.2 怎么改

1. `core/settings_schema.py:511`：`format_filter_groups` 的标签改成新 key `settings.culling_formats_groups_label`。`format_filter_mode` 不动。
2. 三个语言文件 `locales/zh_CN.json`、`locales/en_US.json`、`locales/zh_TW.json` 的 `settings` 段，紧跟在 `culling_formats_section` 后面加：
   - zh_CN：`"culling_formats_groups_label": "勾选要处理的格式"`
   - en_US：`"culling_formats_groups_label": "Formats to include"`
   - zh_TW：`"culling_formats_groups_label": "勾選要處理的格式"`
3. 用 Python 改 json（`open(..., encoding="utf-8")`，`json.dump(..., ensure_ascii=False, indent=<和原文件相同>)`），或手工编辑。**不要用 sed/awk 改含中文的文件**。改完 `git diff` 只应看到新增的那一行，不能有整文件重排。
4. 测试：在 `tests/test_cli_config.py` 加一条：设置表里同一小节内**不允许**两个字段的 `label_key` 相同（遍历所有小节，凡重复即失败）。先跑一遍确认这条在改之前会失败、改之后通过。

### B.3 验证

- `python3 -m py_compile core/settings_schema.py`
- 在仓库根目录 `python3 -m pytest tests/test_cli_config.py -q`，再跑全量 `python3 -m pytest -q`（用系统 python3，**不要用 `.venv`**；一次只跑一轮，不要并行开两个 pytest）。
- `python3 main.py --cli config get --json --lang zh_CN`，确认 `format_filter_groups` 的 `label` 是「勾选要处理的格式」。

> 说明：Birdsville 内置的引擎是固定构建（`engine.lock.json` 里的 `0f20a427`），**B 部分不会出现在内置引擎里**，引擎重新构建由 Claude 负责，你不用管。在 Birdsville 里看效果用调试版 + 环境变量指向源码引擎（见 D.2）。

---

## C. Birdsville：连拍浮层说明「速度 / 最少张数」对已选片照片不起作用

### C.1 现状

- 网格分组在 `src/App.tsx:950-977`：有 SuperPicky 记录的照片（`sp.records[i]` 存在）走 `superpickyBurstStacks`，按引擎写的 `(batch, burstId)` 分组；其余照片走 `detectBurstStacks`，才用浮层里的「连拍速度」「最少张数」。
- 所以文件夹全部选过片时，拖动这两个滑块完全没反应；部分选过片时只影响没选片的那部分。浮层（`src/BurstStackPopover.tsx`）里没有任何说明，真机测试时被当成 bug。
- 分组以引擎为准是已拍板的规则，**不改分组逻辑**，只加说明并在无效时禁用。

### C.2 怎么改

1. `App.tsx` 在算 `burstStacks` 的地方顺便算出两个数（同一个 `useMemo` 或旁边新的 `useMemo`，依赖同样的东西）：
   - `culledCount`：`baseItems` 里有 `sp.records[i]` 的照片数（就是现在的 `culled.length`）。
   - `otherCount`：`baseItems.length - culledCount`。
2. `BurstStackControlProps` 加两个字段 `culledCount: number`、`otherCount: number`，`App.tsx:2908` 附近的 `burstControl={{…}}` 传进去。
3. `BurstStackPopover.tsx` 两个滑块区块的上方（`mt-2.5 space-y-3` 那个 div 的第一个子元素）加一行说明，`text-2xs text-text-tertiary`：
   - `culledCount > 0 && otherCount > 0` → `t("burstStack.engineMixed", { culled, others })`
   - `culledCount > 0 && otherCount === 0` → `t("burstStack.engineAll")`，并且两个滑块、5/10/15/20/30 预设按钮、「恢复默认」都 `disabled`，滑块区块加 `opacity-40`。
   - `culledCount === 0` → 不显示说明，行为和现在完全一样。
4. 文案（加在 `burstStack` 段）：

| key | en | zh-CN | zh-TW |
|---|---|---|---|
| `burstStack.engineMixed` | {{culled}} culled photos are grouped as SuperPicky decided; the settings below only affect the other {{others}}. | 已选片的 {{culled}} 张按 SuperPicky 的连拍分组显示，下面两项只影响其余 {{others}} 张。 | 已選片的 {{culled}} 張按 SuperPicky 的連拍分組顯示，下面兩項只影響其餘 {{others}} 張。 |
| `burstStack.engineAll` | Bursts in this folder were grouped by SuperPicky during culling. To change them, adjust the burst settings in Settings → SuperPicky culling and cull again. | 本文件夹的连拍分组由 SuperPicky 选片时决定。要改分组，请到「设置 → SuperPicky 选片」调整连拍参数后重新选片。 | 本資料夾的連拍分組由 SuperPicky 選片時決定。要改分組，請到「設定 → SuperPicky 選片」調整連拍參數後重新選片。 |

   「设置 → SuperPicky 选片」要和设置窗口里实际显示的页名一致：先看三种语言里设置页导航的文字（`SettingsWindow.tsx` 用的 key），不一致就以设置窗口为准改上面的文案，并在交付记录里写明。

### C.3 测试

- 浮层组件测试（参考现有 `*.test.tsx` 的写法；如果仓库没有组件测试环境，就把「显示哪种说明、是否禁用」抽成一个纯函数 `burstControlMode(culled, others): "normal" | "mixed" | "engineOnly"` 放 `burstStack.ts`，在 `burstStack.test.ts` 里测三种情况，组件只调用它）。**优先用纯函数方案**，不要为此新增测试依赖。

---

## D. 验证

### D.1 自动检查（两个仓库都要过）

Birdsville：
- `pnpm test`、`pnpm build`
- `cd src-tauri && cargo test && cargo clippy --all-targets -- -D warnings`（clippy 现在是 0 警告，保持 0）

SuperPicky2026：见 B.3。

### D.2 真机检查（macOS 调试版）

1. `pnpm tauri build --debug --bundles app`，用 `open` 打开生成的 `.app`（裸二进制不行）。
2. 用源码引擎看 B 部分：启动前设置 `SUPERPICKY_ENGINE=python3`、`SUPERPICKY_ENGINE_ARGS="<SuperPicky2026 绝对路径>/main.py --cli"`（只在调试版生效），例如在终端里 `SUPERPICKY_ENGINE=… SUPERPICKY_ENGINE_ARGS=… open -a <.app 路径>`；如果 `open` 不传环境变量，就直接运行 `.app/Contents/MacOS/` 里的可执行文件。
3. 逐项看并截图（截图放交付记录里或写清看到了什么）：
   - 界面语言切到简体中文：文件 / 编辑 / 窗口 / 应用菜单全部是中文，快捷键还在；切到繁体、英文各看一次；**不重启**直接切语言，菜单立刻跟着变。
   - 设置 → SuperPicky 选片：「处理的文件格式」只出现一次，选「只处理选中的格式」后下面勾选列表的标题是「勾选要处理的格式」。
   - 连拍浮层：用一个**选片过的照片副本文件夹**看到「engineAll」说明且滑块禁用；往里面再拷几张没选片的连拍照片后看到「engineMixed」说明且滑块可用；没选片过的文件夹不显示说明。
4. 只用照片**副本**测试，不要对原始照片跑选片。

---

## E. 禁止事项

- 不改分组逻辑（`superpickyBurstStacks` / `detectBurstStacks` 的行为）、不改快捷键、不改引擎命令行和 `--jsonl` 格式。
- SuperPicky2026 只允许改 B.2 列出的 4 个文件和 `tests/test_cli_config.py`；不碰 `sp5` 以外的分支，不改 Qt 界面代码。
- 不新增 npm / cargo / pip 依赖。
- 不顺手重排、格式化无关文件；语言 json 只新增行，不重排已有 key。
- 不推送、不合并、不打 tag、不改版本号。

## F. 交付方式

- Birdsville `feat/polish-batch1`：A、C 各一个提交（加上第一个文档提交），最后一个提交写交付记录。
- SuperPicky2026 `feat/settings-format-label`：一个提交。
- 交付记录写：每个提交 hash、每部分改了哪些文件哪几行、D.1 各命令的结果（测试数）、D.2 每一项看到的结果；做不到或偏离本文档的地方单独列出并说明原因。

## G. 审核清单（Claude 审核时逐条核对）

1. 菜单 22 个新 key 三语齐全、和 A.3 一致；`{{app}}` 插值正确；U+2026。
2. `MenuState` 覆盖所有可见菜单项；非 macOS 下编译通过（应用菜单字段为 `None`，无未使用警告）。
3. 旧命令 `set_file_menu_labels` / `setFileMenuLabels` 全仓无残留引用。
4. 快捷键与原来逐项相同（对比 `lib.rs` diff）。
5. B：只新增 1 个 key、改 1 行标签；重复标签测试改前失败、改后通过；全量 pytest 绿。
6. C：三种模式判定正确；`culledCount === 0` 时浮层与改动前完全一样；分组逻辑零改动。
7. `pnpm test`、`pnpm build`、`cargo test`、`cargo clippy` 全绿，clippy 0 警告。
8. 真机：三种语言菜单、设置页标题、连拍浮层三种情况都按 D.2 看过。
