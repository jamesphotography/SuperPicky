# -*- coding: utf-8 -*-
"""
手动对焦照片不能被判为脱焦（issue #180）。

ExifTool 以 -n 读取，FocusMode 返回的是数字而不是 "Manual" 这类文字；
没有对焦点时，Panasonic 返回 4194303.999，OM System 返回全 0。
这些取值以前被当成真实对焦点，落在画面角落或画面外，照片因此得到 WORST 和红标。

Manual focus shots must not be judged as missed focus (issue #180). With -n,
FocusMode is a number, and "no focus point" is 4194303.999 (Panasonic) or all
zeros (OM System); both used to be taken for a real point outside the bird.
"""

from pathlib import Path

import pytest

from core.focus_point_detector import (
    FocusPointDetector,
    is_manual_focus_mode,
    weights_without_focus_point,
)

SAMPLES = Path(__file__).resolve().parent.parent / "app" / "samples" / "raw-pixls"


@pytest.mark.parametrize("make, mode", [
    ("Panasonic", 2),
    ("Canon", 3),
    ("Canon", 6),
    ("FUJIFILM", 1),
    ("SONY", 0),
    ("OM Digital Solutions", "10 16"),
    ("OLYMPUS CORPORATION", "10 16"),
    ("OLYMPUS IMAGING CORP.", 10),
    ("NIKON CORPORATION", "MANUAL"),
    ("Panasonic", "Manual"),
    ("OM Digital Solutions", "MF; MF"),
])
def test_manual_focus_is_recognised(make, mode):
    assert is_manual_focus_mode(make, mode)


@pytest.mark.parametrize("make, mode", [
    ("Panasonic", 1),
    ("Canon", 0),
    ("Canon", 1),
    ("Canon", 256),
    ("FUJIFILM", 0),
    ("SONY", 1),        # 老机型的 AF-S / AF-S on older bodies
    ("SONY", 2),
    ("SONY", 6),        # DMF：先自动对焦再手动微调 / autofocus, then a manual touch-up
    ("OM Digital Solutions", "0 1"),
    ("OM Digital Solutions", "0 17"),   # S-AF+MF
    ("OLYMPUS CORPORATION", "0 65"),
    ("NIKON CORPORATION", "AF-C"),
    ("Panasonic", None),
    ("", 2),
])
def test_autofocus_is_not_manual(make, mode):
    assert not is_manual_focus_mode(make, mode)


def _detector(monkeypatch, exif):
    """用固定的 EXIF 构造检测器 / A detector whose EXIF read returns `exif`."""
    det = FocusPointDetector()
    monkeypatch.setattr(
        det, "read_exif", lambda path, tags: {t: exif[t] for t in tags if t in exif}
    )
    return det


# 每个品牌都带上看似有效的对焦点：手动对焦时它没有意义。
# Every brand carries a plausible point, which means nothing under manual focus.
BRAND_EXIF = {
    "panasonic": ({"Make": "Panasonic", "AFPointPosition": "0.5 0.5"}, 2, 1),
    "canon": ({"Make": "Canon", "AFImageWidth": 6000, "AFImageHeight": 4000,
               "AFAreaXPositions": "100", "AFAreaYPositions": "100", "AFPointsInFocus": "1"}, 3, 1),
    "fujifilm": ({"Make": "FUJIFILM", "FocusPixel": "2000 1000",
                  "ExifImageWidth": 4416, "ExifImageHeight": 2944}, 1, 0),
    "sony": ({"Make": "SONY", "FocusLocation": "8640 5760 4320 2880"}, 0, 3),
    "olympus": ({"Make": "OM Digital Solutions", "AFPointSelected": "0.5 0.5 0.5 0.5"}, "10 16", "0 1"),
}


@pytest.mark.parametrize("brand", sorted(BRAND_EXIF))
def test_manual_focus_gives_no_point_and_no_penalty(monkeypatch, brand):
    exif, manual, auto = BRAND_EXIF[brand]
    det = _detector(monkeypatch, {**exif, "FocusMode": manual})
    assert det.detect("x.raw") is None
    assert weights_without_focus_point(det, "x.raw") == (1.0, 1.0)

    det = _detector(monkeypatch, {**exif, "FocusMode": auto})
    assert det.detect("x.raw") is not None


@pytest.mark.parametrize("position", [
    "4194303.999 4194303.999",
    "4194303.99902344 4194303.99902344",
    "4.194e+06 4.194e+06",
    "16777216 16777216",
])
def test_panasonic_empty_position_is_not_a_point(monkeypatch, position):
    det = _detector(monkeypatch, {"Make": "Panasonic", "FocusMode": 1, "AFPointPosition": position})
    assert det.detect("x.rw2") is None


def test_om_empty_focus_area_is_not_the_top_left_corner(monkeypatch):
    exif = {"Make": "OM Digital Solutions", "FocusMode": "0 1",
            "AFPointSelected": "undef undef undef undef",
            "AFFrameSize": "640 480", "AFFocusArea": "0 0 0 0"}
    assert _detector(monkeypatch, exif).detect("x.orf") is None
    exif["AFFocusArea"] = "300 220 40 40"
    point = _detector(monkeypatch, exif).detect("x.orf")
    assert (point.x, point.y) == (0.5, 0.5)
    exif["AFPointSelected"] = "0 0 0 0"
    point = _detector(monkeypatch, exif).detect("x.orf")
    assert (point.x, point.y) == (0.5, 0.5)


def test_autofocus_without_a_point_keeps_the_mild_penalty(monkeypatch):
    det = _detector(monkeypatch, {"Make": "Panasonic", "FocusMode": 1})
    assert weights_without_focus_point(det, "x.rw2") == (0.7, 0.9)
    monkeypatch.setattr(det, "read_exif", lambda path, tags: None)
    assert weights_without_focus_point(det, "x.rw2") == (0.7, 0.9)


@pytest.mark.parametrize("name", [
    "om-1-ii/20mp-12bit.orf", "om-1-ii/50mp-14bit-handheld.orf", "om-3/P5048182.ORF",
])
def test_real_om_manual_focus_samples(name):
    path = SAMPLES / name
    if not path.is_file():
        pytest.skip("样张不在本机 / samples are not on this machine")
    det = FocusPointDetector()
    assert det.detect(str(path)) is None
    assert weights_without_focus_point(det, str(path)) == (1.0, 1.0)
