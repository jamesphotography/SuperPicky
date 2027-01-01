# 盘速指示 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 目录树顶层的每个盘旁边显示速度档位颜色和最近一次测出的读取速度（MB/s），测速在后台只读进行，不唤醒休眠的盘。

**Architecture:** 新模块 `src-tauri/src/drives.rs` 分两部分：纯测量函数（`candidates` 挑文件、`measure` 绕过缓存读固定量计时）和一个单线程调度器 `Drives`（排队、3 秒延迟、10 分钟节流、通过 Tauri 事件 `drive-speed` 推送结果）。前端 `src/drives.ts` 把结果存进 localStorage 并提供 hook，`FolderPanel` 在顶层盘行右侧显示圆点和速度，并在用户展开或打开某个盘的文件夹时通知后端"这个盘醒着"。

**Tech Stack:** Rust（std + 已有的 `libc`，仅 macOS）、Tauri 2 事件（`AppHandle::emit` / `@tauri-apps/api/event` 的 `listen`）、React 19 + TS、react-i18next。

**Spec:** `docs/superpowers/specs/2026-12-07-drive-speed-design.md`

## Global Constraints

- 只读，绝不写入用户的盘（CLAUDE.md：用户照片文件夹是原片，只读）。
- 档位：红 < 50 MB/s；橙 50–200；黄 200–500；绿 500–1000；蓝 ≥ 1000。MB = 10^6 字节（与硬盘厂商一致）；≥ 1000 MB/s 显示为 `x.x GB/s`。
- 读取量：先读 16 MiB；不到 100 ms 读完则继续读，总共最多 128 MiB，可以跨文件；候选文件必须 ≥ 16 MiB。
- 固态盘启动后测一次；机械盘、网络盘以及分不清类型的盘，只有被用到时才测（用到后 3 秒测）。同一个盘至少隔 10 分钟才再测；同一时间只测一个盘。
- macOS 用 `F_NOCACHE` 绕过本机缓存；其他平台不做处理（尽力而为）。
- 解析器 / IO 不得 panic；所有循环和遍历都要有上限（CLAUDE.md）。
- 每个新文案都要加到 zh-CN / zh-TW / en 三个语言里。
- 设置里加"测量磁盘速度"开关，默认开；关闭时前端不调用任何测速命令。
- 提交只在用户要求时进行（用户习惯：先构建、截图，用户亲手试用后再提交）。所以下面各任务的"Commit"步骤改为"停下，汇报"，最后一起提交。

## Review Focus

1. **NAS 读到一半卡住或被断开**：读出错时发 `failed` 事件，不 panic，worker 继续处理下一个盘。每读完一块检查总用时，超过 10 秒就停止，用已读到的量计算（至少要读到 1 MiB，否则算失败）。→ Task 1 `measure_stops_at_timeout`、`measure_skips_unreadable_file`。
2. **文件夹里只有 JPG，没有 ≥ 16 MiB 的文件**：发 `noFile`，界面显示灰色"—"。节流只有 1 分钟，换个文件夹还能再试，但不会每展开一次就扫一遍 NAS。→ Task 1 `candidates_only_large_visible_files`、Task 2 `due_after_no_file_is_short`。
3. **系统盘的照片其实在 `/System/Volumes/Data`**：属于哪个盘由前端按树根路径判断（找最长的前缀匹配），后端不用 statfs 去猜挂载点。`/Volumes/X` 下的文件夹必须归到 X，不能归到 `/`。→ Task 3 `rootOf` 的行为在 Task 4 中验证。
4. **短时间内连续展开很多文件夹**：每个盘在队列里最多一个任务，正在测的盘不会再次入队。→ Task 2 `touch_dedupes_queued_root`。
5. **刚生成过缩略图的 NEF 已在页缓存里**：`F_NOCACHE` 不会清掉已缓存的页，所以从全文件范围内随机选一个 4 KiB 对齐的起点读（大部分是没读过的 RAW 数据区），并且优先用上次没用过的文件。→ Task 1 `measure_offsets_are_aligned_and_in_range`。

---

### Task 1: 测量核心（`drives.rs`：挑文件 + 计时读取）

**Files:**
- Create: `src-tauri/src/drives.rs`（本任务只写测量部分和测试）
- Modify: `src-tauri/src/lib.rs`（`mod drives;`）

