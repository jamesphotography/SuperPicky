# ExifTool 单份共用、隐藏接片与风光美学 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** rc1 之前，让没装 ExifTool 的用户也能看对焦框和完整 EXIF；隐藏接片与风光美学；把 Windows 视频的说法改准确。

**Architecture:** ExifTool 由 Tauri 作为资源打进外壳，外壳直接用，并经环境变量告诉引擎；引擎自己也能按相对位置找到。两个隐藏功能由 `settings.ts` 里的两个函数统一判断，系统菜单项按需插入和移除。

**Tech Stack:** Rust + Tauri 2.13、React + vitest、Python 3.13 + pytest、PyInstaller、GitHub Actions

**Spec:** `docs/plans/2026-12-22-exiftool-and-hidden-features.md`（先读其中的「修订」一节）

## Global Constraints

- 直接在 `sp5` 上做；每个任务单独提交；未经用户同意不推送、不打 tag。
- Python 用系统 `python3`，不用 `.venv`；测试放 `tests/test_*.py`。
- 新文案三语齐全：`app/src/i18n/locales/{zh-CN,zh-TW,en}.json`；中文文件只用 Python 或编辑工具改，不用 sed。
- 新函数写中英文 docstring / 注释；子进程在 Windows 上加 `CREATE_NO_WINDOW`。
- 不动选鸟本身的美学分（TOPIQ、`sp.aesthetic*`）；不删除 `.birdsville/aesthetics.db`。
- 打包位置：Mac `Contents/Resources/exiftool/exiftool`；Windows `<安装目录>\exiftool\exiftool.exe`。
- 手测只用照片副本，不碰真实设置。

## Review Focus

1. 安装目录含中文或空格：自带 ExifTool 仍能启动（任务 1、2 的测试）。
2. 环境变量指向不存在的文件：引擎继续找下一处，不报错（任务 2）。
3. 旧设置里没有新字段，或 `labPanorama` 为 true 但未解锁：两个功能都算关闭（任务 4）。
4. 关闭风光美学时还留着分数筛选：照片数量立即恢复（任务 5）。
5. 接片菜单重复开关、快速连点：菜单里最多一项（任务 6）。

---

### Task 0: 收好工作区里的安全加固

**Files:** 现有未提交的 `app/crates/bv-preview/src/{heif,still}.rs`、`core/photo_edits.py`、`core/rating_mover.py`、`tests/test_cli_mark_no_bird.py`

- [ ] **Step 1:** 通读 diff，运行 `python3 -m pytest tests/test_cli_mark_no_bird.py -q` 和 `cd app && cargo test -p bv-preview`。Expected: 全部通过；有失败就先告诉用户，不往下做。
- [ ] **Step 2:** 只提交这 5 个文件：`fix(sp5): 拒绝超大图片，不搬动也不改写批次目录外的配套 JPEG`

### Task 1: 外壳自带 ExifTool

**Files:**
- Create: `app/src-tauri/tauri.macos.conf.json`、`app/src-tauri/tauri.windows.conf.json`（内容照 spec 1.1）
- Modify: `app/src-tauri/src/exiftool.rs`、`app/src-tauri/src/superpicky_run.rs`（`engine_command`）、`app/src/App.tsx`（`handleLoadFocusDistances`）、三份语言包

**Interfaces:**
- Produces: `pub fn bundled_exiftool_path(current_exe: &Path) -> Option<PathBuf>`；`pub fn own_exiftool() -> Option<PathBuf>`；引擎环境变量 `SUPERPICKY_EXIFTOOL`

- [ ] **Step 1:** 在 `exiftool.rs` 写失败的测试：

