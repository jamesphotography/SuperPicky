#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
report_db 鸟框列 bird_bbox 单测。
report_db bird_bbox column tests.

bird_bbox 是 YOLO 选中那只鸟的框，文本 "x,y,w,h,W,H"：框按检测图宽高归一化（0-1，
4 位小数），W,H 为检测图像素尺寸。外部程序（如 Birdsville）用它从原片裁出干净的鸟图。
bird_bbox is the chosen bird's YOLO box as "x,y,w,h,W,H": normalized to the detection
image (0-1, 4 decimals) plus that image's pixel size, so other apps can crop a clean bird.
"""
from tools.report_db import ReportDB, format_bird_bbox


def test_format_normalizes_and_clamps():
    assert format_bird_bbox(100, 50, 200, 100, 1000, 500) == "0.1000,0.1000,0.2000,0.2000,1000,500"
    # 超出图像的框被裁到 0-1 / boxes past the edge are clamped
    assert format_bird_bbox(-10, 0, 2000, 500, 1000, 500) == "0.0000,0.0000,1.0000,1.0000,1000,500"


def test_format_rejects_bad_input():
    assert format_bird_bbox(0, 0, 0, 10, 100, 100) is None
    assert format_bird_bbox(0, 0, 10, 10, 0, 100) is None
    assert format_bird_bbox(None, 0, 10, 10, 100, 100) is None


def test_column_round_trip(tmp_path):
    db = ReportDB(str(tmp_path))
    cols = [r[1] for r in db._conn.execute("PRAGMA table_info(photos)")]
    assert "bird_bbox" in cols
    db.insert_photo({"filename": "_Z9W0001", "has_bird": "yes",
                     "bird_bbox": "0.5123,0.4200,0.0900,0.1100,1024,682"})
    row = db._conn.execute("SELECT bird_bbox FROM photos WHERE filename='_Z9W0001'").fetchone()
    assert row[0] == "0.5123,0.4200,0.0900,0.1100,1024,682"
    # 重跑判为无鸟时清空 / a re-run that finds no bird clears it
    db.insert_photo({"filename": "_Z9W0001", "has_bird": "no", "bird_bbox": None})
    row = db._conn.execute("SELECT bird_bbox FROM photos WHERE filename='_Z9W0001'").fetchone()
    assert row[0] is None
    db.close()


def test_old_db_gets_column(tmp_path):
    """二次打开幂等，列只有一个 / reopening is idempotent."""
    d = str(tmp_path)
    ReportDB(d).close()
    db = ReportDB(d)
    cols = [r[1] for r in db._conn.execute("PRAGMA table_info(photos)")]
    assert cols.count("bird_bbox") == 1
    db.close()