**Interfaces:**
- Produces:
  ```rust
  pub const MIN_FILE: u64 = 16 << 20;
  pub struct Budget { pub first: u64, pub max: u64, pub fast: Duration, pub timeout: Duration }
  pub const BUDGET: Budget; // first 16 MiB, max 128 MiB, fast 100 ms, timeout 10 s
  #[derive(Debug, Clone, Serialize)] #[serde(rename_all = "camelCase")]
  pub struct Sample { pub mbps: f64, pub latency_ms: f64, pub bytes: u64, pub small_sample: bool }
  pub fn candidates(start: &Path, max_dirs: usize, want: usize, avoid: &HashSet<PathBuf>, seed: u64) -> Vec<PathBuf>
  pub fn measure(files: &[PathBuf], budget: &Budget, seed: u64) -> io::Result<Sample>
  ```

- [ ] **Step 1: 写失败的测试**（`drives.rs` 内 `#[cfg(test)] mod tests`）。测试文件放在 `std::env::temp_dir()/bv-drives-<test 名>-<pid>/` 下，用 `File::set_len` 建稀疏文件（不占磁盘），测试结束后删除。
  ```rust
  const MIB: u64 = 1 << 20;
  fn budget(fast_ms: u64, max: u64) -> Budget { Budget { first: 16*MIB, max, fast: Duration::from_millis(fast_ms), timeout: Duration::from_secs(60) } }

  #[test] fn measure_stops_at_first_when_slow_enough() {
      // 两个 20 MiB 文件，fast = 0：读满 first 后立即停止
      let s = measure(&files, &budget(0, 128*MIB), 1).unwrap();
      assert_eq!(s.bytes, 16*MIB); assert!(!s.small_sample); assert!(s.mbps > 0.0); assert!(s.latency_ms >= 0.0);
  }
  #[test] fn measure_continues_to_max_across_files() {
      // 三个 20 MiB 文件，fast = 1 小时，max = 48 MiB
      assert_eq!(measure(&files, &budget(3_600_000, 48*MIB), 1).unwrap().bytes, 48*MIB);
  }
  #[test] fn measure_small_sample_when_files_run_out() {
      // 一个 20 MiB 文件，fast = 1 小时，max = 128 MiB
      let s = measure(&files, &budget(3_600_000, 128*MIB), 1).unwrap();
      assert_eq!(s.bytes, 20*MIB); assert!(s.small_sample);
  }
  #[test] fn measure_stops_at_timeout() {
      // fast = 1 小时，timeout = 0：读完第一块（1 MiB）就停止，不算失败
      let b = Budget { timeout: Duration::ZERO, ..budget(3_600_000, 128*MIB) };
      let s = measure(&files, &b, 1).unwrap(); assert_eq!(s.bytes, MIB); assert!(s.small_sample);
  }
  #[test] fn measure_no_files_errors() { assert!(measure(&[], &BUDGET, 1).is_err()); }
  #[test] fn measure_skips_unreadable_file() {
      // [不存在的路径, 20 MiB 文件], fast = 0
      assert_eq!(measure(&files, &budget(0, 128*MIB), 1).unwrap().bytes, 16*MIB);
  }
  #[test] fn measure_offsets_are_aligned_and_in_range() {
      // 对多个 seed 测 pick_offset(len, amount, seed)：结果 % 4096 == 0 且 offset + amount <= len
      // 另外：len == amount 时 offset == 0
  }
  #[test] fn candidates_only_large_visible_files() {
      // 树：a.nef 20 MiB、b.jpg 1 MiB、.hidden/c.nef 20 MiB、sub/d.nef 20 MiB、._e.nef 20 MiB
      let c = candidates(&root, 10, 8, &HashSet::new(), 1);
      // 只有 a.nef 和 sub/d.nef（顺序不限）
  }
  #[test] fn candidates_respects_want_and_avoid() {
      // 有 5 个大文件；want = 2 → 返回 2 个；avoid 包含 a.nef 时，只要还有其他文件，就不返回 a.nef
  }
  ```

- [ ] **Step 2: 运行测试，确认失败**

  Run: `export PATH=/opt/homebrew/opt/rustup/bin:$PATH && cargo test -p birdsville drives`
  Expected: 编译失败（`measure` / `candidates` 未定义）

