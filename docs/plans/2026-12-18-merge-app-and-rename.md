# 开发文档：Birdsville 代码并入 SuperPicky 仓库 + 改名 SuperPicky（5.0）

- 日期：2026-12-18
- 执行：Antigravity；审核：Claude
- 仓库：**SuperPicky2026**（`~/Documents/JamesAPPS/SuperPicky2026`），从 `sp5` 开新分支 `feat/superpicky-app`。
- 交付记录：`docs/DELIVERY-2026-12-18-merge-app-and-rename.md`（本仓库）。

---

## 0. 先读这一节：背景与已定结论

用户已拍板（2026-12-18）：

1. **5.0 只有一个产品：SuperPicky。** 名字、图标、官网（superpicky.app）都是 SuperPicky。Birdsville 以后只是用户自己的小软件，在原仓库里各走各的，**不和 SuperPicky 同步修改**。
2. **包标识用 SuperPicky 4.x 的 `com.jamesphotography.superpicky`。** 5.0 会覆盖安装 4.x 的 `/Applications/SuperPicky.app`。
3. **Birdsville 的代码搬进本仓库的 `app/` 目录，保留全部提交历史。** 以后 5.0 外壳只在本仓库开发。
4. **Birdsville 现有功能先全部保留**，这次只改名，不删功能。
5. **Birdsville 自己的旧数据不迁移**（`~/Library/Application Support/com.birdsville.app/` 里的缩略图缓存、鸟种统计库、界面设置）。改包标识后 5.0 用新的目录，从零开始，这是预期行为。选片设置在 `~/Library/Application Support/SuperPicky/advanced_config.json`，引擎按名字找，自然沿用。

### 开工条件

- Birdsville 仓库的 `feat/polish-batch1`（界面收尾第一批）**已经审核通过并合进 Birdsville `main`**。没合就先停下来问负责人。并库只搬 Birdsville `main`。
- 并库之后，Birdsville 仓库里的东西**不再搬过来**。如果搬完后又发现 Birdsville `main` 有新提交，停下来问，不要自己再合一次。

### 本任务不做（不要碰）

- **签名、公证、CI、Windows 安装包（Inno Setup）**：由 Claude 做。Birdsville 的 `.github/workflows` 搬过来后删掉（见 1.3），CI 由 Claude 移植。
- **界面文案里把 SuperPicky 当成「另一个程序」的说法**（例如「使用 SuperPicky 选片」「这台电脑上的 SuperPicky 版本较旧」，三种语言共约 45 条）：要整体重写，文案由 Claude 另写一份文档，这次**不动**。本任务只改「Birdsville」这个名字（第 2.2 节列出的那几条）。
- **照片文件夹里的隐藏文件名不改**：`.birdsville/aesthetics.db`（`aesthetics.rs:17`）、`.birdsville-batch.json`（`staging.rs:15`）、`*.birdsville-tmp`（`replace.rs:28`）、`folders.rs:233` 对 `.birdsville` 的隐藏，以及拖放 MIME `application/x-birdsville-*`（`FolderPanel.tsx:120-121`）。理由：这些是用户照片文件夹里看不见的内部文件，Birdsville 小软件还会读写同样的文件夹，改名需要迁移且没有收益。
- **代码注释里的 Birdsville 不用改**（约 90 处），不要为了改名做大面积改动。
- **地名「Birdsville」不是产品名**，不能改：`crates/bv-xmp/src/meta.rs:1048/1122`、`src-tauri/src/ingest.rs:2352`、`src/metadata/presets.test.ts:95/98` 里的 `Birdsville` 是澳大利亚的小镇，是测试用的地点数据。
- 内部 crate 名 `bv-*`、`src/` 里 `bv` 前缀的标识符不改。
- 版本号不改（`tauri.conf.json` / `package.json` 的 `0.3.2` 保持；5.0 版本号由 Claude 在打包时统一定）。
- Python 侧的 `core/birdsville_launcher.py`（4.x 主窗口打开 Birdsville 用）不动；Qt 界面的去留以后另定。
- 识鸟面板、鸟名查询、LR 插件。

