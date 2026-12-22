# -*- coding: utf-8 -*-
"""report.db 可能是别人给的：改星级 / 改鸟种绝不搬、也不写照片文件夹以外的文件。

report.db may come from someone else: rating and species edits must never move or
write a file outside the photo folder.
"""
import os
from pathlib import Path
from typing import Any, List, Tuple

import pytest

from core.photo_edits import change_species, find_photos, mark_no_bird, set_rating
from core.rating_mover import move_photo_on_metadata_change
from tools.report_db import ReportDB


class _Writer:
    """记下写过哪些文件。/ Records which files were written."""

    def __init__(self) -> None:
        self.paths: List[str] = []

    def set_rating_and_pick(self, path: str, *_a: Any, **_k: Any) -> bool:
        self.paths.append(path)
        return True

    def update_species_metadata(self, path: str, *_a: Any, **_k: Any) -> bool:
        self.paths.append(path)
        return True

    def clear_species_metadata(self, path: str, **_k: Any) -> bool:
        self.paths.append(path)
        return True


@pytest.fixture(autouse=True)
def _chinese(monkeypatch: pytest.MonkeyPatch) -> None:
    from tools.i18n import get_i18n
    i18n = get_i18n()
    before = i18n.current_lang
    i18n.switch_language("zh_CN")
    yield
    i18n.switch_language(before)


def _setup(tmp_path: Path, stored: str, **fields: Any) -> Tuple[Path, ReportDB]:
    """照片文件夹 + 一条指向 stored 的记录。/ A photo folder with one record at `stored`."""
    root = tmp_path / "照片"
    root.mkdir(exist_ok=True)
    db = ReportDB(str(root))
    db.insert_photo({"filename": "A", "rating": 3, "has_bird": 1, "current_path": stored,
                     "bird_species_cn": "白鹭", "bird_species_en": "Little Egret", **fields})
    return root, db


def _tr(key: str, **_k: Any) -> str:
    return key


def _outside(tmp_path: Path, kind: str) -> Tuple[Path, str]:
    """照片文件夹外的一张照片，以及三种指向它的写法。/ A photo outside, and ways to point at it."""
    victim = tmp_path / "别处" / "3星_优选" / "白鹭" / "A.NEF"
    victim.parent.mkdir(parents=True)
    victim.write_bytes(b"raw")
    victim.with_suffix(".xmp").write_bytes(b"xmp")
    if kind == "absolute":
        return victim, str(victim)
    if kind == "dotdot":
        return victim, os.path.join("..", "别处", "3星_优选", "白鹭", "A.NEF")
    (tmp_path / "照片").mkdir()
    try:
        os.symlink(tmp_path / "别处", tmp_path / "照片" / "链接", target_is_directory=True)
    except OSError:
        pytest.skip("no permission to create symlinks")
    return victim, os.path.join("链接", "3星_优选", "白鹭", "A.NEF")


KINDS = pytest.mark.parametrize("kind", ["absolute", "dotdot", "symlink"])


def _untouched(victim: Path, writer: _Writer, db: ReportDB, stored: str) -> None:
    assert victim.read_bytes() == b"raw"
    assert victim.with_suffix(".xmp").exists()
    assert writer.paths == []
    row = db.get_photo("A")
    assert row["rating"] == 3 and row["bird_species_cn"] == "白鹭" and row["current_path"] == stored


@KINDS
def test_rating_leaves_outside_photo_alone(tmp_path: Path, kind: str) -> None:
    victim, stored = _outside(tmp_path, kind)
    root, db = _setup(tmp_path, stored)
    writer = _Writer()
    photo = find_photos(db, str(root), ["A"])[0][0]
    out = set_rating(str(root), photo, 5, db, _tr, "zh_CN", "species-first", writer=writer)
    assert out["error"] == "outside_folder" and not out["changed"] and not out["moved"]
    _untouched(victim, writer, db, stored)


@KINDS
def test_species_leaves_outside_photo_alone(tmp_path: Path, kind: str) -> None:
    victim, stored = _outside(tmp_path, kind)
    root, db = _setup(tmp_path, stored)
    writer = _Writer()
    photo = find_photos(db, str(root), ["A"])[0][0]
    out = change_species(str(root), [photo], "苍鹭", "Grey Heron", "", db, "species-first", "zh_CN",
                         False, writer=writer, species_extras={}, record_corrections=False)
    assert out["failed"] == [("A.NEF", "outside_folder")]
    _untouched(victim, writer, db, stored)


