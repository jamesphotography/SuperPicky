# -*- coding: utf-8 -*-
"""
core.onnx_runtime 推理后端单测 / Tests for the ONNX Runtime backend.

用 onnx.helper 现造一个极小的模型（Y = X + 1），不依赖真实模型文件。
Builds a tiny model (Y = X + 1) with onnx.helper, so no real model file is needed.
"""
import os

import numpy as np
import pytest

ort = pytest.importorskip("onnxruntime")
onnx = pytest.importorskip("onnx")

import core.onnx_runtime as orx  # noqa: E402


def _tiny_model(path: str, cache_key: str = None) -> str:
    """
    写一个 Y = X + 1 的 ONNX 模型，可选写入 CACHE_KEY / Write a Y = X + 1 model, optionally with CACHE_KEY.

    参数 / Parameters:
        path (str): 输出路径 / Output path.
        cache_key (str): 元数据里的缓存键 / Cache key for the metadata.

    返回 / Returns:
        str: 路径 / The path.
    """
    from onnx import TensorProto, helper

    one = helper.make_tensor("one", TensorProto.FLOAT, [1], [1.0])
    node = helper.make_node("Add", ["X", "one"], ["Y"])
    graph = helper.make_graph(
        [node], "tiny",
        [helper.make_tensor_value_info("X", TensorProto.FLOAT, [1, 3])],
        [helper.make_tensor_value_info("Y", TensorProto.FLOAT, [1, 3])],
        initializer=[one],
    )
    model = helper.make_model(graph, opset_imports=[helper.make_opsetid("", 17)])
    model.ir_version = 8
    if cache_key:
        entry = model.metadata_props.add()
        entry.key, entry.value = "CACHE_KEY", cache_key
    onnx.save_model(model, path)
    return path


def test_backend_env_forces_torch(monkeypatch):
    """SUPERPICKY_BACKEND=torch 时不走 ONNX / The env switch disables ONNX."""
    monkeypatch.setenv(orx.BACKEND_ENV, "torch")
    assert orx.onnx_enabled() is False
    monkeypatch.delenv(orx.BACKEND_ENV)
    assert orx.onnx_enabled() is True


def test_coreml_units_default_avoids_neural_engine(monkeypatch):
    """默认 CPUAndGPU（ANE 只做半精度），非法覆盖值被忽略 / Default avoids the ANE; bad overrides ignored."""
    monkeypatch.delenv(orx.COREML_UNITS_ENV, raising=False)
    assert orx.coreml_compute_units() == "CPUAndGPU"
    monkeypatch.setenv(orx.COREML_UNITS_ENV, "ALL")
    assert orx.coreml_compute_units() == "ALL"
    monkeypatch.setenv(orx.COREML_UNITS_ENV, "bogus")
    assert orx.coreml_compute_units() == "CPUAndGPU"


def test_read_cache_key(tmp_path):
    """只认字母数字且短于 64 的键；没有键返回 None / Only alphanumeric keys under 64 chars count."""
    assert orx.read_cache_key(_tiny_model(str(tmp_path / "a.onnx"), "tiny0123abcd")) == "tiny0123abcd"
    assert orx.read_cache_key(_tiny_model(str(tmp_path / "b.onnx"))) is None
    assert orx.read_cache_key(_tiny_model(str(tmp_path / "c.onnx"), "bad-key")) is None
    assert orx.read_cache_key(_tiny_model(str(tmp_path / "d.onnx"), "a" * 64)) is None


def test_cache_dir_removes_stale_keys(tmp_path, monkeypatch):
    """同一模型换了键，旧键的缓存目录被删掉，别的模型不受影响 /
    A new key removes the model's stale cache dirs and leaves other models alone."""
    root = tmp_path / "cache"
    monkeypatch.setattr(orx, "coreml_cache_root", lambda: root)
    (root / "m" / "oldkey").mkdir(parents=True)
    (root / "other" / "keep").mkdir(parents=True)
    target = orx._prepare_cache_dir(str(tmp_path / "m.onnx"), "newkey")
    assert target == root / "m" / "newkey" and target.is_dir()
    assert not (root / "m" / "oldkey").exists()
    assert (root / "other" / "keep").exists()


def test_no_cache_without_key(tmp_path, monkeypatch):
    """没有 CACHE_KEY 的模型不开 CoreML 缓存（防止换内容不换路径时用到旧编译结果）/
    No CACHE_KEY, no CoreML cache (guards against stale compiled models)."""
    monkeypatch.setattr(orx.sys, "platform", "darwin")
    monkeypatch.setattr(ort, "get_available_providers", lambda: ["CoreMLExecutionProvider", "CPUExecutionProvider"])
    path = _tiny_model(str(tmp_path / "nokey.onnx"))
    (name, opts), = orx.accelerated_providers(path)
    assert name == "CoreMLExecutionProvider"
    assert opts["ModelFormat"] == "MLProgram" and opts["AllowLowPrecisionAccumulationOnGPU"] == "0"
    assert "ModelCacheDirectory" not in opts


def test_windows_prefers_directml(monkeypatch, tmp_path):
    """Windows 有 DirectML 时优先用它，其次 CUDA / DirectML first, then CUDA."""
    monkeypatch.setattr(orx.sys, "platform", "win32")
    path = _tiny_model(str(tmp_path / "w.onnx"))
    monkeypatch.setattr(ort, "get_available_providers",
                        lambda: ["DmlExecutionProvider", "CUDAExecutionProvider", "CPUExecutionProvider"])
    assert orx.accelerated_providers(path) == ["DmlExecutionProvider"]
    monkeypatch.setattr(ort, "get_available_providers", lambda: ["CUDAExecutionProvider", "CPUExecutionProvider"])
    assert orx.accelerated_providers(path) == ["CUDAExecutionProvider"]
    monkeypatch.setattr(ort, "get_available_providers", lambda: ["CPUExecutionProvider"])
    assert orx.accelerated_providers(path) == []


def test_accelerator_failure_falls_back_to_cpu(tmp_path, monkeypatch, capsys):
    """加速后端建会话失败 → 退回 CPU，日志点名模型 / Accelerator failure falls back to CPU, naming the model."""
    path = _tiny_model(str(tmp_path / "t.onnx"))
    monkeypatch.setattr(orx, "accelerated_providers", lambda p: ["NoSuchExecutionProvider"])
    sess, provider = orx.create_session(path, "Tiny", np.zeros((1, 3), np.float32))
    assert provider == "CPUExecutionProvider"
    out = capsys.readouterr().out
    assert "[Tiny]" in out and "CPU" in out
    np.testing.assert_allclose(sess.run(None, {"X": np.ones((1, 3), np.float32)})[0], 2.0)


def test_missing_model_names_component(tmp_path):
    """模型文件不存在时报错点名模型 / A missing file raises an error naming the component."""
    with pytest.raises(FileNotFoundError, match="Tiny"):
        orx.create_session(str(tmp_path / "missing.onnx"), "Tiny")


def test_conftest_redirects_cache_root():
    """测试期间缓存不写用户真实配置目录 / Tests never write the cache into the real config dir."""
    root = str(orx.coreml_cache_root())
    assert "Application Support" not in root and "AppData" not in root
    assert os.path.basename(root) == "onnx_cache"
