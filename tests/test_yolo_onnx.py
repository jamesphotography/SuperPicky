# -*- coding: utf-8 -*-
"""
YOLO11-seg ONNX 推理（core/yolo_onnx.py）的单测（SuperPicky 5）/ Tests for the YOLO ONNX path.

- 前处理：rect 尺寸与 ultralytics LetterBox(auto=True) 一致，像素逐位一致。
- NMS：与 torchvision.ops.nms 保留同样的框、同样的顺序。
- 后处理：坐标换回原图、掩码按框裁、空掩码丢弃、类别过滤。
- run_yolo：ultralytics 风格的模型（含测试替身）也转成同样的 Detections；boxes=None 时为空。
- 真实模型（缺文件时跳过）：同一张照片 ONNX 与 ultralytics(.pt) 检测个数、类别、框、掩码一致。

Covers rect letterbox parity, NMS parity with torchvision, post-processing, the run_yolo adapter and,
when model files are present, end-to-end parity with ultralytics on a real photo.
"""
import os
from types import SimpleNamespace

import numpy as np
import pytest

from core import yolo_onnx as yo

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PT = os.path.join(REPO, "models", "yolo11l-seg.pt")
ONNX = os.path.join(REPO, "models", "yolo11l-seg.onnx")
PHOTO = os.path.join(REPO, "img", "_Z9W0960.jpg")

SHAPES = [(682, 1024), (1024, 682), (768, 1024), (1024, 1024), (576, 1024), (300, 451), (1365, 2048)]


@pytest.mark.parametrize("hw", SHAPES)
@pytest.mark.parametrize("imgsz", [640, 1024])
def test_rect_shape_and_pixels_match_ultralytics(hw, imgsz):
    """rect 尺寸与像素都与 ultralytics LetterBox(auto=True) 相同 /
    Rect size and pixels equal ultralytics LetterBox(auto=True)."""
    augment = pytest.importorskip("ultralytics.data.augment")
    img = np.random.default_rng(0).integers(0, 255, (*hw, 3), dtype=np.uint8)
    ref = augment.LetterBox(imgsz, auto=True, stride=32)(image=img)
    (in_h, in_w), _, _ = yo.rect_input_shape(hw, imgsz)
    assert (in_h, in_w) == ref.shape[:2]
    x = yo.preprocess(img, imgsz)
    expected = ref[..., ::-1].transpose(2, 0, 1)[None].astype(np.float32) / 255.0
    assert x.shape == (1, 3, in_h, in_w) and np.array_equal(x, expected)


def test_nms_matches_torchvision():
    """贪心 NMS 与 torchvision.ops.nms 保留相同下标、相同顺序 / Same kept indices and order as torchvision."""
    torch = pytest.importorskip("torch")
    tv = pytest.importorskip("torchvision")
    rng = np.random.default_rng(1)
    xy = rng.random((300, 2), dtype=np.float32) * 600
    wh = rng.random((300, 2), dtype=np.float32) * 120 + 5
    boxes = np.concatenate([xy, xy + wh], 1)
    scores = rng.random(300, dtype=np.float32)
    ref = tv.ops.nms(torch.from_numpy(boxes), torch.from_numpy(scores), 0.7).numpy()
    assert np.array_equal(yo._nms(boxes, scores, 0.7), ref)


def _raw_outputs(boxes_xywh, cls_scores, coefs, protos):
    """拼出网络原始输出 (1, 4+80+32, A) / Build raw head output (1, 4+80+32, A)."""
    pred = np.concatenate([np.asarray(boxes_xywh, np.float32), np.asarray(cls_scores, np.float32),
                           np.asarray(coefs, np.float32)], 1)
    return pred.T[None], np.asarray(protos, np.float32)[None]


def test_postprocess_maps_boxes_and_crops_masks():
    """框换回原图坐标并裁到图内；掩码在网络输入尺寸、框外为 0；空掩码的检测被丢弃；类别过滤生效 /
    Boxes map back and clip; masks are at the input size and zero outside the box; empty masks are
    dropped; the class filter applies."""
    scores = np.zeros((3, 80), np.float32)
    scores[0, 14] = 0.9   # 鸟 / bird
    scores[1, 4] = 0.8    # 飞机，掩码系数为负 → 空掩码 / airplane with an all-negative mask
    scores[2, 14] = 0.1   # 低于阈值 / below threshold
    coefs = np.zeros((3, 32), np.float32)
    coefs[:, 0] = [1.0, -1.0, 1.0]
    protos = np.zeros((32, 112, 160), np.float32)
    protos[0] = 1.0
    out0, pr = _raw_outputs([[320, 224, 100, 50], [100, 100, 40, 40], [50, 50, 10, 10]], scores, coefs, protos)
    det = yo.postprocess(out0, pr, (448, 640), (682, 1024))
    assert len(det) == 1 and det.cls[0] == 14
    gain = 640 / 1024
    pad_y = round((448 - round(682 * gain)) / 2 - 0.1)
    np.testing.assert_allclose(det.xyxy[0], [270 / gain, (199 - pad_y) / gain, 370 / gain, (249 - pad_y) / gain],
                               rtol=1e-5)
    m = det.masks[0]
    assert m.shape == (448, 640) and m.dtype == np.uint8
    assert m[224, 320] == 1 and m[100, 100] == 0 and m.sum() == 100 * 50
    assert len(yo.postprocess(out0, pr, (448, 640), (682, 1024), classes=[4])) == 0


