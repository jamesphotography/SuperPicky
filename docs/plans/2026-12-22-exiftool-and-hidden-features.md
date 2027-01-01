# 5.0 正式版前改动：ExifTool 单份共用 + 隐藏接片与风光美学

- 日期：2026-12-22
- 基线：`sp5` 分支，提交 `f7fcb01`
- 建议放到：仓库 `docs/plans/2026-12-22-exiftool-and-hidden-features.md`
- 建议分支：`feat/sp5-exiftool-hidden-features`
- 说明：问题由读代码得出，未在真机上复现。下文行号以基线提交为准，动手前先按函数名核对。

## 修订（2026-12-22，核对代码后；与下文冲突时以本节为准）

- **时间**：用户已定，本文三个任务都在 **rc1 之前**做，直接在 `sp5` 上，由 Claude 实现。步骤见 `2026-12-22-exiftool-and-hidden-features-impl.md`。
- **第二节的复现步骤作废**：开发机的 `/usr/local/bin/exiftool` 还有一份，`brew unlink` 后仍能找到，会误判。`find_exiftool()` 不查应用内部，读代码即可确认；修好后在没装过 ExifTool 的机器上验收。
- **CI 要断言路径**：引擎的查找最后会退回 PATH，只看 doctor 的 ok 会掩盖漏打包。安装后必须确认 doctor 报告的就是安装目录里那份。
- **文件位置**：`FolderPanel.tsx`、`GridPanel.tsx`、`InfoPanel.tsx` 都在 `app/src/panels/`。
- **`CREATE_NO_WINDOW`**：ffmpeg 和 ffprobe 都经过 `video_ffmpeg.rs` 的 `run()`，加这一处即可。

## 一、已经定下来的事

| 事项 | 决定 |
|---|---|
| ExifTool | 从引擎里搬到应用外壳，只留一份，看图端和引擎共用 |
| 接片（Hugin） | 5.0 隐藏，手动开启；不打包、不自动下载 |
| 风光美学（oMLX） | 同样隐藏，手动开启 |
| 开启方式 | 「设置 → 关于」连点版本号 7 次，实验室底部出现「高级」一栏 |
| 视频预览 | 5.0 仅 Mac 支持封面和悬停预览；Windows 不打包 ffmpeg，5.1 再说（任务 3） |

下面这件是建议，还没有最后拍板：纯看图版叫 SuperPicky View / 慧眼看图，5.0 发布后再做（见第七节）。

## 二、开工前：先确认问题存在（Mac，约 5 分钟）

```bash
which exiftool          # 有结果说明这台电脑装过，所以平时发现不了
brew unlink exiftool    # 暂时让系统找不到；如果不是用 brew 装的，跳过这种方法，换一台没装过的电脑测
```

完全退出 SuperPicky 再打开（它只在启动时找一次），打开一张**没选过鸟**的 RAW，按 F 看对焦框。

- 没有对焦框：问题坐实，按任务 1 修。
- 仍有对焦框：说明有漏看的路径，先停下来查清楚。

测完运行 `brew link exiftool`。

## 三、任务 1：ExifTool 搬到外壳

### 现状

- `app/src-tauri/src/exiftool.rs` 的 `find_exiftool()` 只查指定路径、PATH 和常见安装位置，不查应用内部。
- `SuperPicky_engine.spec` 把 ExifTool 打进引擎目录，只有引擎能用。
- 找不到时，`focus.rs` 的 `detect()` 直接返回 `None`，界面没有任何提示。
- 引擎里有两份各自独立的查找代码：`tools/exiftool_manager.py` 的 `_get_exiftool_path()` 和 `core/burst_detector.py` 的 `_find_exiftool()`。

### 目标位置

- Mac：`SuperPicky.app/Contents/Resources/exiftool/exiftool`（旁边是 `lib/`）
- Windows：`<安装目录>\exiftool\exiftool.exe`（旁边是 `exiftool_files\`）

### 1.1 打包

新增两个平台配置，Tauri 会按平台自动与 `tauri.conf.json` 合并。

`app/src-tauri/tauri.macos.conf.json`

```json
{
  "bundle": {
    "resources": {
      "../../exiftools_mac/": "exiftool/"
    }
  }
}
```

`app/src-tauri/tauri.windows.conf.json`

```json
{
  "bundle": {
    "resources": {
      "../../exiftools_win/": "exiftool/"
    }
  }
}
```

- 打包后确认原有资源（`species_ref.sqlite`、提示音、Lightroom 插件）都还在，没有被合并覆盖。
- 确认 Mac 包里的 `exiftool` 仍有可执行权限，子目录 `lib/` 结构完整。
- 从 `SuperPicky_engine.spec` 的 `all_datas` 删掉 ExifTool 那一项。

### 1.2 看图端（Rust）

在 `exiftool.rs` 增加：

```rust
/// ExifTool shipped with the app.
/// macOS: <App>.app/Contents/Resources/exiftool/exiftool
/// Windows: <install dir>\exiftool\exiftool.exe
pub fn bundled_exiftool_path(current_exe: &Path) -> Option<PathBuf> {
    let dir = current_exe.parent()?;
    if cfg!(target_os = "macos") {
        Some(dir.parent()?.join("Resources").join("exiftool").join("exiftool"))
    } else if cfg!(target_os = "windows") {
        Some(dir.join("exiftool").join("exiftool.exe"))
    } else {
        None
    }
}

