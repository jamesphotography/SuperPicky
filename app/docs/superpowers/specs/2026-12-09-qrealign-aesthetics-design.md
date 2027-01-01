# Q-ReAlign 美学与画质打分接入（设计，2026-12-09）

## 目的

Birdsville 现有的 SuperPicky 接入针对拍鸟场景（鸟类检测、飞版、眼部对焦）。对于风光与航拍场景，用户需要一个面向整图的美学与画质评判插件，帮助从外拍或长曝光序列中快速拉出视觉表现最好的候选片。

本地通过 oMLX 运行的 `Q-ReAlign-Pro-9B-bf16`（基于 Qwen3.5-VL 的 Q-Align 体系模型）已通过实测：与官方 `transformers` 推理排序 100% 一致（最大绝对分差 `0.0142`），稳态单张双项打分约 `2.25–2.34 s`，并在海景样片中能有效区分试机图、慢门成片与精修成品。本设计说明如何将它原生接入 Birdsville。

## 目标 / 非目标

- **目标**：
  - 纯 Rust 后端实现（不引入 Python sidecar 或 PyInstaller 外壳），复用 `bv-preview`、`rusqlite` 与 `xxhash-rust`。
  - **纯手动触发**（工具栏按钮与目录右键菜单），绝不自动后台扫描或抢占内存。
  - **严格内存互斥与自动卸载**：触发打分时按需向 oMLX 加载 `Q-ReAlign-Pro-9B-bf16`，若已有其他常驻模型（如 `Qwen4-35B-A3B-oQ4e-mtp`）先提示/卸载；打分完成、取消或失败后**自动卸载**，立即释放约 19 GB 内存。
  - **只写目录级数据库，不重跑**：结果写入 `<folder>/.birdsville/aesthetics.db`，默认增量跳过已评分文件（按文件内容指纹匹配，目录内改名不重跑），文件夹树显示「美学打分完毕」记号。
  - **Grid / Info / 排序 / 筛选集成**：界面统一以 **`0–100`** 展示美感分（IAA）与画质分（IQA），支持按美感/画质排序和美感阈值筛选。
- **非目标**（第一版不做）：
  - 不修改原图，也不写入 XMP sidecar 星标/色标。
  - 不做自动标签/描述生成（留待后续结合 Qwen4 单独扩展）。
  - 不做跨平台内置推理打包（第一版依赖本机 macOS 上的 oMLX HTTP 服务；Rust HTTP 客户端层保留对任何 OpenAI 兼容端点抽象）。
  - 不做包围曝光/全景自动分组聚合。

## 核心决策（已确认）

| 项目 | 决策 | 说明 |
|---|---|---|
| 分值存储与显示 | 库内存 `[0.0, 1.0]` 及 5 档概率；UI 显示 **`0–100`** | Grid 格子显示整数（`Math.round(score * 100)`，如 `83`），InfoPanel 显示 1 位小数（如 `82.8`） |
| 内存控制 | **按需加载，结束后自动卸载** | 任务结束（`done` / `cancelled` / `error`）由后端自动调用 oMLX `unload`，要打分再呼入 |
| 持久化范围 | **第一版只写数据库** | 写入 `<folder>/.birdsville/aesthetics.db`，不碰照片及 `.xmp` |
| 触发方式 | **手动触发** | 工具栏按钮与文件夹右键菜单触发，支持断点续跑与可选强制全量重跑 |
| 模型与后端 | `Q-ReAlign-Pro-9B-bf16` @ oMLX（`http://127.0.0.1:18432`） | Rust 侧新增同步 HTTP 依赖 `ureq`（配合 `spawn_blocking` runner，无需引入 Tokio 全套 HTTP 栈） |

## 数据存储与防重跑（`.birdsville/aesthetics.db`）