```rust
#[test]
fn bundled_path_is_next_to_the_app() {
    #[cfg(target_os = "macos")]
    assert_eq!(
        bundled_exiftool_path(Path::new("/应用 程序/SuperPicky.app/Contents/MacOS/superpicky")),
        Some(PathBuf::from("/应用 程序/SuperPicky.app/Contents/Resources/exiftool/exiftool"))
    );
    #[cfg(target_os = "windows")]
    assert_eq!(
        bundled_exiftool_path(Path::new(r"C:\慧眼 选鸟\SuperPicky.exe")),
        Some(PathBuf::from(r"C:\慧眼 选鸟\exiftool\exiftool.exe"))
    );
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
#[test]
fn own_copy_wins_over_path() {
    let own = own_exiftool().expect("the repository copy");
    assert_eq!(find_exiftool(None), Some(own.clone()));
    assert_eq!(find_exiftool(Some("/no/such/exiftool")), Some(own));
}
```

- [ ] **Step 2:** `cargo test -p superpicky exiftool`（包名以 `app/src-tauri/Cargo.toml` 为准）。Expected: 编译失败，函数未定义。
- [ ] **Step 3:** 按 spec 1.2 实现两个函数；`find_exiftool` 顺序改为：指定路径 → `own_exiftool()` → PATH → 常见位置。
- [ ] **Step 4:** 在 `superpicky_run.rs` 加测试 `engine_command_passes_our_exiftool`：`engine_command(&cfg).get_envs()` 含 `SUPERPICKY_EXIFTOOL`，值等于 `own_exiftool()`。先看它失败，再在 `engine_command` 里设置。
- [ ] **Step 5:** `exiftool_not_found` 换成文案键 `error.exiftoolUnavailable`，用于 `handleLoadFocusDistances`；其他错误照旧显示原文。
  - zh-CN：`ExifTool 无法启动，请重新安装 SuperPicky`
  - zh-TW：`ExifTool 無法啟動，請重新安裝 SuperPicky`
  - en：`ExifTool could not start. Please reinstall SuperPicky.`
- [ ] **Step 6:** `cargo test`、`cargo clippy --all-targets -- -D warnings`、`npx tsc --noEmit`。Expected: 通过，且 `cargo test -- --nocapture` 的输出里没有 `skip: exiftool not installed`。
- [ ] **Step 7:** `pnpm tauri build --debug --bundles app`，检查产物的 `Contents/Resources/`：`exiftool/exiftool -ver` 能输出版本，`exiftool/lib` 在，`resources/species_ref.sqlite`、`resources/sounds/done.wav`、`SuperBirdIDPlugin.lrplugin/Info.lua` 都还在。
- [ ] **Step 8:** 提交：`feat(app): 外壳自带 ExifTool，没装过也能看对焦框和完整 EXIF`

### Task 2: 引擎统一查找 ExifTool

**Files:**
- Create: `core/exiftool_locator.py`、`tests/test_exiftool_locator.py`
- Modify: `tools/exiftool_manager.py`（`_get_exiftool_path`）、`core/burst_detector.py`（`_find_exiftool`）

**Interfaces:**
- Consumes: `SUPERPICKY_EXIFTOOL`
- Produces: `find_exiftool() -> str`

- [ ] **Step 1:** 写失败的测试（`exe` 按平台取 `exiftool` / `exiftool.exe`，用 `tmp_path / "慧眼 选鸟"` 造目录）：
  - `test_env_var_wins`：变量指向存在的文件 → 返回它。
  - `test_missing_env_target_falls_through`：变量指向不存在的文件 → 返回仓库里那份。
  - `test_frozen_engine_uses_the_shell_copy`：`sys.frozen=True`，`sys.executable=<根>/engine/SuperPickyEngine/SuperPickyEngine` → 返回 `<根>/exiftool/<exe>`。
  - `test_source_run_prefers_the_repo_copy`：PATH 上放一个假的 → 仍返回 `exiftools_mac` / `exiftools_win` 里那份。
  - `test_nothing_found_returns_first_candidate`：frozen、目标不存在、`shutil.which` 返回 None → 返回第一候选的路径字符串。
  - `test_old_entry_points_agree`：`ExifToolManager.__new__(ExifToolManager)._get_exiftool_path()` 与 `BurstDetector.__new__(BurstDetector)._find_exiftool()` 都等于 `find_exiftool()`。