/// The app's own copy; debug builds and tests fall back to the one in the repository.
pub fn own_exiftool() -> Option<PathBuf> {
    let bundled = std::env::current_exe().ok().and_then(|exe| bundled_exiftool_path(&exe));
    if let Some(p) = bundled.filter(|p| p.is_file()) {
        return Some(p);
    }
    if cfg!(debug_assertions) {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
        let rel = if cfg!(target_os = "windows") { "exiftools_win/exiftool.exe" } else { "exiftools_mac/exiftool" };
        return Some(root.join(rel)).filter(|p| p.is_file());
    }
    None
}
```

`find_exiftool()` 的顺序改为：用户指定路径 → `own_exiftool()` → PATH → 常见安装位置。`focus.rs` 和 `filter_index.rs` 已经调用它，会一起生效。

在 `superpicky_run.rs` 的 `engine_command()` 里，把路径传给引擎：

```rust
if let Some(p) = crate::exiftool::own_exiftool() {
    cmd.env("SUPERPICKY_EXIFTOOL", p);
}
```

选片、写回和常驻引擎都经过 `engine_command()`。`probe()` 自己建命令，但只查版本，不需要 ExifTool。

### 1.3 引擎端（Python）

新增 `core/exiftool_locator.py`：

```python
# -*- coding: utf-8 -*-
"""ExifTool 的唯一查找入口 / The one place that locates ExifTool."""
from __future__ import annotations

import os
import shutil
import sys
from pathlib import Path
from typing import Iterator

ENV_VAR = "SUPERPICKY_EXIFTOOL"


def _candidates() -> Iterator[Path]:
    is_windows = sys.platform.startswith("win")
    exe = "exiftool.exe" if is_windows else "exiftool"

    # 1. 外壳启动引擎时传入 / passed in by the shell
    override = os.environ.get(ENV_VAR, "").strip()
    if override:
        yield Path(override)

    # 2. 打包后的引擎：.../engine/SuperPickyEngine/SuperPickyEngine(.exe)
    #    往上三级就是 Contents/Resources（Mac）或安装目录（Windows）
    if getattr(sys, "frozen", False):
        yield Path(sys.executable).resolve().parents[2] / "exiftool" / exe
        return

    # 3. 源码运行：仓库里的那份 / running from source: the copy in the repo
    root = Path(getattr(sys, "_SUPERPICKY_APP_ROOT", Path(__file__).resolve().parents[1]))
    yield root / ("exiftools_win" if is_windows else "exiftools_mac") / exe


def find_exiftool() -> str:
    """返回 ExifTool 路径；都找不到时返回第一候选，便于报错 / Path, or the first candidate if none exists."""
    first = None
    for path in _candidates():
        first = first or path
        if path.is_file():
            return str(path)
    return shutil.which("exiftool") or str(first)
