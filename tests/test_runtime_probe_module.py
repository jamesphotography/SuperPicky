# -*- coding: utf-8 -*-
"""
运行环境就绪检查按平台推理模块判断 / The runtime-ready check probes the platform's inference module.

2026-12-17 本地打包实测：Mac 包里已没有 torch，而 InitializationManager 仍用 find_spec("torch")
判断运行环境，打包版启动即判为「运行环境缺失」、落进首次初始化流程，主界面与识鸟服务都起不来。
开发机都装着 torch、CLI 又不经过这项检查，所以源码运行一直没暴露。

The packaged Mac app ships no torch, yet the manager probed torch, so the app thought its
runtime was missing and stuck in first-run setup. Dev machines have torch installed and the CLI
skips this check, which is why source runs never showed it.
"""
import importlib.util
import os
import sys
import types

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import core.initialization_manager as im


def _stub(bundled: bool) -> types.SimpleNamespace:
    """只带两项检查所需方法的替身 / Stand-in with just the methods the checks call."""
    return types.SimpleNamespace(
        _uses_bundled_runtime=lambda: bundled,
        _inject_runtime_site_packages=lambda: None,
        _verify_packaged_runtime_stdlib_imports=lambda: None,
    )


@pytest.mark.parametrize("platform", ["darwin", "win32"])
def test_probe_module_per_platform(monkeypatch, platform):
    """
    Mac 与 Windows 都查 onnxruntime（Windows 装的是 onnxruntime-directml，导入名相同）。
    Both macOS and Windows probe onnxruntime (Windows ships onnxruntime-directml, same import name).
    """
    monkeypatch.setattr(im.sys, "platform", platform)
    assert im.inference_runtime_module() == "onnxruntime"


@pytest.mark.parametrize("platform", ["darwin", "win32"])
@pytest.mark.parametrize("bundled", [True, False])
def test_runtime_ready_without_torch(monkeypatch, bundled, platform):
    """
    没有 torch、有 onnxruntime 时，运行环境判为可用且可导入（Mac 与 Windows 一样）。
    With onnxruntime but no torch, the runtime counts as available and importable (Mac and Windows).
    """
    pytest.importorskip("onnxruntime")
    monkeypatch.setattr(im.sys, "platform", platform)
    real_find_spec = importlib.util.find_spec
    monkeypatch.setattr(im.importlib.util, "find_spec",
                        lambda name, *a: None if name == "torch" else real_find_spec(name, *a))
    stub = _stub(bundled)
    assert im.InitializationManager._has_runtime_available(stub) is True
    assert im.InitializationManager._runtime_import_ok(stub) is True