- [ ] **Step 2:** `python3 -m pytest tests/test_exiftool_locator.py -q`。Expected: 导入失败。
- [ ] **Step 3:** 按 spec 1.3 实现；两个旧方法保留名字，方法体只剩一行调用。
- [ ] **Step 4:** 跑 `python3 -m pytest -q` 全量，并对改动文件 `py_compile`。Expected: 通过；特别看写元数据和中文读回的测试，因为源码运行现在改用仓库自带版本。
- [ ] **Step 5:** 提交：`refactor(engine): ExifTool 只在一处查找，优先用外壳带的那份`

### Task 3: 引擎包里去掉 ExifTool，CI 查安装后的路径

**Files:**
- Modify: `SuperPicky_engine.spec`、`app/scripts/check_engine.py`、`.github/workflows/build-app-mac.yml`、`.github/workflows/build-app-windows.yml`
- Test: `tests/test_check_engine_exiftool.py`

**Interfaces:**
- Produces: `installed_exiftool_problem(engine: Path, reported: str) -> Optional[str]`（没问题返回 None）；命令行参数 `--installed`

- [ ] **Step 1:** 写失败的测试（用 importlib 载入 `app/scripts/check_engine.py`，在临时目录造安装结构）：路径正确 → `None`；报告的是别处的 ExifTool → 返回说明；引擎目录下还有 `_internal/exiftools_mac` 或 `_internal/exiftools_win` → 返回说明。
- [ ] **Step 2:** 实现。期望路径是 `engine.parents[2]/exiftool/<exe>`，用 `os.path.samefile` 比较，避开 Windows 短路径。`--installed` 时，`check_doctor` 从 result 事件的 `exiftool.path` 取值，有问题就 `SystemExit`。
- [ ] **Step 3:** spec 的 `all_datas` 删掉 ExifTool 项，`hiddenimports` 加 `core.exiftool_locator`。
- [ ] **Step 4:** CI：
  - 两个平台安装后和升级后的 `check_engine.py` 共四处，都加 `--installed`。
  - Windows 装进外壳之前的「Check engine」设 `SUPERPICKY_EXIFTOOL` 为 `$env:GITHUB_WORKSPACE\exiftools_win\exiftool.exe`，只在这一步有效。
- [ ] **Step 5:** 本机验证：打无模型引擎（`SUPERPICKY_BUNDLE_MODELS=0`，输出到 scratchpad），用 `app/scripts/embed-engine.sh` 放进任务 1 的 .app，再跑 `check_engine.py <包内引擎> --installed --photo img/_Z9W0960.jpg`。Expected: 通过，doctor 的路径在 .app 内。
- [ ] **Step 6:** 跑新测试，提交：`build: 安装包只带一份 ExifTool，CI 核对安装后的路径`

### Task 4: 隐藏开关、解锁和实验室「高级」栏

**Files:**
- Create: `app/src/advancedFeatures.ts`、`app/src/advancedFeatures.test.ts`、`app/src/AdvancedLabs.tsx`
- Modify: `app/src/settings.ts`、`AboutSettingsPage.tsx`、`LabsSettingsPage.tsx`、`SettingsWindow.tsx`、`EditorsSettings.tsx`、三份语言包

**Interfaces:**
- Produces: 设置字段 `advancedUnlocked`、`labPanorama`、`labAesthetics`（默认 `false`）；
  `panoramaOn(s: Settings): boolean`、`aestheticsOn(s: Settings): boolean`、
  `nextUnlockTap(prev: TapState, now: number): TapState`，其中 `TapState = { count: number; last: number }`；
  常量 `UNLOCK_TAPS = 7`、`UNLOCK_GAP_MS = 1500`

