# Birdsville 开发进度

> 用于跨会话交接。新会话开始时先读本文件、`CLAUDE.md`，再按需读 `docs/Design.md`。
> 最后更新：2026-12-07

---

## 当前状态：M0 技术验证进行中（第 2 步完成，第 3 步待开始）

| 步骤 | 内容 | 状态 |
|---|---|---|
| 0 | 项目骨架：git、Cargo workspace、CLAUDE.md、.gitignore | ✅ 完成 |
| 1 | 内嵌 JPEG 抽取库 `crates/bv-preview` + 命令行测速 | ✅ 完成 |
| 2 | Tauri 最小原型：打开文件夹 → 虚拟滚动网格 → `thumb://` 加载缩略图 | ✅ 完成，三项指标均达标 |
| 3 | 满卡混合文件夹压力测试，确认网格滚动 60 fps | ⏭ **下一步**（大部分已在第 2 步测过，见下） |
| 4 | raw-survey：批量统计更多机型的内嵌预览 | ⬜ 往后放（主力机型已覆盖） |

**git**：已推送到 https://github.com/jamesphotography/birdsville（public，AGPL-3.0）。

---

## 已完成的工作

### 开发环境（M3 Max）
- Rust：用 Homebrew 的 `rustup`（keg-only 安装），PATH 已写入 `~/.zshrc`。**非交互 shell 要先执行** `export PATH=/opt/homebrew/opt/rustup/bin:$PATH`。Homebrew 的 `rust` 已取消链接（未卸载）。
- Node：24.23.0 LTS（`node@24`），替换了 23.7.0（已取消链接）。另有 pnpm 10。
- 原生依赖：`jpeg-turbo`（brew 安装，turbojpeg crate 通过 pkg-config 找到它），另外装了 `libraw` 0.21.4、`cmake`。

### `crates/bv-preview`（纯 Rust 库，不依赖 Tauri）
- 支持格式：NEF（含 HE / HE★）、CR3、ARW、RAF、ORF/ORI、DNG。不用第三方 RAW 库，全部自己解析。
- 模块：`source.rs`（定位读取 + 开头 128 KB 缓存）、`jpeg.rs`（读 SOF 拿尺寸，排除无损 JPEG）、`tiff.rs`（IFD 主链、SubIFD、Exif、尼康和奥巴的 MakerNote）、`cr3.rs`（ISO BMFF：trak1 + PRVW）、`raf.rs`、`thumb.rs`（turbojpeg DCT 缩放解码 → fast_image_resize 缩放 → 编码）。
- API：`RawFile::open(path)` → `info().largest()` / `info().smallest_at_least(px)` → `read(&img)`；缩略图用 `thumb::make_thumbnail(jpeg, long_edge, quality)`。
- 测试：`tests/samples.rs` 共 10 个样片测试 + 1 个单元测试，全部通过；clippy 无警告。
- 命令行：`bv-preview list FILE...` 和 `bv-preview bench DIR [--thumb 800] [--threads N] [--decode-full] [--out DIR]`。

### Tauri 最小原型（M0 第 2 步）
- 根目录：Vite + React 19 + TS（`src/`）；`src-tauri/` 是 workspace 成员，crate 名 `birdsville`，依赖 `bv-preview`。用 `pnpm`。
- `Cargo.toml` 给 dev profile 的所有依赖和 `bv-preview` 开了 `opt-level = 3`，否则 `tauri dev` 下缩略图慢得没法测。
- 后端：
  - `scanner.rs`：只读文件名/大小/mtime，不打开文件；扩展名不分大小写；跳过 `._*` 和点文件；同名 `.orf` 存在时丢掉 `.ori`；可选递归（最多 8 层）。
  - `thumbs.rs`：`thumb://localhost/<generation>-<index>`。命中内存 LRU（512 MB 上限）直接返回；否则压入 **LIFO 栈**，`可用核数-2` 个工作线程处理（M3 Max 上 14 个）。前端每次可见范围变化调用 `set_visible`，后端在范围两侧各加一倍余量，超出的任务回 503 取消；前端 `<img>` 出错且仍挂载时 150 ms 后重试。无预览的文件返回 "no preview" SVG（区别于取消）。`generation` 每次打开文件夹 +1，防止旧网格拿到新文件夹的图。
  - 注意：edition 2024 里 `gen` 是保留字，所以字段叫 `generation`。
