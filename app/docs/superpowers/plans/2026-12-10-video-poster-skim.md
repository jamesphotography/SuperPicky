# 视频封面帧 + 网格划过预览 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 网格里视频显示真实封面（1 秒处），鼠标在视频格子上左右划过时在 12 帧间切换。

**Architecture:** 新模块 `video.rs`（取帧时间、拼条、调度后端）+ `video_mac.rs`（AVFoundation，仅 macOS）+ `video_ffmpeg.rs`（ffmpeg CLI 回退）。`thumbs.rs` 增加视频队列（2 线程）和 `-strip` 地址，复用磁盘缓存。前端 `Grid.tsx` 视频格子按鼠标横向位置切换 12 帧条的 `background-position`。

**Tech Stack:** Rust（objc2-av-foundation 0.3、objc2-core-media 0.3、turbojpeg）、ffmpeg/ffprobe CLI、React。

**Spec:** `docs/superpowers/specs/2026-12-10-video-poster-skim-design.md`

## Global Constraints

- 视频文件只读；解码在系统框架或 ffmpeg 子进程里。
- 封面时间 = min(1 s, 时长/2)；12 帧 = 时长 × (i+0.5)/12；时长非有限、≤0 或 > 24 h 时按 1 s 处理。
- 封面长边 800（`thumbs::LONG_EDGE`），条每帧长边 320，12 × 1 横排，JPEG 质量 80。
- AVFoundation 优先，失败回退 ffmpeg；都失败 → 现有占位 SVG（不缓存）。非 macOS 只用 ffmpeg。
- ffmpeg：查找 `/opt/homebrew/bin`、`/usr/local/bin`、PATH；单次 20 s 超时；stdout 上限 32 MB。
- 磁盘缓存规则不变（慢盘才存）；条的 key = 封面 key + `"\0strip"`。
- 视频不占照片生成线程；封面按可见范围取消，条不取消。
- 非交互 shell 先 `export PATH=/opt/homebrew/opt/rustup/bin:$PATH`。

## Review Focus

1. 极短视频（< 0.1 s）或只有 1 帧 → 封面和条仍能出（时间夹在有效范围内），不能空白（Task 1 `times_for_tiny_and_bad_durations`）。
2. 竖拍视频（旋转元数据）→ 封面转正（Task 2 `rotated_video_is_upright`，用 ffmpeg 生成带 rotate 元数据的样片）。
3. ffmpeg 卡住或输出超大 → 超时/截断后返回 None，不拖住队列（Task 1 `ffmpeg_timeout_returns_none`）。
4. 损坏的视频文件 → 占位图，不 panic（Task 3 `broken_video_gets_placeholder`）。
5. 划过时不发请求风暴：一个格子一次进入只请求一次条（Task 4 `skimFrame` 纯函数 + 手动验证）。

---

### Task 1: `video.rs` 取帧时间、拼条、ffmpeg 回退

**Files:** Create `src-tauri/src/video.rs`、`src-tauri/src/video_ffmpeg.rs`；Modify `src-tauri/src/lib.rs`（mod）

**Interfaces — Produces:**
```rust
pub struct Frame { pub w: u32, pub h: u32, pub rgb: Vec<u8> } // packed RGB8
pub const STRIP_FRAMES: usize = 12;
pub const STRIP_EDGE: u32 = 320;
pub fn poster_time(duration_s: f64) -> f64;
pub fn strip_times(duration_s: f64) -> Vec<f64>;           // len 12, ascending, all in [0, duration)
pub fn compose_strip(frames: &[Frame], edge: u32) -> Option<Vec<u8>>; // 12 tiles, each scaled to fit edge×edge-aspect of first frame; JPEG
pub fn encode_jpeg(f: &Frame) -> Option<Vec<u8>>;
pub fn poster(path: &Path) -> Option<Vec<u8>>;             // mac → ffmpeg; JPEG long edge 800
pub fn strip(path: &Path) -> Option<Vec<u8>>;              // mac → ffmpeg
// video_ffmpeg.rs
pub fn find_tool(name: &str) -> Option<PathBuf>;
pub fn duration(path: &Path) -> Option<f64>;               // ffprobe format=duration
pub fn grab(path: &Path, times: &[f64], edge: u32) -> Option<Vec<Frame>>; // one ffmpeg run per time; any failure → None
```
条的瓦片尺寸：取第一帧宽高比，tile = 长边 `edge`；每帧缩放到 tile 尺寸（不同尺寸的帧拉伸到同一 tile 即可）。

- [ ] **Step 1: 失败测试**：`times_for_tiny_and_bad_durations`（`poster_time(5.0)==1.0`；`poster_time(0.5)==0.25`；`poster_time(f64::NAN)`/`(-1)`/`(1e9)` 均在 `[0,1]`；`strip_times(12.0)[0]==0.5` 且 `[11]==11.5`；`strip_times(0.05)` 全部 `< 0.05`）；`compose_strip_layout`（12 个 40×30 纯色帧，edge 32 → 解码 JPEG 尺寸 384×24）；`ffmpeg_grabs_frames`（用 `find_tool("ffmpeg")` 在临时目录生成 `-f lavfi -i testsrc=duration=3:size=320x240:rate=10` 的 mp4，`grab(&mp4,&[0.5,2.5],160)` 得 2 帧，宽 160；找不到 ffmpeg 则跳过）；`ffmpeg_timeout_returns_none`（`grab_with(…, timeout = 1 ns)` 返回 None——把超时做成参数的内部函数 `grab_with(path, times, edge, timeout)`）。
- [ ] **Step 2**：`cargo test -p birdsville --lib video` → 编译失败。
- [ ] **Step 3**：实现。ffmpeg 输出 `-f image2pipe -c:v mjpeg`，用 turbojpeg 解成 RGB；子进程超时用线程 + `child.kill()`。`poster`/`strip` 在本任务里只接 ffmpeg（Task 2 再插入 AVFoundation 在前）。
- [ ] **Step 4**：测试通过；clippy 干净。
- [ ] **Step 5**：`git commit -m "feat(video): frame times, strip composition, ffmpeg frame grabber"`

