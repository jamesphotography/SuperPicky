# 审核记录：作品图鉴与成片归档（2026-12-30）

审核对象：分支 `feat/animation-followups` 上未提交的工作区改动。
结论：**暂不能提交**。自动校验全部通过，但有 5 项必须先修。

## P0 处理结果（2026-12-30，分支 `feat/bird-atlas`，从 `sp5` b770db14 开出；当天已提交并推送）

下文「校验结果」与行号指的是修复前的版本。

1. 鸟种搜索：`searchSpeciesRef` 改调 `atlas_search_species`；新增 `src/ipcCommands.test.ts` 检查前端调用的命令都已注册。
2. 500 张上限：只限制待处理的张数；界面提示还有更多。
3. 改鸟种关键词：先移除旧鸟种（含繁体名、科名），再追加新的，用户自己的关键词保留。
4. 高清替换：旧文件进废纸篓；鸟种不同时按新作品归档，核对窗给出提示。归档的另外两处删除一并改用 `NsFileManager`。
5. 基线：已迁到 `sp5`；`stats/bbox.rs` 在 `sp5` 的改动已在 `bird_crop.rs` 里。迁移前的原样保存在 `git stash`。

修复后：`cargo test` 544 通过（看图版 347）、clippy 无警告、`pnpm test` 601 通过、两版前端构建通过。仍未实机点验，未在 Windows 上验证。

仍在：首次归档时用户改了 XMP 识别出的鸟种，源文件里原有的鸟种关键词会保留在归档副本里（不在本次 P0 内）。P1、P2 未动。

## 实机点验（2026-12-30，隔离包标识的调试版，只用 `samples/` 的副本，macOS）

通过：收件箱发现与核对归档（原文件校验和未变）、改鸟种（文件搬移、旧关键词清除）、换鸟种时的提示、高清替换、生命之树展开、地区缺鸟页。`cargo test` 545 通过（看图版 347），clippy 无警告。

点验中发现并已修：**归档时 AI 建议的鸟种基本全错**。引擎返回的 `class_id` 是模型下标（`model_class_id`），`species_ref` 用的是 `BirdCountInfo.id`，`atlas/ingest.rs` 直接混用（黑头鸻 → 赖氏啄木鸟）。改为按名称匹配。此前用这版归档过的照片，鸟种和写入的 XMP 需要复查。

点验发现的另外三项，当天已修并实机复验：

- 地区缺鸟「最易偶遇」改按当地记录数排序，没有本地频次的排后面；标签和进度条同改（`commonness` 百分位）。
- Esc 只关最上层浮层（`src/atlas/escLayers.ts`），不再连整个图鉴页一起关。
- 详情页改鸟种后，旧鸟种没有内容时跟到新鸟种；空页文案区分有没有记录版。

修后：`cargo test` 545（看图版 347）、clippy 无警告、`pnpm test` 606、两版构建通过。

未验：选片页右键「记录版」与改鸟种（右键菜单需接管全屏）、拖拽入库、500 张提示（只有单元测试）、废纸篓里是否收到旧文件（终端无权限读）、Windows。

## P1 数据安全项处理结果（2026-12-30）

- 8：没有 GPS 时也把手选地区写进归档副本（`bv-xmp` 新增 `PlacePatch::Names`；照片已带任何地名时不动）。
- 9：批量补选的地区可再次改选，GPS 得出的地区不动。
- 10：移除作品、记录版前先确认，默认焦点在「取消」。
- 11：缩略图地址带版本号，改过数据即换地址。
- 12：归档盘离线或未设置时拒绝改鸟种，数据库不动。

校验：`cargo test` 547（看图版 347）、`bv-xmp` 测试、clippy 无警告、`pnpm test` 609、两版前端测试与构建通过。实机（复制样张）验了删除确认、Esc 取消、移除后归档文件仍在、缩略图显示。批量改选、离线改种、无 GPS 写地名只有单元测试。

## 缺的功能处理结果（2026-12-30）

- 6：记录版缩略图按 `report.db` 的鸟框裁剪（与网格同一套保头规则）。
- 7：图鉴页可拖入成片或文件夹（`dropped_folders` 增加 `includeFiles`；Windows 消息前缀 `pathDrop:`）。
- 13：分析可取消，界面立即返回，后台做完当前这张停止。
- 14（部分）：作品卡可编辑评级、备注、标签（只存图鉴库，不写照片文件）。移除入口原本就在详情页；按标签/地区筛选、生命之树地区过滤未做。

校验：`cargo test` 549（看图版 347）、clippy 无警告、`pnpm test` 611、两版前端测试与构建通过。实机（复制样张）验了取消识别、编辑保存。当天接管全屏补验（macOS）：右键记录版缩略图按鸟裁剪、整只鸟完整；从访达拖入单张与文件夹、拖动高亮、重复提示；拖入后记录版升级为精修。**仍未实机验**：Windows。

## v5.0.6 以来的复审与再次点验（2026-12-30）

- 复审列出的 19 条已全部修复，涉及归档与替换、识别与取消、地区页、动图和常驻引擎。
- 归档：高清版替换低清版时沿用已确认的鸟种；像但不确定是同一张时默认两张都留。
- 鸟种来源：照片自带标题或关键词 → 库里同一张已确认的 → 文件名或文件夹名 → 原片选片记录 `report.db`（`atlas/culled.rs`）→ 重新识别。
  选片记录要求拍摄时间同一秒，且文件名带原片编号；看不出编号时，同一相机那一秒的记录必须全是同一种鸟。真实记录 2690 张只读回测，没有带错。
- 动图：GIF 选色给小块鲜艳颜色留 64 个名额，红眼圈、红嘴不再变成褐色（`core/animation/pipeline.py` 的 `_palette`）。

