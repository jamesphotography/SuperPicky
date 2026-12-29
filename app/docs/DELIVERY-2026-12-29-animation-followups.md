# 交付说明：连拍动图后续三项（2026-12-29）

- **基线分支**：`sp5`（先单独提交 GIF 第一版 `a34adab2`）
- **开发分支**：`feat/animation-followups`（只本地提交，未推送、未打 tag）
- **参考计划**：`docs/superpowers/plans/2026-12-29-animation-followups.md`
- **取消项**：任务 1（连拍默认选中一组）按用户决定未做，现有选择行为不变。

---

## 一、提交记录与改动文件清单

### 0. 基线提交（`sp5`）
- **Commit**：`a34adab2` — `feat(animation): 连拍动图 GIF 第一版`
- 将 `sp5` 上已完成但未提交的 22 个文件（`core/animation/`、`app/src-tauri/src/animation.rs`、`app/src/culling/AnimationDialog.tsx`、`app/src/export/animation.ts`、3 份测试等）原样单独提交。

---

### A. 任务 2：动图独立入口（右键、工具菜单、快捷键 `CmdOrCtrl+Shift+G`）
- **Commit**：`12b6473d` — `feat(animation): 新增动图独立入口（右键、工具菜单、CmdOrCtrl+Shift+G）`
- **改动文件**：
  - `app/src-tauri/src/culling.rs`（L11–L80, L279–L284）：`MENU_ACTIONS` 扩至 8 项并加入 `"animation"`；`CullingMenu` 在「工具」子菜单新增 `animation_item`（快捷键 `CmdOrCtrl+Shift+G`）；`set_labels` 同步更新文字；新增命令 `set_animation_menu_enabled`。
  - `app/src-tauri/src/lib.rs`（L1308–L1312, L2607–L2612）：`MenuLabels` 在 `culling` feature 下新增 `animation` 字段并注册 `culling::set_animation_menu_enabled`。
  - `app/src/api.ts`（L500–L504, L560–L564）：`MenuLabels` 新增 `animation?`，导出 `setAnimationMenuEnabled`。
  - `app/src/export/animation.ts`（L34–L46）与 `app/src/export/animation.test.ts`（L1–L37）：新增纯函数 `animationCandidates`（排除视频，仅计静态照片）及单元测试。
  - `app/src/culling/AnimationDialog.tsx`（L1–L90）：抽出 `useAnimationAvailable` 与右键菜单项 `AnimationMenuItem`（带快捷键显示）。
  - `app/src/culling/index.ts`（L18）与 `app/src/culling/stub.ts`（L98–L102, L137–L141）：导出 `AnimationDialog`、`AnimationMenuItem`、`useAnimationAvailable`，看图版 `stub.ts` 补同名空实现。
  - `app/src/SendMenu.tsx`（L5, L91–L118, L375–L390）：在「快速导出」下方挂载 `<AnimationMenuItem />`（看图版自动渲染为空）。
  - `app/src/App.tsx`（L48–L55, L115–L120, L158–L168, L412–L418, L1645–L1655, L1678–L1685, L1708–L1715, L1745–L1790, L1920–L1928, L2110–L2120, L2315–L2365, L2635–L2640, L3450–L3460, L3555–L3565, L3675–L3700）：新增 `animationDialog` state 与 `openAnimation`（不足 2 张给明确提示）；接通菜单、右键与 `CmdOrCtrl+Shift+G`；加入两处键盘拦截列表；同步「工具 → 导出动图…」启用状态。
  - `app/src/culling/HelpSections.tsx`（L80–L87）：快捷键说明 `toolKeys` 增加 `CmdOrCtrl+Shift+G`。
  - `app/src/ShortcutBar.tsx`（L17–L20, L50–L56, L90–L106）：底部快捷键条新增 `canAnimate` 开关与 `CmdOrCtrl+Shift+G`（看图版默认关闭）。
  - `app/src/viewer.test.ts`（L165–L176）：`HIDDEN_IN_VIEWER` 补充 `"menu.animation"` 与 `"animation.selectAtLeastTwo"`。
  - `app/src/i18n/locales/{en,zh-CN,zh-TW}.json` 与 `app/src/i18n/locales/culling/{en,zh-CN,zh-TW}.json`：将含鸟类字样的 `animation` 文案整体迁至 `locales/culling/`（修复看图版 `viewer.test.ts` 的无鸟字样守卫），补全三语菜单项、提示语与快捷键说明。