- `bv-preview` 新增 `thumb::make_thumbnail_oriented` / `thumb::orient`：按 EXIF orientation 旋转像素（输出的缩略图不带 EXIF，必须先转正）。只有单元测试，**手头没有竖拍样片**（用户 2026 库和 raw.pixls 样片全是 orientation=1）。
- 前端：`Grid.tsx`（TanStack Virtual 按行虚拟化，overscan 3 行，格子大小可调 100–480）、`perf.ts`（fps 计、自动滚动测试）、`App.tsx`（工具栏 + HUD 显示各项耗时和后端统计）。
- 测试模式：`BV_OPEN=<目录> [BV_RECURSIVE=1] [BV_BENCH=1] ./target/release/birdsville`。`BV_BENCH=1` 时首屏填满后自动以 3000 和 12000 px/s 各滚一遍，结果以 `[bv]` 开头打印到 stderr。

#### 实测（release 构建，M3 Max，2026-12-07；系统文件缓存可能是热的，没法不用 sudo 清空）

| 文件夹 | 文件数 | 列目录 | 网格出现 | 首屏 24 张填满 | 3000 px/s 滚动 | 12000 px/s 滚动 |
|---|---|---|---|---|---|---|
| `2026/2026-10-26` | 1440（NEF+JPG） | 3.4 ms | 53 ms | 62 ms | 60 fps，0 掉帧，p99 18 ms | 60 fps，0 掉帧 |
| `2026/`（递归） | 14680 | 156 ms | 179 ms | 193 ms | 60 fps，0 掉帧 | 60 fps，0 掉帧，p99 18 ms |

- 缩略图平均 13–17 ms/张（含整张 JPG 的 1/8 DCT 解码），14 线程约 800 张/秒，12000 px/s 时也几乎不需要取消（只取消了 9 个）。
- 第一版没加余量时，每张新挂载的图都会被误取消一次（请求比 `set_visible` 先到），加了"两侧各一倍"余量后误取消为 0。
- 60 fps 可能是 WKWebView 的 rAF 上限，ProMotion 120 Hz 还没验证。

### UI 基础（M1 第 0 步，部分完成）
- Tailwind v4 + `src/styles.css` 里的设计变量（颜色/字号/圆角，改编自 RapidRAW，文件头注明来源）。主题：深色（默认）、中灰；`data-theme` 切换。打星/旗标/色标颜色固定，不随主题变。
- 字体：Poppins 打包在本地（`@fontsource/poppins`，不走 Google Fonts）；中文按 `<html lang>` 回退苹方 SC/TC、微软雅黑/正黑。
- 组件 `src/ui/`：Button（primary/secondary/ghost）、IconButton、SegmentedControl、Switch、Slider、Kbd、Popover。图标用 lucide-react。
- i18n：`src/i18n/`，react-i18next，zh-CN / zh-TW / en；默认跟随系统（zh-Hant/TW/HK/MO→繁体），设置里可切换，存在 localStorage。
- 设置：`src/settings.ts`（主题、性能数据开关）。性能 HUD 改成 `DevHud.tsx`，默认隐藏。
- macOS 隐藏原生标题栏（`titleBarStyle: Overlay`），红绿灯嵌在工具栏里，工具栏可拖动窗口。
- 截图验证：`screencapture -l<窗口号>` 只截本 App 窗口，窗口号用 CGWindowList 查（别截整屏，会拍到用户的其他窗口）。

### Lightroom 式布局（M1 第 0 步，2026-12-07）
- 用户在草图（https://claude.ai/artifact/LMH2LoB2rFKGEiqYhA72Sc）里选了 A；B（XnView 式）以后作为可切换布局加入。`src/Workspace.tsx` 按"布局 → 面板位置"组织，加 B 时只改这里。
- 左：`panels/FolderPanel.tsx` 目录树（`folder_roots` / `list_folders`，懒加载，自动展开到当前文件夹，显示每个文件夹的图片数，>5000 显示 5000+）。收藏夹、存储卡区块还没做。
- 中：`panels/GridPanel.tsx`：标题（项数、RAW+JPEG 已合并、包含子文件夹开关）、筛选（≥N 星、留用/未标记/排除、色标）、正方形格子网格、状态栏（位置、已打星/留用/排除计数、缩略图大小）。
- 右：`panels/InfoPanel.tsx`：预览、RGB 直方图（前端 canvas 算缩略图）、星级/旗标/色标按钮、EXIF（`file_info`）。
- 扫描时同名 RAW+JPEG（及 ORF+ORI）合并为一项，RAW 为主文件，`Entry.sidecars` 记配对扩展名。
- EXIF：`bv-preview` 的 TIFF walker 顺带读 Make/Model/Lens/曝光/光圈/ISO/焦距/拍摄时间（`PreviewInfo.meta`），JPEG 也从 APP1 读取——**JPG 的 EXIF 方向也因此修好了**。CR3、RAF 的 EXIF 还没读（显示 —）。
- 快捷键（同 Lightroom）：方向键/Home/End 移动，0–5 星，P/X/U 旗标，6–9 红黄绿蓝色标（再按一次清除），Tab 隐藏两侧面板，⌘O 打开文件夹。
- 星级和标记最初只在内存里；现已写入 XMP，见下节。
- 单张 / 对比视图按钮已放上但禁用。
- 实测：720 项 47 ms 出网格；整个 2026 库合并后 12967 项，列目录 231 ms、首屏 276 ms；两种滚动速度都 60 fps、0 掉帧。

