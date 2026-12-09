#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
中途停止后「继续处理」必须整批重新处理（2026-12-09）。

V2 批内相对评星、写星级元数据、按星级整理目录都在整批的最后统一完成，而续跑检查点
在每张照片处理完时就把它标成「已完成」。中途停止时收尾没执行，继续时这些照片又被
跳过——于是停止前已处理完的鸟片拿不到最终星级（实测本该 2★ 的变成 0★），也不会被
整理，留在根目录。软件界面的「继续处理」与 CLI 的 --resume 都走这条路径。

修复：继续时把上次那一批照片全部重新处理（已提取的 RAW 预览缓存照常复用），
批内相对评星每次都看到完整的一批，结果与一次跑完一致。增量模式（实验室）原本会把
「有入库记录、仍在根目录」的照片当成已选过的历史跳过，停止前处理过的照片正是这样，
所以检查点记下整批名单（planned_prefixes），继续时把它们加回来。

Resume must reprocess the whole interrupted batch: V2 batch-relative rating,
rating metadata and organizing all run at the end of a batch, but the
checkpoint marked each photo done as soon as it was analysed, so photos
finished before a stop never got their final rating and were never filed.
"""

import os
import sys
from typing import List, Set
from unittest.mock import patch

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from core.photo_processor import PhotoProcessor, ProcessingCallbacks, ProcessingSettings  # noqa: E402
from tools.report_db import ReportDB  # noqa: E402
from tools.resume_state import ResumeStateManager  # noqa: E402

STEMS = ["IMG_A", "IMG_B", "IMG_C", "IMG_D"]


def _interrupted_folder(tmp_path) -> None:
    """
    造一个「处理到第 2 张后停止」的目录：4 张 RAW 都在根目录，前 2 张已有入库记录
    （暂定星级 0），检查点里待处理只剩后 2 张。
    A folder stopped after photo 2: four RAWs in the root, the first two
    already in report.db with a provisional rating, two still pending.
    """
    for stem in STEMS:
        (tmp_path / f"{stem}.NEF").write_bytes(stem.encode("ascii"))
    db = ReportDB(str(tmp_path))
    for stem in STEMS[:2]:
        db.insert_photo({"filename": stem, "original_path": f"{stem}.NEF",
                         "current_path": f"{stem}.NEF", "has_bird": 1, "rating": 0})
    db.close()
    state = ResumeStateManager(str(tmp_path))
    assert state.start(list(STEMS))
    for stem in STEMS[:2]:
        assert state.mark_completed(stem)


def _run_resume(tmp_path, monkeypatch, *, incremental: bool) -> Set[str]:
    """以 resume=True 运行核心流程，返回交给 AI 检测的照片前缀 / stems sent to analysis."""
    seen: List[str] = []
    settings = ProcessingSettings(detect_burst=False, auto_identify=False, save_crop=False)
    with patch("core.photo_processor.get_advanced_config") as mock_cfg:
        mock_cfg.return_value.folder_layout = "rating_first"
        mock_cfg.return_value.burst_group_folders = True
        mock_cfg.return_value.keep_temp_files = False
        mock_cfg.return_value.get_metadata_write_mode.return_value = "none"
        mock_cfg.return_value.get_allowed_extensions.return_value = frozenset({".nef", ".jpg"})
        proc = PhotoProcessor(str(tmp_path), settings, ProcessingCallbacks(log=lambda *a, **k: None))

        def fake_convert(raw_files_to_convert, files_tbr):
            for item in raw_files_to_convert:
                prefix = item[0] if isinstance(item, tuple) else item
                if f"{prefix}.jpg" not in files_tbr:
                    files_tbr.append(f"{prefix}.jpg")
            proc.file_meta = {}

        def fake_process_images(files_tbr, raw_dict, **kwargs):
            seen.extend(os.path.splitext(os.path.basename(n))[0] for n in files_tbr)

        monkeypatch.setattr(proc, "_convert_raws", fake_convert)
        monkeypatch.setattr(proc, "_process_images", fake_process_images)
        monkeypatch.setattr(proc, "_calculate_picked_flags", lambda: None)
        proc.process(organize_files=False, cleanup_temp=False, resume=True,
                     incremental=incremental)
    return set(seen)


def test_regular_resume_reprocesses_the_whole_batch(tmp_path, monkeypatch):
    """**核心**：常规续跑把停止前已处理的 2 张也重新处理，批内相对评星看到完整一批。"""
    _interrupted_folder(tmp_path)

    assert _run_resume(tmp_path, monkeypatch, incremental=False) == set(STEMS)


def test_incremental_resume_reprocesses_the_whole_batch(tmp_path, monkeypatch):
    """
    增量续跑：停止前处理过的照片已入库且仍在根目录，增量扫描会把它们当历史跳过；
    必须按检查点里的整批名单加回来。
    Incremental resume must add back batch photos the delta scan treats as history.
    """
    _interrupted_folder(tmp_path)

    assert _run_resume(tmp_path, monkeypatch, incremental=True) == set(STEMS)


def test_incremental_resume_still_skips_real_history(tmp_path, monkeypatch):
    """上一轮之前就选过的照片（不在这一批名单里）仍按历史跳过，不被重新评星。"""
    _interrupted_folder(tmp_path)
    (tmp_path / "IMG_OLD.NEF").write_bytes(b"old")
    db = ReportDB(str(tmp_path))
    db.insert_photo({"filename": "IMG_OLD", "original_path": "IMG_OLD.NEF",
                     "current_path": "IMG_OLD.NEF", "has_bird": 1, "rating": 3})
    db.close()

    assert _run_resume(tmp_path, monkeypatch, incremental=True) == set(STEMS)


def test_checkpoint_records_the_whole_batch(tmp_path):
    """检查点记下整批名单，标记完成不会把它删短 / the full batch list survives mark_completed."""
    state = ResumeStateManager(str(tmp_path))
    state.start(list(STEMS))
    state.mark_completed("IMG_A")

    assert state.planned_prefixes() == STEMS
