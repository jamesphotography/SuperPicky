#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
真·断点续跑回归测试：
1. 中途停止后点击「继续处理」（`--resume`），已分析并入库的照片跳过 AI 推理，
   仅跑剩余 `pending_prefixes`，且进度从断点处继续（`display_start = completed + 1`）；
2. 若已完成照片在 `report.db` 里缺失（极端异常），自动回退重新分析，绝不丢片；
3. `_hydrate_resumed_photos` 在批末 V2 相对评星前从 `report.db` 回填已完成照片指标，
   确保前段跳过的照片同样参与批内配额评星与 XMP 写入，不会出现 0★ 残留。

Regression tests for true checkpoint resume:
1. Already-analyzed photos present in report.db skip AI inference on `--resume`;
   only pending_prefixes run and progress starts from the checkpoint.
2. Any completed photo missing from report.db is safely re-analyzed.
3. `_hydrate_resumed_photos` restores pre-stop metrics into v2_pending so V2
   batch-relative rating covers the full batch accurately.
"""

import os
import sys
from typing import Dict, List, Set, Tuple
from unittest.mock import patch

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from core.photo_processor import PhotoProcessor, ProcessingCallbacks, ProcessingSettings  # noqa: E402
from core.rating_quota import PhotoMetricsV2, assign_ratings, gate_photo  # noqa: E402
from tools.report_db import ReportDB  # noqa: E402
from tools.resume_state import ResumeStateManager  # noqa: E402

STEMS = ["IMG_A", "IMG_B", "IMG_C", "IMG_D"]


def _interrupted_folder(tmp_path) -> None:
    """
    造一个「处理到第 2 张后停止」的目录：4 张 RAW 都在根目录，前 2 张已有入库记录
    （含完整锐度/美学指标与暂定星级 0），检查点里待处理只剩后 2 张。
    """
    for stem in STEMS:
        (tmp_path / f"{stem}.NEF").write_bytes(stem.encode("ascii"))
    db = ReportDB(str(tmp_path))
    for stem, sharp, nima in [("IMG_A", 520.0, 6.2), ("IMG_B", 460.0, 5.5)]:
        db.insert_photo({
            "filename": stem,
            "original_path": f"{stem}.NEF",
            "current_path": f"{stem}.NEF",
            "has_bird": 1,
            "confidence": 0.92,
            "head_sharp": sharp,
            "adj_sharpness": sharp,
            "nima_score": nima,
            "adj_topiq": nima,
            "left_eye": 0.9,
            "right_eye": 0.8,
            "beak": 0.8,
            "focus_status": "BEST",
            "exposure_status": "normal",
            "rating": 0,
        })
    db.close()
    state = ResumeStateManager(str(tmp_path))
    assert state.start(list(STEMS))
    for stem in STEMS[:2]:
        assert state.mark_completed(stem)


def _run_resume(tmp_path, monkeypatch, *, incremental: bool) -> Tuple[Set[str], Dict]:
    """以 resume=True 运行核心流程，返回交给 AI 检测的照片前缀与传递参数。"""
    seen: List[str] = []
    captured: Dict = {}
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
            captured.update(kwargs)
            captured["resumed_completed_prefixes"] = list(getattr(proc, "_resumed_completed_prefixes", []))

        monkeypatch.setattr(proc, "_convert_raws", fake_convert)
        monkeypatch.setattr(proc, "_process_images", fake_process_images)
        monkeypatch.setattr(proc, "_calculate_picked_flags", lambda: None)
        proc.process(organize_files=False, cleanup_temp=False, resume=True,
                     incremental=incremental)
    return set(seen), captured


def test_regular_resume_skips_completed_and_starts_at_checkpoint(tmp_path, monkeypatch):
    """常规续跑跳过已入库的前 2 张，只推理剩余 2 张，进度从第 3/4 张开始。"""
    _interrupted_folder(tmp_path)

    seen, captured = _run_resume(tmp_path, monkeypatch, incremental=False)
    assert seen == {"IMG_C", "IMG_D"}
    assert captured["display_start"] == 3
    assert captured["display_total"] == 4
    assert captured["resumed_completed_prefixes"] == ["IMG_A", "IMG_B"]


def test_resume_reanalyzes_completed_photo_if_missing_from_db(tmp_path, monkeypatch):
    """若某张已完成照片在 report.db 里缺失，安全回退到重新分析，绝不丢片。"""
    import sqlite3

    _interrupted_folder(tmp_path)
    conn = sqlite3.connect(str(tmp_path / ".superpicky" / "report.db"))
    conn.execute("DELETE FROM photos WHERE filename = ?", ("IMG_B",))
    conn.commit()
    conn.close()

    seen, captured = _run_resume(tmp_path, monkeypatch, incremental=False)
    assert seen == {"IMG_B", "IMG_C", "IMG_D"}
    assert captured["resumed_completed_prefixes"] == ["IMG_A"]


def test_incremental_resume_skips_completed_and_real_history(tmp_path, monkeypatch):
    """增量续跑同样跳过已入库的前 2 张，并且不重跑上一轮之前的历史照片。"""
    _interrupted_folder(tmp_path)
    (tmp_path / "IMG_OLD.NEF").write_bytes(b"old")
    db = ReportDB(str(tmp_path))
    db.insert_photo({"filename": "IMG_OLD", "original_path": "IMG_OLD.NEF",
                     "current_path": "IMG_OLD.NEF", "has_bird": 1, "rating": 3})
    db.close()

    seen, captured = _run_resume(tmp_path, monkeypatch, incremental=True)
    assert seen == {"IMG_C", "IMG_D"}
    assert captured["resumed_completed_prefixes"] == ["IMG_A", "IMG_B"]


def test_hydrate_resumed_photos_gives_v2_final_ratings_to_pre_stop_photos(tmp_path):
    """回填中断前照片到 v2_pending 后，V2 批末评星给前段照片分配正确星级（不再是 0★）。"""
    _interrupted_folder(tmp_path)
    settings = ProcessingSettings(detect_burst=False, auto_identify=False, save_crop=False)
    proc = PhotoProcessor(str(tmp_path), settings, ProcessingCallbacks(log=lambda *a, **k: None))
    proc.report_db = ReportDB(str(tmp_path))
    try:
        v2_pending: Dict[str, Dict] = {}
        v2_gated: Dict[str, Dict] = {}
        proc._hydrate_resumed_photos(
            resumed_completed_prefixes=["IMG_A", "IMG_B"],
            raw_dict={"IMG_A": ".NEF", "IMG_B": ".NEF"},
            v2_enabled=True,
            v2_pending=v2_pending,
            v2_gated=v2_gated,
            gate_photo_v2=gate_photo,
            photo_metrics_cls=PhotoMetricsV2,
        )
        assert set(v2_pending.keys()) == {"IMG_A", "IMG_B"}
        assert v2_pending["IMG_A"]["items"][0]["file"].endswith("IMG_A.NEF")

        # 模拟后段 2 张也进池后统一 V2 评星
        metrics = [p["metrics"] for p in v2_pending.values()] + [
            PhotoMetricsV2(key="IMG_C", detected=True, confidence=0.9, norm_sharpness=380.0, topiq=4.5, best_eye=0.9, beak_vis=0.8),
            PhotoMetricsV2(key="IMG_D", detected=True, confidence=0.9, norm_sharpness=310.0, topiq=4.0, best_eye=0.8, beak_vis=0.8),
        ]
        results = assign_ratings(metrics, quota3=25, quota2=25, min_confidence=0.5)
        assert results["IMG_A"].rating == 3
        assert results["IMG_B"].rating == 2
    finally:
        proc.report_db.close()


def test_checkpoint_records_the_whole_batch(tmp_path):
    """检查点记下整批名单，标记完成不会把它删短 / the full batch list survives mark_completed."""
    state = ResumeStateManager(str(tmp_path))
    state.start(list(STEMS))
    state.mark_completed("IMG_A")
    assert state.planned_prefixes() == STEMS