### Task 2: AVFoundation 取帧（macOS）

**Files:** Create `src-tauri/src/video_mac.rs`；Modify `src-tauri/Cargo.toml`（macOS 依赖 `objc2-av-foundation`、`objc2-core-media`，按需 features）、`video.rs`（mac 优先）

**Interfaces — Produces:** `pub fn grab(path: &Path, times: &[f64], edge: u32) -> Option<Vec<Frame>>`；`pub fn duration(path: &Path) -> Option<f64>`（`#[cfg(target_os = "macos")]`）。

- [ ] **Step 1: 失败测试**：`avfoundation_grabs_frames`（同 Task 1 的 ffmpeg 生成样片，`video_mac::grab` 得 2 帧，长边 160）；`rotated_video_is_upright`（ffmpeg 生成 320×240 并 `-metadata:s:v rotate=90`（或 `-display_rotation 90` 视版本），AVFoundation 帧应为竖向 h > w）；`unreadable_is_none`（随便写的 `.mov` → None）。
- [ ] **Step 2**：确认失败。
- [ ] **Step 3**：`AVURLAsset::URLAssetWithURL_options`、`AVAssetImageGenerator`（`setAppliesPreferredTrackTransform(true)`、`setMaximumSize`、容差 0.5 s）、`copyCGImageAtTime_actualTime_error`；CGImage 按 `rawdecode_mac.rs::copy_rgb16` 的方式读像素（这里是 8 位，按 bitmap info 处理 alpha 位置）。`video::poster/strip` 改为先 mac 后 ffmpeg。
- [ ] **Step 4**：测试通过；clippy 干净。
- [ ] **Step 5**：`git commit -m "feat(video): AVFoundation frame grabber with ffmpeg fallback"`

### Task 3: `thumbs.rs` 视频队列与 `-strip` 地址

**Files:** Modify `src-tauri/src/thumbs.rs`

**Interfaces — Produces:** URL `thumb://localhost/<gen>-<idx>-strip`；`Key` 增加种类：`type Key = (u64, u32, Kind)`，`enum Kind { Thumb, Strip }`（或等价）；视频项（`scanner::is_video_path`）的 Thumb 与所有 Strip 进视频栈，2 个 `thumb-video-{i}` 线程处理；`disk_key` 对 Strip 加 `"\0strip"`。

- [ ] **Step 1: 失败测试**：`parse_strip_keys`（`"/3-17-strip"` → Strip；`"/3-17"` → Thumb；`"/3-17-x"` → None）；`video_poster_is_jpeg`（Task 1 方式生成 mp4，`run` 封面 → `image/jpeg`；ffmpeg 不在则跳过）；`video_strip_cached_on_slow_drive`（disk 开，`run` Strip → JPEG，`disk_bytes()>0`，新 `Thumbs` 同目录 `disk_lookup` 命中）；`broken_video_gets_placeholder`（垃圾 `.mov` → SVG，不缓存）；`strip_not_cancelled_by_range`（`set_wanted` 远离该 idx 时 Strip 仍不返回 503）。
- [ ] **Step 2**：确认失败。
- [ ] **Step 3**：实现；`make_item` 对视频调用 `video::poster`，失败回占位 SVG；Strip 失败 → 占位 SVG。
- [ ] **Step 4**：`cargo test -p birdsville --lib` 全过；clippy 干净。
- [ ] **Step 5**：`git commit -m "feat(thumbs): video poster frames and skim strips on their own queue"`

### Task 4: 网格划过预览

**Files:** Modify `src/Grid.tsx`、`src/api.ts`（`stripUrl(generation, idx)`）；Create `src/skim.ts` + `src/skim.test.ts`

**Interfaces — Produces:** `skimFrame(x: number, width: number, frames = 12): number`（0…11，夹紧）。

- [ ] **Step 1: 失败测试**：`skimFrame(0,120)==0`、`(119.9,120)==11`、`(60,120)==6`、`(-5,120)==0`、`(500,120)==11`、`(10,0)==0`。
- [ ] **Step 2**：`pnpm test` 失败。
- [ ] **Step 3**：视频格子：`onMouseEnter` 预加载 `stripUrl`（`new Image()`，加载完置 ready）；ready 且悬停时，图片区域换成一个 `div`，`background-image: url(strip)`、`background-size: 1200% 100%`、`background-position-x: frame/11*100%`，宽高比与封面一致；底部 2 px 进度线宽度 `(frame+1)/12`；`onMouseLeave` 恢复封面。一个格子只请求一次（URL 相同，浏览器缓存）。
- [ ] **Step 4**：`pnpm test`、`pnpm exec tsc --noEmit` 通过。
- [ ] **Step 5**：`git commit -m "feat(grid): skim video frames on hover"`

### Task 5: 实测与文档

- [ ] `pnpm tauri build --no-bundle`；`BV_OPEN=/Volumes/990PRO4TB/2026/2026-10-26`（含 2 个 MOV）截图确认封面；记录单个视频封面/条的生成耗时（stderr 或 DevHud）。划过预览需要用户手动试（osascript 无鼠标事件权限时）。
- [ ] 更新 `docs/PROGRESS.md`、`CLAUDE.md`（Layout 加 `video*.rs`），提交 `docs: video poster frames and skim`。
