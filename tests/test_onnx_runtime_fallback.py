# -*- coding: utf-8 -*-
"""
加速后端运行期出错 → 全部模型改用 CPU；DirectML 调试开关；崩溃调用栈记录。
Run-time accelerator errors move every model to CPU; DirectML debug switches; crash stack trace.

现象（2026-12-17，Windows 11 真机，4.7.0RC1 / 2a44adb 两个测试包）：飞鸟模型在 DirectML 上反复报
80004005（DmlFusedNode_0_0 / DmlCommandRecorder.cpp），程序继续往显卡提交任务，几十张内闪退，
superpicky.log 戛然而止、没有任何 Python 报错。
Seen on a Windows 11 PC on 2026-12-17: the flight model kept failing on DirectML with 80004005,
work kept going to the GPU, and the app crashed within a few dozen photos with no Python traceback.
"""
import faulthandler
import os
import sys

import numpy as np
import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

ort = pytest.importorskip("onnxruntime")
pytest.importorskip("onnx")

import core.onnx_runtime as orx  # noqa: E402
from test_onnx_runtime import _tiny_model  # noqa: E402  pytest 把 tests/ 放进 sys.path / tests/ is on sys.path

DML = "DmlExecutionProvider"


class _BrokenGpuSession:
    """模拟 DirectML 运行期出错的会话 / Session whose run() fails like DirectML did."""

    def __init__(self) -> None:
        self.calls = 0

    def run(self, output_names, input_feed, run_options=None):
        self.calls += 1
        raise RuntimeError("[ONNXRuntimeError] : 6 : RUNTIME_EXCEPTION : DmlFusedNode_0_0 80004005 Unspecified error")


class _HealthyGpuSession:
    """正常的「显卡」会话，记录被调用次数 / Healthy GPU stand-in counting calls."""

    def __init__(self) -> None:
        self.calls = 0

    def run(self, output_names, input_feed, run_options=None):
        self.calls += 1
        return [input_feed["X"] + 100.0]


@pytest.fixture(autouse=True)
def _fresh_state(monkeypatch):
    """每个测试用空的失败后端集合、后端记录，并截获即时诊断日志 / Fresh state per test."""
    monkeypatch.setattr(orx, "_FAILED_PROVIDERS", set())
    monkeypatch.setattr(orx, "_BACKENDS", {})
    monkeypatch.delenv(orx.DML_NO_FUSION_ENV, raising=False)
    monkeypatch.delenv(orx.DML_DISABLE_ENV, raising=False)
    written = []
    import tools.system_logger as sl
    monkeypatch.setattr(sl, "write_diagnostic", lambda msg: written.append(msg))
    return written


def test_run_error_swaps_this_model_to_cpu(tmp_path, _fresh_state):
    """
    出错的模型当场换 CPU 重跑，拿到正确结果；后端标为失败、立刻写诊断日志、汇总里记成 CPU 带原因。
    The failing model re-runs on CPU with a correct result; the provider is marked failed, a
    diagnostic is written at once, and the summary shows CPU with the reason.
    """
    path = _tiny_model(str(tmp_path / "t.onnx"))
    broken = _BrokenGpuSession()
    sess = orx.SerializedSession(broken, DML, path, "Flight")
    out = sess.run(None, {"X": np.ones((1, 3), np.float32)})[0]
    np.testing.assert_allclose(out, 2.0)
    assert sess.provider == "CPUExecutionProvider"
    assert DML in orx._FAILED_PROVIDERS
    assert len(_fresh_state) == 1 and "Flight" in _fresh_state[0] and "80004005" in _fresh_state[0]
    summary, fallbacks = orx.backend_report()
    assert summary == "Flight CPU"
    assert fallbacks and fallbacks[0].startswith("Flight: DirectML: run failed:")
    # 之后不再碰坏掉的显卡会话 / The broken session is never used again.
    sess.run(None, {"X": np.ones((1, 3), np.float32)})
    assert broken.calls == 1


def test_other_models_leave_gpu_after_first_error(tmp_path):
    """
    一个模型出错后，其他还在显卡上的模型下一次调用直接换 CPU，不再往显卡提交任务。
    After one model fails, other GPU models switch to CPU on their next call without touching the GPU.
    """
    path = _tiny_model(str(tmp_path / "t.onnx"))
    healthy = _HealthyGpuSession()
    topiq = orx.SerializedSession(healthy, DML, path, "TOPIQ")
    assert topiq.run(None, {"X": np.zeros((1, 3), np.float32)})[0][0, 0] == 100.0
    orx.SerializedSession(_BrokenGpuSession(), DML, path, "Flight").run(None, {"X": np.zeros((1, 3), np.float32)})
    out = topiq.run(None, {"X": np.zeros((1, 3), np.float32)})[0]
    np.testing.assert_allclose(out, 1.0)
    assert healthy.calls == 1
    assert topiq.provider == "CPUExecutionProvider"
    _, fallbacks = orx.backend_report()
    assert any(f.startswith("TOPIQ: DirectML: disabled after an earlier error") for f in fallbacks)


