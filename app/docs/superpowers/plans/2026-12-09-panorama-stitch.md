# 全景接片插件 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在 Birdsville 里多选几张原片，用本机 Hugin 接成 16-bit Linear DNG / TIFF 全景，存到原片旁边。

**Architecture:** 新模块 `src-tauri/src/pano/`：纯文本的 pto 处理、工具链探测、帧元数据、macOS `CIRAWFilter` 解码、16-bit TIFF/DNG 读写、流水线编排；`lib.rs` 暴露命令 + `pano://` 预览协议 + `pano-progress` 事件；前端 `PanoramaDialog.tsx`。流程与参数照搬 PhotoPicky `Sources/PhotoPicky/Preview/PanoramaStitcher.swift`。

**Tech Stack:** Rust（edition 2024）、Tauri 2、`objc2` 系列（macOS 解码）、Hugin CLI 子进程、React 19 + TS。

**Spec:** `docs/superpowers/specs/2026-12-09-panorama-stitch-design.md`

**执行分工（用户决定）：** Task 1 先交本地 Qwen4（`Qwen4-35B-A3B-oQ4e-mtp`，oMLX `http://127.0.0.1:18432`）试写，Claude 编译/测试/审核；其余任务由 Sonnet 子代理实现、Claude 审核。Task 4、6 Claude 重点审，必要时自己写。

## Global Constraints

- 原片与 sidecar 绝不修改/覆盖；唯一允许的写入是在参考帧文件夹**新建** `<stem>-Pano.dng|tif`，重名追加 `-2`、`-3`…
- 解析不可信输入（pto、TIFF、XMP、EXIF）不得 panic，循环与分配有上限。
- 图像进 WebView 只走自定义协议（`pano://`），不走 base64 IPC。
- 16-bit 解码必须关闭提亮（`boostAmount = 0`），匹配用代理图才开提亮。
- DNG 画布长边上限 16000px，TIFF 24000px，预览 3200px；分辨率档：快速 4K=4096、高清 8K=8192（默认）、原始尺寸。
- 子进程：stdout 丢弃，stderr 写临时文件；可取消（kill）；同一时间一个接片任务。
- 临时目录：`std::env::temp_dir()/birdsville-pano-<uuid或时间戳>`，结束/取消/失败都删除。
- Windows：功能隐藏（`pano_probe` 返回 unsupported），但非解码部分保持可编译。
- Edition 2024：`gen` 是保留字。`export PATH=/opt/homebrew/opt/rustup/bin:$PATH` 后再跑 cargo。

## Review Focus

1. **原片在 NAS 且文件名含空格/中文** —— pto 的 `n"..."` 路径里有空格时，按空格切分会把路径切碎、改错字段。期望：所有 pto 改写都按「引号内不切分」分词（Task 1 测试 `paths_with_spaces_survive`）。
2. **输出重名** —— 同一组照片接两次。期望：第二次得到 `-Pano-2.dng`，第一次的文件不动（Task 7 测试 `unique_output_path_never_overwrites`）。
3. **取消中途** —— 在 `nona`/`enblend` 运行时关闭弹窗。期望：子进程被杀、临时目录删除、不留半个输出文件（Task 7 测试 `cancel_kills_child_and_cleans_workdir`）。
4. **某帧整张落在画面外** —— `nona -i N` 报 "does not contain(s) an image with number"。期望：跳过该帧继续（Task 7 测试 `frame_outside_output_is_skipped`）。
5. **混入视频或只选 1 张** —— 期望：入口禁用；后端也拒绝 `<2` 张或含视频（Task 8 测试 `run_rejects_fewer_than_two_or_video`）。

---

### Task 1: `pano/pto.rs` —— pto 文本处理（Qwen4 试写）

**Files:**
- Create: `src-tauri/src/pano/mod.rs`（`pub mod pto;`，后续任务往里加）
- Create: `src-tauri/src/pano/pto.rs`
- Fixture（已存在）: `src-tauri/src/pano/testdata/three_frames.pto`（Hugin 2025 真实输出：1 条 `p` 行、3 条 `i` 行、72 条 `c` 行；第 2、3 条 `i` 行用 `v=0`、`d=0` 这种回引写法）
- Modify: `src-tauri/src/lib.rs`（加 `mod pano;`）

