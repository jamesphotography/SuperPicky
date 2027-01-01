# -*- coding: utf-8 -*-
"""
对外设置描述表（无 Qt 依赖）——引擎命令 `config get` / `config set` 的唯一依据。

SuperPicky 5 起 Birdsville 是唯一界面。它的设置窗口里「选片 / 识鸟 / 输出与元数据 /
实验室」这些分类不手写，而是按本表生成的描述自动画出来；用户改了什么，再经
`config set` 交回引擎。所以：

- 只有本表列出的字段对外可读可写；窗口位置、初始化状态、更新检查、外部应用、
  浏览器偏好等内部或旧界面专用的字段都不在表里，外部改不了。
- 只收**引擎会用到**的设置（影响选片、写元数据、整理目录、视频分析）。完成提示音、
  删除确认这类纯界面行为归 Birdsville 自己管，不在这里。
- 取值范围在表里写一份，`tests/test_cli_config.py` 逐项检查它与 `advanced_config`
  setter 的限制一致；setter 仍是真正做限制的地方。
- 档位联动（改阈值 → 自定义档）、配额之和 ≤ 95 只在 `apply_changes` 里做，
  Birdsville 不重复实现，以引擎返回的值为准。
- 标签、说明复用 `locales/` 里设置中心已有的翻译键，按 `--lang` 翻译后再给出。

评星四个字段（`rating_quota3` / `rating_quota2` / `rating_sharpness` /
`rating_aesthetics`）是「当前生效的值」：选了某个档位时显示该档位的值；改其中任一个
就切到自定义档，另外三个保持原样不跳（先把当前生效值记进 custom_*）。

Public settings schema (Qt-free), the single basis of `config get` / `config
set`. Birdsville renders its culling-related settings categories from this
description and hands edits back through `config set`. Only listed fields are
readable or writable from outside; only settings the engine itself uses are
listed. Ranges live here once and a test checks them against the setter
clamps. Skill-level linkage and the quota-sum rule live only in
`apply_changes`. Labels reuse the Settings Center's translation keys.
"""

from __future__ import annotations

import copy
import json
import math
from dataclasses import dataclass, field
from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple

# 描述格式版本：字段的含义变了才加一；只加字段不加 / Bump only when meanings change.
SCHEMA_VERSION = 1

# Birdsville 认识的字段类型；认不出的类型它整项不显示
# Field types Birdsville understands; it hides fields of any other type.
FIELD_TYPES = ("bool", "int", "float", "enum", "string", "string_list", "country_region")

# 3★ + 2★ 配额之和上限（1★ 至少留 5%，与设置中心 QuotaBar 一致）
# Upper bound of the 3★ + 2★ quotas (1★ keeps at least 5%, as in the QuotaBar).
QUOTA_SUM_MAX = 95

# 抛给命令行的错误标识 / Error codes surfaced by the CLI.
ERR_UNKNOWN_KEY = "unknown_key"
ERR_BAD_VALUE = "bad_value"


class Lit(str):
    """
    不翻译的显示文字（品牌名、格式名等），区别于翻译键。
    A display label used verbatim (brand / format names), not a translation key.
    """


@dataclass(frozen=True)
class Field:
    """
    一个对外字段。

    属性:
    key (str): 对外的字段名（`config set key=value` 用它）
    type (str): FIELD_TYPES 之一
    label_key (str): 标签的翻译键
    get (Callable): 从配置读出对外值 `get(cfg) -> value`
    set (Callable): 把已解析、已校验的值写进配置 `set(cfg, value)`
    config_key (Optional[str]): 对应的 advanced_config 键；评星等「虚拟字段」为 None
    help_key (Optional[str]): 说明文字的翻译键
    choices (Tuple): enum / string_list 的可选值 `(值, 翻译键或 Lit)`
    min / max / step: 数值范围与步长（与 setter 的限制一致）
    unit (str): 单位（"%" 等），不翻译
    visible_when / enabled_when (Optional[dict]): 显示 / 可用条件
        `{"key": k, "equals": v}` 或 `{"key": k, "in": [v1, v2]}`
    constraint (Optional[str]): 跨字段规则名，只给 Birdsville 显示提示用

    One public field: its public key, type, label key, getter/setter, the
    backing advanced_config key (None for virtual fields), help key, choices,
    numeric range, unit, visibility / enablement conditions and constraint name.
    """

    key: str
    type: str
    label_key: str
    get: Callable[[Any], Any]
    set: Callable[[Any, Any], None]
    config_key: Optional[str] = None
    help_key: Optional[str] = None
    choices: Tuple[Tuple[str, str], ...] = ()
    min: Optional[float] = None
    max: Optional[float] = None
    step: Optional[float] = None
    unit: str = ""
    visible_when: Optional[Dict[str, Any]] = None
    enabled_when: Optional[Dict[str, Any]] = None
    constraint: Optional[str] = None


