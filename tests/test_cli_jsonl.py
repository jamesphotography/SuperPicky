#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
CLI `--cli` 分派、`version --json`、`process --jsonl` 与 stdin 取消回归测试。
Regression tests for `--cli` dispatch, `version --json`, `process --jsonl`, and stdin cancel.
"""

from __future__ import annotations

import io
import json
import subprocess
import sys
import threading
from pathlib import Path
from typing import Any, Dict, List
from unittest.mock import patch

import pytest

REPO_ROOT = Path(__file__).resolve().parent.parent


def test_jsonl_emitter_throttle_and_done_idempotent() -> None:
    """progress 最多每秒 10 条，done 幂等且仅发送一次 / Throttle progress and keep done idempotent."""
    from tools.jsonl_events import JsonlEmitter

    now = [100.0]
    buf = io.StringIO()
    emitter = JsonlEmitter(buf, min_progress_interval=0.1, clock=lambda: now[0])

    emitter.emit_start("4.6.5", "/tmp/photos", 10)
    assert emitter.emit_progress(1, 10, "a.NEF", "detect") is True
    # 20ms later with same stage: throttled
    now[0] += 0.02
    assert emitter.emit_progress(2, 10, "b.NEF", "detect") is False
    # 100ms later: emitted
    now[0] += 0.1
    assert emitter.emit_progress(3, 10, "c.NEF", "detect") is True
    # Stage change bypasses throttle
    now[0] += 0.01
    assert emitter.emit_progress(3, 10, "c.NEF", "write") is True
    # Final item bypasses throttle
    assert emitter.emit_progress(10, 10, "j.NEF", "write") is True
    # UTF-8 Chinese filename
    emitter.emit_warning("测试警告", file="翠鸟.NEF")
    emitter.emit_error("单张失败", fatal=False, file="坏图.NEF")
    assert emitter.emit_done("ok", report_db="/tmp/photos/.superpicky/report.db", summary={"total": 10, "picked": 3}) is True
    assert emitter.emit_done("failed") is False
    assert emitter.done_emitted is True

    lines = [json.loads(line) for line in buf.getvalue().splitlines()]
    assert lines[0] == {"event": "start", "api": 1, "version": "4.6.5", "dir": "/tmp/photos", "total": 10}
    progress_events = [e for e in lines if e["event"] == "progress"]
    assert len(progress_events) == 4
    assert progress_events[0]["current"] == "a.NEF"
    assert progress_events[2]["stage"] == "write"
    assert lines[-1]["event"] == "done"
    assert lines[-1]["status"] == "ok"
    assert lines[-1]["summary"]["picked"] == 3


def test_stdin_cancel_listener_on_cancel_and_eof() -> None:
    """stdin 收到 cancel 行或 EOF 时触发取消回调 / Trigger callback on cancel line or EOF."""
    from tools.jsonl_events import start_stdin_cancel_listener

    cancelled = threading.Event()
    stop1 = start_stdin_cancel_listener(cancelled.set, stream=io.StringIO("ignore\ncancel\n"))
    assert cancelled.wait(timeout=2.0)
    stop1.set()

    cancelled_eof = threading.Event()
    stop2 = start_stdin_cancel_listener(cancelled_eof.set, stream=io.StringIO(""))
    assert cancelled_eof.wait(timeout=2.0)
    stop2.set()


def test_version_json_cli_and_main_dispatch() -> None:
    """`main.py --cli version --json` 输出合法 JSON 且 api==1 / Dispatch version --json."""
    proc = subprocess.run(
        [sys.executable, str(REPO_ROOT / "engine_main.py"), "--cli", "version", "--json"],
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=20,
        cwd=str(REPO_ROOT),
    )
    assert proc.returncode == 0, proc.stderr
    lines = [line for line in proc.stdout.splitlines() if line.strip()]
    assert len(lines) == 1
    payload = json.loads(lines[0])
    assert payload["api"] == 1
    assert isinstance(payload["version"], str) and payload["version"]
    assert "process" in payload["capabilities"]
    assert "resume" in payload["capabilities"]


def test_process_jsonl_missing_dir_emits_done_failed(tmp_path: Path) -> None:
    """不存在的目录在 --jsonl 模式下也必须发 done(failed) / Missing dir still emits done(failed)."""
    missing = tmp_path / "does-not-exist"
    proc = subprocess.run(
        [sys.executable, str(REPO_ROOT / "superpicky_cli.py"), "process", str(missing), "--jsonl"],
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=20,
        cwd=str(REPO_ROOT),
    )
    assert proc.returncode == 1
    events = [json.loads(line) for line in proc.stdout.splitlines() if line.strip()]
    assert events[-1]["event"] == "done"
    assert events[-1]["status"] == "failed"


def test_stdin_eof_cancels_only_when_stdin_is_a_pipe() -> None:
    """
    EOF 只在 stdin 是管道时代表「调用方已退出」→ 取消；stdin 接 /dev/null（定时任务、
    不接 stdin 的调用方、部分 agent 工具）时 EOF 是常态，不能把任务取消掉。
    EOF means "the caller is gone" only on a pipe; with stdin on /dev/null EOF is
    the normal state and must not cancel the run.
    """
    import os
    from tools.jsonl_events import start_stdin_cancel_listener

    read_fd, write_fd = os.pipe()
    os.close(write_fd)  # 调用方退出、管道断开 / the caller exits, the pipe breaks
    pipe_reader = os.fdopen(read_fd, "r", encoding="utf-8")
    cancelled_pipe = threading.Event()
    stop_pipe = start_stdin_cancel_listener(cancelled_pipe.set, stream=pipe_reader)
    assert cancelled_pipe.wait(timeout=2.0)
    stop_pipe.set()
    pipe_reader.close()

    with open(os.devnull, "r", encoding="utf-8") as devnull:
        cancelled_null = threading.Event()
        stop_null = start_stdin_cancel_listener(cancelled_null.set, stream=devnull)
        assert not cancelled_null.wait(timeout=0.5)
        stop_null.set()


def test_cancel_before_process_starts_is_not_lost(tmp_path: Path) -> None:
    """
    stdin 监听在 process() 之前启动；那段时间里收到的取消不能被 process() 开头的复位抹掉。
    The stdin listener starts before process(); a cancel arriving in between
    must survive process()'s own reset.
    """
    from tools.cli_processor import CLIProcessingPaused, CLIProcessor
    from core.photo_processor import ProcessingCancelled, ProcessingResult

    processor = CLIProcessor(dir_path=str(tmp_path), verbose=False)
    seen: List[bool] = []

    def fake_core_process(*_args: Any, **_kwargs: Any) -> ProcessingResult:
        # 与真实核心一致：在安全边界看到停止请求就抛 ProcessingCancelled
        # Like the real core: raise ProcessingCancelled at a safe boundary
        stop = processor.processor._should_stop()
        seen.append(stop)
        if stop:
            raise ProcessingCancelled()
        return ProcessingResult(stats={"total": 0})

    processor.request_stop()
    with patch.object(processor.processor, "process", side_effect=fake_core_process):
        with pytest.raises(CLIProcessingPaused):
            processor.process(organize_files=False, cleanup_temp=False)

    assert seen == [True]


def test_process_jsonl_always_emits_done_on_ok_paused_and_exception(tmp_path: Path) -> None:
    """正常完成、暂停、异常三种路径都发出合法 JSONL 且以 done 收尾 / Done emitted on every exit path."""
    import superpicky_cli
    from tools.cli_processor import CLIProcessingPaused

    def _run_with_side_effect(side_effect: Any) -> tuple[int, List[Dict[str, Any]]]:
        captured = io.StringIO()

        class FakeProcessor:
            def __init__(self, dir_path: str, verbose: bool = True, settings: Any = None, jsonl_emitter: Any = None) -> None:
                self._emitter = jsonl_emitter

            def request_stop(self) -> None:
                pass

            def process(self, organize_files: bool = True, cleanup_temp: bool = True, *, resume: bool = False,
                        incremental: bool = False) -> Dict[str, Any]:
                if self._emitter is not None:
                    self._emitter.emit_start("4.6.5", str(tmp_path), 2)
                    self._emitter.emit_progress(1, 2, "A.NEF", "detect", force=True)
                if callable(side_effect):
                    return side_effect()
                raise side_effect

        with (
            patch("tools.cli_processor.CLIProcessor", FakeProcessor),
            patch("tools.jsonl_events.ensure_cli_stdio", return_value=captured),
            patch("tools.jsonl_events.start_stdin_cancel_listener", return_value=threading.Event()),
        ):
            code = superpicky_cli.main(["process", str(tmp_path), "--jsonl", "--no-organize"])
        events = [json.loads(line) for line in captured.getvalue().splitlines() if line.strip()]
        return code, events

    code_ok, ev_ok = _run_with_side_effect(lambda: {"total": 2, "star_3": 1, "star_2": 0, "star_0": 1, "no_bird": 0, "failed": 0})
    assert code_ok == 0
    assert ev_ok[0]["event"] == "start"
    assert ev_ok[-1]["event"] == "done"
    assert ev_ok[-1]["status"] == "ok"
    # 原有四项不变；12-18 起还有 stars / no_bird / flying / bursts / elapsed_sec（见 test_cli_log_events）
    # The original four fields are unchanged; the breakdown fields were added on 2026-12-18.
    summary = ev_ok[-1]["summary"]
    assert {k: summary[k] for k in ("total", "picked", "rejected", "failed")} == \
        {"total": 2, "picked": 1, "rejected": 1, "failed": 0}

    code_paused, ev_paused = _run_with_side_effect(CLIProcessingPaused(checkpoint_available=True))
    assert code_paused == 130
    assert ev_paused[-1]["event"] == "done"
    assert ev_paused[-1]["status"] == "paused"

    code_err, ev_err = _run_with_side_effect(RuntimeError("boom"))
    assert code_err == 1
    assert ev_err[-1]["event"] == "done"
    assert ev_err[-1]["status"] == "failed"