**Interfaces:**
- Produces（全部是 `&str -> 值/String` 的纯函数，不碰文件）：
  ```rust
  #[derive(Clone, Copy, Debug, PartialEq)]
  pub struct Pose { pub yaw: f64, pub pitch: f64, pub roll: f64 }
  #[derive(Clone, Copy, Debug, PartialEq, Eq)]
  pub enum Layout { Horizontal, Vertical, MultiRow, Sphere360 }
  pub struct ProxySwap { pub path: String, pub full_w: u32, pub full_h: u32, pub proxy_w: u32 }

  pub fn has_control_points(pto: &str) -> bool
  pub fn image_poses(pto: &str) -> Vec<Option<Pose>>            // 每条 i 行一个；y/p/r 缺任一 → None
  pub fn detect_layout(pto: &str) -> (Layout, f64, f64)          // (布局, yaw 跨度, pitch 跨度)
  pub fn inject_poses(pto: &str, poses: &[Option<Pose>]) -> String
  pub fn restore_unreliable_gimbal_frames(pto: &str, gimbal: &[Option<Pose>], max_axis_dev: f64, max_roll_dev: f64) -> (String, Vec<usize>)
  pub fn canvas_size(pto: &str) -> Option<(u32, u32)>
  pub fn clamp_canvas(pto: &str, max_long: u32) -> Option<(String, u32, u32)>   // (新文本, 原长边, 新长边)；不需缩小 → None
  pub fn upgrade_from_proxies(pto: &str, swaps: &[ProxySwap]) -> String
  ```

**规则（照 PhotoPicky 859–1182 行，以下为必须一致的数值与行为）：**
- 分词：按空格切，但 `"` 引号内不切；重新拼接时原样保留空 token（`Vy0  Vm5` 的双空格）和未改动的行、换行符。
- 只改 `i` 行（以 `"i "` 开头）的 `y`/`p`/`r` 及 `w`/`h`/`d`/`e`/`n`，只改 `p` 行的 `w`/`h`；值是 `=N` 回引（如 `d=0`）或解析不了数字的 token 不动。字段名大小写敏感（`Ra0`、`Eev…`、`TrY0` 都不是 `r`/`e`/`y`）。
- `detect_layout`：`yaw_span >= 240 && pitch_span >= 80` → Sphere360；`pitch_span > max(10, yaw_span*1.4)` → Vertical；`yaw_span > max(10, pitch_span*1.4)` → Horizontal；否则 MultiRow；无 i 行 → `(Horizontal, 0, 0)`。
- `inject_poses`：格式 `y{:.2}` `p{:.2}` `r{:.2}`；`poses` 比 i 行少时多出的行不动。
- `restore_unreliable_gimbal_frames`：完整移植 PhotoPicky 第 979–1077 行算法（每帧 `c` 行里 `n`/`N` 计数，越界索引忽略；`wrap180`；中位数；|原始 pitch| < 75 才参与 yaw 偏差；先用有控制点的帧求偏差，剔除离群后重算；无控制点或离群帧写回 `y{:.3}` `p{:.3}` `r{:.3}`，pitch 钳在 ±90）。默认阈值调用方传 3.0 / 4.0。
- `canvas_size`：第一条 `p` 行的 `w`、`h`，都 ≥16 才返回。
- `clamp_canvas`：长边 > `max_long` 时等比缩放，四舍五入，每边至少 64；若 `p` 行有 `S` 裁切（`Sl,r,t,b`）同比缩放（PhotoPicky 没做，这里补上）。
- `upgrade_from_proxies`：第 k 条 i 行换成 `n"<path>"`、`w<full_w>`、`h<full_h>`，`d`/`e` 乘 `full_w / max(1, proxy_w)`，格式 `{:.4}`；`swaps` 比 i 行少时停止。