@dataclass(frozen=True)
class Section:
    """
    一个设置小节。

    属性:
    id (str): 小节标识
    page (str): common / advanced / labs（与设置中心一致；关于页由 Birdsville 自己做）
    title_key (str): 小节标题的翻译键
    fields (Tuple[Field, ...]): 小节里的字段，按显示顺序
    collapsed (bool): 默认是否折叠（高级页只有评星默认展开）

    A settings section: id, page, title key, fields in display order and
    whether it starts collapsed.
    """

    id: str
    page: str
    title_key: str
    fields: Tuple[Field, ...]
    collapsed: bool = False


class SettingsError(Exception):
    """
    `config set` 的输入有误；什么都没有改。

    属性:
    code (str): ERR_UNKNOWN_KEY / ERR_BAD_VALUE
    key (str): 出错的字段名
    raw (str): 原始输入值

    Bad `config set` input; nothing was changed.
    """

    def __init__(self, code: str, key: str, raw: str = "") -> None:
        super().__init__(f"{code}: {key}={raw}")
        self.code = code
        self.key = key
        self.raw = raw


@dataclass
class ApplyResult:
    """
    `apply_changes` 的结果。

    属性:
    changed (Dict[str, Any]): 实际变了的字段 → 新值（含联动改的、被修正的）
    clamped (List[dict]): 被限制修正的 `{"key","requested","value"}`
    linked (List[str]): 不是本次请求、因联动而变的字段
    values (Dict[str, Any]): 改完后全部字段的当前值

    Result of apply_changes: changed fields, clamped requests, linked fields
    and all current values.
    """

    changed: Dict[str, Any] = field(default_factory=dict)
    clamped: List[Dict[str, Any]] = field(default_factory=list)
    linked: List[str] = field(default_factory=list)
    values: Dict[str, Any] = field(default_factory=dict)


# ---------------------------------------------------------------------------
# 字段构造辅助 / Field helpers
# ---------------------------------------------------------------------------

def _real(key: str, type_: str, label_key: str, **kw: Any) -> Field:
    """
    直接对应 advanced_config 同名字段的对外字段：读同名属性、调 `set_<key>`。

    参数:
    key (str): 字段名（= advanced_config 键 = 属性名）
    type_ (str): 字段类型
    label_key (str): 标签翻译键
    **kw: Field 的其余属性

    返回:
    Field: 字段描述

    A field backed one-to-one by the advanced_config key of the same name,
    read through its property (or a `get_<key>()` method where the config has
    no property) and written through `set_<key>`.
    """
    setter_name = f"set_{key}"

    def _get(cfg: Any) -> Any:
        # 少数字段只有 get_<key>() 方法没有属性（如 metadata_write_mode）
        # A few fields have a get_<key>() method instead of a property.
        getter = getattr(cfg, f"get_{key}", None)
        return getter() if callable(getter) else getattr(cfg, key)

    def _set(cfg: Any, value: Any) -> None:
        getattr(cfg, setter_name)(value)

    return Field(key=key, type=type_, label_key=label_key, get=_get, set=_set,
                 config_key=key, **kw)


def effective_rating(cfg: Any) -> Dict[str, Any]:
    """
    当前档位下实际生效的四个评星值。

    参数:
    cfg: AdvancedConfig 实例

    返回:
    Dict[str, Any]: rating_quota3 / rating_quota2 / rating_sharpness / rating_aesthetics

    The four rating values in effect for the current skill level.
    """
    from core.rating_quota import get_quota2_for_skill, get_quota3_for_skill
    from core.skill_presets import get_skill_level_thresholds

    level = cfg.skill_level
    sharp, aes = get_skill_level_thresholds(level, cfg)
    return {
        "rating_quota3": int(get_quota3_for_skill(level, cfg)),
        "rating_quota2": int(get_quota2_for_skill(level, cfg)),
        "rating_sharpness": int(sharp),
        "rating_aesthetics": round(float(aes), 4),
    }


