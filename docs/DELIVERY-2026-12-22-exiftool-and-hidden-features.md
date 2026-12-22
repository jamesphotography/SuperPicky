# 交付：ExifTool 单份共用、隐藏接片与风光美学、Windows 视频说明

- **日期**：2026-12-22
- **方案**：`docs/plans/2026-12-22-exiftool-and-hidden-features.md`
- **计划**：`docs/plans/2026-12-22-exiftool-and-hidden-features-impl.md`

## 一、改动

### ExifTool 只带一份
| 文件 | 内容 |
| --- | --- |
| `app/src-tauri/tauri.macos.conf.json`、`tauri.windows.conf.json` | ExifTool 作为外壳资源，装在 `exiftool/` |
| `app/src-tauri/src/exiftool.rs:72-106` | 查找顺序：用户指定 → 自带 → PATH → 常见位置 |
| `app/src-tauri/src/superpicky_run.rs:422` | 启动引擎时用 `SUPERPICKY_EXIFTOOL` 告诉它用哪一份 |
| `core/exiftool_locator.py:48` | 引擎里唯一的查找入口，`ExifToolManager` 和 `BurstDetector` 都调用它 |
| `SuperPicky_engine.spec` | 引擎包不再带 ExifTool |
| `app/scripts/check_engine.py:172` | `--installed`：核对安装后用的确实是包里那份 |
| `.github/workflows/` 两个打包流程 | 首次安装和覆盖升级后都做上面的核对 |

### Windows 中文路径（独立审查发现）
完整 EXIF 页和「读取对焦距离」原来把照片路径放在命令行里，中文 Windows 上会变成乱码。以前没装 ExifTool 的人走不到这里，现在人人都会用到。两处改为共用 `app/src-tauri/src/exiftool.rs` 的 `run_on_files`，路径经 stdin 以 UTF-8 传入；文件名带换行的照片跳过。`filter_index.rs` 的 `focus_distances_chunk` 和 `focus.rs` 的 `argfile_line`（改为公开）随之调整。

### 隐藏接片与风光美学
| 文件 | 内容 |
| --- | --- |
| `app/src/advancedFeatures.ts` | 解锁、开关、筛选、小贴士的判断都在这里（无界面依赖，有测试） |
| `app/src/AboutSettingsPage.tsx:92` | 关于页连点版本号 7 次解锁 |
| `app/src/AdvancedLabs.tsx` | 实验室页「高级」区：两个开关、oMLX 设置、「重新隐藏」 |
| `app/src/App.tsx:248-250, 1593-1607` | 关闭风光美学时清掉分数和筛选，照片数立即恢复 |
| `app/src-tauri/src/lib.rs:1219` | 接片菜单项按开关添加或移除 |

已有的 `.birdsville/aesthetics.db` 不删除，重新打开后分数还在。选鸟自己的美学分不受影响。

### Windows 视频
- 引导和帮助里不再提「悬停 12 帧」，小贴士里去掉对应一条；`ChangeLog.md` 写明封面和悬停预览目前仅限 Mac。
- `app/src-tauri/src/video_ffmpeg.rs:36-41`：调用 ffmpeg 不弹黑框。
- 没有封面的视频本来就显示播放图标和文件名，没有另加占位。

### 安全加固（任务 0）
拒绝超大图片；不搬动、不改写批次目录外的配套 JPEG。

## 二、检查结果

| 检查 | 结果 |
| --- | --- |
| `python3 -m pytest -q` | 1504 通过，1 跳过 |
| `cargo test` | 全部通过（外壳 506 项），14 个需要样张或硬件的测试按设定忽略 |
| `cargo clippy --all-targets -- -D warnings` | 通过 |
| `pnpm test` / `npx tsc --noEmit` | 359 通过 / 通过 |

Mac 调试版实际操作（临时用户目录 + 照片副本）：
- 默认状态下菜单、工具栏、设置都没有接片和风光美学。
- 连点 7 次解锁；接片反复开关 5 次，菜单始终最多一项。
- 筛选「美感 ≥ 80」时关闭风光美学，5 张照片全部恢复。
- 「重新隐藏」立即生效；重启后解锁状态和开关保持。
- 本机另装了 ExifTool，应用用的仍是包里那份；中文加空格的文件夹正常读出拍摄信息。

## 三、需要真机验证

1. 没装过 ExifTool 的 Mac 和 Windows：对焦框、完整 EXIF、读取对焦距离、选片后写入星级和鸟种。
2. 照片和安装位置含中文、空格时同样正常。
3. 旧测试包上覆盖安装轻量更新包，再选一次片。
4. 没装 ffmpeg 的 Windows：视频显示播放图标和文件名；装了的，不弹黑框。

Windows 编译和两个打包流程的改动在本机无法验证，要看 CI。

## 四、未处理

照片本体的路径若被恶意的 `report.db` 指到文件夹外面，改星级时仍会搬动那个文件。这是旧行为，牵涉搬文件的主流程，没有放进这次改动。

审查另外列出的小问题，留到以后：
- 自带的 ExifTool 存在但跑不起来（例如被杀毒软件拦截）时，完整 EXIF 页仍提示用命令安装，装了也没用，应改成「请重新安装 SuperPicky」。
- 引擎单独放在很浅的目录（如 `C:\引擎\`）且没有环境变量时，`core/exiftool_locator.py:41` 会报 `IndexError`。正常安装不受影响。
- 超过 2.56 亿像素的 TIFF / PNG 不再显示预览，这是任务 0 的安全限制，会影响看超大接片的人。
