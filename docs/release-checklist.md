# 发布操作清单 / Release Checklist

打包与发布 SuperPicky 时按本清单逐项执行。每一条都对应过往踩过的坑，跳过任何
一条都会产生用户可见的问题。

Follow this checklist when packaging and releasing SuperPicky. Every item maps to
a problem that has actually happened; skipping any of them produces a
user-visible defect.

---

## 0. SuperPicky 5.0（`v5.*` tag）/ SuperPicky 5.0 releases

5.0 不走下面 4.x 的 `build-release.yml`（它只认 `v4.*.*`），而是 `.github/workflows/release-app.yml`：
5.0 does not use the 4.x flow below (`build-release.yml` only takes `v4.*.*` tags); it uses `release-app.yml`:

1. 改四处版本号，写法 `5.0.0-rc1` / `5.0.0`（小写 rc、带连字符）：`constants.py` 的 `APP_VERSION`、
   `app/src-tauri/tauri.conf.json`、`app/package.json`、`app/engine.lock.json`。不一致时发布第一步就失败。
   Bump the four version fields; the first job fails if they differ.
2. 在 `ChangeLog.md` 顶部写 `# SuperPicky 5.0.0` + `# SuperPicky 5.0.0（中文）` 两段（截取规则同 4.x）。
   再写发布页用的简短说明 `docs/release-notes/5.0.0.md`（中英文各几条；RC 与正式版共用；没写会退回 ChangeLog 全文并警告）。
   Also write the short bilingual notes for the release page in `docs/release-notes/<version>.md`.
   升级过 Rust 或前端依赖时，先重跑 `cd app && python3 scripts/build_third_party_notices.py` 更新第三方许可声明。
   After upgrading Rust or frontend packages, regenerate the third-party notices with that script.
3. 推 tag `v5.0.0-rc1`：校验版本 → Mac（签名+公证）与 Windows 打包 → 建 **Release 草稿**
   （RC 标 prerelease；附件：完整版 `_Full_Mac_arm64.pkg`、`_Full_Windows_x64_setup.exe`，更新版 `_Update_Mac_arm64.pkg`、`_Update_Windows_x64.exe`，`SHA256SUMS.txt`、`update_packages.json`；正文开头自动加下载表格，含 gh-proxy 大陆加速）。
   Push the tag: versions checked, both platforms built, a **draft** release created.
4. 下载草稿附件核对（Mac：`stapler validate` + `spctl`；两边核 SHA-256），确认后在 GitHub 上点 Publish。
   Verify the draft's assets, then publish by hand.
5. 公开后再改官网（测试版方框）；RC 不改 `downloads_github.json` 的 `latest`。
6. 只想打包测试、不发布：推 `app-v*` tag（只打 Mac 和 Windows 完整包，以 `-mac` 结尾的只打 Mac；轻量包和摄影版要到正式发布才打；产物只存为运行的 Artifact）。
7. 摄影版（SuperPicky Photo）与完整版同一版本号、同一次发布，由 `build-viewer.yml` 同时打。仓库变量 `VIEWER_PUBLIC` 为 `true` 时才放进草稿；
   没设、或摄影版打包失败时，草稿只有完整版，运行页会有一条警告。摄影版失败但仍想带上：修好后在同一次运行里点「Re-run failed jobs」，草稿会重建，
   所以要先删掉已有的草稿（否则会报错，或多出一个重复的草稿）。
   The viewer shares the version and release. It joins the draft only when it built and `VIEWER_PUBLIC` is `true`; it never holds up the full edition.
8. Mac 任务没排到 GitHub 机器时，`retry-no-runner.yml` 会自动重跑，总共最多 5 次；真报错、手动取消、标签已重打时不重跑。
   它只有在默认分支 master 上才生效，dev 上的改动要合进 master 才起作用。

---

## 1. 发版前 / Before tagging

### 1.1 版本号

改 `constants.py` 的 `APP_VERSION`：

| 阶段 | 写法 | 示例 |
| --- | --- | --- |
| RC | `主.次.修RC序号`（大写 RC，**无连字符**） | `4.6.0RC1` |
| 正式版 | `主.次.修` | `4.6.0` |

