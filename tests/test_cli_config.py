# -*- coding: utf-8 -*-
"""
命令行设置接口测试：全局 --lang 与 config get / set / restore-defaults。

Birdsville 的设置窗口按 `config get --jsonl` 的描述画「选片」等分类，用
`config set` 写回。规则（取值范围、档位联动、配额之和）只在引擎里，所以这里
重点测：描述与 setter 的范围一致、全部生效或全部不生效、联动、改完重读一致，
以及 stdout 只有 JSON 行。用临时配置，不碰用户真实设置。

Tests for the global --lang flag and the config get/set/restore-defaults
commands Birdsville's settings window is built on.
"""
import json
import os
import subprocess
import sys
from pathlib import Path
from typing import Any, Dict, List

import pytest

REPO_ROOT = Path(__file__).resolve().parent.parent
MAX_LINE_BYTES = 64 * 1024


# ---------------------------------------------------------------------------
# --lang 归一化 / --lang normalization
# ---------------------------------------------------------------------------

@pytest.mark.parametrize("raw,expected", [
    ("en", "en_US"), ("en-US", "en_US"), ("en_US", "en_US"), ("EN", "en_US"),
    ("zh-CN", "zh_CN"), ("zh_CN", "zh_CN"), ("zh-Hans", "zh_CN"), ("zh", "zh_CN"),
    ("zh-TW", "zh_TW"), ("zh_TW", "zh_TW"), ("zh-Hant", "zh_TW"),
])
def test_normalize_lang_accepts_birdsville_and_superpicky_forms(raw: str, expected: str) -> None:
    from tools.i18n import normalize_lang

    assert normalize_lang(raw) == expected


@pytest.mark.parametrize("raw", ["", "fr", "de-DE", "zh-HK-x"])
def test_normalize_lang_rejects_unknown(raw: str) -> None:
    from tools.i18n import normalize_lang

    assert normalize_lang(raw) is None


def test_split_global_lang_only_before_subcommand() -> None:
    from superpicky_cli import split_global_lang

    assert split_global_lang(["--lang", "en", "config", "get"]) == ("en", ["config", "get"])
    assert split_global_lang(["--lang=zh-TW", "version"]) == ("zh-TW", ["version"])
    # 子命令后面的 --lang 不是全局参数，原样留给子命令
    # A --lang after the subcommand is not the global flag.
    assert split_global_lang(["config", "get", "--lang", "en"]) == (None, ["config", "get", "--lang", "en"])
    assert split_global_lang(["version"]) == (None, ["version"])


# ---------------------------------------------------------------------------
# 描述表 / Schema
# ---------------------------------------------------------------------------

def _cfg():
    from advanced_config import get_advanced_config

    return get_advanced_config()


def _all_fields():
    from core.settings_schema import SECTIONS

    return [f for s in SECTIONS for f in s.fields]


def test_schema_keys_unique_and_types_known() -> None:
    from core.settings_schema import FIELD_TYPES

    keys = [f.key for f in _all_fields()]
    assert len(keys) == len(set(keys))
    for f in _all_fields():
        assert f.type in FIELD_TYPES, f.key


def test_no_duplicate_label_keys_within_section() -> None:
    from core.settings_schema import SECTIONS

    for sec in SECTIONS:
        seen: Dict[str, str] = {}
        for f in sec.fields:
            assert f.label_key not in seen, (
                f"duplicate label_key {f.label_key!r} in section {sec.id!r}: "
                f"{seen[f.label_key]!r} and {f.key!r}"
            )
            seen[f.label_key] = f.key


def test_schema_real_keys_exist_in_default_config() -> None:
    from advanced_config import AdvancedConfig

    for f in _all_fields():
        if f.config_key is not None:
            assert f.config_key in AdvancedConfig.DEFAULT_CONFIG, f.key


def test_schema_never_exposes_internal_state() -> None:
    from advanced_config import AdvancedConfig

    internal = set(AdvancedConfig.PRESERVE_ON_RESET) | {"external_apps", "close_action", "browser_sort"}
    for f in _all_fields():
        assert f.config_key not in internal, f.key


