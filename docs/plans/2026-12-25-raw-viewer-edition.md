# 看图版 Implementation Plan / 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
>
> 本仓库的惯例是 Antigravity 实现、Claude 审核。没有上述技能时，按任务顺序逐步执行即可：每个任务单独提交，写交付说明 `app/docs/DELIVERY-<日期>-viewer-T<编号>.md`，审核通过后再做下一个。

**Goal:** 用 SuperPicky 外壳的同一套代码，打出一个不含任何选鸟内容、双击就能秒开 RAW 的独立看图软件。

**Architecture:** 前端由 Vite 的 `viewer` 模式把 `@culling` 入口换成空实现；后端用 Cargo feature `culling`（默认开）去掉选鸟模块；`tauri.viewer.conf.json` 叠加独立的名称、标识和资源。先在不改变 SuperPicky 行为的前提下拆依赖，再编出看图版。

**Tech Stack:** Rust 2024 + Tauri 2、React 19 + TypeScript + Vite、Vitest、Python 3.13 发布脚本、GitHub Actions。

**Spec:** [docs/specs/2026-12-25-raw-viewer-edition-design.md](../specs/2026-12-25-raw-viewer-edition-design.md)（2026-12-25 已批准）

## Global Constraints

- 从 SuperPicky 5.0.1 发布后的 `sp5` 开分支 `feat/viewer-edition`；不动正在进行的 5.0.1 发版。
- 每个任务合并后，SuperPicky 都必须可发布，原有测试全部通过。任务 1–5 **不得改变 SuperPicky 的任何行为**。
- 看图版代码里叫 `viewer`；临时名称 `RawViewer`，临时标识 `com.jamesphotography.viewer-dev`。正式名称定下前不得公开发布。
- 看图版不读不写 `.superpicky/`；唯一例外是批量改名前检查 `.superpicky/report.db` 是否存在。
- 首发平台：Mac arm64、Windows x64。不加新图片格式。
- 看图版安装后体积 ≤ 100 MB。
- 看图版的 GitHub Release 不得标为 Latest。
- 用户照片目录只读，测试一律用副本。测试不写死 Unix 路径。
- 注释用中文 + 英文；界面文案三种语言同时改；样式遵守 `styleGuard.test.ts`。
- 引擎接口、`engine.lock.json`、`report.db` 结构都不改。

## Review Focus

规格没有写明、但用户最可能碰到的五种情况，各自的测试已放进对应任务：

1. **Windows 资源管理器选中多张后打开**：系统可能给每张各启动一次程序。应合并成一次打开，而不是反复切换到最后一张。（任务 7）
2. **正在移动、改名或导卡时双击照片**：应等当前操作结束再打开，不能打断操作或让标记写到别的照片上。（任务 8）
3. **照片在很大的文件夹或慢速 NAS 里**：扫描期间照片已可看、可放大；扫描完成后缩放和位置不变。（任务 8）
4. **双击后、扫描完成前就按了星级键**：星级必须写到这张照片，不能丢、也不能写到列表第一张。（任务 8）
5. **文件名含 `#`、`%`、空格、中文或表情符号**：Mac 传来的是编码过的 URL，应正确打开。（任务 7）

---

## 文件分布

| 文件 | 职责 |
|---|---|
| `app/src/edition.ts` | 当前版本、名称、链接、`HAS_CULLING` |
| `app/src/culling/index.ts` / `stub.ts` | 选鸟部分的唯一入口 / 看图版的空实现 |
| `app/src/culling/useCulling.tsx` | 从 `App.tsx` 抽出的选鸟状态与动作 |
| `app/src/i18n/resources.ts` | 按版本合并文案 |
| `app/src/i18n/locales/culling/*.json`、`locales/viewer/*.json` | 选鸟专用文案 / 看图版覆盖文案 |
| `app/src/openFile.ts` | 双击打开的纯逻辑 |
| `app/src-tauri/src/brand.rs` | 名称、默认目录、更新地址 |
| `app/src-tauri/src/geo.rs`、`testutil.rs` | 从 `stats/` 移出的地理查询和临时目录 |
| `app/src-tauri/tauri.viewer.conf.json` | 看图版配置 |
| `app/scripts/build_geo_ref.py`、`check_viewer.py` | 生成地理库 / 检查看图版产物 |
| `.github/workflows/build-viewer.yml`、`release-viewer.yml` | 打包 / 发布 |

---

## 第一步：拆依赖（SuperPicky 行为不变）

### Task 1: 记录基线

**Files:** Create `app/docs/viewer-baseline.md`

