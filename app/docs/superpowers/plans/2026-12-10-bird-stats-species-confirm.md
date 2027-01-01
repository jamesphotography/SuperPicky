# 鸟类统计按鸟种确认 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the per-photo 待确认 queue with a once-per-species 新鸟种 confirmation, and count statistics from species decisions plus record-level fixes.

**Architecture:** Two new decision tables (`species_decision`, `photo_reassign`) and one fix table (`record_override`) replace `confirmation`. One SQL CTE (`counted`) turns `sp_photo` + decisions into the counted photos; every existing statistics query already goes through `conf_cte`, so swapping that CTE moves all statistics over. Front end: a card grid tab replaces `PendingQueue`; species detail lists records instead of photos.

**Tech Stack:** Rust (rusqlite, Tauri 2 commands), React 19 + TS, vitest, i18next (zh-CN / zh-TW / en).

**Spec:** `docs/superpowers/specs/2026-12-10-bird-stats-species-confirm-design.md`

## Global Constraints

- Rust PATH: `export PATH=/opt/homebrew/opt/rustup/bin:$PATH`. Backend tests: `cargo test -p birdsville --lib stats`. Lint: `cargo clippy --all-targets` with no new warnings. Front: `pnpm vitest run src/stats src/i18n` and `pnpm tsc --noEmit`.
- **Do not commit.** The user commits only when asked (trial first). End each task with tests green.
- SuperPicky databases and photo folders are read-only; nothing here writes outside the app data dir.
- Counted photo = `has_bird = 1 AND present = 1 AND file_missing = 0`, no star or confidence threshold.
- 「改为」 on a species card affects only that key's undecided photos at decision time. ✓是 and 不算 are permanent for the key.
- Schema v4 does **not** migrate old confirmations: back up, drop `confirmation`, keep `sp_photo` and thumbnail cache.
- Every user-visible string in all three locales; `src/i18n/statsKeys.test.ts` must pass.
- Statistics are read-only queries; all writes take the catalog mutex in one transaction.

## Review Focus

1. A species accepted, then SuperPicky is re-run and relabels some of its photos to another species → those photos leave the count and the new key shows up as a new species (test in Task 2: `sp_change_moves_photo_to_new_key`).
2. 「改为」 on a key, then a later scan adds more photos with the same key → only the new photos form a card; the reassigned ones stay counted under the target (Task 2: `reassign_only_covers_photos_at_decision_time`).
3. A key rejected after some of its photos were reassigned earlier → reassigned photos still count (per-photo wins) (Task 2: `photo_reassign_beats_key_reject`).
4. Photo with no `shot_at` or no GPS → still counted, record `day = ''`, `place = '/'`; record fixes on it work (Task 3: `record_without_date_or_place`).
5. Upgrading a real v3 library with thousands of confirmations → backup file written before anything is dropped, and a second open does not back up again (Task 1: `v3_upgrade_backs_up_once`).

---

### Task 1: Schema v4 with backup

**Files:**
- Modify: `src-tauri/src/stats/catalog.rs` (`SCHEMA_VERSION`, `SCHEMA_SQL`, `migrate`, `Catalog::open`)
- Modify: `src-tauri/src/stats/testutil.rs` only if a v3 fixture helper is needed

**Interfaces:**
- Produces tables:
  - `species_decision(sp_key TEXT PRIMARY KEY, decision TEXT NOT NULL CHECK(decision IN ('accepted','rejected')), decided_at TEXT NOT NULL)`
  - `photo_reassign(photo_key TEXT PRIMARY KEY, sp_key TEXT NOT NULL, target_class_id INTEGER NOT NULL, decided_at TEXT NOT NULL)` + index on `target_class_id`
  - `record_override(class_id INTEGER NOT NULL, day TEXT NOT NULL, place TEXT NOT NULL, action TEXT NOT NULL CHECK(action IN ('excluded','reassigned')), target_class_id INTEGER, decided_at TEXT NOT NULL, PRIMARY KEY(class_id, day, place))`
- `confirmation` table no longer exists after v4 (fresh DBs never create it: move it out of `SCHEMA_SQL` into the v1 step, then drop it in v4).

- [ ] **Step 1: Write failing tests** in `catalog.rs` tests:
  - `fresh_db_is_v4`: new catalog → `user_version = 4`; the three tables exist; `confirmation` does not.
  - `v3_upgrade_backs_up_once`: build a v3 DB (existing v1→v3 fixture pattern at lines ~575–592) with one `sp_photo` row and one `confirmation` row; open → a file `backup-v3-*.sqlite` exists beside the DB and contains the `confirmation` row; `sp_photo` row survives; `confirmation` gone; open again → still exactly one backup file.