def test_numeric_ranges_match_setter_clamps() -> None:
    """
    表里的范围必须与 setter 的 clamp 一致（CLAUDE.md：setter 范围 = 界面范围）。
    The schema range must equal the setter clamp.
    """
    from core.settings_schema import apply_changes

    for f in _all_fields():
        if f.type not in ("int", "float"):
            continue
        cfg = _cfg()
        cfg.reset_to_default()
        below = f.min - (1 if f.type == "int" else 0.01)
        above = f.max + (1 if f.type == "int" else 0.01)
        res = apply_changes(cfg, [(f.key, str(below))])
        assert res.values[f.key] == pytest.approx(f.min), f.key
        res = apply_changes(cfg, [(f.key, str(above))])
        assert res.values[f.key] == pytest.approx(f.max), f.key


def test_enum_choices_all_accepted() -> None:
    from core.settings_schema import apply_changes

    for f in _all_fields():
        if f.type != "enum":
            continue
        for value, _label in f.choices:
            res = apply_changes(_cfg(), [(f.key, value)])
            assert res.values[f.key] == value, (f.key, value)


@pytest.mark.parametrize("lang", ["zh_CN", "zh_TW", "en_US"])
def test_describe_translates_every_label(lang: str) -> None:
    from core.settings_schema import describe
    from tools.i18n import get_i18n

    sections = describe(_cfg(), get_i18n(lang).t)
    assert sections, "no sections"
    for sec in sections:
        line = json.dumps({"event": "settings_section", **sec}, ensure_ascii=False)
        assert len(line.encode("utf-8")) < MAX_LINE_BYTES
        assert sec["title"] and "." not in sec["title"].split()[0][:1]
        for fld in sec["fields"]:
            # 缺翻译时 t() 原样返回键名，键名都带点 / A missing key comes back verbatim.
            assert fld["label"] and not fld["label"].startswith(("settings.", "advanced_settings.", "video_opts.")), (lang, fld["key"])
            for ch in fld.get("choices", []):
                assert ch["label"] and not ch["label"].startswith(("settings.", "advanced_settings.", "skill_level.", "video_opts.")), (lang, fld["key"])


def test_describe_pages_and_values() -> None:
    from core.settings_schema import describe
    from tools.i18n import get_i18n

    sections = describe(_cfg(), get_i18n("zh_CN").t)
    assert {s["page"] for s in sections} <= {"common", "advanced", "labs"}
    fields = {f["key"]: f for s in sections for f in s["fields"]}
    assert fields["skill_level"]["value"] == "intermediate"
    assert fields["rating_quota3"]["value"] == 30
    assert fields["rating_quota3"]["default"] == 30
    assert fields["burst_fps"]["enabled_when"] == {"key": "burst_check", "equals": True}


# ---------------------------------------------------------------------------
# config set 规则 / config set rules
# ---------------------------------------------------------------------------

def test_set_is_all_or_nothing_on_unknown_key(tmp_path: Path) -> None:
    from core.settings_schema import SettingsError, apply_changes

    cfg = _cfg()
    before = dict(cfg.config)
    with pytest.raises(SettingsError) as exc:
        apply_changes(cfg, [("flight_check", "true"), ("main_window_geometry", "{}")])
    assert exc.value.code == "unknown_key"
    assert exc.value.key == "main_window_geometry"
    assert cfg.config == before


@pytest.mark.parametrize("key,raw", [
    ("flight_check", "maybe"), ("burst_fps", "fast"), ("skill_level", "guru"),
    ("format_filter_groups", "[\"canon\", \"nokia\"]"), ("format_filter_groups", "canon"),
])
def test_set_rejects_bad_values_without_writing(key: str, raw: str) -> None:
    from core.settings_schema import SettingsError, apply_changes

    cfg = _cfg()
    before = dict(cfg.config)
    with pytest.raises(SettingsError) as exc:
        apply_changes(cfg, [("flight_check", "true"), (key, raw)])
    assert exc.value.code == "bad_value"
    assert cfg.config == before


def test_set_reports_clamped() -> None:
    from core.settings_schema import apply_changes

    res = apply_changes(_cfg(), [("burst_fps", "99")])
    assert res.changed["burst_fps"] == 20
    assert res.clamped == [{"key": "burst_fps", "requested": 99, "value": 20}]


def test_threshold_edit_switches_to_custom_and_keeps_other_values() -> None:
    """
    在「大师」档改 3★ 配额：档位变自定义，其余三个阈值保持大师档的值不跳。
    Editing one threshold under a preset switches to custom without moving the others.
    """
    from core.settings_schema import apply_changes

    cfg = _cfg()
    apply_changes(cfg, [("skill_level", "master")])
    res = apply_changes(cfg, [("rating_quota3", "25")])
    assert res.values["skill_level"] == "custom"
    assert res.values["rating_quota3"] == 25
    assert res.values["rating_quota2"] == 30
    assert res.values["rating_sharpness"] == 520
    assert res.values["rating_aesthetics"] == pytest.approx(5.5)
    assert "skill_level" in res.linked
    # 旧主窗口读 min_sharpness / min_nima，要跟着同步 / The legacy GUI reads min_*.
    assert cfg.min_sharpness == 520
    assert cfg.min_nima == pytest.approx(5.5)


