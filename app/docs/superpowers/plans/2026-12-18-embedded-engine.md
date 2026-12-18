# 开发文档：Birdsville 内置 SuperPicky 引擎（macOS，第一部分）

- 日期：2026-12-18
- 文档作者 / 审核：Claude（Claude Code）
- 执行：Antigravity
- 开发根目录：**Birdsville 仓库** `~/Documents/JamesAPPS/Birdsville`（全部改动都在这里）
- 引擎产物：Claude 已构建好的只读目录（见 4.1），**不进入、不改 SuperPicky 仓库**
- 工作分支：Birdsville 新建 `feat/embedded-engine`（从 `main` 的 `a1c18b3` 或更新处拉出），**不要直接提交到 main，不要推送**

---

## 0. 先读这一节：背景与已定结论

SuperPicky 5.0 = **一个产品**：Birdsville 当唯一外壳 + SuperPicky 的 Python 代码作为无界面「引擎」装在包里。用户只装一个 App，没有单独的 SuperPicky 4.x，也不需要另外下载任何东西。

以下结论已由产品负责人拍板，**不要改变，也不要重新讨论**：

1. **只用内置引擎。** 界面上删掉「SuperPicky 程序」路径和「前置参数」两个设置项。老用户设置里存过的路径**不迁移、直接忽略**。
2. **不保留「使用外部 SuperPicky」选项。** 开发时要接源码引擎，只能通过环境变量覆盖，而且只在调试版（`debug_assertions`）生效；正式版完全忽略该变量。
3. **版本一对一。** 每个 Birdsville 构建固定带一个引擎版本，用仓库里的 `engine.lock.json` 锁定。
4. 选片设置（`~/Library/Application Support/SuperPicky/advanced_config.json`）由引擎自己读写，内置引擎和 4.x 是同一个文件，**自动沿用，不需要处理**。

### 本任务**不做**（不要碰）

- 签名（Developer ID）、公证、DMG、CI 自动拉取引擎 —— 由 Claude / 负责人另做。
- Windows 打包（代码里要能编译、路径函数要给出 Windows 结果，但不做 Windows 安装包）。
- 改名为 SuperPicky、改包标识 `com.birdsville.app`。
- SuperPicky 仓库里的任何 Python 代码。
- 引擎命令行接口（参数、`--jsonl` 事件格式）。
- `report.db` 的写入逻辑（只有引擎写 `report.db`，Birdsville 只读，这条规则不变）。

---

## 1. 已经核实过的事实（写方案的依据）

