# 开发文档：界面文案改写（SuperPicky 不再是「另一个程序」）+ 连拍浮层视频计数

- 日期：2026-12-18
- 执行：Antigravity；审核：Claude
- 仓库：SuperPicky2026，从 `sp5` 开新分支 `feat/copy-rewrite`。本文件的路径除特别说明外都相对 `app/`。
- 交付记录：`docs/DELIVERY-2026-12-18-copy-rewrite.md`（仓库根目录的 `docs/`）。

---

## 0. 背景与原则

外壳改名后，App 本身就叫 SuperPicky，但界面里还有大约 50 条文案把 SuperPicky 当成「另一个程序」：「使用 SuperPicky 选片」「这台电脑上的 SuperPicky 版本较旧，请升级 SuperPicky」。在 SuperPicky 里读到这些话很别扭，「请升级 SuperPicky」也已经不对：引擎是装在 App 里的，用户没法单独升级它。

改写原则（新文案已经按这些原则写好，照抄即可，**不要自己改措辞**）：

1. 讲引擎做的事，就说「选片」；讲引擎本身，就说「选片引擎」；讲 `.superpicky/report.db` 里的数据，就说「选片记录」。
2. 「版本较旧，请升级」一律改为「内置选片引擎版本不匹配，请重新安装 SuperPicky」。内置引擎和外壳是一起发布的，只有安装包损坏或混装才会出现。
3. 只有指 App 本身时才写 SuperPicky（「重新安装 SuperPicky」「关于」页）。

### 本任务不做

- 不改任何功能和逻辑（第 3 节的视频计数除外），不改 i18n key 名，不删 key，不新增除第 2 节列出之外的 key。
- 不改代码里的标识符、函数名、注释（`superpicky*`、`sp*` 之类都不动）。
- 不改 Python 引擎（仓库根目录）的任何文件。
- `notInstalledBody`、`needsUpgradeBody`、`app.name`、`exifEditor.spKwPicked`（精选标签的来源说明，保留 SuperPicky 正确）不改。

---

## 1. 文案替换表（三个语言文件：`src/i18n/locales/zh-CN.json`、`zh-TW.json`、`en.json`）

- 用 Python 读写 json（`encoding="utf-8"`，`ensure_ascii=False`，缩进与原文件一致），或手工编辑。**不要用 sed/awk**。改完 `git diff` 只能看到值的变化，不能有 key 重排。
- 英文有复数形式的 key（`_one` / `_other`）在表格里用「one：…；other：…」给出；中文那边的 key 名以文件里实际存在的为准（有的不带后缀，有的只有 `_other`），只改值，不增删 key。
- 引号、书名号照表格原样：中文用「」或“”与原文一致，英文用原文的 “ ” 。