- [ ] **Step 1: 写失败测试**（`pto.rs` 底部 `#[cfg(test)] mod tests`，`const PTO: &str = include_str!("testdata/three_frames.pto");`）
  - `has_cp_true_on_fixture`：`has_control_points(PTO)`；`has_cp_false_without_c_lines`：删掉所有 `c ` 行后为 false。
  - `poses_from_fixture`：`image_poses(PTO).len() == 3`，`[2].unwrap().yaw ≈ 12.3494891621497`，`[0].unwrap().pitch ≈ -0.0561075712514793`。
  - `layout_horizontal_on_fixture`：`detect_layout(PTO).0 == Horizontal`，yaw 跨度 ≈ 23.349。
  - `layout_rules`：手写 i 行各造一例——yaw {0,150,300}、pitch {-45,0,45} → Sphere360；yaw 0、pitch {-40,0,40} → Vertical；yaw {0,30,60}、pitch 0 → Horizontal；yaw {0,25,50}、pitch {-20,0,20} → MultiRow（50 ≤ 40×1.4）。
  - `inject_then_read_roundtrip`：注入 `[Some(Pose{yaw:10.0,pitch:-5.0,roll:1.5}), None, Some(..)]` 后 `image_poses` 读回；第 2 帧不变；`c` 行数量不变。
  - `backrefs_untouched`：`upgrade_from_proxies` 后第 2、3 条 i 行仍含 `d=0` 和 `v=0`；第 1 条 `d0` 变 `d0.0000`。
  - `upgrade_scales_and_renames`：swaps `w=700→2800`，i 行变 `w2800`、`h<full_h>`、`n"/x/full 0.tif"`。
  - `paths_with_spaces_survive`：i 行 `n"/Volumes/NAS/My Photos/y12 p3.tif"`，`inject_poses` 后路径一字不差、yaw 改的是真 `y` 字段。
  - `canvas_and_clamp`：`canvas_size(PTO) == Some((1272, 1205))`；`clamp_canvas(PTO, 636)` 返回原长边 1272、新长边 636，新文本 `canvas_size == Some((636, 603))`（602.5 按 `f64::round` 进位）；`clamp_canvas(PTO, 5000) == None`。
  - `restore_puts_disconnected_frame_back`：fixture 删掉所有含 `n2`/`N2` 的 `c` 行；gimbal = `image_poses` 读出的三帧 pose，但第 3 帧 gimbal yaw 改为原值 −20；返回 restored == `[2]`，第 3 帧新 yaw ≈ 原值 −20（偏差中位数≈0）。另测 `restore_keeps_connected_inliers`：不改 fixture、gimbal 等于当前 pose → restored 为空、文本与输入完全相同。
  - `garbage_never_panics`：对 `""`、`"i "`、`"p w h"`、`"i n\"unterminated"`、`"c n999 N-1"`、随机 4 KB 字节转 lossy 字符串调用全部函数，不 panic。
- [ ] **Step 2:** `cargo test -p birdsville pano::pto` → 编译失败/测试失败。
- [ ] **Step 3:** 实现上述签名。
- [ ] **Step 4:** `cargo test -p birdsville pano::pto` 全过；`cargo clippy -p birdsville --all-targets` 不新增警告。
- [ ] **Step 5:** commit `feat(pano): pto text helpers`.

---

### Task 2: `pano/toolchain.rs` —— Hugin 探测 + `pano_probe`

**Files:** Create `src-tauri/src/pano/toolchain.rs`; Modify `src-tauri/src/lib.rs`（命令注册）、`src/api.ts`。

**Interfaces:**
- Produces:
  ```rust
  pub const REQUIRED: [&str; 7] = ["pto_gen","cpfind","cpclean","autooptimiser","pano_modify","nona","enblend"];
  pub struct Toolchain { pub bin_dir: PathBuf, pub celeste: Option<PathBuf> }
  impl Toolchain { pub fn tool(&self, name: &str) -> PathBuf }
  pub fn locate(user_dir: Option<&Path>) -> Result<Toolchain, Vec<String>>   // Err = 缺失的工具名
  #[derive(Serialize)] #[serde(rename_all="camelCase")]
  pub struct ProbeStatus { pub supported: bool, pub bin_dir: Option<String>, pub missing: Vec<String>, pub celeste: bool }
  ```
  命令 `pano_probe(user_dir: Option<String>) -> ProbeStatus`；前端 `panoProbe(userDir?: string)`。