### XMP 读写（M1，2026-12-07）
- 新 crate `crates/bv-xmp`（quick-xml 0.42）：读取、合并写回、JPEG APP1 内嵌；字段规则见 Design.md §8。
- `src-tauri/src/marks.rs`：`load_marks`（并行读）/`save_mark`（串行写，临时文件 + rename）。扫描时记录每项的 `.xmp`（任意大小写）。
- 前端 `marks.ts`：打开文件夹时读入，改动按顺序自动写回；写失败显示在顶部错误条。读入不会覆盖用户在读入完成前做的改动。
- 验证（全部在 `samples/xmp-test/` 副本上）：
  - ExifTool 写的 Rating/Label/Pick/Rating=-1、SuperPicky 的中文色标、JPG 内嵌评分都能正确读入；
  - 写入后 ExifTool 读回正确，SuperPicky 的标题和说明保留，JPG 像素逐字节相同、EXIF 完好；
  - 2026 全库 12967 项读标记 226 ms（并行前 1448 ms），不影响首屏和 60 fps。
- **还没在 Lightroom / DxO 里实际打开验证**——需要用户用 `samples/xmp-test/` 里的副本试：Lightroom 需"从文件读取元数据"，DxO 需开"与 XMP 同步元数据"。
- 已知：保存时会把 SuperPicky 的中文"蓝色"改写成英文"Blue"（用户选定写英文）。
- 用户实测（2026-12-07）：Lightroom 读到星级、红/蓝色标、留用；DxO PhotoLab 10 在"从图像读取"后读到星级和红/黄/绿/蓝色标，读不到留用（DxO 不从 XMP 读旗标，预期内）。
- 修复：Lightroom 不认 `xmp:Rating -1`，而 Birdsville 把它读成排除，用户再按 X 时被当成"没变化"跳过写入。现在每次按键都写，把旧写法改成 `xmpDM:pick -1`。待用户复测。
- DxO 开同步时会用自己的格式（XMP Core 5.5.0，元素形式）重写 sidecar，Birdsville 能正常读；两边都会写同一个文件，以最后写入的为准。

### 测试素材
- **用户原片（只读，绝不写入）**：
  - `/Volumes/990PRO4TB/2026/`：188 GB，约 3900 张 NEF、1 万张 JPG、几个 MOV
  - `/Volumes/990PRO4TB/2026/2026-10-26`：720 NEF + 720 JPG + 2 MOV，**用作网格压力测试文件夹**
  - `/Volumes/990PRO4TB/2026-12-03`：187 NEF，已被 SuperPicky 按"鸟种/星级"分到子文件夹，并写好了 XMP
  - 需要写 XMP、移动文件或运行 SuperPicky 的测试，必须先复制一份
- **raw.pixls.us 样片（CC0）**：`samples/raw-pixls/`，共 498 MB，已加入 gitignore。包括 Z8 / Z9（Lossless、HE、HE★）、佳能 R5、索尼 A1、富士 X-H2S、OM-1、OM-1 II（含 .ori）、OM-3、E-M1X。

### 实测结论（详见 Design.md 4.4.1）
- Z8 / Z9 所有压缩方式（包括 HE 和 HE★）都内嵌 **8256×5504 全尺寸 JPEG**，浏览和 100% 查看都不用解 RAW。
- 富士（4416 px）和奥巴（3200 px）的内嵌图不是全尺寸，**100% 查看必须用 LibRaw 解码**。
- 速度：720 张 NEF 全流程 0.70 秒，全库 4101 个文件 3.8 秒；单张读出全尺寸预览约 0.3 ms，800px 缩略图约 9 ms。
- Lightroom 生成的 `-Fill.dng` 没有内嵌预览，需要靠系统解码器兜底。