---

### B. 任务 4：动图叠加水印和对焦框
- **Commit**：`915cf08f` — `feat(animation): 动图支持叠加水印与相机对焦框（预览与成片一致）`
- **改动文件**：
  - `core/animation/pipeline.py`（L266–L315, L355–L382）：`Animator.render` 新增可选参数 `overlays: Optional[Mapping[str, str]]`，新增 `_composite_overlay`（PIL 读取 RGBA PNG，支持中文路径与共用缓存），在裁剪之后、调色板量化/编码之前做 straight-alpha 合成。
  - `core/engine_server.py`（L498–L508）：`animate_render` 解析并透传 `overlays`。
  - `tests/test_animation_pipeline.py`（L163–L190）：新增中文路径 RGBA 叠加层合成测试。
  - `app/src-tauri/src/focus_draw.rs`（L34–L49, L102–L232, L305–L332）：新增 `map_box_rect`（无 clamp 线性映射，支持黑边负偏移裁剪框）、`Layer::blend_rgba` 与 `draw_focus_rgba`，与 `draw_focus` 共用内部 `draw_focus_with` 保证画法只有一份；补单元测试。
  - `app/src-tauri/src/quick_export.rs`（L137–L170, L314–L394）：开放 `DecodedStamp` 为 `pub(crate)`，新增 `composite_rgba_onto_rgba` 与 `apply_watermark_rgba`（复用同一套缩放与定位规则）。
  - `app/src-tauri/src/animation.rs`（L1–L250, L255–L310）：`RenderOptions` 新增 `watermark`、`focus_box`、`rects`、`photo_size`；新增 `build_overlays` 与 RAII `TempDirGuard`（只开水印时生成 1 张共用透明 PNG；开对焦框时逐帧 `focus.detect` → `map_box_rect` → `draw_focus_rgba` → `apply_watermark_rgba`，水印在框之上；离开作用域自动清理临时目录）。
  - `app/src/export/animation.ts`（L1–L85）与 `app/src/export/animation.test.ts`（L35–L55）：新增 `mapFocusToCrop` 与 `animationOutputSize` 及单元测试。
  - `app/src/culling/AnimationDialog.tsx`（L1–L450）：新增「水印」「对焦框」开关（默认取 `loadQuickExportPrefs()`）；读取第一帧 `fileInfo` + `spRecords` 渲染整段共用水印；预览区叠加 `ExportFocusOverlay`（按当前播放帧 `rect` 映射）与预渲染水印图（在框之上），与成片一致。
  - `app/src/App.tsx`（L3688–L3696）与 `app/src/QuickExportDialog.tsx`（L1414）：传入 `spRecords` 供水印鸟种变量使用。
  - `app/src/i18n/locales/culling/{en,zh-CN,zh-TW}.json`：补充 `animation.watermark`、`animation.focusBox`。

---

### C1. 任务 3a：`check_engine.py` 动图检查
- **Commit**：`9e4778ef` — `test(engine): check_engine 增加中文路径连拍动图 GIF 检查`
- **改动文件**：
  - `app/scripts/check_engine.py`（L352–L390）：在 `check_serve` 中复制 `--photo` 两份到中文目录 `连拍动图测试/`，通过 `serve` 调用 `animate_render` 导出 GIF 到 `导出结果/`，校验返回状态与 `GIF87a`/`GIF89a` 文件头。

---