def _switch_to_custom(cfg: Any) -> None:
    """
    切到自定义档：先把当前生效的四个值记进 custom_*，保证切换时数值不跳。
    已经是自定义档时什么都不做。

    参数:
    cfg: AdvancedConfig 实例

    Switch to the custom level, first copying the values in effect into the
    custom_* fields so nothing jumps; a no-op when already custom.
    """
    if cfg.skill_level == "custom":
        return
    eff = effective_rating(cfg)
    cfg.set_custom_quota3(eff["rating_quota3"])
    cfg.set_custom_quota2(eff["rating_quota2"])
    cfg.set_custom_sharpness(eff["rating_sharpness"])
    cfg.set_custom_aesthetics(eff["rating_aesthetics"])
    cfg.set_skill_level("custom")


def _rating(key: str, type_: str, label_key: str, custom_setter: str, **kw: Any) -> Field:
    """
    评星虚拟字段：读当前生效值；写入时切自定义档并调对应的 custom_* setter。

    参数:
    key (str): 对外字段名
    type_ (str): int / float
    label_key (str): 标签翻译键
    custom_setter (str): 写入用的 AdvancedConfig 方法名
    **kw: Field 的其余属性

    返回:
    Field: 字段描述

    Virtual rating field: reads the value in effect; writing switches to the
    custom level and calls the matching custom_* setter.
    """
    def _get(cfg: Any) -> Any:
        return effective_rating(cfg)[key]

    def _set(cfg: Any, value: Any) -> None:
        _switch_to_custom(cfg)
        getattr(cfg, custom_setter)(value)

    return Field(key=key, type=type_, label_key=label_key, get=_get, set=_set, **kw)


def _metadata_field(field_id: str, config_key: str) -> Field:
    """
    #153 元数据字段开关（写哪些字段），不写元数据时隐藏。

    参数:
    field_id (str): core.metadata_fields 里的字段 id
    config_key (str): 对应的布尔开关键

    返回:
    Field: 字段描述

    A #153 per-field metadata switch, hidden when no metadata is written.
    """
    def _get(cfg: Any) -> bool:
        return cfg.metadata_field_enabled(field_id)

    def _set(cfg: Any, value: bool) -> None:
        cfg.set_metadata_fields({field_id: bool(value)})

    return Field(key=config_key, type="bool",
                 label_key=f"advanced_settings.metadata_field_{field_id}",
                 get=_get, set=_set, config_key=config_key,
                 visible_when={"key": "metadata_write_mode", "in": ["embedded", "sidecar"]})


def _format_group_choices() -> Tuple[Tuple[str, str], ...]:
    """
    「处理的文件格式」可勾选的分组；品牌名不翻译，HEIF 与单独 JPEG 走翻译。
    Format groups to tick; brand names are verbatim, HEIF / standalone JPEG translated.
    """
    from core.format_filter import BRAND_LABELS, FORMAT_GROUP_IDS

    out = []
    for gid in FORMAT_GROUP_IDS:
        label = BRAND_LABELS.get(gid)
        out.append((gid, Lit(label) if label else f"settings.culling_formats_{gid}"))
    return tuple(out)


def _birdid_source_get(cfg: Any) -> str:
    """识鸟数据源：ebird / global。/ Bird ID data source."""
    return "ebird" if cfg.birdid_use_geo_filter else "global"


def _birdid_source_set(cfg: Any, value: str) -> None:
    """写识鸟数据源，国家与省州不动。/ Write the data source only."""
    cfg.set_birdid_use_geo_filter(value == "ebird")


# 「自动（GPS）」与旧界面的「全球模式」在识鸟过滤里效果相同（有 GPS 按拍摄地，没有就
# 不限地区，见 birdid/geo_filter.py），对外都表示为 country = null。
# Auto (GPS) and the legacy "Global mode" filter identically (GPS when present,
# otherwise unrestricted; see birdid/geo_filter.py); both are country = null outside.
_NOT_A_COUNTRY = (None, "", "GLOBAL")