@KINDS
def test_no_bird_leaves_outside_photo_alone(tmp_path: Path, kind: str) -> None:
    victim, stored = _outside(tmp_path, kind)
    root, db = _setup(tmp_path, stored)
    writer = _Writer()
    photo = find_photos(db, str(root), ["A"])[0][0]
    out = mark_no_bird(str(root), photo, db, _tr, "zh_CN", "species-first", False, writer=writer)
    assert out["error"] == "outside_folder"
    _untouched(victim, writer, db, stored)


def test_outside_burst_folder_stays(tmp_path: Path) -> None:
    burst = tmp_path / "别处" / "3星_优选" / "burst_001"
    burst.mkdir(parents=True)
    (burst / "A.NEF").write_bytes(b"raw")
    root, db = _setup(tmp_path, str(burst / "A.NEF"), burst_id=1)
    photo = find_photos(db, str(root), ["A"])[0][0]
    assert not move_photo_on_metadata_change(str(root), dict(photo), 5, "白鹭", "species-first", db, "A")
    change_species(str(root), [photo], "苍鹭", "Grey Heron", "", db, "species-first", "zh_CN",
                   False, writer=_Writer(), species_extras={}, record_corrections=False)
    assert (burst / "A.NEF").exists()


def test_burst_member_outside_is_not_written(tmp_path: Path) -> None:
    """组里一张在文件夹内、另一张指到外面：只写里面的。/ Only the member inside is written."""
    victim, stored = _outside(tmp_path, "absolute")
    root, db = _setup(tmp_path, stored, burst_id=1)
    inside = root / "白鹭" / "3星_优选" / "burst_001" / "B.NEF"
    inside.parent.mkdir(parents=True)
    inside.write_bytes(b"b")
    db.insert_photo({"filename": "B", "rating": 3, "has_bird": 1, "burst_id": 1,
                     "current_path": os.path.relpath(inside, root),
                     "bird_species_cn": "白鹭", "bird_species_en": "Little Egret"})
    writer = _Writer()
    photo = find_photos(db, str(root), ["B"])[0][0]
    change_species(str(root), [photo], "白鹭", "Little Egret", "", db, "species-first", "zh_CN",
                   False, writer=writer, species_extras={}, record_corrections=False)
    assert writer.paths == [str(inside)]


@pytest.mark.parametrize("name", ["../../别处", "/别处"])
def test_species_name_cannot_lead_outside(tmp_path: Path, name: str) -> None:
    """库里的鸟名用来建目录，也不能把照片带出去。/ A stored species name is a folder name too."""
    if name.startswith("/"):
        name = str(tmp_path / "别处")
    root, db = _setup(tmp_path, os.path.join("白鹭", "3星_优选", "A.NEF"), bird_species_cn=name)
    here = root / "白鹭" / "3星_优选" / "A.NEF"
    here.parent.mkdir(parents=True)
    here.write_bytes(b"raw")
    photo = find_photos(db, str(root), ["A"])[0][0]
    out = set_rating(str(root), photo, 5, db, _tr, "zh_CN", "species-first", writer=_Writer())
    assert here.exists() and not out["moved"]
    assert not (tmp_path / "别处").exists()


def test_folder_opened_through_a_link_still_works(tmp_path: Path) -> None:
    """照片文件夹本身经快捷链接打开时照常搬。/ Opening the folder through a link still works."""
    root, db = _setup(tmp_path, os.path.join("白鹭", "3星_优选", "A.NEF"))
    here = root / "白鹭" / "3星_优选" / "A.NEF"
    here.parent.mkdir(parents=True)
    here.write_bytes(b"raw")
    link = tmp_path / "快捷"
    try:
        os.symlink(root, link, target_is_directory=True)
    except OSError:
        pytest.skip("no permission to create symlinks")
    photo = find_photos(db, str(link), ["A"])[0][0]
    out = set_rating(str(link), photo, 5, db, _tr, "zh_CN", "species-first", writer=_Writer())
    assert out["error"] is None and out["moved"] and not here.exists()
