#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
`process --incremental`（补跑新照片）回归测试：已选过的照片不进入处理，手动星级不变。

Regression tests for `process --incremental`: photos already culled are left alone,
so manual ratings survive.
"""

import io
import json
import os
import sqlite3
from pathlib import Path
from typing import Any, Dict, List

import pytest

import superpicky_cli
from core.photo_processor import PhotoProcessor
from core.rating_caption import MANUAL_MARK
from tools.report_db import ReportDB
from tools.resume_state import ResumeStateManager


def _folder(tmp_path: Path, culled: List[str], new: List[str]) -> None:
    """建一个选过一部分的目录 / A folder with some photos already in report.db."""
    db = ReportDB(str(tmp_path))
    for stem in culled:
        (tmp_path / f"{stem}.jpg").write_bytes(b"x")
        db.insert_photo({"filename": stem, "original_path": f"{stem}.jpg",
                         "current_path": f"{stem}.jpg", "has_bird": 1, "rating": 0,
                         "caption": f"{MANUAL_MARK} 0" if stem == culled[0] else "auto"})
    db.close()
    for stem in new:
        (tmp_path / f"{stem}.jpg").write_bytes(b"x")


def _run(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, *flags: str) -> Dict[str, Any]:
    """跑 cmd_process，只替换 AI 检测 / Run cmd_process with only the AI stage replaced."""
    seen: Dict[str, Any] = {"photos": set(), "incremental": None}

    def _fake_images(self: PhotoProcessor, files_tbr: List[str], raw_dict: Dict[str, str],
                     **_kw: Any) -> None:
        seen["photos"] = {os.path.splitext(os.path.basename(f))[0] for f in files_tbr}
        seen["incremental"] = self._incremental_mode

    monkeypatch.setattr(PhotoProcessor, "_process_images", _fake_images)
    out = io.StringIO()
    args = superpicky_cli.build_parser().parse_args(
        ["process", str(tmp_path), "--jsonl", "--no-organize", "--metadata-mode", "none", *flags])
    seen["exit"] = superpicky_cli.cmd_process(
        args, jsonl_stdout=out, external_cancel_hook=lambda _fn: None)
    seen["events"] = [json.loads(line) for line in out.getvalue().splitlines() if line.strip()]
    return seen


def test_incremental_only_processes_new_photos(tmp_path, monkeypatch) -> None:
    _folder(tmp_path, ["A", "B"], ["C"])
    seen = _run(tmp_path, monkeypatch, "--incremental")
    assert seen["exit"] == 0
    assert seen["photos"] == {"C"}
    start = next(e for e in seen["events"] if e.get("event") == "start")
    assert start["total"] == 1


def test_without_the_flag_the_whole_folder_is_processed(tmp_path, monkeypatch) -> None:
    _folder(tmp_path, ["A", "B"], ["C"])
    assert _run(tmp_path, monkeypatch)["photos"] == {"A", "B", "C"}


def test_incremental_with_nothing_new_succeeds_and_touches_nothing(tmp_path, monkeypatch) -> None:
    _folder(tmp_path, ["A", "B"], [])
    seen = _run(tmp_path, monkeypatch, "--incremental")
    assert seen["exit"] == 0
    assert seen["photos"] == set()
    assert seen["events"][-1]["status"] == "ok"


def test_resuming_a_stopped_incremental_run_keeps_the_older_results(tmp_path, monkeypatch) -> None:
    _folder(tmp_path, ["A", "B"], ["C", "D"])
    assert ResumeStateManager(str(tmp_path)).start(["C", "D"])
    seen = _run(tmp_path, monkeypatch, "--resume")
    assert seen["exit"] == 0
    assert seen["photos"] == {"C", "D"}
    assert seen["incremental"] is True


def test_resuming_a_stopped_full_run_stays_a_full_run(tmp_path, monkeypatch) -> None:
    _folder(tmp_path, ["A"], ["B"])
    state = ResumeStateManager(str(tmp_path))
    assert state.start(["A", "B"])
    assert state.mark_completed("A")
    seen = _run(tmp_path, monkeypatch, "--resume")
    assert seen["photos"] == {"B"}
    assert seen["incremental"] is False


def test_version_lists_the_incremental_capability() -> None:
    out = io.StringIO()
    args = superpicky_cli.build_parser().parse_args(["version", "--json"])
    superpicky_cli.cmd_version(args, out=out)
    assert "incremental" in json.loads(out.getvalue())["capabilities"]



def test_cancelling_an_incremental_run_early_never_queues_culled_photos(tmp_path, monkeypatch) -> None:
    from core.photo_processor import ProcessingCancelled

    _folder(tmp_path, ["A", "B"], ["C"])

    def _cancel(self: PhotoProcessor, **_kw: Any) -> None:
        raise ProcessingCancelled("stop")

    monkeypatch.setattr(PhotoProcessor, "process", _cancel)
    assert _run(tmp_path, monkeypatch, "--incremental")["exit"] == 130
    assert ResumeStateManager(str(tmp_path)).planned_prefixes() == ["C"]


def test_results_from_before_the_caption_column_still_count_as_culled(tmp_path) -> None:
    from core.incremental_cull import inspect_directory_delta

    (tmp_path / ".superpicky").mkdir()
    (tmp_path / "A.jpg").write_bytes(b"x")
    (tmp_path / "B.jpg").write_bytes(b"x")
    conn = sqlite3.connect(str(tmp_path / ".superpicky" / "report.db"))
    conn.execute("CREATE TABLE photos (filename TEXT, original_path TEXT, current_path TEXT)")
    conn.execute("INSERT INTO photos VALUES ('A', 'A.jpg', 'A.jpg')")
    conn.commit()
    conn.close()
    delta = inspect_directory_delta(str(tmp_path))
    assert (delta.existing_count, delta.new_count, delta.manual_count) == (1, 1, 0)