def _location_get(cfg: Any) -> Dict[str, Optional[str]]:
    """
    识鸟手选国家 / 省州：`{"country": 代码或 None, "region": 代码或 None}`。
    The manual Bird ID country / region as codes (None = auto).
    """
    country = cfg.birdid_country_code
    if country in _NOT_A_COUNTRY:
        return {"country": None, "region": None}
    return {"country": country, "region": cfg.birdid_region_code or None}


def _parse_location(f: "Field", raw: str) -> Dict[str, Optional[str]]:
    """
    解析并校验 `{"country":..,"region":..}` 或 `null`：国家必须在 eBird 区域库里，
    省州必须属于该国家；代码不分大小写。

    参数:
    f (Field): 字段描述（报错用）
    raw (str): 原始文字

    返回:
    Dict[str, Optional[str]]: 规范化后的代码（大写）

    异常:
    SettingsError: 格式不对、国家不认识、省州不属于该国家

    Parse and validate a location object or `null`; the country must exist in
    the eBird region data and the region must belong to it.
    """
    from core.region_data import country_index, load_regions_data

    bad = SettingsError(ERR_BAD_VALUE, f.key, raw)
    try:
        obj = json.loads(raw)
    except ValueError:
        raise bad from None
    if obj is None:
        return {"country": None, "region": None}
    if not isinstance(obj, dict) or not set(obj) <= {"country", "region"}:
        raise bad
    country, region = obj.get("country"), obj.get("region")
    if not all(v is None or isinstance(v, str) for v in (country, region)):
        raise bad
    country = country.strip().upper() if country else None
    region = region.strip().upper() if region else None
    if country is None:
        if region is not None:
            raise bad
        return {"country": None, "region": None}
    entry = country_index(load_regions_data()).get(country)
    if entry is None:
        raise bad
    if region is not None and region not in {r.get("code") for r in entry.get("regions", [])}:
        raise bad
    return {"country": country, "region": region}


def _location_set(cfg: Any, value: Dict[str, Optional[str]]) -> None:
    """
    写手选国家 / 省州；数据源不动。旧界面显示用的国家 / 省州名按当前语言一起写，
    旧设置中心打开时显示正确。

    参数:
    cfg: AdvancedConfig 实例
    value (dict): _parse_location 的结果

    Write the manual country / region, keeping the data source; the legacy
    display names are written in the current language for the old Settings Center.
    """
    from core.country_shortlist import country_display_name
    from core.region_data import country_index, load_regions_data, region_display_name
    from tools.i18n import get_i18n

    i18n = get_i18n()
    is_english = i18n.current_lang.startswith("en")
    country, region = value["country"], value["region"]
    if country is None:
        country_name = i18n.t("birdid.country_auto_gps")
        region_name = ""
    else:
        index = country_index(load_regions_data())
        country_name = country_display_name(country, i18n.t, is_english, index) or country
        sub = {r.get("code"): r for r in index[country].get("regions", [])}
        region_name = region_display_name(sub[region], is_english) if region else ""
    cfg.set_birdid_region(
        use_geo_filter=cfg.birdid_use_geo_filter,
        country_code=country,
        selected_country=country_name,
        region_code=region,
        selected_region=region_name,
    )


