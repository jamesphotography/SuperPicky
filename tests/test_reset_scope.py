# -*- coding: utf-8 -*-
"""
重置前的层数检查：一天的照片按鸟种、星级分最多 2 层（连拍、导出文件夹不算）。更深要明确
确认；里面有两个以上日期文件夹的是选错了上级，一律拒绝。

Depth check before a reset: a day holds at most two levels, species and rating (burst and
export folders do not count). Deeper needs an explicit yes; a folder holding several day
folders is a parent picked by mistake and is always refused.
"""
from pathlib import Path
from types import SimpleNamespace

import pytest

import superpicky_cli
from core.reset_scope import inspect_reset_scope


def _photo(root: Path, rel: str) -> Path:
    path = root / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(b"x")
    return path


def _reset(root: Path, **kw: bool) -> int:
    return superpicky_cli.cmd_reset(SimpleNamespace(directory=str(root), yes=True, **kw))


@pytest.mark.parametrize("rel", [
    "a.NEF", "家燕/3星_优选/a.NEF", "3星_优选/家燕/burst_037/a.NEF", "3星_优选/家燕/burst_037/Export/a.jpg",
])
def test_an_ordinary_day_needs_no_extra_question(tmp_path: Path, rel: str) -> None:
    _photo(tmp_path, rel)
    scope = inspect_reset_scope(str(tmp_path))
    assert (scope["deep"], scope["days"]) == (False, [])


def test_deep_folder_is_reported(tmp_path: Path) -> None:
    _photo(tmp_path, "动物/1星_普通/其他鸟类/a.NEF")
    _photo(tmp_path, "3星_优选/b.NEF")
    (tmp_path / "x" / "y" / "z" / "empty").mkdir(parents=True)     # 没有照片的不算 / no photos, not counted
    scope = inspect_reset_scope(str(tmp_path))
    assert scope == {"depth": 3, "deep": True, "deepest": ["动物/1星_普通/其他鸟类"], "days": []}


@pytest.mark.parametrize("prefix", ["", "10/"])
def test_days_are_found_with_or_without_records(tmp_path: Path, prefix: str) -> None:
    _photo(tmp_path, f"{prefix}2026-12-30/3星_优选/a.NEF")
    _photo(tmp_path, f"{prefix}2026-12-31/b.NEF")
    _photo(tmp_path, f"{prefix}2026-12-31/.superpicky/report.db")
    assert inspect_reset_scope(str(tmp_path))["days"] == [f"{prefix}2026-12-30", f"{prefix}2026-12-31"]


def test_camera_folders_and_species_are_not_days(tmp_path: Path) -> None:
    for name in ("100NCZ_9", "101NCZ_9", "家燕", "2星_良好"):
        _photo(tmp_path, f"{name}/3星_优选/a.NEF")
    assert inspect_reset_scope(str(tmp_path))["days"] == []


def test_engine_refuses_a_deep_reset_until_confirmed(tmp_path: Path) -> None:
    photo = _photo(tmp_path, "3星_优选/家燕/更深/a.NEF")
    assert _reset(tmp_path) == 1
    assert photo.is_file()
    _reset(tmp_path, allow_deep=True)
    assert (tmp_path / "a.NEF").is_file()


def test_engine_never_resets_a_library(tmp_path: Path) -> None:
    photos = [_photo(tmp_path, f"2026-12-{d}/3星_优选/a{d}.NEF") for d in (30, 31)]
    photos.append(_photo(tmp_path, "3星_优选/b.NEF"))
    assert _reset(tmp_path, allow_deep=True) == 1
    assert all(p.is_file() for p in photos)
