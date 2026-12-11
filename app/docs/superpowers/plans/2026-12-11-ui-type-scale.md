# 界面字号 / 颜色 / 图标整理 + 界面大小 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 默认字号整体大一档，设置里加「界面大小」（标准/大/特大），同时统一颜色 token 和图标尺寸。

**Architecture:** 字号 token 改 rem，`<html>` 的 font-size = 16px × 系数（由 `settings.ts` 写入），Tailwind 的 rem 间距随之缩放；照片区由 JS 按 px 算，不受影响。语义色和图标尺寸收成 token / 常量，再加一个扫描源码的测试防回退。

**Tech Stack:** React 19, TypeScript, Tailwind v4 (`@theme`), lucide-react, vitest（node 环境，无 jsdom）。

**Spec:** `docs/superpowers/specs/2026-12-11-ui-type-scale-design.md`（实现前必读，所有取值以它为准）

## Global Constraints

- **不提交（no git commit）**。用户试用后才提交。所有改动留在工作区，分支 `feat/ui-type-scale`。
- 单张视图 100% 仍为 1:1 像素；网格/胶片条缩略图请求尺寸不随界面大小变化。禁止用 WebView `setZoom`。
- 字号阶梯（rem）：2xs 0.6875 / xs 0.75 / sm 0.8125 / base 0.875 / md 0.9375 / lg 1.0625 / xl 1.3125。
- 界面大小系数：standard 1、large 1.125、xlarge 1.25；根字号 = 16 × 系数 px。
- 图标尺寸（rem 字符串）：xs "0.75rem"、sm "0.875rem"、md "1rem"、lg "1.25rem"；欢迎页大图标 "2.75rem"。
- tsx 里禁止：`text-[Npx]`、数字 `size={N}`（lucide 图标）、Tailwind 原生色板名（amber/emerald/sky/red/orange/green/yellow/blue…）、hex 颜色。例外见 Task 5 白名单。
- 每个任务结束跑 `pnpm test` 和 `pnpm exec tsc --noEmit`，必须全绿。

## Review Focus

- 特大档下固定高度容器里的文字被截断（`h-6`/`h-7` 按钮、网格说明行、胶片条标记、生涯列表卡片）→ 应完整显示。Task 2 用 rem/乘系数处理，最终截图验收。
- 切换界面大小后虚拟列表（Grid / Filmstrip / LifeList）行高不更新 → 应立即重排。Task 2 让 `estimateSize` 依赖 `useUiScale()` 并在变化时 `measure()`。
- localStorage 里旧设置没有 `uiSize` 或值非法 → 应按 standard 处理。Task 1 测试覆盖。
- 中灰主题照片周围背景被改动 → `bg-primary` 必须保持 112。Task 1 只改面板色。
- 小尺寸 ✕/✓ 标记换成 rem 后变糊或变细 → 线宽保持 2.5（勾 3.5→保留粗线）。Task 3。

---

### Task 1: Token、`uiSize` 设置、设置面板

**Files:**
- Modify: `src/styles.css`（`@theme` 字号改 rem；新增 `--color-bg-tertiary`、`--color-warning/success/info/danger`；暗色 `text-tertiary` → rgb(128,128,128)；中灰主题按 spec「对比度」一节调面板与文字色，`bg-primary` 保持 112）
- Modify: `src/settings.ts`
- Modify: `src/App.tsx`（设置面板「主题」行下面加「界面大小」行，用 `SegmentedControl`）
- Modify: `src/i18n/locales/{zh-CN,zh-TW,en}.json`（`settings.uiSize`、`uiSizeStandard`、`uiSizeLarge`、`uiSizeXLarge`；中文：界面大小 / 标准 / 大 / 特大）
- Test: `src/settings.test.ts`（新建）

**Interfaces:**
- Produces（`src/settings.ts`）：
  - `export type UiSize = "standard" | "large" | "xlarge"`；`Settings.uiSize: UiSize`，默认 `"standard"`
  - `export const UI_SCALE: Record<UiSize, number>`
  - `export function uiScaleOf(size: unknown): number` —— 非法值返回 1
  - `export function uiScale(): number` —— 当前设置的系数
  - `export function useUiScale(): number` —— React hook
  - 加载时与 `updateSettings` 中设置 `document.documentElement.style.fontSize = \`${16 * scale}px\``（与 theme 同处，带 `typeof document` 守卫）