### C2. 任务 3b：MP4 导出（Mac 系统编码器 `avc1` / Windows 随包 FFmpeg）
- **Commit**：`6218ddc2` — `feat(animation): 支持 MP4 导出（Mac avc1 / Windows 随包 FFmpeg）与能力校验`
- **改动文件**：
  - `superpicky_cli.py`（L166）与 `app/engine.lock.json`（L33–L36）：能力列表新增 `"animate-mp4"`。
  - `core/animation/pipeline.py`（L8–L38, L95–L125, L275–L485）：`Animator.render` 新增 `fmt: str = "gif"`；MP4 强制偶数宽高（≥2）、默认循环至至少 3 秒、先写 `.part.mp4` 再 `os.replace`；macOS 走 OpenCV `VideoWriter('avc1')`，Windows 走随包 `ffmpeg.exe` stdin `rawvideo` (`rgb24`) 管道（`-c:v libx264 -pix_fmt yuv420p -movflags +faststart`）；新增 `terminate_active_process()` 与 `_find_ffmpeg()`，取消/出错/退出时确定性终止 FFmpeg 并清理半成品。
  - `core/engine_server.py`（L470–L525, L555–L565）：`animate_render` 透传 `format`；取消与 `_cleanup()` 调用 `terminate_active_process()`。
  - `tests/test_animation_pipeline.py`（L187–L245）：新增 MP4 偶数宽高/3 秒循环/中文路径、取消无残留以及 FFmpeg 管道路径（`SUPERPICKY_FORCE_FFMPEG=1`）测试。
  - `app/scripts/engine_licenses.py`（L61–L84）：新增 `extra_binary_license_datas` 收集随包 FFmpeg 的 `LICENSE`。
  - `SuperPicky_engine.spec`（L86–L104）：Windows 构建检测到 `SUPERPICKY_FFMPEG_DIR` 时仅打包 `ffmpeg.exe` 与 `licenses/ffmpeg/LICENSE`；macOS 不带 FFmpeg。
  - `.github/workflows/build-app-windows.yml`（L60–L95）：新增 `Download FFmpeg (Windows)` 步骤（固定 URL + SHA-256 校验，仅提取 `ffmpeg.exe` 与 `LICENSE`，不入库），并校验完整与更新引擎均包含 `ffmpeg.exe`。
  - `app/scripts/check_engine.py`（L389–L420）：在 `check_serve` 中补充中文目录 MP4 导出与 `ftyp` 文件头校验。
  - `app/src-tauri/src/animation.rs`（L31–L50, L95–L110, L155–L175, L235–L260, L320–L330）与 `app/src-tauri/src/lib.rs`（L2673–L2676）：新增 `animation_mp4_available`；`RenderOptions` 新增 `format`；MP4 叠加层尺寸同步取偶数。
  - `app/src/export/animation.ts`（L75–L90）、`app/src/export/animation.test.ts`（L51–L54）、`app/src/culling/AnimationDialog.tsx`（L22–L45, L190–L235, L325–L365, L465–L545）、`app/src/i18n/locales/culling/{en,zh-CN,zh-TW}.json`：按 `animation_mp4_available` 显示 GIF/MP4 格式选择并记住上次选择（`localStorage`），补全三语文案。

---

## 二、Windows FFmpeg 来源、许可与体积增量查证

- **来源**：`GyanD/codexffmpeg`（gyan.dev 官方 GitHub Release 镜像），固定版本 `7.1.1`
- **固定 URL**：`https://github.com/GyanD/codexffmpeg/releases/download/7.1.1/ffmpeg-7.1.1-essentials_build.zip`
- **SHA-256**：`04861d3339c5ebe38b56c19a15cf2c0cc97f5de4fa8910e4d47e5e6404e4a2d4`
- **许可证**：GNU GPL v3.0（含 `libx264`，与本项目 AGPL-3.0 兼容；已将 `LICENSE` 打入引擎包 `licenses/ffmpeg/LICENSE`）
- **体积增量（仅提取 `bin/ffmpeg.exe`，不带 `ffplay.exe` / `ffprobe.exe`）**：
  - 未压缩磁盘增量：**83.38 MB**
  - LZMA 压缩后（NSIS 安装包增量）：**约 22.0 MB**（实测 `lzma` 预设 6 压缩为 21.95 MB）
  - **Windows 完整安装包**增加约 **22 MB**；**Windows 轻量更新包**（含引擎不含模型）同样增加约 **22 MB**。
  - **macOS 安装包 / 更新包**：**0 MB**（不带 FFmpeg，使用系统编码器 OpenCV `avc1`）。

