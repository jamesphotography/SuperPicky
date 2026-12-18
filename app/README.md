# Birdsville

A fast, cross-platform RAW browser for bird and wildlife photographers — built for
"speed picking" thousands of burst shots without waiting for Lightroom.

快速、跨平台的 RAW 看图选片工具，为鸟类和野生动物摄影师打造：几千张连拍，打开即看，不用等 Lightroom 生成预览。

> **Status: in active development, usable for daily culling on macOS.** Windows builds are produced by CI but less tested.
> 开发中，macOS 上已可日常选片使用；Windows 由 CI 打包，测试较少。

📖 **使用帮助 / User guide (Chinese)：[`docs/使用帮助.md`](docs/使用帮助.md)**

## Why it's fast

Birdsville never decodes RAW sensor data when the camera already embedded a big enough JPEG.
It parses NEF, CR3, ARW, RAF, ORF and DNG containers itself and reads only the preview it needs.
On an M3 Max, a 14,680-file folder shows its grid in under 200 ms and scrolls at 60 fps.

## The name / 名字由来

Birdsville is a small outback town in the far south-west of Queensland, Australia, on the edge
of the Simpson Desert, home to only about a hundred people. The name is said to come from the
flocks of birds early settlers saw along the Diamantina River. The dirt road that runs south from
the town across the desert to South Australia is the famous Birdsville Track.

I live and photograph birds in Australia and wanted a name with an Australian feel. Next year I
plan to drive the Birdsville Track to photograph the desert's grasswrens: small birds that hide in
the dunes and scrub, quick and hard to find, and that take patience and good tools to photograph.
The app is named after the town, in the hope that it is like that road: light, dependable, and
made to take into the field.

Birdsville（伯兹维尔）是澳大利亚昆士兰州西南角的一个内陆小镇，在辛普森沙漠边上，常住人口只有一百来人。据说镇名来自早年拓荒者在迪亚曼蒂纳河一带看到的大量鸟群，「鸟的小镇」由此得名。从这里往南穿过荒漠、通到南澳的那条土路，就是有名的 Birdsville Track。

我在澳洲生活和拍鸟，一直想用一个有澳洲味道的名字。明年计划去走一趟 Birdsville Track，去拍荒漠里的草鹩莺。这种小鸟藏在沙丘和灌丛里，又快又难找，拍它要耐心，也要好的工具。这个软件就以这个小镇命名，也希望它像那条路一样：轻装、可靠，适合带着去野外。

## Stack

Rust core (`crates/bv-preview`) · Tauri 2 · React 19 + TypeScript.
Design notes (Chinese): [`docs/Design.md`](docs/Design.md) · progress: [`docs/PROGRESS.md`](docs/PROGRESS.md).

## Building

```bash
brew install jpeg-turbo          # native dependency (turbojpeg via pkg-config)
pnpm install
pnpm tauri dev
cargo test                       # sample-based tests skip if samples/ is missing
```

## License

[AGPL-3.0-or-later](LICENSE). UI code may be adapted from
[RapidRAW](https://github.com/CyberTimon/RapidRAW) (AGPL-3.0); such files say so in their header.
