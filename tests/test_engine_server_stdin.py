#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
常驻引擎在 Windows 上必须先隔离 stdin，再开始阻塞读取；否则子进程（ExifTool 等）
启动时会卡住（与一次性 process 命令在 5.0.0-rc1 上的故障相同）。

On Windows the resident engine must isolate stdin before it blocks reading it, or child
processes such as ExifTool stall at startup (same fault as one-shot `process` in rc1).
"""

import io
from typing import List

import pytest

import core.engine_server as engine_server


class _Stdin(io.StringIO):
    """记录何时开始读 / Records when reading starts."""

    def __init__(self, log: List[str]) -> None:
        super().__init__("")
        self._log = log

    def __next__(self) -> str:
        self._log.append("read")
        raise StopIteration


@pytest.mark.parametrize("platform,own_stdin,expected", [
    ("win32", True, ["isolate", "read"]),
    ("darwin", True, ["read"]),
    ("win32", False, ["read"]),
])
def test_stdin_is_isolated_before_the_first_read(
    monkeypatch: pytest.MonkeyPatch, platform: str, own_stdin: bool, expected: List[str]
) -> None:
    log: List[str] = []
    stream = _Stdin(log)
    monkeypatch.setattr(engine_server.sys, "stdin", stream if own_stdin else io.StringIO(""))
    monkeypatch.setattr("tools.jsonl_events._isolate_stdin_from_children",
                        lambda: log.append("isolate") or True)
    server = engine_server.EngineServer(
        stdin_stream=None if own_stdin else stream, stdout_stream=io.StringIO())
    monkeypatch.setattr(server, "_cleanup", lambda: None)
    monkeypatch.setattr(engine_server.sys, "platform", platform)
    assert server.serve_forever() == 0
    assert log == expected
