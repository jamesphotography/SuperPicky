# 面板开关与专注模式 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** F7/F8 单独开关左右栏，Tab 开关两栏，Shift+Tab 专注模式（藏掉工具栏、两栏、快捷键栏、胶片条），左右栏状态记忆，侧栏边缘有收起把手。

**Architecture:** 一个纯函数状态模块 `src/panelLayout.ts` 管全部规则（可单测）；`App.tsx` 用它替换现有 `panels` / `filmstrip` 两个 state，按结果决定渲染；`Workspace.tsx` 分别接收左右开关并画把手。

**Tech Stack:** React 19, TS, Tailwind v4, lucide-react, vitest（node 环境）。

**Spec:** `docs/superpowers/specs/2026-12-11-panels-focus-mode-design.md`

## Global Constraints

- **不提交**。在当前分支 `feat/ui-type-scale` 上继续（它有未提交的界面改版，别动那些改动以外的东西，别 stash/reset）。
- 遵守 `src/styleGuard.test.ts` 的规则：图标用 `ICON.*`，颜色用 token，Tailwind 任意值不用 px（唯一例外：专注模式拖动条高度 28px 用内联 `style={{ height: 28 }}`，因为红绿灯是固定大小）。
- 每个任务后 `pnpm test`、`pnpm exec tsc --noEmit` 全绿。

## Review Focus

- 在输入框（重命名、搜索、地点编辑）里按 Tab / Shift+Tab / F7 / F8 → 不应触发面板切换；检查现有按键处理是否已经跳过输入框，新键走同一路径。
- 专注模式里打开对话框 / 右键菜单 → 正常显示；退出后布局完全恢复。Task 1 测试覆盖恢复。
- 专注模式下切到鸟类统计页或回首页 → 不应卡在无工具栏状态：打开统计页或回首页时自动退出专注模式。Task 2。
- 旧设置没有 `panelLeft` / `panelRight` → 默认两栏都开。Task 1 测试覆盖。
- 窗口很窄时把手不应盖住网格的滚动条：把手放在 `main` 外侧的间隙里或只占边缘 0.5rem。Task 3 截图检查。

---

### Task 1: 状态规则模块 + 设置字段

**Files:**
- Create: `src/panelLayout.ts`
- Create: `src/panelLayout.test.ts`
- Modify: `src/settings.ts`（`panelLeft: boolean`、`panelRight: boolean`，默认 `true`）
- Modify: `src/settings.test.ts`（默认值断言）

**Interfaces（Produces）:**
```ts
export interface Panes { left: boolean; right: boolean; filmstrip: boolean }
export interface PanelLayout extends Panes { focus: Panes | null } // focus = 进入专注前保存的状态
export function initialLayout(left: boolean, right: boolean): PanelLayout // filmstrip true, focus null
export function toggleSides(s: PanelLayout): PanelLayout   // 专注中 → exitFocus；否则 (left||right) ? 都关 : 都开
export function toggleFocus(s: PanelLayout): PanelLayout   // 专注中 → exitFocus；否则保存当前三项，三项全关，focus=保存值
export function exitFocus(s: PanelLayout): PanelLayout     // focus 为 null 时原样返回
export function togglePane(s: PanelLayout, which: keyof Panes): PanelLayout // 只翻这一项，focus 不变
export const inFocus = (s: PanelLayout): boolean => s.focus !== null
```

- [x] **Step 1: 写失败测试** `panelLayout.test.ts`：
  - `toggleSides`：{L开R关} → 都关；{都关} → 都开；{都开} → 都关
  - `toggleFocus` 从 {L开R关F开} 进入：三项全 false、`inFocus` 为 true；再 `togglePane(...,"right")` 后 right 为 true；`toggleFocus` 退出 → 恢复 {L开R关F开}、focus null
  - 专注中 `toggleSides` 等同退出（恢复原状态）
  - `exitFocus` 对非专注状态返回相等对象
  - `settings.test.ts`：`getSettings().panelLeft === true && panelRight === true`
- [x] **Step 2:** `pnpm test src/panelLayout.test.ts` → FAIL
- [x] **Step 3:** 实现
- [x] **Step 4:** `pnpm test`、`pnpm exec tsc --noEmit` → PASS

### Task 2: 接入 App（按键、渲染、记忆）

