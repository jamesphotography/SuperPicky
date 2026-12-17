# -*- coding: utf-8 -*-
"""
鸟眼（关键点）与飞鸟模型的 ONNX 路径单测（SuperPicky 5）/ ONNX-path tests for the keypoint and flight models.

- 不依赖模型文件：预处理与原 torchvision 变换逐位一致、模块导入不加载 torch、.onnx 路径规则、强制走 torch。
- 依赖模型文件（缺失时跳过）：同一张图 ONNX 与 PyTorch（CPU FP32）的输出一致。
  ONNX 由 `python3 -m scripts_dev.export_onnx keypoint|flight` 生成。

Weight-free checks always run; parity checks need the .pth and the exported .onnx and are skipped otherwise.
"""
import os
import subprocess
import sys

import numpy as np
import pytest
from PIL import Image

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
KP_PTH = os.path.join(REPO, "models", "cub200_keypoint_resnet50_slim.pth")
KP_ONNX = os.path.join(REPO, "models", "cub200_keypoint_resnet50_slim_fp16w.onnx")
FL_PTH = os.path.join(REPO, "models", "superFlier_efficientnet.pth")
FL_ONNX = os.path.join(REPO, "models", "superFlier_efficientnet_fp16w.onnx")


def test_modules_import_without_torch():
    """导入两个检测器模块不会加载 torch（ONNX 路径不需要装 torch）/
    Importing both detector modules does not load torch."""
    code = ("import sys; import core.keypoint_detector, core.flight_detector; "
            "print('torch' in sys.modules)")
    out = subprocess.run([sys.executable, "-c", code], cwd=REPO, capture_output=True, text=True, check=True)
    assert out.stdout.strip().splitlines()[-1] == "False"


@pytest.mark.parametrize("size,wh", [(416, (733, 512)), (384, (300, 900)), (416, (200, 150))])
def test_preprocessing_matches_torchvision(size, wh):
    """numpy 预处理与原 torchvision Resize+ToTensor+Normalize 逐位一致（放大缩小都测）/
    numpy preprocessing is bit-identical to the former torchvision transform (up- and down-scaling)."""
    transforms = pytest.importorskip("torchvision.transforms")
    from core.onnx_runtime import pil_to_normalized

    img = Image.fromarray(np.random.default_rng(1).integers(0, 255, (wh[1], wh[0], 3), dtype=np.uint8))
    ref = transforms.Compose([
        transforms.Resize((size, size)), transforms.ToTensor(),
        transforms.Normalize([0.485, 0.456, 0.406], [0.229, 0.224, 0.225]),
    ])(img).unsqueeze(0).numpy()
    assert np.array_equal(ref, pil_to_normalized(img, size))


def test_onnx_path_is_sibling_of_weights(tmp_path):
    """ONNX 文件与权重同目录，名为 <权重名>_fp16w.onnx（权重 FP16 存储）/
    The .onnx sits next to the weights, named <weights stem>_fp16w.onnx (FP16-stored weights)."""
    from core.flight_detector import FlightDetector
    from core.keypoint_detector import KeypointDetector

    assert KeypointDetector(str(tmp_path / "k.pth")).onnx_path == str(tmp_path / "k_fp16w.onnx")
    assert FlightDetector(str(tmp_path / "f.pth")).onnx_path == tmp_path / "f_fp16w.onnx"


def test_missing_both_files_raises(tmp_path, monkeypatch):
    """.pth 与 .onnx 都没有时报文件不存在 / Missing both files raises FileNotFoundError."""
    from core.flight_detector import FlightDetector
    from core.keypoint_detector import KeypointDetector

    with pytest.raises(FileNotFoundError):
        KeypointDetector(str(tmp_path / "k.pth")).load_model()
    with pytest.raises(FileNotFoundError):
        FlightDetector(str(tmp_path / "f.pth")).load_model()


def _sample() -> Image.Image:
    """一张带纹理的随机图 / A textured random image."""
    rng = np.random.default_rng(7)
    return Image.fromarray(rng.integers(0, 255, (360, 480, 3), dtype=np.uint8))


@pytest.mark.skipif(not (os.path.isfile(KP_PTH) and os.path.isfile(KP_ONNX)),
                    reason="需要关键点 .pth 与导出的 .onnx / needs keypoint .pth and .onnx")
def test_keypoint_onnx_matches_torch_cpu(monkeypatch):
    """鸟眼：ONNX 与 PyTorch CPU FP32 的坐标、可见度、头部锐度一致 /
    Keypoint: ONNX matches PyTorch CPU FP32 on coordinates, visibility and head sharpness."""
    pytest.importorskip("onnxruntime")
    import torch
    from core.keypoint_detector import KeypointDetector

    arr = np.asarray(_sample())
    monkeypatch.setenv("SUPERPICKY_BACKEND", "torch")
    ref_det = KeypointDetector(KP_PTH)
    ref_det.device = torch.device("cpu")
    ref = ref_det.detect(arr)
    monkeypatch.delenv("SUPERPICKY_BACKEND")
    onnx_det = KeypointDetector(KP_PTH)
    got = onnx_det.detect(arr)
    assert onnx_det._session is not None and ref_det._session is None
    for a, b in ((ref.left_eye, got.left_eye), (ref.right_eye, got.right_eye), (ref.beak, got.beak)):
        np.testing.assert_allclose(a, b, atol=1e-4)
    np.testing.assert_allclose([ref.left_eye_vis, ref.right_eye_vis, ref.beak_vis],
                               [got.left_eye_vis, got.right_eye_vis, got.beak_vis], atol=1e-4)
    assert abs(ref.head_sharpness - got.head_sharpness) <= 1e-3 * max(1.0, abs(ref.head_sharpness))


@pytest.mark.skipif(not (os.path.isfile(FL_PTH) and os.path.isfile(FL_ONNX)),
                    reason="需要飞鸟 .pth 与导出的 .onnx / needs flight .pth and .onnx")
def test_flight_onnx_matches_torch_cpu(monkeypatch):
    """飞鸟：ONNX 与 PyTorch CPU 的飞行概率一致；单张与批量结果相同 /
    Flight: ONNX matches PyTorch CPU; single and batch results agree."""
    pytest.importorskip("onnxruntime")
    import torch
    from core.flight_detector import FlightDetector

    img = _sample()
    bgr = np.ascontiguousarray(np.asarray(img)[:, :, ::-1])
    monkeypatch.setenv("SUPERPICKY_BACKEND", "torch")
    ref_det = FlightDetector(FL_PTH)
    ref_det.load_model()
    ref_det.model, ref_det.device = ref_det.model.to("cpu"), torch.device("cpu")
    ref = ref_det.detect(img).confidence
    monkeypatch.delenv("SUPERPICKY_BACKEND")
    onnx_det = FlightDetector(FL_PTH)
    onnx_det.load_model()
    assert onnx_det._session is not None
    assert abs(onnx_det.detect(img).confidence - ref) < 1e-4
    # numpy 输入按 BGR 处理，与 PIL 的 RGB 结果一致 / numpy input is BGR, same result as RGB PIL
    assert abs(onnx_det.detect(bgr).confidence - ref) < 1e-4
    batch = onnx_det.detect_batch([img, bgr, "not-an-image-type".encode()], batch_size=2)
    assert len(batch) == 2 and all(abs(r.confidence - ref) < 1e-4 for r in batch)