- [ ] **Step 1:** 写失败的测试：默认两个功能都关；`labPanorama: true` 但未解锁 → 关；解锁且打开 → 开；localStorage 里的旧设置没有这三项 → 都是 false；7 次间隔 1500 ms 的点击计到 7；间隔 1501 ms → 重新从 1 计。
- [ ] **Step 2:** 实现上面的字段和函数，跑 `pnpm test`。
- [ ] **Step 3:** 关于页：版本号改成 `button`，外观不变；计到 7 时设 `advancedUnlocked: true`，并在旁边显示 `about.advancedUnlocked`（“已开启高级功能，请到实验室查看”）。已解锁时点击无反应。
- [ ] **Step 4:** `AdvancedLabs.tsx`，仅解锁后显示在实验室底部，标题“高级（需自行安装组件）”：
  - 接片：非 Mac 不显示。打开时调用 `panoProbe()`，缺 Hugin 就显示安装方法，沿用 `PanoramaDialog` 现有文案。
  - 风光美学：打开时请求 oMLX，连不上就显示原因。服务地址、模型名、自动卸载、「立即卸载」整块从 `EditorsSettings.tsx` 移来，原处删除。
  - 「重新隐藏」：三项一起设回 `false`。
  - 新 prop `aestheticsRunning: boolean`，经 `SettingsWindow` 传入；为真时，美学开关和「重新隐藏」都禁用，并提示先取消任务。
- [ ] **Step 5:** `pnpm test`、`npx tsc --noEmit`。先不提交，与任务 5、6 合成一个提交。

### Task 5: 按开关隐藏风光美学

**Files:**
- Modify: `app/src/App.tsx`、`app/src/panels/FolderPanel.tsx`
- Test: `app/src/advancedFeatures.test.ts`

**Interfaces:**
- Consumes: `aestheticsOn`
- Produces: `visibleAesthetics<T>(on: boolean, data: T | null, filter: AestheticsFilter): { data: T | null; filter: AestheticsFilter }`，放在 `advancedFeatures.ts`；关闭时返回 `{ data: null, filter: NO_AE_FILTER }`

- [ ] **Step 1:** 写失败的测试：关闭时，带 `minIaa: 75` 的筛选变成 `NO_AE_FILTER`、数据变成 null；打开时两者原样返回。
- [ ] **Step 2:** `App.tsx` 用它的结果代替直接读 `aesthetics` / `aeFilter`，覆盖 `items` 计算、`GridPanel` 和 `InfoPanel`。
- [ ] **Step 3:** 打开文件夹时：开着才调 `loadAesthetics()`；关着直接 `setAeReadyGen(gen)`。由关变开且已有文件夹 → 立即加载一次，按 generation 丢弃过期结果；由开变关 → 清空数据和筛选。
- [ ] **Step 4:** 关着时不给 `FolderPanel` 传 `onRunAesthetics`，也不显示 `node.aestheticsStatus` 标记（新 prop `showAesthetics: boolean`）。
- [ ] **Step 5:** `pnpm test`、`npx tsc --noEmit`。

### Task 6: 按开关隐藏接片，并改文案

**Files:**
- Modify: `app/src-tauri/src/lib.rs`、`app/src/api.ts`、`App.tsx`、`HomeTipsBar.tsx`、`HelpDialog.tsx`、三份语言包、`ChangeLog.md`
- Test: `app/src/advancedFeatures.test.ts`

**Interfaces:**
- Consumes: `panoramaOn`
- Produces: Tauri 命令 `set_pano_menu_visible(visible: bool)`；`api.ts` 的 `setPanoMenuVisible(visible: boolean): Promise<void>`；
  `tipKeys(o: { panorama: boolean; videoSkim: boolean }): string[]`，放在 `advancedFeatures.ts`

