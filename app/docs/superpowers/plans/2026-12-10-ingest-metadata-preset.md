# 导卡元数据预设 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 导卡时按所选预设写署名/版权/联系方式/关键词，并按拍摄日期给缺 GPS 的照片补当天地点，写入 XMP 旁车（JPG 写入文件内）。

**Architecture:** `bv-xmp` 新增 `meta.rs`，做通用 IPTC/XMP 字段合并（已有值优先、关键词并集、已有 GPS 不写地点）。`ingest.rs` 扫描时记录每张照片的 GPS 状态并按日期汇总；拷贝并校验之后，给主盘和备份盘各写一份元数据。前端：预设与地点存在 localStorage，地点编辑器用 Leaflet + OSM，支持粘贴坐标；导卡对话框新增「元数据」区。

**Tech Stack:** Rust（quick-xml、serde）、Tauri 2、React 19 + TS、`leaflet`（npm）、vitest。

**Spec:** `docs/superpowers/specs/2026-12-10-ingest-metadata-preset-design.md`

## Global Constraints

- 卡上原文件只读；RAW 文件本身永不修改；只写目标盘上的 `NAME.xmp` 旁车，或改写目标盘上刚拷贝的 JPG。
- 已有字段值不覆盖；关键词取并集、不重复；照片已有 GPS（EXIF 或已有 XMP 的 `exif:GPSLatitude`）时，地点的任何字段（坐标、地名、城市、州省、国家、国家代码）都不写。
- GPS 状态只有三种：有（Has）、没有（Missing）、无法判断（Unknown）。CR3 / RAF / HEIF，以及 `bv-preview` 打不开的文件，都算 Unknown：不写地点，署名等照写。
- 写元数据失败不算导入失败，也不影响 `verified_safe_to_format`。
- 因「已导入过」被跳过的文件不写元数据。视频不写元数据。
- 地点每次导入默认为空，不记住；预设记住上次所选（`bv.ingest` 偏好里的 `metaPresetId`）。
- 解析器把输入当作不可信：XMP 沿用 `bv-xmp` 的 `MAX_PACKET` 上限，读卡上 `.xmp` 前先检查大小，任何输入都不得 panic。
- 文案三种语言（zh-CN / zh-TW / en），`statsKeys.test.ts` 那种「三份 locale 键一致」的检查要覆盖新键。
- 地图瓦片 `https://tile.openstreetmap.org/{z}/{x}/{y}.png`，标注「© OpenStreetMap contributors」。地名搜索用 Nominatim，只在按回车时请求，每秒最多 1 次。
- Rust edition 2024：不要用 `gen` 作标识符。

## Review Focus

1. **卡上自带的 `.xmp` 已有 GPS 或版权**：拷贝后合并，原值保留，不写地点 → Task 1 `existing_gps_blocks_place`，Task 3 `card_xmp_merged_not_replaced`。
2. **同名 `-2` 冲突**：元数据必须写到带后缀的那份旁车（`DSC_0002-2.xmp`），不能写到另一张照片的旁车上 → Task 3 `collision_suffix_sidecar`。
3. **RAW+JPG 一起导入**：RAW 写旁车，JPG 写文件内，两者都要写上 → Task 3 `paired_jpeg_embedded`。
4. **损坏或超大的旁车 / JPG**：写入失败只记在报告里，照片导入照样成功，目标文件保持原样，不留 `.bv-tmp-*` → Task 3 `meta_failure_does_not_fail_import`。
5. **粘贴南纬西经、带空格或全角逗号的坐标，以及越界值**：解析要正确或明确拒绝，不能静默写错 → Task 5 `parseCoords` 用例。

---

### Task 1: `bv-xmp` 元数据合并

**Files:**
- Create: `crates/bv-xmp/src/meta.rs`
- Modify: `crates/bv-xmp/src/lib.rs`（`pub mod meta;` 并 re-export）、`crates/bv-xmp/Cargo.toml`（加 `serde = { version = "1", features = ["derive"] }`）
- Test: `crates/bv-xmp/src/meta.rs` 内 `#[cfg(test)] mod tests`

