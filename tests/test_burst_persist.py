# -*- coding: utf-8 -*-
"""
连拍分组写入 report.db 的回归测试。

背景：引擎在选片时检测连拍（评星的「连拍组内三星封顶」靠它），但过去从不把分组
写进 report.db 的 burst_id / burst_position——只有旧浏览器打开时按 burst_NNN
目录反推。结果「不整理」模式（Birdsville 默认）库里永远没有分组，Birdsville
无法按 burst_id 堆叠，完成统计的「连拍组」也是 0。现在约定：分组只由引擎决定，
处理结束时写库；整不整理都写，所有检测到的组都写；Birdsville 与旧浏览器只读。

Regression tests for persisting burst groups to report.db. The engine detects
bursts while culling (the per-burst 3-star cap depends on them) but never wrote
burst_id / burst_position; only the old browser derived them from burst_NNN
folders, so in no-organize mode (Birdsville's default) the database had no
groups at all. The engine is now the single source: it writes every detected
group at the end of a run, organized or not; viewers only read.
"""
import pytest
import os
import types

from core.photo_processor import PhotoProcessor, burst_db_updates
from tools.report_db import ReportDB


def _fp(d: str, name: str) -> str:
    """
    拼出测试照片的绝对路径。

    参数:
    d (str): 目录
    name (str): 文件名（含扩展名）

    返回:
    str: 绝对路径

    Build a test photo's absolute path.
    """
    return os.path.join(d, name)


def test_burst_db_updates_keys_by_prefix_and_skips_singletons(tmp_path):
    """
    burst_map 的 0（非连拍）不写；键是 report.db 的 filename（无扩展名前缀）。
    Group id 0 (not a burst) is skipped; keys are report.db filenames (prefixes).
    """
    d = str(tmp_path)
    burst_map = {
        _fp(d, "A1.NEF"): 1, _fp(d, "A2.NEF"): 1,
        _fp(d, "B1.NEF"): 2,
        _fp(d, "X.NEF"): 0,
    }
    positions = {_fp(d, "A1.NEF"): 1, _fp(d, "A2.NEF"): 2, _fp(d, "B1.NEF"): 1}
    assert burst_db_updates(burst_map, positions) == {
        "A1": (1, 1), "A2": (1, 2), "B1": (2, 1),
    }


def _db_with(d: str, names: list) -> ReportDB:
    """
    建一个含给定照片记录的临时 report.db。

    参数:
    d (str): 批处理目录
    names (list): 照片文件名前缀列表

    返回:
    ReportDB: 打开的数据库

    Create a temporary report.db holding the given photos.
    """
    db = ReportDB(d)
    for n in names:
        db.insert_photo({"filename": n, "original_path": n + ".NEF",
                         "current_path": n + ".NEF", "rating": 1})
    return db


def test_persist_writes_groups_and_counts_them(tmp_path):
    """
    处理结束写库：写入组号与组内位置，stats['burst_detected'] 记组数。
    The end-of-run write stores ids and positions and counts the groups.
    """
    d = str(tmp_path)
    db = _db_with(d, ["A1", "A2", "A3", "A4", "S"])
    try:
        fake = types.SimpleNamespace(
            report_db=db, dir_path=d, _incremental_mode=False, stats={},
            burst_map={_fp(d, f"A{i}.NEF"): 1 for i in range(1, 5)},
            burst_positions={_fp(d, f"A{i}.NEF"): i for i in range(1, 5)},
        )
        fake.burst_map[_fp(d, "S.NEF")] = 0
        PhotoProcessor._persist_burst_groups(fake)

        rows = {r["filename"]: r for r in db.get_all_photos()}
        assert [(rows[f"A{i}"]["burst_id"], rows[f"A{i}"]["burst_position"])
                for i in range(1, 5)] == [(1, 1), (1, 2), (1, 3), (1, 4)]
        assert rows["S"]["burst_id"] is None
        assert fake.stats["burst_detected"] == 1
    finally:
        db.close()


def test_full_run_clears_stale_groups_incremental_keeps_them(tmp_path):
    """
    整批重跑先清掉旧分组（不留上一轮的残组）；增量选片保留旧组只追加新组。
    A full run clears stale groups first; incremental culling keeps old groups.
    """
    d = str(tmp_path)
    db = _db_with(d, ["OLD1", "OLD2", "N1", "N2"])
    try:
        db.update_burst_ids({"OLD1": (1, 1), "OLD2": (1, 2)})
        new_map = {_fp(d, "N1.NEF"): 2, _fp(d, "N2.NEF"): 2}
        new_pos = {_fp(d, "N1.NEF"): 1, _fp(d, "N2.NEF"): 2}

        inc = types.SimpleNamespace(report_db=db, dir_path=d, _incremental_mode=True,
                                    stats={}, burst_map=new_map, burst_positions=new_pos)
        PhotoProcessor._persist_burst_groups(inc)
        rows = {r["filename"]: r["burst_id"] for r in db.get_all_photos()}
        assert rows == {"OLD1": 1, "OLD2": 1, "N1": 2, "N2": 2}

        full = types.SimpleNamespace(report_db=db, dir_path=d, _incremental_mode=False,
                                     stats={}, burst_map=new_map, burst_positions=new_pos)
        PhotoProcessor._persist_burst_groups(full)
        rows = {r["filename"]: r["burst_id"] for r in db.get_all_photos()}
        assert rows == {"OLD1": None, "OLD2": None, "N1": 2, "N2": 2}
    finally:
        db.close()


def test_cli_summary_bursts_uses_detected_groups():
    """
    命令行完成摘要的 bursts 用检测写库的组数，不再只数整理时建了目录的组。
    The CLI done summary reports detected groups, not only folder-filed ones.
    """
    from superpicky_cli import _build_jsonl_summary

    s = _build_jsonl_summary({"total": 10, "burst_detected": 3, "burst_groups": 1})
    assert s["bursts"] == 3




def test_flat_layout_never_moves_files():
    """
    「平铺」时即使调用方要求整理也不搬文件；其余布局听调用方的。
    With the flat layout nothing is moved even if asked; other layouts follow the caller.
    """
    for layout, requested, expected in (
        ("flat", True, False), ("species-first", True, True),
        ("rating-first", True, True), ("species-first", False, False),
    ):
        fake = types.SimpleNamespace(config=types.SimpleNamespace(folder_layout=layout))
        assert PhotoProcessor._organizes(fake, requested) is expected


@pytest.mark.parametrize("auto_identify, organize, expected", [
    (True, True, "cli.yes|advanced_settings.folder_layout_species_first"),
    (False, True, "cli.no|advanced_settings.folder_layout_species_first"),
    (False, False, "cli.no|advanced_settings.folder_layout_flat"),
])
def test_log_says_whether_bird_id_is_on(auto_identify: bool, organize: bool, expected: str) -> None:
    """日志开头写明有没有开识鸟、怎么分文件夹 / The log states Bird ID and layout."""
    from types import SimpleNamespace

    from core.photo_processor import PhotoProcessor

    lines: list[str] = []
    fake = SimpleNamespace(
        config=SimpleNamespace(folder_layout="species-first"),
        settings=SimpleNamespace(auto_identify=auto_identify),
        i18n=SimpleNamespace(t=lambda key, **kw: f"{kw['birdid']}|{kw['layout']}" if kw else key),
        _log=lines.append,
    )
    PhotoProcessor._log_run_options(fake, organize)
    assert lines == [expected]
