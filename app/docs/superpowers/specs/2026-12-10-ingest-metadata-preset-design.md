# 导卡元数据预设 设计

日期：2026-12-10 · 路线图 ④（原「重命名模板 + 预设元数据」，按用户决定改为只做元数据预设）

## 意图

导卡时一次性把摄影师每次都要填的信息写好：拍摄者、版权、联系方式、关键词，以及当天拍摄地点的 GPS（只补给本身没有 GPS 的照片）。之后不用再进 Lightroom 批量补，鸟类统计里「地区：未知」的照片也有机会归位。

## 目标 / 不做 / 反目标

**目标**
- 可保存多个「元数据预设」（署名、版权、联系方式、关键词），导卡时选一个。
- **按拍摄日期，一天一个地点**：导卡时列出缺 GPS 的日期，每天设一个地点（用户决定）。照片自带 GPS 的日子（如 Z9）不用设。
- 可保存「常用地点」（名字 + 坐标 + 国家/州省/城市）方便复用；坐标可以在地图上点，也可以粘贴谷歌地图坐标。
- 写入方式和 Birdsville 打星一致：RAW / HEIF 写 `NAME.xmp` 旁车，JPG 写入文件内部 XMP。

**不做（本期）**
- 改文件名：默认保留相机原名（用户决定）。现有同名加 `-2` 的逻辑不变。
- GPX 轨迹按时间匹配（以后单独做）。
- 一天内再细分（按拍摄间隔自动切「拍摄段」，日出/白天/日落标签）：作为进阶功能以后做。
- 视频的元数据。
- 给已经导入过的文件夹补套预设（以后可加，复用同一套写入代码）。

**反目标（出现了就算做失败）**
- 修改 RAW 文件本身，或碰卡上的原文件。
- 覆盖相机/手机已经写入的真实 GPS。
- 覆盖照片已有的旁车文件里用户填过的内容。
- 写元数据失败导致照片导入失败，或者让「已校验，可以格式化」变得不可信。

## 方案（已选）

坐标输入考虑过三种做法：
- **A. Leaflet + OpenStreetMap 在线地图 + 粘贴坐标** ← 用户选择。点地图放图钉、可拖动；没网时仍可粘贴。
- B. 苹果 MapKit JS：需要把 Apple 开发者令牌内置在开源仓库里，否决。
- C. 只做粘贴：最省事，但每次都要切去谷歌地图。

GPS 来源考虑过「手动选地点」与「GPX 轨迹匹配」，用户选手动选地点（大多数时候一天一两个点就够）。

地点粒度考虑过「一次导入一个地点」「一天一个地点」「按拍摄间隔切段」，用户选一天一个地点，切段留作进阶。

## 设计

### 1. 数据（前端 localStorage，和现有 `bv.ingest` 偏好同一种方式）

`bv.metaPresets`：
```ts
interface MetaPreset {
  id: string; name: string;
  creator: string;            // dc:creator
  credit: string;             // photoshop:Credit
  copyright: string;          // dc:rights，可用 {year} 占位（按每张照片的拍摄年份替换）
  copyrightUrl: string;       // xmpRights:WebStatement
  usageTerms: string;         // xmpRights:UsageTerms
  email: string; website: string; phone: string; city: string; country: string; // CreatorContactInfo
  keywords: string[];         // dc:subject
}
```
`bv.places`：
```ts
interface Place {
  id: string; name: string;        // 例：Birdsville 镇南水坑 → Iptc4xmpCore:Location
  lat: number; lon: number; alt?: number;
  countryCode?: string; country?: string; state?: string; city?: string;
}
```
导卡偏好里记住上次选的**预设**（可选「不写」）。**地点不记住**：每次导入默认用户去了新地方，每天的地点默认为空（用户决定）；常用地点只是方便再次选用。

### 2. 写入哪些 XMP 字段

| 来源 | XMP |
|---|---|
| creator | `dc:creator`（rdf:Seq） |
| credit | `photoshop:Credit` |
| copyright | `dc:rights`（rdf:Alt x-default），并写 `xmpRights:Marked="True"` |
| copyrightUrl / usageTerms | `xmpRights:WebStatement` / `xmpRights:UsageTerms`（Alt） |
| 联系方式 | `Iptc4xmpCore:CreatorContactInfo`（`CiEmailWork` `CiUrlWork` `CiTelWork` `CiAdrCity` `CiAdrCtry`） |
| keywords | `dc:subject`（rdf:Bag） |
| 地点名 / 城市 / 州省 / 国家 / 国家代码 | `Iptc4xmpCore:Location` / `photoshop:City` / `photoshop:State` / `photoshop:Country` / `Iptc4xmpCore:CountryCode` |
| 坐标 | `exif:GPSLatitude` `exif:GPSLongitude`（XMP 格式 `25,54.0978S`）、`exif:GPSAltitude` + `exif:GPSAltitudeRef`、`exif:GPSVersionID="2.3.0.0"` |

空字段不写。

### 3. 合并规则

- **已有值优先**：旁车/JPG 里某个字段已有值就不动；只填空缺的。
- **关键词取并集**：已有关键词保留，预设里没有的追加，不重复。
- **GPS 只补没有的**：照片自己的 EXIF 有 GPS（`bv-preview` 已解析 NEF/ARW/ORF/DNG 的 `gps_lat/lon`），或已有 XMP 里有 `exif:GPSLatitude`，就不写地点的任何字段（坐标和地名都不写，避免「坐标是 A、地名是 B」）。
- **无法判断是否已有 GPS**（CR3 / RAF / HEIF，等 ⑤ 补上 EXIF 之后自动改善）：不写 GPS 和地名，在导入报告里列出张数。署名、版权、关键词照写。
- 卡上原本就有的 `.xmp`（随 RAW 一起拷贝过来的）：合并进拷贝后的那份，不另起新文件。

