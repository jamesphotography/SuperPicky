#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
EngineServer 与 CLI cmd_process P0 回归测试：
1. 语言切换调用 set_primary_language + get_i18n 生效；
2. cmd_process 传入自定义 jsonl_stdout 结束后恢复原始 sys.stdout；
3. EngineServer._handle_process 异常兜底帧使用 "event" 字段而非 "type"。

P0 regression tests for EngineServer and CLI cmd_process:
1. Language switching updates active i18n via set_primary_language + get_i18n;
2. cmd_process restores original sys.stdout when given a custom jsonl_stdout;
3. EngineServer._handle_process fallback frames use "event" instead of "type".
"""

import argparse
import io
import json
import sys
import unittest
from unittest.mock import patch

from core.engine_server import EngineServer
from tools.i18n import get_i18n, set_primary_language


class TestEngineServerP0(unittest.TestCase):
    """P0 回归测试套件 / P0 regression test suite."""

    def test_handle_process_switches_language_and_emits_event_tag_on_error(self) -> None:
        """
        验证 _handle_process 能切换主语言，且在未捕获异常时发送带 "event" 标签的 error/done 帧。

        Verify _handle_process switches primary language and emits "event" tagged error/done
        frames on uncaught exceptions.
        """
        out = io.StringIO()
        server = EngineServer(stdin_stream=io.StringIO(""), stdout_stream=out)

        # 先切到 zh_CN，再通过 _handle_process 请求切换为 en_US
        get_i18n("zh_CN")
        set_primary_language("zh_CN")

        def _boom(*args, **kwargs):
            # 在工作线程内确认当前默认 i18n 已切换为 en_US
            self.assertEqual(get_i18n().current_lang, "en_US")
            raise RuntimeError("simulated worker boom")

        with patch("superpicky_cli.cmd_process", side_effect=_boom):
            server._handle_process(
                req_id="req-err-1",
                msg={
                    "argv": ["process", "/tmp/nonexistent", "--jsonl"],
                    "lang": "en_US",
                },
            )
            th = server._active_thread
            self.assertIsNotNone(th)
            th.join(timeout=5.0)

        lines = [json.loads(line) for line in out.getvalue().splitlines() if line.strip()]
        err_frames = [f for f in lines if f.get("event") == "error"]
        done_frames = [f for f in lines if f.get("event") == "done"]
        exit_frames = [f for f in lines if f.get("type") == "process_exit"]

        self.assertEqual(len(err_frames), 1)
        self.assertEqual(err_frames[0]["req_id"], "req-err-1")
        self.assertIn("simulated worker boom", err_frames[0]["message"])
        self.assertTrue(err_frames[0]["fatal"])

        self.assertEqual(len(done_frames), 1)
        self.assertEqual(done_frames[0]["status"], "failed")
        self.assertEqual(len(exit_frames), 1)
        self.assertEqual(exit_frames[0]["exit_code"], 1)

    def test_cmd_process_restores_saved_stdout_not_custom_jsonl_stdout(self) -> None:
        """
        验证 cmd_process 接收自定义 jsonl_stdout 后，退出时恢复调用前的 sys.stdout。

        Verify cmd_process restores the caller's sys.stdout rather than overwriting
        sys.stdout with the temporary jsonl_stdout stream.
        """
        import superpicky_cli

        original_stdout = sys.stdout
        custom_stream = io.StringIO()
        args = argparse.Namespace(
            directory="/tmp/does-not-matter",
            jsonl=True,
            quiet=True,
            organize=False,
            cleanup=True,
            keep_temp=None,
            cleanup_days=None,
            resume=False,
        )

        with patch("tools.cli_settings.apply_config_overrides", side_effect=RuntimeError("stop early")):
            with self.assertRaises(RuntimeError):
                superpicky_cli.cmd_process(args, jsonl_stdout=custom_stream)

        self.assertIs(sys.stdout, original_stdout)
        self.assertIsNot(sys.stdout, custom_stream)


if __name__ == "__main__":
    unittest.main()
