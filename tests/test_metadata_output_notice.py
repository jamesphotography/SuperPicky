# -*- coding: utf-8 -*-
"""
星级没有写进照片时，日志要说清楚，不能说「已写入元数据」。
When stars are not written into photos the log says so, and never claims they were.
"""
from __future__ import annotations

from types import SimpleNamespace

import pytest

from core.metadata_fields import metadata_output_state
from core.stats_formatter import format_processing_summary
from tools.i18n import get_i18n


@pytest.mark.parametrize("mode,rating,expected", [
    ("embedded", True, "written"), ("sidecar", True, "written"),
    ("sidecar", False, "no_rating"), ("none", True, "none"), ("none", False, "none"),
])
def test_state(mode: str, rating: bool, expected: str) -> None:
    cfg = SimpleNamespace(get_metadata_write_mode=lambda: mode,
                          metadata_field_enabled=lambda f: rating if f == "rating" else True)
    assert metadata_output_state(cfg) == expected


@pytest.mark.parametrize("state,key", [
    ("written", "cli.summary_exif_done"), ("no_rating", "cli.summary_exif_no_rating"),
    ("none", "cli.summary_exif_none"),
])
def test_summary_tells_what_was_written(state: str, key: str) -> None:
    lines = format_processing_summary({}, metadata_state=state)
    text = get_i18n().t(key)
    assert text != key and lines[-1] == text


@pytest.mark.parametrize("state,key", [
    ("written", None), ("no_rating", "logs.metadata_no_rating"), ("none", "logs.metadata_not_written"),
])
def test_log_warns_before_culling(state: str, key: str | None) -> None:
    from core.photo_processor import PhotoProcessor
    said: list[tuple] = []
    fake = SimpleNamespace(i18n=SimpleNamespace(t=lambda k, **_kw: k), _log=lambda *a: said.append(a))
    PhotoProcessor._log_metadata_output(fake, state)
    assert said == ([] if key is None else [(key, "warning")])


@pytest.mark.parametrize("lang", ["zh_CN", "zh_TW", "en_US"])
def test_notices_exist_in_every_language(lang: str) -> None:
    import json
    from pathlib import Path
    root = Path(__file__).resolve().parent.parent
    texts = json.loads((root / "locales" / f"{lang}.json").read_text(encoding="utf-8"))
    assert texts["cli"]["summary_exif_no_rating"] and texts["cli"]["summary_exif_none"]
    assert texts["logs"]["metadata_no_rating"] and texts["logs"]["metadata_not_written"]
    assert "{count}" in texts["logs"]["xmp_kept"]
