#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
rename-photos：外部浏览器批量改名后，选片结果（report.db、鸟种锁、整理清单）跟着改名。

rename-photos: after an external browser renamed photos, the culling results
(report.db, species locks, organize manifest) follow the new names.
"""

import argparse
import io
import json
import sqlite3
import threading
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import pytest

from core.species_locks import load_species_locks, record_species_locks
from tools.report_db import ReportDB


def _add(root: Path, rel: str, **over: Any) -> str:
    """建一个假照片文件和它的记录 / Create a fake photo and its record."""
    path = root / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(rel.encode("utf-8"))
    row = {"filename": path.stem, "rating": 2, "original_path": path.name,
           "current_path": rel, "has_bird": 1}
    row.update(over)
    db = ReportDB(str(root))
    db.insert_photo(row)
    db.close()
    return str(path)


def _rename(root: Path, pairs: List[Tuple[str, str]]) -> List[Dict[str, str]]:
    """像外壳那样两步改名（先临时名）/ Rename in two steps, as the shell does."""
    paths = [(root / a, root / b) for a, b in pairs]
    for i, (a, _b) in enumerate(paths):
        a.rename(root / f".tmp{i}")
    for i, (_a, b) in enumerate(paths):
        (root / f".tmp{i}").rename(b)
    return [{"from": str(a), "to": str(b)} for a, b in paths]


def _run(root: Path, mapping: List[Dict[str, str]]) -> Tuple[int, List[Dict[str, Any]]]:
    """跑一次命令，返回退出码和事件 / Run the command; exit code and events."""
    from tools.cli_writeback import cmd_rename_photos
    map_file = root.parent / "map.json"
    map_file.write_text(json.dumps(mapping, ensure_ascii=False), encoding="utf-8")
    out = io.StringIO()
    code = cmd_rename_photos(
        argparse.Namespace(directory=str(root), map=str(map_file), jsonl=True), out=out)
    return code, [json.loads(line) for line in out.getvalue().splitlines()]


def _rows(root: Path) -> Dict[str, Dict[str, Any]]:
    db = ReportDB(str(root))
    try:
        return {r["filename"]: r for r in db.get_all_photos()}
    finally:
        db.close()


@pytest.fixture()
def root(tmp_path: Path) -> Path:
    d = tmp_path / "批次"
    d.mkdir()
    return d


def test_record_follows_a_chinese_name(root: Path) -> None:
    _add(root, "DSC_0001.NEF", rating=3, bird_species_cn="灰头山雀", burst_id=4,
         temp_jpeg_path=".superpicky/cache/temp_preview/DSC_0001.jpg")
    db = ReportDB(str(root))
    db.insert_correction({"filename": "DSC_0001", "corrected_cn": "灰头山雀"})
    db.close()
    code, events = _run(root, _rename(root, [("DSC_0001.NEF", "灰头山雀_001.NEF")]))
    assert code == 0
    assert events[-1]["status"] == "ok" and events[-1]["summary"]["renamed"] == 1
    rows = _rows(root)
    assert set(rows) == {"灰头山雀_001"}
    row = rows["灰头山雀_001"]
    assert (row["rating"], row["bird_species_cn"], row["burst_id"]) == (3, "灰头山雀", 4)
    assert row["original_path"] == row["current_path"] == "灰头山雀_001.NEF"
    # 缓存文件没有改名，路径保持 / The cache file itself was not renamed
    assert row["temp_jpeg_path"] == ".superpicky/cache/temp_preview/DSC_0001.jpg"
    db = ReportDB(str(root))
    assert [c["filename"] for c in db.get_corrections()] == ["灰头山雀_001"]
    db.close()


def test_swap_and_chain_keep_each_record_with_its_file(root: Path) -> None:
    for name, stars in (("A", 1), ("B", 2), ("C", 3)):
        _add(root, f"{name}.NEF", rating=stars)
    assert _run(root, _rename(root, [("A.NEF", "B.NEF"), ("B.NEF", "A.NEF")]))[0] == 0
    assert {k: r["rating"] for k, r in _rows(root).items()} == {"A": 2, "B": 1, "C": 3}
    assert _run(root, _rename(root, [("B.NEF", "C.NEF"), ("C.NEF", "D.NEF")]))[0] == 0
    assert {k: r["rating"] for k, r in _rows(root).items()} == {"A": 2, "C": 1, "D": 3}


def test_raw_jpg_pair_in_a_subfolder(root: Path) -> None:
    _add(root, "3星/鹟/A.NEF", temp_jpeg_path="3星/鹟/A.JPG")
    (root / "3星/鹟/A.JPG").write_bytes(b"j")
    (root / ".superpicky_manifest.json").write_text(json.dumps({
        "files": [{"filename": "A.NEF", "folder": "3星/鹟"}, {"filename": "Z.NEF", "folder": "3星/鹟"}],
        "temp_jpegs": ["A_tmp.jpg"]}, ensure_ascii=False), encoding="utf-8")
    code, _ = _run(root, _rename(root, [("3星/鹟/A.NEF", "3星/鹟/T.nef"), ("3星/鹟/A.JPG", "3星/鹟/T.jpg")]))
    assert code == 0
    row = _rows(root)["T"]
    assert Path(row["current_path"]) == Path("3星/鹟/T.nef")
    assert Path(row["temp_jpeg_path"]) == Path("3星/鹟/T.jpg")
    assert row["original_path"] == "T.nef"
    manifest = json.loads((root / ".superpicky_manifest.json").read_text(encoding="utf-8"))
    assert [f["filename"] for f in manifest["files"]] == ["T.nef", "Z.NEF"]
    assert manifest["temp_jpegs"] == ["A_tmp.jpg"]


def test_taken_name_fails_and_changes_nothing_for_it(root: Path) -> None:
    """A.JPG → X.JPG 而 X.NEF 是另一张照片 / X.NEF is another photo."""
    _add(root, "A.JPG", rating=1)
    _add(root, "X.NEF", rating=3)
    _add(root, "B.NEF", rating=2)
    code, events = _run(root, _rename(root, [("A.JPG", "X.JPG"), ("B.NEF", "C.NEF")]))
    assert code == 1
    failed = [e for e in events if e["event"] == "result" and not e["ok"]]
    assert [(e["file"], e["error"]) for e in failed] == [("A", "name_taken")]
    assert {k: r["rating"] for k, r in _rows(root).items()} == {"A": 1, "X": 3, "C": 2}


def test_failure_spreads_to_the_photo_waiting_for_that_name(root: Path) -> None:
    _add(root, "A.JPG", rating=1)
    _add(root, "X.NEF", rating=3)
    _add(root, "B.JPG", rating=2)
    code, _ = _run(root, _rename(root, [("A.JPG", "X.JPG"), ("B.JPG", "A.JPG")]))
    assert code == 1
    assert {k: r["rating"] for k, r in _rows(root).items()} == {"A": 1, "X": 3, "B": 2}


def test_record_of_a_vanished_file_does_not_block_its_old_name(root: Path) -> None:
    _add(root, "A.NEF", rating=1)
    Path(_add(root, "X.NEF", rating=3)).unlink()
    assert _run(root, _rename(root, [("A.NEF", "X.NEF")]))[0] == 0
    assert {k: r["rating"] for k, r in _rows(root).items()} == {"X": 1}


def test_same_name_in_another_folder_is_left_alone(root: Path) -> None:
    _add(root, "3星/A.NEF")
    (root / "其他").mkdir()
    (root / "其他/A.NEF").write_bytes(b"not culled")
    code, events = _run(root, _rename(root, [("其他/A.NEF", "其他/T.NEF")]))
    assert code == 0 and events[-1]["summary"]["renamed"] == 0
    assert set(_rows(root)) == {"A"}


def test_species_locks_follow(root: Path) -> None:
    _add(root, "A.NEF")
    _add(root, "B.NEF")
    record_species_locks(str(root), ["A.NEF"], "灰头山雀", "Grey-headed Chickadee")
    record_species_locks(str(root), ["B.NEF"], "北山雀", "Boreal Chickadee")
    assert _run(root, _rename(root, [("A.NEF", "B.NEF"), ("B.NEF", "A.NEF")]))[0] == 0
    locks = load_species_locks(str(root))
    assert {k: v["cn"] for k, v in locks.items()} == {"a": "北山雀", "b": "灰头山雀"}


def test_database_error_leaves_every_record_as_it_was(root: Path) -> None:
    _add(root, "A.NEF")
    _add(root, "B.NEF")
    db = ReportDB(str(root))
    try:
        before = db.get_all_photos()
        with pytest.raises(sqlite3.Error):
            db.rename_photos([("A", "T", {}), ("B", "T", {})])
        assert db.get_all_photos() == before
    finally:
        db.close()


def test_renamed_batch_has_no_new_photos(root: Path) -> None:
    from core.incremental_cull import inspect_directory_delta
    _add(root, "A.JPG")
    _add(root, "B.JPG")
    _run(root, _rename(root, [("A.JPG", "Trip_1.JPG"), ("B.JPG", "Trip_2.JPG")]))
    delta = inspect_directory_delta(str(root))
    assert (delta.new_count, delta.existing_count) == (0, 2)


def test_no_results_is_an_error_and_creates_nothing(root: Path) -> None:
    code, events = _run(root, [])
    assert code == 1 and events[-1]["status"] == "failed"
    assert not (root / ".superpicky").exists()


def test_renaming_while_other_threads_read_and_write(root: Path) -> None:
    for i in range(20):
        _add(root, f"P{i:02d}.NEF")
    db = ReportDB(str(root))
    errors: List[Optional[BaseException]] = []
    stop = threading.Event()

    def _busy() -> None:
        try:
            while not stop.is_set():
                assert len(db.get_all_photos()) == 20
                db.update_photo("P19", {"rating": 1})
        except BaseException as e:  # noqa: BLE001
            errors.append(e)

    threads = [threading.Thread(target=_busy) for _ in range(4)]
    for th in threads:
        th.start()
    try:
        for _ in range(30):
            db.rename_photos([(f"P{i:02d}", f"P{(i + 1) % 19:02d}", {}) for i in range(19)])
    finally:
        stop.set()
        for th in threads:
            th.join(timeout=10)
    assert errors == []
    assert {r["filename"] for r in db.get_all_photos()} == {f"P{i:02d}" for i in range(20)}
    db.close()


def test_command_line_wiring() -> None:
    import superpicky_cli
    args = superpicky_cli.build_parser().parse_args(
        ["rename-photos", "/x", "--map", "/m.json", "--jsonl"])
    assert (args.directory, args.map, args.jsonl) == ("/x", "/m.json", True)
    assert superpicky_cli._WRITEBACK_COMMANDS["rename-photos"] == "cmd_rename_photos"
