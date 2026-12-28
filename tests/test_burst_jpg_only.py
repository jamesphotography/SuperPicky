# -*- coding: utf-8 -*-
"""
只拍 JPG 的文件夹也要做连拍检测的回归测试。

背景：早期连拍检测只收 raw_dict 里的照片，JPG 全在 jpg_dict，于是只拍 JPG 的
文件夹（如 Nikon Z50II 30 张/秒 JPG 连拍）永远分不出连拍组，report.db 的
burst_id 全空，浏览器显示「当前阈值下未检测到连拍」。现在检测的输入是
burst_candidates(raw_dict, jpg_dict)：RAW（含按 RAW 处理的 HEIF）加上没有同名
RAW 的 JPG；RAW+JPG 同名的一对只算一张。

Regression tests for burst detection in JPG-only folders. Early burst
detection used only raw_dict, so a folder of JPGs (e.g. a Nikon Z50II shooting
30 fps JPG) never got burst groups. Detection now takes
burst_candidates(raw_dict, jpg_dict): RAW (incl. HEIF processed as RAW) plus
JPGs without a same-name RAW; a RAW+JPG pair counts once.
"""
import os

from core.incremental_cull import scan_root_photos
from core.photo_processor import burst_candidates


def _touch(d: str, *names: str) -> None:
    """
    在目录里建空文件。

    参数:
    d (str): 目录
    names (str): 文件名（含扩展名）

    Create empty files in a directory.
    """
    for name in names:
        with open(os.path.join(d, name), "wb"):
            pass


def _candidates(d: str) -> dict:
    """
    按引擎的真实扫描得到连拍检测的照片表。

    参数:
    d (str): 目录

    返回:
    dict: {前缀: 扩展名}

    Burst-detection candidates from the engine's real root scan.
    """
    scan = scan_root_photos(d)
    return burst_candidates(scan.raw_dict, scan.jpg_dict)


def test_jpg_only_folder_feeds_every_jpg_to_burst_detection(tmp_path):
    """
    只有 JPG 时每张都参加检测（过去是 0 张）。
    In a JPG-only folder every JPG is a candidate (it used to be none).
    """
    d = str(tmp_path)
    _touch(d, "DSC_0001.JPG", "DSC_0002.JPG", "DSC_0003.jpg", "DSC_0004.JPG")
    assert _candidates(d) == {
        "DSC_0001": ".JPG", "DSC_0002": ".JPG", "DSC_0003": ".jpg", "DSC_0004": ".JPG",
    }


def test_raw_plus_jpg_pair_counts_once_as_raw(tmp_path):
    """
    RAW+JPG 同名只算 RAW 一张，否则同一帧会被当成两张、间隔为 0 的连拍。
    A RAW+JPG pair counts once, as its RAW; otherwise one frame would become a
    zero-gap "burst" of two.
    """
    d = str(tmp_path)
    _touch(d, "A.NEF", "A.JPG", "B.NEF", "B.JPG", "C.JPG")
    assert _candidates(d) == {"A": ".NEF", "B": ".NEF", "C": ".JPG"}


def test_raw_only_folder_is_unchanged(tmp_path):
    """
    只有 RAW 时与过去一致。
    A RAW-only folder gives the same candidates as before.
    """
    d = str(tmp_path)
    _touch(d, "A.NEF", "B.CR3", "C.ARW")
    scan = scan_root_photos(d)
    assert burst_candidates(scan.raw_dict, scan.jpg_dict) == scan.raw_dict


def test_heif_with_same_name_jpg_counts_once(tmp_path):
    """
    HEIF 按 RAW 处理时，同名 JPG 不再重复参加检测。
    A HEIF processed as RAW is not doubled by a same-name JPG.
    """
    d = str(tmp_path)
    _touch(d, "IMG_1.HEIC", "IMG_1.JPG", "IMG_2.JPG")
    cands = _candidates(d)
    assert set(cands) == {"IMG_1", "IMG_2"}
    assert cands["IMG_1"].lower() == ".heic"