- [ ] **Step 2: Run** `cargo test -p birdsville --lib stats::catalog` → new tests FAIL.
- [ ] **Step 3: Implement.** In `migrate`, `if version < 4`: when `version >= 1`, `VACUUM INTO '<db dir>/backup-v3-<YYYY-MM-DD>.sqlite'` (skip if that file exists; `migrate` needs the DB path, so pass it from `Catalog::open`), then in one transaction create the three tables, `DROP TABLE IF EXISTS confirmation`, `PRAGMA user_version = 4`.
- [ ] **Step 4: Run** the catalog tests → PASS. Other stats tests will fail to compile/run until Task 2–3; that is expected only for `confirm.rs`/`query.rs`.

### Task 2: Counted photos and species decisions

**Files:**
- Create: `src-tauri/src/stats/counted.rs` (SQL fragments, shared)
- Rewrite: `src-tauri/src/stats/confirm.rs` (species-level API; delete `PendingGroup`, `Decision`, `PENDING_SQL`, `GROUP_KEY_SQL`, `LOW_STAR_MAX`, `AUTO_CONFIRM_CONF`, `auto_confirm*`, `pending_groups`, `group_photos`, `decide_group`, `decide_photos`, `changed_since_confirm`, `auto_confirmed`, `excluded`, `pending_count`). Keep `PhotoBrief`, `ConfirmError` (drop `BadGroup`, add `BadKey(String)`).
- Modify: `src-tauri/src/stats/mod.rs` (add `mod counted`)

**Interfaces:**
- `counted.rs`:
  - `pub const SP_KEY_SQL: &str` — expression over alias `p`: `CASE WHEN p.sp_class_id IS NOT NULL THEN CAST(p.sp_class_id AS TEXT) WHEN trim(coalesce(p.sp_species_en,'')) <> '' THEN 'unmatched:' || lower(trim(p.sp_species_en)) END` (NULL = unidentified).
  - `pub const ELIGIBLE_SQL: &str` — `p.has_bird = 1 AND p.present = 1 AND p.file_missing = 0`.
  - `pub const DAY_SQL: &str` = `coalesce(substr(p.shot_at, 1, 10), '')`; `pub const PLACE_SQL: &str` = `coalesce(p.country, '') || '/' || coalesce(p.region, '')`.
  - `pub fn counted_cte(filter: &str) -> String` — CTE named `conf` with the same columns `conf_cte` yields today (`id, class_id, shot_at, country, region, rating, aesthetic, head_sharp, is_flying`) plus `day, place`. Class resolution, in order: `photo_reassign` row with matching `photo_key` **and** `sp_key = SP_KEY` → its target; else `species_decision.decision = 'accepted'` for the key → `sp_class_id`; else not counted. Then `record_override` on `(class, day, place)`: `excluded` drops the photo, `reassigned` replaces class with `target_class_id` (one level, no chaining). `filter` is an ` AND …` fragment over the final columns (may use `?1`).