def test_new_sessions_skip_failed_provider(tmp_path, monkeypatch):
    """出错后新建的会话也不再选这个后端 / Sessions created later skip the failed provider."""
    path = _tiny_model(str(tmp_path / "t.onnx"))
    monkeypatch.setattr(orx.sys, "platform", "win32")
    monkeypatch.setattr(ort, "get_available_providers", lambda: [DML, "CPUExecutionProvider"])
    assert orx.accelerated_providers(path) == [DML]
    orx._FAILED_PROVIDERS.add(DML)
    assert orx.accelerated_providers(path) == []


def test_without_source_errors_propagate():
    """没给 source 的会话（无法重建）出错时原样抛出 / Without a source the error propagates."""
    sess = orx.SerializedSession(_BrokenGpuSession(), DML)
    with pytest.raises(RuntimeError, match="80004005"):
        sess.run(None, {"X": np.zeros((1, 3), np.float32)})


def test_cpu_errors_propagate(tmp_path):
    """CPU 会话自己出错不再重试，原样抛出 / A CPU session's own error is raised as is."""
    path = _tiny_model(str(tmp_path / "t.onnx"))
    sess = orx.SerializedSession(_BrokenGpuSession(), "CPUExecutionProvider", path, "Tiny")
    with pytest.raises(RuntimeError):
        sess.run(None, {"X": np.zeros((1, 3), np.float32)})


def test_dml_disable_switch(tmp_path, monkeypatch):
    """SUPERPICKY_DML_DISABLE=1 时不用 DirectML，汇总里写明开关 / The disable switch skips DirectML and is noted."""
    path = _tiny_model(str(tmp_path / "t.onnx"))
    monkeypatch.setattr(orx.sys, "platform", "win32")
    monkeypatch.setattr(ort, "get_available_providers", lambda: [DML, "CPUExecutionProvider"])
    monkeypatch.setenv(orx.DML_DISABLE_ENV, "1")
    assert orx.accelerated_providers(path) == []
    orx._record_backend("TOPIQ", "CPUExecutionProvider")
    assert orx.backend_report()[0] == "TOPIQ CPU [SUPERPICKY_DML_DISABLE=1]"


def test_dml_no_fusion_switch(monkeypatch):
    """
    SUPERPICKY_DML_NO_FUSION=1 时 DirectML 会话只做基础图优化（DML 因此不融合算子）；默认不变。
    The no-fusion switch lowers DirectML sessions to basic graph optimisation; the default is unchanged.
    """
    default = orx._session_options([DML, "CPUExecutionProvider"])
    assert default.graph_optimization_level == ort.GraphOptimizationLevel.ORT_ENABLE_ALL
    monkeypatch.setenv(orx.DML_NO_FUSION_ENV, "1")
    lowered = orx._session_options([DML, "CPUExecutionProvider"])
    assert lowered.graph_optimization_level == ort.GraphOptimizationLevel.ORT_ENABLE_BASIC
    assert lowered.enable_mem_pattern is False
    # 不影响非 DirectML 会话 / Non-DirectML sessions are untouched.
    cpu = orx._session_options(["CPUExecutionProvider"])
    assert cpu.graph_optimization_level == ort.GraphOptimizationLevel.ORT_ENABLE_ALL


def test_short_error_keeps_hresult():
    """长报错压成一行时保留结尾的 HRESULT / Shortened errors keep the trailing HRESULT."""
    long = RuntimeError("[ONNXRuntimeError] : 6 : " + "x" * 400 + " Exception(3) tid(2d2c) 80004005 Unspecified error")
    text = orx._short_error(long)
    assert len(text) < 260 and "80004005 Unspecified error" in text and text.startswith("[ONNXRuntimeError]")


def test_enable_crash_trace_writes_session_marker(tmp_path, monkeypatch):
    """
    enable_crash_trace 在配置目录建 crash_trace.log 并写会话分隔行，faulthandler 处于开启状态。
    enable_crash_trace creates crash_trace.log with a session marker and turns faulthandler on.
    """
    import tools.system_logger as sl

    monkeypatch.setattr(sl, "_get_config_dir", lambda: tmp_path)
    try:
        path = sl.enable_crash_trace()
        assert path == str(tmp_path / "crash_trace.log")
        assert faulthandler.is_enabled()
        assert "session start" in (tmp_path / "crash_trace.log").read_text(encoding="utf-8")
    finally:
        # 交还给 pytest 自己的 faulthandler / Hand faulthandler back to stderr for pytest.
        faulthandler.enable(file=sys.__stderr__, all_threads=True)
        if sl._CRASH_TRACE_FILE is not None:
            sl._CRASH_TRACE_FILE.close()
            sl._CRASH_TRACE_FILE = None