```

- `_get_exiftool_path()` 和 `_find_exiftool()` 都改成只调用 `find_exiftool()`。两个方法名保留，`core/doctor.py` 和其他代码还在用。
- 把 `core.exiftool_locator` 加进 spec 的 `hiddenimports`。
- 行为变化：源码运行时，`exiftool_manager.py` 原来优先用系统装的，现在统一优先用仓库里的。

### 1.4 CI 与签名

- `build-app-windows.yml` 的「Check engine」在装进外壳之前就单独测引擎，这时旁边没有 ExifTool。给这一步设置 `SUPERPICKY_EXIFTOOL`，指向仓库里的 `exiftools_win\exiftool.exe`。
- 安装后的检查**不要**设置这个变量，这样才能测到真实路径。
- `check_engine.py` 的 doctor 检查：确认 ExifTool 可用，安装后还要确认路径在安装目录内。
- 轻量更新包沿用同一个外壳，会自动带上新目录，仍要检查一次。
- Mac：ExifTool 是脚本，由整个 `.app` 的签名封存。以现有的严格验签和公证通过为准。

### 1.5 提示文字

「读取对焦距离」出错时，界面现在直接显示 `exiftool_not_found`。在 `App.tsx` 的 `handleLoadFocusDistances` 里换成三语文案，例如“ExifTool 无法启动，请重新安装 SuperPicky”。

### 验收

- [ ] 没装 ExifTool 的 Mac 和 Windows 上，未选过鸟的 RAW 能显示对焦框，完整 EXIF 页能打开。
- [ ] 同样的环境下，选片、连拍分组、写 XMP 正常。
- [ ] 安装包里只有一份 ExifTool，引擎目录里没有。
- [ ] 从 rc1 覆盖升级后一切正常（Windows 可能残留旧引擎里的那份，不影响使用）。
- [ ] 中文文件夹和中文文件名正常。

## 四、任务 2：隐藏接片与风光美学

### 2.1 设置项（`app/src/settings.ts`）

新增三项，默认都是 `false`：

| 设置 | 含义 |
|---|---|
| `advancedUnlocked` | 已连点版本号解锁 |
| `labPanorama` | 开启接片 |
| `labAesthetics` | 开启风光美学 |

实际生效条件是 `advancedUnlocked && 对应开关`。写成两个小函数统一判断，不要在各处重复拼条件。

### 2.2 入口

- `AboutSettingsPage.tsx`：版本号改成可点击。连点 7 次解锁，两次间隔超过 1.5 秒就重新计数。解锁后提示“已开启高级功能，请到实验室查看”。
- `LabsSettingsPage.tsx`：解锁后在底部显示「高级（需自行安装组件）」，包含：
  - 全景接片：打开时调用 `panoProbe()`，缺 Hugin 就显示安装方法。Windows 上不显示这一项。
  - 风光美学：打开时检查 oMLX，连不上就说明原因。服务地址、模型名和「立即卸载」从 `EditorsSettings.tsx` 移到这里。
  - 「重新隐藏」：三项全部设回 `false`。
- 美学评分正在运行时，不允许关闭它的开关，先提示取消任务。

### 2.3 接片要藏的位置

| 位置 | 文件 |
|---|---|
| 工具栏按钮 | `App.tsx`，`panoSupported && folder` 那段 |
| 右键 / 发送菜单 | `App.tsx` 传给 `SendMenu` 的 `onStitch` |
| 菜单命令 `panoStitch` | `App.tsx`，**现在没有检查平台，Windows 上按快捷键也会打开窗口**，一并补上 |
| 系统菜单「工具 → 全景拼接」 | `lib.rs` |

系统菜单的做法：建菜单时不加入这一项，新增命令 `set_pano_menu_visible(visible)`，需要时在「鸟名查询」后面插入，关闭时移除。要能重复调用而不会插入两次。快捷键 ⌘⇧P 会跟着菜单项一起消失。

### 2.4 风光美学要藏的位置

| 位置 | 文件 |
|---|---|
| 文件夹右键菜单 | `App.tsx` 传给 `FolderPanel` 的 `onRunAesthetics` |
| 文件夹树上的已评分标记 | `FolderPanel.tsx`，`node.aestheticsStatus` |
| 网格筛选栏和分数 | `GridPanel.tsx`、`Grid.tsx`，传入 `null` 即可 |
| 信息栏卡片 | `InfoPanel.tsx` |
| 设置里的 oMLX 选项 | `EditorsSettings.tsx`（移走） |

注意：

- 关闭时不调用 `loadAesthetics()`，但仍要执行 `setAeReadyGen(gen)`，否则依赖它的等待逻辑可能卡住。
- 关闭时把 `aeFilter` 重置为 `NO_AE_FILTER`，避免照片被看不见的筛选条件藏掉。
- 开启时如果已打开文件夹，立即加载一次。
- 不删除已有的 `.birdsville/aesthetics.db`。
- **不要动选鸟本身的美学分**（TOPIQ），那是另一个功能。

### 2.5 宣传文字（简、繁、英三份都改）

| 键名 | 处理 |
|---|---|
| `tour.step3Body` | 删掉接片那半句（首次引导会显示） |
| `tips.panoStitch` | 接片没开时，从 `HomeTipsBar.tsx` 的轮换里去掉 |
| `help.featPanoTitle`、`help.featPanoDesc`、`help.scPano` | 接片没开时，帮助页不显示 |
| `help.trackBrowseStep3` | 删掉接片部分 |
| `onboarding.browsePoint3` | 当前没有页面引用，可顺手删掉接片字样 |

`ChangeLog.md` 的 5.0.0 中英文说明，以及 `RELEASE_NOTES.md`（如有同样内容）都删掉接片。

### 验收

- [ ] 全新安装：任何菜单、工具栏、帮助、引导里都看不到接片和风光美学，⌘⇧P 没有反应。
- [ ] 连点 7 次后出现「高级」，两个开关仍是关的。
- [ ] 打开后功能与现在一致，重启后仍保持。
- [ ] 「重新隐藏」后立刻全部消失，不用重启。
- [ ] 打开有 `aesthetics.db` 的文件夹：关闭时不显示分数，照片数量正确。

## 五、任务 3：视频预览 5.0 仅限 Mac

Windows 上的视频封面和悬停 12 帧预览依赖用户自己装的 ffmpeg，普通用户基本没有。5.0 不打包 ffmpeg，只把说法和界面改清楚。Windows 上视频仍会列出，可以移动、整理，用系统播放器打开。

1. 非 Mac 平台的文案（简、繁、英）：`onboarding.browsePoint1`、`help.featBrowseDesc` 换成不含「12 帧」的版本，`tips.videoSkim` 不进入 `HomeTipsBar.tsx` 的轮换。
2. 没有封面的视频，在网格（`Grid.tsx`）和单张视图（`Loupe.tsx`）里显示视频图标和文件名，不要像加载失败。
3. `ChangeLog.md` 中英文注明：视频封面和悬停预览目前仅限 Mac。
4. 现有 ffmpeg 代码保留，已装 ffmpeg 的用户照常能用。Windows 上启动它时加 `CREATE_NO_WINDOW`，避免闪黑窗口。

### 验收

- [ ] 没装 ffmpeg 的 Windows：视频格子有图标和文件名，能打开、移动；界面里没有「12 帧」字样。
- [ ] Mac：视频封面和悬停预览与现在一致。

## 六、测试与执行顺序

1. 先做任务 1，单独提交。
2. 再做任务 2，单独提交。
3. 最后做任务 3，单独提交。
4. 重新打包引擎和两个平台的安装包，在干净环境里走一遍验收清单。

必须新增的测试：

- Rust：`bundled_exiftool_path` 的路径（按当前平台断言）；自带的优先于 PATH。
- Python：环境变量优先、打包后的相对路径、源码运行三种情况；两个旧方法返回同一路径。
- 前端：非 Mac 平台不出现「12 帧」文案。
- 前端：未解锁时两个功能都算关闭；连点计数和超时重置；旧设置升级后默认隐藏。

全部跑完：

```bash
python3 -m pytest -q
cd app
cargo clippy --all-targets -- -D warnings
cargo test
pnpm test
npx tsc --noEmit
```

现有测试在找不到 ExifTool 或 ffmpeg 时会自动跳过，仍算通过。改完后，Mac 和 Windows 上的 ExifTool 测试应该真正运行，请在输出里确认没有 `skip: exiftool not installed`。

## 七、5.0 之后再做

- **看图版**：同一仓库加构建开关，不带引擎；独立的应用 ID 和更新通道。打开选过鸟的文件夹时提醒，因为没有引擎就无法同步 `report.db`。任务 1 完成后，它直接就有 ExifTool。
- **接片转正**：做成按需下载。Mac 需自行打包、签名那 7 个 Hugin 工具；Windows 还要补 `.exe` 查找和 RAW 解码。
- **Windows 视频预览（5.1）**：自带 ffmpeg。现成的 `ffmpeg.exe` 解压后约 105 MB，压缩后约 39 MB；最好自己编译精简版，并去掉对 `ffprobe` 的依赖，改用 ffmpeg 读时长。
- **地图**：用户多了以后，换掉 OpenStreetMap 的公共服务。

## 八、可以直接贴给 Claude Code 的开工指令

```text
请先读根目录 CLAUDE.md、app/CLAUDE.md 和 docs/plans/2026-12-22-exiftool-and-hidden-features.md。
从最新的 sp5 新建分支 feat/sp5-exiftool-hidden-features，做任务 1、2、3，不做第七节。
三个任务各自一个提交。行号可能已变，以函数名为准；发现与方案不符的地方先告诉我，不要自行扩大范围。
按方案补测试并跑完第六节的全部命令，贴出结果和跳过的测试。
最后写 docs/DELIVERY-2026-12-22-exiftool-and-hidden-features.md，列出改动文件和需要我真机验证的项目。
不要推送，不要打包发布。
```