def test_preset_moves_thresholds_and_reports_them() -> None:
    from core.settings_schema import apply_changes

    cfg = _cfg()
    res = apply_changes(cfg, [("skill_level", "beginner")])
    assert res.changed["rating_quota3"] == 40
    assert res.changed["rating_sharpness"] == 300
    assert set(res.linked) >= {"rating_quota3", "rating_sharpness", "rating_aesthetics"}
    assert cfg.min_sharpness == 300


def test_aesthetics_weight_is_independent_of_skill_level() -> None:
    """美学占比不属于档位：改它不切自定义档，换档位也不动它。"""
    from core.settings_schema import apply_changes

    cfg = _cfg()
    cfg.reset_to_default()
    assert cfg.v2_aesthetics_weight == 35
    res = apply_changes(cfg, [("v2_aesthetics_weight", "75")])
    assert res.changed == {"v2_aesthetics_weight": 75}
    assert cfg.skill_level == "intermediate"
    apply_changes(cfg, [("skill_level", "master")])
    assert cfg.v2_aesthetics_weight == 75


def test_aesthetics_weight_is_on_the_common_page_under_v2_only() -> None:
    """滑块在常用页「选片」里，只在 V2 评星时显示。"""
    from core.settings_schema import SECTIONS

    culling = next(s for s in SECTIONS if s.id == "culling")
    f = next(f for f in culling.fields if f.key == "v2_aesthetics_weight")
    assert (f.min, f.max, f.step, f.unit) == (0, 100, 5, "%")
    assert f.visible_when == {"key": "rating_algorithm", "equals": "v2"}


def test_quota_sum_capped_at_95() -> None:
    from core.settings_schema import apply_changes

    cfg = _cfg()
    apply_changes(cfg, [("rating_quota3", "40"), ("rating_quota2", "50")])
    # 只改 3★：压低 2★（联动）/ Only 3★ requested: lower 2★ (linked).
    res = apply_changes(cfg, [("rating_quota3", "50")])
    assert res.values["rating_quota3"] == 50
    assert res.values["rating_quota2"] == 45
    assert "rating_quota2" in res.linked
    # 两个都改且超了：压低 2★（修正）/ Both requested and over: clamp 2★.
    res = apply_changes(cfg, [("rating_quota3", "50"), ("rating_quota2", "60")])
    assert res.values["rating_quota2"] == 45
    assert {"key": "rating_quota2", "requested": 60, "value": 45} in res.clamped


def test_string_list_round_trip() -> None:
    from core.settings_schema import apply_changes

    res = apply_changes(_cfg(), [("format_filter_mode", "selected"),
                                 ("format_filter_groups", '["sony", "canon"]')])
    assert res.values["format_filter_groups"] == ["canon", "sony"]


# ---------------------------------------------------------------------------
# 端到端（子进程，临时 HOME）/ End to end (subprocess, temp HOME)
# ---------------------------------------------------------------------------

def _run_cli(home: Path, *argv: str) -> subprocess.CompletedProcess:
    env = dict(os.environ)
    env.update({"HOME": str(home), "USERPROFILE": str(home), "PYTHONIOENCODING": "utf-8",
                "PYTHONUTF8": "1"})
    return subprocess.run([sys.executable, str(REPO_ROOT / "engine_main.py"), "--cli", *argv],
                          cwd=str(REPO_ROOT), env=env, capture_output=True,
                          timeout=120, encoding="utf-8")


def _events(stdout: str) -> List[Dict[str, Any]]:
    lines = [ln for ln in stdout.splitlines() if ln.strip()]
    for ln in lines:
        assert len(ln.encode("utf-8")) < MAX_LINE_BYTES
    events = [json.loads(ln) for ln in lines]
    assert sum(1 for e in events if e["event"] == "done") == 1
    assert events[-1]["event"] == "done"
    return events


def _config_file(home: Path) -> Path:
    from config import get_app_config_dir

    rel = get_app_config_dir().relative_to(Path.home())
    return home / rel / "advanced_config.json"