**Files:**
- Modify: `src/App.tsx`
- Modify: `src/ShortcutBar.tsx`、`src/i18n/locales/{en,zh-CN,zh-TW}.json`

**Interfaces:** Consumes Task 1 全部导出；`Workspace` 新 props 见 Task 3（本任务先传 `showLeft`/`showRight`，把手回调 `onToggleLeft`/`onToggleRight`/`handles`）。

- 用 `const [layout, setLayout] = useState(() => initialLayout(getSettings().panelLeft, getSettings().panelRight))` 替换 `panels`（App.tsx:146）和 `filmstrip`（App.tsx:170）两个 state；所有读 `filmstrip` 的地方改 `layout.filmstrip`。
- 按键（App.tsx:1286 附近，保持在现有 `metaKey/ctrlKey/altKey` 早退之后、与现有 Tab/F6 同处）：`Tab` 且 `shiftKey` → `toggleFocus`；`Tab` → `toggleSides`；`F6/F7/F8` → `togglePane(filmstrip/left/right)`。都 `preventDefault()`。
- 记忆：`useEffect` 在 `!inFocus(layout)` 时把 `layout.left/right` 与设置不同则 `updateSettings({ panelLeft, panelRight })`。
- 渲染：
  - 专注中不渲染 `<header>`（App.tsx:1413），macOS 下改渲染 `<div data-tauri-drag-region className="shrink-0" style={{ height: 28 }} />`；非 macOS 什么都不渲染。
  - 快捷键栏条件改为 `settings.shortcutBar && !inFocus(layout)`。
  - `Workspace`：`showLeft={layout.left && !statsOpen}`、`showRight={layout.right && !statsOpen}`、`handles={!inFocus(layout) && !statsOpen}`。
  - 打开统计页、回首页时 `setLayout(exitFocus)`（找 `setStatsOpen(true)` 和设置 `home` 为 true 的地方）。
- 快捷键栏：把各视图里的 `[["Tab"], "panels"]` 改为三项：`[["Tab"], "panels"]`、`[["⇧Tab"], "focusMode"]`、`[["F7", "F8"], "leftRightPanel"]`。i18n 键与文案：
  - `panels`：隐藏两侧面板 / 隱藏兩側面板 / Side panels
  - `focusMode`：专注模式 / 專注模式 / Focus mode
  - `leftRightPanel`：左栏 / 右栏 · 左欄 / 右欄 · Left / right panel
  （键名放在现有 `panels` 同一对象里；`src/i18n/*Keys.test.ts` 会检查三语一致）
- [x] **Step 1:** 实现上述改动
- [x] **Step 2:** `pnpm test`、`pnpm exec tsc --noEmit` → PASS

### Task 3: Workspace 分栏与边缘把手

**Files:**
- Modify: `src/Workspace.tsx`
- i18n：`panels.toggleLeft`「显示/隐藏左栏」、`panels.toggleRight`「显示/隐藏右栏」（繁中、英文同理），用作把手的 `aria-label`/`title`

**Interfaces（Produces）:**
```ts
interface Props {
  layout: LayoutId; showLeft: boolean; showRight: boolean; handles: boolean;
  onToggleLeft: () => void; onToggleRight: () => void;
  left: ReactNode; center: ReactNode; right: ReactNode; overlay?: ReactNode;
}
```
- 把手：放在 `main` 内部左右边缘的绝对定位按钮，宽 `w-2`、上下居中、高 `h-16`，平时 `opacity-0`，`main` hover 时 `opacity-60`，自身 hover `opacity-100`，背景 `bg-bg-primary/70`，圆角，图标 `ChevronLeft`/`ChevronRight`（`ICON.xs`，方向表示点击后的效果：左栏开着时左把手显示 `‹`，关着显示 `›`；右边相反）。`z-index` 高于网格但低于对话框（用 `z-20`）。`handles` 为 false 时不渲染。
- [x] **Step 1:** 实现
- [x] **Step 2:** `pnpm test`、`pnpm exec tsc --noEmit`、`pnpm build` → PASS
- [x] **Step 3:** `export PATH=/opt/homebrew/opt/rustup/bin:$PATH && pnpm tauri build --no-bundle` → 成功
- [x] **Step 4:** 更新 `docs/PROGRESS.md`（新小节：按键、记忆规则、待验收）与 `CLAUDE.md`（`src/` 一行加 `panelLayout.ts`）
- [x] 不提交