- [ ] **Step 3: 实现**
  - `candidates`：从 `start` 开始广度优先遍历，最多访问 `max_dirs` 个目录、深度不超过 4。跳过隐藏项（复用 `folders::is_hidden`）。只收集 `len >= MIN_FILE` 的普通文件（不跟随符号链接），收集够 `want * 2` 个就提前停止。结果用 `seed` 洗牌，不在 `avoid` 里的排前面，截断到 `want` 个。
  - `measure`：逐个打开文件，打不开或读出错就跳过，换下一个。打开后（macOS）立即 `fcntl(fd, F_NOCACHE, 1)`。
    - 第一个成功打开的文件：记录"打开 + 在随机偏移处读 64 KiB"的用时，作为 `latency_ms`。
    - 这个文件要读的量 `amount = min(还差多少, len)`，起点 `offset = pick_offset(len, amount, seed')`。用 1 MiB 缓冲配合 `read_at`（`std::os::unix::fs::FileExt`，Windows 用 `seek_read`）连续读。
    - 每读完一块检查：已读 ≥ `first` 且用时 ≥ `fast`，或已读 ≥ `max`，或用时 ≥ `timeout`，满足任一条件就停止。
    - `small_sample = bytes < first || (bytes < max && elapsed < fast)`；`mbps = bytes / 读取用时 / 1e6`（读取用时不含打开文件）。
    - 一个字节都没读到时返回 `Err(io::ErrorKind::NotFound)`。
  - `fn pick_offset(len: u64, amount: u64, seed: u64) -> u64`：在 `[0, len - amount]` 范围内取随机值，向下对齐到 4096。随机数用 xorshift64，不新增依赖。

- [ ] **Step 4: 运行测试，确认通过**

  Run: `cargo test -p birdsville drives && cargo clippy -p birdsville --all-targets`
  Expected: 9 个 drives 测试全部 PASS，clippy 无警告

- [ ] **Step 5: 停下，汇报**

---

### Task 2: 盘类型识别 + 调度器 + 命令

**Files:**
- Modify: `src-tauri/src/drives.rs`
- Modify: `src-tauri/src/folders.rs`（`Kind` 加 `Deserialize`）
- Modify: `src-tauri/src/lib.rs`（manage `Drives`，注册两个命令）

**Interfaces:**
- Consumes: Task 1 的 `candidates`、`measure`、`BUDGET`、`Sample`。
- Produces:
  ```rust
  #[derive(Clone, Copy, Serialize, PartialEq, Debug)] #[serde(rename_all = "camelCase")]
  pub enum Medium { Solid, Rotational, Network }
  #[derive(Deserialize)] pub struct DriveRoot { pub path: String, pub kind: folders::Kind }
  #[derive(Clone, Serialize)] #[serde(rename_all = "camelCase")]
  pub struct DriveEvent { pub root: String, pub state: &'static str /* "testing" | "done" | "noFile" | "failed" */,
                          pub medium: Option<Medium>, pub sample: Option<Sample>, pub tested_at: u64 /* ms epoch */ }
  pub struct Drives;  impl Drives {
      pub fn new(app: tauri::AppHandle) -> Arc<Self>;      // 启动一个名为 "drive-speed" 的线程
      pub fn startup(&self, roots: Vec<DriveRoot>);       // 只把 Solid 类型的盘入队，hint = 系统盘用 ~/Pictures，其他盘用盘根
      pub fn touch(&self, root: String, hint: String);    // 盘被用到：3 秒后测，节流规则见下
  }
  // Tauri 命令（lib.rs）：
  #[tauri::command] fn drives_startup(roots: Vec<DriveRoot>, drives: State<'_, Arc<Drives>>)
  #[tauri::command] fn drive_touch(root: String, hint: String, drives: State<'_, Arc<Drives>>)
  // 事件名："drive-speed"，payload 为 DriveEvent
  ```

- [ ] **Step 1: 写失败的测试**
  ```rust
  #[test] fn solid_state_from_diskutil_plist() {
      assert_eq!(parse_solid_state("<key>SolidState</key>\n\t<true/>"), Some(true));
      assert_eq!(parse_solid_state("<key>SolidState</key><false/>"), Some(false));
      assert_eq!(parse_solid_state("<key>Other</key><true/>"), None);
  }
  #[test] fn due_after_ten_minutes() {
      let t0 = Instant::now();
      assert!(due(None, t0));
      assert!(!due(Some((t0, Outcome::Done)), t0 + Duration::from_secs(599)));
      assert!(due(Some((t0, Outcome::Done)), t0 + Duration::from_secs(600)));
  }
  #[test] fn due_after_no_file_is_short() {
      let t0 = Instant::now();
      assert!(!due(Some((t0, Outcome::NoFile)), t0 + Duration::from_secs(59)));
      assert!(due(Some((t0, Outcome::NoFile)), t0 + Duration::from_secs(60)));
  }
  #[test] fn touch_dedupes_queued_root() {
      // 不启动线程的 Queue（纯数据结构）：push("/Volumes/NAS") 两次，len == 1；push 另一个盘，len == 2
  }
  ```
  调度状态抽成不依赖 Tauri 的 `Queue`（`VecDeque<Job>` + `HashMap<String, (Instant, Outcome)>` + 正在测的 `Option<String>`），这样测试不需要 `AppHandle`。`Job { root, hint: PathBuf, not_before: Instant }`。