---

## 1. 第一部分：并库（保留历史）

### 1.1 已经核实过的事实

Claude 已在临时副本上完整试过这套做法（2026-12-18，Birdsville `main` = `a250e99`，SuperPicky `sp5`）：

- 用 `git filter-repo --to-subdirectory-filter app` 把 Birdsville 的历史整体改写到 `app/` 下，再在 SuperPicky 里 `git merge --allow-unrelated-histories`：**零冲突**，214 个 Birdsville 提交全部进来，`git log -- app/src-tauri/src/launch_open.rs` 能看到原来的提交。
- 不要用 `git subtree add`：试过，历史虽然在，但 `git log -- app/<文件>` 只能看到一个「Add app/」提交，查历史不方便。
- 本仓库的 `.gitignore` 规则没有命中任何 Birdsville 已跟踪的文件（`git ls-files -ci --exclude-standard app` 为空）。
- 两边都是 AGPL-3.0，`app/LICENSE` 保留即可。

### 1.2 步骤（严格按顺序）

**绝对不要在 `~/Documents/JamesAPPS/Birdsville` 这个工作目录里运行 `git filter-repo`**，它会改写整个仓库的历史。只在一份新克隆上做。

```bash
# 1) 临时目录 + 临时装 filter-repo（不装到系统里）
WORK=$(mktemp -d)
python3 -m venv "$WORK/fr" && "$WORK/fr/bin/pip" install -q git-filter-repo

# 2) 新克隆 Birdsville（--no-local 保证是独立副本），只改写副本
git clone --no-local ~/Documents/JamesAPPS/Birdsville "$WORK/bv"
cd "$WORK/bv" && git checkout main
git log --oneline -1            # 记下这个 hash，写进交付记录
PATH="$WORK/fr/bin:$PATH" git filter-repo --to-subdirectory-filter app --force
ls                               # 只应看到 app/

# 3) 在 SuperPicky 里合并
cd ~/Documents/JamesAPPS/SuperPicky2026
git status                       # 必须干净
git checkout sp5 && git checkout -b feat/superpicky-app
git remote add bv-import "$WORK/bv"
git fetch bv-import main
git merge --allow-unrelated-histories --no-ff bv-import/main \
  -m "merge: 并入 Birdsville 外壳代码到 app/（保留历史，来源 Birdsville main <hash>）"
git remote remove bv-import
```

合并提交信息里的 `<hash>` 换成步骤 2 记下的 Birdsville 原始 hash（改写前的）。

### 1.3 合并后的整理（一个单独提交）

1. 删掉 `app/.github/`（GitHub 只认仓库根目录的 `.github/`，放在 `app/` 里不会运行，留着只会让人误会）。
2. `tests/test_exit_shutdown.py:25` 的 `_SKIP_DIRS` 加上 `"app"`。原因：这个测试用 `REPO_ROOT.rglob("*.py")` 扫全仓库，并库后会扫进 `app/node_modules`、`app/target`（几十万个文件，可能有第三方 .py），又慢又可能误报。加完先在装了 `node_modules` 的情况下跑一次这个测试确认不慢。再全仓 `grep -rn "rglob\|os.walk" tests conftest.py`，确认没有别的测试扫整个仓库根目录；有的话同样排除 `app`，并在交付记录里列出。
3. 仓库根目录的 `CLAUDE.md` 和 `AGENTS.md` 各加一小节「5.0 外壳 `app/`」（中英双语，照本文件风格），内容只写这几点：
   - `app/` 是 SuperPicky 5.0 的外壳（Rust + Tauri + React），2026-12 从 Birdsville 并入，保留历史；外壳自己的约定见 `app/CLAUDE.md`。
   - 外壳的命令都在 `app/` 里运行：`pnpm install`、`pnpm test`、`pnpm build`、`cargo test`、`pnpm tauri build --debug --bundles app`。
   - Python 测试的扫描类代码必须排除 `app/`。
   - Birdsville 原仓库不再同步。
