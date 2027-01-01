# -*- coding: utf-8 -*-
"""
选片流程按「美学占比」设置排名的测试：占比从设置读取，贯穿门槛、定星、照片说明所用的
指标、精选与 report.db 记录；V1 评星不受影响。

The cull pipeline follows the aesthetics-share setting: gates, stars, picked
flags and the value recorded in report.db. V1 rating is unaffected.
"""
import sqlite3
import types
from pathlib import Path
from typing import Dict, Set
from unittest.mock import MagicMock

import pytest

import core.photo_processor as pp
from core.rating_quota import RATING_FORMULA
from core.photo_processor import PhotoProcessor, ProcessingCallbacks, ProcessingSettings
from tools.report_db import ReportDB


def _processor(folder: Path, monkeypatch, algo: str, percent: int) -> PhotoProcessor:
    settings = ProcessingSettings(detect_burst=False, auto_identify=False, save_crop=False, detect_flight=False)
    proc = PhotoProcessor(str(folder), settings, ProcessingCallbacks(log=lambda *a, **k: None))
    monkeypatch.setitem(proc.config.config, "rating_algorithm", algo)
    monkeypatch.setitem(proc.config.config, "v2_aesthetics_weight", percent)
    return proc


@pytest.mark.parametrize("algo,percent,expected", [
    ("v2", 0, 0.0), ("v2", 75, 0.75), ("v2", 35, 0.35), ("v2", 100, 1.0), ("v1", 0, 0.35)])
def test_weight_comes_from_config_only_under_v2(tmp_path, monkeypatch, algo, percent, expected):
    assert _processor(tmp_path, monkeypatch, algo, percent)._aesthetics_weight() == expected


@pytest.mark.parametrize("algo,percent,expected", [
    ("v2", 0, {"B", "C"}), ("v2", 100, {"A", "C"}), ("v2", 35, {"C"}), ("v1", 0, {"C"})])
def test_picked_follows_the_slider(tmp_path, monkeypatch, algo, percent, expected):
    """0% 只看锐度、100% 只看美学、中间与 V1 取交集；写进文件的精选照片一致。"""
    written: Set[str] = set()

    def write(items):
        written.update(Path(i["file"]).stem for i in items if i.get("pick") == 1)
        return {"failed": 0}

    monkeypatch.setattr(pp, "get_exiftool_manager", lambda: types.SimpleNamespace(batch_set_metadata=write))
    proc = _processor(tmp_path, monkeypatch, algo, percent)
    monkeypatch.setitem(proc.config.config, "picked_top_percentage", 50)
    proc._caption_facts = {}
    proc.star_3_photos = [
        {"file": "/x/A.NEF", "nima": 9.0, "sharpness": 301.0}, {"file": "/x/B.NEF", "nima": 5.0, "sharpness": 900.0},
        {"file": "/x/C.NEF", "nima": 8.0, "sharpness": 800.0}, {"file": "/x/D.NEF", "nima": 4.0, "sharpness": 302.0}]
    proc._calculate_picked_flags()
    assert written == expected


def _finish_batch(folder: Path, monkeypatch, percent: int, incremental: bool = False) -> Dict:
    """
    三张照片都已分析入库（断点续跑的收尾），只跑批末定星，不做 AI 推理。
    SHARP 最锐但美学分低于门槛，PRETTY 最美，NOTOPIQ 没有美学分。
    """
    db = ReportDB(str(folder))
    for name, sharp, topiq in (("SHARP", 900.0, 2.0), ("PRETTY", 400.0, 7.0), ("NOTOPIQ", 800.0, None)):
        (folder / f"{name}.NEF").write_bytes(b"raw")
        db.insert_photo({"filename": name, "original_path": f"{name}.NEF", "current_path": f"{name}.NEF",
                         "has_bird": 1, "confidence": 0.9, "head_sharp": sharp, "adj_sharpness": sharp, "iso": 100,
                         "left_eye": 0.9, "right_eye": 0.9, "beak": 0.9, "nima_score": topiq, "adj_topiq": topiq,
                         "focus_status": "GOOD", "rating": 0})
    db.close()
    model = types.SimpleNamespace(load_model=lambda: None)
    monkeypatch.setattr(pp, "load_yolo_model", lambda *a, **k: model)
    monkeypatch.setattr(pp, "get_keypoint_detector", lambda *a, **k: model)
    exiftool = MagicMock()
    exiftool.batch_set_metadata.side_effect = lambda items, **k: {"failed": 0, "success": len(items)}
    monkeypatch.setattr(pp, "get_exiftool_manager", lambda: exiftool)
    proc = _processor(folder, monkeypatch, "v2", percent)
    monkeypatch.setitem(proc.config.config, "skill_level", "custom")
    monkeypatch.setitem(proc.config.config, "custom_quota3", 34)
    monkeypatch.setitem(proc.config.config, "custom_quota2", 34)
    proc._incremental_mode = incremental
    proc._resumed_completed_prefixes = ["SHARP", "PRETTY", "NOTOPIQ"]
    proc._process_images([], {n: ".NEF" for n in proc._resumed_completed_prefixes})
    return {"stars": dict(proc.file_ratings), "three": {Path(p["file"]).stem for p in proc.star_3_photos},
            "meta": proc.report_db.get_meta("v2_aesthetics_weight"),
            "formula": proc.report_db.get_meta("v2_rating_formula")}