- 搜索顺序：`user_dir` → `/opt/homebrew/bin` → `/usr/local/bin` → `/Applications/Hugin/Hugin.app/Contents/MacOS` → `/Applications/Hugin/tools_mac`；某目录 7 个工具全齐才选它。celeste：`<bin>/../share/hugin/data/celeste.model`、`/opt/homebrew/share/hugin/data/celeste.model`、`<Hugin.app>/Contents/Resources/xrc/data/celeste.model`。非 macOS：`supported: false`。

- [ ] Step 1 测试：`locate_picks_complete_dir`（tempdir 放 7 个可执行空文件 → Ok）；`locate_reports_missing`（只放 6 个 → Err 含缺的名字）；`user_dir_wins`。
- [ ] Step 2 跑失败 → Step 3 实现 → Step 4 `cargo test -p birdsville pano::toolchain` 通过 → Step 5 commit。

---

### Task 3: `pano/frame_meta.rs` —— HFOV 与 DJI 云台

**Files:** Create `src-tauri/src/pano/frame_meta.rs`; Modify `crates/bv-preview/src/tiff.rs` 与 `Meta`（加 `focal_35mm: Option<u16>`，EXIF tag `0xA405`）。

**Interfaces:**
- Produces:
  ```rust
  pub struct FrameMeta { pub focal_35mm: Option<f64>, pub focal_mm: Option<f64>, pub gimbal: Option<pto::Pose> }
  pub fn read_frame_meta(path: &Path) -> FrameMeta
  pub fn hfov_deg(m: &FrameMeta) -> f64
  pub fn parse_gimbal(xmp: &str) -> Option<pto::Pose>
  ```
- `hfov_deg`：有 35mm 等效（≥8）→ `2·atan(36/(2·f35))` 度，钳 [8, 145]；否则用 PhotoPicky `estimatedHFOV`（255–270 行）。
- `parse_gimbal`：认 `drone-dji:GimbalYawDegree="-12.3"` 与 `<drone-dji:GimbalYawDegree>-12.3</…>` 两种写法；yaw 和 pitch 都有才返回，roll 缺省 0。
- `read_frame_meta`：从文件前 2 MB 找 `<x:xmpmeta` … `</x:xmpmeta>` 交给 `parse_gimbal`（DJI JPEG/DNG 的 XMP 都在开头）；焦距走 `bv_preview::RawFile::open(..).info().meta`。

- [ ] 测试：`hfov_28mm_is_65_5`（≈65.47）；`gimbal_attr_form`、`gimbal_element_form`、`gimbal_missing_pitch_is_none`；`bv-preview` 侧给 `tests/samples.rs` 加一个有 35mm 焦距的样片断言（样片缺失则跳过）。
- [ ] 跑失败 → 实现 → `cargo test -p birdsville pano::frame_meta && cargo test -p bv-preview` → commit。

---

### Task 4: `pano/rawdecode_mac.rs` —— CIRAWFilter 16-bit 解码（Claude 重点审）

**Files:** Create `src-tauri/src/pano/rawdecode_mac.rs`（`#[cfg(target_os="macos")]`）；Modify `src-tauri/Cargo.toml`（macOS 依赖 `objc2`、`objc2-foundation`、`objc2-core-image`、`objc2-core-graphics` 等，按需）。

**Interfaces:**
- Produces:
  ```rust
  pub struct Rgb16 { pub width: u32, pub height: u32, pub data: Vec<u16> }   // 交错 RGB，sRGB 编码，已转正
  pub fn decode_raw_16(path: &Path, max_long: Option<u32>, boost: bool, orientation: u16) -> Result<Rgb16, String>
  ```
