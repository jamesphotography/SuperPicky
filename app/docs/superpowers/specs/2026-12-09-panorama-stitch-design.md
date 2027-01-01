# 全景接片插件（设计，2026-12-09）

## 目的

用户的精修工具是 DxO PhotoLab，而 DxO 没有接片功能，每次接全景都要绕道别的软件，很难受。
在 Birdsville 里选好几张原片，一键接成 16-bit 全景，存到原片旁边，再拿进 DxO 修。

PhotoPicky（同一作者的 Swift/macOS 项目，`../PhotoPicky`）已经做过一套基于 Hugin 的接片，效果经过实拍验证。
Birdsville **照搬它的做法和参数**，但**不依赖 PhotoPicky**：直接调用本机安装的 Hugin 命令行工具，
作为外挂插件接入（与 SuperPicky CLI、Q-ReAlign 美学打分同一模式）。

## 目标 / 非目标 / 反目标

**目标（第一版 = 用户选定的「A 主线」）**
- 网格多选 → 「接片…」弹窗 → 选场景预设与投影 → **快速预览**确认构图 → **正式接片**出 16-bit 全分辨率文件。
- 5 个场景预设、投影方式（含自动识别横/竖/多行/360°）、多行矩阵匹配、DJI 云台姿态预对齐与修正、
  全分辨率星点匹配、忽略移动云朵、曝光与渐晕均衡、自动拉直、裁黑边（自动最大内接框，可关）。
- 输出分辨率三档：快速 4K / 高清 8K（默认）/ 原始尺寸；输出格式：16-bit Linear DNG（默认）/ 16-bit TIFF。
- 输出存到参考帧所在文件夹：`<参考帧文件名>-Pano.dng`，**绝不覆盖**，重名加 `-2`、`-3`。
- 后台运行，有分阶段进度，可取消；完成后刷新网格，新文件出现并被选中。

**非目标（第一版不做，以后再说）**
- 「B 档」360° 玩法：球面拖拽取景、小行星、天空隧道、360° 水平平移接缝。
  （识别为 360° 的素材照样能接，输出标准 2:1 等距柱状全景，只是没有交互取景。）
- AI 补黑边（LaMa / FLUX）。
- 手动拖拽裁切框、旋转取景——DxO 里裁切/拉直即可。【Claude 的决定】
- PhotoPicky 的 Metal GPU 融合器 `FastPanoramaBlender`；第一版只用 Hugin `enblend` 融合（慢一些但零额外代码）。
- Windows 版：工具链探测与流程写成跨平台，但 RAW 16-bit 解码第一版只做 macOS（见下），Windows 上该功能先隐藏。
- 打包 Hugin：不随 Birdsville 分发（Hugin 是 GPL），由用户自行安装。

**反目标（即使跑通也算失败）**
- 改动、移动、覆盖任何原片或 sidecar。
- 接片过程把 UI 卡住，或吃满内存导致系统卡死。
- 输出的 DNG 在 DxO 里打不开、或亮度被二次提亮（PhotoPicky 踩过的坑：16-bit 解码必须关掉 boost）。

## 约束

- **原片只读规则的例外**：本功能允许在原片文件夹**新建** `*-Pano.*` 文件，不得修改/覆盖已有文件。
  同时更新 `CLAUDE.md` 的 Rules 一节写明这条例外。
- 图像到 WebView 只走自定义协议，不走 base64 IPC（项目规则）。
- 解析不可信文件（pto、nona 输出的 TIFF）不得 panic，循环/分配要有上限（项目规则）。
- 原片常在 SMB NAS（`/Volumes/Lightroom`），随机读很慢：正式接片前先**顺序拷贝原片到本地临时目录**（PhotoPicky 的做法）。
- 临时工作目录在系统临时目录下，结束/取消/失败都要清理。

## 方案（已选）

