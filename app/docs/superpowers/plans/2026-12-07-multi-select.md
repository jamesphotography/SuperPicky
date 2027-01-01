# 多选 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 网格和胶片条支持 Lightroom 式多选（⌘ / Shift 单击、⌘A、⌘D、Shift+方向键），打标记在网格中作用于整个选择。

**Architecture:** 选择逻辑写成纯函数模块 `src/selection.ts`（用 vitest 测），`App.tsx` 用一个 `Selection` 状态取代 `selected`，`selected` 改为由它派生的"当前张"，所以信息面板、单张、对比等使用 `selected` 的地方不用改。格子只收布尔值，保持 memo 有效。

**Tech Stack:** React 19 + TS，TanStack Virtual，vitest（新增 devDependency，仅用于纯逻辑）。

**Spec:** `docs/superpowers/specs/2026-12-07-multi-select-design.md`

## Global Constraints

- 网格滚动 60 fps、0 掉帧不能退步（`BV_BENCH=1` 验证），包括 ⌘A 选中一万多张之后。
- `Thumb` / `FilmCell` 是 memo 组件：传给每个格子的是 `boolean`，不能传集合。
- 批量打标记逐张调用现有的 `updateMark` / `toggleLabel`（写 XMP 走已有的顺序队列），不改后端。
- 改快捷键时同步更新 `ShortcutBar.tsx` 的 `ITEMS` 和三份 i18n（`src/i18n/locales/{zh-CN,zh-TW,en}.json`）的 `keys`。
- 测试只用 `samples/` 里的副本文件夹打标记；用户原片只读。
- **不自行提交**：用户的规则是"构建 + 截图 → 用户手动试用 → 用户要求时才提交"。
- 非交互 shell 先 `export PATH=/opt/homebrew/opt/rustup/bin:$PATH`。

## Review Focus

1. ⌘A 后再滚动大文件夹（2026 全库 12967 项）：仍 60 fps。→ Task 3 的验证步骤。
2. 选择中有照片被筛选掉，再按 0–5：只改仍可见的照片。→ Task 1 `prune` 测试 + Task 2 在 `items` 变化时调用 `prune`。
3. Shift 单击时还没有锚点（刚打开文件夹）：等同于单击。→ Task 1 测试 `range without anchor`。
4. 在单张视图里按星级：只改当前张，即使选中了多张。→ Task 2 步骤。
5. 打开另一个文件夹：选择清空，不会把旧下标带到新文件夹。→ Task 2 步骤（`load` 里重置）。

---

### Task 1: 选择逻辑 `src/selection.ts`

**Files:**
- Create: `src/selection.ts`, `src/selection.test.ts`
- Modify: `package.json`（devDependency `vitest`，script `"test": "vitest run"`）

**Interfaces:**
- Produces:
  ```ts
  export interface Selection { active: number | null; anchor: number | null; set: ReadonlySet<number> }
  export const EMPTY: Selection;
  export function single(idx: number): Selection;                          // set={idx}, active=anchor=idx
  export function toggle(s: Selection, idx: number, items: readonly number[]): Selection; // ⌘ 单击；加入时 active=anchor=idx；取消的是 active 时，active 换成集合里按 items 顺序最近的一张（空则 null）
  export function range(s: Selection, idx: number, items: readonly number[]): Selection; // Shift 单击：anchor..idx（按 items 顺序），anchor 不变，active=idx
  export function extendTo(s: Selection, pos: number, items: readonly number[]): Selection; // Shift+方向键：等同 range(s, items[pos])
  export function all(s: Selection, items: readonly number[]): Selection;  // ⌘A：active 保留（若不在 items 则取 items[0]）
  export function onlyActive(s: Selection): Selection;                    // ⌘D
  export function prune(s: Selection, items: readonly number[]): Selection; // 去掉不在 items 中的；active 被去掉时 active=items[0]??null 且集合只剩它
  export function contextPick(s: Selection, idx: number): Selection;      // 右键：已在集合中→只改 active；否则 single(idx)
  export function targets(s: Selection): number[];                        // 集合（升序）；空集合时 [active] 或 []
  export function isMulti(s: Selection): boolean;                         // set.size > 1
  ```

- [ ] **Step 1: 装 vitest，写失败的测试** `src/selection.test.ts`，至少包含：
  ```ts
  const items = [10, 11, 12, 13, 14];
  test("single", () => expect(targets(single(12))).toEqual([12]));
  test("toggle adds and removes", () => {
    const s = toggle(single(10), 12, items);
    expect(targets(s)).toEqual([10, 12]); expect(s.active).toBe(12);
    const t = toggle(s, 12, items);
    expect(targets(t)).toEqual([10]); expect(t.active).toBe(10);
  });
  test("range follows item order, keeps anchor", () => {
    const s = range(single(13), 11, items);
    expect(targets(s)).toEqual([11, 12, 13]); expect(s.anchor).toBe(13); expect(s.active).toBe(11);
  });
  test("range without anchor", () => expect(targets(range(EMPTY, 12, items))).toEqual([12]));
  test("all keeps active", () => { const s = all(single(12), items); expect(s.set.size).toBe(5); expect(s.active).toBe(12); });
  test("onlyActive", () => expect(targets(onlyActive(all(single(12), items)))).toEqual([12]));
  test("prune drops hidden, replaces active", () => {
    const s = prune(toggle(single(10), 12, items), [11, 12]);
    expect(targets(s)).toEqual([12]);
    expect(prune(single(10), [11, 12]).active).toBe(11);
  });
  test("contextPick", () => {
    const s = toggle(single(10), 12, items);
    expect(targets(contextPick(s, 10))).toEqual([10, 12]);
    expect(targets(contextPick(s, 13))).toEqual([13]);
  });
  ```
