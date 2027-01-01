#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
report_db 鸟头位置列 bird_head 单测。
report_db bird_head column tests.

bird_head 是鸟头的位置，文本 "x,y" 或 "x,y,bx,by"（眼、喙），与 bird_bbox 同一画面、归一化 0-1。
外壳的网格用它把裁剪构图对准鸟头。
bird_head is where the head is: "x,y" or "x,y,bx,by" (eye, beak), normalized to the same
frame as bird_bbox. The shell frames its grid crops with it.
"""
import inspect

from core import photo_processor
from tools.report_db import ReportDB, format_bird_head


def test_eye_and_beak():
    assert format_bird_head((100, 50), (150, 60), 1000, 500) == "0.1000,0.1000,0.1500,0.1200"


def test_eye_only_and_beak_only():
    assert format_bird_head((100, 50), None, 1000, 500) == "0.1000,0.1000"
    # 只看得见喙：喙就是头的位置，朝向未知 / only the beak: it marks the head, facing unknown
    assert format_bird_head(None, (150, 60), 1000, 500) == "0.1500,0.1200"


def test_nothing_visible_or_bad_size():
    assert format_bird_head(None, None, 1000, 500) is None
    assert format_bird_head((1, 1), None, 0, 500) is None


def test_points_are_clamped():
    assert format_bird_head((-5, 600), None, 1000, 500) == "0.0000,1.0000"


def test_column_round_trip_and_clear(tmp_path):
    db = ReportDB(str(tmp_path))
    try:
        db.insert_photo({"filename": "A", "has_bird": "yes"})
        db.update_photo("A", {"bird_head": "0.1000,0.2000"})
        read = "SELECT bird_head FROM photos WHERE filename='A'"
        assert db._conn.execute(read).fetchone()[0] == "0.1000,0.2000"
        # 重跑没找到头时清空，不留旧位置 / a re-run without a head clears the old point
        db.update_photo("A", {"bird_head": None})
        assert db._conn.execute(read).fetchone()[0] is None
    finally:
        db.close()


def test_processor_writes_head():
    """选片写库时带上 bird_head / the culling pipeline stores bird_head."""
    captured = {}

    class DB:
        def update_photo(self, name, data):
            captured[name] = data

    p = photo_processor.PhotoProcessor.__new__(photo_processor.PhotoProcessor)
    p.report_db = DB()
    args = dict(head_sharpness=1.0, has_visible_eye=True, has_visible_beak=True, left_eye_vis=1.0,
                right_eye_vis=0.0, beak_vis=1.0, nima=5.0, rating=2, bird_head="0.1000,0.2000")
    p._update_csv_keypoint_data("A", **args)
    assert captured["A"]["bird_head"] == "0.1000,0.2000"
    src = inspect.getsource(photo_processor)
    assert "bird_head=yolo_item.get('bird_head')" in src