- 对照 PhotoPicky `writeIntermediateTIFF` 1337–1384 行：`CIRAWFilter(imageURL:)`，`boostAmount = boost ? 默认 : 0`，`scaleFactor = min(1, max_long / 原长边)`；渲染到 16-bit sRGB `CGContext`；`orientation`（1–8，XMP 优先，由调用方给）在 Rust 侧转正（可复用 `bv_preview::thumb::orient` 的思路做 u16 版）。
- 非 RAW（JPEG/TIFF）也走 `CIImage(contentsOfURL:)` 同一渲染路径。

- [ ] 测试（样片缺失则跳过）：`decodes_nef_sample_16bit`（`samples/raw-pixls` 里一张 NEF，长边 ≤ 2000 时尺寸正确、`data.len()==w*h*3`、非全 0）；`boost_off_is_darker`（同图 boost 关的均值 < 开）；`orientation_6_swaps_dims`。
- [ ] 跑失败 → 实现 → `cargo test -p birdsville pano::rawdecode` → commit。

---

### Task 5: `pano/image16.rs` —— 16-bit TIFF 读写 + 内接裁切框

**Files:** Create `src-tauri/src/pano/image16.rs`。

**Interfaces:**
- Consumes: `Rgb16`（Task 4，非 macOS 时此结构也定义在本文件，Task 4 改为 re-export）。
- Produces:
  ```rust
  pub struct Rgba16 { pub width: u32, pub height: u32, pub data: Vec<u16> }   // enblend 输出，alpha=0 为黑角
  pub fn write_tiff_rgb16(img: &Rgb16, path: &Path) -> io::Result<()>          // 未压缩，小端，条带 ≤64 KB
  pub fn write_jpeg_proxy(img: &Rgb16, max_long: u32, path: &Path) -> io::Result<(u32, u32)>   // 8-bit 代理，返回尺寸
  pub fn read_tiff_rgba16(path: &Path, max_pixels: u64) -> io::Result<Rgba16>   // 只认 enblend 的未压缩 16-bit RGB(A)
  pub fn inscribed_crop(img: &Rgba16) -> (u32, u32, u32, u32)                   // x, y, w, h
  pub fn crop(img: &Rgba16, rect: (u32,u32,u32,u32)) -> Rgba16
  ```
- `inscribed_crop`：移植 PhotoPicky `computeSuggestedInscribedCrop`（1231–1292 行）；全不透明 → 整图。
- `read_tiff_rgba16` 用手写解析或 `tiff` crate（builder 选），超过 `max_pixels` 返回错误，绝不 panic。

- [ ] 测试：`tiff_roundtrip`（写 RGB16 再读回，alpha 补 65535）；`inscribed_crop_trims_black_corners`（四角 alpha=0 的合成图得到严格内接框）；`read_rejects_too_large`；`read_garbage_errs`。
- [ ] 跑失败 → 实现 → 通过 → commit。

---

### Task 6: `pano/dng.rs` —— 16-bit Linear DNG 写出（Claude 重点审）

**Files:** Create `src-tauri/src/pano/dng.rs`。

**Interfaces:**
- Produces:
  ```rust
  pub struct DngMeta { pub make: Option<String>, pub model: Option<String>, pub lens: Option<String>,
      pub exposure: Option<(u32,u32)>, pub f_number: Option<(u32,u32)>, pub focal_length: Option<(u32,u32)>,
      pub iso: Option<u32>, pub taken: Option<String>, pub gps: Option<(f64, f64, Option<f64>)>,
      pub software: String, pub description: String }
  pub fn write_linear_dng(img: &Rgba16, meta: &DngMeta, path: &Path) -> io::Result<()>
  ```
- 逐项照 PhotoPicky `LinearDNGWriter.swift` 245–445 行的 tag 表（DNG 1.4、`PhotometricInterpretation 34892`、`ColorMatrix1` D65 sRGB 矩阵×10000、`CalibrationIlluminant1 21`、`AsShotNeutral 1,1,1`、`WhiteLevel 65535`、条带 ≤64 KB、Exif/GPS 子 IFD）；sRGB→线性用 65536 项 LUT；alpha 丢弃。`DngMeta` 从参考帧 `bv_preview` `Meta` 填。