| key | zh-CN | zh-TW | en |
|---|---|---|---|
| `error.superpickyDbUnreadable` | 无法读取选片记录（可能已损坏、正被使用或版本不支持），选片数据未显示：{{detail}} | 無法讀取選片記錄（可能已損毀、正被使用或版本不支援），選片資料未顯示：{{detail}} | Could not read the culling records (damaged, in use, or an unsupported version), so culling data is not shown: {{detail}} |
| `info.fillFromSp` | 一键填入识别出的鸟种 | 一鍵填入辨識出的鳥種 | Fill in the identified species |
| `fileops.moveNotice` | 移动后，Lightroom / DxO 中指向原路径的记录会显示找不到文件，选片记录也不会跟着移动。 | 移動後，Lightroom / DxO 中指向原路徑的記錄會顯示找不到檔案，選片記錄也不會跟著移動。 | After moving, Lightroom / DxO will show these files as missing, and culling records will not move with them. |
| `spRun.gridBtn` | 选片 | 選片 | Cull |
| `spRun.folderMenu` | 选片… | 選片… | Cull… |
| `spRun.title` | 选片 | 選片 | Cull Photos |
| `spRun.runningTitle` | 正在选片… | 正在選片… | Culling… |
| `spRun.doneTitle` | 选片完成 | 選片完成 | Culling Complete |
| `spRun.pausedTitle` | 选片已暂停 | 選片已暫停 | Culling Paused |
| `spRun.failedTitle` | 选片失败 | 選片失敗 | Culling Failed |
| `spRun.probing` | 正在检查选片引擎… | 正在檢查選片引擎… | Checking the culling engine… |
| `spRun.metadataNote` | 评分会写入照片的元数据，Lightroom 等软件可以直接读取。 | 評分會寫入照片的中繼資料，Lightroom 等軟體可以直接讀取。 | Ratings are written to the photos' metadata, which Lightroom and other apps can read. |
| `spRun.folderProcessedBadge` | 已选片 | 已選片 | Culled |
| `spRun.alreadyProcessedTitle` | 此文件夹已经选过片 | 此資料夾已經選過片 | This folder has already been culled |
| `spRun.confirmResetAndRun` | 将先把照片从分类子文件夹安全移回，清除旧的选片记录，再重新选片。确认继续？ | 將先把照片從分類子資料夾安全移回，清除舊的選片記錄，再重新選片。確認繼續？ | Photos will be moved back out of the sorted subfolders and the old culling records cleared before culling again. Continue? |
| `spRun.confirmResetOnly` | 将把照片从分类子文件夹安全移回，并清除 .superpicky 选片记录。确认继续？ | 將把照片從分類子資料夾安全移回，並清除 .superpicky 選片記錄。確認繼續？ | Photos will be moved back out of the sorted subfolders and the .superpicky culling records removed. Continue? |
| `spRun.statusForceKilled` | 选片引擎未在 15 秒内退出，已强制结束。 | 選片引擎未在 15 秒內退出，已強制結束。 | The culling engine did not stop within 15 seconds and was force-quit. |
| `spRun.planError` | 没能取得选片摘要：{{error}} | 沒能取得選片摘要：{{error}} | Could not get the culling summary: {{error}} |
| `spRun.marksLocked` | 此文件夹正在选片，完成后再标记。 | 此資料夾正在選片，完成後再標記。 | This folder is being culled. Wait until it finishes before marking. |
| `spRun.flightDefault` | （不改） | （不改） | Use settings |
| `stats.noRoots` | 还没有根目录。添加存放照片的文件夹（含选片记录）后点击“扫描”。 | 尚未設定根目錄。請新增存放照片的資料夾（含選片記錄），然後按「掃描」。 | No library folders yet. Add the folders that hold your photos (with culling records), then click “Scan”. |
| `stats.report.busy`（中文） / `_one` `_other`（英文） | {{count}} 个文件夹正在选片，已跳过 | {{count}} 個資料夾正在選片，已略過 | one：{{count}} folder is being culled and was skipped；other：{{count}} folders are being culled and were skipped |
| `stats.new.unidentified`（中文） / `_one` `_other`（英文） | 另有 {{count}} 张照片没有识别出鸟种，不计入统计 | 另有 {{count}} 張照片沒有辨識出鳥種，不計入統計 | one：{{count}} other photo has no identified species and is not counted；other：{{count}} other photos have no identified species and are not counted |
| `stats.new.conf` | 置信度 {{conf}}% | 信心度 {{conf}}% | Confidence {{conf}}% |
| `exifEditor.spSyncTitle` | 一键同步识别出的鸟种信息（{{count}} 张已识别） | 一鍵同步辨識出的鳥種資訊（{{count}} 張已辨識） | Sync identified species ({{count}} identified) |
| `batchRename.tokenTip.species` | 鸟种中文名（识别结果 / XMP 标题） | 鳥種中文名（辨識結果 / XMP 標題） | Species name (identification / XMP Title) |
| `burstStack.engineMixed` | 已选片的 {{culled}} 张按选片时的连拍分组显示，下面两项只影响其余 {{others}} 张。 | 已選片的 {{culled}} 張按選片時的連拍分組顯示，下面兩項只影響其餘 {{others}} 張。 | {{culled}} culled photos keep the burst groups found during culling; the settings below only affect the other {{others}}. |
| `burstStack.engineAll` | 本文件夹的连拍分组在选片时已经确定。要改分组，请到「设置 → 选片」调整连拍参数后重新选片。 | 本資料夾的連拍分組在選片時已經確定。要改分組，請到「設定 → 選片」調整連拍參數後重新選片。 | Bursts in this folder were grouped during culling. To change them, adjust the burst settings in Settings → Culling and cull again. |
| `spWriteback.unsupported` | 内置选片引擎版本不匹配，星级只写进了 XMP，没有同步到选片记录（报告、星级目录）。请重新安装 SuperPicky。 | 內建選片引擎版本不符，星級只寫進了 XMP，沒有同步到選片記錄（報告、星級資料夾）。請重新安裝 SuperPicky。 | The built-in culling engine does not match this version: ratings were written to XMP only, not to the culling records (report, rating folders). Please reinstall SuperPicky. |
| `spWriteback.failed_other`（中文只有这一个） / `failed_one` `failed_other`（英文） | {{count}} 张照片的星级没能同步到选片记录：{{detail}} | {{count}} 張照片的星級沒能同步到選片記錄：{{detail}} | one：The rating of {{count}} photo could not be written to the culling records: {{detail}}；other：Ratings of {{count}} photos could not be written to the culling records: {{detail}} |
| `spWriteback.error` | 星级没能同步到选片记录：{{detail}} | 星級沒能同步到選片記錄：{{detail}} | Ratings could not be written to the culling records: {{detail}} |
| `spSpecies.reidentify` | 重新识别 | 重新辨識 | Re-identify |
| `spSpecies.note` | 照片会移到新鸟种目录，报告与元数据一并更新；连拍组会整组改。 | 照片會移到新鳥種資料夾，報告與中繼資料一併更新；連拍組會整組改。 | Photos move to the new species folder and the report and metadata are updated; a burst changes as a group. |
| `spSpecies.unsupported` | 内置选片引擎版本不匹配，不支持改鸟种。请重新安装 SuperPicky。 | 內建選片引擎版本不符，不支援改鳥種。請重新安裝 SuperPicky。 | The built-in culling engine does not match this version and cannot change species. Please reinstall SuperPicky. |
| `settingsWindow.superpicky` | 选片 | 選片 | Culling |
| `settingsWindow.engineHealth` | 选片引擎 | 選片引擎 | Culling engine |
| `engineSettings.intro` | 这些设置对之后每次选片都生效。 | 這些設定對之後每次選片都生效。 | These settings apply to every culling run. |
| `engineSettings.loading` | 正在读取选片设置… | 正在讀取選片設定… | Loading culling settings… |
| `engineSettings.loadFailed` | 读不到选片设置。 | 讀不到選片設定。 | Could not load culling settings. |
| `engineSettings.unsupported` | 内置选片引擎版本不匹配，不能在这里改设置。请重新安装 SuperPicky。 | 內建選片引擎版本不符，不能在這裡改設定。請重新安裝 SuperPicky。 | The built-in culling engine does not match this version, so settings cannot be changed here. Please reinstall SuperPicky. |
| `engineSettings.adjusted` | 同时自动调整了：{{fields}} | 同時自動調整了：{{fields}} | Also adjusted: {{fields}} |
| `engineSettings.restored` | 选片设置已恢复默认（旧设置已备份）。 | 選片設定已恢復預設（舊設定已備份）。 | Culling settings restored to defaults (the old settings were backed up). |
| `engineSettings.restoreConfirm` | 把全部选片设置恢复为默认？ | 把全部選片設定恢復為預設？ | Restore all culling settings to defaults? |
| `doctor.unsupported` | 内置选片引擎版本不匹配，不支持体检。请重新安装 SuperPicky。 | 內建選片引擎版本不符，不支援健檢。請重新安裝 SuperPicky。 | The built-in culling engine does not match this version and cannot run a health check. Please reinstall SuperPicky. |

