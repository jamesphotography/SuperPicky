# 视频封面帧 + 网格划过预览 设计

2026-12-10 · 用户确认：封面取 1 秒处一帧；12 帧做网格"鼠标划过预览"（方案 A）；先 AVFoundation，失败回退 ffmpeg。

## 为什么

网格里的视频现在只有"▶ MOV"占位图，看不出拍了什么。鸟类摄影师的视频多是 Z9 4K HEVC 短片（2–6 秒），需要一眼看出内容，并能不点开就快速扫一遍。

## 实测（990PRO，Z9 4K HEVC，长边 800）

| | 1 帧 | 12 帧 |
|---|---|---|
| AVFoundation | 35–40 ms | 350–440 ms |
| ffmpeg（软件解码） | 0.8–2 s | 6–9 s |

12 帧约为 1 帧的 10 倍，所以封面和 12 帧分开生成：封面随网格生成，12 帧只在划过时生成。

## 目标 / 非目标

- 目标：视频格子显示真实封面；鼠标在视频格子上左右移动时，画面在 12 帧间切换；封面和 12 帧在慢盘上进磁盘缓存；视频文件只读。
- 非目标：单张视图 12 宫格（方案 B，以后再说）；播放视频（双击仍用系统播放器）；时长角标；尼康 N-RAW（.nev）解码（ffmpeg 也不支持，保留占位图）；Windows/Linux 的系统解码器（非 macOS 只走 ffmpeg）。
- 反目标：视频生成拖慢照片缩略图；ffmpeg 卡住拖住队列；划过时请求风暴（每次移动都发请求）。

## 方案对比

1. **AVFoundation 优先，ffmpeg 回退**（选定，用户定）：MOV/MP4/M4V 走硬件解码，快；AVFoundation 打不开的（MTS、INSV 等）再交给 ffmpeg；都不行保留占位图。
2. 只用 ffmpeg：跨平台一致，但 4K HEVC 软件解码一帧要 1–2 秒，且依赖用户自己安装。
3. 只用 AVFoundation：最简单，但 MTS 等永远是占位图。

## 设计

- **取帧时间**：封面 = min(1 秒, 时长/2)；12 帧 = 时长 × (i + 0.5) / 12，i = 0…11。前后容差 0.5 秒（落在关键帧附近，快）。
- **AVFoundation**（`src-tauri/src/video_mac.rs`，仅 macOS）：`AVURLAsset` + `AVAssetImageGenerator`，`appliesPreferredTrackTransform = true`（竖拍转正），`maximumSize` 限制解码尺寸；CGImage → RGB → turbojpeg 编码。
- **ffmpeg 回退**（`src-tauri/src/video_ffmpeg.rs`）：在 `/opt/homebrew/bin`、`/usr/local/bin`、PATH 里找 `ffmpeg`（和 `ffprobe` 取时长）。每帧一次 `ffmpeg -ss T -i FILE -frames:v 1 -vf scale=… -f image2pipe -c:v mjpeg -`，单次 20 秒超时、可取消；输出大小有上限。找不到 ffmpeg 或失败 → 占位图。
- **封面**：长边 800，和照片缩略图同一个 `thumb://` 地址；走新的**视频队列**（2 个线程，LIFO，同样按可见范围取消），不占照片的生成线程。
- **12 帧条**：每帧长边 320，横向拼成一张 JPEG（12 × 1），地址 `thumb://localhost/<gen>-<idx>-strip`。只在鼠标进入视频格子时请求；也走视频队列；不按可见范围取消（格子在屏幕上才会被划过）。
- **磁盘缓存**：沿用现有规则（慢盘才存）。封面 key 同照片；12 帧条 key 加 `\0strip` 后缀。失败（占位图）不缓存。
- **前端**：视频格子 `onMouseEnter` 请求 12 帧条（加载完前显示封面）；`onMouseMove` 按横向位置算第几帧，用 CSS `background-position` 切换，不发新请求；`onMouseLeave` 回到封面。格子底部显示一条细进度线表示当前帧位置。胶片条不做划过。
- **安全**：视频文件当不可信输入：AVFoundation/ffmpeg 在子进程或系统框架里解码；ffmpeg 输出限 32 MB；时长异常（非有限、≤0、> 24 小时）按 1 秒处理。

## 留给实现者

视频队列线程数的微调、ffmpeg 查找细节、进度线样式。