这是版本号的唯一定义处，`.spec` 从这里导入（`SuperPicky.spec:6`），并写入
`CFBundleVersion` / `CFBundleShortVersionString`。CI 可用环境变量
`SUPERPICKY_APP_VERSION` 覆盖，但正常发布不要依赖它。

### 1.2 ChangeLog.md —— 必改

**CI 从 `ChangeLog.md` 截取最新版本那一段当作 GitHub Release 的正文**
（`scripts/ci_release.py extract-notes` → `release_notes.md` → `body_path`）：
从文件顶部取到第一个版本不同的一级标题为止，`# SuperPicky X` 与
`# SuperPicky X（中文）` 算同一版本，一起保留。不更新 ChangeLog，新版本的发布页
会原样显示上一版的说明，对下载者是误导。中文段标题必须写成「上一段标题 + （中文）」，
否则会被当成另一个版本而截掉。

三个构建都结束后，`build-release.yml` 的 `release-notes` 任务再按 Release 上**实际存在
的安装包**在正文末尾追加「Download / 下载」清单（`ci_release.py add-downloads`）：
Mac M 系列 → Intel → Windows CPU → CUDA 11.8 → CUDA 13（.exe + 两个 .bin），带直链与
大小。没上传的包不出现（不会有死链）；Intel 没有时测试版写「本测试版不提供」、正式版
写「稍后提供」。因为正文就是这一段加下载清单，**这一段要写短**：一条改动一两行，
详细说明放在 ChangeLog 里，Release 页会链接过去。

After all builds, the `release-notes` job appends a download list built from the
assets actually on the release. Keep this section short.

格式沿用既有惯例：

```markdown
# SuperPicky 4.6.0 RC1

**What's new since 4.5.0:**

- **一句话标题。** 具体说明……
```

写给普通用户看，不用 emoji，不写内部实现（CI 修复、重构之类不要进）。
上一版的正文保留在下方，用 `---` 分隔。

### 1.3 三分支状态

`dev` / `nightly` / `master` 三条线。历史惯例是 **tag 打在 `master`**
（RC6 起如此），发版前先把 `dev` 合进 `nightly` 和 `master`。

合并时 `constants.py` 的版本号**必定冲突**，取 `--theirs`（即被合入方的新版本号）。

> 例外：如果明确只想从 `dev` 出一个 RC 包，可以直接在 `dev` 上打 tag —— CI 只认
> tag 不认分支。但要清楚此时 tag 只存在于 dev 线，事后仍需把分支收敛回来，
> 别让三条线长期分叉。

---

## 2. 打 tag 触发构建 / Tagging

```bash
git tag v4.6.0-rc1        # 小写、带连字符，与历史一致
git push origin v4.6.0-rc1
```

- 触发条件是 tag 匹配 `v*.*.*`（`build-release.yml` 的 `on.push.tags`），
  **push 分支不会触发构建**。
- tag 含 `-rc` 或 `-RC` 时，CI 自动标记为 prerelease，不会被当成 latest 推给
  用户（`build-release.yml` 的 `prerelease:` 表达式，大小写都认）。
- **测试版（tag 含 `-rc` / `-RC`）不构建 CUDA 13 包**，只出 Mac ARM、Windows CPU、
  CUDA 11.8 三个；Release 页下载清单会写明「本测试版不提供」。正式版照常构建四个包。
  Test builds skip the CUDA 13 installer; stable releases build all four.
- 正式版 tag **不要**加 `-final` 之类后缀 —— prerelease 判断只看 `-rc`，多余的
  后缀会让它被当成正式版处理，但版本名会变得难看。

也可在 Actions 页手动 `workflow_dispatch`，需填 version，并可选择只构建某个平台。

---

## 3. 构建产物 / Artifacts

- **Windows CUDA 包现在会自动进 Release**（2026-09-10 起）。此前本节写的是
  「>2GB，进不了 Release，必须手工传网盘」——那是把十进制 GB 当成了 GiB 的
  误判：GitHub 的上限是 **2 GiB = 2,147,483,648 字节**，而 4.5.0-rc6 至
  4.6.3-rc1 的 CUDA 安装器实测稳定在 **1.962~1.967 GiB**（约 2.11 GB，很多
  工具就是这么显示的），一次都没超过。v4.6.3-rc3 已实测走通：2 GB 文件上传
  Release 没有超时，手工转存网盘这一步可以取消。
