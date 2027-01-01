<p align="center">
  <img src="img/icon.png" width="96" alt="慧眼选鸟图标">
</p>

<h1 align="center">慧眼选鸟 SuperPicky</h1>

<p align="center">
  <b>智能鸟类摄影选片 · Mac 与 Windows · 开源免费</b><br>
  拍片一时爽，选片照样爽。
</p>

<p align="center">
  <a href="https://github.com/jamesphotography/SuperPicky/releases/latest"><img src="https://img.shields.io/github/v/release/jamesphotography/SuperPicky?label=release" alt="最新版本"></a>
  <img src="https://img.shields.io/badge/platform-macOS%20%7C%20Windows-lightgrey.svg" alt="平台">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-blue.svg" alt="许可证"></a>
</p>

<p align="center">
  <a href="https://superpicky.app/"><b>官网</b></a> ·
  <a href="https://superpicky.app/videos"><b>视频教程</b></a> ·
  <a href="https://superpicky.app/tutorial/"><b>图文教程</b></a> ·
  <a href="https://superpicky.app/faq.html"><b>常见问题</b></a> ·
  <a href="README.md"><b>English</b></a>
</p>

一趟拍回来三千张？选好文件夹，点开始选片。慧眼选鸟会在每张照片里找到鸟，看头部锐度、美学分和相机对焦点落在哪里，识别鸟种，给连拍分组、给飞版打标记，再评出一到三星。结果直接写进照片，导入 Lightroom 就能用。

5.0 是全新的应用：一个非常快的看图浏览器，选片功能就在里面。703 张尼康 Z9 RAW 的文件夹，不到 2 秒铺满第一屏；一路按住方向键，照片跟着手走。（在 M3 Max MacBook Pro 内置固态盘上实测。）

---

## 核心功能

