# -*- coding: utf-8 -*-
"""
加拿大省级识鸟名录（#178）回归测试 / Canadian province-level lists (#178).

#178：Al 在渥太华拍的黑顶山雀被认成灰头山雀。灰头山雀在加拿大只见于育空，但以前加拿大
只有国家级名录，全国名录里有它，所以没被排除。现在地区库带加拿大 13 个省级区域
（10 省 + 3 地区），GPS 落在安大略时只用安大略名录。

#178: a Black-capped Chickadee shot in Ottawa came back as Grey-headed Chickadee, a
species found in Canada only in the Yukon. Canada used to have only a national list,
which includes it. The region DB now carries Canada's 13 provinces and territories,
so a GPS fix in Ontario uses the Ontario list.
"""
import os

import pytest

from birdid.geo_filter import RegionFilter
from birdid.region_locator import LocateResult, RegionLocator

DB = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
                  "birdid", "data", "ebird_regions.db")

pytestmark = pytest.mark.skipif(not os.path.exists(DB), reason="ebird_regions.db not built")

# 模型类别编号（bird_reference.sqlite 的 model_class_id）/ Model class ids.
GREY_HEADED_CHICKADEE = 7038   # Poecile cinctus
BLACK_CAPPED_CHICKADEE = 7035  # Poecile atricapillus

CA_PROVINCES = {
    "CA-AB", "CA-BC", "CA-MB", "CA-NB", "CA-NL", "CA-NS", "CA-ON",
    "CA-PE", "CA-QC", "CA-SK", "CA-NT", "CA-NU", "CA-YT",
}


@pytest.fixture(scope="module")
def locator() -> RegionLocator:
    """真实库定位器 / Locator over the real database."""
    return RegionLocator(DB)


def test_all_thirteen_provinces_present() -> None:
    """13 个省级区域都在库里，且都有中文名与物种 / All 13 present with names and species."""
    with RegionFilter(DB) as geo:
        for code in CA_PROVINCES:
            assert geo.has_region(code), code
            assert geo.parent_of(code) == "CA", code
            assert geo.species_for(code), code
            assert geo.display_name(code, english=False) != code, code


@pytest.mark.parametrize(
    "name,lat,lon,expected",
    [
        ("渥太华", 45.4215, -75.6972, "CA-ON"),
        ("蒙特利尔", 45.5019, -73.5674, "CA-QC"),
        ("温哥华", 49.2827, -123.1207, "CA-BC"),
        ("怀特霍斯", 60.7212, -135.0568, "CA-YT"),
        ("哈利法克斯", 44.6488, -63.5752, "CA-NS"),
        ("伊卡卢伊特", 63.7467, -68.517, "CA-NU"),
        ("卡尔加里", 51.0447, -114.0719, "CA-AB"),
    ],
)
def test_locate_canadian_cities(locator: RegionLocator, name: str, lat: float, lon: float,
                                expected: str) -> None:
    """加拿大城市定位到省 / Canadian cities resolve to their province."""
    assert locator.locate(lat, lon) == LocateResult("CA", expected), name


def test_ottawa_list_excludes_grey_headed_chickadee() -> None:
    """#178 原案：安大略名录不含灰头山雀、含黑顶山雀；全国名录两者都有 /
    The #178 case: Ontario's list drops Grey-headed but keeps Black-capped Chickadee."""
    with RegionFilter(DB) as geo:
        on = geo.species_for("CA-ON")
        ca = geo.species_for("CA")
        assert BLACK_CAPPED_CHICKADEE in on
        assert GREY_HEADED_CHICKADEE not in on
        assert GREY_HEADED_CHICKADEE in ca
        assert GREY_HEADED_CHICKADEE in geo.species_for("CA-YT")


def test_gps_in_ontario_uses_province_tier_first() -> None:
    """GPS 在安大略时第一层就是安大略名录 / With a GPS fix in Ontario the first tier is CA-ON."""
    with RegionFilter(DB) as geo:
        first = next(iter(geo.iter_candidates("CA", "CA-ON", None, None)))
        candidates, _tier, region = first
        assert region == "CA-ON"
        assert GREY_HEADED_CHICKADEE not in candidates