**Interfaces:**
- Produces:
```rust
#[derive(Debug, Clone, Default, PartialEq, serde::Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ContactInfo { pub email: Option<String>, pub url: Option<String>, pub phone: Option<String>, pub city: Option<String>, pub country: Option<String> }

#[derive(Debug, Clone, Default, PartialEq, serde::Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct MetaUpdate {
    pub creator: Option<String>, pub credit: Option<String>,
    pub rights: Option<String>,          // 可含 {year}
    pub web_statement: Option<String>, pub usage_terms: Option<String>,
    pub contact: ContactInfo, pub keywords: Vec<String>,
}
#[derive(Debug, Clone, PartialEq, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaceUpdate {
    pub lat: f64, pub lon: f64, #[serde(default)] pub alt: Option<f64>,
    #[serde(default)] pub location: Option<String>, #[serde(default)] pub city: Option<String>,
    #[serde(default)] pub state: Option<String>, #[serde(default)] pub country: Option<String>,
    #[serde(default)] pub country_code: Option<String>,
}
impl MetaUpdate { pub fn with_year(&self, year: &str) -> MetaUpdate } // 替换 rights 中的 {year}
pub fn has_gps(xml: &str) -> bool;                    // 有 exif:GPSLatitude（属性或元素）
pub fn merge_meta(existing: Option<&str>, meta: Option<&MetaUpdate>, place: Option<&PlaceUpdate>) -> Result<String>;
pub fn gps_coord(deg: f64, pos: char, neg: char) -> String; // 25.9016,'N','S' 规则见下
```
字段与 XMP 的对应完全按 spec §2 的表。空字符串和只有空白的值当作没填。`merge_meta` 遇到 `existing` 里已有 GPS 时忽略 `place`。`existing` 为空时生成新包，命名空间用 `dc` `photoshop` `xmpRights` `Iptc4xmpCore` `exif`。

- [ ] **Step 1: 写失败测试**
  - `new_packet_has_all_fields`：`merge_meta(None, Some(&full), Some(&place))` 的结果用 `read_meta_fields`（测试辅助：用 quick-xml 取文本）检查：`dc:creator` 的 Seq 里是 `"James"`，`dc:rights` 的 x-default 是 `"© 2026 James"`，`xmpRights:Marked == "True"`，`Iptc4xmpCore:CreatorContactInfo/CiEmailWork == "a@b.c"`，`dc:subject` Bag 是 `["鸟类","野生动物"]`，`exif:GPSLatitude == "25,54.097800S"`，`exif:GPSLongitude == "139,21.050400E"`，`photoshop:Country == "Australia"`，`Iptc4xmpCore:CountryCode == "AU"`，`exif:GPSVersionID == "2.3.0.0"`。
  - `existing_values_win`：已有包里 `dc:creator=Other`、`dc:rights=Old` → 合并后仍是 `Other` / `Old`，`photoshop:Credit` 被补上。
  - `keywords_union`：已有 `["鸟类","A"]` + 预设 `["鸟类","B"]` → `["鸟类","A","B"]`（保持已有顺序，追加新的）。
  - `existing_gps_blocks_place`：已有包含 `exif:GPSLatitude` → 结果里没有 `photoshop:City` / `Iptc4xmpCore:Location`，坐标值不变；`has_gps` 对它返回 true。
  - `keeps_marks_and_unknown`：已有包里的 `xmp:Rating="3"`、`xmpDM:pick`、未知命名空间元素原样保留；`bv_xmp::read` 读出 rating 3。
  - `with_year`：`"© {year} James".with_year("2025") == "© 2025 James"`。
  - `gps_format`：`gps_coord(-25.901630,'N','S') == "25,54.097800S"`，`gps_coord(139.35084,'E','W') == "139,21.050400E"`，`gps_coord(-0.5,'E','W') == "0,30.000000W"`。高度 `alt=-12.5` → `exif:GPSAltitude == "125/10"`、`exif:GPSAltitudeRef == "1"`。
  - `bad_input_no_panic`：截断的 XML、超过 `MAX_PACKET` 的输入都返回 `Err`；NaN 坐标返回 `Err`（不写任何东西）。
  - `real_lightroom_sidecar`：读 `samples/xmp-test/` 里现有的一份 Lightroom 旁车（若目录不存在则跳过），合并后 `bv_xmp::read` 读出的星级/标签和合并前一致。