- `confirm.rs`:
  - `#[serde(tag = "kind", rename_all = "camelCase")] pub enum SpeciesDecision { Accept, Reassign { class_id: i64 }, Reject }`
  - `pub struct NewSpecies { sp_key: String, class_id: Option<i64>, sp_species_en: Option<String>, sp_species_cn: Option<String>, photos: usize, days: usize, first_shot_at: Option<String>, first_country: Option<String>, first_region: Option<String>, avg_conf: Option<f64>, alt_species_en: Option<String>, alt_class_id: Option<i64>, alt_conf: Option<f64>, best_photo_id: i64, sample_photo_ids: Vec<i64> }` (camelCase serde). `sample_photo_ids`: up to 3 more, best per distinct day first. Best order = `rating DESC, sp_conf DESC, head_sharp DESC, id`. Alt rules as today: only when different from the suggestion.
  - `pub struct RejectedSpecies { sp_key: String, class_id: Option<i64>, sp_species_en: Option<String>, photos: usize, decided_at: String }`
  - `pub fn new_species(cat: &Catalog) -> Vec<NewSpecies>` — keys with no `species_decision`, over eligible photos without a matching `photo_reassign`; sorted by `photos DESC, sp_key`.
  - `pub fn new_species_keys(cat: &Catalog) -> Vec<String>` (used by scan for "added" count)
  - `pub fn new_species_photos(cat: &Catalog, sp_key: &str) -> Vec<PhotoBrief>` — up to 20, best order (lightbox).
  - `pub fn decide_species(cat: &Catalog, sp_key: &str, d: &SpeciesDecision) -> Result<usize, ConfirmError>` — returns photos affected. Accept on `unmatched:` key → `Unmatched(n)`; Reassign target must exist in `ref.species` → else `UnknownSpecies`; Reassign inserts `photo_reassign` for the key's currently undecided eligible photos and writes **no** `species_decision`; Accept/Reject upsert `species_decision`. Key with no eligible photos → `BadKey`.
  - `pub fn unreject(cat: &Catalog, sp_key: &str) -> Result<(), ConfirmError>` — deletes a `rejected` row.
  - `pub fn undo_species(cat: &Catalog, class_id: i64) -> Result<usize, ConfirmError>` — deletes `species_decision` for key `class_id` (accepted), `photo_reassign` with that target, `record_override` with that `class_id`; returns photos that went back to new species.
  - `pub fn rejected_species(cat: &Catalog) -> Vec<RejectedSpecies>`
  - `pub fn unidentified_count(cat: &Catalog) -> usize` — eligible photos with NULL key.
  - `pub fn new_species_count(cat: &Catalog) -> usize`

- [ ] **Step 1: Replace `confirm.rs` tests** (reuse the existing `row`/`rescan`/`rewrite` helpers and the day1 fixture) with:
  - `new_species_lists_one_card_per_key`: day1 fixture → cards for Crescent Honeyeater (3 photos), Kookaburra (1), the unmatched name; not the unknown bird; `unidentified_count = 1`.
  - `accept_counts_now_and_later`: accept Crescent → `counted` has 3; rewrite DB adding a 4th Crescent photo, rescan → 4 counted, no Crescent card.
  - `reassign_only_covers_photos_at_decision_time`: reassign Kookaburra key to class X → 1 counted as X; rescan with a 2nd Kookaburra photo → card for Kookaburra with `photos = 1`; X still 1.
  - `reject_hides_and_unreject_restores`: reject → no card, nothing counted, in `rejected_species`; `unreject` → card back.
  - `photo_reassign_beats_key_reject`: reassign Kookaburra → X, then a 2nd photo arrives and the key is rejected → X still counts the first photo.
  - `accept_unmatched_is_error`: `Unmatched(1)`; reassign to unknown class id → `UnknownSpecies`.
  - `sp_change_moves_photo_to_new_key`: accept Crescent; rewrite one of its photos as Kookaburra; rescan → Crescent counts 2, Kookaburra card includes that photo.
  - `file_missing_not_counted_nor_listed`.
  - `undo_species_returns_photos_to_new`: accept Crescent and reassign Kookaburra → Crescent; `undo_species(crescent)` → both cards back, nothing counted.
- [ ] **Step 2: Run** `cargo test -p birdsville --lib stats::confirm` → FAIL (missing functions).
- [ ] **Step 3: Implement** `counted.rs` and `confirm.rs` per Interfaces. Tests may read the count via `SELECT class_id, count(*) FROM conf` using `counted_cte("")`.
- [ ] **Step 4: Run** → PASS.

### Task 3: Statistics queries and records

**Files:**
- Modify: `src-tauri/src/stats/query.rs` (`conf_cte` → `counted::counted_cte`; `Overview.pending` → `new_species: usize`; `SpeciesDetail` drops `photos` and the `PhotoOrder` param; delete `PhotoOrder`; fix tests that used `decide_photos`/`decide_group` (lines ~453, ~773) to use `decide_species`)
- Create: `src-tauri/src/stats/records.rs`

**Interfaces:**
- Consumes `counted_cte`, `DAY_SQL`, `PLACE_SQL` (Task 2).
- `records.rs`:
  - `pub struct SpeciesRecord { day: String, place: String, country: Option<String>, region: Option<String>, photos: usize, best_photo_id: i64 }` (camelCase)
  - `pub fn species_records(cat: &Catalog, class_id: i64) -> Vec<SpeciesRecord>` — newest day first, `''` day last.
  - `pub fn record_photos(cat: &Catalog, class_id: i64, day: &str, place: &str) -> Vec<PhotoBrief>` — best order, cap 5,000.
  - `#[serde(tag = "kind", rename_all = "camelCase")] pub enum RecordAction { Exclude, Reassign { class_id: i64 } }`
  - `pub fn override_record(cat: &Catalog, class_id: i64, day: &str, place: &str, a: &RecordAction) -> Result<usize, ConfirmError>` — upsert; reassign target validated; returns photos affected.