4. `app/CLAUDE.md` 顶部加一行说明：本目录是 SuperPicky 5.0 的外壳，产品名是 SuperPicky，旧文中的 Birdsville 指的是这份代码的前身。其余内容不改。

### 1.4 第一部分自检

- `git log --oneline -- app/src-tauri/src/launch_open.rs` 能看到原 Birdsville 的提交（不只是合并提交）。
- `git ls-files app | wc -l` 等于 Birdsville `main` 的 `git ls-files | wc -l` 减去 `.github` 里的文件数。
- `cd app && pnpm install && pnpm test && pnpm build`、`cd app && cargo test`：结果和在 Birdsville 仓库里跑的一样（测试数写进交付记录）。
- 仓库根目录 `python3 -m pytest -q`（系统 python3，**不要用 `.venv`**，一次只跑一轮）全绿。

---

## 2. 第二部分：改名 SuperPicky

以下路径都相对 `app/`。

### 2.1 身份（会影响包、目录、可执行文件名）

| 文件 | 改什么 |
|---|---|
| `src-tauri/tauri.conf.json` | `productName` → `"SuperPicky"`；`identifier` → `"com.jamesphotography.superpicky"`；`app.windows[0].title` → `"SuperPicky"` |
| `src-tauri/Cargo.toml` | `[package] name` → `"superpicky"`；`[lib] name` → `"superpicky_lib"` |
| `src-tauri/src/main.rs:5` | `birdsville_lib::run()` → `superpicky_lib::run()` |
| `Cargo.lock` | 不要手改，`cargo build` 后自动更新，连同改动一起提交 |
| `package.json` | `"name"` → `"superpicky"` |
| `index.html:6` | `<title>` → `SuperPicky` |

改完后 macOS 包会变成 `SuperPicky.app/Contents/MacOS/superpicky`（可执行文件名跟 Cargo 包名走）。`src-tauri/src/superpicky_run.rs:1137-1149` 的测试路径 `Birdsville.app` / `birdsville` / `Birdsville.exe` 改成 `SuperPicky.app` / `superpicky` / `SuperPicky.exe`（`bundled_engine_path` 本身只按相对位置算，不依赖名字，这里只是让测试数据和实际一致）。

### 2.2 界面上能看到的名字

| 位置 | 现在 | 改成 |
|---|---|---|
| `src/App.tsx:2290` 顶栏文字 | `Birdsville` | `SuperPicky` |
| `src/SettingsWindow.tsx:84` 关于页 | `Birdsville {version}` | `SuperPicky {version}` |
| `App.tsx` 里的 `APP_NAME` 常量（界面收尾第一批新加的，菜单「关于 / 隐藏 / 退出」用） | `"Birdsville"` | `"SuperPicky"`，并把这行从两段 import 中间挪到所有 import 之后（审核建议 3.2） |
| `src-tauri/src/lib.rs` macOS 应用菜单 `SubmenuBuilder::new(app, "Birdsville")` | `Birdsville` | `SuperPicky` |
| 三个语言文件 `app.name` | `Birdsville` | `SuperPicky` |
| 三个语言文件 `spRun.notInstalledBody`、`spRun.needsUpgradeBody` | 「重新安装 Birdsville」 | 「重新安装 SuperPicky」（en：`reinstall SuperPicky`；zh-TW：「重新安裝 SuperPicky」），其余字不动 |
| 三个语言文件 `aesthetics.dbOnlyNote`（具体段名以 grep 为准） | 写出了 `.birdsville/aesthetics.db` 路径 | 去掉路径。zh-CN：「评分只写入该目录下的隐藏数据库，不修改原图和 XMP；结束后自动卸载模型释放内存。」zh-TW：「評分只寫入該資料夾下的隱藏資料庫，不修改原圖與 XMP；結束後自動卸載模型釋放記憶體。」en：「Scores are stored only in a hidden database inside the folder (photos and XMP stay untouched). The model unloads automatically when done.」 |
| `src/export/watermarks.ts:146` 水印默认文字 | `© {year} Birdsville` | `© {year} SuperPicky` |