### 1. 存放位置
仿照 SuperPicky 的 `.superpicky/report.db`，每个评分目录保存一份独立的 `<dir>/.birdsville/aesthetics.db`：
- 跟随外接硬盘/移动存储移动（如 `/Volumes/990PRO4TB/...`），换机不丢失；
- 目录树扫描（[folders.rs](file:///Users/jameszhenyu/Documents/JamesAPPS/Birdsville/src-tauri/src/folders.rs)）只需 `O(1)` 检查 `.birdsville/aesthetics.db` 是否存在，即可点亮记号；
- 兼容 [scanner.rs](file:///Users/jameszhenyu/Documents/JamesAPPS/Birdsville/src-tauri/src/scanner.rs) 现有的隐藏目录跳过规则（`.birdsville` 以 `.` 开头，不会被扫成图库子目录）。

### 2. 表结构

```sql
CREATE TABLE IF NOT EXISTS scores (
  content_hash TEXT NOT NULL,
  model_id     TEXT NOT NULL,
  prompt_ver   INTEGER NOT NULL,
  filename     TEXT NOT NULL,
  file_size    INTEGER NOT NULL,
  iaa_score    REAL NOT NULL,
  iqa_score    REAL NOT NULL,
  iaa_probs    TEXT NOT NULL, -- JSON 5元素数组: [excellent, good, fair, poor, bad]
  iqa_probs    TEXT NOT NULL, -- JSON 5元素数组: [excellent, good, fair, poor, bad]
  scored_at    INTEGER NOT NULL,
  PRIMARY KEY (content_hash, model_id, prompt_ver)
);

CREATE INDEX IF NOT EXISTS idx_scores_filename ON scores(filename);

CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
```

`meta` 键定义：
- `schema_version`: `"1"`
- `model_id`: 最近一次运行的模型 ID（如 `"Q-ReAlign-Pro-9B-bf16"`）
- `status`: `"done"`（目录内全部非视频图像均已有对应模型记录）或 `"partial"`（中途取消、报错或部分失败）
- `scored_count`: 已完成张数
- `total_count`: 该目录参与评分的图像总张数
- `updated_at`: Unix 秒级时间戳

### 3. 文件指纹与防重跑策略
- **`content_hash` 计算**：使用 `src-tauri/Cargo.toml` 已有的 `xxhash-rust`（`xxh3_64`），对 `(file_size_le_u64 || 文件头 64 KB || 文件尾 64 KB)`（若文件不足 128 KB 则对整文件）计算 64-bit 十六进制摘要。毫秒级完成，避免全量读大 RAW/TIF。
- **增量跳过**：开始前先扫描当前目录非视频照片（同一主文件/RAW+JPG 组只评一次），凡 `(content_hash, model_id, prompt_ver)` 已存在于 `scores` 表中的直接跳过。
  - 若同目录内把 `_Z9L2348.NEF` 改名，只需更新 `filename` 并保留原分数，不重新请求模型。
  - 弹窗提供「强制全部重跑」复选框，勾选后才覆盖已有记录。
- **逐张落盘**：每打完一张立刻写入 SQLite（使用事务或 autocommit），中途点击「取消」或异常中断时，已跑完的结果全部保留，且 `meta.status` 记为 `"partial"`，下次点开仅跑剩余照片。
- **保留原始 5 档概率**：保存 `[p_excellent, p_good, p_fair, p_poor, p_bad]`，将来调整加权映射时可直接从 SQLite 重算，无需重新跑模型。

## 预览图提取策略

复用 `crates/bv-preview`，避免启动外部 `exiftool` 进程：
1. **过滤非图像**：通过 [scanner.rs](file:///Users/jameszhenyu/Documents/JamesAPPS/Birdsville/src-tauri/src/scanner.rs) 的 `is_video_ext` / `is_video_path` 排除视频和附属文件（`.mp4`、`.mov`、`.lrf`、`.srt` 等）。对 RAW+JPG 同名组合（bundle），优先使用主文件内嵌全尺寸预览或同组 JPG（若内嵌预览太小）。
2. **标准 RAW / JPEG 路径**：
   - 调用 `bv_preview::Preview::open(path)` → `smallest_at_least(1024)`（不足则取 `largest()`）；
   - 调用 `bv_preview::make_preview_oriented`（或 `make_thumbnail_oriented`）按 EXIF 旋正并缩放到长边 `MAX_SIDE = 1024`，JPEG 质量 `95`。
3. **小预览回退路径（针对 Lightroom HDR DNG / TIFF 等）**：
   - 实测发现 `_Z9L2350-HDR.dng` 内嵌预览仅 8 KB。当提取出的 JPEG 长边 `< 512px` 或不存在内嵌 JPEG 时：
     - RAW/DNG：回退调用 `bv_preview::decode_raw_to_jpeg` 生成全尺寸后缩至长边 `1024px`；
     - `.tif` / `.tiff`：在 macOS 上可通过 `sips -s format jpeg -s formatOptions 95 -Z 1024`（或 Rust `image` crate 解码后缩至 `1024px`）转出，避免把几百 MB 的 16-bit TIFF 直接传给模型。

### NAS 处理策略
- **不复用 Grid 的 `800px / Q80` 内存缩略图**：Q-ReAlign 的画质分（IQA）对 JPEG 压缩伪影敏感，统一提取 `1024px / Q95` 才能保证 NAS 与本机 SSD 分数一致。
- **双线程流水线隐藏网络延迟**：采用 1 个预取线程（通过 `bv-preview` 仅 `seek` 读取内嵌 JPEG 并缩放到 `1024px / Q95`；指纹也只读头尾各 64 KB）+ 1 个推理线程调用 oMLX。当 oMLX 耗时 ~2.3 s 推理第 N 张时，预取线程已在后台拉好第 N+1 张，NAS 读取耗时（~0.1 s）被完全遮盖。
- **SMB 兼容的 SQLite 日志模式**：建库时统一执行 `PRAGMA journal_mode = DELETE; PRAGMA synchronous = NORMAL;`（不使用会在 SMB 上产生 `-shm/-wal` 锁问题的 WAL 模式）。

## oMLX 通信与模型切换

### 1. 打分协议（已验证）
- **端点**：`POST {omlxBaseUrl}/v1/chat/completions`（默认 `http://127.0.0.1:18432`）。
- **单张双问（顺序请求同一张图片 Base64 Data URL）**：利用 oMLX 的视觉前缀缓存，第二问（美感）平均从 `1.35 s` 降至 `0.99 s`：
  1. **画质（IQA）**：
     - `user`：`[{"type":"image_url","image_url":{"url": data_url}}, {"type":"text","text":"How would you rate the quality of this image?"}]`
     - `assistant`（`"partial": true`）：`"The quality of the image is"`
  2. **美感（IAA）**：
     - `user`：`[{"type":"image_url","image_url":{"url": data_url}}, {"type":"text","text":"How would you rate the aesthetics of this image?"}]`
     - `assistant`（`"partial": true`）：`"The aesthetics of the image is"`
- **请求参数**：
  - `max_tokens: 1`, `temperature: 0`, `logprobs: true`, `top_logprobs: 20`
  - `chat_template_kwargs: { "enable_thinking": false }`
- **分值计算**：
  - 从 `choices[0].logprobs.content[0].top_logprobs` 匹配 `token.trim().to_ascii_lowercase()` 属于 `["excellent", "good", "fair", "poor", "bad"]` 的最高对数概率；
  - 取 `exp(logprob)` 并对 5 档归一化（缺失档记 `0.0`）；
  - 与权重 `[1.0, 0.75, 0.5, 0.25, 0.0]` 点积，得到 `[0.0, 1.0]` 标量分。
- **`prompt_ver`**：固定为 `1`（若将来修改 prompt 或 `MAX_SIDE`，递增版本号即可平滑区分旧结果）。

### 2. 按需加载与自动卸载状态机

```mermaid
flowchart LR
    A["手动点击「美学打分」"] --> B["GET /v1/models/status"]
    B -->|服务不可达或无目标模型| B1["提示检查 oMLX / 模型列表"]
    B -->|已有其他模型在内存| C{"已勾选自动卸载他模型?"}
    C -->|否| C1["弹窗确认: 卸载 Qwen4 等以腾出内存?"]
    C1 -->|确认| D
    C -->|是| D["POST /v1/models/{other}/unload"]
    B -->|内存空闲或目标已加载| E
    D --> E["POST /v1/models/{model_id}/load"]
    E --> F["逐张打分 → 写 SQLite → 推送进度事件"]
    F --> G["finally: POST /v1/models/{model_id}/unload"]
```

- **绝对保证卸载（RAII Guard）**：一旦本次任务触达 `load`（或发现目标模型由本次任务使用），无论正常完成、用户取消、单张/网络报错或提前退出，离开运行函数前都在 `Drop`/收尾阶段调用 `POST /v1/models/{model_id}/unload` 释放内存（仅在 `unload` 失败时向前端发温和警告，不覆盖主状态）。

## 后端模块与 Tauri 命令

### 1. 新增与修改的 Rust 文件
- **`src-tauri/Cargo.toml`**：新增 `ureq = { version = "2", features = ["json"] }`（或 `3`，选用稳定轻量版本）。
- **`src-tauri/src/aesthetics.rs`**：
  - 数据结构：`AestheticsRecord`（`iaa_score`, `iqa_score`, `iaa_probs`, `iqa_probs`, `model_id`, `scored_at`）、`AestheticsFolder`（`db_path`, `status`, `matched`, `records: Vec<Option<AestheticsRecord>>`）、`FolderAestheticsStatus`（`has_db`, `status`, `scored_count`, `total_count`, `model_id`）。
  - 数据库读写：`open_or_init_db`、`read_existing_hashes`、`upsert_score`、`write_meta`。
  - 浏览加载：`load_for_folder(root: &Path, rels: &[String]) -> Option<AestheticsFolder>`，逻辑对齐 [superpicky.rs](file:///Users/jameszhenyu/Documents/JamesAPPS/Birdsville/src-tauri/src/superpicky.rs)，支持：
    - 在当前目录查找 `.birdsville/aesthetics.db`；
    - 向上追溯最多 5 层父目录（从子目录打开时）；
    - 递归浏览父目录时聚合各子目录的 `.birdsville/aesthetics.db`。
    - 优先按文件名匹配，也可后续按 `content_hash` 补充。
- **`src-tauri/src/aesthetics_run.rs`**：
  - `AestheticsRunner`（作为 `Arc<AestheticsRunner>` 注入 Tauri `State`，结构对齐 [superpicky_run.rs](file:///Users/jameszhenyu/Documents/JamesAPPS/Birdsville/src-tauri/src/superpicky_run.rs)）：
    - 单任务互斥（`busy: AtomicBool`）+ 取消标记（`cancel: AtomicBool`）+ 活动目录记录（`active_dir: Mutex<Option<PathBuf>>`），防止打分中途对该目录做移动/删除操作；
    - `probe(cfg, dir)`：检查 oMLX `/v1/models/status`、目标模型是否存在、当前占内存的其他已加载模型列表，以及当前目录增量待评分统计（`pending_count` / `already_scored` / `total_images`）。
    - `run(...)`：执行切换卸载 → 加载 → 预览提取 → 双问打分 → 写库 → 推送事件 → 卸载模型。
- **`src-tauri/src/folders.rs`**：
  - 在 `FolderNode` 新增字段 `aesthetics_status: Option<String>`（`"done"` / `"partial"` / `None`，兼容无库目录）。扫描目录条目时若发现 `.birdsville`，读取 `report.db` 一样顺手检查 `.birdsville/aesthetics.db`（存在则读 `meta.status`，读不到默认为 `"done"` 或 `"partial"`，单次极小只读查询）。
- **`src-tauri/src/lib.rs`**：
  - 注册状态 `Arc<aesthetics_run::AestheticsRunner>` 与 Tauri 命令：
    - `load_aesthetics(root, rels)`
    - `aesthetics_probe(base_url, model_id, dir)`
    - `aesthetics_folder_status(dir)`
    - `aesthetics_start(dir, options, config)`
    - `aesthetics_cancel()`
    - `aesthetics_unload_model(base_url, model_id)`
  - 定义事件 `aesthetics-progress`，负载覆盖：
    - `stage`: `"unloading_other" | "loading_model" | "scoring" | "unloading_model"`
    - `item_done`: `{ rel, record }`（每张跑完即刻更新 Grid 内存中的评分，无需等整文件夹跑完再刷新）
    - `progress`: `{ done, total, eta_seconds, current_file }`
    - `done`: `{ status: "ok" | "cancelled" | "error", scored, skipped, failed, unloaded }`

## 前端 UI 与交互

### 1. 目录树记号（[FolderPanel.tsx](file:///Users/jameszhenyu/Documents/JamesAPPS/Birdsville/src/panels/FolderPanel.tsx)）
- 在 `node.hasSuperpicky`（绿色 `Bird` 图标）旁并列显示美学打分记号：
  - `node.aestheticsStatus === "done"`：显示实心琥珀色/金色 `Sparkles`（`text-amber-400`），悬停提示「已完成美学打分」；
  - `node.aestheticsStatus === "partial"`：显示半透明/虚化 `Sparkles`（`text-amber-400/50`），悬停提示「部分已打分，可继续补跑」。

### 2. Grid 网格单元格（[Grid.tsx](file:///Users/jameszhenyu/Documents/JamesAPPS/Birdsville/src/Grid.tsx)）
- 目前左下角为文件/视频/星标信息，右上角为 SuperPicky 徽章（`picked` / `isFlying` / `focusStatus`）。
- 为不与右上角 SuperPicky 徽章冲突，美学与画质分显示在网格单元格**左上角**（或底部 caption 右侧紧凑胶囊，视图片长宽比清晰度优先选**左上角半透明深色胶囊**）：
  - 格式：`美 83 · 质 95`（等宽数字 `tabular-nums`，`0–100` 四舍五入取整）；
  - 美感分达到高分阈值（如 `≥ 75`）时，「美 83」数字可用琥珀高亮色突出，方便快速扫一眼网格。
  - 若当前图同时有 SuperPicky 徽章，两者分居左上与右上，互不遮挡。

### 3. 右侧信息面板（[InfoPanel.tsx](file:///Users/jameszhenyu/Documents/JamesAPPS/Birdsville/src/panels/InfoPanel.tsx)）
- 在现有信息/SuperPicky 区块旁新增独立的「美学评分（Q-ReAlign）」区块（当存在 `AestheticsRecord` 时显示）：
  - **美感分（IAA）**：`82.8 / 100`
  - **画质分（IQA）**：`94.9 / 100`
  - **5 档概率分布条**：悬停或展开可看 `excellent / good / fair / poor / bad` 占比，以及模型名称（`Q-ReAlign-Pro-9B-bf16`）与评分时间。

### 4. 排序与筛选（[GridPanel.tsx](file:///Users/jameszhenyu/Documents/JamesAPPS/Birdsville/src/panels/GridPanel.tsx) / [App.tsx](file:///Users/jameszhenyu/Documents/JamesAPPS/Birdsville/src/App.tsx) / [sortOrder.ts](file:///Users/jameszhenyu/Documents/JamesAPPS/Birdsville/src/sortOrder.ts)）
- 排序选择器新增：
  - **按美感分（降序）**（未打分排在最后）
  - **按画质分（降序）**（未打分排在最后）
- 筛选栏新增轻量的**美感阈值筛选**（全部 / `≥ 65` / `≥ 70` / `≥ 75` / `≥ 80` / 仅未打分）。

### 5. 手动触发弹窗（新增 `src/AestheticsDialog.tsx`）与设置（[settings.ts](file:///Users/jameszhenyu/Documents/JamesAPPS/Birdsville/src/settings.ts)）
- **触发入口**：
  - 顶部/网格工具栏新增「美学打分」按钮（`Sparkles` 图标，运行中显示进度环）；
  - 文件夹树右键菜单新增「运行美学打分…」。
- **弹窗内容**：
  1. 展示当前目录待评分统计：`待评分 X 张 / 已缓存 Y 张（共 Z 张）`；
  2. **子目录范围**：默认仅跑当前目录（第 1 层）；勾选框「包含子目录」（最多递归 `MAX_DEPTH = 8` 层，跳过 `.` 开头隐藏目录）时显示子目录数、总张数，当待评分张数 `> 200` 时显示预计耗时提醒（如 `300 张 ≈ 12 分钟`）。结果仍**按图像所在目录各自落盘**到每个目录自己的 `.birdsville/aesthetics.db`（已完成子目录立即获得记号，中途取消不影响已完成目录，递归浏览父目录时自动聚合）；
  3. 勾选框：「强制全部重跑（忽略已缓存记录）」（默认不勾）；
  4. 检查 oMLX 状态：
     - 若检测到 `Qwen4` 等其他模型占内存且未开启自动卸载，显示明确提示并勾选确认「先卸载占用模型再加载 Pro」；
     - 显示模型加载进度（「正在卸载 Qwen4… → 正在加载 Q-ReAlign-Pro-9B-bf16… → 打分中 12/32，预计剩余 45s」）；
  4. 「取消」按钮随时中止，并在结束时自动卸载 Pro 释放内存；
  5. 目录正在打分时，复用现有保护机制阻止对该目录的移动/删除。
- **设置项（`src/settings.ts` & 设置面板）**：
  - `omlxBaseUrl`：默认 `"http://127.0.0.1:18432"`
  - `aestheticsModelId`：默认 `"Q-ReAlign-Pro-9B-bf16"`
  - `aestheticsAutoUnloadOther`：布尔值，默认 `false`（首次弹窗勾选"以后自动卸载"后变为 `true`）
  - 手动兜底按钮：「立即卸载当前模型」（若上次异常中断没卸掉时可一键清内存）。

## 实现分期与验证

### Phase 1：数据库层与目录记号
- 实现 `src-tauri/src/aesthetics.rs`（SQLite 初始化、`xxh3` 指纹、读写/聚合查询）与 `folders.rs` 中的 `aesthetics_status` 检查，并在 `lib.rs` 暴露 `load_aesthetics` 与 `aesthetics_folder_status`。
- **验证**：`cargo test` 单元测试覆盖同目录改名保留分数、增量跳过、`partial`/`done` 状态转换、父/子目录跨层读取。

### Phase 2：oMLX 客户端与手动运行器
- 引入 `ureq`，实现 `src-tauri/src/aesthetics_run.rs`（probe、互斥卸载、加载、`bv-preview` 提取与 DNG/TIF 回退、双问 logprobs 解析、逐张落盘与进度事件、`Drop` 自动卸载）。
- **验证**：在 Rust 测试中用本地 mock HTTP server（`std::net::TcpListener`）断言完整调用顺序：`GET /models/status` → `POST /unload`（他模型）→ `POST /load` → 2×`POST /chat/completions` → `POST /unload`（包括取消路径与错误路径也会触发最后的 `unload`）。

### Phase 3：前端 UI、排序筛选与端到端联调
- 新增 `src/api.ts` 绑定、`src/AestheticsDialog.tsx`、修改 `FolderPanel.tsx` / `Grid.tsx` / `GridPanel.tsx` / `InfoPanel.tsx` / `App.tsx` / `settings.ts` 及中英文 i18n（[zh-CN.json](file:///Users/jameszhenyu/Documents/JamesAPPS/Birdsville/src/i18n/locales/zh-CN.json)、[en.json](file:///Users/jameszhenyu/Documents/JamesAPPS/Birdsville/src/i18n/locales/en.json)）。
- **验证**：`pnpm test`、`pnpm build`、`cargo test` 全绿；随后用 Birdsville 打开 `/Volumes/990PRO4TB/2026/2026-12-01` 手动跑完一轮，核对：
  1. 切换模型、打分、完成后 oMLX `loaded_count` 回到 `0`；
  2. Grid 上正常显示 `美 xx · 质 xx`，可按美感/画质排序；
  3. 目录树出现完成记号，再次打开或重点打分全部命中缓存零重跑。