改完后在三个语言文件里搜 `SuperPicky`：只能剩下 `app.name`、`spRun.notInstalledBody`、`spRun.needsUpgradeBody`、`exifEditor.spKwPicked`，以及上表里「请重新安装 SuperPicky」的 5 条（`spWriteback.unsupported`、`spSpecies.unsupported`、`engineSettings.unsupported`、`doctor.unsupported` 和英文对应句）。把搜索结果贴进交付记录。

---

## 2. 界面里写死的两处 `SuperPicky`

| 位置 | 现在 | 改成 |
|---|---|---|
| `src/Grid.tsx:493` 精选皇冠图标的 `title` | `title="SuperPicky"` | `title={t("sp.picked")}`（已有 key，「精选 / 精選 / Picked」）。如果这个组件里拿不到 `t`，照同文件其他地方的用法加 `useTranslation()`。 |
| `src/panels/InfoPanel.tsx:463` 信息面板里选片数据那一块的标题 | 写死的 `SuperPicky` | `t("sp.sectionTitle")`，新增 key：zh-CN「选片结果」、zh-TW「選片結果」、en「Culling」（放在三个语言文件的 `sp` 段末尾） |

---

## 3. 连拍浮层：「其余 N 张」不再算视频

### 3.1 问题

`src/App.tsx` 里的 `otherCount = baseItems.length - culledCount`，`baseItems` 含视频（`folder.entries[i].isVideo`）。选过片的文件夹里只要有视频，浮层就显示「下面两项只影响其余 N 张」、滑块可用，但视频从不参与连拍分组，拖了没反应。（上一轮审核建议 3.1。）

