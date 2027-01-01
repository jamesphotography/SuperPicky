# SuperPicky 5 工作计划：去掉 PyTorch + 结果浏览交给 Birdsville

日期：2026-12-12　状态：方向已定，细节待拍板（见第 6 节）

SuperPicky 5 最重要的两件事：

1. **去掉 PyTorch**：模型推理改用 ONNX Runtime，把安装包做小，Windows 由 3 个包合成 1 个。
2. **放弃 SuperPicky 自带的结果浏览器**：选片结果改由 Birdsville 显示；一个安装包，装出两个 app。

不做的事：用 Rust 整体重写 SuperPicky。理由见第 2 节。

---

## 1. 背景：要解决的两个问题

### 1.1 安装包太大，Windows 要出三个包

RC11（2026-12-09）的实际大小：

| 包 | 大小 |
|---|---|
| Windows CUDA（`FullCUDA_Win64`） | 2,033,389,522 B（约 1.9 GB） |
| Windows CPU（`Full_Win64`） | 769,547,608 B |
| Mac arm64 DMG | 775,099,559 B |
| （对照）Birdsville 0.2.0 DMG | 14.8 MB |

CUDA 另有 cu118 / cu130 两套依赖，CUDA 13 包曾超过 GitHub 2 GiB 上限。大头是 PyTorch 运行库和 CUDA 库。

### 1.2 结果浏览器慢、占内存

基线（2026-11-17，3000 张）：切换筛选 0.65–2.1 s，内存 1.29 GB 且随照片数线性增长。根因是每张照片一个 QWidget 卡片。

Birdsville 已经能做到：1.4 万项文件夹网格出现不到 200 ms、滚动 60 帧（虚拟化网格），并且已接入 SuperPicky：

- `src-tauri/src/superpicky.rs`：以只读方式读 `.superpicky/report.db`，网格里有 SuperPicky 的筛选、排序、角标和详情卡片；
- `src-tauri/src/superpicky_run.rs`：调用 SuperPicky CLI（`--cli process --jsonl`），支持读进度、取消、续跑、`reset`（SuperPicky 侧见提交 3fc30639）。

两个项目都是 AGPL-3.0，可以互相复用代码。

---

## 2. 为什么不用 Rust 重写

- **处理速度不会变**：瓶颈在模型推理（Mac 上 YOLO 约 153 ms/张，PR#174 实测并行解码不提速）。Rust 调用的是同样的推理内核，Python 解释器的开销只占很小一部分。
- **工作量太大**：业务代码约 10.8 万行（界面 3.9 万），测试约 1800 个。界面要换框架（CXX-Qt 不提供 QWidgets 的 Rust 绑定）。
- **元数据写入没有可靠的替代**：ExifTool 的 RAW 写本体能力（#165/#172）在 Rust 里找不到同级替代，最后还是得调用 ExifTool。
- **收益主要来自换推理库**：包体积、启动速度这些收益来自"不用 PyTorch"，在 Python 里就能拿到；浏览器的问题由 Birdsville 解决。

---

## 3. 线 1：去掉 PyTorch，改用 ONNX Runtime

### 3.1 目标

| 平台 | 推理后端 | 包 |
|---|---|---|
| Mac arm64 | `onnxruntime`（官方 Mac 安装包自带 CoreML，约 18 MB） | 1 个 |
| Windows | `onnxruntime-directml`（DirectX 12，NVIDIA/AMD/Intel 显卡通用，不带 CUDA），用不了时回退 CPU | **1 个**（取代 CPU + CUDA 两套） |

估计包体积：模型权重是下限，约 600 MB（YOLO 53、关键点 94、飞行 41、TOPIQ 半精度版 140、BirdTrace 212、降噪 68，单位 MB）。权重改存半精度可以再小 200 多 MB。**这些都要实测。**

DirectML 的风险：微软已经把它标为"旧方案"，新功能转到了 Windows ML，但没有停用日期。Windows ML 要 Win11 24H2 以上才能用各厂商的加速，覆盖不了现有用户。以后再评估要不要换。

### 3.2 要迁移的模型

| 模型 | 文件 | 代码 | 备注 |
|---|---|---|---|
| YOLO11l-seg | `yolo11l-seg.pt` | `ai_model.py` | **工作量最大**：`ultralytics` 就算加载 `.onnx` 也要 import torch，前处理（letterbox）和后处理（NMS、掩膜）要自己用 numpy 写 |
| 关键点 | `cub200_keypoint_resnet50_slim.pth` | `core/keypoint_detector.py` | |
| 飞行 | `superFlier_efficientnet.pth` | `core/flight_detector.py` | 已有 `detect_batch` |
| TOPIQ 美学 | `cfanet_iaa_ava_res50_fp16.pth` | `topiq_model.py` | |
| BirdTrace 识鸟 | `birdtrace_fastvit_ma36_10k.safetensors` | `birdid/birdtrace_classifier.py` | timm FastViT；导出前可能要先做结构重参数化，导出时验证 |
| 降噪/调色 | `scunet_color_real.pth`、`svdlut.pth` | ~~`core/enhance/`~~ | 2026-12-16 用户拍板放弃，代码已从 sp5 删除，不迁 ONNX |

