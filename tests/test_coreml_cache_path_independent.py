# -*- coding: utf-8 -*-
"""
CoreML 编译缓存不能随模型文件路径变化 / The CoreML compile cache must not depend on the model path.

onnxruntime 的 CoreML EP 在 ModelCacheDirectory 下按「模型文件路径的哈希」再分一层子目录
（子目录里的 model.txt 记着那条路径）。5.0 引擎装在 app 包里，路径一变就整份重编：
没拖进「应用程序」直接运行时 macOS 每次启动都把 app 放到随机路径（App Translocation），
每次启动重编约 25 s、多存 2 GB 以上，缓存无限增长（2026-12-19 实测本机累计 10.7 GB）。
修法：用 CoreML 时按模型字节建会话（model.txt 为空，子目录名只取决于模型内容），
并删掉缓存目录里按路径编译的旧子目录。

ORT's CoreML EP adds a per-model-path hash subfolder under ModelCacheDirectory (its
model.txt holds that path). The 5.0 engine lives in the app bundle, so every new path
recompiles: an app run without moving it to /Applications gets a random translocated
path each launch (~25 s and 2 GB+ per launch, growing forever; 10.7 GB seen locally on
2026-12-19). Fix: build CoreML sessions from model bytes (empty model.txt, folder name
depends on content only) and prune path-keyed folders.
"""
from __future__ import annotations

import shutil
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
SMALL_MODEL = ROOT / "models" / "superFlier_efficientnet_fp16w.onnx"


def _coreml_available() -> bool:
    """本机能否用 CoreML / Whether CoreML is usable here."""
    if sys.platform != "darwin":
        return False
    try:
        import onnxruntime as ort
    except ImportError:
        return False
    return "CoreMLExecutionProvider" in ort.get_available_providers()


def test_prune_path_keyed_cache_dirs(tmp_path: Path) -> None:
    """按路径编译的旧子目录被删，按字节编译的（model.txt 为空）与其他文件保留。"""
    from core.onnx_runtime import prune_path_keyed_caches

    keep = tmp_path / "111"
    keep.mkdir()
    (keep / "model.txt").write_text("", encoding="utf-8")
    stale = tmp_path / "222"
    stale.mkdir()
    (stale / "model.txt").write_text("/old/路径/m.onnx", encoding="utf-8")
    unknown = tmp_path / "333"  # 没有 model.txt：不认识，不动 / no model.txt: unknown, kept
    unknown.mkdir()
    sub_tag = tmp_path / "1x640x640"  # cache_tag 子目录不是 ORT 的 / cache_tag dir, kept
    sub_tag.mkdir()

    prune_path_keyed_caches(tmp_path)

    assert keep.is_dir()
    assert not stale.exists()
    assert unknown.is_dir()
    assert sub_tag.is_dir()


def test_prune_missing_dir_is_noop(tmp_path: Path) -> None:
    from core.onnx_runtime import prune_path_keyed_caches

    prune_path_keyed_caches(tmp_path / "missing")


@pytest.mark.skipif(not _coreml_available(), reason="需要 macOS CoreML / needs macOS CoreML")
@pytest.mark.skipif(not SMALL_MODEL.is_file(), reason="缺少模型文件 / model file missing")
def test_same_model_at_two_paths_shares_one_cache(tmp_path: Path) -> None:
    """同一模型放在两个路径，只生成一份 CoreML 编译缓存。"""
    from core.onnx_runtime import coreml_cache_root, create_session

    a = tmp_path / "安装 A" / SMALL_MODEL.name
    b = tmp_path / "install-b" / SMALL_MODEL.name
    for target in (a, b):
        target.parent.mkdir()
        shutil.copyfile(SMALL_MODEL, target)

    _, provider_a = create_session(str(a), "Flight")
    _, provider_b = create_session(str(b), "Flight")
    assert provider_a == provider_b == "CoreMLExecutionProvider"

    model_dir = coreml_cache_root() / SMALL_MODEL.stem
    compiled = [p for p in model_dir.rglob("model.txt")]
    assert len(compiled) == 1, f"应只有一份缓存 / expected one cache, got {compiled}"
    assert compiled[0].read_text(encoding="utf-8").strip() == ""