- [ ] **Step 2:** `cargo test -p bv-xmp meta` → 编译失败（模块不存在）。
- [ ] **Step 3: 实现 `meta.rs`**。沿用 `merge` 的写法：`NsReader` 逐事件复制，在第一个 `rdf:Description` 里补属性；已有的同名元素决定「已有值」；`dc:subject` 遇到已有 Bag 时在 `</rdf:Bag>` 前追加缺的 `rdf:li`。`CreatorContactInfo` 按子字段判断。
- [ ] **Step 4:** `cargo test -p bv-xmp` 全部通过；`cargo clippy -p bv-xmp --all-targets` 无新警告。
- [ ] **Step 5: Commit** `feat(xmp): IPTC/XMP metadata merge for ingest presets`

---

### Task 2: 扫描时记录 GPS 状态，按日期汇总

**Files:**
- Modify: `src-tauri/src/ingest.rs`（`ScannedFile`、`ScanResult`、`extract_date` → `extract_exif`）、`src/api.ts`（对应 TS 类型）
- Test: `src-tauri/src/ingest.rs` 测试模块

**Interfaces:**
- Produces:
```rust
#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum GpsState { Has, Missing, Unknown }
// ScannedFile 新增：
pub gps: GpsState,
#[serde(skip)] pub gps_coord: Option<(f64, f64)>,
// ScanResult 新增：
pub days: Vec<DaySummary>,   // 按日期升序，只统计会导入的照片类别（Raw / StandaloneJpeg；PairedJpeg 跟随其 RAW 不单独计）
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DaySummary { pub date: String, pub photos: usize, pub missing_gps: usize, pub unknown_gps: usize,
                        pub suggested: Option<(f64, f64)> } // 当天 Has 照片坐标的中位数（lat、lon 分别取中位数）
fn extract_exif(path: &Path, ext: &str, mtime_ms: u64) -> (String, GpsState, Option<(f64, f64)>);
```
TS：`type GpsState = "has" | "missing" | "unknown"`；`DaySummary { date; photos; missingGps; unknownGps; suggested: [number, number] | null }`；`ScanResult.days: DaySummary[]`。

GPS 状态规则：`bv-preview` 的 `Format::Tiff` 或 `Format::Jpeg`：`gps_lat` 和 `gps_lon` 都有 → Has，否则 Missing；其他格式、HEIF、打不开 → Unknown。若该文件随带的 `.xmp` 旁车（companions 里扩展名为 xmp、大小 ≤ `bv_xmp::MAX_PACKET`）里 `has_gps` 为真 → Has（无坐标时 `gps_coord` 为 None，不参与中位数）。视频不进 `days`。

- [ ] **Step 1: 写失败测试**
  - `gps_state_from_exif`：用 `samples/raw-pixls/` 里有 GPS 和没有 GPS 的 TIFF 系 RAW 各一张（没有就跳过），以及 `fs::write` 生成的假 `.HIF`、假 `.CR3`（垃圾字节）→ 分别为 Has / Missing / Unknown / Unknown。
  - `card_xmp_with_gps_counts_as_has`：临时 DCIM 里假 NEF（垃圾字节，Unknown）+ 同名 `.xmp` 含 `exif:GPSLatitude` → Has。
  - `day_summary`：用一个构造的 `ScanResult.files`（直接调用新的 `fn summarize_days(files: &[ScannedFile]) -> Vec<DaySummary>`）：12-08 三张（Has (1,2)、Has (3,4)、Missing），12-09 一张 Unknown → `[{date:"2026-12-08",photos:3,missing_gps:1,unknown_gps:0,suggested:Some((2.0,3.0))},{date:"2026-12-09",photos:1,missing_gps:0,unknown_gps:1,suggested:None}]`。偶数个取两个中间值的平均。
- [ ] **Step 2:** `cargo test -p birdsville --lib ingest` → 新测试失败。
- [ ] **Step 3: 实现**：`extract_exif` 替换 `extract_date`（同一次 `RawFile::open`，零额外 IO）；`summarize_days` 在 `scan_sources` 末尾填 `res.days`。
- [ ] **Step 4:** `cargo test -p birdsville --lib` 全部通过（原有导卡测试不变）。
- [ ] **Step 5: Commit** `feat(ingest): per-file GPS state and per-day summary`

---

### Task 3: 导入时写元数据

