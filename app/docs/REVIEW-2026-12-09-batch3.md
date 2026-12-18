# 批次 3 变更审核清单：视频进网格（2026-12-09）

> 对应路线：[docs/superpowers/plans/2026-12-09-roadmap.md](superpowers/plans/2026-12-09-roadmap.md) 批次 3；详细方案：[docs/superpowers/plans/2026-12-09-m2c.md](superpowers/plans/2026-12-09-m2c.md) 任务 1。
> 批次 2 与批次 3 均尚未 commit，待用户手动试用与 Claude 复查确认后提交。

---

## 一、后端改动

### 1. 扫描与导卡扩展名统一
- 修改：[src-tauri/src/scanner.rs](file:///Users/jameszhenyu/Documents/JamesAPPS/Birdsville/src-tauri/src/scanner.rs)、[src-tauri/src/ingest.rs](file:///Users/jameszhenyu/Documents/JamesAPPS/Birdsville/src-tauri/src/ingest.rs)
  - 将 `VIDEO_EXTS` 统一上收为 `scanner::VIDEO_EXTENSIONS`（`mov, mp4, m4v, mts, nev, insv`），`ingest.rs` 直接引用，不再维护两份列表。
  - `Entry` 新增 `pub is_video: bool`（serde `isVideo`）。
  - 扫描区分 `photo_groups` 与 `video_groups`：同名照片与视频（如 `DSC_0001.NEF` + `DSC_0001.MOV`）绝不配成一组；同干视频伴随文件（`.lrf` / `.srt` / `.xml` / `.thm`）仅在存在同名视频时挂入 `sidecars`（移动/复制/废纸篓由 `fileops::collect_bundle` 自动整组携带），孤立伴随文件不列出。
  - 新增 3 项 Rust 单测：`lists_videos_with_companions`、`video_and_photo_same_stem_not_paired`、`orphan_video_companion_not_listed`。

### 2. 视频占位 SVG、`previews.rs` 短路、`file_info` 跳过与系统打开命令
- 修改：[src-tauri/src/thumbs.rs](file:///Users/jameszhenyu/Documents/JamesAPPS/Birdsville/src-tauri/src/thumbs.rs)
  - 新增 `video_placeholder_svg(path)`（深灰底 + 播放三角 + 大写扩展名，区别于 `NO_PREVIEW_SVG`）。
  - `make_item` 对视频按扩展名直接短路返回占位 SVG，绝不打开视频文件，也不计入 `failed`。
  - 新增单测 `video_short_circuits_without_opening_file`。
- 修改：[src-tauri/src/previews.rs](file:///Users/jameszhenyu/Documents/JamesAPPS/Birdsville/src-tauri/src/previews.rs)
  - `make_fast` 在调用 `RawFile::open` 之前按扩展名拦截视频并返回 `FastResult::VideoSvg`，绝不进入 `rawler` 解码通道。
  - 新增单测 `video_never_enters_raw_decode`。
- 修改：[src-tauri/src/marks.rs](file:///Users/jameszhenyu/Documents/JamesAPPS/Birdsville/src-tauri/src/marks.rs)
  - `load` / `refresh_changed` / `save` / `rotate` 均跳过视频条目，不读写 XMP。
- 修改：[src-tauri/src/editors.rs](file:///Users/jameszhenyu/Documents/JamesAPPS/Birdsville/src-tauri/src/editors.rs) & [src-tauri/src/lib.rs](file:///Users/jameszhenyu/Documents/JamesAPPS/Birdsville/src-tauri/src/lib.rs)
  - `file_info` 对视频直接返回仅含 `path` 的空信息，不解析视频容器。
  - 新增 `open_default(path)` 命令（macOS `open`、Windows `cmd /C start ""`、Linux `xdg-open`，均经 `Command::arg` 传参，不拼 shell）。

---

## 二、前端改动

- 新增：[src/mediaFilter.ts](file:///Users/jameszhenyu/Documents/JamesAPPS/Birdsville/src/mediaFilter.ts) & [src/mediaFilter.test.ts](file:///Users/jameszhenyu/Documents/JamesAPPS/Birdsville/src/mediaFilter.test.ts)（3 项单测覆盖 `all` / `photos` / `videos`）。
- 修改：[src/api.ts](file:///Users/jameszhenyu/Documents/JamesAPPS/Birdsville/src/api.ts)（`Entry.isVideo`、`openDefault`）。
- 修改：[src/panels/GridPanel.tsx](file:///Users/jameszhenyu/Documents/JamesAPPS/Birdsville/src/panels/GridPanel.tsx)、三语 locale（`zh-CN.json` / `zh-TW.json` / `en.json`）
  - `Filter` 增加 `media: "all" | "photos" | "videos"`，网格筛选区新增「全部 / 仅照片 / 仅视频」三态切换。
- 修改：[src/Grid.tsx](file:///Users/jameszhenyu/Documents/JamesAPPS/Birdsville/src/Grid.tsx) & [src/Filmstrip.tsx](file:///Users/jameszhenyu/Documents/JamesAPPS/Birdsville/src/Filmstrip.tsx)
  - 视频格左上角显示小视频图标徽标，隐藏星级/旗标/色标显示。
- 修改：[src/Loupe.tsx](file:///Users/jameszhenyu/Documents/JamesAPPS/Birdsville/src/Loupe.tsx) & [src/Compare.tsx](file:///Users/jameszhenyu/Documents/JamesAPPS/Birdsville/src/Compare.tsx)
  - 单张视图翻页经过视频时显示占位图 +「用系统播放器打开」按钮，不请求 `preview://` `size=0`，不显示对焦点与缩放控件，也不预取视频的 `preview://` 或对焦点。
  - 对比视图禁止以视频作为对比对象，翻选候选和胶片条点击自动跳过视频。
- 修改：[src/sendto.ts](file:///Users/jameszhenyu/Documents/JamesAPPS/Birdsville/src/sendto.ts)、[src/sendto.test.ts](file:///Users/jameszhenyu/Documents/JamesAPPS/Birdsville/src/sendto.test.ts)、[src/SendMenu.tsx](file:///Users/jameszhenyu/Documents/JamesAPPS/Birdsville/src/SendMenu.tsx)、[src/panels/InfoPanel.tsx](file:///Users/jameszhenyu/Documents/JamesAPPS/Birdsville/src/panels/InfoPanel.tsx)、[src/App.tsx](file:///Users/jameszhenyu/Documents/JamesAPPS/Birdsville/src/App.tsx)
  - 网格双击或按 `Enter` 打开视频时调用系统播放器，不进入单张视图。
  - 视频打星/色标/旗标/旋转静默忽略；多选混有视频时仅作用于照片；信息面板对视频隐藏直方图与打分按钮。
  - 「发送到编辑器」通过 `filterSendableIndices` 自动排除视频，全选为视频时按钮与右键菜单项置灰。
  - SuperPicky 筛选排除视频，SuperPicky 排序下视频排到最后。

---

## 三、自动化验证结果
- `cargo test --workspace`：141 项全绿（`birdsville` 101、`bv-preview` 12 + 11 样片 + 1 doctest、`bv-xmp` 14 + 2 样片）
- `cargo clippy --workspace --all-targets -- -D warnings`：0 警告
- `pnpm tsc --noEmit`：0 错误
- `pnpm vitest run`：10 文件 / 39 用例全通过
- `pnpm tauri build --no-bundle`：release 编译通过（`target/release/birdsville`）

---

## 四、用户试用清单
1. 打开一个照片与视频混在一起的**副本**文件夹，确认网格里出现视频占位格（带扩展名与左上角视频图标），双击或按 `Enter` 用 QuickTime 打开。
2. 网格顶栏切换「全部 / 仅照片 / 仅视频」筛选，以及配合「按拍摄时间」混排照片与视频。
3. 选中一个带 `.LRF`/`.SRT` 的 DJI 视频移动到另一个文件夹，确认伴随文件一并移动。
4. 在单张视图用方向键翻页经过视频，确认显示占位图与「用系统播放器打开」按钮且不卡顿、不报错；选中视频时确认「发送到编辑器」置灰、打星键静默忽略。