- [ ] 测试：`dng_is_valid_tiff_with_dng_tags`（写 64×48 图，用 `bv_preview::RawFile::open` 或手写 IFD 读取能找到 50706、宽高、34892）；`srgb_to_linear_lut_endpoints`（0→0、65535→65535、中灰 0.5→≈0.214）；macOS 额外 `dng_opens_in_imageio`（`sips -g pixelWidth` 读得出宽度）。
- [ ] 跑失败 → 实现 → 通过 → commit。

---

### Task 7: `pano/pipeline.rs` —— 流水线编排

**Files:** Create `src-tauri/src/pano/pipeline.rs`、`src-tauri/src/pano/process.rs`。

**Interfaces:**
- Consumes: Task 1–6 全部。
- Produces:
  ```rust
  #[derive(Deserialize, Clone)] #[serde(rename_all="camelCase")]
  pub enum Preset { LandscapeOrDrone, DjiSphere360, DjiTinyPlanet, MilkyWayAstro, Architecture }
  pub enum Projection { Auto, Equirectangular, Cylindrical, Rectilinear, Stereographic }  // Hugin 编号 2/1/0/4；Auto 照 540–555 行映射
  pub enum Resolution { Fast4K, Balanced8K, Full }
  pub enum OutFormat { Dng, Tiff }
  pub struct Options { pub preset: Preset, pub projection: Projection, pub resolution: Resolution, pub multi_row: bool,
      pub full_scale: bool, pub ignore_clouds: bool, pub photometric: bool, pub straighten: bool, pub auto_crop: bool, pub format: OutFormat }
  impl Preset { pub fn default_options(self) -> Options }      // 照 ScenePreset.defaultOptions()
  pub struct Frame { pub path: PathBuf, pub orientation: u16 }
  pub enum Mode { Preview, Final }
  pub struct Progress { pub stage: &'static str, pub fraction: f32, pub detail: Option<String> }  // stage 为 i18n key 后缀
  pub enum Outcome { Preview { jpeg: Vec<u8>, layout: pto::Layout, crop: (f32,f32,f32,f32) }, Saved { path: PathBuf } }
  pub fn run(tc: &Toolchain, frames: &[Frame], opts: &Options, mode: Mode, cancel: &AtomicBool, progress: &mut dyn FnMut(Progress)) -> Result<Outcome, String>
  pub fn unique_output_path(dir: &Path, stem: &str, ext: &str) -> PathBuf
  ```
  `process.rs`：`pub fn run_tool(tool: &Path, args: &[OsString], cwd: &Path, cancel: &AtomicBool) -> Result<(), ToolError>`（stdout→null，stderr→临时文件，100 ms 轮询 cancel，取消时 kill；`ToolError::Failed { tool, stderr_tail }` / `Cancelled`）。
- 流程按 spec「流程」1–13 步；Preview 输入为 `bv_preview` 内嵌 JPEG 转正后长边 1600（≥16 张 512）写 JPEG；Final 先把 `/Volumes/` 下原片顺序拷到工作目录，4 路并发 `decode_raw_16`。参考帧 = 按文件名排序后的中间帧；输出 = `unique_output_path(参考帧目录, 参考帧 stem + "-Pano", "dng"|"tif")`，先写工作目录再 `rename`/复制过去（跨卷用复制后删除临时）。

- [ ] 测试：`unique_output_path_never_overwrites`（已有 `X-Pano.dng` → `X-Pano-2.dng`，已有 `-2` → `-3`）；`cancel_kills_child_and_cleans_workdir`（`run_tool` 跑 `sleep 30`，50 ms 后置 cancel，200 ms 内返回 Cancelled）；`frame_outside_output_is_skipped`（`is_frame_outside_output` 对两种 stderr 文案为 true）；`auto_projection_mapping`（Horizontal 跨度 100→Cylindrical、200→Equirectangular；Vertical pitch 80→Rectilinear）；集成 `stitch_three_jpegs_preview`（`#[ignore]` + 工具链存在才跑：用 `testdata/` 下三张 700×1000 JPEG（Task 7 生成并提交，≤150 KB/张）跑 Preview，得到 Horizontal 且 jpeg 非空）。
- [ ] 跑失败 → 实现 → `cargo test -p birdsville pano::` 通过；`cargo test -p birdsville pano:: -- --ignored` 在本机通过 → commit。