def _build_sections() -> Tuple[Section, ...]:
    """
    组装全部小节。顺序与设置中心一致：常用（选片 / 识鸟 / 整理）→ 高级（评星 /
    识鸟 / 输出与元数据 / 存储 / 性能）→ 实验室（视频）。

    返回:
    Tuple[Section, ...]: 全部小节

    Build all sections in Settings Center order.
    """
    from core.metadata_fields import METADATA_FIELDS

    on = {"key": "rating_algorithm", "equals": "v2"}
    return (
        # ── 常用 / Common ────────────────────────────────────────────────
        Section("culling", "common", "settings.sec_culling", (
            _real("skill_level", "enum", "settings.culling_skill_section", choices=(
                ("beginner", "skill_level.beginner"),
                ("intermediate", "skill_level.intermediate"),
                ("master", "skill_level.master"),
                ("custom", "skill_level.custom"),
            )),
            # 不属于档位，所以不进 _RATING_KEYS / Not part of a preset, hence not in _RATING_KEYS
            _real("v2_aesthetics_weight", "int", "settings.aes_weight_label",
                  help_key="settings.aes_weight_hint", min=0, max=100, step=5, unit="%",
                  visible_when=on),
            _real("flight_check", "bool", "settings.culling_flight_label"),
            _real("burst_check", "bool", "settings.culling_burst_label"),
            # 由外壳播放；放进表里是为了沿用用户在 4.x 的选择
            # Played by the shell; listed here so the user's 4.x choice carries over
            _real("completion_sound_enabled", "bool", "advanced_settings.completion_sound",
                  help_key="advanced_settings.completion_sound_hint"),
        )),
        Section("birdid", "common", "settings.sec_birdid", (
            _real("birdid_auto_identify", "bool", "settings.birdid_auto_label"),
            Field("birdid_location", "country_region", "settings.birdid_section_region",
                  get=_location_get, set=_location_set, config_key="birdid_country_code",
                  help_key="settings.birdid_region_hint",
                  enabled_when={"key": "birdid_source", "equals": "ebird"}),
            _real("name_format", "enum", "advanced_settings.name_format",
                  help_key="advanced_settings.name_format_hint", choices=(
                      ("default", "advanced_settings.name_format_default"),
                      ("avilist", "advanced_settings.name_format_avilist"),
                      ("clements", "advanced_settings.name_format_clements"),
                      ("birdlife", "advanced_settings.name_format_birdlife"),
                      ("scientific", "advanced_settings.name_format_scientific"),
                  )),
        )),
        Section("organize", "common", "settings.sec_organize", (
            _real("folder_layout", "enum", "advanced_settings.folder_layout",
                  help_key="advanced_settings.folder_layout_hint", choices=(
                      ("species-first", "advanced_settings.folder_layout_species_first"),
                      ("rating-first", "advanced_settings.folder_layout_rating_first"),
                      ("flat", "advanced_settings.folder_layout_flat"),
                  )),
        )),
        # ── 高级 / Advanced ──────────────────────────────────────────────
        Section("rating", "advanced", "settings.sec_rating", (
            _real("rating_algorithm", "enum", "settings.culling_algo_section",
                  help_key="settings.culling_algo_hint", choices=(
                      ("v2", "settings.culling_algo_v2_title"),
                      ("v1", "settings.culling_algo_v1_title"),
                  )),
            _rating("rating_quota3", "int", "settings.quota3_label", "set_custom_quota3",
                    help_key="settings.quota_hint", min=5, max=50, step=1, unit="%",
                    visible_when=on, constraint="quota_sum_le_95"),
            _rating("rating_quota2", "int", "settings.quota2_label", "set_custom_quota2",
                    help_key="settings.quota_hint", min=5, max=60, step=1, unit="%",
                    visible_when=on, constraint="quota_sum_le_95"),
            Field("v2_focus_arbitration_sharpness", "int", "settings.focus_arb_label",
                  get=lambda cfg: int(round(cfg.v2_focus_arbitration_sharpness)),
                  set=lambda cfg, v: cfg.set_v2_focus_arbitration_sharpness(v),
                  config_key="v2_focus_arbitration_sharpness",
                  help_key="settings.focus_arb_hint", min=300, max=800, step=10,
                  enabled_when=on),
            _rating("rating_sharpness", "int", "settings.culling_sharp_label",
                    "set_custom_sharpness", min=100, max=600, step=10,
                    visible_when={"key": "rating_algorithm", "equals": "v1"}),
            _rating("rating_aesthetics", "float", "settings.culling_nima_label",
                    "set_custom_aesthetics", min=0.0, max=7.0, step=0.1,
                    visible_when={"key": "rating_algorithm", "equals": "v1"}),
            Field("min_confidence", "float", "settings.culling_ai_label",
                  get=lambda cfg: round(float(cfg.min_confidence), 4),
                  set=lambda cfg, v: cfg.set_min_confidence(v),
                  config_key="min_confidence", min=0.3, max=0.7, step=0.01),
            _real("burst_fps", "int", "settings.culling_burst_fps_label", min=4, max=20,
                  step=1, enabled_when={"key": "burst_check", "equals": True}),
            _real("rescue_scan_enabled", "bool", "settings.culling_rescue_label"),
            _real("format_filter_mode", "enum", "settings.culling_formats_section",
                  help_key="settings.culling_formats_hint", choices=(
                      ("all", "settings.culling_formats_all"),
                      ("selected", "settings.culling_formats_selected"),
                  )),
            _real("format_filter_groups", "string_list", "settings.culling_formats_groups_label",
                  choices=_format_group_choices(),
                  visible_when={"key": "format_filter_mode", "equals": "selected"}),
        )),
        Section("birdid_extra", "advanced", "settings.sec_birdid", (
            _real("birdid_confidence", "int", "settings.birdid_conf_label",
                  help_key="advanced_settings.birdid_confidence_hint",
                  min=30, max=95, step=1, unit="%"),
            Field("birdid_source", "enum", "settings.birdid_section_source",
                  get=_birdid_source_get, set=_birdid_source_set,
                  config_key="birdid_use_geo_filter", choices=(
                      ("ebird", "settings.birdid_source_ebird"),
                      ("global", "settings.birdid_source_gbif"),
                  )),
        ), collapsed=True),
        Section("output", "advanced", "settings.sec_output", (
            _real("metadata_write_mode", "enum", "advanced_settings.xmp_write_mode", choices=(
                ("embedded", "advanced_settings.write_embedded"),
                ("sidecar", "advanced_settings.write_sidecar"),
                ("none", "advanced_settings.write_none"),
            )),
            _real("raw_embed_metadata", "bool", "advanced_settings.raw_embed_metadata",
                  help_key="advanced_settings.raw_embed_metadata_hint",
                  visible_when={"key": "metadata_write_mode", "equals": "embedded"}),
            *(_metadata_field(f.field_id, f.config_key) for f in METADATA_FIELDS),
            _real("burst_group_folders", "bool", "settings.culling_burst_folders_label"),
            _real("detail_metadata_for_rejected", "bool",
                  "advanced_settings.detail_metadata_for_rejected",
                  help_key="advanced_settings.detail_metadata_hint"),
        ), collapsed=True),
        Section("storage", "advanced", "settings.sec_storage", (
            _real("keep_temp_files", "bool", "advanced_settings.keep_preview",
                  help_key="advanced_settings.keep_preview_hint"),
        ), collapsed=True),
        Section("performance", "advanced", "settings.sec_performance", (
            _real("cpu_only", "bool", "settings.cpu_only_label",
                  help_key="settings.cpu_only_hint"),
        ), collapsed=True),
        # ── 实验室 / Labs ────────────────────────────────────────────────
        # 视频绑既有字段 video_auto_process_in_main（CLAUDE.md 实验室约定）
        # Video binds the existing video_auto_process_in_main field (CLAUDE.md).
        Section("video", "labs", "video_opts.tab", (
            _real("video_auto_process_in_main", "bool", "video_opts.enable_checkbox",
                  help_key="settings.labs_video_desc"),
            _real("video_species_mode", "enum", "video_opts.mode_label",
                  help_key="video_opts.mode_tooltip", choices=(
                      ("instant", "video_opts.mode_fast"),
                      ("fast", "video_opts.mode_standard"),
                      ("full", "video_opts.mode_full"),
                  ), enabled_when={"key": "video_auto_process_in_main", "equals": True}),
            _real("video_max_frames", "int", "video_opts.max_frames",
                  help_key="video_opts.max_frames_tooltip", min=30, max=240, step=10,
                  enabled_when={"key": "video_auto_process_in_main", "equals": True}),
            _real("video_yolo_threshold", "float", "video_opts.yolo_conf",
                  help_key="video_opts.yolo_conf_tooltip", min=0.3, max=0.9, step=0.01,
                  enabled_when={"key": "video_auto_process_in_main", "equals": True}),
            _real("video_enable_species_id", "bool", "video_opts.birdid_checkbox",
                  enabled_when={"key": "video_auto_process_in_main", "equals": True}),
            _real("video_enable_flight", "bool", "video_opts.flight_checkbox",
                  enabled_when={"key": "video_auto_process_in_main", "equals": True}),
        )),
    )


