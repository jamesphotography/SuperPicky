# -*- coding: utf-8 -*-
"""
重置上级文件夹时，不能把里面各个日期文件夹当成鸟种文件夹摊平。

日期文件夹自带选片记录时早就不动；用 Lightroom 移动过的没有记录，只剩星级子文件夹，
和「先鸟种后星级」的鸟种文件夹长得一样。鸟名里没有数字，名字带数字的就不是鸟种。

Resetting a parent folder must not flatten its day folders. Those with a cull record were
already safe; those moved in Lightroom have none and look like species folders. Species names
hold no digits, so a name with one is not a species folder.
"""
from pathlib import Path

import pytest

from tools.find_bird_util import _build_superpicky_folder_set, force_flatten_directory


@pytest.mark.parametrize("day", ["2026-12-31", "2026-10-22晚", "20260712-0719 3", "31"])
def test_day_folders_without_record_stay(tmp_path: Path, day: str) -> None:
    photo = tmp_path / day / "3星_优选" / "a.NEF"
    photo.parent.mkdir(parents=True)
    photo.write_bytes(b"x")
    assert force_flatten_directory(str(tmp_path), log_callback=lambda _m: None)["moved"] == 0
    assert photo.is_file()


def test_renamed_species_folder_is_still_recognised(tmp_path: Path) -> None:
    photo = tmp_path / "某种旧鸟名" / "3星_优选" / "a.NEF"
    photo.parent.mkdir(parents=True)
    photo.write_bytes(b"x")
    assert force_flatten_directory(str(tmp_path), log_callback=lambda _m: None)["moved"] == 1


def test_no_species_name_has_a_digit() -> None:
    ratings = ("0", "1", "2", "3", "4", "5")
    assert [n for n in _build_superpicky_folder_set()
            if any(c.isdigit() for c in n) and not n.startswith(ratings)] == []