- **余量 134 MiB**（v4.6.3-rc3 实测：安装器 2,006,961,683 字节）。CI 加了体积卡口
  （`ci_release.py stage-optional-asset`）：超过 2 GiB 会自动回退到旧的
  artifact 通道并在 Actions 页打出 warning。**看到那条 warning 就说明需要
  按第 3.1 节瘦身，或者临时恢复网盘转存。**
- 下载 2GB 级 artifact 用 `curl -C -` 续传；解压报 "EOCD 缺失" 基本都是没下完。
  （仅在卡口触发、CUDA 包回退到 artifact 时才需要。）

### 3.1 CUDA 包瘦身备选 / Shrinking the CUDA build

余量吃紧时按收益排序动手（2026-09-10 实测数据）：

1. ✅ **已做 · 删 `torch/lib/cudnn_adv64_9.dll`**（未压缩 229.9 MiB，安装器
   **实测省 104.2 MB**：rc1 2,111,142,835 → rc3 2,006,961,683 字节。比按
   deflate 压缩比估的 80 MB 更多，LZMA2 对这个 DLL 的压缩率没那么高）。
   cuDNN 9 已拆成 dispatcher（`cudnn64_9.dll` 仅 0.4 MiB）+ 按需
   加载的子库，`adv` 只服务 RNN/LSTM/attention，本项目全是 CNN 前向，运行时
   永远不会加载它。实现在 `SuperPicky_win64.spec` 的 `EXCLUDED_BINARY_NAMES`。
   CI 构建已验证（v4.6.3-rc3 全绿，CPU 包 −0.97 MB、mac dmg −0.95 MB，都在
   内容变化的量级内，证实此过滤对两者是空操作）。**但仍须在 Windows 实机跑一轮
   完整流程**（YOLO 检测 + 识鸟 + 美学评分都要走到 GPU）——CI 绿只证明构建得
   出来，证明不了运行时不缺这个 DLL。
2. ✅ **已做 · 移除 `torchaudio`**（`requirements*.txt` 三处）。注意**它不减包
   体**：全仓库零 import，PyInstaller 本来就没把它打进任何安装包。省的是 CI 装
   依赖的时间和 venv 体积，顺带消除「以为它在包里」的误导。
3. **模型权重改 fp16 存储**（四个 .pth 合计 fp32 518 MiB → 259 MiB，安装器约省
   200 MB，CPU 版与 Mac 版同样受益）。需要重跑 OSEA 一致性验证与美学分 A/B。
4. **不要动** `cusolver` / `cusolverMg` / `cufft` / `cusparse` / `curand` /
   `cublasLt` / `cudnn_engines_precompiled`：PyTorch v2.7.1 只对 `nvcuda.dll`
   做了 DELAYLOAD（`caffe2/CMakeLists.txt:553-559`），其余 CUDA 库都是 PE 静态
   导入，删任何一个 `import torch` 直接失败。
- **Intel Mac 版需要手工构建上传**，CI 不产出。上传后在仓库根目录重跑下面几行，
  把 Release 正文里 Intel 那一行换成直链（`TAG` 换成本次 tag）：

  ```bash
  TAG=v4.6.5 R=jamesphotography/SuperPicky
  git show $TAG:ChangeLog.md > /tmp/changelog.md
  python3 scripts/ci_release.py extract-notes --source /tmp/changelog.md --output /tmp/notes.md
  gh release view $TAG --repo $R --json assets > /tmp/assets.json
  python3 scripts/ci_release.py add-downloads --notes /tmp/notes.md --assets-json /tmp/assets.json --tag $TAG --repo $R --output /tmp/notes.md
  gh release edit $TAG --repo $R --notes-file /tmp/notes.md
  ```

  说明取自该 tag 当时的 ChangeLog（`git show`），所以 dev 上已经写了下一版也不影响。

---

## 4. 发版后 —— 最容易漏的一步 / After release

### 4.1 更新 `downloads_github.json`（在**站点仓库**里）