| 事实 | 怎么核实的 |
|---|---|
| 引擎产物是一个目录 `SuperPickyEngine/`：可执行文件 `SuperPickyEngine` + `_internal/`（约 709 MB，其中模型 412 MB）。命令行参数与 `main.py --cli ...` 相同，**开头的 `--cli` 可省略**。 | SuperPicky sp5 `0f20a427`：`engine_main.py`、`SuperPicky_engine.spec` |
| `_internal/` 里有 **36 个符号链接**（如 `Python -> Python.framework/Versions/3.13/Python`、`libavcodec…dylib -> cv2/.dylibs/…`）。 | `find … -type l` |
| **用 Tauri 的 `bundle.resources` 复制引擎会把符号链接全部展开**：36 → 0，体积 709 MB → 766 MB。程序还能跑，但 `Python.framework` 结构被破坏，后面做 Developer ID 签名会出问题。 | 本机实测：`tauri build --debug --bundles app --config <追加 resources>` |
| **`ditto` 复制会保留符号链接**（36 → 36，体积不变）。 | 本机实测 |
| 把引擎用 `ditto` 放进已构建好的 `.app` 后，原来的 ad-hoc 签名失效（`codesign --verify` 报 *code has no resources but signature indicates they must be present*）；执行 `codesign --force --deep -s - <app>` 重新 ad-hoc 签名后：verify 通过、App 能启动、包内引擎 `doctor` 正常。 | 本机实测（调试版） |
| Tauri 的 `bundle.resources` 里列出的路径**不存在就构建失败**，所以不能把引擎写进 `tauri.conf.json`（否则开发机、CI 没有引擎时 `cargo test` / `tauri dev` 都会坏）。 | [tauri-utils resources.rs](https://docs.rs/crate/tauri-utils/2.3.0/source/src/resources.rs) |
| macOS 公证不会因为文件在 `Contents/Resources` 就免签：里面每个 Mach-O 都要签名，而且要由内向外签。 | [Apple 开发者论坛](https://developer.apple.com/forums/thread/724916)、[ActivityWatch 签名记录](https://timetobuildbob.github.io/blog/four-prs-to-sign-one-app)（这部分不在本任务内，只是解释为什么不用 Tauri resources） |

**结论（设计依据）：** 引擎**不经过** Tauri 的 resources 机制，而是在 `tauri build --bundles app` 之后，由脚本用 `ditto` 放进 `Birdsville.app/Contents/Resources/engine/SuperPickyEngine/`，再 ad-hoc 重签。运行时 Birdsville 在固定位置找引擎。

---

## 2. 现状（代码里和引擎有关的点）

所有引擎调用都经过一个入口，这是本任务改动的核心：

- `src-tauri/src/superpicky_run.rs`
  - `SuperPickyConfig { program, prefix_args, lang }`（约第 30 行）：前端每次调用都传这个结构。
  - `default_config()`（第 174 行）：现在默认指向 `/Applications/SuperPicky.app/Contents/MacOS/SuperPicky`（Windows 指向 `Program Files` / `LOCALAPPDATA`）。
  - `resolve_config(Option<SuperPickyConfig>)`（第 213 行）：`program` 为空就用 `default_config()`；`.app` 路径会自动换成里面的可执行文件。
  - `probe_status()` / `probe()`（第 391 / 422 行）：分 `Ready` / `NotInstalled` / `NeedsUpgrade`。
- `src-tauri/src/lib.rs`：约 15 个 `superpicky_*` 命令全部先调 `superpicky_run::resolve_config(config)`（第 1225、1278、1293… 行）；`superpicky_default_config`（第 1217 行）、`superpicky_open_download`（第 1232 行，打开官网下载页）。
- `src-tauri/src/superpicky_engine.rs`：`config get/set`、`regions`、`doctor` 等，同样拿 `resolve_config` 的结果。
- `src-tauri/src/superpicky_writeback.rs`：写回命令（`set-rating` 等，能力名常量在第 29、282–285 行），同样用 `resolve_config` 的结果。
- `engine_lead_args()`（`superpicky_run.rs` 第 348 行）：实际命令行 = `prefix_args` + （引擎支持时）`--lang <语言>` + 子命令。内置引擎 `prefix_args` 为空，引擎入口不要求 `--cli`，所以不需要改这个函数。
- 前端：
  - `src/settings.ts`：`superpickyProgram`、`superpickyPrefixArgs` 两个字段（第 51–54、87–88 行）；`loadSettings` 是 `{ ...DEFAULTS, ...JSON.parse(localStorage…) }`（第 98 行），所以老用户存过的旧字段会原样留在对象里。
  - `src/superpickyRunner.ts`：`getSuperPickyConfig(settings, lang)`（约第 38 行）把设置转成 `SuperPickyConfig`。
  - `src/EditorsSettings.tsx`：设置窗口「外部应用」页的 SuperPicky 区块（约第 240–320 行：路径输入框、选择按钮、前置参数框、检测按钮和检测结果）；`superpickyDefaultConfig()` 只在这里用来显示占位符（第 40 行）。
  - `src/SuperPickyDialog.tsx`：`notInstalled` / `needsUpgrade` 时显示「下载 SuperPicky」按钮（第 385–410 行，调 `superpickyOpenDownload`）。
  - `src/SuperPickyDialog.tsx:172`、`src/EngineSettingsPage.tsx:355`：`useEffect` 依赖 `settings.superpickyProgram / superpickyPrefixArgs`。
  - `src/EngineDoctorPanel.tsx`：关于页的体检，已显示 `SuperPicky {report.engine.version}`。
  - 文案：`src/i18n/locales/{en,zh-CN,zh-TW}.json`。

---

## 3. 设计

### 3.1 引擎在包里的位置（固定）

```
Birdsville.app/Contents/Resources/engine/SuperPickyEngine/SuperPickyEngine      (macOS)
<安装目录>\engine\SuperPickyEngine\SuperPickyEngine.exe                        (Windows，本任务只写路径函数)
```

运行时**不依赖 Tauri 的 `AppHandle`**，用 `std::env::current_exe()` 推算：

- macOS：`current_exe` = `…/Birdsville.app/Contents/MacOS/birdsville` → `parent()`（MacOS）→ `parent()`（Contents）→ `join("Resources/engine/SuperPickyEngine/SuperPickyEngine")`
- Windows：`current_exe` 的目录 → `join("engine\\SuperPickyEngine\\SuperPickyEngine.exe")`
- 其他平台：返回 `None`

这样 15 个命令都不用改签名，只改 `resolve_config` 一处。

### 3.2 查找顺序（`resolve_config` 新语义）

1. **调试版且设置了环境变量 `SUPERPICKY_ENGINE`** → `program = SUPERPICKY_ENGINE`，`prefix_args = SUPERPICKY_ENGINE_ARGS` 按空白拆分（没设就是空）。正式版**完全不读**这两个变量。
2. **内置引擎**：3.1 的路径，`is_file()` 为真 → `program = 该路径`，`prefix_args = []`。
3. 都没有 → `program = 3.1 算出的期望路径`（文件不存在），`prefix_args = []`；后续 `probe_status` 会自然返回 `NotInstalled { path }`，界面据此提示「内置引擎缺失」。

**前端传来的 `program` / `prefix_args` 一律忽略**（老用户 localStorage 里的旧路径也就自然失效），只保留 `lang`。

> 为什么保留 `SuperPickyConfig` 结构而不删 `program` 字段：前端 15 处调用、`ProbeStatus` 等都用它，删字段是大范围无收益的改动。本任务只让后端忽略它；结构清理以后两仓合一时再做。

### 3.3 函数签名（必须按这个写，便于审核和测试）

在 `src-tauri/src/superpicky_run.rs` 新增：

```rust
/// Where the bundled engine lives for a given Birdsville executable path.
/// macOS: <App>.app/Contents/Resources/engine/SuperPickyEngine/SuperPickyEngine
/// Windows: <exe dir>\engine\SuperPickyEngine\SuperPickyEngine.exe
/// Other platforms: None.
pub fn bundled_engine_path(current_exe: &Path) -> Option<PathBuf>;

/// Pure resolution used by `resolve_config`; every input is passed in so tests need no
/// global env or real install.
/// - `override_program` / `override_args`: values of SUPERPICKY_ENGINE / SUPERPICKY_ENGINE_ARGS,
///   already filtered to None in release builds by the caller.
/// - `bundled`: result of `bundled_engine_path`.
/// - `bundled_exists`: whether that file exists.
pub fn select_engine(
    override_program: Option<&str>,
    override_args: Option<&str>,
    bundled: Option<&Path>,
    bundled_exists: bool,
) -> (String, Vec<String>);
```

`resolve_config(cfg: Option<SuperPickyConfig>) -> SuperPickyConfig` 改为：

```rust
pub fn resolve_config(cfg: Option<SuperPickyConfig>) -> SuperPickyConfig {
    let lang = cfg.and_then(|c| c.lang);
    let (ovr_prog, ovr_args) = if cfg!(debug_assertions) {
        (std::env::var("SUPERPICKY_ENGINE").ok(), std::env::var("SUPERPICKY_ENGINE_ARGS").ok())
    } else {
        (None, None)
    };
    let bundled = std::env::current_exe().ok().and_then(|exe| bundled_engine_path(&exe));
    let exists = bundled.as_deref().is_some_and(Path::is_file);
    let (program, prefix_args) =
        select_engine(ovr_prog.as_deref(), ovr_args.as_deref(), bundled.as_deref(), exists);
    SuperPickyConfig { program, prefix_args, lang }
}
```

细节要求：

- 覆盖值 `trim()` 后为空视同未设置。
- `SUPERPICKY_ENGINE_ARGS` 用 `split_whitespace()` 拆分。
- `default_config()` 改为直接返回 `resolve_config(None)`（保留函数，免得别处编译失败；它不再指向 `/Applications/SuperPicky.app`）。
- 删除 `resolve_config` 里把 `.app` 换成内部可执行文件的那段（不再需要）。
- 保持现有行为：`lang` 原样带过去（`--lang` 是否下发仍由能力判断决定，那部分代码**不要动**）。
- 现有单元测试 `superpicky_run.rs:1120` 附近用到 `resolve_config` 的，按新语义改写断言，不要删掉测试意图（「空 program 仍保留 lang」这一条要继续有测试）。

### 3.4 探测与错误文案

`probe_status` 逻辑不变。界面文案改为面向「内置引擎」：

| 状态 | 原含义 | 新文案（zh-CN；en / zh-TW 同义翻译） | 按钮 |
|---|---|---|---|
| `notInstalled` | 没装 SuperPicky | 标题「内置选片引擎缺失」；正文「安装包可能不完整，请重新安装 Birdsville。」 | **删掉**「下载 SuperPicky」按钮 |
| `needsUpgrade` | SuperPicky 太旧 | 标题「内置选片引擎无法启动」；正文「请重新安装 Birdsville。如果问题仍在，请把下面的错误信息发给我们。」并显示 `detail` | **删掉**下载按钮 |

- 改的是现有 key 的文案（`spRun.notInstalledTitle`、`spRun.notInstalledBody`、`spRun.needsUpgradeTitle`、`spRun.needsUpgradeBody`），三种语言都要改；如需新 key，三种语言必须同时加。
- 删掉前端 `superpickyOpenDownload` 的所有用法后，同时删掉 `api.ts` 里的 `superpickyOpenDownload` 和 `lib.rs` 的 `superpicky_open_download` 命令（含 `invoke_handler` 注册）。删之前全仓 `grep` 确认没有其他调用点。

### 3.5 设置界面

`src/EditorsSettings.tsx`：

- **删掉整个 SuperPicky 区块**：路径输入框、「更改」按钮、前置参数输入框、「检测」按钮与检测结果显示，以及只为它存在的 state（`spDefaultProg`、`spProbe`、`spProbeErr`、`spTesting`）、函数（`pickSuperPicky`、`testSuperPicky`）、`useEffect`、import（`superpickyDefaultConfig`、`superpickyProbe`、`superpickyWritebackForget` 等——**逐个确认**在本文件已无其他用途再删）。
- `normalizeDashes`（`EditorsSettings.tsx:21`，把 macOS 自动替换的破折号还原成 `--`）只服务于前置参数输入框，随该输入框一起删掉，同时删掉它的测试 `src/editorsSettings.test.ts`（该文件只测这一个函数；删之前确认文件里没有别的测试）。
- 引擎版本和状态只在「关于」页的体检（`EngineDoctorPanel`）里看，它已经显示 `SuperPicky {version}`，不需要新增界面。
- 删掉后若 `superpickyDefaultConfig`（api.ts）/ `superpicky_default_config`（lib.rs）已无任何调用，一并删除。

`src/settings.ts`：

- 从 `Settings` 类型和 `DEFAULTS` 删掉 `superpickyProgram`、`superpickyPrefixArgs`。
- `loadSettings` 读出后**删掉这两个旧键**再返回（例如解构丢弃），保证下次保存时不再写回 localStorage。写一个小注释说明原因（老版本遗留字段）。

`src/superpickyRunner.ts`：

- `getSuperPickyConfig` 改为不再读设置：返回 `{ program: "", prefixArgs: [], lang }`。参数签名改成只接收 `lang`（`getSuperPickyConfig(lang = currentUiLanguage())`），然后修正所有调用点（`grep getSuperPickyConfig`）。
- `SuperPickyDialog.tsx:172`、`EngineSettingsPage.tsx:355` 等 `useEffect` 依赖数组里去掉 `settings.superpickyProgram / superpickyPrefixArgs`（保留 `i18n.language` 等其他依赖）。

### 3.6 引擎版本锁：`engine.lock.json`（Birdsville 仓库根目录，入库）

```json
{
  "version": "4.7.0RC2",
  "api": 1,
  "source": "SuperPicky sp5 0f20a427",
  "required_capabilities": [
    "process", "resume", "reset", "set-rating", "set-species", "merge-species",
    "reidentify", "forget-missing", "lang", "config", "regions", "plan",
    "log-events", "doctor", "regions-system-country"
  ]
}
```

> 现在引擎版本号还是 `4.7.0RC2`（SuperPicky 代码里的 `APP_VERSION`）。改成 5.0 的版本号是以后单独的任务，本任务照实填。`required_capabilities` 先按上面写；如果发现 Birdsville 代码里 `engine_supports(cfg, "...")` 还用到别的能力名，补进来并在交付说明里列出。

### 3.7 放引擎的脚本：`scripts/embed-engine.sh`（入库，macOS 专用）

用法：

```bash
scripts/embed-engine.sh <Birdsville.app 路径> <SuperPickyEngine 目录>
```

脚本按顺序做，任何一步失败就 `exit 1` 并打印原因（`set -euo pipefail`）：

1. 检查参数：`.app` 目录存在且有 `Contents/MacOS/`；引擎目录里有可执行文件 `SuperPickyEngine`。
2. 运行 `"<引擎目录>/SuperPickyEngine" version --json`，取**最后一行**解析 JSON（stdout 前面可能混有日志行，引擎已知现象）。用 `python3 -c` 或 `plutil`/`jq` 均可，**优先 `python3`**（macOS 自带）；不要引入新依赖。
3. 与 `engine.lock.json` 比对：`version` 相等、`api` 相等、`required_capabilities` 全部包含在引擎的 `capabilities` 里。不符就失败。
4. 删除 `<app>/Contents/Resources/engine`（若存在），再 `mkdir -p`，用 **`ditto`**（不要用 `cp -R` 以外的会展开链接的方式；`cp -R` 也不要用）复制到 `<app>/Contents/Resources/engine/SuperPickyEngine`。
5. 校验：源目录与目标目录的符号链接数量相同（`find -type l | wc -l`），文件数相同；不同就失败。
6. 重新 ad-hoc 签名：`codesign --force --deep -s - "<app>"`，然后 `codesign --verify --deep --strict "<app>"` 必须成功。（正式 Developer ID 签名以后由签名流程替换这一步；脚本里加注释说明。）
7. 用包内引擎跑一次 `"<app>/Contents/Resources/engine/SuperPickyEngine/SuperPickyEngine" doctor --jsonl`，`result` 事件里 `"ok":true` 才算成功。
8. 打印：引擎版本、包内引擎体积（`du -sh`）、整个 `.app` 体积。

脚本要求：只用 macOS 自带工具（bash、ditto、codesign、python3、find、du）；路径全部加引号（目录名可能有空格）；脚本开头注释写清用途和用法。

### 3.8 开发者文档

在 Birdsville `docs/` 下**更新已有的开发说明**（如没有合适文件，新建 `docs/embedded-engine.md`），写清三种开发方式：

1. **源码引擎（日常开发，调试版）**：
   ```bash
   SUPERPICKY_ENGINE=python3 SUPERPICKY_ENGINE_ARGS="$HOME/Documents/JamesAPPS/SuperPicky2026/main.py --cli" pnpm tauri dev
   ```
   调试版 `.app` 用 `open` 启动不会继承 shell 环境变量，要直接运行 `Birdsville.app/Contents/MacOS/birdsville`（前面带上两个变量）。
2. **内置引擎（打包验证）**：引擎产物（见 4.1）→ `pnpm tauri build --debug --bundles app` → `scripts/embed-engine.sh …`。
3. 正式版忽略 `SUPERPICKY_ENGINE`。

---

## 4. 实施步骤（按顺序做，每步做完自测再下一步）

### 4.1 引擎产物（已构建好，直接用）

引擎已由 Claude 构建好，放在固定目录：

```
~/Documents/JamesAPPS/engine-builds/SuperPickyEngine-4.7.0RC2-0f20a427/SuperPickyEngine/
```

- 同目录的 `BUILD-INFO.txt` 写明了来源（SuperPicky sp5 `0f20a427`）、版本和构建方式。
- 先确认能用：`~/Documents/JamesAPPS/engine-builds/SuperPickyEngine-4.7.0RC2-0f20a427/SuperPickyEngine/SuperPickyEngine version --json` 最后一行应包含 `"version":"4.7.0RC2"`。
- **只读使用**：不要修改、移动或删除这个目录；`embed-engine.sh` 只从这里复制。
- **你的开发根目录是 Birdsville 仓库**（`~/Documents/JamesAPPS/Birdsville`）。不要进入 SuperPicky 仓库构建或修改任何东西。如果这个引擎目录不存在或 `version --json` 失败，停下来报告，不要自己构建。

### 4.2 Rust：`superpicky_run.rs` 的查找逻辑（3.2、3.3）

先写测试再改实现。单元测试（放在 `superpicky_run.rs` 现有 `#[cfg(test)] mod tests` 里）至少覆盖：

1. `bundled_engine_path`：macOS 下给 `/X/Birdsville.app/Contents/MacOS/birdsville` → `/X/Birdsville.app/Contents/Resources/engine/SuperPickyEngine/SuperPickyEngine`（用 `#[cfg(target_os = "macos")]` 包住）；Windows 下给 `C:\App\Birdsville.exe` → `C:\App\engine\SuperPickyEngine\SuperPickyEngine.exe`（`#[cfg(target_os = "windows")]`）。
2. `select_engine`：有覆盖值 → 用覆盖值；覆盖值是空白 → 当没有；覆盖参数 `"a  b"` → `["a","b"]`。
3. `select_engine`：无覆盖、内置存在 → 内置路径 + 空参数。
4. `select_engine`：无覆盖、内置不存在 → 仍返回期望路径（让 `probe_status` 报 `NotInstalled`）。
5. `select_engine`：`bundled = None`（未知平台）→ `program` 为空字符串。
6. `resolve_config` 保留 `lang`（改写原有测试）。
7. 前端传入任意 `program` / `prefix_args`，`resolve_config` 的结果不受影响（用 `select_engine` 的纯输入证明即可，不要在测试里改全局环境变量）。

**不要**在测试里调用 `std::env::set_var`（并行测试会互相干扰）。

### 4.3 Rust：删掉下载命令（3.4）

删 `superpicky_open_download`（`lib.rs`）及注册；`cargo clippy` 无新警告。

### 4.4 前端：设置、配置、对话框（3.4、3.5）

- 改 `settings.ts`、`superpickyRunner.ts`、`EditorsSettings.tsx`、`SuperPickyDialog.tsx`、`EngineSettingsPage.tsx`、`api.ts`，以及 `grep` 出来的其他调用点。
- vitest：
  - `getSuperPickyConfig` 不论传什么都返回空 `program`、空 `prefixArgs`，`lang` 正确。
  - `loadSettings`：localStorage 里有 `superpickyProgram` / `superpickyPrefixArgs` 时，返回对象里**没有**这两个键。
  - 现有测试里依赖这两个字段的（如 `superpickyRunner.test.ts`），按新语义改写，不要直接删掉整个测试文件。
- 三种语言文案同步修改。

### 4.5 `engine.lock.json` 与 `scripts/embed-engine.sh`（3.6、3.7）

脚本写好后，自己至少测这三种情况并在交付说明里贴输出：

1. 正常：版本一致 → 成功，打印体积。
2. 故意把 `engine.lock.json` 的 `version` 改错 → 失败并说明原因（测完改回）。
3. 引擎目录路径写错 → 失败并说明原因。

### 4.6 文档（3.8）

### 4.7 全量自检

在 Birdsville 根目录：

```bash
pnpm test
pnpm build          # 含 tsc
cd src-tauri && cargo test && cargo clippy --all-targets -- -D warnings
```

全部通过才算完成。把每条命令的最后几行结果贴进交付说明。

### 4.8 真机验证（macOS，调试版）

```bash
pnpm tauri build --debug --bundles app
scripts/embed-engine.sh target/debug/bundle/macos/Birdsville.app ~/Documents/JamesAPPS/engine-builds/SuperPickyEngine-4.7.0RC2-0f20a427/SuperPickyEngine
open target/debug/bundle/macos/Birdsville.app
```

用**照片副本**（不要用原始照片目录）逐项确认，并截图或记录结果：

1. 设置窗口「外部应用」页**没有** SuperPicky 路径 / 前置参数 / 检测项。
2. 「关于」页体检显示引擎版本 `4.7.0RC2`，状态正常。
3. 「SuperPicky 选片」设置页能正常显示（来自引擎 `config get`），改一个开关、关掉窗口再打开，值保持。
4. 打开一个含 NEF 的照片副本目录 → 开始选片 → 开始前摘要、日志、完成统计正常；完成后网格出现星级与连拍堆叠。
5. 改一张照片的星级，确认写回成功（无错误提示）。
6. 删除 `.app/Contents/Resources/engine` 后再打开 → 选片对话框显示「内置选片引擎缺失」文案，且**没有**下载按钮。测完重新运行 `embed-engine.sh` 恢复。
7. 用环境变量直接运行调试版二进制（`SUPERPICKY_ENGINE=python3 SUPERPICKY_ENGINE_ARGS="$HOME/Documents/JamesAPPS/SuperPicky2026/main.py --cli" target/debug/bundle/macos/Birdsville.app/Contents/MacOS/birdsville`），体检显示的引擎来自源码（`frozen:false`）。这一项只是**运行** SuperPicky 仓库里的源码引擎，不改那个仓库的任何文件。

---

## 5. 禁止事项

- 不改 SuperPicky 仓库的任何文件；不改引擎的命令行参数和 `--jsonl` 格式。
- 不把引擎产物、模型、构建目录提交进任何仓库（检查 `git status`；引擎产物在仓库外的 `engine-builds/`，不需要改 `.gitignore`）。
- 不修改 `~/Documents/JamesAPPS/engine-builds/` 里的任何文件。
- 不把引擎写进 `tauri.conf.json` 的 `bundle.resources`（理由见第 1 节）。
- 不用 `cp -R` / Tauri resources 复制引擎（会展开或可能破坏符号链接），只用 `ditto`。
- 正式版（非 debug）不得读取 `SUPERPICKY_ENGINE*`。
- 不在测试里改全局环境变量；不新增 npm / cargo 依赖。
- 不改动与本任务无关的代码和格式（不要顺手重排、重命名、格式化无关文件）。
- 不推送，不合并到 main，不打 tag，不改版本号。

---

## 6. 交付方式

1. 在 `feat/embedded-engine` 分支上按逻辑分几个提交（例如：Rust 查找逻辑 + 测试 / 删除下载命令 / 前端设置与文案 / 锁文件与脚本 / 文档），提交信息用中文或英文都可，说清做了什么。
2. 在 Birdsville `docs/` 新建 `docs/DELIVERY-2026-12-18-embedded-engine.md`，内容：
   - 每个提交的 hash 与一句话说明；
   - 改动文件清单（含新增 / 删除的函数、命令、i18n key）；
   - 4.5 三种脚本情况的输出；
   - 4.7 四条命令的结果；
   - 4.8 七项真机验证的结果（截图路径或文字记录）；
   - 与本文档**不一致**的地方及原因（若有）；遇到但没解决的问题。
3. 完成后告知负责人，由 Claude 按本文档逐条审核。

## 7. 审核清单（Claude 审核时逐条核对，执行方可提前自查）

- [ ] `resolve_config` 只有一处查找逻辑；前端传入的 `program` / `prefix_args` 不影响结果。
- [ ] 正式版不读 `SUPERPICKY_ENGINE*`（检查 `cfg!(debug_assertions)` 的位置）。
- [ ] `bundled_engine_path` macOS / Windows 路径正确，有对应平台测试。
- [ ] 7 个 Rust 单元测试都在，且不改全局环境变量。
- [ ] `superpicky_open_download`、`superpickyOpenDownload`、（无调用时）`superpicky_default_config` / `superpickyDefaultConfig` 已删干净，`invoke_handler` 同步。
- [ ] 设置页 SuperPicky 区块删干净，无残留未用 import / state（`pnpm build`、eslint 无警告）。
- [ ] `loadSettings` 丢弃旧键，有测试。
- [ ] 三种语言文案都已修改，含义一致。
- [ ] `engine.lock.json` 能力列表覆盖 Birdsville 实际用到的全部 `engine_supports` 名字。
- [ ] `embed-engine.sh`：`set -euo pipefail`、路径加引号、用 `ditto`、校验符号链接数、ad-hoc 重签 + verify、包内 `doctor` 验证；三种情况输出已附。
- [ ] `pnpm test`、`pnpm build`、`cargo test`、`cargo clippy -D warnings` 全绿。
- [ ] 真机 7 项全部通过（Claude 会自己复测第 2、4、5、6 项）。
- [ ] 无关文件零改动；仓库里没有引擎产物。
