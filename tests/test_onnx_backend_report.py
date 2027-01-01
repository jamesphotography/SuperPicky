# -*- coding: utf-8 -*-
"""
处理日志里的「推理后端」一行 / The "inference backend" line in the processing log.

打包版（Mac 双击启动、Windows 安装版）没有控制台，create_session 打印的后端看不到。
2026-12-17 准备 Windows DirectML 真机测试时发现：用户在界面日志和 superpicky.log 里都找不到
「到底用没用上显卡」。现在 core.onnx_runtime 记下每个会话实际用的后端，选片收尾时写一行汇总，
加速后端失败退回 CPU 的模型另起一行写原因。

Packaged apps have no console, so the provider prints from create_session are invisible. The
backend of every session is now recorded and summarised at the end of a run, with one extra line
per model that fell back to CPU.
"""
import os
import sys
import types

import numpy as np
import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

ort = pytest.importorskip("onnxruntime")
pytest.importorskip("onnx")

import core.onnx_runtime as orx  # noqa: E402
from test_onnx_runtime import _tiny_model  # noqa: E402  pytest 把 tests/ 放进 sys.path / tests/ is on sys.path


@pytest.fixture(autouse=True)
def _clean_registry(monkeypatch):
    """每个测试用一份空的后端记录 / A fresh backend registry per test."""
    monkeypatch.setattr(orx, "_BACKENDS", {})


def test_report_empty_before_any_session():
    """还没建过会话时不出汇总 / No summary before any session exists."""
    assert orx.backend_report() == (None, [])


def test_report_merges_yolo_sizes_and_lists_fallbacks():
    """
    YOLO 多个尺寸合成一项；同一模型用到两种后端时都列出；退回 CPU 的写明原因。
    YOLO sizes merge into one entry; mixed providers are all listed; CPU fallbacks carry a reason.
    """
    orx._record_backend("YOLO 448x640", "DmlExecutionProvider")
    orx._record_backend("YOLO 640x448", "DmlExecutionProvider")
    orx._record_backend("TOPIQ", "DmlExecutionProvider")
    orx._record_backend("BirdTrace", "CPUExecutionProvider", "DirectML: device removed")
    orx._record_backend("YOLO 448x640 (CPU retry)", "CPUExecutionProvider",
                        "retry after accelerator inference error")
    summary, fallbacks = orx.backend_report()
    assert summary == "YOLO DirectML/CPU · TOPIQ DirectML · BirdTrace CPU"
    assert fallbacks == [
        "BirdTrace: DirectML: device removed",
        "YOLO 448x640 (CPU retry): retry after accelerator inference error",
    ]


def test_create_session_records_provider_and_fallback(tmp_path, monkeypatch):
    """
    create_session 记下实际后端：加速失败退回 CPU 时带原因，cpu_only 重试另记一条。
    create_session records the real provider, a reason on fallback, and a separate cpu_only retry.
    """
    path = _tiny_model(str(tmp_path / "t.onnx"))
    monkeypatch.setattr(orx, "accelerated_providers", lambda p, tag=None: ["NoSuchExecutionProvider"])
    orx.create_session(path, "Tiny", np.zeros((1, 3), np.float32))
    orx.create_session(path, "Tiny", cpu_only=True)
    summary, fallbacks = orx.backend_report()
    assert summary == "Tiny CPU"
    assert len(fallbacks) == 2
    assert fallbacks[0].startswith("Tiny: NoSuch:")
    assert fallbacks[1] == "Tiny (CPU retry): retry after accelerator inference error"


def test_cpu_only_machine_has_no_fallback_warning(tmp_path, monkeypatch):
    """
    本来就没有加速后端（纯 CPU 机器）时只写「CPU」，不算退回，不出警告。
    With no accelerator at all, the model is plain CPU with no fallback warning.
    """
    path = _tiny_model(str(tmp_path / "t.onnx"))
    monkeypatch.setattr(orx, "accelerated_providers", lambda p, tag=None: [])
    orx.create_session(path, "Tiny")
    assert orx.backend_report() == ("Tiny CPU", [])


def test_processor_logs_backends(monkeypatch):
    """
    PhotoProcessor 收尾写一行汇总、每个退回 CPU 的模型一行警告；没有记录时不写。
    PhotoProcessor logs one summary line plus a warning per fallback, and nothing without records.
    """
    from core.photo_processor import PhotoProcessor
    from tools.i18n import get_i18n

    logged = []
    stub = types.SimpleNamespace(i18n=get_i18n("zh_CN"), _log=lambda msg, level="info": logged.append((msg, level)))

    PhotoProcessor._log_inference_backends(stub)
    assert logged == []

    orx._record_backend("TOPIQ", "DmlExecutionProvider")
    orx._record_backend("Flight", "CPUExecutionProvider", "DirectML: oops")
    PhotoProcessor._log_inference_backends(stub)
    assert logged[0] == ("🧠 推理后端：TOPIQ DirectML · Flight CPU", "info")
    assert logged[1] == ("  ⚠️ 改用 CPU 推理：Flight: DirectML: oops", "warning")