### 3.2 修法

1. `src/burstStack.ts` 新增纯函数：

   ```ts
   /**
    * Counts the photos the burst popover talks about: `culled` = photos with a
    * SuperPicky record, `others` = photos without one that are not videos
    * (videos never join a burst stack).
    */
   export function countBurstControlItems(
     items: readonly number[],
     hasRecord: (index: number) => boolean,
     isVideo: (index: number) => boolean,
   ): { culled: number; others: number }
   ```

   有记录的算 `culled`（不管是不是视频，选片引擎不会给视频写记录）；没记录且不是视频的算 `others`；没记录的视频两边都不算。

2. `App.tsx` 里算 `culledCount / otherCount` 的 `useMemo` 改为调用它：`hasRecord = (i) => !!sp?.records[i]`，`isVideo = (i) => !!folder?.entries[i]?.isVideo`，依赖里加上 `folder`。`burstControlMode` 不改。

3. `src/burstStack.test.ts` 加测试：
   - 全部照片有记录 + 2 个视频 → `{ culled: N, others: 0 }`，`burstControlMode` 得到 `engineOnly`。
   - 部分照片有记录 + 视频 + 没记录的照片 → `others` 只数没记录的照片。
   - 没有任何记录 → `culled: 0`（`normal`）。

---

## 4. 后端报错里的说法（英文，会出现在错误详情里）

`src-tauri/src/superpicky_run.rs` 和 `src-tauri/src/superpicky_writeback.rs` 里返回给前端的错误字符串，按下面规则改（只改字符串，不改逻辑）：