---

## 三、引擎能力列表变化（`app/engine.lock.json`）

- 新增能力：`"animate-mp4"`（同步写入 `superpicky_cli.py` 与 `app/engine.lock.json`）。
- 后续发版/内置引擎重建时需由 Claude 按 `app/CLAUDE.md` 重建内置引擎。

---

## 四、实际跑过的验证与结果

| 检查项 | 命令 | 结果 |
|---|---|---|
| Python 语法编译 | `python3 -m py_compile core/animation/pipeline.py core/engine_server.py superpicky_cli.py app/scripts/check_engine.py app/scripts/engine_licenses.py` | **通过** |
| Python 全量测试 | `python3 -m pytest -q`（其中 3 个需写 `~/Library/Application Support` 或绑端口的测试文件在 `HOME=/tmp/sp_pytest_home` 下非沙箱复跑） | **通过**（1820 passed, 1 skipped, 0 failed；含动图 21 项及 FFmpeg 管道路径测试） |
| 前端完整版测试 + 构建 | `cd app && pnpm test && pnpm build` | **通过**（88 files, 585 passed；tsc + vite build 0 error） |
| 前端看图版测试 + 构建 | `cd app && pnpm test:viewer && pnpm build:viewer` | **通过**（23/23 passed；tsc + vite build --mode viewer 0 error） |
| Rust 完整版测试 + clippy | `cd app && cargo test && cargo clippy --all-targets -- -D warnings` | **通过**（0 warnings, 0 failures） |
| Rust 看图版测试 | `cd app && CARGO_TARGET_DIR=$PWD/target/viewer cargo test -p superpicky --no-default-features` | **通过**（346 passed, 0 failed, 2 ignored） |
| Mac 打包引擎 `avc1` 前置验证 | PyInstaller 6.22.3 + Python 3.13 + `pyi_rth_cv2.py` 打包实测 + `ffprobe` | **通过**（`h264 / High / avc1 / yuv420p`，中文路径正常） |
| Mac 完整引擎打包与 `check_engine.py` 冒烟 | `python3 -m PyInstaller SuperPicky_engine.spec --noconfirm` → `HOME=/tmp/sp_smoke_home python3 app/scripts/check_engine.py <SuperPickyEngine> --photo img/_Z9W0960.jpg` | **通过**（`version`、`doctor`、中文 `regions`、`species`、`identify`、`process`、`log`、`serve`、`recognize`、中文目录 `animate_render` GIF 90323 B & MP4 20413 B 全部 `[ok]`） |

---

## 五、未验证的部分（需推送 / 真机实测）

1. **Windows CI 构建与打包**：尚未推送，`.github/workflows/build-app-windows.yml` 的 FFmpeg 下载、NSIS 完整包/更新包体积实测、`check_engine.py` 在 Windows runner 上的运行需推送后由 CI 验证。
2. **Windows 真机实测**：未在 Windows 实机验证中文路径 GIF/MP4 导出、取消无残留 `ffmpeg.exe` 进程、DirectML 显卡与纯 CPU 两种模式、系统播放器及微信播放兼容性。
3. **真实图形界面交互点击验证**：当前无交互式桌面 GUI 操作环境，尚未在真实运行的 macOS `.app` 窗口里人工点击三个入口、横/竖拍对焦框视觉核对、GIF/MP4 播放及微信转发验证。调试版跑源码引擎的验证命令：
   ```bash
   SUPERPICKY_ENGINE=/Library/Frameworks/Python.framework/Versions/3.13/bin/python3 \
   SUPERPICKY_ENGINE_ARGS="/Users/jameszhenyu/Documents/JamesAPPS/SuperPicky2026/engine_main.py" \
   ./app/target/debug/bundle/macos/SuperPicky.app/Contents/MacOS/superpicky
   ```