- [ ] **Step 2: 运行测试，确认失败**

  Run: `cargo test -p birdsville drives`
  Expected: 编译失败（`parse_solid_state` / `due` / `Queue` 未定义）

- [ ] **Step 3: 实现**
  - `fn medium(root: &Path, kind: folders::Kind) -> Medium`：`Kind::Network` 返回 Network。macOS 上执行 `diskutil info -plist <root>`，用 `parse_solid_state` 判断；`Some(true)` 返回 Solid，其他情况（包括命令失败）返回 Rotational。其他平台一律返回 Rotational。`touch` 时也要算出类型并放进事件里。
  - worker 循环：取出 `not_before` 最早的任务，没到时间就等待（Condvar 带超时），然后：
    1. 发 `testing` 事件；
    2. 调用 `candidates(hint, 50, 8, avoid, seed)`。启动测试的 hint 是 `~/Pictures`，用 `max_dirs = 200`；
    3. 列表为空则发 `noFile`；否则 `measure`，成功发 `done`，失败发 `failed`；
    4. 记录 `(Instant, Outcome)`。`avoid` 保存每个盘上次用过的文件。
    - seed 取当前时间的纳秒数。
  - `touch`：`due` 为 false、已在队列里、或正在测这个盘时，直接忽略。
  - `startup`：在 worker 线程里逐个判断类型（`diskutil` 每次约几十毫秒，不能阻塞 IPC），Solid 的盘以 `not_before = 现在` 入队。
  - `lib.rs`：在 `setup` 里 `app.manage(Drives::new(app.handle().clone()))`，并把两个命令加进 `generate_handler!`。

- [ ] **Step 4: 运行测试，确认通过**

  Run: `cargo test -p birdsville && cargo clippy --all-targets`
  Expected: 全部 PASS，clippy 无警告

- [ ] **Step 5: 停下，汇报**

---

### Task 3: 前端数据层（`drives.ts` + api + 设置 + 文案）

**Files:**
- Create: `src/drives.ts`
- Modify: `src/api.ts`（`drivesStartup`、`driveTouch`、类型 `DriveEvent`）
- Modify: `src/settings.ts`（`driveSpeed: boolean`，默认 `true`）
- Modify: `src/App.tsx`（设置弹窗里加开关，放在"显示隐藏文件夹"下面）
- Modify: `src/Welcome.tsx`（导出 `useAgo`）
- Modify: `src/i18n/locales/{zh-CN,zh-TW,en}.json`
- Modify: `src/styles.css`（速度颜色变量）

**Interfaces:**
- Consumes: Task 2 的事件 `drive-speed`（`DriveEvent`，camelCase）以及命令 `drives_startup({ roots: {path, kind}[] })`、`drive_touch({ root, hint })`。
- Produces（`src/drives.ts`）:
  ```ts
  export type Tier = "red" | "orange" | "yellow" | "green" | "blue";
  export interface DriveSpeed { mbps: number; latencyMs: number; smallSample: boolean; medium: "solid" | "rotational" | "network" | null; testedAt: number }
  export interface DriveState { last: DriveSpeed | null; fresh: boolean /* 本次启动测过 */; testing: boolean; noFile: boolean }
  export function tier(mbps: number): Tier;          // <50 red, <200 orange, <500 yellow, <1000 green, 否则 blue
  export function formatSpeed(mbps: number): string; // 112 → "112 MB/s"；1834 → "1.8 GB/s"；<10 保留一位小数
  export function useDrive(root: string): DriveState;
  export function initDrives(): void;                // 只 listen 一次，在 main.tsx 或 App 挂载时调用
  ```
  `last` 存在 localStorage 的 `bv.drives` 里（`Record<root, DriveSpeed>`）；`fresh`、`testing`、`noFile` 只在本次会话的内存中。`failed` 只清掉 `testing`，`last` 保持不变。