**Interfaces:** Produces：后面每个任务都要对照的数字和回归清单。

- [ ] **Step 1:** 用 5.0.1 的发布构建，在 M3 Max 本机 SSD 上测。数据用照片副本，每项测 5 次取中位数：冷启动到首页可用；`BV_OPEN` + `BV_BENCH=1` 打开约 1.4 万文件夹的首屏时间和滚动 fps；`BV_LOUPE=fit` 冷启动到第一张 RAW 显示。
- [ ] **Step 2:** 写下 SuperPicky 回归清单：选片（单目录、多目录、续跑、取消）、识鸟、改星写回、改种、整种合并、标无鸟、批量改名后记录跟随、删除后清记录、网格按鸟裁剪、导出按鸟裁剪、统计、报告和 eBird 导出、Lightroom 插件、恢复默认设置。
- [ ] **Step 3:** 运行 `cd app && pnpm test && cargo test -p bv-xmp -p bv-preview -p superpicky`，把通过数量写进文档。预期：全部通过。
- [ ] **Step 4:** 提交 `docs(viewer): 记录拆分前的性能与回归基线`。

### Task 2: 地理查询与测试目录移出鸟类统计

**Files:**
- Create: `app/src-tauri/src/geo.rs`、`app/src-tauri/src/testutil.rs`
- Modify: `app/src-tauri/src/stats/{mod,commands,refdata,scan,query,testutil}.rs`、`app/src-tauri/src/lib.rs`，以及使用 `stats::testutil::TempDir` 的 `video.rs`、`video_mac.rs`、`video_ffmpeg.rs`、`diskcache.rs`、`capture.rs`、`thumbs.rs`

**Interfaces — Produces:**
- `geo::Geo`（原 `stats/geo.rs` 整体移动，`load` / `locate` 签名不变）、`geo::Located`、`geo::PointPlace`
- `geo::GeoState::open(ref_path: &Path) -> GeoState`：只读打开，失败时不报错，查询返回空结果
- `geo::locate_point(lat: f64, lon: f64, state: State<'_, GeoState>) -> Result<PointPlace, String>`，前端命令名仍是 `locate_point`
- `testutil::TempDir`（`new(tag)`、`path()` 不变）；`SpRow` 等选鸟夹具留在 `stats/testutil.rs`

- [ ] **Step 1:** 在 `geo.rs` 写测试，用只含 `boundary`、`region`、`meta` 三张表的临时库：

```rust
#[test] fn locates_without_species_tables()
// GeoState::open(只有三张表的库)，查 AU-NSW 边界内一点
// country_code == Some("AU"), country == Some("Australia"), state == Some("New South Wales")
#[test] fn missing_database_gives_empty_place()
// GeoState::open(不存在的路径) 查询 == PointPlace::default()，不 panic
```

- [ ] **Step 2:** 运行 `cargo test -p superpicky geo::`，预期编译失败（`GeoState` 不存在）。
- [ ] **Step 3:** 移动代码并实现 `GeoState`。首次查询时才加载边界，不拖慢启动。SuperPicky 传入现有的 `species_ref.sqlite`。
- [ ] **Step 4:** 运行 `cargo test -p superpicky` 和 `cargo clippy -p superpicky --all-targets -- -D warnings`，预期全部通过。
- [ ] **Step 5:** 提交 `refactor(app): 地理查询与测试目录移出鸟类统计`。

### Task 3: 集中品牌信息

**Files:**
- Create: `app/src-tauri/src/brand.rs`、`app/src/edition.ts`、`app/src/edition.test.ts`
- Modify: `lib.rs`（关于菜单、应用菜单、默认暂存目录、临时目录）、`update_check.rs`、`apple_photos.rs`、`camera_win.rs`、`second_screen.rs`、`app/src/App.tsx:200`

**Interfaces — Produces:**

```rust
// brand.rs：本任务只有 SuperPicky 的值，任务 6 再加看图版的值
pub const NAME: &str;                      // "SuperPicky"
pub const PICTURES_DIR: &str;              // "SuperPicky"
pub const PHOTOS_IMPORT_FOLDER: &str;      // "SuperPicky Imports"
pub const TEMP_PREFIX: &str;               // "superpicky"
pub const MANIFEST_URL: Option<&str>;      // Some("https://superpicky.app/downloads_github.json")
pub const DOWNLOAD_PAGE: Option<&str>;     // Some("https://superpicky.app/#download")
```

```ts
// edition.ts
export type Edition = "superpicky" | "viewer";
export const EDITION: Edition;
export const HAS_CULLING: boolean;   // EDITION === "superpicky"
export const APP_NAME: string;       // 取自 i18n 之外的常量，供窗口标题用
```