---

## 已做出的决定（相对 Design.md 的调整）

1. **核心逻辑放在独立 crate 里**（`crates/*`），Tauri 应用只是依赖它，这样核心逻辑可以脱离 App 单独测试和测速。
2. **缩略图从中等预览（约 1620 px）生成**，不从全尺寸图生成。网格缩略图用 **800 px**（Retina），每张约 50 KB。
3. **单张视图解码到屏幕尺寸**，因为全尺寸 8K 解码要约 73 ms。只有放大到 100% 时才用全尺寸。
4. **"内嵌图先显示、LibRaw 后台解码后淡入替换"要在 M1 实现**，不能拖到 M4，因为富士和奥巴用户离不开它。
5. **奥巴的 `.orf` 和 `.ori` 伴随文件在网格里合并为一项**（类似 RAW+JPEG 配对）。
6. 奥巴 MakerNote 里那张 160×120 的小缩略图不去读取，没有用处。
7. **界面与多语言**（详见 Design.md §2.3）：首发支持简体、繁体、英文；外观借鉴 RapidRAW，可直接复用其代码（注明来源），布局和快捷键沿用 Lightroom 习惯。M1 第 0 步先搭主题参数、布局骨架和 i18n 框架，再做功能。
8. **开源**：AGPL-3.0-or-later，GitHub 公开仓库 `jamesphotography/birdsville`。git 作者用 GitHub noreply 邮箱（已写入本仓库的 git config）。
9. 缩略图解码前检查 JPEG 头尺寸（防止恶意文件把内存撑爆）：baseline 上限 2 亿像素；渐进式和非交错式（第一段扫描分量少于图像分量，libjpeg 同样整图缓冲，判断见 `jpeg::buffers_whole_image`）上限 5000 万像素，并要求每 512 像素至少 1 字节数据、扫描次数 ≤ 100，且全局一次只解一张；缩放后的 RGB 缓冲区 ≤ 64 MB。

---

## 下一步：M0 第 3 步 · 压力测试收尾

第 2 步已经用 1.4 万个文件测过滚动，剩下的是第 2 步没覆盖到的情况：
1. **冷缓存 / 慢存储**：从 CFexpress 卡或 USB 读卡器打开（或请用户执行 `sudo purge` 清系统缓存后再测），看首屏时间和取消机制是否真起作用。
2. **混合格式**：把 raw.pixls 样片（CR3/ARW/RAF/ORF/DNG）和 NEF 混在一个**副本**文件夹里测；确认 `-Fill.dng` 显示 "no preview"。
3. **竖拍**：找一张 orientation≠1 的 RAW（可让用户拍一张，或从 raw.pixls 下载），验证 `orient()`。
4. **纯 JPG 的 EXIF 方向还没读**（`Format::Jpeg` 的 `orientation` 总是 None），竖拍 JPG 会横着显示。可在 `lib.rs` 里解析 APP1 Exif 复用 tiff walker。
5. 用户亲手用触控板快速滑动体验（自动测试是主线程设置 scrollTop，比真实滚动更保守）；检查 120 Hz。
6. **M1 第 0 步：UI 基础 + Lightroom 式布局**——已完成，见下方"Lightroom 式布局"。——接入 Tailwind v4 和设计参数（CSS 变量），搭 Lightroom 式布局骨架（工具栏、网格、胶片条、侧栏），接入 react-i18next（zh-CN / zh-TW / en），HUD 改成开发者模式开关。先做 2–3 版界面草图给用户挑。
7. 然后做 M1 功能：~~XMP 读写~~（已完成，待用户在 Lightroom/DxO 里验证）、单张视图（`preview://`，E 键）、磁盘缓存 + SQLite、CR3/RAF 的 EXIF、收藏夹和存储卡区块。

## 待定问题

- 正式产品名称（目前暂定 Birdsville）。
- HE RAW 在 Windows 上的解码方案。由于内嵌全尺寸 JPEG 足够用，优先级已降低。
- 插件结果是只写 XMP，还是同时维护一个共享 SQLite。
- 首发是否包含 Linux。
- 用户实际的存储卡读取速度（M2 导卡阶段用 CFexpress 卡实测）。