@pytest.fixture
def home(tmp_path: Path) -> Path:
    h = tmp_path / "home"
    h.mkdir()
    return h


def test_cli_config_get_lang(home: Path) -> None:
    en = _run_cli(home, "--lang", "en", "config", "get", "--jsonl")
    zh = _run_cli(home, "--lang", "zh-CN", "config", "get", "--jsonl")
    assert en.returncode == 0, en.stderr
    assert zh.returncode == 0, zh.stderr
    en_ev, zh_ev = _events(en.stdout), _events(zh.stdout)
    assert en_ev[-1]["status"] == "ok"
    en_sec = [e for e in en_ev if e["event"] == "settings_section"]
    zh_sec = [e for e in zh_ev if e["event"] == "settings_section"]
    assert en_sec and len(en_sec) == len(zh_sec)
    assert en_sec[0]["title"] != zh_sec[0]["title"]
    assert en_ev[-1]["summary"]["sections"] == len(en_sec)
    # --lang 不写入设置 / --lang is not saved.
    cfg_file = _config_file(home)
    if cfg_file.exists():
        assert json.loads(cfg_file.read_text(encoding="utf-8")).get("language") is None


def test_cli_bad_lang_fails_with_done(home: Path) -> None:
    proc = _run_cli(home, "--lang", "fr", "config", "get", "--jsonl")
    assert proc.returncode == 1
    ev = _events(proc.stdout)
    assert ev[0]["event"] == "error" and ev[0]["code"] == "bad_lang"
    assert ev[-1]["status"] == "failed"


def test_cli_config_set_persists_and_reports(home: Path) -> None:
    proc = _run_cli(home, "--lang", "zh-CN", "config", "set", "--jsonl",
                    "rating_quota3=25", "flight_check=true")
    assert proc.returncode == 0, proc.stderr
    ev = _events(proc.stdout)
    changed = [e for e in ev if e["event"] == "settings_changed"][0]
    assert changed["changed"]["rating_quota3"] == 25
    assert changed["changed"]["flight_check"] is True
    assert changed["changed"]["skill_level"] == "custom"
    assert "skill_level" in changed["linked"]
    saved = json.loads(_config_file(home).read_text(encoding="utf-8"))
    assert saved["custom_quota3"] == 25 and saved["flight_check"] is True
    assert saved["skill_level"] == "custom"

    again = _events(_run_cli(home, "config", "get", "--jsonl").stdout)
    fields = {f["key"]: f for e in again if e["event"] == "settings_section" for f in e["fields"]}
    assert fields["rating_quota3"]["value"] == 25


def test_cli_config_set_unknown_key_writes_nothing(home: Path) -> None:
    proc = _run_cli(home, "config", "set", "--jsonl", "flight_check=true", "is_first_run=false")
    assert proc.returncode == 1
    ev = _events(proc.stdout)
    err = [e for e in ev if e["event"] == "error"][0]
    assert err["code"] == "unknown_key" and "Config" in err["message"]
    assert ev[-1]["status"] == "failed"
    cfg_file = _config_file(home)
    if cfg_file.exists():
        assert json.loads(cfg_file.read_text(encoding="utf-8")).get("flight_check") is False


def test_cli_restore_defaults_backs_up_and_resends(home: Path) -> None:
    assert _run_cli(home, "config", "set", "--jsonl", "flight_check=true").returncode == 0
    proc = _run_cli(home, "config", "restore-defaults", "--jsonl")
    assert proc.returncode == 0, proc.stderr
    ev = _events(proc.stdout)
    result = [e for e in ev if e["event"] == "result"][0]
    assert result["ok"] is True and result["backup"] and os.path.isfile(result["backup"])
    fields = {f["key"]: f for e in ev if e["event"] == "settings_section" for f in e["fields"]}
    assert fields["flight_check"]["value"] is False


def test_cli_version_lists_new_capabilities(home: Path) -> None:
    proc = _run_cli(home, "version", "--json")
    caps = json.loads(proc.stdout)["capabilities"]
    assert {"lang", "config"} <= set(caps)


# ---------------------------------------------------------------------------
# 识鸟国家 / 省州字段与 regions 命令 / Bird ID location field and regions
# ---------------------------------------------------------------------------

def _location(cfg) -> Dict[str, Any]:
    from core.settings_schema import current_values

    return current_values(cfg)["birdid_location"]