- 指引擎的 `SuperPicky` → `the culling engine`（句首大写 `The culling engine`），例如 `failed to start SuperPicky ({})` → `failed to start the culling engine ({})`，`SuperPicky version check timed out (30s)` → `culling engine version check timed out (30s)`，`SuperPicky reset failed (…)` → `culling engine reset failed (…)`。
- `please upgrade SuperPicky` → `please reinstall SuperPicky`。
- `SuperPicky executable path is not configured` / `SuperPicky executable not found: {}` → `culling engine path is not configured` / `culling engine not found: {}`。
- 测试里断言这些字符串的，期望值同步改，不要删测试。
- 先 `grep -n '"[^"]*SuperPicky' src-tauri/src/superpicky_run.rs src-tauri/src/superpicky_writeback.rs` 列出全部，逐条改完再 grep 一次，结果贴进交付记录（`SuperPickyEngine`、`.app` 路径、`reinstall SuperPicky` 可以保留）。

---

## 5. 测试

- 在 `src/branding.test.ts`（改名任务加的）里加一条：三个语言文件里含 `SuperPicky` 的 key 只能是第 1 节末尾列出的那些（白名单），多出来就失败。
- 第 3 节的单测。
- 现有测试里断言旧文案的，按新文案改期望值。

## 6. 验证

- `app/`：`pnpm test`、`pnpm build`、`cargo test --workspace`、`cargo clippy --all-targets -- -D warnings`（0 警告）。
- 仓库根目录：本任务不改 Python，可以不跑全量 pytest；但要确认 `git diff --stat sp5` 里没有 `app/` 以外的文件（交付记录除外）。
- 真机（调试版，**只用完整路径打开 `app/target/debug/bundle/macos/SuperPicky.app`，不要拷进 /Applications，不要用 `open -a`**；先 `scripts/embed-engine.sh` 放入内置引擎，引擎目录同上次）：简体中文下看这几处并截图或写清看到的文字：
  1. 网格工具栏的选片按钮、文件夹右键菜单、选片对话框标题；
  2. 跑一次选片（照片副本），看「正在选片…」「选片完成」；
  3. 设置窗口左侧「选片」「关于」里的「选片引擎」；
  4. 信息面板选片数据那一块的标题「选片结果」、网格精选皇冠的悬停提示「精选」；
  5. 连拍浮层：在一个选过片、并放了一段视频的副本文件夹里，显示「engineAll」说明且滑块禁用。
  再切到繁体、英文各快速看一眼第 1、3 项。

## 7. 禁止事项

- 只改：三个语言文件、`Grid.tsx`、`InfoPanel.tsx`、`App.tsx`（只动 3.2 那个 `useMemo`）、`burstStack.ts`、`burstStack.test.ts`、`branding.test.ts`、`superpicky_run.rs` / `superpicky_writeback.rs` 的错误字符串和对应测试，以及因文案变化必须更新期望值的现有测试。其他文件不碰。
- 不自己改写表格里的文案；觉得某条不通顺，在交付记录里提出，不要擅自改。
- 不新增依赖，不推送，不合并，不打 tag，不改版本号。

## 8. 交付方式

`feat/copy-rewrite` 上的提交：

1. 本开发文档。
2. 文案（第 1、2 节，含 `branding.test.ts` 白名单测试）。
3. 连拍浮层视频计数（第 3 节）。
4. 后端报错说法（第 4 节）。
5. 交付记录：每个提交 hash；第 1 节、第 4 节的 grep 结果；第 6 节各命令结果（测试数）与真机每项看到的文字；偏离本文档的地方单独列出。

## 9. 审核清单（Claude 逐条核对）

1. 表格里每个 key 三种语言逐字一致；英文复数两种形式都改了；没有 key 重排、没有多删多加。
2. 三语搜 `SuperPicky` 只剩白名单；白名单测试会在多出一条时失败。
3. 两处写死文字已改；`sp.sectionTitle` 三语齐全。
4. 视频计数：纯函数 + 三条测试；`burstControlMode` 未改；选过片且有视频的文件夹显示 `engineOnly`。
5. 后端错误字符串按规则改完，测试期望同步，未删测试。
6. `pnpm test`、`pnpm build`、`cargo test --workspace`、clippy 全绿；`app/` 以外无改动。
7. 真机五项都有结果。