- [ ] **Step 1:** 写测试：Rust 侧断言上述六个值与现状逐字相同；前端断言默认 `EDITION === "superpicky"`、`HAS_CULLING === true`。
- [ ] **Step 2:** 运行两边测试，预期因模块不存在而失败。
- [ ] **Step 3:** 实现并替换写死的字符串。`.birdsville-batch.json`、`BV_*`、全景和引擎相关字符串不动。
- [ ] **Step 4:** 运行 `pnpm test`、`cargo test -p superpicky`，预期通过。
- [ ] **Step 5:** 提交 `refactor(app): 品牌名称与地址集中管理`。

### Task 4: 抽出选鸟状态 `useCulling`

全计划风险最大的一步，**只搬代码，不改行为、不顺手优化**。

**Files:**
- Create: `app/src/culling/{index.ts,types.ts,useCulling.tsx,useCulling.test.ts}`
- Modify: `app/src/App.tsx`

**Interfaces — Produces（`culling/types.ts`）：**

```ts
export interface CullingHost {           // App 提供给选鸟部分的能力
  folder: Opened | null; view: MainView; home: boolean;
  selected: number | null; sel: Selection;
  reload(opts: { applySpDefaults?: boolean }): Promise<void>;
  goHome(): void; openFolder(path: string, recursive: boolean): void;
  notify(text: string): void; fail(text: string): void;
  fileOpBusy: React.MutableRefObject<boolean>;
}
export interface Culling {
  records: SuperPickyFolder | null;       // 传给 Grid / Loupe / InfoPanel 的 sp
  aesthetics: AestheticsFolder | null;
  filterActive: boolean;
  matches(idx: number): boolean;
  compare: ((a: number, b: number) => number) | null;   // null = 用普通排序
  filterReady(generation: number): boolean;
  resetFilters(): void;
  onFolderOpened(opened: Opened, refresh: boolean): void;
  marksLocked: boolean; notifyMarksLocked(): void;
  burstGroups: BurstStack[] | null;
  hasBirdCrops: boolean;
  dialogOpen: boolean; statsOpen: boolean;
  onPhotosRemoved(paths: string[], movedTo?: string): Promise<void>;
  onMenu(id: string): boolean;            // true = 已处理
  onKey(e: KeyboardEvent): boolean;       // true = 已处理
  home: React.ReactNode | null;           // 选鸟首页；null = 普通首页
  page: React.ReactNode | null;           // 鸟类统计整页
  toolbar: React.ReactNode; dialogs: React.ReactNode;
}
export function useCulling(host: CullingHost): Culling;
```

搬动时发现必须增加字段，就加在这两个接口里并写明用途，不得让 `App.tsx` 重新直接导入选鸟模块。

- [ ] **Step 1:** 写测试，锁住现有筛选和排序行为：`matches` 对鸟种、精选、飞行、对焦、有鸟无鸟、最低美学分各一例；没有记录的照片在筛选开启时返回 `false`；`filterReady` 在记录未读完时为 `false`。把 `App.tsx:1010-1079` 的判断抽成 `culling/filter.ts` 的纯函数来测。
- [ ] **Step 2:** 运行 `pnpm vitest run src/culling`，预期失败。
- [ ] **Step 3:** 分四次搬，每次都运行 `pnpm test && pnpm build` 并单独提交：
  1. 读取记录、筛选、排序、连拍分组
  2. 改星写回、改种、清记录、标记锁定
  3. 选片、队列、重置、美学评分、引擎预热、统计上报
  4. 识鸟、鸟名查询、视频识鸟、统计、报告和 eBird、接片、首次引导和启动画面
- [ ] **Step 4:** 用 `grep` 确认 `App.tsx` 不再直接导入 `superpicky*`、`sp*`、`stats/`、`BirdIdPanel`、`BirdNameLookup`、`Aesthetics*`、`PanoramaDialog`、`useEngineCapabilities`。预期：无结果。
- [ ] **Step 5:** 按任务 1 的清单在真机上完整回归，并重测首屏和滚动，差异应在 10% 以内。结果写进交付说明。

### Task 5: 面板、设置和文案归类