**Files:**
- Create: `src-tauri/src/ingest_meta.rs`（写旁车 / 写 JPG 的函数，便于单测）
- Modify: `src-tauri/src/ingest.rs`（`IngestOptions`、`PlannedUnit`、`run_ingest`、`IngestReport`）、`src-tauri/src/lib.rs`（`mod ingest_meta;`）、`src/api.ts`
- Test: `src-tauri/src/ingest_meta.rs` 与 `ingest.rs` 测试模块

**Interfaces:**
- Consumes: Task 1 的 `MetaUpdate` `PlaceUpdate` `merge_meta` `has_gps`、`bv_xmp::embed_in_jpeg` `jpeg_xmp_packet`；Task 2 的 `GpsState`、`ScannedFile.date`。
- Produces:
```rust
// IngestOptions 新增（serde default，旧前端不传也能用）：
#[serde(default)] pub meta: Option<bv_xmp::meta::MetaUpdate>,
#[serde(default)] pub places: std::collections::HashMap<String, bv_xmp::meta::PlaceUpdate>, // 键 YYYY-MM-DD
// PlannedUnit 新增：
pub date: String, pub gps: GpsState, pub kind: UnitKind, // UnitKind::{Raw, Jpeg, Heif, Video}
pub primary_sidecar: Option<usize>, // files 中随卡拷来的 .xmp 的下标
// IngestReport 新增：
pub meta_written: usize, pub meta_failed: Vec<(String, String)>, pub gps_written: usize, pub gps_unknown: usize,
// ingest_meta.rs：
pub fn write_sidecar(raw_dst: &Path, meta: Option<&MetaUpdate>, place: Option<&PlaceUpdate>) -> io::Result<bool>; // 返回是否写了 GPS
pub fn embed_jpeg(jpg_dst: &Path, meta: Option<&MetaUpdate>, place: Option<&PlaceUpdate>) -> io::Result<bool>;
```
`write_sidecar`：旁车路径 = `raw_dst.with_extension("xmp")`（与 `marks.rs` 规则一致），已有就读（超过 `MAX_PACKET` 报错）→ `merge_meta` → 同目录 `.bv-tmp-<n>` → `sync_all` → `rename`。`embed_jpeg`：读拷贝 → 取现有包 → `merge_meta` → `embed_in_jpeg` → 写临时文件 → 用 `bv_preview::RawFile::open` 再解析一遍，`Format::Jpeg` 才 `rename` 覆盖，否则删掉临时文件并返回错误。

`run_ingest` 在每个 unit 的全部文件拷贝且校验通过后：视频跳过；`meta` 和 `places` 都为空时跳过；`place = if unit.gps == Missing { opts.places.get(&unit.date) } else { None }`；`meta` 先 `.with_year(&unit.date[..4])`；对主盘和备份盘目标各调用一次（RAW/HEIF → `write_sidecar`；JPG 与 RAW+JPG 里的那张 → `embed_jpeg`）。出错计入 `meta_failed`（文件名, 错误），不动 `failed` 和 `verified_safe_to_format`。`gps_unknown` 统计 Unknown 且当天设了地点的 unit 数。

- [ ] **Step 1: 写失败测试**（`ingest.rs` 现有的临时 DCIM 夹具风格）
  - `writes_sidecar_primary_and_backup`：Missing 的 NEF（用 raw-pixls 无 GPS 样片拷贝，没有就跳过）+ 双备份 + meta + 当天 place → 两边 `DSC.xmp` 都有 `dc:creator` 和 `exif:GPSLatitude`；`report.meta_written == 2`，`gps_written == 2`。
  - `has_gps_gets_no_place`：有 GPS 的样片 → 旁车有 `dc:creator`，没有 `exif:GPSLatitude` 和 `photoshop:City`。
  - `unknown_gets_meta_not_place`：假 `.CR3` → 旁车有署名、没有 GPS；`gps_unknown == 1`。
  - `card_xmp_merged_not_replaced`：卡上 `X.NEF` + `X.xmp`（含 `xmp:Rating="4"`、`dc:creator=Other`）→ 目标 `X.xmp` 仍是 Rating 4、creator Other，并补上 Credit。卡上原文件内容不变（读回比较字节）。
  - `collision_suffix_sidecar`：目标已有不同大小的 `DSC_0002.NEF` → 元数据写进 `DSC_0002-2.xmp`，原有的 `DSC_0002.xmp`（预先放一份）字节不变。
  - `paired_jpeg_embedded`：RAW+JPG、`include_paired_jpeg` → `.xmp` 有署名；目标 JPG 用 `jpeg_xmp_packet` 读出含 `dc:creator`；卡上 JPG 字节不变。
  - `skipped_existing_untouched`：`skip_existing` 命中的文件，其目标旁车字节不变。
  - `meta_failure_does_not_fail_import`：卡上 `.xmp` 写成 2 MB 垃圾 → `report.failed` 为空、`imported` 正常、`meta_failed.len() == 1`、目标目录没有 `.bv-tmp-*`。
  - `no_meta_no_writes`：`meta: None, places: {}` → 目标目录没有新增 `.xmp`（行为与改动前一致）。