- 语义色 token 取值：warning `#fcd34d`、success `#4ade80`、info `#7dd3fc`、danger `#f87171`；`bg-tertiary` 暗色 `rgb(50,50,50)`，中灰约 `rgb(110,110,110)`。

- [x] **Step 1: 写失败测试** `src/settings.test.ts`：
  - `UI_SCALE` 等于 `{ standard: 1, large: 1.125, xlarge: 1.25 }`
  - `uiScaleOf("large") === 1.125`；`uiScaleOf(undefined) === 1`；`uiScaleOf("huge") === 1`
  - `getSettings().uiSize === "standard"`（node 环境无 localStorage，走默认）
  - `updateSettings({ uiSize: "xlarge" })` 后 `uiScale() === 1.25`
- [x] **Step 2:** `pnpm test src/settings.test.ts` → FAIL（导出不存在）
- [x] **Step 3:** 实现 settings.ts 改动、styles.css token、设置面板行、i18n
- [x] **Step 4:** `pnpm test` 与 `pnpm exec tsc --noEmit` → 全 PASS（`src/i18n/*Keys.test.ts` 会检查三种语言 key 一致）

### Task 2: 去掉写死 px 的字号和尺寸

**Files:**
- Modify: 所有含 `text-[9px]`/`text-[10px]`/`text-[11px]` 的 tsx（约 24 个文件；`grep -rlE "text-\[(9|10|11)px\]" src`）→ `text-2xs`（9、10px）/ `text-xs`（11px）
- Modify: `src/styles.css` 网格/胶片条段：`.grid-caption` 高 24px → 1.5rem；`.grid-caption .stars` 10px、`.film-marks` 9px → `var(--text-2xs)`，`.film-marks` line-height 13px → 1.2；`.select-tick` 16/12px → 1rem/0.75rem、偏移同比 rem；`.label-dot` 8px → 0.5rem；`.grid-image` 内边距 → rem
- Modify: `src/Workspace.tsx` `w-[300px]` → `w-[18.75rem]`；其余 `[wh]-/min-w-/max-w-/max-h-[Npx]` 共 7 处 → 等值 rem（px/16）
- Modify: `src/Filmstrip.tsx`：`FILMSTRIP_HEIGHT` 保留为基准常量，使用处改为 `FILMSTRIP_HEIGHT * useUiScale()`（含导出给 App 的布局计算处——`grep -rn FILMSTRIP_HEIGHT src`）；cell 尺寸同理
- Modify: `src/stats/LifeList.tsx`：`CARD_H`、`GAP` 乘 `useUiScale()`；scale 变化时调用 virtualizer `measure()`
- Modify: `src/Grid.tsx`：scale 变化时 virtualizer `measure()`（单元格大小本身不乘系数）

**Interfaces:**
- Consumes: `useUiScale()`（Task 1）

- [x] **Step 1:** 做上述替换
- [x] **Step 2:** `grep -rnE "text-\[[0-9]+px\]|font-size:\s*[0-9]+px" src` → 无输出
- [x] **Step 3:** `pnpm test`、`pnpm exec tsc --noEmit` → PASS

### Task 3: 图标尺寸统一

**Files:**
- Create: `src/ui/Icon.tsx`，并从 `src/ui/index.ts` 导出
- Modify: 所有 `size={N}` 的 lucide 用法（约 100 处）

**Interfaces:**
- Produces: `export const ICON = { xs: "0.75rem", sm: "0.875rem", md: "1rem", lg: "1.25rem", hero: "2.75rem" } as const`；用法 `<X size={ICON.sm} />`（不做 `<Icon>` 组件）

映射（按用途，不按原数字机械替换；拿不准时用 sm）：
- `xs`：网格/胶片条/信息栏里与小字同行的标记——Film、Crown、Feather、Sparkles、拒绝 X、旗标、选中勾（原 8–11）。`Grid.tsx` 选中勾 `small ? 8 : 11` → `small ? "0.5rem" : ICON.xs`（勾随 `.select-tick` 缩放）
- `sm`：按钮、菜单、列表行、工具栏、文件夹树（原 12–14）——默认
- `md`：对话框标题、提示条（AlertTriangle、CheckCircle2）、折叠箭头、`SegmentedControl`（原 15–16）
- `lg`：欢迎页 History（原 20）；`hero`：欢迎页 Images（原 44）
- 线宽：删除除以下外的所有 `strokeWidth`：拒绝 X 的 2.5、选中勾的 3.5、`FocusOverlay` SVG 描边（不是 lucide，不动）、欢迎页 Images 改 1.5、History 删掉（默认 2）
- 评分星：`src/stats/statsShared.tsx` 的 lucide `Star`（评分用途）→ `★` 字符（`text-star`）。`FolderPanel`、`FileOpsDialogs` 的 `Star` 是收藏夹，保留，尺寸套 ICON，颜色 `fill-star text-star`

