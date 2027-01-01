#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Windows 断管（OSError: [Errno 22] Invalid argument）与异常堆栈日志回归测试。
Regression tests for broken-pipe stderr protection (including Windows Errno 22)
and full traceback logging on unexpected EngineServer errors.
"""

from __future__ import annotations

import errno
import io
import json
import sys
from pathlib import Path
from typing import Any, Dict, List

import pytest

REPO_ROOT = Path(__file__).resolve().parent.parent
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))


class _FailingWriteStream:
    """
    模拟在写入或刷新时抛出指定异常的文本流。

    Mock text stream that raises a configured exception on write/writelines/flush.
    """

    def __init__(self, exc: BaseException) -> None:
        self._exc = exc
        self.write_calls = 0
        self.flush_calls = 0
        self.encoding = "utf-8"

    def write(self, data: str) -> int:
        self.write_calls += 1
        raise self._exc

    def writelines(self, lines) -> None:
        self.write_calls += 1
        raise self._exc

    def flush(self) -> None:
        self.flush_calls += 1
        raise self._exc

    def fileno(self) -> int:
        return 2


def test_is_broken_pipe_error_cross_platform() -> None:
    """
    验证跨平台断管识别：POSIX 识别 EPIPE/BrokenPipeError，Windows 额外识别 EINVAL(22) 与 winerror 109/232。
    Verify cross-platform broken-pipe detection (EPIPE everywhere, plus EINVAL/winerror 109/232 on Windows).
    """
    from tools.jsonl_events import is_broken_pipe_error

    assert is_broken_pipe_error(BrokenPipeError(), platform_name="darwin") is True
    assert is_broken_pipe_error(OSError(errno.EPIPE, "Broken pipe"), platform_name="darwin") is True

    win_einval = OSError(errno.EINVAL, "Invalid argument")
    assert is_broken_pipe_error(win_einval, platform_name="win32") is True
    assert is_broken_pipe_error(win_einval, platform_name="darwin") is False

    win_err_232 = OSError(0, "The pipe is being closed")
    setattr(win_err_232, "winerror", 232)
    assert is_broken_pipe_error(win_err_232, platform_name="win32") is True

    unrelated = OSError(errno.ENOENT, "No such file")
    assert is_broken_pipe_error(unrelated, platform_name="win32") is False
    assert is_broken_pipe_error(ValueError("bad"), platform_name="win32") is False


def test_safe_diagnostic_stream_swallows_windows_errno22_and_stops_retrying(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """
    模拟 Windows 上 stderr 管道关闭报 Errno 22：包装后静默丢弃且不再反复触发底层写入；
    非断管错误（如 EACCES）必须照常抛出。

    On simulated Windows Errno 22, _SafeDiagnosticStream swallows the error and stops
    calling the broken stream; unrelated OSError (EACCES) still propagates.
    """
    from tools.jsonl_events import _SafeDiagnosticStream, wrap_safe_diagnostic_stream

    monkeypatch.setattr("tools.jsonl_events.sys.platform", "win32")

    broken = _FailingWriteStream(OSError(errno.EINVAL, "Invalid argument"))
    safe = wrap_safe_diagnostic_stream(broken)  # type: ignore[arg-type]
    assert isinstance(safe, _SafeDiagnosticStream)
    assert safe.encoding == "utf-8"
    assert safe.fileno() == 2

    # 首次写入命中 Errno 22，被安全吞掉并标记 _broken / First write hits Errno 22 and marks broken.
    assert safe.write("hello\n") == 6
    assert broken.write_calls == 1

    # 后续写入、writelines、flush 直接短路，不再调用底层流 / Subsequent ops short-circuit.
    assert safe.write("world\n") == 6
    safe.writelines(["a\n", "b\n"])
    safe.flush()
    assert broken.write_calls == 1
    assert broken.flush_calls == 0

    # 非断管异常不得被吞掉 / Non-broken-pipe OSError must propagate.
    denied = _FailingWriteStream(OSError(errno.EACCES, "Permission denied"))
    safe_denied = wrap_safe_diagnostic_stream(denied)  # type: ignore[arg-type]
    with pytest.raises(PermissionError):
        safe_denied.write("blocked\n")


def test_ensure_cli_stdio_is_idempotent_for_stderr(monkeypatch: pytest.MonkeyPatch) -> None:
    """
    连续调用 ensure_cli_stdio() 时只包装 stderr 一次，不包装协议 stdout。
    Calling ensure_cli_stdio() repeatedly wraps stderr once and leaves stdout unwrapped.
    """
    from tools.jsonl_events import _SafeDiagnosticStream, ensure_cli_stdio

    fake_out = io.StringIO()
    fake_err = io.StringIO()
    fake_in = io.StringIO("")
    monkeypatch.setattr(sys, "stdout", fake_out)
    monkeypatch.setattr(sys, "stderr", fake_err)
    monkeypatch.setattr(sys, "stdin", fake_in)

    out1 = ensure_cli_stdio()
    err1 = sys.stderr
    assert isinstance(err1, _SafeDiagnosticStream)
    assert not isinstance(out1, _SafeDiagnosticStream)

    out2 = ensure_cli_stdio()
    assert sys.stderr is err1
    assert not isinstance(out2, _SafeDiagnosticStream)


def test_cmd_process_survives_broken_stderr_errno22_on_windows(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """
    完整复现并验证修复：Windows 下 stderr 管道已断（抛 Errno 22）时，
    `EngineServer._handle_process` -> `cmd_process` -> `print_banner()` 不再崩出 `[Errno 22] Invalid argument`。

    End-to-end regression: when Windows stderr raises Errno 22, EngineServer._handle_process
    and cmd_process (including print_banner) complete without crashing on Errno 22.
    """
    import core.engine_server as engine_server
    import tools.cli_processor as cli_processor
    from tools.jsonl_events import ensure_cli_stdio

    monkeypatch.setattr("tools.jsonl_events.sys.platform", "win32")

    out_buf = io.StringIO()
    broken_err = _FailingWriteStream(OSError(errno.EINVAL, "Invalid argument"))
    monkeypatch.setattr(sys, "stdout", out_buf)
    monkeypatch.setattr(sys, "stderr", broken_err)
    monkeypatch.setattr(sys, "stdin", io.StringIO(""))
    ensure_cli_stdio()
    # 模拟 superpicky_cli.main() 在 serve 模式下的重定向 / Mirror serve-mode redirect.
    monkeypatch.setattr(sys, "stdout", sys.stderr)

    class _FakeCLIProcessor:
        def __init__(self, dir_path: str, verbose: bool = True, settings=None, jsonl_emitter=None) -> None:
            self.dir_path = dir_path
            self._emitter = jsonl_emitter

        def request_stop(self) -> None:
            pass

        def process(self, **_kwargs: Any) -> Dict[str, Any]:
            if self._emitter is not None:
                self._emitter.emit_start("5.0.6", self.dir_path, 0)
            return {"total": 0}

    monkeypatch.setattr(cli_processor, "CLIProcessor", _FakeCLIProcessor)

    req = {
        "cmd": "process",
        "req_id": "p-errno22",
        "argv": ["process", str(tmp_path), "--jsonl"],
    }
    in_stream = io.StringIO(json.dumps(req) + "\n" + json.dumps({"cmd": "shutdown"}) + "\n")
    protocol_out = io.StringIO()

    server = engine_server.EngineServer(stdin_stream=in_stream, stdout_stream=protocol_out)
    monkeypatch.setattr(server, "_cleanup", lambda: None)
    assert server.serve_forever() == 0
    if server._active_thread is not None:
        server._active_thread.join(timeout=5.0)

    frames: List[Dict[str, Any]] = [
        json.loads(line) for line in protocol_out.getvalue().splitlines() if line.strip()
    ]
    proc_frames = [f for f in frames if f.get("req_id") == "p-errno22"]
    assert any(f.get("event") == "done" and f.get("status") == "ok" for f in proc_frames), proc_frames
    assert not any(f.get("event") == "error" for f in proc_frames), proc_frames


def test_engine_server_emit_ignores_windows_errno22(monkeypatch: pytest.MonkeyPatch) -> None:
    """
    Windows 下对端关闭协议 stdout 管道时，EngineServer._emit 捕获 Errno 22 不崩。
    EngineServer._emit ignores Windows Errno 22 when the parent closes stdout.
    """
    import core.engine_server as engine_server

    monkeypatch.setattr("tools.jsonl_events.sys.platform", "win32")
    broken_out = _FailingWriteStream(OSError(errno.EINVAL, "Invalid argument"))
    server = engine_server.EngineServer(
        stdin_stream=io.StringIO(""),
        stdout_stream=broken_out,  # type: ignore[arg-type]
    )
    server._emit({"type": "ready", "pid": 1})
    assert broken_out.write_calls == 1


def test_engine_server_handle_process_logs_traceback_to_stderr(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """
    未捕获异常除发给前端简洁 error 事件外，还会把完整 traceback 写入 stderr 便于排查。
    Unexpected exceptions in _handle_process write a full traceback to stderr while
    still emitting error + done(failed) events.
    """
    import core.engine_server as engine_server
    import superpicky_cli

    err_buf = io.StringIO()
    monkeypatch.setattr(sys, "stderr", err_buf)

    def _boom(*_args: Any, **_kwargs: Any) -> int:
        raise RuntimeError("boom-for-traceback-check")

    monkeypatch.setattr(superpicky_cli, "cmd_process", _boom)

    req = {
        "cmd": "process",
        "req_id": "p-boom",
        "argv": ["process", str(tmp_path), "--jsonl"],
    }
    in_stream = io.StringIO(json.dumps(req) + "\n" + json.dumps({"cmd": "shutdown"}) + "\n")
    out_buf = io.StringIO()

    server = engine_server.EngineServer(stdin_stream=in_stream, stdout_stream=out_buf)
    monkeypatch.setattr(server, "_cleanup", lambda: None)
    assert server.serve_forever() == 0
    if server._active_thread is not None:
        server._active_thread.join(timeout=5.0)

    stderr_text = err_buf.getvalue()
    assert "Traceback (most recent call last):" in stderr_text
    assert "RuntimeError: boom-for-traceback-check" in stderr_text

    frames = [json.loads(line) for line in out_buf.getvalue().splitlines() if line.strip()]
    proc_frames = [f for f in frames if f.get("req_id") == "p-boom"]
    assert any(
        f.get("event") == "error" and f.get("message") == "boom-for-traceback-check"
        for f in proc_frames
    ), proc_frames
    assert any(f.get("event") == "done" and f.get("status") == "failed" for f in proc_frames), proc_frames