校验：`cargo test` 576（看图版 348）、clippy 无警告、`pnpm test` 619、`test:viewer` 23、`pytest` 全过。
实机（macOS，照片副本与独立标识的测试版）：归档、核对窗、改鸟种、地区页、离线设置、动图修正鸟眼、GIF 与 MP4 导出、读图和写文件途中取消。
GIF 新选色只用源码引擎实际导出过，没有在测试版界面里再点一次。

**未验**：Windows。动图修复要重建内置引擎后才会进安装包。

## 校验结果

- `cargo test`：530 通过，10 忽略（其中 `atlas::` 11 个）
- `cargo clippy --all-targets`：无警告；`cargo check --no-default-features` 通过（2 个 dead_code 警告，与本功能无关）
- `pnpm test`：558 通过；`pnpm build` 通过
- `test_build_species_ref.py`：14 通过；`species_ref.sqlite` integrity_check ok，44 目中文名齐全，343 个地区名录无悬空 `class_id`
- **未做**：没有启动应用实机点验，没有在 Windows 上验证

## P0：必须先修

### 1. 选片主流程的鸟种搜索失效
`stats_search_species` 随 `stats/` 一起删掉了，`src/api.ts:1604` 仍在调用。
影响：`MetadataSections.tsx`、`InfoSections.tsx`、`useCulling.tsx`（改鸟种）、`Rarity.tsx`。不开实验室功能的用户也会中招。
修法：在 `culling` feature 下提供同名命令（基于 `species_ref::search`），返回字段对齐 `SpeciesRefInfo`。
验收：加一个测试，扫描前端所有 `invoke("…")` 名称，逐个确认已在 `generate_handler!` 注册。

### 2. 收件箱超过 500 个文件后，新成片可能永远发现不了
`ingest.rs:578` 先按 500 张截断，再过滤已处理文件。实测：2000 张已处理 + 20 张新图，结果 `pending = 0`。
默认是复制归档，源文件一直留在收件箱，所以必然累积到上限。
`ingest.rs:737`（拖入/选择文件夹）同样先截断后去重。
修法：先过滤 `inbox_seen` / 内容指纹，再对**待处理**列表限量；界面要提示 `truncated`。

### 3. 改鸟种后，XMP 里旧鸟种关键词还在
`archive.rs:297` 用 `KeywordsPatch::Append`。实测改种后关键词为：
`Laughing Kookaburra, 笑翠鸟, Dacelo novaeguineae, 翠鸟科, Sacred Kingfisher, 白眉翡翠, Todiramphus sanctus`
修法：改种时先移除旧鸟种写入的关键词（en/zh/sci/科名），再追加新的；保留用户自己的关键词。
验收：现有测试补一条「旧鸟种关键词不存在」。

### 4. 「高清版替换」会永久删除旧归档文件
`archive.rs:498` 用 `fs::remove_file`。是否同一张照片由 EXIF + dHash 推断，判错就丢文件。
另外用户在核对窗里改了鸟种时，`IngestReviewModal.tsx:132` 仍带 `replaceArtworkId`，旧作品会被直接覆盖成另一个鸟种。
修法：旧文件移入回收站；所选鸟种与旧作品不同时不做替换，按新作品入库。

### 5. 基线落后 `sp5` 32 个提交
改动压在已并入 `sp5` 的动图分支上。与 `sp5` 重叠的文件：`lib.rs`、`thumbs.rs`、`App.tsx`、`culling/types.ts`、`useCulling.tsx`、三个语言包、`styles.css`、`stats/bbox.rs`（`sp5` 有改动，本次删除）。
修法：从 `sp5` 开独立分支，把改动移过去，重跑全部校验。`bird_crop.rs` 已含 `head_frame_with`，合并后确认 `thumbs.rs` 的调用方接上。

## P1：功能与交付说明不符，或会误导用户

6. 右键「记录版」没有按鸟裁剪：`useCulling.tsx` 固定传 `birdBbox: null`，存下的是整图缩略图。应由后端从 `report.db` 查 `bird_bbox`。
7. 没有拖拽入库：`src/atlas/` 里没有任何拖放处理。
8. 手动补选的地区只在有 GPS 时写入 XMP（`archive.rs:274`，实测未写入）。
9. 批量补选地区只能生效一次：选错后再选别的不会覆盖（`IngestReviewModal.tsx:105`）。
10. 作品、记录版删除都是单击即删、无确认（`SpeciesArchiveDetail.tsx:612`）。备注、评级、标签随之丢失，收件箱也不再提示这张。
11. 缩略图地址不带版本号且缓存一年（`atlasApi.ts:420`、`thumbs.rs:202`）：按代码推断，高清替换后仍显示旧图，删除后 id 复用可能显示别的照片。
12. 归档盘离线时改鸟种：数据库改了，文件和 XMP 没改，界面无提示（`archive.rs:624`）。应拒绝并报 `archive_root_offline`。
13. 批量准备（含 AI 识别）不能取消。
14. 计划内未做：编辑标签/备注/评级（`atlasUpdateArtwork` 无人调用）、成片库里移除、按标签/地区筛选、生命之树地区过滤。

## P2

- `app/CLAUDE.md`、`docs/Design.md`、`PROGRESS.md` 仍描述旧 `stats/`；缺 `DELIVERY` 交付说明。
- 非 JPEG 成片的 `.xmp` 边车不随归档复制，改种时也不搬。
- `statsNew`（`ShortcutBar.tsx`、`culling/types.ts`）已无入口。
- 旧测试随 `stats/` 删除，`atlas::` 只有 11 个测试；移动模式、三种目录模板、离线归档盘、迁移 v1→v2 没有覆盖。