---

## 六、计划外的设计决定

1. **`animation` 文案迁入 `locales/culling/`**：第一版将 `animation` 节点放在公共 `locales/{en,zh-CN,zh-TW}.json`，触发看图版测试 `viewer.test.ts`（禁止看图版文案出现“鸟/bird”字样）失败。已将整个 `animation` 节点迁至 `locales/culling/`，保证看图版文案零泄露。
2. **动图对焦框映射不做 `[0, 0.99]` clamp**：现有 `focus_draw::map_box` 会将裁剪起点 clamp 到 `[0, 0.99]`，而动图裁剪框在边缘帧可能超出原图（产生负起点和黑边）。因此新增无 clamp 线性映射 `map_box_rect`（Rust）与 `mapFocusToCrop`（TS），确保黑边帧的对焦框位置精准。
3. **MP4 临时文件后缀使用 `.part.mp4`**：OpenCV `VideoWriter` 依赖文件扩展名选择容器格式，`.mp4.part` 会导致打开失败。因此 MP4 临时文件命名为 `<stem>.part.mp4`，写完后原子 `os.replace` 到目标 `.mp4`，取消/出错时在 `finally` 中删除。
4. **仅开水印、不开对焦框时复用单张透明 PNG**：在 Rust `build_overlays` 中只生成 1 张 `watermark.png` 供所有帧共享，并在 Python `_composite_overlay` 中缓存解码结果，减少磁盘 I/O 与解码开销。
5. **FFmpeg 管道路径测试钩子 `SUPERPICKY_FORCE_FFMPEG`**：仅在测试中用于让 macOS CI 也能覆盖 Windows 走的那条 FFmpeg stdin 管道编码路径，正常运行时 macOS 仍只用系统 `avc1` 编码器。

---

## 七、审核返工记录（按 `app/docs/REVIEW-2026-12-29-animation-followups.md`，R1–R4）

### 1. R1 — 修复 Windows 取消 MP4 误报 BrokenPipe 与失败丢失 stderr
- **Commit**：`cd358bcd`（随本提交一并入库 `app/docs/REVIEW-2026-12-29-animation-followups.md`）
- **先写失败测试**：`tests/test_animation_pipeline.py`（L250–L321）
  - `test_render_mp4_ffmpeg_killed_on_cancel_raises_cancelled`：FFmpeg 写管道期间另一线程置取消并直接 `proc.kill()`（模拟 Windows `TerminateProcess`），修复前抛 `BrokenPipeError`，修复后抛 `Cancelled` 且无 `.part.mp4` / `.mp4` 残留。
  - `test_render_mp4_ffmpeg_failure_raises_mp4_failed_with_stderr`：未取消而假 FFmpeg 输出 stderr 后非零退出，修复前抛 `BrokenPipeError` 丢 stderr，修复后打印带 `[Animation] FFmpeg` 的 stderr 并抛 `AnimationError("mp4_failed")`。
- **改动文件与行号**：
  - `core/animation/pipeline.py`（L486–L535）：`_encode_mp4_ffmpeg` 捕获 `(BrokenPipeError, OSError)` 与 `subprocess.TimeoutExpired`；已取消一律抛 `Cancelled`；未取消时结束子进程、join stderr 线程并打印带 `[Animation] FFmpeg` 的 stderr 末尾，再抛 `AnimationError("mp4_failed")`。

### 2. R2 — 修复准备叠加层阶段取消无效与无进度反馈
- **Commit**：`0da7ac5c`
- **先写失败测试**：`app/src-tauri/src/animation.rs`（L339–L423）
  - `build_overlays_cancels_midway_and_emits_progress`：3 帧叠加层在第 1 帧后置取消，断言返回 `Err("cancelled")`、只处理 1 帧、发过 `(1, 3)` 进度且临时目录被自动清理。
  - `build_overlays_reports_progress_for_all_frames`：断言逐帧发出 `(1, 2), (2, 2)` 进度且 `TempDirGuard` 释放后目录删除。