**Files:**
- Create: `app/src/culling/{InfoSections.tsx,FilterControls.tsx,FolderActions.tsx,SettingsPages.tsx}`、`app/src/i18n/resources.ts`、`app/src/i18n/resources.test.ts`、`app/src/i18n/locales/culling/{en,zh-CN,zh-TW}.json`
- Modify: `panels/{GridPanel,InfoPanel,FolderPanel}.tsx`、`SettingsWindow.tsx`、`AboutSettingsPage.tsx`、`SendMenu.tsx`、`HelpDialog.tsx`、`BatchRenameDialog.tsx`、`QuickExportDialog.tsx`、`HomeRightPanel.tsx`、`i18n/index.ts`，以及直接读取 `locales/*.json` 的测试

**Interfaces — Produces:**
- `culling/index.ts` 另外导出 `CullingInfo`、`CullingFilters`、`cullingFolderActions(dir)`、`cullingSettingsPages`、`BirdCropOption`、`engineConfig()`
- `buildResources(edition: Edition): Record<Language, object>`：公共文案 + 该版本的专用文案，深度合并

- [ ] **Step 1:** 写测试：`buildResources("superpicky")` 的全部键值与拆分前的三个 JSON **逐项相等**（拆分前先存成 `resources.snapshot.json` 夹具）；三种语言的键一致。
- [ ] **Step 2:** 运行测试，预期失败。
- [ ] **Step 3:** 拆文案。整组移入 `culling/`：`sp`、`spRun`、`spSpecies`、`spWriteback`、`birdid`、`speciesLookup`、`stats`、`workbench`、`doctor`、`engineSettings`、`lightroom`、`aesthetics`、`pano`、`videoLab`、`onboarding`、`tour`、`splash`、`export`。其余组逐条判断，只有选鸟功能用到的才移。
- [ ] **Step 4:** 把各面板里的选鸟部分移到 `culling/` 的组件中。`BatchRenameDialog`、`QuickExportDialog` 只经 `@culling` 的导出取引擎配置和鸟框裁剪。
- [ ] **Step 5:** 运行 `pnpm test && pnpm build`，预期通过；三种语言各截一组图，与拆分前对比无差异。
- [ ] **Step 6:** 提交 `refactor(app): 选鸟界面与文案归入 culling`。

---

## 第二步：编出看图版

### Task 6: 两个版本的开关

**Files:**
- Create: `app/src/culling/stub.ts`、`app/src/i18n/locales/viewer/{en,zh-CN,zh-TW}.json`、`app/src/viewer.test.ts`、`app/src-tauri/tauri.viewer.conf.json`、`app/scripts/build_geo_ref.py`、`app/scripts/check_viewer.py`、`tests/test_check_viewer.py`、`app/src-tauri/resources/geo_ref.sqlite`
- Modify: `app/vite.config.ts`、`app/tsconfig.json`、`app/package.json`、`app/src/edition.ts`、`app/src-tauri/Cargo.toml`、`brand.rs`、`lib.rs`、`batch_rename.rs`、`thumbs.rs`、`launch_open.rs`、`folders.rs`、`quick_export.rs`、`update_check.rs`

**Interfaces:**
- Consumes：任务 2–5 的全部导出
- Produces：
  - `pnpm build:viewer`（`tsc && vite build --mode viewer`，输出 `dist-viewer/`）、`pnpm test:viewer`。用 Vite 模式代替规格里的 `BV_EDITION` 环境变量，Windows 不用另装工具
  - 别名 `@culling`：默认指向 `src/culling/index.ts`，`viewer` 模式指向 `src/culling/stub.ts`；`stub.ts` 用 `satisfies typeof import("./index")` 保证两边导出一致
  - Cargo：`default = ["culling"]`、`culling = ["dep:tiny_http"]`
  - `batch_rename::ERR_MANAGED_BY_SUPERPICKY: &str = "managedBySuperpicky"`
  - `check_viewer.py --app PATH [--max-mb 100]`，有问题时退出码为 1

- [ ] **Step 1:** 写 Rust 测试，在 `--no-default-features` 下运行：

```rust
#[test] fn rename_refuses_superpicky_folder()
// 目录内有 .superpicky/report.db 和 A.NEF、A.xmp；改名返回 Err("managedBySuperpicky")
// 两个文件的名称、内容、mtime 都没变；照片在其子目录里时同样拒绝
#[test] fn rename_works_in_ordinary_folder()
#[test] fn folder_node_ignores_superpicky()   // has_superpicky == false
```

