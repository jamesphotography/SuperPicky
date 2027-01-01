#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
连拍组不在 burst_xxx 目录里时改鸟种的回归测试。

背景：_change_bird_species_burst 假定连拍组一定在 burst_xxx 子目录里，父目录名
不以 burst_ 开头就直接返回 False，且不记失败。组织方式为「留在原处」（flat，
Birdsville 默认）或关掉「连拍组放进子目录」时，被选中的那张（组的 leader，常是
封面）鸟种从未改动，引擎却报 ok；同组其余照片由 change_species 的同组同步改掉，
于是每组剩一张旧鸟种，之后单独改这一张也一样失败。

Regression tests for changing the species of a burst whose photos are not in a
burst_xxx folder (flat layout, or burst subfolders off). The selected photo (the
group leader) was never retagged while the run reported success; the rest of the
group was synced, so one photo per burst kept the old species for good.
"""
import os
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from core.photo_edits import change_species, find_photos


@pytest.fixture(autouse=True)
def _pin_chinese_locale():
    """
    钉住中文界面：断言里写死了中文目录名。
    Pin zh_CN: assertions hard-code Chinese folder names.
    """
    from tools.i18n import get_i18n
    i18n = get_i18n()
    original = i18n.current_lang
    if original != "zh_CN":
        i18n.switch_language("zh_CN")
    yield
    if i18n.current_lang != original:
        i18n.switch_language(original)


def _touch(path: str) -> str:
    """建空文件（连同父目录）/ Create an empty file with its parents."""
    os.makedirs(os.path.dirname(path), exist_ok=True)
    open(path, "w").close()
    return path


def _make_burst(root: str, folder_rel: str, count: int = 4, burst_id: int = 12):
    """
    在 root/folder_rel 下直接放一组连拍 JPG（不建 burst_ 目录），写入真实 ReportDB。

    参数 / Parameters:
        root (str): 批处理根目录 / Batch root.
        folder_rel (str): 照片所在目录（相对路径，"" 为根目录）/ Photo folder.
        count (int): 张数 / Number of frames.
        burst_id (int): 连拍组 ID / Burst group id.

    返回 / Returns:
        tuple: (ReportDB, [文件名]) / (ReportDB, [filenames]).
    """
    from tools.report_db import ReportDB
    db = ReportDB(root)
    names = []
    for i in range(count):
        name = f"DSC_{9919 + i}"
        rel = os.path.join(folder_rel, name + ".JPG") if folder_rel else name + ".JPG"
        _touch(os.path.join(root, rel))
        db.insert_photo({
            "filename": name, "current_path": rel, "original_path": name + ".JPG",
            "bird_species_cn": "黄雀", "bird_species_en": "Eurasian Siskin",
            "rating": 2, "burst_id": burst_id, "burst_position": i + 1,
        })
        names.append(name)
    return db, names


def _species(db, name: str) -> tuple:
    """读回一张照片的鸟种 / Read a photo's species back."""
    row = db.get_photo(name)
    return row["bird_species_cn"], row["bird_species_en"]


def _retag(root: str, db, names: list, layout: str) -> dict:
    """
    走 set-species 的真实入口把 names 改成松金翅雀。
    Retag names to Pine Siskin through the real set-species entry point.
    """
    photos, missing = find_photos(db, root, names)
    assert not missing
    return change_species(root, photos, "松金翅雀", "Pine Siskin", "Spinus pinus",
                          db, layout, "zh_CN", False, record_corrections=False)


def test_flat_burst_selected_photo_is_retagged(tmp_path):
    """
    留在原处：选中组里一张改鸟种，整组包括被选中的那张都改到。
    Flat layout: retagging one selected frame retags the whole group, itself included.
    """
    root = str(tmp_path)
    db, names = _make_burst(root, "")
    try:
        result = _retag(root, db, [names[-1]], "flat")
        assert result["failed"] == []
        for name in names:
            assert _species(db, name) == ("松金翅雀", "Pine Siskin"), name
    finally:
        db.close()


def test_flat_burst_photo_can_be_retagged_again_alone(tmp_path):
    """
    之后单独再改这一张也能改到（过去永远停在旧鸟种）。
    Retagging that frame alone later works too (it used to stay stuck).
    """
    root = str(tmp_path)
    db, names = _make_burst(root, "")
    try:
        _retag(root, db, [names[1]], "flat")
        photos, _ = find_photos(db, root, [names[0]])
        change_species(root, photos, "暗背金翅雀", "Lesser Goldfinch", "Spinus psaltria",
                       db, "flat", "zh_CN", False, record_corrections=False)
        assert _species(db, names[0]) == ("暗背金翅雀", "Lesser Goldfinch")
    finally:
        db.close()


def test_burst_without_burst_folder_moves_with_species_first(tmp_path):
    """
    按鸟种分目录但连拍不进子目录：选中的那张改鸟种并搬到新鸟种目录，不留在旧目录。
    species-first without burst folders: the selected frame is retagged and moved.
    """
    root = str(tmp_path)
    db, names = _make_burst(root, os.path.join("黄雀", "2星_良好"))
    try:
        result = _retag(root, db, [names[1]], "species-first")
        assert result["failed"] == []
        assert _species(db, names[1]) == ("松金翅雀", "Pine Siskin")
        cur = db.get_photo(names[1])["current_path"]
        assert os.path.normpath(cur).split(os.sep)[0] == "松金翅雀"
        assert os.path.exists(os.path.join(root, cur))
    finally:
        db.close()
