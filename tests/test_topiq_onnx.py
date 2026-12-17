# -*- coding: utf-8 -*-
"""
TOPIQ 美学模型的 ONNX 路径单测（SuperPicky 5）/ ONNX-path tests for the TOPIQ aesthetic model.

- 不依赖模型文件：ONNX 路径查找、AveragePool 补 pads 的导出修补。
- 依赖模型文件（缺失时跳过）：同一张图 ONNX 与 PyTorch CPU FP32 的分数一致。
  ONNX 由 `python3 -m scripts_dev.export_onnx topiq` 生成。

Weight-free checks always run; the parity check needs the weights and the exported .onnx.
"""
import os

import numpy as np
import pytest
from PIL import Image

import topiq_model
import topiq_paths

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TOPIQ_ONNX = os.path.join(REPO, "models", topiq_model.TOPIQ_ONNX_NAME)


def test_onnx_path_found_and_absent(tmp_path, monkeypatch):
    """找得到返回路径，找不到返回 None（不抛错，交给调用方走 PyTorch）/
    Returns the path when present and None (no exception) when absent."""
    monkeypatch.setattr(topiq_paths, "_model_search_paths", lambda names: [str(tmp_path / n) for n in names])
    assert topiq_paths.get_topiq_onnx_path() is None
    target = tmp_path / topiq_model.TOPIQ_ONNX_NAME
    target.write_bytes(b"x")
    assert topiq_paths.get_topiq_onnx_path() == str(target)


def test_explicit_avgpool_pads_patch():
    """缺 pads 的 AveragePool 补上 pads=0，已有 pads/auto_pad 的不动 /
    AveragePool without pads gets pads=0; nodes with pads or auto_pad are left alone."""
    onnx = pytest.importorskip("onnx")
    from scripts_dev.export_onnx import _explicit_avgpool_pads

    h = onnx.helper
    nodes = [
        h.make_node("AveragePool", ["x"], ["a"], kernel_shape=[2, 2], strides=[2, 2]),
        h.make_node("AveragePool", ["x"], ["b"], kernel_shape=[2, 2], pads=[1, 1, 1, 1]),
        h.make_node("AveragePool", ["x"], ["c"], kernel_shape=[2, 2], auto_pad="SAME_UPPER"),
    ]
    vi = lambda n: h.make_tensor_value_info(n, onnx.TensorProto.FLOAT, None)  # noqa: E731
    graph = h.make_graph(nodes, "g", [vi("x")], [vi("a"), vi("b"), vi("c")])
    proto = _explicit_avgpool_pads(h.make_model(graph))
    pads = [[list(a.ints) for a in n.attribute if a.name == "pads"] for n in proto.graph.node]
    assert pads == [[[0, 0, 0, 0]], [[1, 1, 1, 1]], []]


def test_scorer_prefers_onnx_and_torch_switch(monkeypatch, tmp_path):
    """有可用 .onnx 时走 ONNX 会话；SUPERPICKY_BACKEND=torch 时不建 ONNX 会话 /
    Uses the ONNX session when usable; SUPERPICKY_BACKEND=torch skips it."""
    import iqa_scorer

    calls = []
    fake = tmp_path / topiq_model.TOPIQ_ONNX_NAME
    fake.write_bytes(b"x")
    monkeypatch.setattr(iqa_scorer, "get_topiq_onnx_path", lambda: str(fake))
    monkeypatch.setattr("core.onnx_runtime.create_session",
                        lambda path, component, warmup=None: (calls.append((path, component)) or "SESSION", "CPU"))
    scorer = iqa_scorer.IQAScorer()
    assert scorer._load_topiq() == "SESSION" and calls == [(str(fake), "TOPIQ")]

    monkeypatch.setenv("SUPERPICKY_BACKEND", "torch")
    monkeypatch.setattr(iqa_scorer, "get_topiq_weight_path", lambda: str(tmp_path / "missing.pth"))
    with pytest.raises(RuntimeError, match="TOPIQ"):
        iqa_scorer.IQAScorer()._load_topiq()
    assert len(calls) == 1


@pytest.mark.skipif(not os.path.isfile(TOPIQ_ONNX), reason="需要导出的 TOPIQ .onnx / needs the TOPIQ .onnx")
def test_topiq_onnx_matches_torch_cpu(monkeypatch):
    """同一张图：ONNX 与 PyTorch CPU FP32 的分数一致（差 < 5e-3，与导出脚本的 FP16 存储容差相同，实测约 1e-3）/
    ONNX matches PyTorch CPU FP32 within 5e-3 (the FP16-weight export tolerance; about 1e-3 measured)."""
    pytest.importorskip("onnxruntime")
    import torch
    import iqa_scorer

    rng = np.random.default_rng(3)
    img = Image.fromarray(rng.integers(0, 255, (384, 384, 3), dtype=np.uint8))
    monkeypatch.setenv("SUPERPICKY_BACKEND", "torch")
    ref_scorer = iqa_scorer.IQAScorer()
    ref_scorer.device = torch.device("cpu")
    ref = ref_scorer._infer(img)
    monkeypatch.delenv("SUPERPICKY_BACKEND")
    onnx_scorer = iqa_scorer.IQAScorer()
    got = onnx_scorer._infer(img)
    assert onnx_scorer._session is not None and ref_scorer._session is None
    assert abs(ref - got) < 5e-3