- [x] **Step 1:** 新建 `ICON`，逐文件替换
- [x] **Step 2:** `grep -rnE "size=\{[0-9]" src --include='*.tsx'` → 无输出
- [x] **Step 3:** `pnpm test`、`pnpm exec tsc --noEmit` → PASS

### Task 4: 语义色替换

**Files:**
- Modify: 所有用 Tailwind 原生色板的 tsx（`grep -rlE "\b(text|bg|border|ring|fill|from|to)-(amber|emerald|sky|red|orange|green|yellow|blue|rose)-" src`）
- Modify: `src/FocusOverlay.tsx`：3 个 hex → `var(--color-info)` / `var(--color-success)` / `var(--color-warning)`
- Modify: `src/metadata/PlaceEditor.tsx`：图钉 `#ef4444` → `var(--color-danger)`，`#fff` → `white`

映射：amber-* → `warning`；emerald-* → `success`；sky-* → `info`；red-* → `danger`；orange-400（找出用途，多半是警告/测速）→ `warning` 或已有 `speed-orange`。深浅差异用透明度表达：原 `-100/-200` 正文 → `text-warning`，原 `-200/80` → `text-warning/80`，`bg-amber-500/10` → `bg-warning/10`，`border-amber-500/40` → `border-warning/40`，`bg-amber-400`（实心）→ `bg-warning`。`bg-sky-600/85`（胶片条视频时长角标）→ `bg-info/85` 且文字改 `text-bg-primary` 保证对比度。`text-white`/`bg-black/NN`（照片上叠加层）保留，不算原生色板。

- [x] **Step 1:** 替换
- [x] **Step 2:** 上面的 grep → 无输出；`grep -rnE "#[0-9a-fA-F]{3,6}\b" src --include='*.tsx'` → 无输出
- [x] **Step 3:** `pnpm test`、`pnpm exec tsc --noEmit` → PASS

### Task 5: 防回退测试

**Files:**
- Create: `src/styleGuard.test.ts`

测试读取 `src/**/*.tsx`（用 `node:fs` 递归，跳过 `*.test.tsx`），对每个文件断言不含：
- `/text-\[\d+px\]/`
- `/\bsize=\{\d/`
- `/\b(text|bg|border|ring|fill|stroke|from|to)-(amber|emerald|sky|red|orange|green|yellow|blue|rose|lime|teal|cyan|indigo|violet|purple|pink|slate|gray|zinc|neutral|stone)-\d/`
- `/#[0-9a-fA-F]{3,8}\b/`（白名单：无；Task 4 已清掉）

失败信息带文件名和匹配行。另断言 `src/styles.css` 的 `@theme` 里 `--text-*` 全部以 `rem` 结尾。

- [x] **Step 1:** 写测试，`pnpm test src/styleGuard.test.ts` → PASS（前面任务已清理；若 FAIL，修源码而不是放宽正则）
- [x] **Step 2:** 临时在任一 tsx 加 `text-[11px]` 确认测试 FAIL，再撤回
- [x] **Step 3:** `pnpm test`、`pnpm exec tsc --noEmit`、`pnpm build` → PASS

### Task 6: 构建与文档

- [x] **Step 1:** `export PATH=/opt/homebrew/opt/rustup/bin:$PATH && pnpm tauri build --no-bundle` → 成功
- [x] **Step 2:** 更新 `docs/PROGRESS.md`：记录本功能、三档系数、待用户手动验收项（三档 × 两主题截图：网格、单张+胶片条、对比、侧栏、设置、导入对话框、鸟类统计）
- [x] **Step 3:** 更新 `CLAUDE.md` Layout 中 `src/` 一行：`ui/Icon.tsx` ICON 尺寸、`styleGuard.test.ts` 规则
- [x] 不提交