- [ ] **Step 1:** 写失败的测试：`tipKeys` 在两项都关时不含 `tips.panoStitch`、`tips.videoSkim`，都开时含全部 8 条、顺序不变；三份语言包的 `tour.step3Body`、`help.trackBrowseStep3`、`onboarding.browsePoint3` 都不含 `接片`、`panorama`（不分大小写）、`⌘⇧P`。
- [ ] **Step 2:** `HomeTipsBar` 改用 `tipKeys`；保存的序号按当前条数取余，条数变少时不越界。`HelpDialog` 在接片关闭时去掉功能卡片和 `scPano` 快捷键行。
- [ ] **Step 3:** `App.tsx` 令 `panoOn = panoSupported && panoramaOn(settings)`，用于工具栏按钮、`panoEnabled`（因此 `onStitch` 一并生效）和 `panoStitch` 菜单命令。`BV_PANO` 截图用的开发入口保留。
- [ ] **Step 4:** `lib.rs`：建菜单时不加 `pano_stitch_item`，`MenuState` 增加 `pano_visible: Mutex<bool>`。命令在持锁期间比较新旧状态，相同就返回；显示时插到 `species_lookup_item` 后面（按 id 找位置），隐藏时 `remove`；成功后才更新状态。注册命令，前端在 `panoOn` 变化时调用。
- [ ] **Step 5:** 改文案：删掉 `tour.step3Body`、`help.trackBrowseStep3`、`onboarding.browsePoint3` 里的接片部分，其余内容不变；`ChangeLog.md` 5.0.0 中英文两行删掉接片和 Hugin。
- [ ] **Step 6:** `pnpm test`、`npx tsc --noEmit`、`cargo clippy --all-targets -- -D warnings`、`cargo test`。
- [ ] **Step 7:** 运行应用，逐项走 spec 第四节的验收清单，包括连续开关接片 5 次后菜单只有一项、隐藏后 ⌘⇧P 无反应。
- [ ] **Step 8:** 任务 4–6 一起提交：`feat(app): 隐藏接片与风光美学，连点版本号 7 次后可手动开启`

### Task 7: Windows 视频说明与占位

**Files:**
- Modify: `app/src/Grid.tsx`、`Loupe.tsx`、`OnboardingDialog.tsx`、`HelpDialog.tsx`、`HomeTipsBar.tsx`、三份语言包、`app/src-tauri/src/video_ffmpeg.rs`、`ChangeLog.md`
- Test: `app/src/advancedFeatures.test.ts`

**Interfaces:**
- Consumes: `tipKeys`
- Produces: `videoCopyKeys(isMac: boolean): { browsePoint1: string; featBrowseDesc: string }`；非 Mac 用新键 `onboarding.browsePoint1NoSkim`、`help.featBrowseDescNoSkim`

- [ ] **Step 1:** 写失败的测试：非 Mac 的两个键在三份语言包里都存在，且不含 `12`；Mac 仍返回原来的键。
- [ ] **Step 2:** 新文案就是原句去掉悬停 12 帧那部分；引导、帮助页用 `videoCopyKeys(IS_MAC)`，`tipKeys` 的 `videoSkim` 传 `IS_MAC`。
- [ ] **Step 3:** 网格：`VideoSkim` 在封面图下层放视频图标和文件名，封面加载好后盖住它。单张视图：封面 `onError` 时换成视频图标（文件名原本就有），切换照片时复位。
- [ ] **Step 4:** `video_ffmpeg.rs` 的 `run()` 在 Windows 上设 `CREATE_NO_WINDOW`。
- [ ] **Step 5:** `ChangeLog.md` 5.0.0 中英文各加一句：视频封面和悬停预览目前仅限 Mac。
- [ ] **Step 6:** 跑前端和 Rust 全套检查；在 Mac 上确认封面和悬停预览与之前一致。提交：`fix(app): Windows 上没有视频封面时显示图标和文件名，说明改准确`

### Task 8: 全量验证与交付

- [ ] **Step 1:** 跑 spec 第六节的全部命令，记录结果和跳过的测试。
- [ ] **Step 2:** 写 `docs/DELIVERY-2026-12-22-exiftool-and-hidden-features.md`：改动文件、测试结果、需要真机验证的项目（没装 ExifTool 的 Mac 和 Windows、中文文件夹、覆盖升级、没装 ffmpeg 的 Windows）。
- [ ] **Step 3:** 提交，然后问用户是否推送并打 `app-v5.0.0-rc1-ci.13`。CI 两个平台通过后，由用户真机测试，再决定是否推 `v5.0.0-rc1`。
