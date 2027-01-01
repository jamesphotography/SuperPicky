# -*- coding: utf-8 -*-
"""
DirectML 会话串行执行 / DirectML sessions run one call at a time.

ORT 文档：DirectML 后端不支持多个线程同时对同一会话调用 Run。SuperPicky 的流水线会从多个线程调用
同一个模型，所以 core.onnx_runtime.SerializedSession 在 DirectML 时给 run() 加锁；CoreML / CPU
允许并发，不加锁。这里用假会话统计同时在 run() 里的线程数来验证。

The ORT docs say DirectML does not support concurrent Run calls on one session. SuperPicky calls
one model from several threads, so SerializedSession locks run() under DirectML only. A fake
session counts how many threads are inside run() at once.
"""
import os
import sys
import threading
import time

import numpy as np
import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from core.onnx_runtime import SerializedSession  # noqa: E402


class _FakeSession:
    """记录 run() 最大并发数的假会话 / Fake session recording peak concurrency inside run()."""

    def __init__(self) -> None:
        self._guard = threading.Lock()
        self.active = 0
        self.peak = 0

    def run(self, output_names, input_feed, run_options=None):
        with self._guard:
            self.active += 1
            self.peak = max(self.peak, self.active)
        time.sleep(0.02)
        with self._guard:
            self.active -= 1
        return [input_feed["x"]]

    def get_inputs(self):
        return ["x-input"]


def _hammer(sess: SerializedSession, threads: int = 6) -> None:
    """多个线程同时调用 run / Call run from several threads at once."""
    barrier = threading.Barrier(threads)

    def _work() -> None:
        barrier.wait()
        for _ in range(3):
            sess.run(None, {"x": np.zeros(1, np.float32)})

    pool = [threading.Thread(target=_work) for _ in range(threads)]
    for t in pool:
        t.start()
    for t in pool:
        t.join()


def test_directml_run_is_serialized():
    """DirectML：任何时刻最多一个线程在 run() 里 / DirectML: at most one thread inside run()."""
    fake = _FakeSession()
    sess = SerializedSession(fake, "DmlExecutionProvider")
    assert sess.serialized
    _hammer(sess)
    assert fake.peak == 1


@pytest.mark.parametrize("provider", ["CPUExecutionProvider", "CoreMLExecutionProvider"])
def test_other_providers_stay_concurrent(provider):
    """CPU / CoreML 不加锁，保持并发 / CPU and CoreML keep running concurrently."""
    fake = _FakeSession()
    sess = SerializedSession(fake, provider)
    assert not sess.serialized
    _hammer(sess)
    assert fake.peak > 1


def test_wrapper_forwards_results_and_attributes():
    """run 的返回值与其余方法原样转发 / run results and other methods are forwarded."""
    fake = _FakeSession()
    sess = SerializedSession(fake, "DmlExecutionProvider")
    x = np.arange(3, dtype=np.float32)
    assert sess.run(None, {"x": x})[0] is x
    assert sess.get_inputs() == ["x-input"]
    assert sess.provider == "DmlExecutionProvider"


def test_directml_sessions_share_one_lock():
    """
    不同模型的 DirectML 会话也互斥：同一时刻整块显卡只有一个 run()。
    2026-12-17 RTX 4090 Laptop：不同模型在不同线程同时提交任务会让 DmlCommandRecorder 报 80004005。
    DirectML sessions of different models are mutually exclusive too: one run() per GPU at a time.
    """
    shared = _FakeSession()
    a = SerializedSession(shared, "DmlExecutionProvider")
    b = SerializedSession(shared, "DmlExecutionProvider")
    assert a._run_lock is b._run_lock
    barrier = threading.Barrier(6)

    def _work(sess):
        barrier.wait()
        for _ in range(3):
            sess.run(None, {"x": np.zeros(1, np.float32)})

    pool = [threading.Thread(target=_work, args=(a if i % 2 else b,)) for i in range(6)]
    for t in pool:
        t.start()
    for t in pool:
        t.join()
    assert shared.peak == 1

