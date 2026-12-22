# -*- coding: utf-8 -*-
"""
`log DIR`（读回上次处理日志）与 `telemetry`（匿名统计）两个引擎命令的测试。

Tests for the engine's `log DIR` (previous processing log) and `telemetry` commands.
"""
import io
import json
from pathlib import Path
from typing import Any, Dict, List

import pytest

import superpicky_cli


def _run(*argv: str) -> tuple:
    out = io.StringIO()
    code = superpicky_cli._main_inner(list(argv), out)
    events: List[Dict[str, Any]] = [json.loads(x) for x in out.getvalue().splitlines() if x.strip()]
    return code, events


def _logs(events: List[Dict[str, Any]]) -> List[tuple]:
    return [(e["level"], e["message"]) for e in events if e["event"] == "log"]


def test_log_replays_previous_run_with_levels(tmp_path: Path) -> None:
    folder = tmp_path / "白鹭 1"
    folder.mkdir()
    (folder / "superpicky.log").write_text(
        "[2026-12-01 10:00:00] 开始处理\n"
        "[2026-12-01 10:00:01] ⚠️ 显存不足\n"
        "[2026-12-01 10:00:02] ❌ 读取失败\n"
        "[2026-12-01 10:00:03] ✅ 完成\n"
        "[2026-12-01 10:00:04] DEBUG YOLO no_bird\n",
        encoding="utf-8")
    code, events = _run("log", str(folder), "--jsonl")
    assert code == 0
    lines = _logs(events)
    assert "superpicky.log" in lines[0][1]                       # 开头说明来源 / header
    assert lines[1:-1] == [
        ("info", "10:00:00 开始处理"),
        ("warning", "10:00:01 ⚠️ 显存不足"),
        ("error", "10:00:02 ❌ 读取失败"),
        ("success", "10:00:03 ✅ 完成"),
    ]
    assert events[-1]["event"] == "done" and events[-1]["status"] == "ok"


def test_log_says_how_many_lines_were_left_out(tmp_path: Path) -> None:
    (tmp_path / "superpicky.log").write_text(
        "".join(f"[2026-12-01 10:00:00] line {i}\n" for i in range(5000)), encoding="utf-8")
    _, events = _run("log", str(tmp_path), "--jsonl")
    lines = _logs(events)
    assert len(lines) < 2200
    assert any("2920" in m for _, m in lines)                    # 5000 - 80 - 2000
    assert any(m.endswith("line 4999") for _, m in lines)


def test_log_without_a_log_file_is_an_empty_success(tmp_path: Path) -> None:
    code, events = _run("log", str(tmp_path), "--jsonl")
    assert code == 0 and _logs(events) == []
    assert events[-1]["status"] == "ok"
    assert list(tmp_path.iterdir()) == []                        # 只读 / read-only


def test_new_commands_are_reported_as_capabilities() -> None:
    out = io.StringIO()
    superpicky_cli._main_inner(["version", "--json"], out)
    assert {"log", "telemetry"} <= set(json.loads(out.getvalue())["capabilities"])


@pytest.fixture
def telemetry(monkeypatch, tmp_path):
    """隔离设置与状态文件，网络请求换成记录 / Isolated config; requests are recorded, never sent."""
    from advanced_config import AdvancedConfig
    from app_user_stat import telemetry as tm

    cfg = AdvancedConfig(str(tmp_path / "advanced_config.json"))
    monkeypatch.setattr("advanced_config.get_advanced_config", lambda: cfg)
    monkeypatch.setattr(tm, "_get_config_dir", lambda: tmp_path)
    sent: List[Dict[str, Any]] = []

    class _Resp:
        status = 204

        def __enter__(self):
            return self

        def __exit__(self, *exc):
            return False

    def fake_urlopen(req, timeout=None):
        sent.append(json.loads(req.data))
        return _Resp()

    monkeypatch.setattr(tm.request, "urlopen", fake_urlopen)
    return cfg, sent


def _result(events: List[Dict[str, Any]]) -> Dict[str, Any]:
    return next(e for e in events if e["event"] == "result")


def test_ping_sends_once_and_waits_for_the_answer(telemetry) -> None:
    _, sent = telemetry
    code, events = _run("telemetry", "ping", "--jsonl")
    assert code == 0 and _result(events)["sent"] is True
    assert sent[0]["events"] == ["install", "app_start", "heartbeat_weekly"]
    _run("telemetry", "ping", "--jsonl")
    assert sent[1]["events"] == ["app_start"]


def test_turned_off_means_no_request_at_all(telemetry) -> None:
    cfg, sent = telemetry
    _, events = _run("telemetry", "off", "--jsonl")
    assert _result(events)["enabled"] is False
    assert json.loads(Path(cfg.config_file).read_text(encoding="utf-8"))["telemetry_enabled"] is False
    _, events = _run("telemetry", "ping", "--jsonl")
    assert _result(events) == {"event": "result", "enabled": False, "sent": False}
    assert sent == []
    _, events = _run("telemetry", "on", "--jsonl")
    assert _result(events)["enabled"] is True
    _, events = _run("telemetry", "status", "--jsonl")
    assert _result(events)["enabled"] is True
    assert sent == []


def test_completion_sound_is_a_public_setting() -> None:
    from core.settings_schema import SECTIONS

    assert "completion_sound_enabled" in {f.key for s in SECTIONS for f in s.fields}


def test_opt_out_that_cannot_be_saved_is_an_error(telemetry, monkeypatch) -> None:
    """存不下「关闭」却报成功，下次启动仍会上报 / An unsaved opt-out must not look done."""
    cfg, _ = telemetry
    monkeypatch.setattr(cfg, "save", lambda: False)
    code, events = _run("telemetry", "off", "--jsonl")
    assert code == 1
    assert not any(e["event"] == "result" for e in events)
    assert any(e["event"] == "error" and e["fatal"] for e in events)
    assert events[-1]["status"] == "failed"
