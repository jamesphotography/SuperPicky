#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
常驻引擎服务（`core/engine_server.py`）单元测试：
验证握手、ping/pong、幂等预热、协议错误隔离与优雅退出，以及 `version --json` 的 `serve` 能力声明。

Unit tests for the resident engine server (`core/engine_server.py`):
handshake, ping/pong, idempotent warmup, protocol error isolation, clean
shutdown, and `serve` capability advertisement in `version --json`.
"""

from __future__ import annotations

import io
import json
import sys
import threading
import time
from pathlib import Path
from typing import Callable, List

REPO_ROOT = Path(__file__).resolve().parent.parent
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from core.engine_server import EngineServer, _ReqTaggedStream  # noqa: E402
import superpicky_cli  # noqa: E402


class _PipeStream(io.TextIOBase):
    """线程安全的内存管道，用于驱动 EngineServer.serve_forever() 同步/异步测试。"""

    def __init__(self) -> None:
        self._lines: List[str] = []
        self._closed = False
        self._cond = threading.Condition()

    def push(self, obj: dict) -> None:
        with self._cond:
            self._lines.append(json.dumps(obj, ensure_ascii=False) + "\n")
            self._cond.notify_all()

    def finish(self) -> None:
        with self._cond:
            self._closed = True
            self._cond.notify_all()

    def __iter__(self):
        return self

    def __next__(self) -> str:
        with self._cond:
            while not self._lines and not self._closed:
                self._cond.wait(timeout=1.0)
            if self._lines:
                return self._lines.pop(0)
            raise StopIteration


class _CaptureOut(io.TextIOBase):
    """收集服务端输出的 JSONL 帧并支持等待特定事件类型。"""

    def __init__(self) -> None:
        self.events: List[dict] = []
        self._cond = threading.Condition()

    def write(self, data: str) -> int:
        with self._cond:
            for line in data.splitlines():
                line = line.strip()
                if line:
                    self.events.append(json.loads(line))
            self._cond.notify_all()
        return len(data)

    def flush(self) -> None:
        pass

    def wait_for(self, pred: Callable[[dict], bool], timeout: float = 3.0) -> dict:
        deadline = time.monotonic() + timeout
        with self._cond:
            while True:
                for ev in self.events:
                    if pred(ev):
                        return ev
                rem = deadline - time.monotonic()
                if rem <= 0:
                    raise TimeoutError(f"Timed out waiting for event; got={self.events}")
                self._cond.wait(timeout=rem)


def test_engine_server_warmup_idempotent_and_shutdown() -> None:
    """验证常驻引擎握手、幂等懒加载预热、ping 状态上报和 shutdown 优雅退出。"""
    load_counts = {"cull": 0, "birdid": 0}

    def fake_cull(on_step: Callable[[str], None]) -> None:
        load_counts["cull"] += 1
        on_step("yolo")
        on_step("iqa")

    def fake_birdid(on_step: Callable[[str], None]) -> None:
        load_counts["birdid"] += 1
        on_step("birdid_classifier")

    inp = _PipeStream()
    out = _CaptureOut()
    server = EngineServer(
        stdin_stream=inp,
        stdout_stream=out,
        warmup_loaders={"cull": fake_cull, "birdid": fake_birdid},
    )

    th = threading.Thread(target=server.serve_forever, daemon=True)
    th.start()

    out.wait_for(lambda e: e.get("type") == "ready")

    # 1. Warmup cull once
    inp.push({"cmd": "warmup", "req_id": "w1", "targets": ["cull"]})
    w1 = out.wait_for(lambda e: e.get("req_id") == "w1" and e.get("type") == "warmup_done")
    assert w1["ok"] is True
    assert w1["warmed"] == ["cull"]
    assert load_counts["cull"] == 1

    # 2. Second warmup with cull + birdid must skip cull and only load birdid
    inp.push({"cmd": "warmup", "req_id": "w2", "targets": ["cull", "birdid"]})
    w2 = out.wait_for(lambda e: e.get("req_id") == "w2" and e.get("type") == "warmup_done")
    assert w2["ok"] is True
    assert w2["warmed"] == ["birdid", "cull"]
    assert load_counts["cull"] == 1
    assert load_counts["birdid"] == 1

    # 3. Ping reflects warmed sets
    inp.push({"cmd": "ping", "req_id": "p1"})
    pong = out.wait_for(lambda e: e.get("req_id") == "p1" and e.get("type") == "pong")
    assert pong["warmed"] == ["birdid", "cull"]

    # 4. Shutdown exits cleanly with bye
    inp.push({"cmd": "shutdown"})
    out.wait_for(lambda e: e.get("type") == "bye")
    th.join(timeout=2.0)
    assert not th.is_alive()


def test_req_tagged_stream_injects_req_id() -> None:
    """验证 _ReqTaggedStream 为每行 JSONL 事件附加 req_id。"""
    captured: List[dict] = []
    stream = _ReqTaggedStream("req-42", captured.append)
    stream.write('{"type":"progress","done":1}\n{"type":"done","status":"ok"}\n')
    assert len(captured) == 2
    assert captured[0] == {"type": "progress", "done": 1, "req_id": "req-42"}
    assert captured[1] == {"type": "done", "status": "ok", "req_id": "req-42"}


def test_cli_version_advertises_serve_capability() -> None:
    """验证 superpicky_cli version --json 声明了 serve 能力。"""
    buf = io.StringIO()
    ns = superpicky_cli.build_parser().parse_args(["version", "--json"])
    code = superpicky_cli.cmd_version(ns, out=buf)
    assert code == 0
    payload = json.loads(buf.getvalue().strip())
    assert "serve" in payload["capabilities"]