- `query::species_detail(cat, class_id) -> Option<SpeciesDetail>` (no order).

- [ ] **Step 1: Write failing tests** in `records.rs`: `records_group_by_day_and_place`; `exclude_record_survives_rescan` (exclude, add another photo same day/place via rewrite+rescan → still excluded, species gone if that was its only record); `reassign_record_moves_to_target` (life list shows target, source loses record); `record_without_date_or_place` (no `shot_at`, no GPS → `day ''`, `place '/'`, exclude works). Update existing `query.rs` tests to the new decision API; `overview.new_species` equals `new_species_count`.
- [ ] **Step 2: Run** `cargo test -p birdsville --lib stats` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `cargo test -p birdsville --lib stats` → all PASS (scan/commands may still fail to compile until Task 4; if so, do Task 4 before running).

### Task 4: Scan report and Tauri commands

**Files:**
- Modify: `src-tauri/src/stats/scan.rs` (`ScanReport`: remove `pending`, `new_pending`, `auto_confirmed`; add `new_species: usize`, `new_species_added: usize` = keys present after the scan that were not new-species keys before it; drop the `auto_confirm` call)
- Modify: `src-tauri/src/stats/commands.rs`, `src-tauri/src/lib.rs` (invoke handler list ~line 1392)

**Interfaces (commands, all `async`, `blocking(...)` like today):**
- Remove: `stats_pending`, `stats_group_photos`, `stats_decide_group`, `stats_decide_photos`, `stats_changed`, `stats_auto_confirmed`, `stats_excluded`.
- Add: `stats_new_species() -> Vec<NewSpecies>`, `stats_new_species_photos(sp_key: String) -> Vec<PhotoBrief>`, `stats_decide_species(sp_key: String, decision: SpeciesDecision) -> usize`, `stats_unreject(sp_key: String)`, `stats_undo_species(class_id: i64) -> usize`, `stats_rejected_species() -> Vec<RejectedSpecies>`, `stats_unidentified_count() -> usize`, `stats_species_records(class_id: i64) -> Vec<SpeciesRecord>`, `stats_record_photos(class_id: i64, day: String, place: String) -> Vec<PhotoBrief>`, `stats_override_record(class_id: i64, day: String, place: String, action: RecordAction) -> usize`.
- Change: `stats_species(class_id: i64)` (no `order`). Errors keep `ConfirmError::code()` strings; `bad_key` replaces `bad_group`.

- [ ] **Step 1: Write failing test** in `scan.rs`: `report_counts_new_species_added` — first scan of day1 → `new_species = 3`, `new_species_added = 3`; accept one, add a folder with one new species, rescan → `new_species = 3`, `new_species_added = 1`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement** scan + commands + registration. **Step 4:** `cargo test -p birdsville --lib stats` and `cargo clippy --all-targets` → PASS, no new warnings. Also run `cargo test -p birdsville --lib real_library_e2e -- --ignored --nocapture` if the 990PRO volume is mounted (read-only; temp catalog) and fix it to the new API.

### Task 5: 新鸟种 tab (front end)

**Files:**
- Modify: `src/stats/statsApi.ts` (types `NewSpecies`, `SpeciesDecision`, `RejectedSpecies`, `SpeciesRecord`, `RecordAction`; wrappers for every Task 4 command; drop removed ones and `PendingGroup`/`Decision`/`PhotoOrder`; `Overview.newSpecies`; `ScanReport.newSpecies`/`newSpeciesAdded`)
- Create: `src/stats/newSpecies.ts` (pure helpers) + `src/stats/newSpecies.test.ts`
- Create: `src/stats/NewSpeciesTab.tsx`
- Delete: `src/stats/PendingQueue.tsx`, `src/stats/PendingTab.tsx`, `src/stats/confirmQueue.ts`, `src/stats/confirmQueue.test.ts`
- Modify: `src/stats/PhotoLightbox.tsx` (actions become optional per card: `onAccept?`, `onReassign`, `onReject` operate on the whole card; label shows species)
- Modify: `src/stats/StatsPage.tsx` (tab `"pending"` → `"new"`, label `新鸟种 (N)`; scan banner text: `发现 {{n}} 个新鸟种 → 去确认`, or `没有新鸟种，统计已更新` when `newSpeciesAdded = 0`, missing-files note kept), `src/stats/Overview.tsx` (tile `新鸟种 N 个` → new tab)
- Modify: `src/ShortcutBar.tsx` (`statsPending`/`statsPendingSel` → one `statsNew`: ←→↑↓ 移动, Enter 是, R 改为, X 不算, Space 看大图, Esc 返回), and the `onPendingTab` caller in `App.tsx` accordingly

