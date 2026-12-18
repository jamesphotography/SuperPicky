# 单张 / 对比视图滚轮与捏合缩放 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 单张/对比视图里捏合与鼠标滚轮以指针为中心连续缩放，触控板双指滑动在放大时平移。

**Architecture:** 纯函数模块 `src/wheelZoom.ts`（区分事件类型、算新比例、算锚点中心）+ `Loupe.tsx` 的 `Frame` 上挂一个非 passive 的原生 `wheel` 监听；`useZoom.changeZoom` 加「不要动画」选项。

**Tech Stack:** React 19 + TS，vitest。

**Spec:** `docs/superpowers/specs/2026-12-10-loupe-wheel-zoom-design.md`

## Global Constraints

- 缩放比例以「1:1 物理像素」为 1（同 `ZOOM_STEPS`）；上限 3（300%）；低于适合比例 → `"fit"`。
- 连续缩放不加过渡动画。
- 适合窗口时滑动不翻页、不做任何事。
- 区分：`ctrlKey` → pinch；`deltaMode !== 0`，或 `deltaX === 0` 且 `wheelDeltaY` 非 0 且是 120 的整数倍 → mouse；其余 → trackpad。

## Review Focus

1. 小图（适合比例 ≥ 3 或 ≥ 1:1，如无人机小预览）→ 放大上限不能低于适合比例，不能把「适合」再缩小（Task 1 `clampRatio_small_image`）。
2. 放大到图边缘再继续平移 → 中心被夹住，不会把图拖出视野（Task 2 复用现有 `clampAxis`）。
3. 捏合到最小 → 回到 `"fit"` 后再捏合放大要能继续（Task 1 `zoom_from_fit`）。
4. 对比视图两边同步缩放，锚点用当前悬停那一侧（Task 2 手动验证）。
5. 滚轮事件不能让整页/网格滚动（`preventDefault`，非 passive 监听）。

---

### Task 1: `src/wheelZoom.ts` 纯函数

**Interfaces — Produces:**
```ts
export type WheelKind = "pinch" | "mouse" | "trackpad";
export function classifyWheel(e: { ctrlKey: boolean; deltaMode: number; deltaX: number; deltaY: number; wheelDeltaY?: number }): WheelKind;
export const MAX_RATIO = 3;
/** New ratio after one wheel event; "fit" when it falls to or below fitRatio. */
export function wheelRatio(ratio: number, deltaY: number, kind: "pinch" | "mouse", fitRatio: number): number | "fit";
/** Centre (image fraction) that keeps image point n under pointer p after scaling to s px-per-image-px. */
export function anchorCenter(n: number, p: number, view: number, size: number, s: number): number;
```
- [ ] 失败测试 `src/wheelZoom.test.ts`：classify 三类（ctrlKey→pinch；`deltaMode:1`→mouse；`deltaX:0, deltaY:-4, wheelDeltaY:120`→mouse；`deltaX:1.5, deltaY:-3, wheelDeltaY:9`→trackpad）；`wheelRatio(1,-100,"mouse",0.3) > 1`；`wheelRatio(1,100,"mouse",0.3) < 1`；放大到不超过 3；缩到 ≤ fit → `"fit"`；`zoom_from_fit`：`wheelRatio(0.3,-10,"pinch",0.3)` > 0.3；`clampRatio_small_image`：fit=4 时上限为 fit（返回 "fit" 或 ≥ 4 均可，但绝不 < 4 的数字）；`anchorCenter(0.5, 500, 1000, 2000, 1) === 0.5`、`anchorCenter(0.25, 250, 1000, 2000, 1) === 0.5`。
- [ ] `pnpm exec vitest run src/wheelZoom.test.ts` 失败 → 实现 → 通过。缩放倍数：mouse `exp(-deltaY * 0.002)`，pinch `exp(-deltaY * 0.01)`。
- [ ] 提交 `feat(loupe): wheel/pinch zoom math`

### Task 2: 接到 `Frame` + 快捷键栏

**Files:** `src/Loupe.tsx`、`src/ShortcutBar.tsx`、i18n（zh-CN/zh-TW/en）

- [ ] `changeZoom(z, c?, opts?: { animate?: boolean })`，默认动画不变。
- [ ] `Frame` 根 div 用 `useEffect` 挂 `wheel`（`{ passive: false }`）：pinch/mouse → `preventDefault`，以指针点为锚点 `wheelRatio` + `anchorCenter` → `onZoom(r, c, {animate:false})`；trackpad 且 `zoomed && canPan` → `preventDefault`，`onCenter` 按 `deltaX/deltaY / (W*s)` 平移并 `clampAxis`；trackpad 且未放大 → 不处理。
- [ ] 快捷键栏 loupe/compare 加 `[["@pinch", "@wheel"], "zoom"]` 类条目（照现有 `@click`/`@drag` 的 i18n 写法）。
- [ ] `pnpm test`、`pnpm exec tsc --noEmit` 通过；release 构建；`BV_OPEN` + `BV_LOUPE=fit` 截图确认没坏；手感需用户试。
- [ ] 提交 `feat(loupe): pinch and wheel zoom, trackpad pan`；更新 PROGRESS.md。