| | |
|---|---|
| **看图快** | 几千张 RAW 的文件夹，直接用相机内嵌预览打开。网格、单张、并排对比，自动对准对焦点。[看视频](https://superpicky.app/videos#503) |
| **缩略图智能裁剪** | 网格缩略图自动放大到鸟，保证鸟头和整只鸟完整。只影响显示，不改照片。 |
| **智能评分** | 头部锐度 + 美学 → 1–3 星，最出色的再加精选旗标。 |
| **百里挑一** | 星级按本批名额分配（三星：新手 40% / 初级 30% / 大师 20%，可自定义）；开启识鸟时按鸟种分别分配，罕见鸟至少保住最好的一张。 |
| **对焦判定** | 读取 RAW 里的对焦点，判定精焦 / 合焦 / 失焦 / 脱焦。 |
| **识鸟** | BirdTrace 引擎，覆盖 10,000+ 鸟种，只在所选国家和区域的鸟种里比对。整批、单张、截图都能认。[看视频](https://superpicky.app/videos#506) |
| **飞鸟与连拍** | 自动标记飞版；一组连拍收成一格，不用再一张张比几十张差不多的照片。[看视频](https://superpicky.app/videos#505) |
| **全球罕见度** | 基于 GBIF 全球观察数据的 0–100 罕见度，加上 IUCN 保护等级，这趟最难得的鸟一排就到前面。 |
| **一次选多个文件夹** | 按顺序一个个选片；选过的文件夹只处理后来加入的照片。[看视频](https://superpicky.app/videos#508) |
| **直接接上 Lightroom** | 星级、精选旗标、颜色标签和鸟名写进照片或 XMP 边车；装上 Lightroom Classic 插件，可以在 Lightroom 里直接识鸟。[看视频](https://superpicky.app/videos#509) |
| **导入、重命名、导出** | 存储卡导入（可同时备份一份并回读校验）、批量重命名（可撤销）、快速导出、发送到修图软件。[看视频](https://superpicky.app/videos#510) |
| **实验室** | HTML 报告、eBird 清单、视频分析、鸟类统计（生涯鸟种）。默认关闭。 |

第一次用？先看 5.0 的 [视频教程](https://superpicky.app/videos)：每集半分钟左右，有中文版和英文版。

---

## 下载

从 **[superpicky.app](https://superpicky.app/#download)** 或 **[GitHub Releases](https://github.com/jamesphotography/SuperPicky/releases/latest)** 下载最新正式版。国内下载慢可以用官网上的“大陆加速”。

| 你的电脑 | 选哪个安装包 |
|---|---|
| 苹果芯片的 Mac（macOS 15 Sequoia 或更新） | Mac 版 `.pkg` |
| Windows 10 / 11 64 位 | Windows 版 `_setup.exe`，有没有显卡都用这一个 |
| Intel Mac | 请继续用 [4.6 系列](https://superpicky.app/downloads.html)，5.0 不支持 Intel Mac |

文件名里带 `update` 的是给应用内升级用的，第一次安装请下完整安装包。Windows 安装包暂未代码签名，如果 SmartScreen 拦截，点「更多信息 → 仍要运行」。

测试版在 [Releases](https://github.com/jamesphotography/SuperPicky/releases) 页面；日常使用建议用最新正式版。

---

## 用 AI 助手运行

在能运行终端命令的 AI 助手（如 Claude Code 或 Codex）中打开 SuperPicky 源码目录，替换下面的文件夹占位符，再粘贴这段提示词。助手必须能在本机访问源码和照片。[操作指南](SKILL.md) 介绍了命令行工作流程。

```text
请用慧眼选鸟 SuperPicky（https://github.com/jamesphotography/SuperPicky）对“<照片目录的绝对路径>”里的鸟类照片选片。先读源码目录下的 SKILL.md，使用项目的 Python 环境，并通过本机相应子命令的 --help 确认命令和参数。

先检查目录、已有结果和续跑检查点。写入前请先告诉我计划并等我确认；如果发现检查点，续跑或重跑前都要先问我。默认使用 XMP 边车，照片留在原处；不要写入内嵌元数据、移动或删除原片，也不要上传照片、元数据或报告。

如果我要求生成报告或导出 eBird 文件，请确认本地输出路径及所需的地点信息，不覆盖已有文件，也不要在线提交。经我确认执行后，请核对结果并汇报数量、失败项、实际改动和输出路径。
```

---

## 评分规则

4.5.0 起，星级由同一批照片互相比较得出，而不再比对固定分数：头部清晰度（锐度、眼睛和鸟喙的可见度、有鸟置信度）与美学换算成批内百分位后加权排序，再按配额定星。

| 星级 | 怎么得来 |
|---|---|
| ★★★ | 本批（或本鸟种）排名前 30%；新手 40% / 大师 20% |
| ★★ | 紧随其后的 30%；眼睛看不清、或连拍组三星已满的，也降到这里 |
| ★ | 排名其余的照片 |
| 淘汰 | 无鸟，或没过基本门槛；不参与排名，也不占配额 |

详见 [官网](https://superpicky.app/#rating)。

### 结果写在哪里

- **元数据**：星级、精选旗标、颜色标签写进 RAW 或 XMP 边车；标题 = 鸟种，描述 = 评分理由，城市 = 头部锐度，省份 = 美学分。
- **文件夹**：3★ → `<鸟种>/3star_excellent`，2★ → `<鸟种>/2star_good`，1★ → `Other_Birds/1star_average`，无鸟 / 淘汰 → `Other_Birds/0star_reject`。点**重置**可以全部恢复原样。
- **工作数据（`.superpicky` 文件夹）**：每个处理过的文件夹里都有一个隐藏的 `.superpicky` 文件夹，存放 `report.db`（评分、星级、鸟种、连拍分组，结果浏览器靠它重新打开文件夹而不必重新分析）和 `cache`（预览图与鸟的裁切图，占了大部分空间）。照片本身不会放在里面。删掉它不会丢失星级和鸟种名（已写进元数据），但之后要重新分析才能在结果浏览器里查看。

---

## 从源码运行

选片引擎是 Python（仓库根目录），应用本身是 Rust + Tauri + React（[`app/`](app/)）。

```bash
git clone https://github.com/jamesphotography/SuperPicky.git
cd SuperPicky
python3 -m venv .venv
source .venv/bin/activate        # Windows: .venv\Scripts\activate
pip install -r requirements_engine_lock.txt
python scripts/download_models.py
python superpicky_cli.py --help
```

运行应用需要 Rust、Node 24 和 pnpm。调试版会使用你源码目录里的引擎：

```bash
brew install jpeg-turbo          # macOS
cd app
pnpm install
SUPERPICKY_ENGINE="$PWD/../.venv/bin/python3" SUPERPICKY_ENGINE_ARGS="$PWD/../engine_main.py" pnpm tauri dev
```

命令行用法见 [CLI 操作指南](SKILL.md)。

---

## 开发团队

| 角色 | 成员 |
|---|---|
| 开发者 | [詹姆斯·于震 James Yu](https://github.com/jamesphotography)，澳籍华裔职业摄影师 |
| 模型训练 | [于若君 Jordan Yu](https://github.com/triple333sR9)：SuperEyes · SuperFlier |
| Windows 版本 | [小平](https://github.com/thp2024) · Lyapunov · [Oscar King](https://github.com/OscarKing888) |
| 模型移植与瘦身 | Jianwen Chen |

感谢所有 [赞助者](https://superpicky.app/sponsors.html)（首位个人赞助者：张钧涛），以及反馈问题、提供鸟种照片的朋友。

---

## 许可证

本软件以 **AGPL-3.0 License** 开源，详见 [LICENSE](LICENSE)。这意味着你可以免费下载、使用和修改；如果分发修改后的版本，也须以 AGPL-3.0 开源（通过网络提供服务同样适用）。

本项目使用：
- **YOLO11** by Ultralytics
- **[BirdTrace FastViT-MA36](https://huggingface.co/warden123/BirdTrace-FastViT-MA36-10K)** by Warden：鸟种识别，基于 [CC BY-NC 4.0](https://creativecommons.org/licenses/by-nc/4.0/) 许可
- **OSEA** by Sun Jiao (github.com/sun-jiao/osea)：鸟种类别表（识别模型本身已不再随包分发）
- **[SuperEyes (SuperBirdEye)](https://github.com/triple333sR9/SuperBirdEye)**、**[SuperFlier](https://github.com/triple333sR9/SuperFlier)** by [于若君 Jordan Yu](https://github.com/triple333sR9)
- **TOPIQ** by Chaofeng Chen et al.
- **[ExifTool](https://exiftool.org/)** by Phil Harvey
- **AviList**：AviList Core Team. 2025. AviList: The Global Avian Checklist, v2025. https://doi.org/10.2173/avilist.v2025，基于 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) 许可
