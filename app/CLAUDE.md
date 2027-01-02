# SuperPicky 5.0 外壳 / Shell (`app/`)

本目录是 SuperPicky 5.0 的桌面外壳（Rust + Tauri 2 + React）。产品名、包标识（`com.jamesphotography.superpicky`）、安装包都是 SuperPicky；
「Birdsville」是这份代码并库前（2026-12-18）的名字，旧文档、crate 名（`bv-preview`、`bv-xmp`）、环境变量（`BV_*`）和部分注释里仍保留，不必为改名去动它们。
仓库根目录的 Python 代码是**内置选片引擎**（无界面 sidecar，`engine_main.py` + `SuperPicky_engine.spec`），由外壳以子进程调用；根目录 `CLAUDE.md` 的规则同样适用。

This directory is the SuperPicky 5.0 desktop shell. "Birdsville" is its pre-merge name (kept in old docs, crate names and `BV_*` env vars).
The Python code at the repo root is the embedded culling engine, run by the shell as a subprocess; the root `CLAUDE.md` rules apply here too.

- 设计 / Design：`docs/Design.md`（中文，架构改动前先读）。进度 / Progress：`docs/PROGRESS.md`。
- 引擎接口 / Engine interface：根目录 `docs/plans/2026-12-18-engine-interface.md`；内置引擎开发与验证：`docs/embedded-engine.md`。
- 分工 / Workflow：功能代码一般由 Antigravity 按 Claude 写的开发文档（`docs/plans/`）在单独分支实现，交付说明写 `docs/DELIVERY-<日期>-<主题>.md`；Claude 审核、重建引擎、签名公证、CI 与发布。

## Layout

- `crates/bv-preview/` — embedded-JPEG extraction from RAW files + thumbnail generation.
  Pure library (no Tauri dependency) plus a `bv-preview` CLI for inspection/benchmarks.
  - `source.rs` positioned reads with 128 KB head cache · `jpeg.rs` SOF probe (rejects lossless JPEG)
  - `tiff.rs` NEF/ARW/ORF/DNG (IFD chain, SubIFDs, Nikon & Olympus/OM maker notes)
  - `cr3.rs` Canon ISO-BMFF (+ `CMT1/2/4` EXIF) · `raf.rs` Fujifilm (EXIF from the embedded JPEG) · `thumb.rs` turbojpeg scaled decode → resize → encode
- `crates/bv-xmp/` — culling marks in XMP: read, merge into an existing packet keeping
  everything else, JPEG APP1 embed. Test files: `samples/xmp-test/` (copies only).