def test_location_default_is_auto_and_global_reads_as_auto() -> None:
    cfg = _cfg()
    assert _location(cfg) == {"country": None, "region": None}
    # 旧界面的「全球模式」在过滤里与「自动」完全一样 / GLOBAL filters exactly like auto.
    cfg.set_birdid_region(use_geo_filter=True, country_code="GLOBAL", selected_country="全球模式",
                          region_code=None, selected_region="")
    assert _location(cfg) == {"country": None, "region": None}


def test_set_location_writes_codes_and_names() -> None:
    from core.settings_schema import apply_changes

    cfg = _cfg()
    res = apply_changes(cfg, [("birdid_location", '{"country":"ca","region":"ca-on"}')])
    assert res.values["birdid_location"] == {"country": "CA", "region": "CA-ON"}
    assert cfg.birdid_country_code == "CA" and cfg.birdid_region_code == "CA-ON"
    # 旧界面显示用的名字也照写（按当前语言）/ Legacy display names are written too.
    assert cfg.config["birdid_selected_country"] == "加拿大"
    assert cfg.config["birdid_selected_region"] == "安大略省"
    assert cfg.birdid_use_geo_filter is True

    res = apply_changes(cfg, [("birdid_location", '{"country":"AU","region":null}')])
    assert res.values["birdid_location"] == {"country": "AU", "region": None}
    res = apply_changes(cfg, [("birdid_location", "null")])
    assert res.values["birdid_location"] == {"country": None, "region": None}
    assert cfg.birdid_country_code is None


@pytest.mark.parametrize("raw", [
    '{"country":"QQ"}', '{"country":"CA","region":"AU-NSW"}', '{"region":"CA-ON"}',
    '{"country":"GLOBAL"}', '"CA"', "{bad json", '{"country":"CA","region":"CA-ZZ"}',
])
def test_set_location_rejects_bad_values(raw: str) -> None:
    from core.settings_schema import SettingsError, apply_changes

    cfg = _cfg()
    with pytest.raises(SettingsError) as exc:
        apply_changes(cfg, [("birdid_location", raw)])
    assert exc.value.code == "bad_value"
    assert cfg.birdid_country_code is None


def test_cli_regions_lists_countries_and_subregions(home: Path) -> None:
    proc = _run_cli(home, "--lang", "en", "regions", "--jsonl")
    assert proc.returncode == 0, proc.stderr
    ev = _events(proc.stdout)
    res = [e for e in ev if e["event"] == "result"][0]
    by_code = {c["code"]: c for c in res["countries"]}
    assert by_code["CA"]["name"] == "Canada" and by_code["CA"]["has_regions"] is True
    assert by_code["FR"]["has_regions"] is False
    assert res["auto_label"] and res["shortlist"]
    assert set(res["shortlist"]) <= set(by_code)

    proc = _run_cli(home, "--lang", "zh-CN", "regions", "ca", "--jsonl")
    assert proc.returncode == 0, proc.stderr
    res = [e for e in _events(proc.stdout) if e["event"] == "result"][0]
    assert res["country"] == "CA" and res["name"] == "加拿大"
    regions = {r["code"]: r["name"] for r in res["regions"]}
    assert len(regions) == 13 and regions["CA-ON"] == "安大略省"
    assert res["entire_label"]


def test_cli_regions_system_country_goes_first(home: Path) -> None:
    """--system-country 把本机所在国排到常用国家最前；非法值忽略。
    --system-country puts the OS country first in the shortlist; junk is ignored."""
    proc = _run_cli(home, "regions", "--system-country", "nz", "--jsonl")
    assert proc.returncode == 0, proc.stderr
    res = [e for e in _events(proc.stdout) if e["event"] == "result"][0]
    assert res["shortlist"][0] == "NZ"
    proc = _run_cli(home, "regions", "--system-country", "x1", "--jsonl")
    assert proc.returncode == 0, proc.stderr
    res = [e for e in _events(proc.stdout) if e["event"] == "result"][0]
    assert res["shortlist"][0] != "X1"


def test_cli_regions_unknown_country(home: Path) -> None:
    proc = _run_cli(home, "regions", "QQ", "--jsonl")
    assert proc.returncode == 1
    ev = _events(proc.stdout)
    assert [e for e in ev if e["event"] == "error"][0]["code"] == "unknown_country"
    assert ev[-1]["status"] == "failed"


def test_cli_version_lists_regions(home: Path) -> None:
    caps = json.loads(_run_cli(home, "version", "--json").stdout)["capabilities"]
    assert "regions" in caps