- [ ] **Step 2:** `cargo test -p birdsville --lib ingest` → 新测试失败。
- [ ] **Step 3: 实现** `ingest_meta.rs` 与 `run_ingest` 中的调用；`plan_ingest` 填 `PlannedUnit` 新字段。TS `IngestOptions` 加 `meta?: MetaUpdate | null; places?: Record<string, PlaceUpdate>`，`IngestReport` 加四个新字段。
- [ ] **Step 4:** `cargo test -p birdsville --lib` 与 `cargo clippy --all-targets` 通过，无新警告。
- [ ] **Step 5: Commit** `feat(ingest): write metadata presets and per-day place after verified copy`

---

### Task 4: `locate_point` 命令

**Files:**
- Modify: `src-tauri/src/stats/commands.rs`（新命令）、`src-tauri/src/lib.rs`（注册）、`src/api.ts`

**Interfaces:**
- Consumes: `Engine.geo: Arc<Geo>`、`Geo::locate`、`refdata::region_name`（返回 `(name_en, name_zh)`）。
- Produces:
```rust
#[derive(Serialize)] #[serde(rename_all = "camelCase")]
pub struct PointPlace { pub country_code: Option<String>, pub country: Option<String>, pub state: Option<String> } // 英文名
#[tauri::command] pub async fn locate_point(lat: f64, lon: f64, state: State<'_, StatsState>) -> Result<PointPlace, String>;
```
TS：`locatePoint(lat, lon): Promise<{countryCode: string|null; country: string|null; state: string|null}>`。统计库不可用时返回全空，不报错。`country_code` 取 `Located.country` 的代码本身（如 `AU`）。

- [ ] **Step 1: 写失败测试** `locate_point_fixture`：用 `refdata::test_conn()` + 固件里的澳洲区域 → 抽一个纯函数 `fn point_place(geo: &Geo, conn: &Connection, lat, lon) -> PointPlace` 测：固件区域内一点 → `country_code == Some("AU")`、`country == Some("Australia")`；`(f64::NAN, 0.0)` → 全 None。
- [ ] **Step 2:** 跑测试，失败。
- [ ] **Step 3: 实现** 纯函数 + 命令包装，在 `lib.rs` 的 `invoke_handler` 里注册。
- [ ] **Step 4:** `cargo test -p birdsville --lib stats` 通过。
- [ ] **Step 5: Commit** `feat(stats): locate_point command for place editor`

---

### Task 5: 前端数据层：坐标解析、预设与地点存储

**Files:**
- Create: `src/metadata/coords.ts`、`src/metadata/presets.ts`、`src/metadata/coords.test.ts`、`src/metadata/presets.test.ts`
- Modify: `src/ingest.ts`（`IngestPrefs.metaPresetId: string | null`，默认 `null`）

**Interfaces:**
- Produces:
```ts
export function parseCoords(text: string): { lat: number; lon: number } | null;
export function formatCoords(lat: number, lon: number): string; // "-25.90163, 139.35084"（5 位小数）
export interface MetaPreset { id: string; name: string; creator: string; credit: string; copyright: string; copyrightUrl: string;
  usageTerms: string; email: string; website: string; phone: string; city: string; country: string; keywords: string[] }
export interface Place { id: string; name: string; lat: number; lon: number; alt?: number;
  countryCode?: string; country?: string; state?: string; city?: string }
export function useMetaPresets(): MetaPreset[]; export function saveMetaPreset(p: MetaPreset): void; export function deleteMetaPreset(id: string): void; // 删除时若是 metaPresetId 则清为 null
export function newMetaPreset(name: string): MetaPreset; export function duplicateMetaPreset(p: MetaPreset, suffix: string): MetaPreset; // 新 id，name + suffix
export function usePlaces(): Place[]; export function savePlace(p: Place): void; export function deletePlace(id: string): void;
export function toMetaUpdate(p: MetaPreset): MetaUpdate;   // copyright→rights, copyrightUrl→webStatement, website→contact.url …；空串→省略
export function toPlaceUpdate(p: Place): PlaceUpdate;      // name→location
```
存储键 `bv.metaPresets`、`bv.places`，读取时逐字段校验类型（与 `src/ingest.ts` 的 `load()` 同样的写法），坏数据回落为空列表。