SECTIONS: Tuple[Section, ...] = _build_sections()
FIELDS: Dict[str, Field] = {f.key: f for s in SECTIONS for f in s.fields}

# 评星联动涉及的字段 / Fields involved in the skill-level linkage.
_RATING_KEYS = ("skill_level", "rating_quota3", "rating_quota2",
                "rating_sharpness", "rating_aesthetics")


# ---------------------------------------------------------------------------
# 读 / Read
# ---------------------------------------------------------------------------

def _default_config() -> Any:
    """
    一份只在内存里、全为默认值的配置（不读写任何文件），用来算各字段的默认值。
    An in-memory all-defaults config (no file I/O) for computing field defaults.
    """
    from advanced_config import AdvancedConfig

    cfg = AdvancedConfig.__new__(AdvancedConfig)
    cfg.config_file = None
    cfg.config = copy.deepcopy(AdvancedConfig.DEFAULT_CONFIG)
    return cfg


def current_values(cfg: Any) -> Dict[str, Any]:
    """
    全部对外字段的当前值。

    参数:
    cfg: AdvancedConfig 实例

    返回:
    Dict[str, Any]: 字段名 → 当前值

    Current values of all public fields.
    """
    return {key: f.get(cfg) for key, f in FIELDS.items()}


def _label(tr: Callable[[str], str], key_or_lit: str) -> str:
    """翻译键 → 文字；Lit 原样返回。/ Translate a key; a Lit is used verbatim."""
    return str(key_or_lit) if isinstance(key_or_lit, Lit) else tr(key_or_lit)