- [ ] **Step 2:** `pnpm add -D vitest && pnpm test` → FAIL（模块不存在）。
- [ ] **Step 3: 实现** `src/selection.ts`。`range` 用 `items.indexOf` 定位锚点和目标，锚点不在 `items` 中时按单击处理。所有函数返回新对象，`set` 用新 `Set`。
- [ ] **Step 4:** `pnpm test` → 全部 PASS；`pnpm build` → 无 TS 错误。
- [ ] **Step 5:** 不提交（用户规则：试用通过、用户要求后才提交，见 Task 3）。

### Task 2: 接入 App、网格、胶片条

**Files:**
- Modify: `src/App.tsx`, `src/Grid.tsx`, `src/Filmstrip.tsx`, `src/panels/GridPanel.tsx`, `src/styles.css`, `src/ShortcutBar.tsx`, `src/i18n/locales/{zh-CN,zh-TW,en}.json`

**Interfaces:**
- Consumes: Task 1 全部导出。
- Produces（工作区计划 Task 4 会用）：
  - `App.tsx` 内 `const [sel, setSel] = useState<Selection>(EMPTY)`，`const selected = sel.active`。
  - 网格 / 胶片条的点击回调改为 `onPick: (idx: number, e: { meta: boolean; shift: boolean }) => void`。
  - 新回调 `onContext: (idx: number, x: number, y: number) => void`（网格、胶片条格子的 `onContextMenu`，`preventDefault`）；本计划里它只做 `setSel(contextPick(sel, idx))`，菜单在工作区计划里加。
  - 格子新 prop `inSelection: boolean`（在集合中但不是当前张）。

- [ ] **Step 1: App 状态。** 用 `sel` 取代 `selected` 的 state；所有 `setSelected(x)` 改为 `setSel(single(x))`（`load` 里：有项目时 `single(0)`，否则 `EMPTY`；对比的 `applyCmp` 设 `single(active 那张)`）。`useEffect` 监听 `items`：`setSel(s => prune(s, items))`（引用不变时不 set，避免多余渲染）。
- [ ] **Step 2: 点击规则。** `onPick(idx, {meta, shift})`：meta → `toggle(sel, idx, items)`；shift → `range(sel, idx, items)`；否则 `single(idx)`。网格 `Thumb` 的 `onMouseDown` 只响应左键（`e.button === 0`），读 `e.metaKey || e.ctrlKey` 与 `e.shiftKey`。胶片条在单张视图用同一规则；对比视图的胶片条保持现有 `onCompareFilm`。
- [ ] **Step 3: 键盘。** 在现有 `if (e.metaKey || e.ctrlKey || e.altKey) return;` 之前处理：⌘A → `all`，⌘D → `onlyActive`（都 `preventDefault`，仅在有文件夹、非对比视图时）。`move()`：带 Shift 时 `extendTo(sel, to, items)`，否则 `single(items[to])`。标记键：`view === "grid"` 时对 `targets(sel)` 逐张执行，否则只对 `selected`。色标在多选时：`const clear = getMark(selected).label === label`，对每张 `updateMark(i, { label: clear ? null : label })`（规格："以当前张为准"）。C：`isMulti(sel) && sel.set.size === 2` 时以 active 为选择、另一张为候选进入对比。
- [ ] **Step 4: 显示。** Grid/Filmstrip 接收 `selection: ReadonlySet<number>`，渲染时给每格 `inSelection={idx !== selected && selection.has(idx)}`。`styles.css` 加 `.grid-card.in-selection` / `.film-card.in-selection`（比 `.selected` 弱一档的边框，用现有设计变量）。`GridPanel` 状态栏在 `sel.set.size > 1` 时加"已选 N 张"（i18n `status.selectedCount`）。
- [ ] **Step 5: 快捷键栏和 i18n。** `ITEMS.grid` 加 `[["@cmdClick", "@shiftClick"], "multiSelect", "items"]`、`[[`${MOD}A`], "selectAll", "items"]`、`[[`${MOD}D`], "deselect", "items"]`；三种语言的 `keys` 加 `multiSelect`/`selectAll`/`deselect`/`cmdClick`/`shiftClick`，`status` 加 `selectedCount`。
- [ ] **Step 6:** `pnpm test && pnpm build` → PASS；`cargo clippy --all-targets` 无新警告。
- [ ] **Step 7:** 不提交（同上）。

### Task 3: 验证

- [ ] **Step 1:** `pnpm tauri build --no-bundle`，然后 `BV_OPEN=/Volumes/990PRO4TB/2026 BV_RECURSIVE=1 BV_BENCH=1 ./target/release/birdsville`（只读浏览，不打标记）。期望：两种速度都 ~60 fps、0 掉帧，与 PROGRESS.md 记录一致。
- [ ] **Step 2:** 在 App 里先 ⌘A 再滚动（DevHud 的"滚动测试"按钮），fps 不下降。
- [ ] **Step 3:** 复制几张样片到 `samples/xmp-test/` 下的新副本文件夹，打开它：⌘ 单击、Shift 单击、Shift+方向键、⌘A、⌘D、网格里批量按 3 和 6、单张视图里按 3 只改当前张、选 2 张按 C。截图（`screencapture -x -o -l<窗口号>`）确认选中样式。
- [ ] **Step 4:** 交给用户手动试用（feedback-trial-then-commit：提交前等用户确认，或按用户指示）。
