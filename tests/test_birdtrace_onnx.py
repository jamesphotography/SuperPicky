# -*- coding: utf-8 -*-
"""
BirdTrace ONNX 路径单测（SuperPicky 5）/ Tests for the BirdTrace ONNX path (SuperPicky 5).

- 不依赖模型文件：前 K 名排序、走哪条路径、可用性判断。
- 依赖模型文件（缺失时跳过）：同一张图 ONNX 与 PyTorch 的结果逐类一致。
  ONNX 文件由 `python3 -m scripts_dev.export_onnx birdtrace` 生成。

Weight-free checks always run; the parity check needs both the safetensors and the exported
ONNX (`python3 -m scripts_dev.export_onnx birdtrace`) and is skipped otherwise.
"""
import os

import numpy as np
import pytest
from PIL import Image

import birdid.birdtrace_classifier as bt
import birdid.bird_identifier as bi
from birdid.class_mapping import NUM_CLASSES

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WEIGHTS = os.path.join(REPO, "models", bt.BIRDTRACE_WEIGHTS_FILE)
ONNX = os.path.join(REPO, "models", bt.BIRDTRACE_ONNX_FILE)
CLASS_MAP = os.path.join(REPO, "birdid", "data", bt.BIRDTRACE_CLASS_MAP_FILE)


def test_top_k_descending_and_ties_by_lower_id():
    """前 K 名按概率降序；并列时类别号小的在前 / Descending; ties put the lower id first."""
    p = np.array([0.1, 0.3, 0.3, 0.05, 0.25], dtype=np.float32)
    probs, ids = bi._top_k(p, 3)
    assert ids.tolist() == [1, 2, 4]
    np.testing.assert_allclose(probs, [0.3, 0.3, 0.25])
    assert bi._top_k(p, 99)[1].tolist() == [1, 2, 4, 0, 3]
    assert bi._top_k(p, 0)[1].size == 0


def test_class_probs_returns_numpy(monkeypatch):
    """_class_probs 返回 numpy，不再依赖 torch 张量 / Returns numpy, no torch tensor."""
    class Stub:
        def probs(self, image, is_yolo_cropped):
            v = np.zeros(NUM_CLASSES)
            v[7] = 1.0
            return v

    monkeypatch.setattr(bi, "get_classifier", lambda: Stub())
    p = bi._class_probs(Image.new("RGB", (32, 32)), True)
    assert isinstance(p, np.ndarray) and p.dtype == np.float32 and int(p.argmax()) == 7


def test_use_onnx_requires_file_and_backend(tmp_path, monkeypatch):
    """要有 .onnx 文件，且没被 SUPERPICKY_BACKEND=torch 关掉 / Needs the file and the backend switch on."""
    f = tmp_path / "m.onnx"
    assert bt.use_onnx(None) is False
    assert bt.use_onnx(str(f)) is False
    f.write_bytes(b"x")
    monkeypatch.delenv("SUPERPICKY_BACKEND", raising=False)
    assert bt.use_onnx(str(f)) is True
    monkeypatch.setenv("SUPERPICKY_BACKEND", "torch")
    assert bt.use_onnx(str(f)) is False


def test_available_with_onnx_only(tmp_path, monkeypatch):
    """只有 .onnx 没有 safetensors 也算可用（SuperPicky 5 不再带 safetensors）/
    ONNX alone is enough (SuperPicky 5 ships no safetensors)."""
    monkeypatch.delenv("SUPERPICKY_BACKEND", raising=False)
    cm = tmp_path / "map.json"
    cm.write_text('{"class_map": [0]}', encoding="utf-8")
    onnx_file = tmp_path / "m.onnx"
    onnx_file.write_bytes(b"x")
    assert bt.birdtrace_available(str(tmp_path / "none.safetensors"), str(cm), str(onnx_file))
    monkeypatch.setenv("SUPERPICKY_BACKEND", "torch")
    assert not bt.birdtrace_available(str(tmp_path / "none.safetensors"), str(cm), str(onnx_file))


def test_prepare_input_shape_and_normalisation():
    """输入 (1,3,384,384) float32，纯黑像素归一化后等于 -mean/std / Black pixels become -mean/std."""
    x = bt.prepare_input(Image.new("RGB", (500, 300)), False)
    assert x.shape == (1, 3, bt.BIRDTRACE_INPUT, bt.BIRDTRACE_INPUT) and x.dtype == np.float32
    expected = -np.asarray(bt.IMAGENET_MEAN) / np.asarray(bt.IMAGENET_STD)
    np.testing.assert_allclose(x[0, :, 0, 0], expected, rtol=1e-6)


@pytest.mark.skipif(not (os.path.isfile(WEIGHTS) and os.path.isfile(ONNX)),
                    reason="需要 safetensors 与导出的 ONNX / needs safetensors and exported ONNX")
def test_onnx_matches_torch_on_same_image(monkeypatch):
    """同一张图：ONNX 与 PyTorch 在鸟种库类别上的概率逐类一致（差 < 2e-3，与 scripts_dev/export_onnx.py 的
    FP16 存储容差相同；权重 FP16 存储，实测约 6e-4），第一名相同 /
    Same image: ONNX and PyTorch species-DB probabilities agree within 2e-3 (the FP16-weight export
    tolerance; about 6e-4 measured) with the same top-1."""
    pytest.importorskip("onnxruntime")
    monkeypatch.delenv("SUPERPICKY_BACKEND", raising=False)
    rng = np.random.default_rng(3)
    img = Image.fromarray(rng.integers(0, 255, (420, 420, 3), dtype=np.uint8))
    torch_probs = bt.BirdTraceClassifier(WEIGHTS, CLASS_MAP).probs(img, True)
    onnx_clf = bt.BirdTraceOnnxClassifier(ONNX, CLASS_MAP)
    onnx_probs = onnx_clf.probs(img, True)
    assert onnx_probs.shape == (NUM_CLASSES,)
    assert int(onnx_probs.argmax()) == int(torch_probs.argmax())
    assert float(np.abs(onnx_probs - torch_probs).max()) < 2e-3