- [ ] **Step 1: 实现上述接口**。CSS 颜色变量（固定，不随主题变化）：`--color-speed-red: #e5484d; --color-speed-orange: #f76b15; --color-speed-yellow: #f5c542; --color-speed-green: #46a758; --color-speed-blue: #3e7bfa;`
- [ ] **Step 2: 文案**（`drives` 命名空间 + `settings.driveSpeed`）：

  | key | zh-CN | zh-TW | en |
  |---|---|---|---|
  | settings.driveSpeed | 测量磁盘速度 | 測量磁碟速度 | Measure drive speed |
  | drives.speed | 读取速度 {{speed}} | 讀取速度 {{speed}} | Read speed {{speed}} |
  | drives.latency | 打开延迟 {{ms}} ms | 開啟延遲 {{ms}} ms | Open latency {{ms}} ms |
  | drives.tested | 测于 {{ago}} | 測於 {{ago}} | Tested {{ago}} |
  | drives.testing | 正在测速… | 正在測速… | Measuring… |
  | drives.smallSample | 样本偏小，可能不准 | 樣本偏小，可能不準 | Small sample, may be inaccurate |
  | drives.noFile | 没有可用于测速的大文件 | 沒有可用於測速的大檔案 | No large file to measure with |
  | drives.never | 尚未测速：用到这个盘时会自动测 | 尚未測速：用到這個磁碟時會自動測 | Not measured yet: measured when you use this drive |
  | drives.solid | 固态盘 | 固態硬碟 | SSD |
  | drives.rotational | 机械盘或未知 | 傳統硬碟或未知 | Hard disk or unknown |
  | drives.network | 网络盘 | 網路磁碟 | Network drive |

- [ ] **Step 3: 类型检查**

  Run: `pnpm build`
  Expected: `tsc` 和 vite 构建都没有错误

- [ ] **Step 4: 停下，汇报**

---

### Task 4: 目录树显示 + 触发测速 + 实机验证

**Files:**
- Modify: `src/panels/FolderPanel.tsx`
- Modify: `docs/PROGRESS.md`、`CLAUDE.md`（Layout 里补一行 `drives.rs`）

**Interfaces:**
- Consumes: Task 3 的 `useDrive`、`tier`、`formatSpeed`、`useAgo`、`drivesStartup`、`driveTouch`、`getSettings().driveSpeed`。

- [ ] **Step 1: 触发**
  - `FolderPanel` 增加 prop `driveSpeed: boolean`（App 传 `settings.driveSpeed`）。为 false 时，下面两项都不做。
  - roots 加载后：`drivesStartup(roots.filter(r => r.kind === "system" || r.kind === "volume" || r.kind === "network").map(({path, kind}) => ({path, kind})))`。
  - `function rootOf(path, roots): FolderNode | undefined`：在上面这几种盘里，找出 `within(path, r.path)` 成立且路径最长的那个。
  - `toggle` 展开某个节点时、以及 `current` 改变时：`const r = rootOf(p, roots); if (r) driveTouch(r.path, p)`。
- [ ] **Step 2: 显示**。只在 depth 0、且 kind 是 system/volume/network 的行上显示：在图片数右侧放一个 `DriveBadge`。
  - 有 `last` 时：一个 6 px 圆点（`tier` 颜色）加 `formatSpeed` 文字（`text-xs tabular text-text-tertiary`）。`fresh` 为 false 时整体 `opacity-50`；`testing` 时圆点加 `animate-pulse`。
  - 没有 `last` 时：灰色空心圆点，不显示文字。
  - 悬停提示 `title`（多行）：路径，然后依次是速度、延迟、测试时间、盘类型；`smallSample`、`noFile`、`never`、`testing` 时各加一行对应文案。
- [ ] **Step 3: 构建并实机验证**

  Run: `pnpm tauri build --no-bundle && ./target/release/birdsville`
  Expected:
  - 启动几秒内，系统盘和 990PRO4TB 显示蓝色数字（应 > 1000 MB/s）；
  - 两台 NAS 显示上次结果或空心圆点，**启动时没有访问它们**（可用 `sudo fs_usage -f filesys birdsville | grep Volumes/<NAS>` 确认，或请用户留意 NAS 硬盘灯）；
  - 展开某台 NAS 后约 3 秒，圆点开始闪烁，随后出现数字；10 分钟内再展开不会重测；
  - 重启 App 后先显示淡色旧数字。
  - 截图只截本窗口：`screencapture -x -o -l<窗口号>`。
- [ ] **Step 4: 测试和检查全部通过**

  Run: `cargo test && cargo clippy --all-targets && pnpm build`
  Expected: 全部通过，无警告
- [ ] **Step 5: 更新 `docs/PROGRESS.md`**（新增"盘速指示"一节，写实测数字；"下一步"里把磁盘缓存标注为"等 NAS 实测数字再定"）和 `CLAUDE.md`。然后停下，请用户试用；用户要求时再提交。
