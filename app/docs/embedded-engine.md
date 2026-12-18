# Birdsville 内置 SuperPicky 引擎开发说明

Birdsville 运行时直接调用内置在应用包里的 SuperPicky 引擎，不再从设置界面读取外部 SuperPicky 路径或前置参数。引擎版本与所需能力由仓库根目录的 `engine.lock.json` 锁定。

## 引擎在应用包中的固定位置

- macOS：`Birdsville.app/Contents/Resources/engine/SuperPickyEngine/SuperPickyEngine`
- Windows：`<安装目录>\engine\SuperPickyEngine\SuperPickyEngine.exe`

## 三种开发与验证方式

### 1. 源码引擎（日常开发，调试版）

在调试版（`debug_assertions` 开启）中，可以通过环境变量 `SUPERPICKY_ENGINE` 和 `SUPERPICKY_ENGINE_ARGS` 指向本地 SuperPicky 源码：

```bash
SUPERPICKY_ENGINE=python3 \
SUPERPICKY_ENGINE_ARGS="$HOME/Documents/JamesAPPS/SuperPicky2026/main.py --cli" \
pnpm tauri dev
```

如果要对已构建好的调试版 `.app` 覆盖源码引擎，**不要**用 `open Birdsville.app`（`open` 不会继承当前 shell 的环境变量），应直接运行包内二进制：

```bash
SUPERPICKY_ENGINE=python3 \
SUPERPICKY_ENGINE_ARGS="$HOME/Documents/JamesAPPS/SuperPicky2026/main.py --cli" \
target/debug/bundle/macos/Birdsville.app/Contents/MacOS/birdsville
```

### 2. 内置引擎（打包验证，macOS）

引擎不走 Tauri 的 `bundle.resources`（会展开符号链接破坏 `Python.framework`），而是在构建完 `.app` 后使用 `scripts/embed-engine.sh` 通过 `ditto` 放入包内并重新做 ad-hoc 签名：

```bash
pnpm tauri build --debug --bundles app
scripts/embed-engine.sh \
  target/debug/bundle/macos/Birdsville.app \
  ~/Documents/JamesAPPS/engine-builds/SuperPickyEngine-5.0.0-rc1-9d2c0550/SuperPickyEngine
open target/debug/bundle/macos/Birdsville.app
```

脚本会自动校对 `engine.lock.json` 中的 `version`、`api` 与 `required_capabilities`，校验符号链接与文件数量，完成 ad-hoc 重签并运行包内 `doctor --jsonl` 体检。

### 3. 正式版行为

正式版（非 `debug_assertions` 构建）**完全忽略** `SUPERPICKY_ENGINE` 和 `SUPERPICKY_ENGINE_ARGS`，始终只使用包内固定位置的内置引擎。如果内置引擎缺失或无法启动，界面会提示重新安装 Birdsville。