| 决定 | 选项 | 用户选择 |
|---|---|---|
| 全分辨率 RAW 解码 | **A：macOS 用苹果 `CIRAWFilter` 16-bit 解码**（色彩与 PhotoPicky 一致，Windows 以后回退 `rawler`）；B：全平台 `rawler`（简单但色彩差） | **A** |
| 输出位置 | **A：原片旁 `*-Pano.dng`，不覆盖**；B：每次弹窗选位置 | **A** |
| 第一版范围 | **A 主线**；B 加 360° 玩法；C 再加 AI 补黑边 | **A**（B 以后考虑） |

## 流程（照搬 PhotoPicky `Sources/PhotoPicky/Preview/PanoramaStitcher.swift` 的 `stitch()`）

参数、阈值、重试逻辑以 PhotoPicky 源码为准，下面是骨架与行号指引：

1. **准备输入**
   - 预览：用 `bv-preview` 抽内嵌 JPEG，按方向转正（含 XMP 旋转），长边 ≤ 1600px（≥16 张时 512px），写成 JPEG 交给 Hugin。不解 RAW。
   - 正式：NAS/外置卷上的原片先顺序拷到临时目录；4 路并发 `CIRAWFilter` 16-bit 解码（`boostAmount = 0`），
     按分辨率档限制长边（`effectiveMaxSide`，约 310–330 行），写 16-bit TIFF；
     另生成正常提亮的小代理图（512/800px，星空 1200px）专供 `cpfind` 匹配（约 355–440 行、`writeIntermediateTIFF` 1293 行起）。
2. **`pto_gen -f <hfov>`**：hfov 由 35mm 等效焦距估算（`read35mmEquivHFOV` / `estimatedHFOV`）。
3. **DJI 云台**：≥80% 帧带 Yaw/Pitch/Roll 时写入 pto 并用 `--prealigned`（`injectGimbalAngles`、`readDJIGimbalAngles`）。
4. **`cpfind`**：`--prealigned` 或 `--multirow`，可选 `--fullscale`、`--celeste`；`--celeste` 后 0 控制点则去掉重跑。
5. **`cpclean`**。
6. **`autooptimiser -a -s`**，满足条件加 `-m`（预览或 ≥16 张不加）；不要 `-l`。预对齐时修正失联帧（`restoreDisconnectedGimbalFrames` / `restoreUnreliableGimbalFrames`）。
7. **识别布局 + 选投影**（`detectLayout`，约 540–555 行的映射规则）。
8. **代理图 → 全图**：用代理匹配时把 pto 切回全分辨率尺寸（`upgradePTOFromProxies`）。
9. **`pano_modify`**：普通投影 `--center --fov=AUTO --canvas=AUTO`（竖向不加 `--straighten`）；360° 系统一 `--projection=2 --fov=360x180 --canvas=W×W/2`。
   画布超档位上限时等比缩小（`clampCanvasIfExploded`；DNG 上限 16000px，TIFF 24000px，预览 3200px）。
10. **`nona -m TIFF_m -z NONE`**：按帧 `-i` 并发，最多 `min(核数/2, 6)` 路；整帧落在画面外的报错跳过（`isFrameOutsideOutput`）。
11. **`enblend --compression=none`**：360° 加 `-w`；预览、≥8 张、>40MP 或 4K 档加 `--primary-seam-generator=nearest-feature-transform --no-optimize`。
12. **裁黑边**：按 alpha 计算最大无黑角内接矩形（`computeSuggestedInscribedCrop`），开启时纯像素裁切。
13. **写出**：DNG 走移植的 `LinearDNGWriter`（PhotoPicky `Preview/LinearDNGWriter.swift`，532 行）；TIFF 直接写 16-bit 未压缩。
    带上参考帧（中间那张）的 EXIF/GPS，`ImageDescription` 记录张数、布局、投影、耗时。
    先写到临时文件，再按「不覆盖」规则改名移入目标文件夹。

工具调用：子进程 stdout 丢弃、stderr 写临时文件（防止管道写满卡死，PhotoPicky `ToolProcess.swift`），可随时取消（杀子进程）。

## Birdsville 侧结构（【Claude 的决定】，builder 可调整）