> ⚠️ **文件位置早就变了。** 本节此前写的是「`docs/downloads_github.json`，
> GitHub Pages 从 `docs/` 发布」——那是 Cloudflare 迁移之前的事。线上那份现在是
> **`SuperPicky-Site` 仓库的 `site/downloads_github.json`**，由 Workers 提供。
>
> 本仓库的 `docs/downloads_github.json` 仍在磁盘上，但**已经不再被任何线上地址
> 提供**。它最危险的地方恰恰是它还在：改它、提交它，一切看起来都做完了，
> 而线上一个字节都没变。（清理 `docs/` 是另一件独立待办。）

**这个文件是手工维护的，有两个下游依赖：**

1. 官网首页与下载页（`superpicky.app`，由 `SuperPicky-Site` 的 Worker 提供）；
2. **应用内「关于」页的「检查更新」功能**（4.6.0 新增，见
   `tools/site_version.py`）—— 它读的就是这个 JSON 的 `latest.tag`。

**不更新 = 所有用户点「检查更新」永远看到旧版本号**，这个功能等于没做。

**5.0.1 之后的版本启动时会自动读这个文件，有新版就提示。** 清单一上线，用户打开软件就会看到，
所以要等 Release 已公开、安装包都能下载之后，再部署清单。

需要更新的字段：

```json
{
  "latest": {
    "tag": "v4.6.0",
    "updated_at": "……",
    "files":  { "mac_arm64": "……dmg", "mac_intel": "……dmg", "win_cpu": "……exe" },
    "drive":  { "mac_arm64": "/dl/mac_arm64-v4.6.0-gdrive", "……": "……" },
    "baidu":  { "mac_arm64": "/dl/mac_arm64-v4.6.0-baidu",  "……": "……" }
  }
}
```

`win_cuda` 自 2026-09-10 起也进 Release，`files` 里可以直接填它的文件名。

**自 4.6.3 正式版（2026-10-06）起不再放网盘**：`drive` / `baidu` 留空 `{}`，
所有平台只走 GitHub 直链 + 首页的「大陆加速」（`gh-proxy.com` 前缀，由
`build-dl-map.mjs` 按 `files` 自动生成，无需手填）。当初放网盘只是因为误以为
CUDA 包超出 GitHub 2 GiB 上限；该误判已澄清（见第 3 节），网盘的理由随之消失。
只有在体积卡口触发、CUDA 包回退到 artifact 时，才需要临时为 `win_cuda` 恢复网盘。

> ⚠️ **提交时，`drive` / `baidu` 里必须是 `/dl/<id>` 站内路径，不是网盘直链。**
> 真实地址存在 `SuperPicky-Site/src/dl-map.json` 里，由 Worker 做 302 跳转。
> 留着网盘 URL 就绕过了下载统计（四个渠道正是靠 `/dl/` 才有统一口径），
> 并会让 `tests/dl-map.test.mjs` 变红。
>
> 两种情形分开记：
> - **给已有版本换网盘链接** → 只改 `src/dl-map.json` 里那一条的 `url`，
>   `downloads_github.json` 一个字不动（`/dl/<id>` 不变，已发出去的链接继续有效）。
> - **发新版本** → 见下面的四步：第 1 步先把新直链填进 `drive` / `baidu`，
>   第 2 步的脚本会把它们收进映射表并改写成 `/dl/<id>`。

#### 按这个顺序做，一步都不能跳

全部在 `SuperPicky-Site` 仓库里：

```bash
# 1. 手工改 site/downloads_github.json：
#      latest.tag / latest.updated_at / latest.files  → 新版本
#      latest.drive / latest.baidu                    → 这一轮的**真实网盘直链**
#    （对，这一步先填直链。下一步的脚本会把它们收进 src/dl-map.json 并
#      把这两块改写回 /dl/<id>。**不要就这么提交**——留着直链就是绕过统计。）

# 2. 重新生成下载映射表：先看 dry-run 报告，确认新版本的 8 条 id 都对，再写盘
node scripts/build-dl-map.mjs
node scripts/build-dl-map.mjs --apply

#    首页 site/index.html 的 SHA-256 列表和「已经装了 5.0」一行的更新包链接也换成新版（抄 Release 的 SHA256SUMS.txt）
#    备用线路 dl.superpicky.app 的 -cfproxy 条目由脚本按大陆加速条目自动生成

# 3. 跑测试（此时 tests/dl-map.test.mjs 的版本号绊线会红，这是对的）
npx vitest run

# 4. 把 tests/dl-map.test.mjs 里写死的 tag 改成新版本，再跑一次，应全绿
npx vitest run
```