- [ ] **Step 2:** 写前端测试 `viewer.test.ts`（`viewer` 模式）：`HAS_CULLING === false`；`useCulling` 的空实现返回 `records: null`、`matches() === true`、`compare: null`、`filterReady() === true`、`home/page/toolbar/dialogs` 为空；三种语言合并后的全部文案不含 `/鸟|鳥|物种|物種|SuperPicky|Birdsville|eBird|YOLO|\bbirds?\b|species/i`，唯一例外键 `about.siblingApp`。
- [ ] **Step 3:** 写 `tests/test_check_viewer.py`：给出含 `.onnx`、`SuperPickyEngine`、`species_ref.sqlite`、`SuperBirdIDPlugin.lrplugin`、超过体积上限的假目录，各返回失败；干净目录返回 0。
- [ ] **Step 4:** 运行以上测试，预期失败。
- [ ] **Step 5:** 后端按 feature 分开。去掉模块 `aesthetics*`、`birdid_media`、`engine_worker`、`lightroom`、`pano`、`sound`、`stats`、`superpicky*`，以及对应的命令、菜单项、`manage`、启动和退出步骤。`thumbs.rs` 只去掉按鸟裁剪，普通缩略图路径和 `RENDER_VERSION` 不变。`set_menu_labels` 的选鸟字段在看图版里可缺省。
- [ ] **Step 6:** `build_geo_ref.py` 从 `species_ref.sqlite` 复制 `boundary`、`region`、`meta` 三张表后 `VACUUM`，结果入库。
- [ ] **Step 7:** 写 `tauri.viewer.conf.json`：`productName`、窗口标题 `RawViewer`，`identifier` 用临时标识，`version` `1.0.0`，`mainBinaryName` `rawviewer`，`beforeBuildCommand` `pnpm build:viewer`，`frontendDist` `../dist-viewer`；`resources` 里把鸟种库、提示音、Lightroom 插件设为 `null`，加入 `geo_ref.sqlite`。
- [ ] **Step 8:** 看图版的 `MANIFEST_URL`、`DOWNLOAD_PAGE` 为 `None`，此时隐藏「检查更新」。应用版本改从 `app.package_info().version` 读取，不再用 `CARGO_PKG_VERSION`。
- [ ] **Step 9:** 运行并确认全部通过：

```bash
cd app && pnpm test && pnpm test:viewer && pnpm build && pnpm build:viewer
cargo test -p superpicky && cargo test -p superpicky --no-default-features
cargo clippy -p superpicky --all-targets --no-default-features -- -D warnings
CARGO_TARGET_DIR=target/viewer TURBOJPEG_SOURCE=vendor TURBOJPEG_STATIC=1 pnpm tauri build --bundles app --config src-tauri/tauri.viewer.conf.json --features vendor-turbojpeg -- --no-default-features
python3 scripts/check_viewer.py --app target/viewer/release/bundle/macos/RawViewer.app
```

- [ ] **Step 10:** 真机确认：看图版与 SuperPicky 同时运行，设置和缓存互不影响；`lsof -nP -iTCP:5156` 只有 SuperPicky；看图版没有引擎子进程。记录冷启动时间，与 1.5 秒目标比较。
- [ ] **Step 11:** 提交 `feat(viewer): 同一套代码编出看图版`。

---

## 第三步：双击打开照片

### Task 7: 后端接收文件

**Files:** Modify `app/src-tauri/src/launch_open.rs`、`lib.rs`、`scanner.rs`、`app/src/api.ts`

**Interfaces — Produces:**

```rust
pub struct OpenRequest { pub path: String, pub superpicky: bool, pub files: Vec<String> }
// path = 第一个文件所在文件夹；files 为空 = 打开文件夹（现有行为）
pub fn requests_from_paths(paths: &[PathBuf], cwd: &Path) -> Option<OpenRequest>;
// 有文件夹时打开第一个文件夹；否则保留与第一张同文件夹的文件，顺序不变
#[tauri::command] async fn open_photo(path: String, ..) -> Result<Opened, String>;
// 只列这一个文件，立即返回；不启动文件夹监控。错误码：fileMissing / fileUnsupported
```

- [ ] **Step 1:** 写测试：单个文件；同文件夹三个文件；跨文件夹时只留第一张所在文件夹的；文件夹参数保持现有行为；相对路径；不存在的文件返回带 `files` 的请求（由前端提示），不能静默忽略；`file:///…/%E9%B8%9F%20%23%201%25.NEF` 还原为 `鸟 # 1%.NEF`；`open_photo` 对缺失和不支持的文件返回对应错误码。
- [ ] **Step 2:** 写合并测试：`LaunchState` 在 500 ms 内收到同一文件夹的多个单文件请求，只发出一个请求，`files` 按到达顺序包含全部；不同文件夹则后到的为准。时间由参数传入，测试不真等。
- [ ] **Step 3:** 运行 `cargo test -p superpicky launch_open`，预期失败。
- [ ] **Step 4:** 实现。第一张**立即**发出，不等 500 ms；之后同批到达的以事件 `open-files-added`（载荷 `{ path, files }`）补发，前端只追加选中。Mac 的 `Opened` 事件要处理全部 URL，不能只取第一个。
- [ ] **Step 5:** 运行两版 `cargo test`，预期通过；提交 `feat(app): 接收系统打开的照片`。