---

### Task 8: Tauri 接线 —— 命令、`pano://`、事件

**Files:** Modify `src-tauri/src/lib.rs`、`src-tauri/tauri.conf.json`（如协议需声明）、`src/api.ts`；Create `src-tauri/src/pano/runner.rs`。

**Interfaces:**
- Produces（前端可见）：
  - `pano_run(generation: u64, indices: Vec<u32>, options: Options, preview: bool) -> RunOutcome`，`RunOutcome = { kind: "preview", url: string, layout: string, crop: [f32;4] } | { kind: "saved", path: string }`；预览 url 为 `pano://localhost/<run_id>`。
  - `pano_cancel() -> bool`；事件 `pano-progress`：`{ stage, fraction, detail }`。
  - `api.ts`：`panoRun`、`panoCancel`、`onPanoProgress(cb)`、类型 `PanoOptions`（字段与 Rust `Options` camelCase 一致）、`panoDefaultOptions(preset)`（命令 `pano_default_options`）。
- `runner.rs`：照 `aesthetics_run.rs` 的 Runner（单任务锁 + `AtomicBool` cancel）；路径与方向从 `Thumbs`（`path`、`orientation`）取；最近一次预览 JPEG 存内存供 `pano://` 返回（`Cache-Control: no-store`）。

- [ ] 测试：`run_rejects_fewer_than_two_or_video`（runner 的入参校验函数）；`second_run_while_busy_errors`。
- [ ] 跑失败 → 实现 → `cargo test -p birdsville` 全过、`pnpm tauri build --no-bundle` 成功 → commit。

---

### Task 9: 前端 `PanoramaDialog.tsx` + 入口 + 三语

**Files:** Create `src/PanoramaDialog.tsx`、`src/pano.test.ts`；Modify `src/App.tsx`（工具栏按钮、弹窗期间暂停快捷键、完成后 `load(root, rec, { refresh: true })` 并选中新文件）、`src/SendMenu.tsx`（右键「接片…」）、`src/i18n/locales/{en,zh-CN,zh-TW}.json`。

**Interfaces:**
- Consumes: Task 8 的 `api.ts` 导出。
- Produces: `export function canStitch(entries: Entry[], selected: number[]): boolean`（≥2 张且无视频，放 `src/pano.ts`）。
- 布局照 spec「前端」一节与 PhotoPicky `PanoramaStitchSheet.swift`：左预览（未预览=所选缩略图条；预览后显示图 + 半透明遮罩标出建议裁切框）；右：预设（5 个按钮，切换即套 `panoDefaultOptions`）→ 投影（下拉）→ 6 个开关（多行矩阵、全分辨率星点匹配、忽略移动云朵〔celeste 缺失置灰〕、均匀曝光与渐晕、自动拉直、裁除黑边）→ 分辨率分段按钮 → 格式分段按钮 → 说明「存到原片旁（*-Pano.dng），保留 EXIF / GPS」；底：快速预览 / 接片并保存 / 取消；进度条 + 阶段文字；工具链缺失面板（`brew install hugin` 可复制 + 「重新检测」）；错误用 `ErrorBanner`。关闭弹窗 = `panoCancel()`。
- i18n key 前缀 `pano.`；阶段文字 key `pano.stage.<stage>`。

- [ ] 测试：`canStitch` 三例（1 张 false、2 张 true、含视频 false）。
- [ ] `pnpm test` 通过、`pnpm build` 通过 → 构建 release 并截图弹窗（`BV_OPEN`）交用户试 → commit。

---

### Task 10: 规则与文档

**Files:** Modify `CLAUDE.md`（Rules：原片只读的例外——允许在原片文件夹新建 `*-Pano.*`，不改不覆盖；Layout：`pano/` 一行）、`docs/PROGRESS.md`（完成情况 + 实测耗时）。

- [ ] 写入 → 用户手动试用真实素材（横向风光、DJI 九宫格、银河各一组）→ 按反馈修 → commit。
