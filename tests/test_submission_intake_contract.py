# -*- coding: utf-8 -*-
"""闭环契约：App 产出 zip → 训练工具 intake.scan_inbox 识别为合法批次。

训练工具 `tools/train/` 是内部私有代码，按 .gitignore 不入库（见 ab2dadb4），
新克隆的仓库和 CI 里没有它。因此本测试只在本机存在该模块时运行，缺失时跳过，
而不是在收集阶段报 ModuleNotFoundError 拖垮整轮 pytest。

Closed-loop contract: the zip the app produces must be accepted by the training
tool's intake.scan_inbox. `tools/train/` is private and git-ignored (ab2dadb4),
so fresh clones and CI do not have it; the test runs only where that module
exists and is skipped otherwise, instead of failing collection.
"""
import shutil
from pathlib import Path

import pytest
from PIL import Image

from core.submission_builder import SubmissionItem, build_submission

intake = pytest.importorskip(
    "tools.train.intake",
    reason="tools/train/ 是不入库的私有训练工具 / private, git-ignored training tool",
)


def _make_jpeg(path: Path, w: int = 1500, h: int = 1000) -> None:
    """
    生成一张纯色 JPEG 作为样本照片。

    参数:
    path (Path): 输出文件路径
    w (int): 宽度（像素）
    h (int): 高度（像素）

    Write a solid-colour JPEG to use as a sample photo.
    """
    Image.new("RGB", (w, h), (20, 120, 90)).save(path, "JPEG")


def test_zip_recognized_as_valid_inbox_batch(tmp_path: Path) -> None:
    """App 打出的提交包放进收件箱后，应被识别为一个无致命问题的批次。

    A submission zip dropped into the inbox is recognised as one clean batch.
    """
    src_dir = tmp_path / "src"
    out_dir = tmp_path / "out"
    inbox = tmp_path / "inbox"
    extract_root = tmp_path / "extract"
    for d in (src_dir, out_dir, inbox, extract_root):
        d.mkdir()

    photo = src_dir / "SAMPLE.jpg"
    _make_jpeg(photo)
    res = build_submission(
        [SubmissionItem(photo_path=str(photo), model_class_id=7447, chinese="棕脸鹟莺")],
        str(out_dir), app_version="test",
    )

    # 把产出 zip 放进模拟收件箱 / Drop the zip into a simulated inbox
    zip_path = Path(res.zip_path)
    shutil.copy2(zip_path, inbox / zip_path.name)

    batches = intake.scan_inbox(str(inbox), str(extract_root))
    assert len(batches) == 1
    b = batches[0]
    assert b.label_csv  # 找到了 labels.csv / labels.csv found
    assert b.md5_by_relpath  # 有图 / has images
    assert b.problems == []  # 无致命问题 / no fatal problems