def describe(cfg: Any, tr: Callable[[str], str]) -> List[Dict[str, Any]]:
    """
    生成 `config get` 的描述：每个小节一份 dict（命令行再包成 settings_section 事件）。

    参数:
    cfg: AdvancedConfig 实例（读当前值）
    tr (Callable[[str], str]): 翻译函数（按 --lang 选好语言）

    返回:
    List[Dict[str, Any]]: 各小节描述，含 schema / page / id / title / order /
        collapsed / fields

    Build the `config get` description: one dict per section (the CLI wraps
    each in a settings_section event).
    """
    values = current_values(cfg)
    defaults = current_values(_default_config())
    out: List[Dict[str, Any]] = []
    for order, sec in enumerate(SECTIONS, start=1):
        fields = []
        for f in sec.fields:
            item: Dict[str, Any] = {
                "key": f.key, "type": f.type, "value": values[f.key],
                "default": defaults[f.key], "label": _label(tr, f.label_key),
            }
            if f.help_key:
                item["help"] = tr(f.help_key)
            if f.choices:
                item["choices"] = [{"value": v, "label": _label(tr, lk)} for v, lk in f.choices]
            for attr in ("min", "max", "step"):
                val = getattr(f, attr)
                if val is not None:
                    item[attr] = val
            if f.unit:
                item["unit"] = f.unit
            if f.visible_when:
                item["visible_when"] = dict(f.visible_when)
            if f.enabled_when:
                item["enabled_when"] = dict(f.enabled_when)
            if f.constraint:
                item["constraint"] = f.constraint
            fields.append(item)
        out.append({
            "schema": SCHEMA_VERSION, "page": sec.page, "id": sec.id,
            "title": tr(sec.title_key), "order": order,
            "collapsed": sec.collapsed, "fields": fields,
        })
    return out


# ---------------------------------------------------------------------------
# 写 / Write
# ---------------------------------------------------------------------------

def _parse(f: Field, raw: str) -> Any:
    """
    把命令行传来的文字按字段类型解析并校验；不合法抛 SettingsError(bad_value)。

    参数:
    f (Field): 字段描述
    raw (str): 原始文字（`key=value` 的 value）

    返回:
    Any: 解析后的值（数值尚未限制范围，限制由 setter 做）

    Parse and validate a raw CLI value for the field's type; raises
    SettingsError(bad_value) when invalid. Numbers are not clamped here.
    """
    bad = SettingsError(ERR_BAD_VALUE, f.key, raw)
    text = raw.strip()
    if f.type == "bool":
        low = text.lower()
        if low in ("true", "1", "yes", "on"):
            return True
        if low in ("false", "0", "no", "off"):
            return False
        raise bad
    if f.type in ("int", "float"):
        try:
            num = float(text)
        except ValueError:
            raise bad from None
        if not math.isfinite(num):
            raise bad
        if f.type == "int":
            if num != int(num):
                raise bad
            return int(num)
        return num
    if f.type == "enum":
        if text not in {v for v, _ in f.choices}:
            raise bad
        return text
    if f.type == "string_list":
        try:
            items = json.loads(text)
        except ValueError:
            raise bad from None
        if not isinstance(items, list) or not all(isinstance(i, str) for i in items):
            raise bad
        if f.choices and not set(items) <= {v for v, _ in f.choices}:
            raise bad
        return items
    if f.type == "country_region":
        return _parse_location(f, text)
    if f.type == "string":
        return raw
    raise bad


