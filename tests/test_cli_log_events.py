# -*- coding: utf-8 -*-
"""
命令行选片 --jsonl 的日志事件与完成统计测试。

Birdsville 的日志区要看到和旧主窗口一样的处理日志：普通与成功日志发 ``log`` 事件，
警告与错误仍走已有的 ``warning`` / ``error``（不重复发）。完成面板要的几星各多少、
无鸟、飞鸟、连拍组数、耗时在 ``done.summary`` 里补齐，原有四个字段不变。

Tests for the --jsonl log events and the completed-run summary.
"""
import io
import json

import pytest


class _Collect(io.StringIO):
    def events(self):
        return [json.loads(ln) for ln in self.getvalue().splitlines() if ln.strip()]


@pytest.fixture
def processor(monkeypatch):
    import tools.cli_processor as cp
    from tools.jsonl_events import JsonlEmitter

    monkeypatch.setattr(cp, "log_message", lambda *a, **k: None)
    stream = _Collect()
    proc = cp.CLIProcessor.__new__(cp.CLIProcessor)
    proc._jsonl_emitter = JsonlEmitter(stream)
    proc.verbose = False
    proc.dir_path = "/tmp/none"
    return proc, stream


def test_info_and_success_become_log_events(processor) -> None:
    proc, stream = processor
    proc._log("[1/3] a.NEF ⭐⭐⭐", "info")
    proc._log("连拍完成", "success")
    proc._log("磁盘快满了", "warning")
    proc._log("ExifTool 写入失败", "error")
    ev = stream.events()
    assert ev[0] == {"event": "log", "level": "info", "message": "[1/3] a.NEF ⭐⭐⭐"}
    assert ev[1] == {"event": "log", "level": "success", "message": "连拍完成"}
    assert ev[2]["event"] == "warning" and ev[2]["message"] == "磁盘快满了"
    assert ev[3]["event"] == "error" and ev[3]["fatal"] is False
    assert len(ev) == 4


def test_unknown_level_is_info(processor) -> None:
    proc, stream = processor
    proc._log("hello", "debug")
    assert stream.events() == [{"event": "log", "level": "info", "message": "hello"}]


def test_summary_keeps_old_fields_and_adds_breakdown() -> None:
    from superpicky_cli import _build_jsonl_summary

    stats = {"total": 10, "star_3": 2, "star_2": 3, "star_1": 1, "star_0": 2, "no_bird": 2,
             "failed": 0, "flying": 4, "burst_groups": 1, "total_time": 12.6}
    s = _build_jsonl_summary(stats)
    assert {k: s[k] for k in ("total", "picked", "rejected", "failed")} == \
        {"total": 10, "picked": 5, "rejected": 4, "failed": 0}
    assert s["stars"] == {"3": 2, "2": 3, "1": 1, "0": 2}
    assert s["no_bird"] == 2 and s["flying"] == 4 and s["bursts"] == 1
    assert s["elapsed_sec"] == 13


def test_summary_reports_no_picks_as_zero() -> None:
    """一张精选都没有就是 0，不能拿 2★+3★ 之和充数 / No picks is 0, not the 2★+3★ total."""
    from superpicky_cli import _build_jsonl_summary

    assert _build_jsonl_summary({"total": 9, "star_3": 4, "star_2": 5, "picked": 0})["picked"] == 0


def test_summary_tolerates_missing_stats() -> None:
    from superpicky_cli import _build_jsonl_summary

    s = _build_jsonl_summary({})
    assert s["stars"] == {"3": 0, "2": 0, "1": 0, "0": 0}
    assert s["elapsed_sec"] == 0