- **改动文件与行号**：
  - `app/src-tauri/src/animation.rs`（L21–L24, L179–L320）：新增原子取消标志 `ANIMATION_CANCEL`；`animation_render` 启动时清零、`animation_cancel` 时置 `true` 并调用 `worker.cancel_animate()`；抽出 `build_overlays_with`，在准备开始前、仅水印分支、逐帧对焦框循环内及发引擎请求前均检查取消（返回 `"cancelled"` 并触发 `TempDirGuard::drop` 清理临时目录），同时在叠加层逐帧循环内发出 `animation-progress` 事件。

### 3. R4 — 仅缓存被多帧共用的叠加层 PNG
- **Commit**：`b474c815`
- **先写失败测试**：`tests/test_animation_pipeline.py`（L324–L352）
  - `test_overlay_cache_only_keeps_shared_overlays`：构造 1 张共享水印 PNG 和 2 张单帧专用 PNG，断言 `_shared_overlay_paths` 仅返回共享路径且 `_composite_overlay(..., cacheable=...)` 只把共享 PNG 写入 `cache`。
- **改动文件与行号**：
  - `core/animation/pipeline.py`（L360–L373, L400–L411, L585–L625）：新增 `_shared_overlay_paths(overlays)`（只保留被 ≥2 帧引用的叠加层路径）；`_composite_overlay` 增加 `cacheable: bool` 参数，单帧专用叠加层合成完立即释放，避免 100 帧长连拍占内存。

### 4. R3 — 软件内旋转照片（XMP Orientation）复现记录与设计方案（未直接改引擎读图）

#### 复现过程与现象
将 `img/_Z9W0960.jpg`（原始横拍 `8256×5504`，EXIF Orientation = 1）复制两份至临时目录 `rot_1.jpg` / `rot_2.jpg`，并写边车 `rot_1.xmp` / `rot_2.xmp`（`tiff:Orientation="6"`，模拟在软件内按 `⌘]` 顺时针旋转 90°）：
- **外壳预览 (`preview://`) 与 `thumbs.orientation()`**：识别到 `xmp_ori = Some(6)`，预览图旋为竖拍 `5504×8256`；`focus.detect(path, Some(6))` 将对焦框换算至竖拍坐标系 `(1 - y, x)`。
- **引擎 `birdid.bird_identifier.load_image` 与 `Animator.analyze`**：不读 XMP 方向，仍按 EXIF Orientation = 1 读出横拍 `8256×5504`，返回：
  - `result.width, result.height = (8256, 5504)`
  - `frame[0].eye = [0.4738, 0.2895]`
  - `frame[0].rect = [0.3958, 0.2012, 0.3609, 0.5414]`
- **三处同步错位**：
  1. **动图对话框预览错位**：`AnimationDialog.tsx` 的 `<Crop>` 用 `preview://`（竖拍 `5504×8256`）套用引擎返回的横拍 `result.width/height` 与横拍 `rect`/`eye`，导致预览画面拉伸、裁剪框与鸟眼十字跑偏；手动点眼时把竖拍点击坐标传给横拍引擎进一步错位。
  2. **成片方向不对**：导出 GIF/MP4 为未旋转的横拍，不跟随软件内看到的方向。
  3. **对焦框叠加错位**：`build_overlays` 按竖拍 `xmp_ori = Some(6)` 换算的对焦框叠在横拍裁剪画面上，位置完全对不上。