def _apply_quota_sum(cfg: Any, requested: Sequence[str], clamped: List[Dict[str, Any]],
                     asked: Dict[str, Any]) -> None:
    """
    3★ + 2★ 配额之和超过 95 时压低 2★：只改了 3★ 就把 2★ 当联动压低；
    改了 2★（或两个都改）就把 2★ 记为被修正。

    参数:
    cfg: AdvancedConfig 实例
    requested (Sequence[str]): 本次请求的字段名
    clamped (List[dict]): 修正记录（就地追加 / 替换）
    asked (Dict[str, Any]): 本次请求的解析值

    When 3★ + 2★ exceeds 95, lower 2★: linked when only 3★ was requested,
    clamped when 2★ was requested.
    """
    eff = effective_rating(cfg)
    q3, q2 = eff["rating_quota3"], eff["rating_quota2"]
    if q3 + q2 <= QUOTA_SUM_MAX:
        return
    new_q2 = QUOTA_SUM_MAX - q3
    _switch_to_custom(cfg)
    cfg.set_custom_quota2(new_q2)
    if "rating_quota2" in requested:
        clamped[:] = [c for c in clamped if c["key"] != "rating_quota2"]
        clamped.append({"key": "rating_quota2", "requested": asked["rating_quota2"],
                        "value": new_q2})


def _sync_legacy_thresholds(cfg: Any) -> None:
    """
    旧主窗口选片读 min_sharpness / min_nima，跟当前生效的锐度 / 美学值保持一致
    （与设置中心选档位、拖阈值时的做法相同）。

    参数:
    cfg: AdvancedConfig 实例

    The legacy main window reads min_sharpness / min_nima; keep them equal to
    the thresholds in effect, as the Settings Center does.
    """
    eff = effective_rating(cfg)
    cfg.set_min_sharpness(eff["rating_sharpness"])
    cfg.set_min_nima(eff["rating_aesthetics"])


def apply_changes(cfg: Any, pairs: Sequence[Tuple[str, str]]) -> ApplyResult:
    """
    在内存里应用一组 `key=value` 修改（不写盘，由调用方 save）。

    先逐项校验，全部合法才开始改；改的过程中出错就把内存还原，保证全部生效或
    全部不生效。按请求顺序调用 setter（数值限制在 setter 里），再做联动：
    评星值改了就切自定义档、配额之和 ≤ 95、同步旧主窗口的 min_*。

    参数:
    cfg: AdvancedConfig 实例
    pairs (Sequence[Tuple[str, str]]): (字段名, 原始文字) 列表，按顺序应用

    返回:
    ApplyResult: changed / clamped / linked / values

    异常:
    SettingsError: 字段不在表里（unknown_key）或值不合法（bad_value）；此时什么都没改

    Apply `key=value` edits in memory (the caller saves). Everything is
    validated first; any failure while applying restores memory, so the batch
    is all-or-nothing. Setters run in request order (they clamp), then the
    linkage rules run.
    """
    parsed: List[Tuple[Field, Any]] = []
    for key, raw in pairs:
        f = FIELDS.get(key)
        if f is None:
            raise SettingsError(ERR_UNKNOWN_KEY, key, raw)
        parsed.append((f, _parse(f, raw)))

    before = current_values(cfg)
    snapshot = copy.deepcopy(cfg.config)
    requested = [f.key for f, _ in parsed]
    asked = {f.key: v for f, v in parsed}
    clamped: List[Dict[str, Any]] = []
    try:
        with cfg.hold_saves():
            for f, value in parsed:
                f.set(cfg, value)
                got = f.get(cfg)
                if f.type in ("int", "float") and not math.isclose(float(got), float(value),
                                                                   abs_tol=1e-9):
                    clamped = [c for c in clamped if c["key"] != f.key]
                    clamped.append({"key": f.key, "requested": value, "value": got})
            if any(k in _RATING_KEYS for k in requested):
                _apply_quota_sum(cfg, requested, clamped, asked)
                _sync_legacy_thresholds(cfg)
    except Exception:
        cfg.config = snapshot
        raise

    after = current_values(cfg)
    changed = {k: v for k, v in after.items() if before.get(k) != v}
    return ApplyResult(
        changed=changed,
        clamped=clamped,
        linked=[k for k in changed if k not in requested],
        values=after,
    )
