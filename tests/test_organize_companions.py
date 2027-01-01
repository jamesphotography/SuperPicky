# -*- coding: utf-8 -*-
"""
整理文件夹时，DxO 的 .dop 跟着照片走，文件名大小写保持原样。
While organizing, DxO's .dop files follow the photo and file names keep their case.
"""
from __future__ import annotations

import json
import os
from pathlib import Path
from types import SimpleNamespace

import pytest

from core.photo_processor import PhotoProcessor, compute_organize_db_updates


def _names(root: Path) -> set[str]:
    """真实文件名（区分大小写）/ real names, with their case."""
    return {n for _d, _s, files in os.walk(root) for n in files if not n.startswith(".")}


def _organize(root: Path, raws: dict[str, str], ratings: dict[str, int]) -> dict[str, dict]:
    said: dict[str, dict] = {}
    fake = SimpleNamespace(
        dir_path=str(root), config=SimpleNamespace(folder_layout="species-first"),
        i18n=SimpleNamespace(current_lang="zh_CN", t=lambda key, **kw: said.__setitem__(key, kw) or key),
        file_ratings=ratings, file_bird_species={}, temp_converted_jpegs=[], report_db=None,
        _log=lambda *_a, **_k: None, _status=lambda *_a, **_k: None)
    PhotoProcessor._move_files_to_rating_folders(fake, raws)
    return said


def test_dop_follows_and_case_is_kept(tmp_path: Path) -> None:
    files = {"A.NEF", "A.JPG", "A.xmp", "A.NEF.dop", "A.JPG.dop", "B.JPG", "B.JPG.dop"}
    for name in files:
        (tmp_path / name).write_bytes(b"x")
    said = _organize(tmp_path, {"A": ".NEF"}, {"A": 1, "B": 1})
    assert not [p for p in tmp_path.iterdir() if p.is_file() and not p.name.startswith(".")]
    assert _names(tmp_path) == files
    assert said["logs.organizing_start"] == {"count": 2}, "修图文件不算照片"
    manifest = json.loads((tmp_path / ".superpicky_manifest.json").read_text(encoding="utf-8"))
    assert {f["filename"] for f in manifest["files"]} == files


def test_dop_never_becomes_a_photo_path() -> None:
    got = compute_organize_db_updates([{"filename": n, "folder": "x"} for n in ("A.NEF", "A.NEF.dop", "B.JPG.dop")])
    assert got == {"A": {"current_path": os.path.join("x", "A.NEF")}}


@pytest.fixture
def filed(tmp_path: Path) -> Path:
    folder = tmp_path / "黑头鸻" / "2星_良好"
    folder.mkdir(parents=True)
    for name in ("A.NEF", "A.JPG", "A.xmp", "A.NEF.dop"):
        (folder / name).write_bytes(b"x")
    return folder / "A.NEF"


def _photo(path: Path) -> dict:
    return {"filename": "A", "current_path": str(path), "rating": 2,
            "temp_jpeg_path": str(path.with_name("A.JPG")),
            "bird_species_cn": "黑头鸻", "bird_species_en": "Hooded Plover"}


def test_dop_follows_a_new_star(tmp_path: Path, filed: Path) -> None:
    from core.rating_mover import move_photo_on_metadata_change
    assert move_photo_on_metadata_change(str(tmp_path), _photo(filed), 3, "黑头鸻", "species-first", None, "A")
    assert not filed.parent.exists()
    assert _names(tmp_path) == {"A.NEF", "A.JPG", "A.xmp", "A.NEF.dop"}


def test_dop_follows_a_new_species(tmp_path: Path, filed: Path) -> None:
    from core.rating_mover import change_bird_species
    assert change_bird_species(str(tmp_path), _photo(filed), "家燕", "Barn Swallow", "species-first", None, "A")
    assert not filed.parent.exists()
    assert _names(tmp_path) == {"A.NEF", "A.JPG", "A.xmp", "A.NEF.dop"}


def test_companions_have_their_names_on_disk(tmp_path: Path) -> None:
    from core.photo_companions import companion_files
    for name in ("A.NEF", "A.JPG", "A.XMP", "A.NEF.dop", "A.JPG.dop", "AB.NEF.dop", "AB.JPG"):
        (tmp_path / name).write_bytes(b"x")
    assert {Path(p).name for p in companion_files(str(tmp_path / "A.NEF"))} \
        == {"A.JPG", "A.XMP", "A.NEF.dop", "A.JPG.dop"}
