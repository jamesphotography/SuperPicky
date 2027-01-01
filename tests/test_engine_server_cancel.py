#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
常驻引擎：任务刚开始（取消回调尚未登记）时收到的取消不能丢。

Resident engine: a cancel that arrives before the job registered its cancel
callback must not be lost.
"""

import io
import threading
import unittest
from typing import Callable, List
from unittest.mock import patch

from core.engine_server import EngineServer


class TestEarlyCancel(unittest.TestCase):
    """登记前取消的回归测试 / Regression tests for cancels before registration."""

    def _run(self, server: EngineServer, req_id: str, before: Callable[[], None]) -> List[str]:
        """
        跑一个假选片：先执行 `before`（此时还没登记回调），再登记回调。

        Run a fake cull that calls `before` first and registers its callback after.
        """
        calls: List[str] = []

        def _fake(_args, jsonl_stdout=None, external_cancel_hook=None) -> int:
            before()
            external_cancel_hook(lambda: calls.append(req_id))
            return 0

        with patch("superpicky_cli.cmd_process", side_effect=_fake), \
                patch.object(server, "_refresh_settings"), \
                patch.object(server, "_apply_language"):
            server._handle_process(req_id, {"argv": ["process", "/nowhere", "--jsonl"]})
            th = server._active_thread
            assert th is not None
            th.join(timeout=10)
            self.assertFalse(th.is_alive())
        return calls

    def _server(self) -> EngineServer:
        return EngineServer(stdin_stream=io.StringIO(""), stdout_stream=io.StringIO())

    def test_cancel_before_registration_fires_once(self) -> None:
        server = self._server()
        self.assertEqual(self._run(server, "a", lambda: server._handle_cancel("a")), ["a"])

    def test_cancel_without_req_id_before_registration_fires(self) -> None:
        server = self._server()
        self.assertEqual(self._run(server, "a", lambda: server._handle_cancel(None)), ["a"])

    def test_other_request_cancel_does_not_fire(self) -> None:
        server = self._server()
        self.assertEqual(self._run(server, "a", lambda: server._handle_cancel("other")), [])

    def test_cancel_does_not_leak_into_next_job(self) -> None:
        server = self._server()

        def _never_registers(_args, **_kw) -> int:
            server._handle_cancel("a")
            return 0

        with patch("superpicky_cli.cmd_process", side_effect=_never_registers), \
                patch.object(server, "_refresh_settings"), \
                patch.object(server, "_apply_language"):
            server._handle_process("a", {"argv": ["process", "/nowhere", "--jsonl"]})
            server._active_thread.join(timeout=10)
        server._handle_cancel(None)  # 空闲时的取消也不得留到下一个任务 / idle cancel
        self.assertEqual(self._run(server, "b", lambda: None), [])

    def test_callback_may_take_the_lock(self) -> None:
        """回调在锁外执行 / The callback runs outside the lock."""
        server = self._server()
        done = threading.Event()

        def _fake(_args, jsonl_stdout=None, external_cancel_hook=None) -> int:
            server._handle_cancel("a")

            def _cb() -> None:
                if server._active_lock.acquire(timeout=2):
                    server._active_lock.release()
                    done.set()
            external_cancel_hook(_cb)
            return 0

        with patch("superpicky_cli.cmd_process", side_effect=_fake), \
                patch.object(server, "_refresh_settings"), \
                patch.object(server, "_apply_language"):
            server._handle_process("a", {"argv": ["process", "/nowhere", "--jsonl"]})
            server._active_thread.join(timeout=10)
        self.assertTrue(done.is_set())


if __name__ == "__main__":
    unittest.main()