### 4. `bv-xmp` 新增：通用属性合并

现有 `merge` 只认星级/旗标/标签/方向。新增 `meta.rs`：
- `MetaUpdate`：简单属性、Seq/Bag/Alt 列表、`CreatorContactInfo` 结构、GPS。
- `merge_meta(existing: Option<&str>, u: &MetaUpdate) -> Result<String>`：按上面的规则；保留其余所有内容；按需声明 `dc` `photoshop` `xmpRights` `Iptc4xmpCore` `exif` 命名空间；沿用现有的大小上限、不 panic 的要求。
- `read_meta_presence(xml)`：报告哪些字段已有值（含是否已有 GPS），供合并和测试用。

### 5. 导卡流程（`ingest.rs`）

- `IngestOptions` 加 `meta: Option<MetaUpdate>`、`places: HashMap<String /*YYYY-MM-DD*/, PlaceUpdate>`（前端把预设和每天的地点转好传进来）。
- 扫描阶段本来就用 `bv-preview` 读 EXIF 日期，顺便记录每个 RAW 的 GPS 状态（有坐标 / 没有 / 无法判断）和坐标（零额外 IO）；`ScanResult` 按日期汇总张数、缺 GPS 张数、已有坐标的中位数，供对话框显示。
- 每个文件组**拷贝并校验通过之后**再写元数据，主盘、备份盘各写一份：
  - RAW / HEIF：读目标处已有的 `.xmp`（若随卡拷过来）→ `merge_meta` → 写 `.bv-tmp-*` → `sync_all` → `rename` 为 `NAME.xmp`。旁车名跟着最终文件名走（含 `-2` 后缀），规则和 `marks.rs` 一致。
  - JPG（独立的和 RAW+JPG 里的那张）：读拷贝 → `embed_in_jpeg` → 写临时文件 → 再解析一遍确认仍是合法 JPEG → `rename` 覆盖拷贝。卡上的原文件不动。
- 因「已导入过」被跳过的文件：不写。
- 写元数据失败：照片照常算导入成功，报告里列出失败张数与原因；「已校验，可以格式化」只说明照片拷贝本身。

### 6. 界面

- **导卡对话框**：新增「元数据」区：
  - 预设下拉（含「不写」「管理预设…」）。署名、版权、关键词只靠选预设，导卡时不逐项填。
  - 「地点」列表，按拍摄日期一行（扫描阶段已有每个文件的日期和 GPS 有无）：
    ```
    12-08 · 412 张，298 张缺 GPS   [设置地点… ▾]
    12-09 · 365 张，全部已有 GPS    （无需设置）
    12-10 · 120 张，120 张缺 GPS   [设置地点… ▾]
    ```
    当天所有照片都有 GPS（或都无法判断）的日期只显示状态，不要求输入。下拉里有：常用地点、「新地点…」（打开地点编辑）、「不写」。
  - 地点默认为空。若当天部分照片已有 GPS，默认建议用这些坐标的中位数（标「来自当天照片」，可改、可清空）。
  - 没设地点的日期不写 GPS，不阻止导入；点「开始导入」时若还有日期没设地点，按钮旁提示「N 天未设地点，将不写 GPS」。
- **预设编辑**：一个简单表单，分「署名与版权」「联系方式」「关键词」三组；版权框提示 `{year}` 用法。
- **地点编辑**：
  - 地图：`leaflet`（npm）+ OSM 瓦片 `tile.openstreetmap.org`，右下角标注「© OpenStreetMap contributors」。点击放图钉、可拖动。顶部搜索框按回车查 Nominatim（不做自动补全，遵守每秒 1 次的限制）。
  - 粘贴框：识别 `-25.90163, 139.35084`、谷歌地图网址中的 `@lat,lon,zoom`、度分秒 `25°54'05.9"S 139°21'03.0"E`；解析结果即时显示，并同步移动图钉。
  - 定下坐标后调用后端新命令 `locate_point(lat, lon)`，用现有 `stats::geo` + `refdata::region_name` 离线填国家代码、国家、州省（英文名，IPTC 惯例），均可手改；地点名、城市、海拔由用户填。
  - 没网：地图区域显示「离线，可粘贴坐标」，其他照常。
- 文案三种语言（zh-CN / zh-TW / en）。快捷键不变。

## 测试

- `bv-xmp`：空包 / 已有包合并、已有值不覆盖、关键词并集去重、已有 GPS 时不写地点、`{year}`、超大或损坏输入不 panic、Lightroom 导出的真实旁车样本。
- `ingest.rs`：用临时目录跑完整导卡（含双备份、`-2` 冲突、卡上自带 `.xmp`、RAW+JPG、已有 GPS 的 NEF），检查每份旁车和 JPG 内容；元数据写入失败不影响导入结果。
- 前端：坐标解析的单元测试（各种写法、南纬西经、非法输入）、预设读写。
- 手动：导入一批到临时目录 → `exiftool` 读旁车 → Lightroom 导入后看「元数据」面板和地图。

## 留给实现者的决定

- 预设管理放在导卡对话框里的子窗口，还是设置页（推荐前者，和现有导卡偏好放一起）。
- 「已有值优先」的判断粒度：`CreatorContactInfo` 按子字段判断。
