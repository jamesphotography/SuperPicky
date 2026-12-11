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