**Interfaces:**
- `newSpecies.ts`: `moveFocus(index: number, count: number, cols: number, key: "ArrowLeft"|"ArrowRight"|"ArrowUp"|"ArrowDown"): number` (clamped); `removeCard(list: NewSpecies[], spKey: string): { list: NewSpecies[]; focus: number }` (focus stays at the same index, clamped).
- Card per spec sketch: big `birdthumb` `s` crop of `bestPhotoId`, up to 3 small samples, names (`speciesName`), `{photos} 张 · {days} 天 · 首次 {date} · {place}`, `SuperPicky {conf}% · 其他可能：…`, buttons ✓是 (hidden for `unmatched:` keys, plus note `参考库里没有这个名字`) / 改为… (`SpeciesPicker`, alt species first) / 不算. Clicking an image opens `PhotoLightbox` over `stats_new_species_photos`.
- Footer: collapsible `已标为不算的鸟种 ({{n}})` with 撤销 per row; line `另有 {{n}} 张照片 SuperPicky 未识别鸟种，不计入统计`.

- [ ] **Step 1: Write failing tests** `newSpecies.test.ts`: `moveFocus` at edges and row wrap (`cols = 4`, from 3 Right → 4; from 0 Up → 0; from 5 Down with count 7 → 6); `removeCard` last item moves focus to new last; `statsApi.test.ts` updated for any helper it covers.
- [ ] **Step 2: Run** `pnpm vitest run src/stats` → FAIL. **Step 3: Implement.** **Step 4:** `pnpm vitest run src/stats && pnpm tsc --noEmit` → PASS.

### Task 6: Species detail as records

**Files:**
- Modify: `src/stats/SpeciesDetail.tsx` (drop time/rating order toggle; list `SpeciesRecord` rows `日期 · 地区 · N 张 · thumb`, each with 不算 / 改为…; click row expands `stats_record_photos` grid, double-click photo opens folder as today; header 撤销确认 → `stats_undo_species`, confirm text `撤销后这个鸟种的照片回到新鸟种`)
- Modify: `src/stats/statsView.ts` + test if a record label/format helper is needed (`recordPlaceLabel(country, region, names)`; empty → `未知`)

- [ ] **Step 1: Failing test** for `recordPlaceLabel` (both, only country, neither → 未知 key). **Step 2:** run → FAIL. **Step 3:** implement. **Step 4:** `pnpm vitest run src/stats && pnpm tsc --noEmit` → PASS.

### Task 7: Strings, docs, real-app check

**Files:**
- Modify: `src/i18n/locales/{zh-CN,zh-TW,en}.json` (add `stats.newSpecies.*`, `stats.detail.records.*`, banner/overview keys; remove `stats.queue.*` and unused keys), `src/i18n/statsKeys.test.ts` (`SAME_IN_TW` list updated)
- Modify: `CLAUDE.md` (stats bullets: `confirm.rs` species decisions, `counted.rs`, `records.rs`, `NewSpeciesTab.tsx`; remove PendingQueue/auto-confirm/≤1-star wording), `docs/PROGRESS.md` (new entry 2026-12-10)

- [ ] **Step 1:** `pnpm vitest run src/i18n src/stats` → PASS; `grep -rn "queue\.\|stats_pending\|PendingQueue" src src-tauri/src` → no hits.
- [ ] **Step 2:** `pnpm tauri build --no-bundle`; launch `./target/release/birdsville`, open 鸟类统计, scan the 990PRO `2026/` root (read-only) into the upgraded catalog; verify: backup file exists in app data dir, 新鸟种 shows ≈101 cards + unmatched names, accept one → disappears and appears in 生涯鸟种, species detail shows records. Screenshot (`screencapture -x -o -l<window id>`) for the user.
- [ ] **Step 3:** Hand over to the user for trial; no commit.