- [ ] **Step 1: 写失败测试**
  - `coords.test.ts`：
    - `"-25.90163, 139.35084"` → `{lat:-25.90163, lon:139.35084}`
    - `"-25.90163，139.35084"`（全角逗号）、`"  -25.90163 139.35084 "`（空格分隔）同上
    - `"https://www.google.com/maps/@-25.9016,139.3508,15z"` → `{lat:-25.9016, lon:139.3508}`
    - `"https://www.google.com/maps/place/X/@-25.9,139.3,17z/data=!3d-25.90163!4d139.35084"` → 优先取 `!3d…!4d…`：`{lat:-25.90163, lon:139.35084}`
    - `` `25°54'05.9"S 139°21'03.0"E` `` → lat ≈ -25.901639、lon ≈ 139.350833（`toBeCloseTo(…, 5)`）
    - `"40°26′46″N 79°58′56″W"`（Unicode 撇号）→ lat ≈ 40.446111、lon ≈ -79.982222
    - `"91, 10"`、`"10, 181"`、`"abc"`、`""` → `null`
  - `presets.test.ts`：新建/修改/删除往返；`duplicateMetaPreset` 得到新 id、字段相同、名字加后缀；删除当前选中的预设后 `getIngestPrefs().metaPresetId === null`，删除别的预设时不变；`localStorage` 里放坏 JSON → 空列表；`toMetaUpdate` 把空串字段省略、关键词去掉空白项。
- [ ] **Step 2:** `pnpm vitest run src/metadata` → 失败。
- [ ] **Step 3: 实现**两个模块与 `IngestPrefs.metaPresetId`。
- [ ] **Step 4:** `pnpm vitest run` 与 `pnpm tsc --noEmit` 通过。
- [ ] **Step 5: Commit** `feat(ingest-ui): coordinate parsing and metadata preset storage`

---

### Task 6: 界面：预设编辑、地点编辑（地图）、导卡对话框「元数据」区

**Files:**
- Create: `src/metadata/PresetManager.tsx`、`src/metadata/PresetEditor.tsx`、`src/metadata/PlaceManager.tsx`、`src/metadata/PlaceEditor.tsx`、`src/metadata/DayPlaces.tsx`
- Modify: `src/IngestDialog.tsx`、`src/i18n/locales/{en,zh-CN,zh-TW}.json`（新键放在 `ingest.meta.*` 下）、`package.json`（`leaflet`、`@types/leaflet`）、locale 键一致性测试（仿照 `src/i18n/statsKeys.test.ts` 加 `ingest.meta` 前缀）
- Test: 键一致性测试；`DayPlaces` 的纯逻辑 `initialDayPlaces(days: DaySummary[]): Record<string, DayPlaceChoice>` 放 `src/metadata/dayPlaces.ts` 并测