其他用到 torch 的地方要一起清理（2026-12-12 grep 结果）：`birdid/bird_identifier.py`、`core/photo_processor.py`、`core/runtime_bootstrap.py`、`core/initialization_manager.py`（CUDA 初始化下载流程）、`tools/memory_monitor.py`、`tools/system_logger.py`、`config.py`（延迟加载 torch，负责设备选择和 MPS/CUDA 判断）、`core/memory_budget.py`（按 mps/cuda/cpu 设备类型选解码线程数）、`iqa_scorer.py`，以及界面里的 `ui/main_window.py`、`ui/crop_studio.py`、`ui/birdname_search_widget.py`，还有打包 spec。训练脚本（`tools/train/`）和 `scripts*/` 不进安装包，可以继续用 torch。

### 3.3 验证方法（每换一个模型都要做）

- 处理流水线本身完全确定（同样输入两次跑逐位一致），所以一次对照就能干净地看出差异。
- 新旧版本各跑同一个测试目录（`--no-organize --no-cleanup`），**逐张比对 report.db**（`has_bird`、`confidence`、`rating`、鸟种、各项分数），不能只看星级汇总——两张照片的星级对调会在汇总里互相抵消。
- 放行标准要先定，比如：星级漂移的照片 ≤ 1%，没有跳 2 星以上的。之前 FP16 实验让约 10% 的照片评星漂移，所以 CoreML / DirectML 都要强制 FP32 计算，并分别实测。
- 速度：用 `SUPERPICKY_PERF_LOG=1` 看分段计时，新旧版本交替跑，热缓存对热缓存。
- Windows 至少要测：NVIDIA、AMD 或 Intel 核显、只有 CPU，三种机器。

### 3.4 步骤

1. **原型**：先迁 YOLO 和 BirdTrace，Mac + Windows DirectML 各做一次完整比对，看漂移和速度能不能接受。**这一步不过，就不往下走。**
2. 迁移其余模型，加一个"推理后端"抽象层（ORT 会话的创建、选择加速后端、加速后端失败时回退 CPU 并在日志里写明是哪个模型）。
3. 移除 torch / torchvision / timm / ultralytics 依赖，改打包 spec，删掉 CUDA 初始化下载流程，Windows 发布流程改为只出 1 个包。
4. 打包后做冒烟测试（GUI + `--cli`），发 RC 给 Windows 用户实测。

---

## 4. 线 2：Birdsville 当结果浏览器

### 4.1 已定的做法

- **一个安装包，装两个 app**：Mac 上 `SuperPicky.app` 和 `Birdsville.app` 都装进 `/Applications`；Windows 用同一个 Inno Setup 安装程序装两个 exe。
- **不合成一个 app**：两边技术栈不同，硬合并就要重写界面；Birdsville 本身只有约 15 MB，分开装几乎不占地方。
- **两边版本号各自独立**：SuperPicky 发布时打包一个指定版本的 Birdsville；Birdsville 也继续单独发布。
- **数据写入只走 SuperPicky 一家**：report.db 只由 SuperPicky 写；Birdsville 改星级、改鸟种这类操作，调用 SuperPicky CLI 完成，不自己写数据库。

### 4.2 要做的事

**Birdsville 侧**

1. 支持启动时打开指定文件夹：命令行参数、Mac 的 `open -a Birdsville <目录>`，加单实例（已开着时把目录交给现有窗口）。现在只有开发用的环境变量 `BV_OPEN`（`src-tauri/src/lib.rs:362`）。
2. 改星级、改鸟种等操作改为调用 SuperPicky CLI 的写回命令，完成后刷新界面。
3. Windows 版完整跑一轮实测（README 说 Windows 测得少）。

**SuperPicky 侧**

1. 处理完成后的"查看结果"改为启动 Birdsville 并打开该目录；找不到 Birdsville 时要明确提示。
2. **CLI 写回命令**：复用浏览器现有逻辑（`core/rating_mover.py`、`tools/report_db.py`、`core/folder_layout.py`），保证 report.db、XMP/EXIF、目录位置三者一致：
   - `set-rating`（连拍组整组随最高星级换目录，#173）
   - `set-species`（改鸟种并搬目录，#171；低星照片不搬，`_FOLDERED_MIN_RATING`）
   - `reidentify`（多选重新识别，#163，要用识鸟模型）
   - `merge-species`（把整个鸟种改为另一种）
   - 命令支持 `--jsonl` 输出结果，用法和 `process` 一致
3. 安装包和 CI 带上 Birdsville（Mac 签名公证、Windows 安装程序）。