**后端**
- `src-tauri/src/pano/`（新模块）
  - `toolchain.rs`：探测 Hugin，顺序：用户在设置里指定的目录 → `/opt/homebrew/bin` → `/usr/local/bin` → `/Applications/Hugin/Hugin.app/Contents/MacOS` → `/Applications/Hugin/tools_mac`；
    必需工具 `pto_gen cpfind cpclean autooptimiser pano_modify nona enblend`；`celeste.model` 可选（找不到则「忽略移动云朵」置灰）。
  - `pto.rs`：pto 文本读写（注入云台角度、读画布、改尺寸、读各帧 y/p/r）；按不可信输入处理。
  - `pipeline.rs`：上面 1–13 步，纯函数式步骤 + 进度回调 + 取消标志，可脱离 Tauri 单测。
  - `rawdecode_mac.rs`：`CIRAWFilter` 16-bit 解码。用 `objc2` 系列绑定（`objc2-core-image` 等，项目依赖树里已有 `objc2`），不另起 Swift 辅助程序，CI 不需要 Swift 工具链。
  - `dng.rs`：Linear DNG 写出（移植 `LinearDNGWriter`）。
- `lib.rs` 命令：`pano_probe`（工具链状态）、`pano_run(paths, options, preview: bool)`、`pano_cancel`；
  进度事件 `pano-progress`（阶段名 + 0–1），与 `aesthetics-progress` 同一模式（参考 `aesthetics_run.rs` 的 Runner + cancel）。
  同一时间只允许一个接片任务。
- 预览结果通过新的 `pano://localhost/<run-id>` 协议给前端（内存里保留最近一次预览 JPEG），不走 IPC。

**前端**
- 入口：网格多选（≥2 张，且都不是视频）后，右键菜单与工具栏出现「接片…」。
- `PanoramaDialog.tsx`，布局参照 PhotoPicky `Views/PanoramaStitchSheet.swift`：
  - 左：预览区（未预览时显示所选几张的缩略图条；预览后显示结果，叠加建议裁切框）。
  - 右：场景预设（5 个，切换即套默认选项）→ 投影 → 拼接选项开关 → 导出设置（分辨率、格式、「存到原片旁 *-Pano.dng」说明）。
  - 底：「快速预览」「接片并保存」「取消」；进度条显示当前阶段文字。
  - 工具链缺失时显示安装提示（`brew install hugin` 或下载 Hugin.app）与「重新检测」按钮。
- 完成后：`load(root, rec, { refresh: true })` 刷新，选中新文件；失败显示可复制的 `ErrorBanner`。
- 文案三语（简/繁/英）；`ShortcutBar` 不加快捷键。

## 细节决定（【Claude 的决定】）
- 输入顺序：按文件名排序；参考帧 = 排序后中间那张，输出文件名与存放文件夹都取它（递归视图里跨文件夹多选也一样）。
- 方向：预览与正式都按「XMP 旋转优先，其次相机方向」转正后再交给 Hugin（竖拍接片常见）。
- 非 RAW 输入（JPEG/TIFF）：正式接片直接解码成 16-bit TIFF（8-bit 数据放大），不报错。
- 不强制先预览：可直接「接片并保存」。预览与正式使用同一套选项。
- 张数不设上限；≥16 张时沿用 PhotoPicky 的提速分支（预览 512px、跳过 `-m`）。
- 弹窗为模态，期间暂停全局快捷键（同导卡弹窗）；关闭弹窗即取消正在跑的任务。
- 各预设的默认开关（含「忽略移动云朵」：风光开、星空关）照搬 PhotoPicky `ScenePreset.defaultOptions()`。

## 留给 builder 的
- `objc2-core-image` 是否完整暴露 `CIRAWFilter`（macOS 12+ API）；不行就用 `objc2` 手写消息发送。
- 16-bit 图像在 Rust 侧的表示与 TIFF 读写库选择（`tiff` crate 足够）；内存上限：16000×8000 RGBA16 ≈ 1 GB，必要时裁切/写出按条带处理。
- 预览图长边、代理图尺寸等数值可按实测微调。
- 测试：`pto.rs` 与布局识别、裁切框计算、不覆盖命名写单测；Hugin 全流程用 `samples/` 下的**副本**做一个可跳过的集成测试。