### Task 8: 先显示照片，再列文件夹

**Files:**
- Create: `app/src/openFile.ts`、`app/src/openFile.test.ts`
- Modify: `app/src/App.tsx`（`load`、`openRequested`）、`openView.ts`、三种语言的公共文案

**Interfaces:**
- Consumes：`OpenRequest.files`、`openPhoto(path)`、事件 `open-files-added`
- Produces：`indexForFile(entries: Entry[], root: string, file: string): number | null`；`load(..., opts: { focusFiles?: string[] })`

- [ ] **Step 1:** 写测试：`indexForFile` 对 `A.NEF`、与其配对的 `A.JPG`、大小写不同的扩展名都返回同一项；`A.tif` 与 `A.NEF` 是两项；找不到返回 `null`；Windows 反斜杠路径。`viewAfterOpen` 在有 `focusFiles` 时返回 `"loupe"`。
- [ ] **Step 2:** 运行 `pnpm vitest run src/openFile.test.ts`，预期失败。
- [ ] **Step 3:** 实现顺序：`openPhoto` → 单张视图显示 → 后台 `openFolder`（不含子文件夹，不改用户为该文件夹保存的设置）→ 用 `indexForFile` 切换到新列表，同时选中其余文件。切换时保留缩放和位置，旧画面留到新画面就绪。扫描期间左右键不响应，不弹提示。
- [ ] **Step 4:** 扫描期间的标记：切换列表前先 `flushMarks()`，确认写完再重置标记。为此加测试：扫描未完成时打 3 星，切换后该照片为 3 星，第一张不变。
- [ ] **Step 5:** `fileOpBusy` 为真或导卡进行中时，请求先排队，结束后只执行最新一个；加测试覆盖。有未保存内容的对话框打开时同样排队。
- [ ] **Step 6:** 失败提示：`fileMissing`「找不到这张照片：{{name}}」；`fileUnsupported`「暂不支持打开这种文件：{{name}}」；损坏文件沿用单张视图现有提示。前两种随后打开所在文件夹；文件夹也不存在就留在首页。
- [ ] **Step 7:** `BV_BENCH=1` 时输出从收到请求到照片显示的毫秒数，冷启动从进程启动算起。
- [ ] **Step 8:** 两版真机验证：中文和空格路径、RAW+JPG、已开和未开、多张、损坏文件、NAS 大文件夹；G 键回网格后选中的是当前这张。目标：已打开 ≤ 0.3 秒，未打开 ≤ 1.5 秒。达不到就把启动时不需要的后台任务（测速、相机检测、缓存清理）推迟到照片显示之后。
- [ ] **Step 9:** 提交 `feat(app): 双击照片直接显示`。

### Task 9: 向系统注册图片格式（仅看图版）

**Files:** Modify `tauri.viewer.conf.json`；Create `app/src-tauri/tauri.viewer.windows.conf.json`、必要时 `app/packaging/windows/viewer-hooks.nsh`；Modify `app/src/viewer.test.ts`

- [ ] **Step 1:** 写测试：Mac 配置的扩展名集合等于 `scanner.rs` 的图片格式表（测试里解析该文件，防止以后漏改），`role` 为 `Viewer`、`rank` 为 `Alternate`；Windows 配置相同，但不含 `heic`、`heif`、`hif`。
- [ ] **Step 2:** 运行 `pnpm test:viewer`，预期失败；加配置后预期通过。
- [ ] **Step 3:** Mac 实测：安装后默认软件不变，右键「打开方式」里有看图版，能设为默认。
- [ ] **Step 4:** 在**干净的** Windows 系统上安装，对比安装前后 `.jpg`、`.nef`、`.cr3`、`.arw` 的默认软件。有任何一种被改掉，就删掉 Windows 的 `fileAssociations`，改用 NSIS 脚本只写 `HKCU\Software\Classes\Applications\<exe>` 和各扩展名的 `OpenWithProgids`，并在卸载时清除，然后重测。
- [ ] **Step 5:** 提交 `feat(viewer): 出现在系统的打开方式里`。

---

## 第四步：整理界面

### Task 10: 看图版首页、工具栏和设置