### 4.3 功能对齐清单（删除旧浏览器前必须逐项定）

2026-12-17 更新：「现状」是核对代码后的事实；「建议」是 Claude 的建议，**每一项仍待拍板**。

| SuperPicky 浏览器功能 | 现状（2026-12-17） | 建议（待拍板） |
|---|---|---|
| 改星级（含连拍组换目录） | **已在 Birdsville 重做**：改星经 `set-rating` 写回 report.db、题注、星级目录，连拍组整组搬（#173）；不碰旗标。未在真窗口实测 | 重做（已做），实测后定稿 |
| 改鸟种、多选重新识别 | **改鸟种已在 Birdsville 重做**（搜鸟种参考库 / 重新识别当前张取候选，作用于选中项，`set-species`）。#163 的「多选逐张识别、每张各自结果、同连拍组选不同鸟种时拦截」**没做** | 改鸟种：重做（已做）。逐张识别：先不做，看用户是否真的需要再说；旧浏览器在阶段 C 前一直保留，这期间用户仍能用 |
| 把整个鸟种改为另一种、连拍统一鸟种 | 整种合并**已做**（改鸟种对话框的勾选项，`merge-species`）。连拍统一鸟种是**选片流程**里的规则（#162），改鸟种时 SuperPicky 本来就整组改，不需要浏览器入口 | 不需要再做 |
| 删除照片、鸟种保底 | Birdsville 有回收站 / 永久删除，但**不删 report.db 里的记录**（旧浏览器会删），报告和 eBird 导出会继续把已删照片算进去。「鸟种保底」是选片时的评星规则（`core/rating_quota.apply_species_floor`），与浏览器无关 | 删除：补一个写回命令（如 `forget`：删掉文件已不存在的记录），Birdsville 删除后调用。保底：不涉及 |
| Crop Studio 裁剪导出（降噪/调色已于 12-16 删除） | Birdsville 有「快速导出」（缩放、去 GPS、水印）和「发送到编辑器」，没有裁剪 | 不在 Birdsville 重做；裁剪交给 Lightroom / Photoshop（发送到编辑器）。如有用户强烈反馈再议 |
| 报告导出、分享 HTML、eBird 导出（命令行已有 `report`、`export-ebird`） | Birdsville 有鸟类统计页，没有导出 HTML 报告 / eBird 清单 | 改为 SuperPicky 主窗口的入口（菜单「导出报告 / eBird 清单」，直接复用 `core/report_export` 与现有导出逻辑，不依赖浏览器） |
| 文件名搜索、文件名/光圈信息行（#166） | Birdsville 的元数据筛选可搜「文件名、鸟种、关键词、机身、镜头」，信息面板显示光圈等 EXIF | 已有，不需要再做（请 Al 试用后确认） |
| 实验室入口（报告、eBird） | 跟随上一项 | 随报告 / eBird 入口移到主窗口，仍按 `lab_*` 开关隐藏 |

### 4.4 分阶段上线

1. **阶段 A（5.0 第一个 RC）**：一个安装包装两个 app；SuperPicky 增加"在 Birdsville 中查看"入口，**旧浏览器保留**。
2. **阶段 B**：写回命令做完、功能对齐后，"查看结果"默认打开 Birdsville；旧浏览器放进实验室或做成隐藏开关。
3. **阶段 C**：观察一两个 RC 没问题后，删除 `ui/results_browser_window.py`、`ui/thumbnail_grid.py`、`ui/fullscreen_viewer.py`、`ui/filter_panel.py`、`ui/detail_panel.py` 等，以及只有它们用到的缓存代码和测试。

删除时要注意（参考 CLAUDE.md「下架 UI 入口时必须同时处理已有配置」）：浏览器相关的 `advanced_config` 字段、`lab_*` 开关、Lightroom 插件和识鸟面板对浏览器的调用，都要一起检查。

---

## 5. 两条线的关系与顺序

两条线互不依赖，可以同时做：

- 线 1 的原型（YOLO + BirdTrace 比对）风险最高，最先做，结果决定 5.0 是否去掉 PyTorch。
- 线 2 的阶段 A 工作量小、用户马上能感受到，可以先发。
- 最终 5.0 正式版：Windows 1 个包，内含 SuperPicky（ONNX）+ Birdsville；Mac 1 个 DMG/PKG，装两个 app。

---

## 6. 待拍板

1. 功能对齐清单（4.3）每一项的去留。
2. ONNX 迁移的放行标准（允许多少照片星级漂移）。
3. ~~降噪/调色（`core/enhance/`）是迁到 ONNX，还是随 Crop Studio 的去留一起定。~~ 已定（2026-12-16）：放弃，sp5 已删除。
4. 只想用 SuperPicky、不想要 Birdsville 的用户怎么办：允许安装时不勾选吗？
5. Birdsville 的自动更新（Tauri updater）和 SuperPicky"不做在线更新"的策略怎么统一。
