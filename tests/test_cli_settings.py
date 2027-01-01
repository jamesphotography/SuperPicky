# -*- coding: utf-8 -*-
"""
命令行选片设置解析测试（tools/cli_settings.resolve_processing_settings）。

规则：命令行显式参数 > 设置（advanced_config）> 写死的默认值。Birdsville 选片时只传
`-i` 等少数参数，其余必须跟随设置；否则用户在设置里选的识鸟国家 / 省州 / 数据源
对 Birdsville 的选片不起作用。

Tests for the CLI processing-settings resolver: explicit argument > saved
settings > hard-coded default.
"""
from types import SimpleNamespace


def _args(**kw):
    """只带指定参数的命名空间，其余视为未指定 / A namespace with only the given args."""
    return SimpleNamespace(**kw)


def test_birdid_location_follows_settings_when_not_given() -> None:
    from advanced_config import get_advanced_config
    from tools.cli_settings import resolve_processing_settings

    cfg = get_advanced_config()
    cfg.set_birdid_region(use_geo_filter=False, country_code="CA", selected_country="加拿大",
                          region_code="CA-ON", selected_region="安大略")
    s = resolve_processing_settings(_args(), cfg)
    assert s.birdid_use_geo_filter is False
    assert s.birdid_country_code == "CA"
    assert s.birdid_region_code == "CA-ON"


def test_explicit_birdid_args_win_over_settings() -> None:
    from advanced_config import get_advanced_config
    from tools.cli_settings import resolve_processing_settings

    cfg = get_advanced_config()
    cfg.set_birdid_region(use_geo_filter=False, country_code="CA", selected_country="加拿大",
                          region_code="CA-ON", selected_region="安大略")
    s = resolve_processing_settings(
        _args(ebird=True, birdid_country="AU", birdid_region="AU-NSW"), cfg)
    assert s.birdid_use_geo_filter is True
    assert s.birdid_country_code == "AU"
    assert s.birdid_region_code == "AU-NSW"


def test_auto_gps_setting_stays_empty() -> None:
    """设置里是「自动（GPS）」时国家为空串，与主窗口一致 / Auto (GPS) gives empty codes."""
    from advanced_config import get_advanced_config
    from tools.cli_settings import resolve_processing_settings

    s = resolve_processing_settings(_args(), get_advanced_config())
    assert s.birdid_use_geo_filter is True
    assert s.birdid_country_code == ""
    assert s.birdid_region_code == ""
