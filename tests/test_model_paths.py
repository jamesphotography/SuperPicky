# -*- coding: utf-8 -*-
"""
外置模型路径解析与同步（core/model_paths.py）的回归测试。
Regression tests for externalized model path resolution and bundled model sync.
"""

from pathlib import Path
from unittest.mock import patch

from core.flight_detector import FlightDetector
from core.keypoint_detector import KeypointDetector
from core.model_paths import (
    get_user_models_dir,
    resolve_model_path,
    sync_bundled_models_to_user_dir,
)
from core.yolo_onnx import yolo_onnx_path
from topiq_paths import TOPIQ_ONNX_NAME, get_topiq_onnx_path


def test_user_models_dir_takes_priority_for_all_five_models(tmp_path: Path, monkeypatch) -> None:
    """当用户数据目录存在外置 .onnx 模型时，5 个检测/分类模块均优先命中外置路径。"""
    user_models = tmp_path / "user_models"
    user_models.mkdir()
    monkeypatch.setenv("SUPERPICKY_MODELS_DIR", str(user_models))
    assert get_user_models_dir() == user_models

    names = [
        "yolo11l-seg.onnx",
        "superFlier_efficientnet_fp16w.onnx",
        "cub200_keypoint_resnet50_slim_fp16w.onnx",
        TOPIQ_ONNX_NAME,
        "birdtrace_fastvit_ma36_10k_fp16w.onnx",
    ]
    for name in names:
        (user_models / name).write_bytes(b"fake-onnx-data")

    assert resolve_model_path("models/yolo11l-seg.onnx") == user_models / "yolo11l-seg.onnx"
    assert Path(yolo_onnx_path("/nonexistent/models/yolo11l-seg.pt")) == user_models / "yolo11l-seg.onnx"
    assert FlightDetector(model_path="/nonexistent/models/superFlier_efficientnet.pth").onnx_path == (
        user_models / "superFlier_efficientnet_fp16w.onnx"
    )
    assert Path(KeypointDetector(model_path="/nonexistent/models/cub200_keypoint_resnet50_slim.pth").onnx_path) == (
        user_models / "cub200_keypoint_resnet50_slim_fp16w.onnx"
    )
    assert Path(get_topiq_onnx_path()) == user_models / TOPIQ_ONNX_NAME

    from birdid.bird_identifier import get_project_path

    assert Path(get_project_path("models/birdtrace_fastvit_ma36_10k_fp16w.onnx")) == (
        user_models / "birdtrace_fastvit_ma36_10k_fp16w.onnx"
    )


def test_sync_bundled_models_copies_once_and_skips_matching(tmp_path: Path, monkeypatch) -> None:
    """首次同步将随包模型原子复制到用户目录，再次同步同大小文件时秒跳过。"""
    bundled = tmp_path / "bundled"
    bundled.mkdir()
    user_models = tmp_path / "user_models"
    monkeypatch.setenv("SUPERPICKY_MODELS_DIR", str(user_models))

    (bundled / "yolo11l-seg.onnx").write_bytes(b"0123456789")

    with patch("core.model_paths.get_bundled_model_path", side_effect=lambda name: bundled / Path(name).name):
        first = sync_bundled_models_to_user_dir(
            ["yolo11l-seg.onnx", "missing.onnx"],
            force_in_dev=True,
        )
        assert first == {"copied": 1, "skipped": 0, "missing": 1, "failed": 0}
        assert (user_models / "yolo11l-seg.onnx").read_bytes() == b"0123456789"

        second = sync_bundled_models_to_user_dir(
            ["yolo11l-seg.onnx", "missing.onnx"],
            force_in_dev=True,
        )
        assert second == {"copied": 0, "skipped": 1, "missing": 1, "failed": 0}