- `src-tauri/` — Tauri 2 app crate `superpicky` (lib `superpicky_lib`, workspace member).
  - `scanner.rs` folder listing (no file opens) · `marks.rs` XMP load/save · `thumbs.rs` `thumb://` protocol, LIFO worker pool, visible-range cancel, memory LRU, disk cache for slow drives (<500 MB/s) · `capture.rs` EXIF capture times for time sort (fast drives read on open, slow drives cached in `capture.sqlite`, filled when thumbnails idle) · `diskcache.rs` shared SQLite-indexed JPEG disk cache (LRU cap, age purge, per-folder counts for the tree's green/amber marks; grid + bird crops) · `video.rs` video poster (1 s in) + 12-frame skim strip (`thumb://…-strip`) · `video_mac.rs` AVFoundation frames · `video_ffmpeg.rs` ffmpeg fallback (demuxer pinned by extension, file protocol only)
  - `folder_drop.rs` real paths of folders dropped from Finder / Explorer (macOS drag pasteboard; Windows WebView2 `AdditionalObjects`), because `dragDropEnabled: false` must stay to keep in-app drag and drop; front end: `src/folderDrop.ts`
  - `drives.rs` drive read-speed tests for the folder tree (uncached reads, SSDs at startup, other drives only when used)
  - `staging.rs` local staging batches (manifest, chunked copy with `sync_all` + mtime, output classify, `_bv` write-back, discard) · `fileops.rs` atomic File Bundle move/copy/trash (`NsFileManager`)/delete & folder ops · `ingest.rs` camera card detection, 6-category scan & dual-card/dest JPG pairing, date-layout planning with dedupe & `-2` collision suffixes, single-read dual-backup copy with `xxh3` read-back verify & `diskutil eject` · `editors.rs` external editors: `.app` via `open -a`, Windows `.exe` with file arguments (split at the command-line limit) · `focus.rs` persistent `exiftool -stay_open` AF focus point parser (6 brands, LRU cache) · `superpicky.rs` read-only `.superpicky/report.db` SQLite loader (WAL immutable fallback, ancestor & child DB merge)
  - `import_ledger.rs` 导入台账（应用数据目录 `workflow.sqlite`）：记每个导入过的文件存在哪、叫什么、是否被删掉，避免整理或改名后重复导入；删除、改名的命令都要同步它；拿不准时宁可多导一份 / what was imported, under what name, and whether it was deleted since; every delete / rename command updates it; when in doubt a file is imported again
  - `library/` 鸟片总库（应用数据目录 `birdlibrary.sqlite`）：汇总各选片文件夹的 `report.db`，跨文件夹给一种鸟的照片排名。只是汇总，可重建；读 `report.db` 只用 `open_settled`（含 WAL，且不在用户文件夹里留附属文件）。会改选片结果的新命令要用 `keeper.after` / `keeper.touch` 通知它。`rank.rs` 的公式与引擎 `core/rating_quota.py` 一致，引擎改了要同步。`chosen` 表是用户定的最佳，重建不了，别当缓存清掉；界面在 `src/library/`；点开照片用结果浏览器，根是虚拟路径 `species://<key>`（`src/speciesView.ts`），和 `batch://` 一样不要拿来拼路径，判断「跨文件夹的列表」用 `spansFolders` / the library of bird photos across culled folders, a digest that can be rebuilt. Any new command that changes culling results must tell it through `Keeper`; `rank.rs` mirrors the engine's formula. The `chosen` table holds the user's own picks and cannot be rebuilt. Front end: `src/library/`
  - `review.rs` 待复核的批次（导入的日期文件夹，以及选完片的文件夹）和已看记录，同在 `workflow.sqlite`；已看按「日期文件夹 + 文件名」记，所以整理搬动后仍有效；前端 `src/review.ts` + `ReviewCard.tsx`，批次视图的根是虚拟路径 `batch://<id>`，要真实文件夹时用 `folderRoots` / `insideFolder` / `entryPath`，不要直接拿 `folder.root` 拼路径 / batches to review and what was seen; seen is kept per day folder + file name, so it survives moves; a batch opens under the virtual root `batch://<id>`, so never build paths from `folder.root`
    默认关闭（设置 `reviewEnabled`）：关闭时首页不显示，导入和选片也不加新批次，已有的保留 / off by default (`reviewEnabled`): not shown, and nothing new is listed; existing batches are kept
  - `review_finish.rs` 完成复核：把用户排除的照片移入废纸篓。引擎给没有鸟的照片也写排除旗标，要对照 `report.db` 才分得开；读不出来、或用户救回来的一律留下。改动时不要放宽，读记录只用 `superpicky::judgements`（界面用的 `load_for_folder` 会漏掉 WAL 里的记录）；前端 `ReviewFinishDialog.tsx` / finishing a review: the engine flags bird-less photos as rejects too, so records decide; when in doubt a photo stays. Read records through `judgements` only, as `load_for_folder` may miss rows still in the WAL
  - `card_erase.rs` 导入后清空存储卡（不可恢复）：只认相机文件夹白名单、比对导入时的快照、拒绝目标在卡上；改动时这三道保护都不能少 / empties a card after an import: camera-folder allow-list, snapshot from the import, destination not on the card; keep all three guards
  - `pano/` panorama stitching via the user's Hugin CLI (spec `docs/superpowers/specs/2026-12-09-panorama-stitch-design.md`): `pto.rs` project text · `toolchain.rs` Hugin detection · `frame_meta.rs` HFOV & DJI gimbal · `rawdecode_mac.rs` `CIRAWFilter` 16-bit decode · `image16.rs` 16-bit TIFF IO & inscribed crop · `dng.rs` Linear DNG writer · `process.rs` cancellable tool runner · `pipeline.rs` preview/final stitch · `runner.rs` single job + `pano://` preview
  - `stats/` bird statistics (specs `docs/superpowers/specs/2026-12-09-bird-stats-design.md`, confirmation model `2026-12-10-bird-stats-species-confirm-design.md`): own catalog `birdstats.sqlite` in app data + read-only `resources/species_ref.sqlite` (built by `scripts/build_species_ref.py`): `catalog.rs` schema, volume keys, `photo_key` · `refdata.rs` species names/search · `geo.rs` GPS → country/state · `scan.rs` read-only `.superpicky/report.db` import (immutable open, busy/stale-WAL rules) · `confirm.rs` once-per-species decisions (`species_decision` accepted/rejected per SuperPicky species key, permanent; 「改为」 = `photo_reassign` rows for that key's photos at decision time only; scans never change decisions) · `counted.rs` the one `conf` CTE every statistic uses (eligible `has_bird`/`present`/not `file_missing`, no star or confidence threshold) · `records.rs` records = species × day × place, `record_override` exclude/reassign · `query.rs` life list/year/region · `bbox.rs` bird box from SuperPicky `bird_bbox` or the red box in `yolo_debug` · `thumbs.rs` `birdthumb://` (`s` bird crop with 2 GB disk cache, `m`/`l` whole frame) · `commands.rs`. Photos whose original is deleted (`file_missing`) are left out everywhere
  - `previews.rs` `preview://` (loupe/compare: screen-sized or full embedded JPEG, own pool, merged requests) · `folders.rs` Finder-like tree (system disk → Pictures/Movies/…, skips `nobrowse` volumes and hidden folders)
  - `lightroom.rs` Lightroom Classic 插件（根目录 `SuperBirdIDPlugin.lrplugin/`）：监听 127.0.0.1:5156，`/health` 自己答，`/recognize` 转给常驻引擎的 `recognize` 指令（`core/birdid_api.py`）；拒绝带 Origin 的网页请求；安装插件。协议自 4.x 不变，不要改字段 / listens on 5156 for the Lightroom plug-in; the protocol is unchanged since 4.x, keep it so
  - `sound.rs` 选片完成提示音（系统播放，不走网页，最多 10 秒；开关是引擎设置 `completion_sound_enabled`；自定义音频复制到应用数据目录 `completion-sound/`，只由外壳管理，丢失或放不出来回退默认音；界面 `src/CompletionSoundPicker.tsx`）/ completion sound, played by the OS, capped at 10 s; the user's own file is a copy kept by the shell, with fallback to the default
- `src/` — React 19 + TS front end (Vite, pnpm): `ui/Icon.tsx` `ICON` rem icon sizes (xs/sm/md/lg/hero; no numeric `size={N}`) · `styleGuard.test.ts` bans `text-[Npx]`, numeric icon sizes, raw Tailwind palette colours and hex in tsx (use `text-*` tokens, `ICON`, `warning/success/info/danger`) · `settings.ts` `uiSize` scales the root font (`useUiScale()` for JS-sized UI) · `Grid.tsx` TanStack Virtual grid · `perf.ts` fps / scroll test · `selection.ts` Lightroom-style multi-select · `panelLayout.ts` pure rules for left/right/filmstrip panes + focus mode (Tab / ⇧Tab / F6–F8)
  - `Loupe.tsx` single view + reusable `Viewer`/`useZoom` · `Compare.tsx` · `Filmstrip.tsx` · `ShortcutBar.tsx` (per-view shortcuts — update when keys change) · `Welcome.tsx` + `recent.ts` default page / recent folders
  - `stats/` 鸟类统计 page: `StatsPage.tsx` (tabs), `NewSpeciesTab.tsx` 新鸟种 cards (✓是 / 改为 / 不算) + `SpeciesPicker.tsx` + `PhotoLightbox.tsx`; `SpeciesDetail` lists records, `Overview`/`LifeList`/`TimeStats`/`RegionStats`/`SpeciesDetail`, `statsApi.ts` typed commands
  - `sendto.ts` + `SendMenu.tsx` + `EditorsSettings.tsx` + `Batches.tsx` send-to-editor & staging batches UI · `ingest.ts` + `IngestDialog.tsx` card ingest UI & preferences
- 选片引擎接线 / Engine wiring：`src-tauri/src/superpicky_run.rs`（`process --jsonl` 选片、取消、重置、`report` / `export-ebird` 导出；一次只允许一个选片）· `superpicky_engine.rs`（一次性查询：`--plan`、`config`、`regions`、`doctor`、`log` 读回上次处理日志、`telemetry` 匿名统计，按能力判断）· `superpicky_writeback.rs`（改星 / 改种 / 合并 / 重新识别 / 删除后清记录写回）· `superpicky.rs`（只读 `report.db`）
  - 前端 / Front end：`SuperPickyDialog.tsx`（选片对话框，含多目录列表）· `spQueue.ts`（多目录队列纯逻辑 + `runQueue`）· `SuperPickyRunPanels.tsx` · `EngineSettingsPage.tsx`（按 `config get` 渲染选片设置）· `LabsSettingsPage.tsx` + `ExportDialogs.tsx`（实验室：报告 / eBird 导出）· `superpickyRunner.ts`（运行中文件夹锁定标记）
  - 内置引擎 / Embedded engine：`engine.lock.json`（版本、api、`required_capabilities`）· `scripts/check_engine.py`（锁文件校验 + doctor + 处理一张鸟照）· `scripts/embed-engine.sh`（mac：ditto 放进 `.app` 后重签）· `scripts/sign_notarize_mac.py`（签名公证）
- `samples/raw-pixls/` — CC0 RAW samples from raw.pixls.us, gitignored. Re-download if missing.

## Commands

Rust comes from Homebrew's keg-only `rustup`; non-interactive shells need:
`export PATH=/opt/homebrew/opt/rustup/bin:$PATH`

```bash
cargo test                      # sample-based tests skip if samples/ is missing
cargo clippy --all-targets
cargo build --release
./target/release/bv-preview list FILE...
./target/release/bv-preview bench DIR [--thumb 800] [--threads N] [--decode-full] [--out DIR]
```

```bash
pnpm install
pnpm tauri dev                  # dev app
pnpm tauri build --no-bundle    # release binary: target/release/superpicky
BV_OPEN=DIR [BV_RECURSIVE=1] [BV_BENCH=1] [BV_LOUPE=fit|full] [BV_COMPARE=1] [BV_PANO=1|preview] [BV_UI_SIZE=standard|large|xlarge] [BV_THEME=dark|grey] [BV_PANELS=noleft|noright|none|focus] ./target/release/superpicky   # auto-open; BV_BENCH prints timings to stderr
```

摄影版（SuperPicky Photo，不含选鸟，同一套代码，版本号跟随 SuperPicky）/ Viewer edition (no culling, same code, same version number):

```bash
pnpm test:viewer && pnpm build:viewer                        # @culling → culling/stub.ts
cargo test -p superpicky --no-default-features               # CARGO_TARGET_DIR=$PWD/target/viewer
CARGO_TARGET_DIR=$PWD/target/viewer TURBOJPEG_SOURCE=vendor TURBOJPEG_STATIC=1 pnpm tauri build --bundles app --config src-tauri/tauri.viewer.conf.json --features vendor-turbojpeg -- --no-default-features
python3 scripts/check_viewer.py --app target/viewer/release/bundle/macos/"SuperPicky Photo.app"
```

选鸟代码只经 `src/culling/index.ts`（别名 `@culling`）和 Cargo feature `culling` 接入；新增导出要同时补 `stub.ts`。公共文案不要提鸟，看图版的说法放 `i18n/locales/viewer/`。
Culling code comes in only through `@culling` and the `culling` Cargo feature; every new export also needs an entry in `stub.ts`. Viewer wording lives in `i18n/locales/viewer/`.
两版都要测：CI（`app-ci.yml`）对两版各跑一遍；`build-viewer.yml` 打包后会用 `scripts/smoke_viewer.py` 真的打开一张照片（靠 `BV_BENCH=1` 时的「photo shown (opened)」那行，改这行要同步改脚本）。
Both editions are tested in CI; `scripts/smoke_viewer.py` waits for the app's "photo shown (opened)" line, so change both together.

Native deps: `brew install jpeg-turbo` (turbojpeg crate uses pkg-config).
Edition 2024: `gen` is a reserved keyword — use `generation`.

## Rules

- **The user's photo folders (e.g. `/Volumes/990PRO4TB/...`) are originals: read-only.**
  Anything that writes XMP, moves/renames files, or runs SuperPicky must work on a copy.
  One exception: panorama stitching may **create** a new `<stem>-Pano.dng|tif` next to the
  reference frame (`-2`, `-3`… on collision); it never modifies or overwrites an existing file.
- Never decode RAW sensor data when an embedded JPEG is big enough (design §4).
- 网格保头裁剪（常规设置 `gridBirdCrop`，默认开启）：`load_superpicky` 把每张的 `BirdHint` 交给 `Thumbs`，网格用 `thumb://…-bird-<token>` 取图；构图规则只在 `stats/bbox.rs` 的 `head_frame`（整只鸟必须完整），不用美学分。改规则要把 `BirdHint::token` 的版本号加一，否则磁盘缓存里还是旧图。头部位置来自引擎的 `report.db.bird_head`，旧结果没有时以鸟居中。
  快速导出的「按鸟裁剪」用同一矩形（`quick_export_bird_crops` → `Thumbs::bird_crop`），默认关闭、不跟随网格开关（网格只是显示，导出会改变成品），手动裁剪优先（`src/export/birdCrop.ts`）。
  Grid bird crops and Quick Export's bird crop: one rule, `head_frame`; hand-made crops win; bump the version in `BirdHint::token` when it changes. No aesthetic scoring.
- 色彩：Adobe RGB 的内嵌 JPEG 没有 ICC，只在 `RawFile::read` 一处补上（判断在 `PreviewInfo::is_adobe_rgb`）；缩小图沿用 ICC，导出由 `decode_preview_oriented` 转 sRGB。新的出图路径必须经过这两处，不要另写解码。出图结果变了就改 `thumbs.rs` 的 `RENDER_VERSION`，否则磁盘缓存还是旧图。
  Colour: the missing Adobe RGB profile is added in one place, `RawFile::read`; exports become sRGB in `decode_preview_oriented`. Bump `RENDER_VERSION` when rendering changes.
- 成品图（tif / png / webp，`bv-preview/still.rs`）从不按文件名与 RAW 配对，边车是 `A.tif.xmp`：边车路径一律用 `scanner::sidecar_path` / `existing_sidecar`，不要自己 `with_extension("xmp")`，否则会写到同名 RAW 的边车里。HEIC / HIF 由系统解码，目前只有 macOS。
  Finished pictures never pair with a RAW by name; always take sidecar paths from `scanner::sidecar_path`. HEIF is macOS only.
- `watch.rs` 监控打开的文件夹，前端 `App.tsx` 的 `autoRefresh` 决定何时刷新；`second_screen.rs` + `SecondScreenView.tsx` 是双显示器窗口（同一页面加 `?window=second`）。
  `watch.rs` reports outside changes to the open folder; `second_screen.rs` is the second-screen window.
- Images reach the WebView via custom protocols (`thumb://`, `preview://`), never base64 over IPC.
- Parsers must treat files as untrusted: bound every loop/allocation, never panic on bad input.

## 引擎与发布规则 / Engine and release rules

- **引擎能力变了就要重建内置引擎并更新 `engine.lock.json`**（由 Claude 做）：外壳新用到的引擎命令先加进根目录 `superpicky_cli.py` 的 `version --json` 能力列表；锁文件不跟着改，CI 打包校验必然失败或漏检。外壳对较旧引擎要按能力隐藏入口，不报错。
  When the shell needs a new engine command, add it to the engine's capability list; Claude rebuilds the engine and updates `engine.lock.json`. Hide entry points when a capability is missing.
- 引擎命令一律逐个 `.arg()` 传参，不拼字符串、不经 shell（文件夹名、地点名都是用户输入）。所有引擎命令都经 `engine_command(cfg)` 建，带同一个 `--lang`。
- 正式版忽略 `SUPERPICKY_ENGINE` / `SUPERPICKY_ENGINE_ARGS`，只用包内引擎；调试版可用它们指向源码引擎（`python3` + `<仓库>/main.py --cli`）。
- 本机跑 `check_engine.py --deep` 用干净的 `HOME`：用户真实设置的格式过滤可能不含 JPEG，测试样张会被跳过（0 张）。
- mac 发布构建必须 `TURBOJPEG_SOURCE=vendor TURBOJPEG_STATIC=1 pnpm tauri build --bundles app --features vendor-turbojpeg`：动态链接 Homebrew 的 libturbojpeg 在签名版（hardened runtime）启动即崩。公证前先启动签名版冒烟。
- 实验室页（设置窗口 `labs`）放默认关闭的功能，开关存外壳 `settings.ts` 的 `lab*` 字段，**不读** 4.x 的 `lab_*`。功能进出实验室由用户决定。
- 测试不得写死 Unix 路径：Windows 也跑 `cargo test`（根目录 `.github/workflows/app-ci.yml`）。
- 发布：推 `v5.*` tag 触发 `release-app.yml`（校验四处版本 → mac / Windows 打包 → Release 草稿，人工确认后公开）；只想打包验证推 `app-v*` tag（只打 Mac 和 Windows 完整包，以 `-mac` 结尾的只打 Mac；轻量包和摄影版只在正式发布时打）。