改完后，在 `src/`、`index.html`、`src-tauri/tauri.conf.json`、三个语言文件里 `grep -n "Birdsville"`，除了第 0 节说的地名测试数据之外不能再有结果。逐条贴进交付记录。

### 2.3 写进文件、给系统看的名字

| 位置 | 改成 |
|---|---|
| `crates/bv-xmp/src/lib.rs:222`、`crates/bv-xmp/src/meta.rs:395` 的 `x:xmptk="Birdsville"` | `x:xmptk="SuperPicky"`（相关测试的期望值一起改） |
| `src-tauri/src/pano/dng.rs:201` `"Birdsville Linear DNG"` | `"SuperPicky Linear DNG"` |
| `src-tauri/src/pano/dng.rs:406`、`:498`，`pano/pipeline.rs:842` 的 `"Birdsville"`（DNG Software 字段） | `"SuperPicky"` |
| `src-tauri/src/pano/pipeline.rs:830` `"Birdsville panorama | …"` | `"SuperPicky panorama | …"` |
| `src-tauri/src/camera_win.rs:161` WPD 客户端名 | `"SuperPicky"` |
| `src-tauri/src/lib.rs:558` 默认工作区 `~/Pictures/Birdsville` | `~/Pictures/SuperPicky` |
| `src-tauri/src/lib.rs:1603/1619` 取不到系统目录时的临时目录名 `birdsville` | `superpicky` |
| `scripts/embed-engine.sh` 用法说明和注释里的 `Birdsville.app` | `SuperPicky.app`（逻辑不改） |
| `pano/pipeline.rs:279`、`pano/frame_meta.rs:338`、`pano/toolchain.rs:243` 临时目录前缀 `birdsville-` | `superpicky-` |

测试里的字节串（`aesthetics.rs:553` 的 `hello-birdsville`、`ingest.rs:2092`）和 `launch_open.rs:173` 的 `argv[0]` 可以不改，改了也没关系；以测试仍然通过为准。

### 2.4 图标

- 用本仓库的 `img/icon.png`（1024×1024，就是 4.x 的 SuperPicky 图标）生成整套图标：在 `app/` 里运行 `pnpm tauri icon ../img/icon.png`。
- 生成后，`src-tauri/tauri.conf.json` 的 `bundle.icon` 列出的 5 个文件（`32x32.png`、`128x128.png`、`128x128@2x.png`、`icon.icns`、`icon.ico`）必须都换成新的。`tauri icon` 额外生成的 iOS / Android / Windows Store 图标**不要提交**，删掉，只保留 `src-tauri/icons/` 里原有的那 7 个文件。
- `app/assets/logo-*.svg`（Birdsville 的 logo，目前只有 README 用）不动。

### 2.5 测试

- 新增 `app/src/branding.test.ts`：
  - 读 `src-tauri/tauri.conf.json`，断言 `productName === "SuperPicky"`、`identifier === "com.jamesphotography.superpicky"`、窗口标题为 `SuperPicky`。
  - 三个语言文件 `app.name === "SuperPicky"`；所有文案值里都不含 `Birdsville` 和 `.birdsville`。
- Rust 侧原有测试按 2.3 改期望值，不要删测试。

---

## 3. 验证

### 3.1 自动检查

- `app/`：`pnpm test`、`pnpm build`、`cargo test`、`cargo clippy --all-targets -- -D warnings`（保持 0 警告）。
- 仓库根目录：`python3 -m py_compile tests/test_exit_shutdown.py`；`python3 -m pytest -q` 全绿。

### 3.2 真机检查（macOS 调试版）

**注意：调试版现在叫 `SuperPicky.app`，包标识和你电脑上 `/Applications/SuperPicky.app`（4.x）一样。**

- **绝对不要**把调试版拷进 `/Applications`，也不要用 `open -a SuperPicky`（系统可能打开 4.x）。只用完整路径打开：`open app/target/debug/bundle/macos/SuperPicky.app`。
- 测完后不用删调试版，但在交付记录里写明它的位置。

步骤：

