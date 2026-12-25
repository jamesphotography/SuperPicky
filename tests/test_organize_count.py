# -*- coding: utf-8 -*-
"""
整理文件夹时报告的是照片数：同一张照片的 RAW、XMP、同名 JPG 只算一张。
Organizing reports photos: one photo's RAW, XMP and JPG count once.
"""

from __future__ import annotations

import json
from pathlib import Path
from types import SimpleNamespace

from core.photo_processor import PhotoProcessor


def test_sidecars_and_jpegs_are_not_counted_as_photos(tmp_path: Path) -> None:
    for name in ("A.NEF", "A.xmp", "A.jpg", "B.NEF", "B.xmp", "C.jpg"):
        (tmp_path / name).write_bytes(b"x")
    logs: list[tuple[str, dict]] = []
    stages: list[dict] = []
    fake = SimpleNamespace(
        dir_path=str(tmp_path),
        config=SimpleNamespace(folder_layout="species-first"),
        i18n=SimpleNamespace(current_lang="zh_CN", t=lambda key, **kw: logs.append((key, kw)) or key),
        file_ratings={"A": 1, "B": 0, "C": 1},
        file_bird_species={},
        temp_converted_jpegs=[],
        report_db=None,
        _log=lambda *_a, **_k: None,
        _status=lambda _key, **kw: stages.append(kw),
    )
    PhotoProcessor._move_files_to_rating_folders(fake, {"A": ".NEF", "B": ".NEF"})

    said = dict(logs)
    assert said["logs.organizing_start"] == {"count": 3}
    assert said["logs.organizing_progress"] == {"done": 3, "total": 3}
    assert said["logs.organizing_complete"] == {"moved": 3}
    assert stages[-1] == {"done": 3, "total": 3}
    # 文件都搬走了；复原用的清单仍逐个文件记录 / every file moved, the manifest still lists files
    assert not [p for p in tmp_path.iterdir() if p.is_file() and not p.name.startswith(".")]
    manifest = json.loads((tmp_path / ".superpicky_manifest.json").read_text(encoding="utf-8"))
    assert len(manifest["files"]) == 6 and manifest["stats"]["total_moved"] == 6