#### 建议修复方案（待 Claude 审核确认后再实施）
- **原则**：不修改 `birdid.bird_identifier.load_image` 的默认行为（不波及选片与识鸟主流程）；由已经掌握完整 XMP 方向单一事实源的外壳显式告知引擎每帧目标显示方向。
- **接口扩展（向后兼容）**：
  - `animate_analyze` 与 `animate_render` 请求增加可选字段 `orientations: {photo_path: 1..8}`（Rust `animation.rs` 仅对 `thumbs.orientation(generation, idx)` 为 `Some(ori)` 的帧写入该表；未旋转或老版本外壳省略该字段时行为不变）。
  - 视需要可在 `superpicky_cli.py` / `app/engine.lock.json` 新增能力 `"animate-orient"`（或作为向后兼容可选参数处理）。
- **引擎实现（仅限 `core/animation/pipeline.py`）**：
  - 新增 `_apply_orientation_delta(rgb, exif_ori, target_ori)`（或读未旋正原图后直接按 `target_ori` 做 `exif_transpose` 等价变换）：当 `target_ori` 与文件自身 EXIF/RAW 方向不同时，将像素旋正到 `target_ori` 对应的显示方向。
  - `Animator._frames[path]["key"]` 由 `mtime` 升级为 `(mtime, target_ori)`，软件内旋转照片后重开动图对话框自动失效缓存并重做检测/配准。
- **预期效果**：引擎检测、眼点、配准、取景、输出成片与外壳 `preview://`、`focus.detect(path, xmp_ori)` 五者统一在同一显示坐标系，同时修复预览错位、点眼错位、成片方向与对焦框错位，且不改动 `birdid` 主链路。

### 5. 返工后全量验证结果

| 检查项 | 命令 | 结果 |
|---|---|---|
| Python 全量测试 | `HOME=/tmp/sp_rework_pytest python3 -m pytest -q` | **通过**（1823 passed, 1 skipped, 0 failed；动图 24/24 全过） |
| 前端完整版测试 + 构建 | `cd app && pnpm test && pnpm build` | **通过**（88 files, 585 passed；tsc + vite build 0 error） |
| 前端看图版测试 + 构建 | `cd app && pnpm test:viewer && pnpm build:viewer` | **通过**（23/23 passed；tsc + vite build --mode viewer 0 error） |
| Rust 完整版测试 + clippy | `cd app && cargo test && cargo clippy --all-targets -- -D warnings` | **通过**（0 warnings, 0 failures；`animation::tests` 5/5 全过） |
| Rust 看图版测试 | `cd app && CARGO_TARGET_DIR=$PWD/target/viewer cargo test -p superpicky --no-default-features` | **通过**（346 passed, 0 failed, 2 ignored） |

---

## 八、第二轮返工与界面点验（Claude，2026-12-30）

- **R5**：`focus_draw.rs` 里动图专用的 `map_box_rect`、`blend_rgba` 及测试改为仅 `culling` 编译；看图版 `clippy -D warnings` 通过。
- **R6**：`engine_worker.rs` 的 `animate` 增加 `cancelled` 参数；任务改为请求发出后才登记，登记后补发此前到达的取消。
- **R3**：请求带 `orientations: {路径: [文件方向, 显示方向]}`（仅两者不同时），引擎只做两者之间的换算（`pipeline.py` `_turn`），缓存键带方向；新能力 `animate-orient`。未改 `birdid.load_image`。
  六个品牌样张副本改为竖拍标记后，引擎与 `bv-preview` 读出的方向一致（用改标记的副本，不是实拍竖拍）。
- **自动测试**：pytest 1836 通过、2 跳过；`pnpm test` / `build`、看图版两项通过；`cargo test` 720 通过，看图版 345 通过；三条 clippy 通过。
- **界面点验**（macOS 调试版 + 源码引擎，中文目录，3 张样张）：工具菜单入口、不足 2 张提示、⇧⌘G、水印预览、导出 GIF、向右旋转 90° 后预览与成片方向，均正常。
- **未点验**：右键菜单入口、对焦框位置（样张无对焦信息）、在界面里选 MP4 导出（后台操作不了下拉框；引擎测试覆盖 MP4）、手动点眼、取消按钮、快速导出内的旧入口。
- **未验证**：Windows CI 与真机；本轮之后未重跑 Mac 打包引擎冒烟（本轮未改 spec）。
