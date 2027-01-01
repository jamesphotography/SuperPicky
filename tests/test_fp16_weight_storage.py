# -*- coding: utf-8 -*-
"""
scripts_dev/export_onnx.py 的权重 FP16 存储转换（fp16_weight_storage）单测。
Tests for the FP16 weight-storage conversion in scripts_dev/export_onnx.py.

用 onnx.helper 现造一个小模型（Y = X·W + b），不依赖真实模型文件、不需要 torch。
Builds a small model (Y = X·W + b) with onnx.helper: no real model file and no torch needed.
"""
import os

import numpy as np
import pytest

ort = pytest.importorskip("onnxruntime")
onnx = pytest.importorskip("onnx")

from scripts_dev.export_onnx import FP16_MIN_ELEMENTS, fp16_weight_storage  # noqa: E402


def _matmul_model(weight: np.ndarray, bias: np.ndarray):
    """
    造一个 Y = X·W + b 的模型 / Build a Y = X·W + b model.

    参数 / Parameters:
        weight (np.ndarray): (K, N) float32 权重 / Weights.
        bias (np.ndarray): (N,) float32 偏置 / Bias.

    返回 / Returns:
        onnx.ModelProto
    """
    from onnx import TensorProto, helper, numpy_helper

    k, n = weight.shape
    graph = helper.make_graph(
        [helper.make_node("MatMul", ["X", "W"], ["XW"]), helper.make_node("Add", ["XW", "B"], ["Y"])],
        "mm",
        [helper.make_tensor_value_info("X", TensorProto.FLOAT, [1, k])],
        [helper.make_tensor_value_info("Y", TensorProto.FLOAT, [1, n])],
        initializer=[numpy_helper.from_array(weight, "W"), numpy_helper.from_array(bias, "B")],
    )
    model = helper.make_model(graph, opset_imports=[helper.make_opsetid("", 17)])
    model.ir_version = 8
    return model


def _run(model, x: np.ndarray) -> np.ndarray:
    """在 CPU 上跑一次 / Run once on CPU."""
    sess = ort.InferenceSession(model.SerializeToString(), providers=["CPUExecutionProvider"])
    return sess.run(None, {"X": x})[0]


def test_large_weights_stored_fp16_small_kept_and_output_close():
    """大权重改存 FP16、小偏置保持 FP32；输出仍是 FP32，与原模型差在 FP16 舍入量级 /
    Large weights become FP16, the small bias stays FP32; output is still FP32 and close to the original."""
    from onnx import TensorProto

    rng = np.random.default_rng(0)
    weight = rng.standard_normal((64, 32)).astype(np.float32)  # 2048 个元素 ≥ 门槛 / above the threshold
    bias = rng.standard_normal(32).astype(np.float32)
    assert weight.size >= FP16_MIN_ELEMENTS > bias.size
    x = rng.standard_normal((1, 64)).astype(np.float32)
    ref = _run(_matmul_model(weight, bias), x)

    model, converted = fp16_weight_storage(_matmul_model(weight, bias))
    onnx.checker.check_model(model)
    assert converted == 1
    types = {init.name: init.data_type for init in model.graph.initializer}
    assert types == {"W__fp16": TensorProto.FLOAT16, "B": TensorProto.FLOAT}
    assert model.graph.node[0].op_type == "Cast" and model.graph.node[0].output[0] == "W"

    got = _run(model, x)
    assert got.dtype == np.float32
    # 每个权重相对误差 ≤ 2^-11，64 项累加后远小于 0.05 / FP16 rounding over 64 terms stays well below 0.05
    assert 0 < float(np.abs(got - ref).max()) < 0.05


def test_second_call_converts_nothing():
    """已转过的模型再转一次不做任何改动（FP16 权重不再处理）/ A converted model is left alone the second time."""
    rng = np.random.default_rng(1)
    model, first = fp16_weight_storage(_matmul_model(rng.standard_normal((64, 32)).astype(np.float32),
                                                     np.zeros(32, np.float32)))
    before = model.SerializeToString()
    model, second = fp16_weight_storage(model)
    assert (first, second) == (1, 0)
    assert model.SerializeToString() == before


def test_out_of_range_weight_raises():
    """超出 FP16 表示范围的权重直接报错，不静默变成 inf / A weight beyond the FP16 range raises."""
    weight = np.ones((64, 32), np.float32)
    weight[0, 0] = 1e6
    with pytest.raises(ValueError):
        fp16_weight_storage(_matmul_model(weight, np.zeros(32, np.float32)))


def test_shipped_fp16w_models_are_fp16_stored():
    """models/ 里的 `*_fp16w.onnx`（有就查）确实是 FP16 存储：大权重全是 FP16，且有 Cast 节点 /
    The shipped `*_fp16w.onnx` files (when present) really store their large weights as FP16."""
    from onnx import TensorProto, numpy_helper

    repo = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    models_dir = os.path.join(repo, "models")
    files = sorted(f for f in os.listdir(models_dir) if f.endswith("_fp16w.onnx")) if os.path.isdir(models_dir) else []
    if not files:
        pytest.skip("没有导出的 _fp16w.onnx / no exported _fp16w.onnx")
    for name in files:
        model = onnx.load(os.path.join(models_dir, name))
        big_fp32 = [i.name for i in model.graph.initializer
                    if i.data_type == TensorProto.FLOAT and numpy_helper.to_array(i).size >= FP16_MIN_ELEMENTS]
        assert not big_fp32, (name, big_fp32[:3])
        assert any(n.op_type == "Cast" and n.name.endswith("__cast_fp32") for n in model.graph.node), name