1. `cd app && pnpm tauri build --debug --bundles app`。
2. 放内置引擎：`scripts/embed-engine.sh target/debug/bundle/macos/SuperPicky.app ~/Documents/JamesAPPS/engine-builds/SuperPickyEngine-4.7.0RC2-0f20a427/SuperPickyEngine`（只读使用这个目录，不要改它）。
3. 打开后逐项确认并写进交付记录：
   - 程序坞 / 应用切换器里的图标是 SuperPicky 图标，名字是 SuperPicky；窗口标题、顶栏文字、关于页、macOS 应用菜单（关于 / 隐藏 / 退出）都是 SuperPicky。
   - `ls ~/Library/Application\ Support/com.jamesphotography.superpicky/`、`ls ~/Library/Caches/com.jamesphotography.superpicky/` 出现了新数据（缩略图缓存等）；`~/Library/Application Support/com.birdsville.app/` **没有被改动**（修改时间不变）。
   - 设置 → SuperPicky 选片：显示的值和 4.x 设置一致（读的是同一个 `advanced_config.json`）。**只看，不要改设置。**
   - 关于页体检通过（内置引擎能用）。
   - 用一个**照片副本**文件夹跑一次选片，完成后网格、星级、连拍堆叠正常。
4. 只用照片副本，不要碰原始照片。

---

## 4. 禁止事项

- 不在 Birdsville 工作目录里运行 `git filter-repo` / `git subtree` / 任何改写历史的命令；不修改、不推送 Birdsville 仓库。
- 不改第 0 节「不做」里列的任何东西（照片文件夹里的隐藏文件名、拖放 MIME、地名测试数据、`bv-*` crate 名、版本号、文案里的 SuperPicky 说法）。
- 不新增 npm / cargo / pip 依赖（`git-filter-repo` 只装在临时 venv 里，不进任何依赖文件）。
- 不提交 `app/node_modules`、`app/target`、`app/dist`、引擎产物、额外生成的平台图标。提交前看 `git status`。
- 不改 Python 业务代码（本任务在 Python 侧只允许改 `tests/test_exit_shutdown.py` 和第 1.3 步查出的扫描类测试、`CLAUDE.md`、`AGENTS.md`）。
- 不顺手重排、格式化无关文件。
- 不推送，不合并到 `sp5` / `master`，不打 tag。

## 5. 交付方式

`feat/superpicky-app` 上的提交顺序：

1. 本开发文档（单独一个提交）。
2. 合并提交（1.2）。
3. 合并后整理（1.3）。
4. 改名：身份（2.1）。
5. 改名：界面与写入文件的名字（2.2、2.3）。
6. 图标（2.4）。
7. 测试（2.5，也可以并进 4/5 里对应的提交）。
8. 交付记录。

交付记录写：Birdsville 原始 hash；每个提交 hash 和改了哪些文件哪几行；1.4、3.1 各命令结果（测试数）；3.2 每一项看到的结果；2.2 的 grep 结果；做不到或偏离本文档的地方单独列出并说明原因。

## 6. 审核清单（Claude 逐条核对）

1. 历史：`git log -- app/<任意老文件>` 能看到 Birdsville 原提交；合并提交写了原始 hash；Birdsville 仓库未被改动（`git -C ~/Documents/JamesAPPS/Birdsville log -1` 与交付记录一致、工作区无新改动）。
2. `app/.github` 已删；扫描类测试已排除 `app`；`CLAUDE.md` / `AGENTS.md` / `app/CLAUDE.md` 的说明准确、双语。
3. 2.1 身份四处一致：`productName`、`identifier`、窗口标题、Cargo 包名 / lib 名；`.app` 里的可执行文件是 `superpicky`。
4. 2.2 的 grep 只剩地名测试数据；第 0 节列出的「不改」项一项都没被改。
5. 2.3 每一处已改，Rust 测试期望值同步，没有删测试。
6. 图标：只换了原有 7 个文件，没有多余平台图标进库。
7. `pnpm test`、`pnpm build`、`cargo test`、`cargo clippy`、全量 pytest 全绿，clippy 0 警告。
8. 真机：3.2 每项都有结果；`com.birdsville.app` 目录未被改动；没有往 `/Applications` 拷东西。