**第 2 步是本节最容易漏、后果最安静的一步。** 首页的下载按钮是 JS 用
`latest.tag` **现拼**出 `/dl/<platform>-<tag>-<channel>` 的，而映射表
（`src/dl-map.json`）是**提前静态生成**的。只改 tag 不重跑脚本，首页就会拼出
映射表里不存在的 id ——**四个平台的 GitHub 与大陆加速下载按钮全部 404**，
而且线上没有任何东西会报警：JSON 合法、映射表自洽、页面照常渲染。

关于第 1 步为什么要先填直链：脚本对 `drive` / `baidu` 的做法是「读当前值 →
按新 tag 生成 id → 把真实地址登记进映射表 → 把这两块改写成 `/dl/<id>`」。
若你只改了 tag 而把这两块留成上一版的 `/dl/...`，脚本会拿这个站内路径当
「真实地址」，出表自检时判为非法 url 并**拒绝写盘**（已实测：8 条
`非法 url：mac_arm64-v4.6.0-gdrive → /dl/mac_arm64-v4.5.0-gdrive`，退出码非零）。
这是好事——它拦得住，只是你得知道该怎么继续。

第 4 步那个写死的版本号是**故意**的发版绊线（`dl-map.test.mjs` 里有整段说明）。
它红了不是「测试过期」，是在提醒你第 2 步没做。**顺序不能反**——改它是确认
前面都做完了的签字，不是让红变绿的手段。

归档页 `site/downloads.html` 加不加新版本一行，是独立的一步：加了行、行里贴
直链，第 2 步会一并把它们收进映射表并改写成 `/dl/<id>`；不加也不影响首页。

> 两个仓库都**没有测试 CI**（站点仓库连 `.github/` 都没有）。上面这几条
> `npx vitest run` 是这条链路上唯一会跑的地方，跳过就等于没有任何守卫。

> RC 版本是否要更新这个文件由你决定：更新了，所有正式版用户都会被提示升级到
> RC。通常 **RC 不更新**，只在正式版发布时更新。

### 4.2 其余分发动作

- GitHub Release 页面检查 prerelease 标记是否正确。
- 站点仓库 `site/` 下的页面 HTML 若写死了版本号，一并更新
  （`grep -rn '4\.[0-9]\.[0-9]' site/*.html` 自查），然后 `npm run deploy`。
- 网盘链接更新后同步到公众号 / 用户群。
- **查一次 `/stats` 看板**：`https://superpicky.app/stats?token=<STATS_TOKEN>`。
  发版之后必然有人启动新版本，此时 `dailyActive` 仍为 0 就意味着**遥测管道
  断了，不是没人用**——这是唯一能把这两件事区分开的时刻。判读方法见
  `app_user_stat/README_TELEMETRY.md`「如何发现它又死了」。
  （4.x 的 Countly 端点域名失效后静默投递了数月无人察觉，就是因为没有这一步。）

---

## 5. 已知约束（不要试图"修复"）/ Known constraints

- **应用内不做自动更新检测**。`tools/update_checker.py` 的
  `ONLINE_UPDATE_CHECK_DISABLED = True` 自 4.3.0 起未变。原本有三条动因，
  其中「CUDA 包进不了 Release」**已于 2026-09-10 失效**（见第 3 节：它一直在
  2 GiB 上限内，现已自动进 Release）。另外两条至今成立，仍足以支撑这个开关：
  Full 与 Lite 的 inno AppId 不同会脏覆盖同一目录、补丁覆盖层会用旧代码覆盖
  新代码。
- 「关于」页的**按需**版本查询不受该开关约束，因为它只在用户点击时读一个静态
  JSON，不碰 Release API、不下载、不安装。
- 官网域名是 **`superpicky.app`**（见 `docs/CNAME`）。
  `superpicky.jamesphotography.com.au` 已无 DNS 记录，是死链，任何地方都不要再写。
