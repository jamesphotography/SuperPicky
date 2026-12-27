# Mac App Store 上架可行性调研

- 日期：2026-12-25
- 对象：SuperPicky 5.0 Mac 版（Tauri 外壳 + PyInstaller 引擎）
- **决定：暂不上架，继续通过官网和 GitHub 发布。**

## 结论

技术上可行，主要障碍是授权。现有的 Developer ID 签名和公证只适用于官网分发；商店版要另用证书、开启沙盒，并通过人工审核。

## 授权障碍

FSF 认为 App Store 条款给用户附加了限制，与 GPL / AGPL 冲突。免费、开源都不能绕开。以下是对条款的理解，不是法律意见。

| 涉及方 | 问题 | 办法 |
|---|---|---|
| 本项目代码 | AGPL-3.0 | 版权人可加 App Store 例外（Nextcloud iOS 有类似声明） |
| 外部贡献者 | 选片核心代码里有他们的提交 | 逐个征得同意，或重写相关部分 |
| YOLO 模型（Ultralytics） | AGPL-3.0，最难 | 书面许可、企业授权，或换模型 |
| BirdTrace 模型 | CC BY-NC 4.0，且不许附加限制或技术保护（2(a)(5)） | 请作者书面同意 |
| RapidRAW | `app/src/styles.css`、`app/src/ui/` 下 `Button.tsx`、`SegmentedControl.tsx`、`Switch.tsx` 参考了它的样式（AGPL-3.0） | 重写，或征得同意 |

## 沙盒实测

环境：macOS 27.3.1、Apple 芯片、已安装的 5.0.0。做法：最小沙盒父进程启动引擎，引擎带 `app-sandbox` + `inherit` 权限，使用临时（ad hoc）签名。

| 项目 | 结果 |
|---|---|
| `version` / `doctor` | 通过 |
| ExifTool 13.66（系统自带 Perl） | 可运行 |
| 中文文件夹里 1 张 JPG 完整选片（容器目录内） | 成功 |
| 处理未授权的文件夹 | 被拒绝，符合预期 |
| 用户授权文件夹后，新启动的子进程写入 | 成功 |
| 用户授权文件夹**之前**已启动的子进程写入 | 成功，常驻引擎的架构可以保留 |
| `diskutil`、`osascript`（仅算式）、`open`、`caffeinate` | 可启动 |
| Homebrew 的 `ffmpeg` | 无法启动 |

后两项文件夹授权测试用的子进程是 `/bin/sh`，不是引擎本身。

**没有测试**：完整界面、RAW、存储卡、NAS、相机导入、照片 App 导入、截图识鸟、正式商店签名、TestFlight、苹果审核。

## 如果以后要做

1. 先解决授权。YOLO 或 BirdTrace 谈不下来，就要先换模型。
2. 申请 Apple Distribution 与 Mac Installer Distribution 证书、Mac App Store 描述文件，单独建 CI。
3. 用安全书签（security-scoped bookmarks）记住文件夹授权，涉及收藏夹、最近目录和多目录选片。
4. 去掉自带的更新检查，商店版只能走商店更新（审核指南 2.4.5(vii)）。
5. Lightroom 插件改为用户手动安装。
6. 隐藏或改做依赖外部 ffmpeg、Hugin 的功能（Hugin 未实测，预计同样受限）。
7. 验证照片 App 导入和截图识鸟，必要时改用苹果的接口。
8. 确认审核对系统自带 Perl 的态度；如在中国大陆区上架，先查 App 备案要求（本次未查）。
9. 保留官网版，商店版功能会少一些。

包体约 771 MB，远低于苹果的 Mac 应用上限（200 GB）。

## 资料

- [App Review Guidelines](https://developer.apple.com/app-store/review/guidelines/)（2.4.5、2.5.2、5.2.1）
- [Apple 包体上限](https://developer.apple.com/help/app-store-connect/reference/app-uploads/maximum-build-file-sizes/)
- [FSF：App Store 与 GPL](https://www.fsf.org/blogs/licensing/more-about-the-app-store-gpl-enforcement)
- [Nextcloud iOS 例外声明](https://github.com/nextcloud/ios/blob/master/COPYING.iOS)
- [Ultralytics 授权](https://www.ultralytics.com/license)
- [BirdTrace 模型页](https://huggingface.co/warden123/BirdTrace-FastViT-MA36-10K)
- [CC BY-NC 4.0 条款](https://creativecommons.org/licenses/by-nc/4.0/legalcode.en)
- [Tauri App Store 指南](https://v2.tauri.app/distribute/app-store/)