def test_postprocess_empty():
    """没有超过阈值的框 → 空结果、masks 为 None / Nothing above threshold gives an empty result."""
    out0, pr = _raw_outputs([[10, 10, 5, 5]], np.zeros((1, 80)), np.zeros((1, 32)), np.zeros((32, 112, 160)))
    det = yo.postprocess(out0, pr, (448, 640), (682, 1024))
    assert len(det) == 0 and det.masks is None and det.xyxy.shape == (0, 4)


def test_run_yolo_adapts_ultralytics_style_models():
    """ultralytics 风格的模型：参数照传，结果转成 numpy；boxes=None 为空 /
    Ultralytics-style models get the same kwargs and numpy results; boxes=None is empty."""
    seen = {}

    class _Arr:
        def __init__(self, a):
            self.a = np.asarray(a, np.float32)

        def cpu(self):
            return self

        def numpy(self):
            return self.a

    class _Boxes(SimpleNamespace):
        def __len__(self):
            return len(self.conf.a)

    boxes = _Boxes(xyxy=_Arr([[1, 2, 3, 4]]), conf=_Arr([0.7]), cls=_Arr([14]))

    def model(img, **kwargs):
        seen.update(kwargs)
        return [SimpleNamespace(boxes=boxes, masks=SimpleNamespace(data=_Arr(np.ones((1, 4, 4)))))]

    det = yo.run_yolo(model, np.zeros((8, 8, 3), np.uint8), imgsz=1024, conf=0.05, classes=(14,), device="mps")
    assert seen == {"imgsz": 1024, "conf": 0.05, "verbose": False, "classes": [14], "device": "mps"}
    assert det.xyxy.tolist() == [[1, 2, 3, 4]] and det.cls.tolist() == [14] and det.masks.shape == (1, 4, 4)
    seen.clear()
    yo.run_yolo(model, np.zeros((8, 8, 3), np.uint8), device="mps", force_cpu=True)
    assert seen["device"] == "cpu"  # 出错重试：强制 CPU 覆盖设备 / retry: force_cpu overrides the device
    empty = yo.run_yolo(lambda img, **k: [SimpleNamespace(boxes=None)], np.zeros((8, 8, 3), np.uint8))
    assert len(empty) == 0 and empty.masks is None


def test_load_yolo_prefers_onnx_and_honours_torch_switch(tmp_path, monkeypatch):
    """有可用 .onnx → OnnxYolo；SUPERPICKY_BACKEND=torch 且没有 .pt → 报文件不存在 /
    A usable .onnx gives OnnxYolo; with SUPERPICKY_BACKEND=torch and no .pt, FileNotFoundError."""
    pytest.importorskip("onnxruntime")
    pt = tmp_path / "m.pt"
    (tmp_path / "m.onnx").write_bytes(b"x")
    assert isinstance(yo.load_yolo(str(pt)), yo.OnnxYolo)
    monkeypatch.setenv("SUPERPICKY_BACKEND", "torch")
    with pytest.raises(FileNotFoundError):
        yo.load_yolo(str(pt))


@pytest.mark.skipif(not all(os.path.isfile(p) for p in (PT, ONNX, PHOTO)),
                    reason="需要 yolo11l-seg.pt/.onnx 与样例照片 / needs both YOLO files and the sample photo")
@pytest.mark.parametrize("imgsz,conf", [(640, 0.25), (1024, 0.05)])
def test_onnx_matches_ultralytics_on_photo(imgsz, conf):
    """真实照片：ONNX 与 ultralytics(.pt, CPU) 检测个数、类别相同，框 IoU > 0.999，掩码 IoU > 0.99 /
    Real photo: same detections and classes as ultralytics, box IoU > 0.999, mask IoU > 0.99."""
    pytest.importorskip("onnxruntime")
    ultralytics = pytest.importorskip("ultralytics")

    from ai_model import preprocess_image

    img = preprocess_image(PHOTO)
    ref = yo.run_yolo(ultralytics.YOLO(PT), img, imgsz=imgsz, conf=conf, device="cpu")
    got = yo.OnnxYolo(ONNX).detect(img, imgsz=imgsz, conf=conf, force_cpu=True)
    assert len(ref) == len(got) > 0
    assert np.array_equal(ref.cls, got.cls)
    for a, b, ma, mb in zip(ref.xyxy, got.xyxy, ref.masks, got.masks):
        w = max(0, min(a[2], b[2]) - max(a[0], b[0]))
        h = max(0, min(a[3], b[3]) - max(a[1], b[1]))
        inter = w * h
        union = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter
        assert inter / union > 0.999
        mi = np.logical_and(ma > 0, mb > 0).sum() / max(1, np.logical_or(ma > 0, mb > 0).sum())
        assert mi > 0.99
    np.testing.assert_allclose(ref.conf, got.conf, atol=1e-3)


def test_onnx_ignores_device_and_obeys_force_cpu(monkeypatch):
    """ONNX：device="cpu"（没装 torch 时 get_best_device 的返回）不会让它改用 CPU；force_cpu 才会 /
    ONNX: device="cpu" (what get_best_device says without torch) does not force CPU; force_cpu does."""
    calls = []
    det = yo.OnnxYolo.__new__(yo.OnnxYolo)

    class _Sess:
        def get_inputs(self):
            return [SimpleNamespace(name="images")]

        def run(self, _names, feeds):
            h, w = feeds["images"].shape[2:]
            return np.zeros((1, 116, 10), np.float32), np.zeros((1, 32, h // 4, w // 4), np.float32)

    monkeypatch.setattr(det, "_session_for", lambda hw, cpu_only: calls.append(cpu_only) or _Sess(), raising=False)
    img = np.zeros((682, 1024, 3), np.uint8)
    yo.run_yolo(det, img, device="cpu")
    yo.run_yolo(det, img, force_cpu=True)
    assert calls == [False, True]

