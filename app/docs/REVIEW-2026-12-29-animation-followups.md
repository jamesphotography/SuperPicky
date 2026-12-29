# 审核：连拍动图后续三项（2026-12-29）

审核：Claude。对象：`feat/animation-followups`（`a34adab2..4203b6d9`）。结论：**结构可接受，修完下面几项再推送**。

整体按计划完成：画法仍只有 Rust 一份、临时目录有守卫、看图版隔离有占位、FFmpeg 固定版本加校验。
复跑过的只有 3 个动图 Python 测试文件（21 通过）；前端、Rust、打包冒烟未复跑，沿用交付说明的结果。

## 给 Antigravity 的返工（同一分支，一项一个提交，先写失败测试；不推送）

### R1（必修）Windows 上取消 MP4 会报错，而不是“已取消”

`core/animation/pipeline.py` 的 `_encode_mp4_ffmpeg`：取消时另一线程结束 FFmpeg，正阻塞的 `stdin.write` 抛
`BrokenPipeError`，`except Exception` 原样抛出，引擎回复 `Animation: [Errno 32] Broken pipe`。

实测：把结束方式换成 `kill()`（等同 Windows 的 `TerminateProcess`），12 个取消时机全部是 `BrokenPipeError`。
现有取消测试没走到这条路径。

要求：
- 已取消时一律抛 `Cancelled`。
- 未取消而 FFmpeg 自己退出、写管道失败或 `wait` 超时：打印带 `[Animation] FFmpeg` 的 stderr 末尾，抛 `AnimationError("mp4_failed")`。现在这种情况同样只剩 Broken pipe，FFmpeg 的错误信息丢了。
- 测试：FFmpeg 路径中途 `kill`，断言 `Cancelled` 且无 `.part.mp4`；另一条让 FFmpeg 失败，断言 `mp4_failed`。

### R2（必修）准备叠加层时点“取消”无效

`app/src-tauri/src/animation.rs` 的 `animation_render`：`build_overlays` 在发引擎请求之前跑（最多 100 张，逐张读对焦信息）。
这时 `animate_job` 还是空，`cancel_animate` 什么都不做，之后照常导出出文件。关对话框也一样。（读代码得出，未实跑。）

要求：
- 叠加层循环和发请求之前都检查取消标记，取消返回与引擎一致的 `cancelled`，临时目录照常删除。
- 这一阶段也发 `animation-progress`，避免界面看着像卡住。
- 补 Rust 测试。

### R3（必修）软件里旋转过的照片，对焦框位置对不上

`build_overlays` 用 `thumbs.orientation()`（XMP 旋转）换算对焦框，而引擎 `load_image` 只认 EXIF / RAW flip，不读 XMP。
两边坐标系不同。（读代码得出，未实跑。）

要求：
- 先用一组在软件里旋转过的样张复现，连同动图对话框预览是否也错位一起记录。
- 正确行为：成片跟随软件里看到的方向。若要改引擎读图方向（影响 GIF 第一版的识别与眼点），**先在交付说明里写出方案，不要直接改**。

### R4（小）叠加层缓存占内存

`_composite_overlay` 的 `cache` 把每帧各自的叠加层都留着（1080 正方形 100 帧约 0.47 GB）。只缓存被多帧共用的那张水印即可。

## 不归 Antigravity

| 事项 | 谁做 | 说明 |
|---|---|---|
| 真实应用里点验三个入口、对焦框位置、水印、GIF/MP4 播放 | Claude 或用户 | 交付说明第五节写明没点过；启动后正常退出不算点验 |
| 推送、Windows CI、内置引擎重建、签名公证、发布 | Claude（推送须用户同意） | 能力列表新增 `animate-mp4` |
| Windows 真机：中文路径、取消无残留 `ffmpeg.exe`、显卡与只用 CPU | 用户 | R1 修完后再测 |
| FFmpeg 的 SHA-256 | CI | 本次未下载核对；GitHub 接口没有提供该文件的摘要 |

## 交回时要附

改动文件与行号、每项的失败测试、`pytest` / `pnpm test` / `cargo test` / `cargo clippy` / 看图版两项构建结果，追加到原交付说明末尾。