**Files:** Modify `App.tsx`、`Welcome.tsx`、`SettingsWindow.tsx`、`AboutSettingsPage.tsx`、`HelpDialog.tsx`、`HomeTipsBar.tsx`、`ShortcutBar.tsx`、`settings.ts`、`locales/viewer/*.json`、`viewer.test.ts`

**Interfaces — Produces:** `edition.ts` 增加 `TOOLBAR: readonly ToolbarItem[]`，两版各一份，SuperPicky 的与现状一致。

- [ ] **Step 1:** 写测试：看图版 `TOOLBAR` 只有打开文件夹、网格/单张/对比、打星、筛选、排序、面板开关、全屏；设置页没有 `superpicky`、`labs`；`DEFAULTS` 在看图版里为 `startupMode: "browse"`、`showSplash: false`、`onboardingCompleted: true`、`gridBirdCrop: false`。
- [ ] **Step 2:** 运行 `pnpm test:viewer`，预期失败。
- [ ] **Step 3:** 实现。首页为「打开文件夹」、最近文件夹、存储卡。导卡、改名、导出、发送、元数据、苹果照片从工具栏移除，并逐个确认菜单或右键里能找到。去掉按鸟裁剪的 Z 键和相关快捷键说明；Z 在单张视图里的放大功能保留。
- [ ] **Step 4:** 「关于」页加 `about.siblingApp`：简体「与 SuperPicky 同一作者」、繁体「與 SuperPicky 同一作者」、英文「From the maker of SuperPicky」，链接 `https://superpicky.app`。
- [ ] **Step 5:** 三种语言、深色和灰色主题逐页检查：没有空白区、没有点不了的入口、没有选鸟字样。截图交用户确认。
- [ ] **Step 6:** 运行两版测试，预期通过；提交 `feat(viewer): 精简首页、工具栏和设置`。

---

## 第五步：打包发布

> 开始前需要用户定下**名称、图标、应用标识、更新清单地址**，用它们替换全部临时值，包括 `com.jamesphotography.viewer-dev`。

### Task 11: 更新检查、许可声明与 Mac 安装包

**Files:**
- Modify: `brand.rs`、`update_check.rs`、`app/scripts/{sign_notarize_mac,build_third_party_notices,release_tools}.py`、`tauri.viewer.conf.json`
- Create: `app/THIRD_PARTY_NOTICES.viewer.txt`
- Test: `tests/test_release_tools.py`、`tests/test_sign_notarize_retry.py`、`tests/test_viewer_packaging.py`

**Interfaces — Produces:**
- `sign_notarize_mac.py --edition viewer --format dmg`：无引擎签名、无 postinstall；`hdiutil` 生成含「应用程序」快捷方式的 `.dmg`，签名、公证、装订票据
- `release_tools.py check-viewer-version --tag viewer-v1.0.0`：只核对 `tauri.viewer.conf.json`
- `release_tools.py prepare-viewer --tag --repo --mac-dir --win-dir --out-dir --notes-out`：输出 `<名称>_v1.0.0_Mac_arm64.dmg`、`<名称>_v1.0.0_Windows_x64_setup.exe`、`SHA256SUMS.txt`、`update_packages.json`（无 `models` 字段）

- [ ] **Step 1:** 写测试：看图版清单没有 `models` 时仍提供更新包，但缺 `sha256` 时不提供；SuperPicky 缺 `models` 时仍引导下载完整包（现有行为）；看图版许可声明不含 `BirdTrace`、`AviList`、`ONNX`，含 ExifTool、libjpeg-turbo、SQLite、OpenStreetMap；`check-viewer-version` 版本不符时失败；`prepare-viewer` 的文件名和校验值正确。
- [ ] **Step 2:** 运行 `python3 -m pytest tests/test_release_tools.py tests/test_sign_notarize_retry.py tests/test_viewer_packaging.py`，预期新测试失败。
- [ ] **Step 3:** 实现。不带新参数时，三个脚本的行为和输出与现在完全相同。看图版签名不带 `automation.apple-events` 权限（12-25 用户决定去掉「导入到照片 App」），脚本要反过来确认它不存在。
- [ ] **Step 4:** 运行全部 Python 测试 `python3 -m pytest`，预期通过。
- [ ] **Step 5:** 本机打一个签名版 `.dmg`，启动冒烟，再运行 `check_viewer.py`；提交 `feat(viewer): 更新检查、许可声明与 dmg 安装包`。