def test_sharpness_only_batch(tmp_path, monkeypatch):
    """0%：低美学分的最锐照片不被淘汰，且排第一；前两张都进精选候选（包括没有美学分的）。"""
    out = _finish_batch(tmp_path, monkeypatch, 0)
    assert out["stars"] == {"SHARP": 3, "NOTOPIQ": 3, "PRETTY": 2}
    assert out["three"] == {"SHARP", "NOTOPIQ"}
    assert out["meta"] == "0"


def test_default_batch_still_rejects_low_aesthetics(tmp_path, monkeypatch):
    out = _finish_batch(tmp_path, monkeypatch, 35)
    assert out["stars"]["SHARP"] == 0
    assert out["meta"] == "35"
    assert out["formula"] == str(RATING_FORMULA)


def test_aesthetics_only_batch(tmp_path, monkeypatch):
    out = _finish_batch(tmp_path, monkeypatch, 100)
    assert out["stars"]["PRETTY"] == 3
    assert out["stars"]["SHARP"] == 0


def test_incremental_run_keeps_the_recorded_share(tmp_path, monkeypatch):
    """只处理新照片时旧星级仍是旧占比排的，记录不能改成新占比。"""
    db = ReportDB(str(tmp_path))
    db.insert_photo({"filename": "OLD", "original_path": "OLD.NEF", "current_path": "OLD.NEF", "has_bird": 0, "rating": -1})
    db.set_meta("v2_aesthetics_weight", "35")
    db.close()
    out = _finish_batch(tmp_path, monkeypatch, 75, incremental=True)
    assert out["meta"] == "35"
    assert out["formula"] is None  # 旧照片仍是旧算法的星级 / older stars keep the older formula


def test_incremental_run_without_older_photos_records_the_share(tmp_path, monkeypatch):
    """文件夹里没有旧照片时，这批就是全部，占比要记下来。"""
    assert _finish_batch(tmp_path, monkeypatch, 75, incremental=True)["meta"] == "75"


def test_failing_to_record_the_share_does_not_lose_the_stars(tmp_path, monkeypatch):
    """占比只用于提示，写不进去不能中断整批。"""
    def locked(self, key, value):
        raise sqlite3.OperationalError("database is locked")

    monkeypatch.setattr(ReportDB, "set_meta", locked)
    out = _finish_batch(tmp_path, monkeypatch, 0)
    assert out["stars"] == {"SHARP": 3, "NOTOPIQ": 3, "PRETTY": 2}


def _overall_scores(folder: Path) -> Dict[str, float]:
    with sqlite3.connect(folder / ".superpicky" / "report.db") as con:
        return dict(con.execute("SELECT filename, overall_score FROM photos"))


def test_overall_score_is_saved_for_ranked_photos_only(tmp_path, monkeypatch):
    """
    批末排名用的综合分写进 report.db，外壳按它排序（issue #210）；没参加排名的照片为空。

    The score behind "#1 of 14" is saved so the shell can sort by it; photos that
    were gated out never got one.
    """
    out = _finish_batch(tmp_path, monkeypatch, 35)
    scores = _overall_scores(tmp_path)
    assert scores["SHARP"] is None  # 美学分低于门槛 / below the aesthetics gate
    assert scores["PRETTY"] is not None and scores["NOTOPIQ"] is not None
    best, other = sorted(("PRETTY", "NOTOPIQ"), key=lambda k: -scores[k])
    assert out["stars"][best] > out["stars"][other]


def test_a_new_cull_clears_the_old_overall_score(tmp_path, monkeypatch):
    """重新选片时先清掉旧分数，没进排名的照片不会留着上次的。"""
    proc = _processor(tmp_path, monkeypatch, "v2", 35)
    proc.report_db = ReportDB(str(tmp_path))
    proc.report_db.insert_photo({"filename": "A", "overall_score": 0.9})
    proc._update_csv_keypoint_data("A", 80.0, True, True, 0.9, 0.9, 0.9, 5.0, 0)
    proc.report_db.close()
    assert _overall_scores(tmp_path) == {"A": None}