**Interfaces:**
- Consumes: Task 2 `ScanResult.days`；Task 3 `IngestOptions.meta/places`、`IngestReport` 新字段；Task 4 `locatePoint`；Task 5 全部。
- Produces:
```ts
type DayPlaceChoice = { kind: "none" } | { kind: "place"; place: Place } | { kind: "suggested"; lat: number; lon: number };
export function initialDayPlaces(days: DaySummary[]): Record<string, DayPlaceChoice>;
// 规则：missingGps === 0 的日期不出现；有 suggested → {kind:"suggested"}；否则 {kind:"none"}
export function needsPlace(day: DaySummary): boolean; // missingGps > 0
```
界面要求（按 spec §6）：
- 「元数据」区：预设下拉（「不写」+ 预设 + 「管理预设…」）；下面按日期一行：`12-08 · 412 张，298 张缺 GPS [设置地点… ▾]`；`missingGps === 0` 的行显示「全部已有 GPS」（若 `unknownGps > 0` 加「N 张无法判断」），不可选。选择 suggested 时标「来自当天照片」。下拉里有：常用地点、「新地点…」、「不写」。
- 开始导入按钮旁：若有 `needsPlace` 的日期为 `none`，显示「N 天未设地点，将不写 GPS」。
- 导入报告加一行：「已写元数据 N 张，GPS N 张」；有 `metaFailed` 时可展开列表；`gpsUnknown > 0` 时说明「N 张无法判断是否已有 GPS，未写地点」。
- `PlaceEditor`：Leaflet 地图（`import "leaflet/dist/leaflet.css"`，图钉图标用 `L.divIcon` 避免打包后找不到默认图片）、点击放图钉、可拖动；粘贴框用 `parseCoords`，解析成功即时移动图钉并显示 `formatCoords`；搜索框按回车调用 `https://nominatim.openstreetmap.org/search?format=json&limit=5&q=…`（1 秒节流）；坐标变化后调用 `locatePoint` 填国家/州省（可改）；字段：名字（必填）、城市、海拔（可选）；「保存为常用地点」默认勾选。瓦片加载失败时在地图上显示「离线，可粘贴坐标」。
- **管理预设**（导卡对话框「管理预设…」打开的子窗口，`PresetManager.tsx`）：左边预设列表，右边 `PresetEditor` 表单。
  - 按钮：「新建」（空白预设，名字默认「新预设」并选中名字框）、「复制」（复制当前预设，名字加「副本」）、「删除」。
  - 删除用列表项上的二次确认（按钮变成「确认删除？」，3 秒内再点一次），**不用** `window.confirm`。
  - 修改即时保存（失焦或停止输入 500 ms 后），名字不能为空（为空时不保存并标红）。
  - 删除的正好是导卡偏好里选中的预设 → `metaPresetId` 回到 `null`（「不写」）。
- `PresetEditor`：三组表单（署名与版权 / 联系方式 / 关键词，关键词用逗号或分号分隔），版权框下提示 `{year}`。
- **管理常用地点**（地点下拉里的「管理地点…」，`PlaceManager.tsx`）：左边地点列表（名字 + 坐标），右边 `PlaceEditor`；「新建」「删除」，交互规则与管理预设相同（二次确认、即时保存、名字必填）。删除地点不影响本次导入里已经选了它的日期（那些日期保留一份副本）。

- [ ] **Step 1: 写失败测试**：`dayPlaces.test.ts`（三种 `DaySummary` → 期望的 `DayPlaceChoice`），locale 键一致性测试加 `ingest.meta`。
- [ ] **Step 2:** `pnpm vitest run` → 失败。
- [ ] **Step 3: 实现** 组件与 i18n，`pnpm add leaflet @types/leaflet`。
- [ ] **Step 4:** `pnpm vitest run`、`pnpm tsc --noEmit` 通过；`pnpm tauri build --no-bundle` 成功。
- [ ] **Step 5: Commit** `feat(ingest-ui): metadata preset, place editor with map, per-day places`

---

### Task 7: 端到端验证与文档

**Files:**
- Modify: `docs/PROGRESS.md`、`CLAUDE.md`（Layout 里加 `ingest_meta.rs`、`bv-xmp` 的 `meta.rs`、`src/metadata/`）、`docs/superpowers/plans/2026-12-09-roadmap.md`（④ 标为元数据预设）

- [ ] **Step 1:** 准备副本：把 `samples/ingest-test/`（或拷几张真实 NEF 到 scratchpad 里假的 `DCIM/`）当卡；目标与备份都放在 scratchpad。**不要**用原片目录当目标。
- [ ] **Step 2:** 用 release 版界面走一遍：建预设、在地图上点一个地点、粘贴一个坐标建第二个地点、按日期各选一个、导入。
- [ ] **Step 3:** `exiftool -G1 -a -XMP:all <目标>/…/*.xmp` 检查署名、版权、关键词、GPS；`exiftool -XMP:all` 检查 JPG；对比源卡文件的 `shasum` 导入前后一致。
- [ ] **Step 4:** 截图给用户（`screencapture -l<窗口号>`），等用户在 Lightroom 里导入检查；**用户说可以再提交**。
- [ ] **Step 5:** 更新文档并 Commit `docs: ingest metadata presets`