> **2026-12-25 改动（任务 12、13 以此为准）：** 纯净版与 SuperPicky 共用版本号、Release 和更新清单（见规格开头）。
> 因此不建 `release-viewer.yml`，没有 `viewer-v*` tag，也不需要 `--latest=false`。`release-app.yml` 增加纯净版打包任务，
> 成功时把两个目录传给 `release_tools.py prepare --mac-viewer-dir --win-viewer-dir`；打包失败或 `VIEWER_PUBLIC` 不是 `true`
> 时照常发布 SuperPicky，不带纯净版。发布说明写进同一版本的 `docs/release-notes/<版本>.md`。
> 官网清单把 `update_packages.json` 里的 `viewer_packages` 一并贴进 `latest`。

### Task 12: CI 与发布流程

**Files:**
- Create: `.github/workflows/build-viewer.yml`、`.github/workflows/release-viewer.yml`、`docs/release-notes/viewer/1.0.0.md`
- Modify: `.github/workflows/app-ci.yml`、`.github/workflows/release-app.yml`、`docs/release-checklist.md`、`app/CLAUDE.md`、根目录 `CLAUDE.md`

**规则：**

| 触发 | 做什么 |
|---|---|
| 普通提交 | `app-ci.yml` 两版都跑前端测试与构建、Rust 测试、Clippy |
| `app-v*` | `build-viewer.yml` 与现有打包并行；`-mac` 结尾只打 Mac |
| `viewer-v*` | `release-viewer.yml`：核对版本 → 打包 → 草稿 |
| `v5.*` | `release-app.yml` 增加看图版任务，SuperPicky 的 `release` 任务**不依赖**它 |

- [ ] **Step 1:** `build-viewer.yml`：Mac 和 Windows 两个任务，不装 Python 依赖、不下载模型。打包后安装，运行 `check_viewer.py`，再启动程序打开一张样张，确认进程存活、没有监听 5156、没有引擎子进程。
- [ ] **Step 2:** `release-viewer.yml` 可被 `release-app.yml` 调用。逻辑：该版本已公开则直接成功结束；已有草稿则 `gh release upload --clobber`；没有则 `gh release create --draft --latest=false --target "$GITHUB_SHA"`。
- [ ] **Step 3:** 由 `v5.*` 触发时，仓库变量 `VIEWER_PUBLIC` 不是 `true` 就只留 CI 产物，不建草稿。
- [ ] **Step 4:** 发布清单写明：公开看图版**必须**用下面的命令，不要在网页上点发布，因为网页默认会标为 Latest。

```bash
gh release edit viewer-v1.0.0 --draft=false --latest=false
```

- [ ] **Step 5:** 推 `app-v*` 测试 tag（推之前先征得用户同意），预期 SuperPicky 完整包、更新包、看图版都成功；下载产物，确认 SuperPicky 的包名和体积与改动前一致。
- [ ] **Step 6:** 验证失败隔离：在测试分支让看图版故意失败，确认 SuperPicky 的发布任务照常进行，然后撤销。
- [ ] **Step 7:** 更新两份 `CLAUDE.md`：版本开关、`@culling` 边界、两版都要测、发布命令。提交 `ci(viewer): 同时打包选鸟版与看图版`。

---

## 第六步：公开

### Task 13: 真机验收与 1.0

**Files:** Modify `app/docs/viewer-baseline.md`、`docs/release-notes/viewer/1.0.0.md`

- [ ] **Step 1:** 按规格第 8 节在 Mac 和一台普通 Windows 电脑上验收：安装、双击、设为默认、升级、卸载、与 SuperPicky 共存。升级用两个测试版本号实测一次。
- [ ] **Step 2:** 重测全部速度项，与任务 1 的基线并列记录。对外文案只用这里的实测数字。
- [ ] **Step 3:** 在较旧的 macOS 上实测后，再写最低系统版本；没有条件测就写 macOS 15。
- [ ] **Step 4:** 按任务 1 的清单，对同一提交打出的 SuperPicky 完整包再回归一次。
- [ ] **Step 5:** 用户确认名称、图标、官网页面、发布说明后，设置 `VIEWER_PUBLIC=true`，推 `viewer-v1.0.0`，用任务 12 的命令公开，并确认 GitHub 的 Latest 仍是 SuperPicky。

---

## 需要用户的节点

| 时间 | 事项 |
|---|---|
| 任务 4、5 之后 | 用平时的照片试用 SuperPicky，确认没有变化 |
| 任务 10 | 看截图，确认看图版界面 |
| 任务 11 之前 | 定名称、图标、应用标识、官网与更新地址 |
| 任务 12 | 同意推测试 tag |
| 任务 13 | Windows 真机测试，同意公开发布 |
